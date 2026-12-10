// 用真实模型把核心流程跑一遍：连接测试、日报、周报、对话里的各种待办操作、确认、重启后接上下文、错误处理。
// 密钥从项目根目录的 .env 读取（不会打印），数据放在临时目录，不碰你自己的数据。
// 用法：node scripts/real-model.mjs [模型，默认 deepseek/deepseek-flash]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent } from '../electron/agent.js';
import { addDays, SettingsStore, Store, today } from '../electron/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
	fs
		.readFileSync(path.join(here, '..', '.env'), 'utf8')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith('#') && line.includes('='))
		.map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '')]),
);
const key = env.deepseek_api_key || env.DEEPSEEK_API_KEY;
if (!key) throw new Error('.env 里没有 deepseek_api_key');
const modelRef = process.argv[2] || 'deepseek/deepseek-flash';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jinrishi-real-'));
const settings = new SettingsStore(path.join(root, 'settings.json'), path.join(root, 'data'));
const store = new Store(() => settings.get());

// 演示数据：昨天一条没做完（今天会顺延过来）、一条做完；今天几条分在不同项目里
const t = today();
const y = addDays(t, -1);
store.addTodo(y, { text: '更新订单导出的接口文档', tag: '订单导出' });
store.updateTodo(y, store.addTodo(y, { text: '首页加载优化上线', tag: '性能' }).id, { done: true, note: '首屏由 2.4 秒降到 1.6 秒' });
store.getDay(t); // 触发顺延
store.addTodo(t, { text: '准备周五的迭代复盘材料', tag: '团队' });
store.addTodo(t, { text: '修复导出页的 2 个样式问题', tag: '订单导出' });
store.updateTodo(t, store.addTodo(t, { text: '订单导出功能提测', tag: '订单导出' }).id, { done: true, note: '已提测，遗留 2 个样式问题' });
store.updateTodo(t, store.addTodo(t, { text: '参加 Q1 需求评审', tag: '规划' }).id, { done: true });

const events = [];
const makeAgent = () => new Agent({ agentDir: path.join(root, 'agent'), store, settings, emit: (channel, payload) => events.push({ channel, ...payload }) });
let agent = makeAgent();

