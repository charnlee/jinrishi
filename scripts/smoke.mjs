// 冒烟测试：不启动界面，用一个本地假模型服务把「数据层 + 内置 pi + 工具」整条链路跑一遍。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../electron/agent.js';
import { startFakeModel } from './fake-model.mjs';
import { SettingsStore, Store, today, addDays, copyData, countData } from '../electron/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toduo-smoke-'));
const settings = new SettingsStore(path.join(root, 'settings.json'), path.join(root, 'data'));
const store = new Store(() => settings.get());

const { requests, baseUrl, close } = await startFakeModel();

const events = [];
const agent = new Agent({ agentDir: path.join(root, 'agent'), store, settings, emit: (channel, payload) => events.push({ channel, ...payload }) });
const step = (name) => console.log(`✓ ${name}`);

try {
	// 数据层
	const y = addDays(today(), -1);
	store.addTodo(y, { text: '昨天没做完的事', tag: 'A' });
	store.addTodo(y, { text: '昨天做完的事' });
	store.updateTodo(y, 2, { done: true, note: '已上线' });
	const day = store.getDay(today());
	assert.equal(day.todos.length, 1);
	assert.equal(day.todos[0].carried, 1);
	assert.equal(store.getDay(y).todos.find((t) => t.id === 1).carriedTo, today());
	assert.equal(store.weekSummary(today()).days.length, 7);
	step('待办读写与自动顺延');

	// 模型配置
	assert.ok((await agent.builtinProviders()).some((p) => p.id === 'deepseek'));
	await agent.saveProvider({ id: 'fake', name: '假服务', baseUrl, api: 'openai-completions', apiKey: 'sk-test', models: [{ id: 'fake-model' }] });
	const providers = await agent.listProviders();
	assert.equal(providers[0].hasKey, true);
	assert.equal(JSON.stringify(providers).includes('sk-test'), false);
	const models = await agent.listModels();
	assert.ok(models.some((m) => m.ref === 'fake/fake-model'), `models: ${models.map((m) => m.ref).join(',')}`);
	settings.update({ chatModel: 'fake/fake-model' });
	step('自定义模型服务保存并出现在可用模型里');

	const test = await agent.testModel('fake/fake-model');
	assert.deepEqual([test.ok, test.message], [true, 'OK']);
	step('测试连接');

	// 报告
	const report = await agent.generateReport({ type: 'daily', date: today() });
	assert.match(report.content, /订单导出功能提测/);
	assert.equal(store.getReport('daily', today()).content, report.content);
	assert.ok(events.some((e) => e.channel === 'report:event' && e.phase === 'delta'));
	assert.match(JSON.stringify(requests.at(-1).messages), /昨天没做完的事/);
	step('生成日报（流式）并保存');

	// 对话 + 工具
	events.length = 0;
	let r = await agent.chatSend('加一条：周五前提交报销单', { date: today(), tab: 'todo' });
	assert.equal(r.error, null);
	assert.ok(store.getDay(today()).todos.some((t) => t.text === '周五前提交报销单' && t.tag === '团队'));
	const kinds = events.filter((e) => e.channel === 'chat:event').map((e) => e.type);
	assert.deepEqual(kinds.filter((k) => k !== 'text'), ['start', 'tool_start', 'tool_end', 'done']);
	assert.ok(kinds.includes('text'));
	assert.ok(events.find((e) => e.type === 'done').canUndo);
	const toolNames = requests.at(-1).tools.map((t) => t.function.name);
	assert.ok(toolNames.includes('todo_delete') && toolNames.includes('settings_update'));
	step(`对话调用工具添加待办（模型可见 ${toolNames.length} 个工具）`);

	agent.chatUndo(r.turnId);
	assert.equal(store.getDay(today()).todos.some((t) => t.text === '周五前提交报销单'), false);
	step('撤销本轮更改');

	// 需要确认的操作：先拒绝，再允许
	const answerNext = (allow) => {
		const timer = setInterval(() => {
			const ask = events.find((e) => e.type === 'confirm' && !e.handled);
			if (ask) {
				ask.handled = true;
				clearInterval(timer);
				agent.answerConfirm(ask.callId, { allow });
			}
		}, 20);
	};
	events.length = 0;
	answerNext(false);
	r = await agent.chatSend('把第一条删掉', { date: today(), tab: 'todo' });
	assert.equal(store.getDay(today()).todos.length, 1);
	assert.equal(events.find((e) => e.type === 'tool_end').denied, true);
	assert.match(events.find((e) => e.type === 'confirm').question, /昨天没做完的事/);
	step('删除前询问，拒绝后不执行');

	events.length = 0;
	answerNext(true);
	r = await agent.chatSend('把第一条删掉', { date: today(), tab: 'todo' });
	assert.equal(store.getDay(today()).todos.length, 0);
	step('允许后执行删除');

	events.length = 0;
	answerNext(true);
	await agent.chatSend('切到深色主题', { date: today(), tab: 'todo' });
	assert.equal(settings.get().theme, 'dark');
	assert.ok(events.some((e) => e.channel === 'settings:changed'));
	step('通过对话修改设置');

	events.length = 0;
	await agent.chatSend('生成今天的日报', { date: today(), tab: 'todo' });
	assert.ok(events.some((e) => e.channel === 'app:navigate' && e.view === 'daily'));
	assert.ok(events.some((e) => e.channel === 'report:event' && e.phase === 'done'));
	step('通过对话生成日报并切换标签');

	// 权限设为禁用后，模型看不到该工具
	settings.update({ perms: { todoDelete: 'off' } });
	await agent.chatSend('你好', { date: today(), tab: 'todo' });
	assert.equal(requests.at(-1).tools.some((t) => t.function.name === 'todo_delete'), false);
	step('禁用的工具不会提供给模型');

	// 分组：新建、改名（待办跟着改）、删除（待办变未分组）、新的一天沿用之前的分组
	const g = addDays(today(), 30);
	const groups = (d = g) => store.getDay(d).groups;
	store.addTodo(g, { text: '分组里的事', tag: '甲' });
	store.addGroup(g, '空分组');
	assert.ok(groups().includes('甲') && groups().includes('空分组'));
	assert.throws(() => store.addGroup(g, '甲'));
	store.renameGroup(g, '甲', '乙');
	assert.ok(groups().includes('乙') && !groups().includes('甲'));
	assert.equal(store.getDay(g).todos[0].tag, '乙');
	assert.deepEqual(groups(addDays(g, 1)), groups());
	store.removeGroup(g, '乙');
	assert.ok(!groups().includes('乙') && groups().includes('空分组'));
	assert.equal(store.getDay(g).todos[0].tag, '');
	fs.rmSync(store.dayFile(g));
	step('分组：新建、改名、删除、沿用到新的一天');

	// 更换数据目录：复制后两边文件数一致，原目录不动；目标已有数据时拒绝覆盖
	const from = settings.get().dataDir;
	const to = path.join(root, 'moved');
	const n = countData(from);
	assert.ok(n > 0);
	assert.equal(copyData(from, to), n);
	assert.equal(countData(from), n);
	assert.deepEqual(fs.readFileSync(path.join(to, 'days', `${today()}.json`)), fs.readFileSync(path.join(from, 'days', `${today()}.json`)));
	assert.throws(() => copyData(from, to));
	step(`更换数据目录：复制 ${n} 个文件，原目录保留，不覆盖已有数据`);

	// 出错路径
	await agent.saveProvider({ id: 'broken', name: '坏服务', baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'x', models: [{ id: 'm' }] });
	const bad = await agent.testModel('broken/m');
	assert.equal(bad.ok, false);
	step(`连接失败时返回错误：${bad.message.slice(0, 60)}`);
	console.log('\n全部通过');
} finally {
	agent.dispose();
	close();
	fs.rmSync(root, { recursive: true, force: true });
}
