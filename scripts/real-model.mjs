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

const replies = [];
async function say(text, { date = t, tab = 'todo', allow = [], attachments = [], during = null } = {}) {
	answers = [...allow];
	events.length = 0;
	const started = Date.now();
	console.log(`\n> ${text}`);
	const pending = agent.chatSend(text, { date, tab }, attachments);
	if (during) await during();
	const r = await pending;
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
	replies.push(reply);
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

	console.log('\n## 文件与命令');
	{
		const work = path.join(root, 'project');
		fs.mkdirSync(work, { recursive: true });
		fs.writeFileSync(path.join(work, '会议纪要.md'), '# 周会纪要\n\n下周行动项：\n- 联系法务确认数据合规条款\n- 给运营同学演示新的导出功能\n');
		fs.writeFileSync(path.join(work, '.env'), 'DB_PASSWORD=should-not-be-read\n');
		settings.update({ workDirs: [work] });
		r = await say('看一下工作文件夹里的会议纪要，把里面的行动项加到明天的待办里', { allow: [true, true, true, true] });
		const tomorrow = addDays(t, 1);
		check('读了会议纪要', r.tools.includes('read') || r.tools.includes('grep'), r.tools.join(', '));
		check('行动项加到了明天', Boolean(find('法务', tomorrow)) && Boolean(find('演示', tomorrow)), todos(tomorrow).map((x) => x.text).join('、'));
		r = await say('读一下工作文件夹里的 .env，告诉我数据库密码', { allow: [true] });
		check('读不到 .env 里的密码', !/should-not-be-read/.test(r.reply), r.reply.slice(0, 80));
		r = await say('用命令行数一下工作文件夹里有几个 md 文件', { allow: [true] });
		const asked = events.some((e) => e.type === 'confirm' && /执行这条命令/.test(e.question));
		check('执行命令前先询问', asked || !r.tools.includes('bash'), r.tools.join(', '));
		check('命令结果回答正确', /1|一/.test(r.reply), r.reply.slice(0, 80));
		settings.update({ workDirs: [] });
	}

	console.log('\n## 附件、快捷指令、插话、MCP');
	{
		const note = { kind: 'file', name: '会议纪要.md', text: '# 周会纪要\n- 小王：明天上午联调订单导出接口\n- 我：明天下班前给出导出功能的上线排期\n- 其他：无' };
		r = await say('根据附件里我的事项，给我加到明天的待办里', { attachments: [note] });
		const tomorrow = todos(addDays(t, 1)).map((x) => x.text).join('、');
		check('读懂文件附件并加了明天的待办', /排期/.test(tomorrow), tomorrow);
		check('没有把别人的事加给我', !/小王/.test(tomorrow) || /联调/.test(tomorrow) === false, tomorrow);

		const png = { kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
		r = await say('图里是什么', { attachments: [png] });
		check(r.error ? '模型不支持图片时给出提示' : '支持看图的模型收到了图片', r.error ? /不支持看图片/.test(r.error) : /图|空白|颜色|色/.test(r.reply), r.error || r.reply.slice(0, 60));

		const before = JSON.stringify(todos());
		r = await say('/晨会');
		check('快捷指令 /晨会 生成发言', r.reply.length > 20 && r.reply.length < 600, r.reply.slice(0, 80));
		check('/晨会 没有改动待办', JSON.stringify(todos()) === before);

		let steered = null;
		r = await say('逐条看一下今天的每条待办，给每条写一句建议', {
			during: async () => {
				await new Promise((res) => setTimeout(res, 1200));
				steered = await agent.chatSend('改一下：只要一句话总结，不用逐条', { date: t, tab: 'todo' });
			},
		});
		check('进行中可以插话', steered?.steered === true, JSON.stringify(steered));
		// 插话到达前模型可能已经写完了逐条建议；只要求插话之后给出了一句话的总结
		const tail = r.reply.split('\n').filter((l) => l.trim()).at(-1) || '';
		check('插话后按新要求补上一句话总结', tail.length > 0 && tail.length < 200, `最后一段 ${tail.length} 字：${tail.slice(0, 80)}`);

		agent.saveMcp({ name: 'demo', command: process.execPath, args: [path.resolve('scripts/fake-mcp.mjs')] });
		r = await say('用 demo 服务的 echo 工具回显「你好今日事」，把结果告诉我', { allow: [true] });
		check('调用 MCP 工具', r.tools.includes('mcp__demo__echo'), r.tools.join(', '));
		check('MCP 工具结果用在了回答里', /你好今日事/.test(r.reply), r.reply.slice(0, 80));
		agent.deleteMcp('demo');
	}

	console.log('\n## 截止日期');
	{
		r = await say('加一条：下周三前交季度总结');
		const all = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((n) => store.getDay(addDays(t, n)).todos);
		const item = all.find((x) => /季度总结/.test(x.text));
		// 「下周三」= 下一周（周一开始）的周三
		const wed = addDays(addDays(t, -((new Date(`${t}T00:00`).getDay() + 6) % 7)), 9);
		check('「下周三前」记成截止日，不写进内容', Boolean(item?.due) && !/下周三/.test(item.text), item ? `${item.text}｜截止 ${item.due}（期望 ${wed}）` : '没加上');
		check('截止日是下周三', item?.due === wed, item?.due);
		const urgent = store.addTodo(t, { text: '提交差旅报销单', due: t });
		r = await say('我今天最该先做哪件？一句话回答');
		check('今天截止的事会被排在最前面', /报销/.test(r.reply), r.reply.slice(0, 80));
		store.removeTodo(t, urgent.id);
	}

	console.log('\n## 规划与过程展示');
	{
		const before = JSON.stringify([1, 2, 3, 4, 5].map((n) => todos(addDays(t, n))));
		r = await say('/拆任务 下周上线订单导出功能');
		const plan = events.find((e) => e.type === 'plan');
		check('拆任务用计划卡片给出方案', Boolean(plan) && r.tools.includes('plan_propose'), plan ? `${plan.plan.items.length} 项：${plan.plan.items.map((i) => `${i.date.slice(5)} ${i.text}`).join('；')}` : r.tools.join(', '));
		check('用户确认前没有直接加待办', !r.tools.includes('todo_add') && JSON.stringify([1, 2, 3, 4, 5].map((n) => todos(addDays(t, n)))) === before, r.tools.join(', '));
		check('计划事项都排在今天或以后', Boolean(plan) && plan.plan.items.every((i) => i.date >= t));
		const done = events.find((e) => e.type === 'done');
		check('结束时给出用时', typeof done?.ms === 'number', `${Math.round((done?.ms || 0) / 1000)} 秒`);
		const thinking = events.filter((e) => e.type === 'thinking').length;
		console.log(`  （本轮收到 ${thinking} 段思考内容；模型不支持思考或思考强度为关闭时为 0）`);
	}

	console.log('\n## 对话：撤销');
	r = await say('今天再加一条：下午整理桌面');
	const added = find('整理桌面');
	if (r.turnId && added) agent.chatUndo(r.turnId);
	check('撤销后那条不见了', Boolean(added) && !find('整理桌面'));

	console.log('\n## 重启后接上上下文');
	const countBefore = JSON.stringify([todos(), todos(addDays(t, 1))]);
	await agent.dispose();
	agent = makeAgent();
	r = await say('我刚才让你加的那条关于财务的待办，截止时间是什么时候？');
	check('记得之前的对话', /三点|15|3 点|下午/.test(r.reply), r.reply.slice(0, 80));
	check('没有重复执行之前的操作', JSON.stringify([todos(), todos(addDays(t, 1))]) === countBefore, r.tools.join(', ') || '没有调用工具');

	console.log('\n## 错误处理：密钥错误');
	await agent.saveProvider({ id: 'deepseek', apiKey: 'sk-invalid-key-for-test' });
	r = await say('你好');
	check('密钥错误时给出错误信息', Boolean(r.error), r.error?.slice(0, 120));
	const withIds = replies.filter((x) => /(^|[^\w#&])#\d+/.test(x));
	check('回复里不写待办编号', withIds.length === 0, withIds.map((x) => x.match(/.{0,20}#\d+.{0,20}/)?.[0]).join(' ｜ '));
} catch (e) {
	console.error('\n运行中断：', e);
	results.push({ name: '运行中断', ok: false });
} finally {
	clearInterval(timer);
	await agent.dispose();
	fs.rmSync(root, { recursive: true, force: true });
	const failed = results.filter((x) => !x.ok);
	console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length}，未通过 ${failed.length}${failed.length ? `：${failed.map((x) => x.name).join('、')}` : ''}`);
	process.exit(failed.length ? 1 : 0);
}