const results = [];
const check = (name, ok, detail = '') => {
	results.push({ name, ok });
	console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `：${detail}` : ''}`);
};
const todos = (date = t) => store.getDay(date).todos;
const find = (text, date = t) => todos(date).find((x) => x.text.includes(text));
// 自动回答确认：按顺序取 answers 里的答案
let answers = [];
const timer = setInterval(() => {
	const ask = events.find((e) => e.type === 'confirm' && !e.handled);
	if (!ask) return;
	ask.handled = true;
	const allow = answers.length ? answers.shift() : false;
	console.log(`  ? 确认：${ask.question} → ${allow ? '允许' : '拒绝'}`);
	agent.answerConfirm(ask.callId, { allow });
}, 30);

async function say(text, { date = t, tab = 'todo', allow = [] } = {}) {
	answers = [...allow];
	events.length = 0;
	const started = Date.now();
	console.log(`\n> ${text}`);
	const r = await agent.chatSend(text, { date, tab });
	const chat = events.filter((e) => e.channel === 'chat:event');
	for (const e of chat.filter((e) => e.type === 'tool_start')) {
		const end = chat.find((x) => x.type === 'tool_end' && x.callId === e.callId);
		const status = !end ? '未结束' : end.denied ? '已拒绝' : end.isError ? `出错：${end.result}` : '完成';
		console.log(`  · ${e.tool} ${JSON.stringify(e.args)} → ${status}`);
	}
	const reply = chat
		.filter((e) => e.type === 'text')
		.map((e) => e.delta)
		.join('')
		.trim();
	console.log(`  « ${reply.replace(/\n+/g, ' ⏎ ').slice(0, 400)}`);
	console.log(`  （${((Date.now() - started) / 1000).toFixed(1)} 秒${r.error ? `，错误：${r.error}` : ''}）`);
	return { ...r, reply, tools: chat.filter((e) => e.type === 'tool_start').map((e) => e.tool) };
}

try {
	console.log(`模型：${modelRef}\n数据目录：${root}`);
	await agent.saveProvider({ id: 'deepseek', apiKey: key });
	settings.update({ chatModel: modelRef, reportModel: '' });

	console.log('\n## 连接测试');
	const test = await agent.testModel(modelRef);
	check('测试连接', test.ok, test.message);

	console.log('\n## 日报');
	let started = Date.now();
	const daily = await agent.generateReport({ type: 'daily', date: t });
	console.log(daily.content.replace(/^/gm, '  | '));
	check('日报生成', daily.content.length > 50, `${daily.content.length} 字，${((Date.now() - started) / 1000).toFixed(1)} 秒`);
	check('日报提到了完成的事', /提测/.test(daily.content) && /需求评审/.test(daily.content));
	check('日报提到了顺延的事', /接口文档/.test(daily.content));
	check('日报没有编造不存在的事项', !/报销|预算/.test(daily.content));

	console.log('\n## 对话：添加');
	let r = await say('加一条：明天下午三点前把季度预算表发给财务，归到团队');
	const budget = find('预算', addDays(t, 1)) || find('预算');
	check('添加待办', Boolean(budget), budget ? `${budget.text} #${budget.tag}，加在 ${find('预算', addDays(t, 1)) ? '明天' : '今天'}` : '没找到');
	check('归到了团队', budget?.tag === '团队');

	console.log('\n## 对话：完成并写备注');
	r = await say('修复样式问题那条我做完了，备注写：两处都修好了，已提交');
	const fixed = find('样式问题');
	check('标记完成', fixed?.done === true);
	check('写了备注', /修好/.test(fixed?.note || ''), fixed?.note);

	console.log('\n## 对话：删除，先拒绝');
	const before = todos().length;
	r = await say('把复盘材料那条删了', { allow: [false] });
	check('拒绝后没有删除', todos().length === before && Boolean(find('复盘材料')));
	check('拒绝后回复里说明了没删', !/已删除|删掉了/.test(r.reply) || /没有|未|取消/.test(r.reply), r.reply.slice(0, 60));

	console.log('\n## 对话：删除，允许');
	r = await say('还是删掉吧', { allow: [true] });
	check('允许后删除', !find('复盘材料'));

	console.log('\n## 对话：只问不改');
	const snapshot = JSON.stringify(todos());
	r = await say('今天还剩什么没做？');
	check('只读问题没有改动数据', JSON.stringify(todos()) === snapshot);
	check('回答提到了剩下的事', /接口文档/.test(r.reply), r.reply.slice(0, 80));

	console.log('\n## 对话：生成周报');
	r = await say('帮我生成本周周报');
	const weekly = store.getReport('weekly', store.reportKey('weekly', t));
	check('周报已生成', Boolean(weekly?.content), weekly ? `${weekly.content.length} 字` : '没有');
	check('切换到了周报页', events.some((e) => e.channel === 'app:navigate' && e.view === 'weekly'));
	if (weekly) console.log(weekly.content.replace(/^/gm, '  | '));

	console.log('\n## 对话：撤销');
	r = await say('再加一条：周五下午整理桌面');
	const added = find('整理桌面');
	if (r.turnId && added) agent.chatUndo(r.turnId);
	check('撤销后那条不见了', Boolean(added) && !find('整理桌面'));

	console.log('\n## 重启后接上上下文');
	const countBefore = JSON.stringify([todos(), todos(addDays(t, 1))]);
	agent.dispose();
	agent = makeAgent();
	r = await say('我刚才让你加的那条关于财务的待办，截止时间是什么时候？');
	check('记得之前的对话', /三点|15|3 点|下午/.test(r.reply), r.reply.slice(0, 80));
	check('没有重复执行之前的操作', JSON.stringify([todos(), todos(addDays(t, 1))]) === countBefore, r.tools.join(', ') || '没有调用工具');

	console.log('\n## 错误处理：密钥错误');
	await agent.saveProvider({ id: 'deepseek', apiKey: 'sk-invalid-key-for-test' });
	r = await say('你好');
	check('密钥错误时给出错误信息', Boolean(r.error), r.error?.slice(0, 120));
} catch (e) {
	console.error('\n运行中断：', e);
	results.push({ name: '运行中断', ok: false });
} finally {
	clearInterval(timer);
	agent.dispose();
	fs.rmSync(root, { recursive: true, force: true });
	const failed = results.filter((x) => !x.ok);
	console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length}，未通过 ${failed.length}${failed.length ? `：${failed.map((x) => x.name).join('、')}` : ''}`);
	process.exit(failed.length ? 1 : 0);
}
