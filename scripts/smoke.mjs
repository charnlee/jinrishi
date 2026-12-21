// 冒烟测试：不启动界面，用一个本地假模型服务把「数据层 + 内置 pi + 工具」整条链路跑一遍。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../electron/agent.js';
import { startFakeModel } from './fake-model.mjs';
import { parseDue } from '../electron/due.js';
import { execFileSync } from 'node:child_process';
import { run as cli } from '../electron/cli.js';
import { cliStatus, installCli, refreshCli, uninstallCli } from '../electron/cli-install.js';
import { SettingsStore, Store, today, addDays, copyData, countData, migrateUserDir, isDate } from '../electron/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jinrishi-smoke-'));
const settings = new SettingsStore(path.join(root, 'settings.json'), path.join(root, 'data'));
const store = new Store(() => settings.get());

const { requests, auths, baseUrl, close } = await startFakeModel();

const events = [];
// 假的加密器，用来走一遍「密钥加密保存」的路径
const secrets = { encrypt: (text) => Buffer.from(`enc:${text}`).toString('base64'), decrypt: (data) => Buffer.from(data, 'base64').toString().slice(4) };
const agent = new Agent({ agentDir: path.join(root, 'agent'), store, settings, secrets, emit: (channel, payload) => events.push({ channel, ...payload }) });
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

	// 提前建好了「今天」的文件（例如昨天就给今天加了待办），到了今天照样要顺延
	{
		const dir = fs.mkdtempSync(path.join(root, 'carry-'));
		const s2 = new SettingsStore(path.join(dir, 'settings.json'), path.join(dir, 'data'));
		const st = new Store(() => s2.get());
		const prev = addDays(today(), -1);
		const todo = (id, text) => ({ id, text, tag: '', done: false, note: '', createdAt: '', doneAt: '' });
		// 直接写文件模拟：昨天有一条没做完；「今天」的文件是昨天提前建的，还没做过顺延
		fs.mkdirSync(path.join(dir, 'data', 'days'), { recursive: true });
		fs.writeFileSync(st.dayFile(prev), JSON.stringify({ date: prev, nextId: 2, groups: [], todos: [todo(1, '昨天没做完')] }));
		fs.writeFileSync(st.dayFile(today()), JSON.stringify({ date: today(), nextId: 2, groups: [], todos: [todo(1, '昨天就加好的今天的事')] }));
		const texts = st.getDay(today()).todos.map((t) => t.text);
		assert.ok(texts.includes('昨天没做完') && texts.includes('昨天就加好的今天的事'), texts.join('、'));
		assert.equal(st.getDay(today()).todos.length, 2); // 再读一次不会重复顺延
	}
	step('今天的文件提前建好时也会顺延，且只顺延一次');

	// 截止日期：识别说法、增改清除、顺延时带上并把要紧的排前面、日历计数、报告素材
	{
		const fri = '2026-12-11'; // 周五
		const cases = [
			['周五前提交报销单', '提交报销单', '2026-12-11'],
			['提交报销单 截止下周三', '提交报销单', '2026-12-16'],
			['报销单（截止 12月20日）', '报销单', '2026-12-20'],
			['报销单下周一前交', '报销单交', '2026-12-14'],
			['月底前把发票贴好', '把发票贴好', '2026-12-31'],
			['1/5前续费域名', '续费域名', '2027-01-05'],
			['下午三点前把预算表发给财务', '下午三点前把预算表发给财务', ''],
			['上线前检查配置', '上线前检查配置', ''],
			['周五前', '周五前', ''],
			['截止 2027-02-30 测试', '截止 2027-02-30 测试', ''],
		];
		for (const [input, text, due] of cases) assert.deepEqual(parseDue(input, fri), { text, due }, input);

		const dir = fs.mkdtempSync(path.join(root, 'due-'));
		const s3 = new SettingsStore(path.join(dir, 'settings.json'), path.join(dir, 'data'));
		const st = new Store(() => s3.get());
		const prev = addDays(today(), -1);
		st.addTodo(prev, { text: '普通的事' });
		st.addTodo(prev, { text: '交周报', due: prev }); // 昨天截止，没做完 → 逾期
		st.addTodo(prev, { text: '写方案', due: addDays(today(), 3) });
		const t = st.addTodo(today(), { text: '明天前回复邮件' });
		assert.equal(t.text, '回复邮件');
		assert.equal(t.due, addDays(today(), 1));
		assert.equal(st.addTodo(today(), { text: '明天前不识别', due: '' }).due, undefined); // 显式传空就不识别
		assert.throws(() => st.addTodo(today(), { text: 'x', due: '2026-02-30' }), /截止日期格式不对/);
		assert.equal(st.updateTodo(today(), t.id, { due: '' }).due, undefined);
		assert.equal(st.updateTodo(today(), t.id, { text: '后天前回复邮件' }).due, addDays(today(), 2));
		assert.equal(st.getDay(today()).todos.find((x) => x.id === t.id).text, '回复邮件');
		assert.equal(st.updateTodo(today(), t.id, { text: '回复所有邮件' }).due, addDays(today(), 2)); // 没写截止就保留原来的

		const carried = st.getDay(today()).todos.filter((x) => x.originDate === prev);
		assert.deepEqual(carried.map((x) => x.text), ['交周报', '写方案', '普通的事']); // 逾期的排最前，其余保持原来的先后
		assert.equal(carried[0].due, prev);
		assert.equal(carried[2].due, undefined);
		// 顺延走的旧份不重复计数：每个截止日只算最新那一份
		const week = st.weekSummary(today());
		const month = st.monthSummary(today());
		const countOn = (d) => (month.days.find((x) => x.date === d) || {}).due;
		assert.equal(countOn(prev), 1);
		assert.equal(countOn(addDays(today(), 2)), 1);
		assert.equal(week.days.reduce((n, d) => n + d.due, 0) >= 1, true);
		assert.match(st.dayDigest(today()), /交周报（截止 .*已逾期 1 天/);
		st.updateTodo(today(), carried[0].id, { done: true });
		assert.equal(st.monthSummary(today()).days.find((x) => x.date === prev).due, 0); // 做完就不算了
	}
	step('截止日期：识别「周五前」等说法、增改清除、顺延带上且逾期的排前面、日历计数、报告素材');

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
	assert.ok(store.getDay(today()).todos.some((t) => t.text === '提交报销单' && t.tag === '团队'));
	const kinds = events.filter((e) => e.channel === 'chat:event').map((e) => e.type);
	assert.deepEqual(kinds.filter((k) => k !== 'text'), ['start', 'tool_start', 'tool_end', 'done']);
	assert.ok(kinds.includes('text'));
	assert.ok(events.find((e) => e.type === 'done').canUndo);
	const toolNames = requests.at(-1).tools.map((t) => t.function.name);
	assert.ok(toolNames.includes('todo_delete') && toolNames.includes('settings_update'));
	step(`对话调用工具添加待办（模型可见 ${toolNames.length} 个工具）`);

	agent.chatUndo(r.turnId);
	assert.equal(store.getDay(today()).todos.some((t) => t.text === '提交报销单'), false);
	step('撤销本轮更改');

	// 撤销较早的一轮时，如果那一天之后又被改过，拒绝撤销，不能把后来的改动一起抹掉
	r = await agent.chatSend('加一条：周五前提交报销单', { date: today(), tab: 'todo' });
	const later = store.addTodo(today(), { text: '之后手动加的一条' });
	assert.throws(() => agent.chatUndo(r.turnId), /不能撤销/);
	assert.ok(store.getDay(today()).todos.some((t) => t.id === later.id));
	store.removeTodo(today(), later.id);
	store.removeTodo(today(), store.getDay(today()).todos.find((t) => t.text === '提交报销单').id);
	step('之后又有改动时拒绝撤销，不会抹掉后来的改动');

	// 不存在的日期一律拒绝
	assert.equal(isDate('2025-02-29'), false);
	assert.equal(isDate('2025-13-01'), false);
	assert.equal(isDate('2024-02-29'), true);
	step('拒绝 2 月 30 日这类不存在的日期');

	// 需要确认的操作：先拒绝，再允许
	const answerNext = (allow, always = false) => {
		const timer = setInterval(() => {
			const ask = events.find((e) => e.type === 'confirm' && !e.handled);
			if (ask) {
				ask.handled = true;
				clearInterval(timer);
				agent.answerConfirm(ask.callId, { allow, always });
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

	// 助手：todo_add 带截止日，环境信息里能看到近期截止的事
	events.length = 0;
	await agent.chatSend(`TOOL {"name":"todo_add","args":{"text":"交季度材料","due":"${addDays(today(), 2)}"}}`, { date: today(), tab: 'todo' });
	{
		const added = store.getDay(today()).todos.find((t) => t.text === '交季度材料');
		assert.equal(added?.due, addDays(today(), 2));
		assert.match(events.find((e) => e.type === 'tool_end').result, /截止 .*还剩 2 天/);
		await agent.chatSend('你好', { date: today(), tab: 'todo' });
		assert.match(JSON.stringify(requests.at(-1)), /近 7 天内截止或已逾期的未完成待办.*交季度材料/);
		store.removeTodo(today(), added.id);
	}
	step('助手：添加待办时可以带截止日，并且知道近期要截止的事');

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

	// 选过「本次对话都允许」后把权限改回「每次询问」：必须重新被问到
	settings.update({ perms: { todoDelete: 'auto' } });
	await agent.chatSend('你好', { date: today(), tab: 'todo' });
	agent.alwaysAllow.add('todoDelete'); // 相当于用户点过「本次对话都允许」
	assert.equal(await agent.confirm('c1', 'todoDelete', '删吗？'), true);
	settings.update({ perms: { todoDelete: 'ask' } });
	await agent.chatSend('你好', { date: today(), tab: 'todo' }); // 权限变了，会话重建
	assert.equal(agent.alwaysAllow.has('todoDelete'), false);
	events.length = 0;
	answerNext(false);
	agent.turn = { id: 999, denied: new Set() };
	assert.equal(await agent.confirm('c2', 'todoDelete', '删吗？'), false);
	agent.turn = null;
	assert.ok(events.some((e) => e.type === 'confirm'), '权限改回每次询问后应当再次询问');
	step('权限改回「每次询问」后，「本次对话都允许」不再生效');

	// 保存模型服务不会打断对话、不清空撤销记录
	settings.update({ perms: { todoDelete: 'ask' } });
	r = await agent.chatSend('加一条：周五前提交报销单', { date: today(), tab: 'todo' });
	await agent.saveProvider({ id: 'extra', name: '另一个', baseUrl, api: 'openai-completions', apiKey: 'sk-x', models: [{ id: 'm' }] });
	// 假模型看到「报销」就会加一条，重建会话时附带的历史里也有这个词，所以这里按数量比较
	const countBefore = store.getDay(today()).todos.length;
	agent.chatUndo(r.turnId);
	assert.equal(store.getDay(today()).todos.length, countBefore - 1);
	await agent.deleteProvider('extra');
	step('保存模型服务后撤销记录仍然可用');

	// 同一篇报告不能同时生成两份；会话建好之前点「停止」也有效
	const p1 = agent.generateReport({ type: 'daily', date: today() });
	await assert.rejects(agent.generateReport({ type: 'daily', date: today() }), /正在生成中/);
	assert.equal(agent.reportProgress('daily', today()).generating, true);
	await p1;
	const p2 = agent.generateReport({ type: 'daily', date: today() });
	await agent.abortReport('daily', today());
	await assert.rejects(p2, /已停止/);
	assert.equal(agent.reportProgress('daily', today()).generating, false);
	step('同一篇报告不会并发生成，生成前停止也有效');

	// ---- 文件与命令工具 ----
	{
		const work = fs.mkdtempSync(path.join(os.tmpdir(), 'jinrishi-work-'));
		fs.writeFileSync(path.join(work, 'notes.md'), '# 项目笔记\n下周要上线订单导出\n');
		fs.writeFileSync(path.join(work, '.env'), 'A=1\nSECRET_TOKEN=sk-should-not-leak\n');
		fs.writeFileSync(path.join(root, 'outside.txt'), '不在允许范围内的文件');
		fs.symlinkSync(path.join(root, 'outside.txt'), path.join(work, 'link.txt'));
		settings.update({ workDirs: [work], perms: { fileRead: 'auto', fileWrite: 'ask', shell: 'ask' } });
		// 让假模型调用某个工具，返回这次调用的结果文字
		const useTool = async (name, args) => {
			events.length = 0;
			await agent.chatSend(`TOOL ${JSON.stringify({ name, args })}`, { date: today(), tab: 'todo' });
			const end = events.find((e) => e.type === 'tool_end');
			assert.ok(end, `${name} 没有被调用`);
			return { result: String(end.result), denied: end.denied, isError: end.isError };
		};
		// 最近一次带工具的请求（生成报告的请求不带工具）
		const names = () => [...requests].reverse().find((r) => r.tools)?.tools.map((t) => t.function.name) ?? [];
		await agent.chatSend('你好', { date: today(), tab: 'todo' });

		assert.ok(['read', 'ls', 'find', 'grep', 'edit', 'write', process.platform === 'win32' ? 'powershell' : 'bash'].every((n) => names().includes(n)), names().join());
		assert.match((await useTool('read', { path: 'notes.md' })).result, /下周要上线订单导出/);
		step('文件工具：可以读工作文件夹里的文件（相对路径）');

		assert.match((await useTool('read', { path: path.join(root, 'outside.txt') })).result, /不在允许的文件夹里/);
		assert.match((await useTool('read', { path: 'link.txt' })).result, /不在允许的文件夹里/); // 符号链接指向外面
		assert.match((await useTool('read', { path: '.env' })).result, /密钥或凭据/);
		assert.match((await useTool('read', { path: path.join(root, 'agent', 'keys.json') })).result, /应用自己的配置/);
		assert.match((await useTool('read', { path: '~/.ssh/id_rsa' })).result, /拒绝访问/);
		const grep = await useTool('grep', { pattern: 'SECRET|项目', path: '.' });
		assert.match(grep.result, /notes\.md/);
		assert.doesNotMatch(grep.result, /sk-should-not-leak/);
		// 带上下文时，周围的行是「文件-行号- 内容」格式，同样不能带出 .env
		const ctx = await useTool('grep', { pattern: '^A=', context: 3, path: '.' });
		assert.doesNotMatch(ctx.result, /sk-should-not-leak|\.env/, ctx.result);
		assert.match((await useTool('find', { pattern: '../**/*.txt' })).result, /不能跳出搜索目录/);
		assert.match((await useTool('grep', { pattern: 'x', glob: '/etc/*' })).result, /不能跳出搜索目录/);
		step('文件工具：越界、符号链接、.env、API Key、~/.ssh 一律拒绝，搜索结果不带出 .env');

		answerNext(false);
		const w1 = await useTool('write', { path: 'plan.md', content: '计划' });
		assert.equal(fs.existsSync(path.join(work, 'plan.md')), false);
		assert.ok(w1.denied || /拒绝/.test(w1.result));
		answerNext(true);
		await useTool('write', { path: 'plan.md', content: '计划\n第二行' });
		assert.equal(fs.readFileSync(path.join(work, 'plan.md'), 'utf8'), '计划\n第二行');
		assert.ok(events.some((e) => e.type === 'confirm' && /新建文件 .*plan\.md.*2 行/.test(e.question)));
		assert.equal(events.find((e) => e.type === 'confirm').preview, '+ 计划\n+ 第二行');
		assert.deepEqual(events.find((e) => e.type === 'done').changes.files.map((f) => path.basename(f)), ['plan.md']);
		// 改动很多时预览会截断，并写明还有多少行没显示
		answerNext(false);
		await useTool('edit', { path: 'plan.md', edits: [{ oldText: '计划', newText: Array.from({ length: 300 }, (_, i) => `第 ${i} 行`).join('\n') }] });
		assert.match(events.find((e) => e.type === 'confirm').preview, /还有 \d+ 行改动没有显示/);
		const dayFile = path.relative(work, store.dayFile(today()));
		assert.match((await useTool('write', { path: store.dayFile(today()), content: '{}' })).result, /数据目录/);
		assert.ok(dayFile);
		step('修改文件：先询问，拒绝就不写；数据目录里的待办文件不能直接改');

		process.env.FAKE_PROVIDER_API_KEY = 'sk-env-should-not-leak';
		answerNext(true);
		const sh = await useTool(process.platform === 'win32' ? 'powershell' : 'bash', { command: 'pwd; env' });
		const ask = events.find((e) => e.type === 'confirm');
		assert.equal(ask.allowAlways, false); // 执行命令不提供「本次对话都允许」
		assert.match(ask.question, /pwd; env/);
		assert.match(sh.result, new RegExp(path.basename(work)));
		assert.doesNotMatch(sh.result, /sk-env-should-not-leak/);
		delete process.env.FAKE_PROVIDER_API_KEY;
		step('执行命令：每条都询问、在工作文件夹里执行、不带出环境变量里的密钥');

		settings.update({ perms: { fileRead: 'off', fileWrite: 'off', shell: 'off' } });
		await agent.chatSend('你好', { date: today(), tab: 'todo' });
		assert.equal(names().some((n) => ['read', 'write', 'edit', 'bash', 'powershell', 'grep'].includes(n)), false);
		settings.update({ perms: { fileRead: 'auto', fileWrite: 'ask', shell: 'ask' }, workDirs: [] });
		step('文件与命令工具可以在设置里禁用');
	}

	// ---- 对话过程：思考、耗时与改动汇总、计划卡片、确认预览 ----
	{
		const permsBefore = settings.get().perms;
		settings.update({ perms: { todoWrite: 'auto', settings: 'auto' } });
		events.length = 0;
		await agent.chatSend('THINK 今天先做什么', { date: today(), tab: 'todo' });
		const types = events.filter((e) => e.channel === 'chat:event').map((e) => e.type);
		assert.ok(types.includes('thinking_start') && types.includes('thinking_end'), types.join());
		assert.equal(events.filter((e) => e.type === 'thinking').map((e) => e.delta).join(''), '先看看今天有哪些待办，再按轻重缓急排个序。');
		assert.ok(types.indexOf('thinking_start') < types.indexOf('text'));
		step('思考过程：推送思考内容，先于正文开始');

		events.length = 0;
		const before = store.getDay(today()).todos.length;
		await agent.chatSend('加一条：周五前提交报销单', { date: today(), tab: 'todo' });
		const done = events.find((e) => e.type === 'done');
		assert.ok(done.ms >= 0 && typeof done.ms === 'number');
		assert.deepEqual(done.changes.todos.map((t) => [t.kind, t.text, t.date]), [['added', '提交报销单', today()]]);
		assert.equal(store.getDay(today()).todos.length, before + 1);
		events.length = 0;
		await agent.chatSend('切到深色主题', { date: today(), tab: 'todo' });
		assert.deepEqual(events.find((e) => e.type === 'done').changes.settings, ['theme']);
		settings.update({ theme: 'light' });
		step('每轮结束给出用时和改动汇总（新增待办、改了设置）');

		events.length = 0;
		await agent.chatSend('帮我把上线拆一下', { date: today(), tab: 'todo' });
		const plan = events.find((e) => e.type === 'plan');
		assert.ok(plan, events.map((e) => e.type).join());
		assert.equal(plan.plan.items.length, 3);
		assert.equal(plan.plan.items[0].date, addDays(today(), 1));
		assert.equal(events.find((e) => e.type === 'done').changes.todos.length, 0); // 计划卡片本身不改数据
		events.length = 0;
		await agent.chatSend('坏日期的计划', { date: today(), tab: 'todo' });
		assert.equal(events.some((e) => e.type === 'plan'), false);
		assert.match(events.find((e) => e.type === 'tool_end').result, /日期不对.*下周一/);
		step('计划卡片：模型给出跨天计划，用户确认前不改数据；日期不对时报回给模型');
		settings.update({ perms: permsBefore });
	}

	// ---- 附件、斜杠命令、插话、MCP、账号登录 ----
	{
		const lastUser = () => {
			const msgs = [...requests].reverse().find((r) => r.tools)?.messages ?? [];
			return [...msgs].reverse().find((m) => m.role === 'user');
		};
		const userText = (m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text || '').join(''));

		// 文本文件附件：内容附在消息后面；二进制文件拒绝
		const work = fs.mkdtempSync(path.join(os.tmpdir(), 'jinrishi-att-'));
		fs.writeFileSync(path.join(work, '会议纪要.md'), '- 周三前给出排期\n');
		fs.writeFileSync(path.join(work, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
		const { readAttachment } = await import('../electron/attachments.js');
		const file = readAttachment(path.join(work, '会议纪要.md'));
		assert.throws(() => readAttachment(path.join(work, 'bin.dat')), /不是文本文件/);
		r = await agent.chatSend('看看这个', { date: today(), tab: 'todo' }, [file]);
		assert.equal(r.error, null);
		assert.match(userText(lastUser()), /看看这个[\s\S]*<附件 文件名="会议纪要\.md">[\s\S]*周三前给出排期/);
		assert.match(JSON.stringify(agent.transcript.at(-2)), /附件：会议纪要\.md/);
		step('上传文件：文本内容附在消息里，二进制文件拒绝');

		// 图片：模型不支持就提示；支持看图的模型收到图片
		const png = { kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }; // 1×1 的真 PNG
		r = await agent.chatSend('图里是什么', { date: today(), tab: 'todo' }, [png]);
		assert.match(r.error || '', /不支持看图片/);
		await agent.saveProvider({ id: 'fake', name: '假服务', baseUrl, api: 'openai-completions', models: [{ id: 'fake-model' }, { id: 'fake-vision', images: true }] });
		assert.equal((await agent.listModels()).find((m) => m.ref === 'fake/fake-vision').images, true);
		settings.update({ chatModel: 'fake/fake-vision' });
		r = await agent.chatSend('图里是什么', { date: today(), tab: 'todo' }, [png]);
		assert.equal(r.error, null);
		assert.ok(lastUser().content.some((c) => c.type === 'image_url' && c.image_url.url.startsWith('data:image/png;base64,')), JSON.stringify(lastUser().content.map((c) => c.type || c)).slice(0, 300) + JSON.stringify(lastUser().content).slice(-300));
		await assert.rejects(agent.chatSend('x', { date: today(), tab: 'todo' }, [{ kind: 'image', name: 'x.svg', mimeType: 'image/svg+xml', data: 'AAAA' }]), /不支持的图片格式/);
		settings.update({ chatModel: 'fake/fake-model' });
		step('上传图片：不支持看图的模型会提示，支持的模型收到图片');

		// 斜杠命令
		r = await agent.chatSend('/晨会 重点说导出功能', { date: today(), tab: 'todo' });
		assert.match(userText(lastUser()), /晨会发言[\s\S]*重点说导出功能/);
		assert.doesNotMatch(userText(lastUser()), /\$ARGUMENTS/);
		r = await agent.chatSend('/拆任务 上线订单导出', { date: today(), tab: 'todo' });
		assert.match(userText(lastUser()), /拆成几个[\s\S]*上线订单导出[\s\S]*计划卡片/);
		await agent.chatSend('/不存在的指令', { date: today(), tab: 'todo' });
		assert.match(userText(lastUser()), /\/不存在的指令$/);
		settings.update({ prompts: [{ name: 'a b', body: 'x' }, { name: '/周报', description: '', body: '写周报 $ARGUMENTS' }, { name: '周报', body: '重复' }] });
		assert.deepEqual(settings.get().prompts.map((p) => p.name), ['周报']);
		step('斜杠命令：展开模板和参数；不认识的原样发送；设置里名称校验、去重');

		// 插话：上一条还在进行时再发，送进同一轮
		events.length = 0;
		const slow = agent.chatSend('SLOW 先想一下', { date: today(), tab: 'todo' });
		await new Promise((resolve) => setTimeout(resolve, 250));
		const steer = await agent.chatSend('顺便把报销也加上', { date: today(), tab: 'todo' });
		assert.equal(steer.steered, true);
		const first = await slow;
		assert.equal(first.error, null);
		assert.equal(steer.turnId, first.turnId);
		assert.ok(events.some((e) => e.type === 'steer' && e.text === '顺便把报销也加上'));
		assert.ok(requests.some((q) => JSON.stringify(q.messages).includes('顺便把报销也加上')), '插话没有送到模型');
		assert.ok(store.getDay(today()).todos.some((t) => t.text === '提交报销单'));
		assert.match(agent.transcript.at(-2).text, /（插话）顺便把报销也加上/);
		// 以「/」开头的插话也能送达，不会被当成 pi 的命令
		const slow2 = agent.chatSend('SLOW 再想一下', { date: today(), tab: 'todo' });
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal((await agent.chatSend('/mcp 为什么没连上', { date: today(), tab: 'todo' })).steered, true);
		await slow2;
		assert.ok(requests.some((q) => JSON.stringify(q.messages).includes('/mcp 为什么没连上')));
		step('插话：进行中发的消息进入同一轮，模型接着处理');

		// MCP：接入一个本地服务器，工具出现在对话里，调用前询问
		agent.saveMcp({ name: 'demo', command: process.execPath, args: [path.resolve('scripts/fake-mcp.mjs')] });
		assert.throws(() => agent.saveMcp({ name: 'bad name', command: 'x' }), /名称只能用/);
		assert.throws(() => agent.saveMcp({ name: 'my__cal', command: 'x' }), /不能连续两个/);
		assert.throws(() => agent.saveMcp({ name: 'demo', command: 'other' }), /已经有叫「demo」/);
		assert.equal(agent.listMcp()[0].command, process.execPath);
		assert.throws(() => agent.saveMcp({ name: 'x', url: 'ftp://a' }), /http/);
		assert.equal(fs.statSync(path.join(root, 'agent', 'mcp.json')).mode & 0o077, 0);
		// 检查连接和发消息同时触发会话重建：只建一个会话，只启动一个 MCP 进程
		const { execSync: ps } = await import('node:child_process');
		const mcpProcs = () => ps('ps -A -o pid,ppid,command').toString().split('\n').filter((l) => l.includes('fake-mcp.mjs') && l.includes(String(process.pid))).length;
		const [, concurrent] = await Promise.all([agent.mcpStatus(), agent.chatSend('你好', { date: today(), tab: 'todo' })]);
		assert.equal(concurrent.error, null);
		assert.equal(agent.sessions.size, 1);
		assert.equal(mcpProcs(), 1);
		const status = await agent.mcpStatus();
		assert.deepEqual(status, [{ name: 'demo', tools: ['echo'] }]);
		const names = () => [...requests].reverse().find((q) => q.tools)?.tools.map((t) => t.function.name) ?? [];
		await agent.chatSend('你好', { date: today(), tab: 'todo' });
		assert.ok(names().includes('mcp__demo__echo'), names().join());
		assert.equal(names().some((n) => ['codemode', 'tool_search'].includes(n)), false);
		const useTool = async (name, args) => {
			events.length = 0;
			await agent.chatSend(`TOOL ${JSON.stringify({ name, args })}`, { date: today(), tab: 'todo' });
			return events.find((e) => e.type === 'tool_end');
		};
		answerNext(false);
		let end = await useTool('mcp__demo__echo', { text: '你好' });
		assert.ok(end.denied || /拒绝/.test(end.result), JSON.stringify(end));
		assert.ok(events.some((e) => e.type === 'confirm' && /demo/.test(e.question)));
		answerNext(true);
		end = await useTool('mcp__demo__echo', { text: '你好' });
		assert.match(end.result, /echo: 你好/);
		assert.ok(events.some((e) => e.type === 'tool_start' && e.label === 'demo · echo'));
		settings.update({ perms: { mcp: 'off' } });
		await agent.chatSend('你好', { date: today(), tab: 'todo' });
		assert.equal(names().some((n) => n.startsWith('mcp__')), false);
		settings.update({ perms: { mcp: 'ask' } });
		agent.deleteMcp('demo');
		await agent.chatSend('你好', { date: today(), tab: 'todo' });
		await Promise.all([...agent.closings]);
		const { execSync } = await import('node:child_process');
		const alive = () => execSync('ps -A -o pid,ppid,command').toString().split('\n').filter((l) => l.includes('fake-mcp.mjs') && l.includes(String(process.pid)));
		for (let i = 0; i < 20 && alive().length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
		assert.deepEqual(alive(), [], 'MCP 服务器进程没有结束');
		assert.equal(names().some((n) => n.startsWith('mcp__')), false);
		step('MCP：工具出现在对话里，调用前询问，拒绝不执行；可以禁用、删除');

		// MCP 服务器的登录令牌：加密存在应用目录，不写到 ~/.pi
		const { EncryptedAuthBackend } = await import('../electron/mcp.js');
		const authFile = path.join(root, 'agent', 'mcp-auth.json');
		const backend = new EncryptedAuthBackend(authFile, { encode: (t) => agent.encodeKey(t), decode: (e) => agent.decodeKey(e), write: (f, t) => fs.writeFileSync(f, t, { mode: 0o600 }) });
		await backend.withLockAsync(async () => ({ result: null, next: JSON.stringify({ demo: { tokens: { access_token: 'mcp-tok-secret' } } }) }));
		assert.doesNotMatch(fs.readFileSync(authFile, 'utf8'), /mcp-tok-secret/);
		assert.match(backend.withLock((cur) => ({ result: cur })), /mcp-tok-secret/);
		step('MCP 登录令牌加密保存在应用目录');

		// 订阅账号：可登录的服务列表；凭据加密保存；登录过程中的提问能取消
		const accounts = await agent.listAccounts();
		assert.ok(accounts.some((a) => a.id === 'github-copilot') && accounts.some((a) => a.id === 'openai-codex'), accounts.map((a) => a.id).join());
		assert.equal(accounts.some((a) => a.id === 'anthropic'), false);
		await agent.credentials.modify('test-provider', async () => ({ type: 'oauth', access: 'tok-secret-123', refresh: 'r', expires: Date.now() + 1e6 }));
		assert.doesNotMatch(fs.readFileSync(path.join(root, 'agent', 'accounts.json'), 'utf8'), /tok-secret-123/);
		assert.equal((await agent.credentials.read('test-provider')).access, 'tok-secret-123');
		await agent.credentials.delete('test-provider');
		assert.equal(await agent.credentials.read('test-provider'), undefined);
		events.length = 0;
		const login = agent.login('github-copilot');
		let ask;
		for (let i = 0; i < 100 && !ask; i++) {
			await new Promise((resolve) => setTimeout(resolve, 30));
			ask = events.find((e) => e.channel === 'login:event' && e.type === 'prompt');
		}
		assert.ok(ask, `登录没有发出提问：${JSON.stringify(events.filter((e) => e.channel === 'login:event'))}`);
		agent.loginCancel(ask.loginId);
		await assert.rejects(login, /取消/);
		assert.equal(agent.logins.size, 0);
		assert.ok(events.some((e) => e.type === 'prompt_closed' && e.promptId === ask.promptId));
		// 还没收到登录编号时按服务 id 取消；取消后可以再次登录
		const early = agent.login('github-copilot');
		agent.loginCancel('github-copilot');
		await assert.rejects(early, /取消/);
		assert.equal(agent.logins.size, 0);
		const again = agent.login('github-copilot');
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(agent.logins.size, 1);
		agent.loginCancel('github-copilot');
		await assert.rejects(again, /取消/);
		step(`订阅账号：${accounts.length} 个服务可登录，凭据加密保存，登录可取消`);
	}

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

	// 对话记录：重启后（新建一个 Agent）界面消息能读回，模型的第一条消息里带上之前的问答，之后不再重复带
	agent.saveHistory([{ id: 1, role: 'user', text: '你好' }]);
	const restarted = new Agent({ agentDir: path.join(root, 'agent'), store, settings, secrets, emit: () => {} });
	assert.deepEqual(restarted.loadHistory(), [{ id: 1, role: 'user', text: '你好' }]);
	const lastPrompt = () => JSON.stringify(requests.filter((r) => r.messages.at(-1).role === 'user').at(-1).messages.at(-1)); // 最近一条由用户消息触发的请求
	await restarted.chatSend('随便说点什么', { date: today(), tab: 'todo' });
	assert.ok(lastPrompt().includes('之前的对话记录') && lastPrompt().includes('顺便把报销也加上'), lastPrompt().slice(0, 300));
	await restarted.chatSend('再说一句', { date: today(), tab: 'todo' });
	assert.ok(!lastPrompt().includes('之前的对话记录'));
	restarted.clearChat();
	assert.deepEqual(restarted.loadHistory(), []);
	assert.equal(restarted.transcriptDigest(), '');
	// 失败的轮次不进记录；撤销的轮次在记录里标明；记录里有坏条目也不出错
	await restarted.saveProvider({ id: 'down', name: '挂了', baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'x', models: [{ id: 'm' }] });
	settings.update({ chatModel: 'down/m' });
	const failedTurn = await restarted.chatSend('加一条：失败的请求', { date: today(), tab: 'todo' });
	assert.ok(failedTurn.error);
	assert.ok(!restarted.transcriptDigest().includes('失败的请求'));
	settings.update({ chatModel: 'fake/fake-model' });
	const undoTurn = await restarted.chatSend('加一条：周五前提交报销单', { date: today(), tab: 'todo' });
	restarted.chatUndo(undoTurn.turnId);
	assert.match(restarted.transcriptDigest(), /被用户撤销/);
	restarted.dispose();
	const chatFile = path.join(root, 'agent', 'chat.json');
	const saved = JSON.parse(fs.readFileSync(chatFile, 'utf8'));
	fs.writeFileSync(chatFile, JSON.stringify({ ...saved, transcript: [null, 42, ...saved.transcript] }));
	const tolerant = new Agent({ agentDir: path.join(root, 'agent'), store, settings, secrets, emit: () => {} });
	assert.match(tolerant.transcriptDigest(), /报销/);
	assert.ok(tolerant.turnSeq >= undoTurn.turnId); // 编号接着往下排
	tolerant.clearChat();
	tolerant.dispose();
	step('对话记录保存：重启后可读回，并让模型接上之前的上下文；失败轮次不记、撤销会标明');

	// API Key：不以明文出现在任何配置文件里；旧版写在 models.json 里的明文密钥启动时会被搬走并加密
	const readAll = (dir) => fs.readFileSync(path.join(dir, 'models.json'), 'utf8') + fs.readFileSync(path.join(dir, 'keys.json'), 'utf8');
	assert.ok(!readAll(path.join(root, 'agent')).includes('sk-test'));
	const legacyDir = path.join(root, 'legacy-agent');
	fs.mkdirSync(legacyDir);
	fs.writeFileSync(path.join(legacyDir, 'models.json'), JSON.stringify({ providers: { old: { name: '旧', baseUrl, api: 'openai-completions', apiKey: 'sk-legacy-key', models: [{ id: 'm' }] } } }));
	const legacy = new Agent({ agentDir: legacyDir, store, settings, secrets, emit: () => {} });
	assert.ok(!readAll(legacyDir).includes('sk-legacy-key'));
	assert.equal(legacy.getKey('old'), 'sk-legacy-key');
	assert.equal((await legacy.listProviders())[0].hasKey, true);
	assert.equal((await legacy.testModel('old/m')).ok, true);
	assert.equal(auths.at(-1), 'Bearer sk-legacy-key'); // 发给模型服务的是真实密钥
	assert.ok(!Object.values(process.env).includes('sk-legacy-key')); // 密钥不进环境变量
	legacy.dispose();
	step('API Key 加密保存，旧的明文密钥自动迁移，不进环境变量');

	// 钥匙串出问题时：加密失败不影响启动（退回明文）；解不开时编辑服务不会删掉已存的密钥
	const brokenDir = path.join(root, 'broken-agent');
	fs.mkdirSync(brokenDir);
	fs.writeFileSync(path.join(brokenDir, 'models.json'), JSON.stringify({ providers: { b: { name: 'B', baseUrl, api: 'openai-completions', apiKey: 'sk-b', models: [{ id: 'm' }] } } }));
	const failing = { encrypt: () => { throw new Error('钥匙串被拒绝'); }, decrypt: () => { throw new Error('钥匙串被拒绝'); } };
	const noEncrypt = new Agent({ agentDir: brokenDir, store, settings, secrets: failing, emit: () => {} });
	assert.equal(noEncrypt.getKey('b'), 'sk-b');
	noEncrypt.dispose();
	fs.writeFileSync(path.join(brokenDir, 'keys.json'), JSON.stringify({ b: { enc: true, value: 'xxxx' } }));
	const locked = new Agent({ agentDir: brokenDir, store, settings, secrets: failing, emit: () => {} });
	assert.equal(locked.getKey('b'), '');
	await locked.saveProvider({ id: 'b', name: 'B2', baseUrl, api: 'openai-completions', models: [{ id: 'm' }] });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(brokenDir, 'keys.json'), 'utf8')).b, { enc: true, value: 'xxxx' });
	locked.dispose();
	// keys.json 损坏：先备份再继续，不会悄悄覆盖
	fs.writeFileSync(path.join(brokenDir, 'keys.json'), '{"b": {"enc": tru');
	const corrupt = new Agent({ agentDir: brokenDir, store, settings, secrets, emit: () => {} });
	assert.ok(fs.readdirSync(brokenDir).some((f) => f.startsWith('keys.json.broken-')));
	corrupt.dispose();
	step('钥匙串失败不影响启动、不误删密钥，密钥文件损坏时先备份');

	// 内置服务商只填 API Key：models.json 里不留空条目（pi 不接受），但服务列表和可用模型里都有它
	const builtinDir = path.join(root, 'builtin-agent');
	fs.mkdirSync(builtinDir);
	fs.writeFileSync(path.join(builtinDir, 'models.json'), JSON.stringify({ providers: { deepseek: { apiKey: 'sk-old-plain' } } }));
	const bi = new Agent({ agentDir: builtinDir, store, settings, secrets, emit: () => {} });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(builtinDir, 'models.json'), 'utf8')).providers, {});
	assert.ok((await bi.listProviders()).some((p) => p.id === 'deepseek' && p.kind === 'builtin' && p.hasKey));
	assert.ok((await bi.listModels()).some((m) => m.provider === 'deepseek' && m.configured));
	await bi.saveProvider({ id: 'deepseek', apiKey: 'sk-new' });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(builtinDir, 'models.json'), 'utf8')).providers, {});
	assert.equal(bi.getKey('deepseek'), 'sk-new');
	await bi.deleteProvider('deepseek');
	assert.ok(!(await bi.listProviders()).some((p) => p.id === 'deepseek'));
	bi.dispose();
	step('内置服务商只填密钥时配置有效，可在列表里看到和删除');

	// 手动排序：挪到另一条前面 / 后面，并跟随它的分组
	const s = addDays(today(), 40);
	const ids = ['一', '二', '三'].map((text, i) => store.addTodo(s, { text, tag: i === 2 ? '丙' : '' }).id);
	const order = () => store.getDay(s).todos.map((t) => t.text).join('');
	assert.equal(order(), '三二一');
	store.moveTodo(s, ids[0], ids[2], false);
	assert.equal(order(), '一三二');
	assert.equal(store.getDay(s).todos[0].tag, '丙');
	store.moveTodo(s, ids[0], ids[1], true);
	assert.equal(order(), '三二一');
	assert.equal(store.getDay(s).todos[2].tag, '');
	fs.rmSync(store.dayFile(s));
	step('手动排序：挪动位置并跟随分组');

	// 撤销删除：放回原位、保留编号；期间别的改动不受影响
	{
		const u = addDays(today(), 41);
		const a = store.addTodo(u, { text: '甲', tag: '组' });
		const b = store.addTodo(u, { text: '乙', tag: '组' });
		const c = store.addTodo(u, { text: '丙' });
		const texts = () => store.getDay(u).todos.map((t) => t.text).join('');
		assert.equal(texts(), '丙乙甲');
		const removed = store.removeTodo(u, b.id);
		assert.equal(JSON.stringify(Object.keys(removed)).includes('removedAt'), false); // 不会被写进文件
		store.updateTodo(u, c.id, { done: true }); // 删除之后又改了别的
		store.restoreTodo(u, removed, removed.removedAt);
		assert.equal(texts(), '丙乙甲');
		assert.equal(store.getDay(u).todos.find((t) => t.text === '乙').id, b.id);
		assert.equal(store.getDay(u).todos.find((t) => t.text === '丙').done, true);
		assert.throws(() => store.restoreTodo(u, removed, removed.removedAt), /已经恢复过/);
		// 撤销删除分组：分组回到原位，只把当时移出、现在仍未分组的待办放回去
		store.addGroup(u, '后');
		const groupsBefore = store.getDay(u).groups;
		const info = store.removeGroup(u, '组');
		assert.equal(store.getDay(u).groups.includes('组'), false);
		store.updateTodo(u, a.id, { tag: '后' }); // 删除之后用户把「甲」挪去了别的组
		store.restoreGroup(u, info);
		assert.deepEqual(store.getDay(u).groups, groupsBefore);
		assert.equal(store.getDay(u).todos.find((t) => t.id === b.id).tag, '组');
		assert.equal(store.getDay(u).todos.find((t) => t.id === a.id).tag, '后');
		fs.rmSync(store.dayFile(u));
	}
	step('撤销删除：放回原位，不覆盖之后的改动');

	// 应用改名：旧数据目录整体迁到新目录，设置里的数据路径跟着改
	const oldDir = path.join(root, 'Toduo');
	const newDir = path.join(root, 'Jinrishi');
	fs.mkdirSync(path.join(oldDir, 'data/days'), { recursive: true });
	fs.writeFileSync(path.join(oldDir, 'data/days/2026-01-01.json'), '{}');
	fs.writeFileSync(path.join(oldDir, 'settings.json'), JSON.stringify({ dataDir: path.join(oldDir, 'data'), theme: 'dark' }));
	assert.equal(migrateUserDir(oldDir, newDir), true);
	assert.ok(!fs.existsSync(oldDir) && fs.existsSync(path.join(newDir, 'data/days/2026-01-01.json')));
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8')), { dataDir: path.join(newDir, 'data'), theme: 'dark' });
	assert.equal(migrateUserDir(oldDir, newDir), false);
	// 改名失败（目标位置被一个普通文件占住）：抛错，旧目录和其中的设置保持原样
	const old2 = path.join(root, 'Toduo2');
	const blocked = path.join(root, 'blocked', 'Jinrishi');
	fs.mkdirSync(old2);
	fs.writeFileSync(path.join(root, 'blocked'), 'x');
	const original = JSON.stringify({ dataDir: path.join(old2, 'data') });
	fs.writeFileSync(path.join(old2, 'settings.json'), original);
	assert.throws(() => migrateUserDir(old2, blocked));
	assert.equal(fs.readFileSync(path.join(old2, 'settings.json'), 'utf8'), original);
	step('应用改名：旧数据目录迁移到新目录，失败时原样保留');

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

	// ---- 命令行 jrs ----
	{
		const env = { JINRISHI_USER_DIR: root };
		const D = addDays(today(), 40);
		const jrs = (...args) => cli(args, { env });
		const ok = (...args) => {
			const r = jrs(...args);
			assert.equal(r.code, 0, `jrs ${args.join(' ')} → ${r.err}`);
			return args.includes('--json') ? JSON.parse(r.out) : r.out;
		};
		const a = ok('add', '-d', D, '补充单元测试 #开发', '--json').added[0];
		assert.deepEqual([a.text, a.tag, a.done, a.source], ['补充单元测试', '开发', false, 'CLI']);
		const b = ok('add', '-d', D, '--done', '修复登录页白屏', '--from', 'Claude Code', '--note', '原因：缓存\n已加测试', '--json').added[0];
		assert.deepEqual([b.done, b.source, b.note], [true, 'Claude Code', '原因：缓存\n已加测试']);
		assert.ok(b.doneAt);
		// 和应用共用数据：应用这边马上能看到
		assert.equal(store.getDay(D).todos.find((t) => t.id === b.id).source, 'Claude Code');
		// 内容里写截止日会识别；--due 用说法
		const c = ok('add', '-d', D, '周五前交季度总结', '--json').added[0];
		assert.equal(c.text, '交季度总结');
		assert.ok(isDate(c.due));
		assert.equal(ok('edit', '-d', D, String(c.id), '--due', '2027-01-08', '--json').edit[0].due, '2027-01-08');
		assert.equal(ok('edit', '-d', D, String(c.id), '--no-due', '--json').edit[0].due, '');
		// 从标准输入批量添加，去掉列表符号
		const many = cli(['add', '-d', D, '--tag', '文档'], { env, stdin: '- 整理接口文档\n- [ ] 约设计评审\n\n2. 看性能报告\n' });
		assert.equal(many.code, 0, many.err);
		const list = ok('list', '-d', D, '--tag', '文档', '--json');
		assert.deepEqual(list.todos.map((t) => t.text).sort(), ['整理接口文档', '看性能报告', '约设计评审'].sort());
		// 用内容找待办；有歧义要报错，不能乱改
		assert.equal(ok('done', '-d', D, '单元测试', '--json').done[0].done, true);
		const amb = jrs('done', '-d', D, '整理接口文档', '约设计');
		assert.equal(amb.code, 0, amb.err);
		const noMatch = jrs('done', '-d', D, '不存在的事', '#9999');
		assert.equal(noMatch.code, 1);
		ok('add', '-d', D, '评审 A');
		ok('add', '-d', D, '评审 B');
		const two = jrs('rm', '-d', D, '评审');
		assert.equal(two.code, 1);
		assert.match(two.err, /对应了 3 条待办，请改用编号/);
		// 有一个找不到就什么都不改
		const before = store.snapshotDay(D);
		assert.equal(jrs('rm', '-d', D, '评审 A', '没有这条').code, 1);
		assert.equal(store.snapshotDay(D), before);
		assert.equal(ok('rm', '-d', D, '评审 A', '--json').rm[0].text, '评审 A');
		assert.equal(ok('undone', '-d', D, '#' + a.id, '--json').undone[0].done, false);
		// 用法错误退出码 2，JSON 模式下也输出错误
		assert.equal(jrs('foo').code, 2);
		assert.equal(jrs('list', '--bad').code, 2);
		assert.equal(jrs('add', '-d', '下辈子', 'x').code, 2);
		assert.equal(JSON.parse(jrs('done', '-d', D, '9999', '--json').out).error.includes('9999'), true);
		assert.ok(ok('deadlines').length > 0);
		assert.match(ok('help'), /jrs add/);
		assert.match(ok('guide'), /jrs add --done/);
		// 文字输出
		assert.match(ok('list', '-d', D), /\[x\] 修复登录页白屏/);

		// 安装脚本：放进临时目录，用 node 代替 Electron 真正运行一次
		const bin = path.join(root, 'bin');
		const opts = { dir: bin, exe: process.execPath, cli: path.resolve('electron/cli.js'), userDir: root };
		assert.equal(cliStatus(opts).installed, false);
		const st = installCli(opts);
		assert.ok(st.installed && st.current);
		const out = execFileSync(st.file, ['list', '-d', D, '--json'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.homedir() } });
		assert.ok(JSON.parse(out).todos.some((t) => t.text === '修复登录页白屏'));
		// 应用换了位置：启动时自动改路径；没装过的不会被装上
		refreshCli({ ...opts, cli: path.resolve('electron/./cli.js') + '' });
		refreshCli({ ...opts, exe: '/Applications/新位置/今日事' });
		assert.match(fs.readFileSync(st.file, 'utf8'), /新位置/);
		const ghost = path.join(root, 'bin2');
		refreshCli({ ...opts, dir: ghost });
		assert.equal(fs.existsSync(ghost), false);
		// 找不到应用时给出提示
		let msg = '';
		try {
			execFileSync(st.file, ['list'], { encoding: 'utf8', stdio: 'pipe' });
		} catch (e) {
			msg = String(e.stderr);
		}
		assert.match(msg, /找不到今日事/);
		// 别人的同名程序不覆盖、不删除
		uninstallCli(opts);
		assert.equal(fs.existsSync(st.file), false);
		fs.writeFileSync(st.file, '#!/bin/sh\necho other\n');
		assert.throws(() => installCli(opts), /别的程序/);
		uninstallCli(opts);
		assert.equal(fs.readFileSync(st.file, 'utf8'), '#!/bin/sh\necho other\n');
		// 本进程写的文件能认出来，外部改过就不算
		const f = store.dayFile(D);
		store.mutate(D, () => {});
		assert.equal(store.isOwnWrite(f), true);
		ok('add', '-d', D, '外部加的');
		assert.equal(store.isOwnWrite(f), false);
		step('命令行 jrs：增删改查、批量添加、按内容找待办、错误码、安装脚本、识别外部改动');
	}

	// 出错路径
	await agent.saveProvider({ id: 'broken', name: '坏服务', baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'x', models: [{ id: 'm' }] });
	const bad = await agent.testModel('broken/m');
	assert.equal(bad.ok, false);
	step(`连接失败时返回错误：${bad.message.slice(0, 60)}`);
	console.log('\n全部通过');
} finally {
	await agent.dispose();
	close();
	fs.rmSync(root, { recursive: true, force: true });
}
