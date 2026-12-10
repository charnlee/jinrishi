// 界面截图检查：用临时数据目录和假模型服务启动真实应用，依次操作并截图。
// 用法：npx electron scripts/shot.mjs <输出目录>
// 设置环境变量 JINRISHI_DEMO=1 时改为生成 README 用的展示截图（npm run readme-shots）。
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeModel } from './fake-model.mjs';

const out = path.resolve(process.argv[2] || 'shots');
fs.mkdirSync(out, { recursive: true });
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jinrishi-shot-'));
process.env.JINRISHI_USER_DIR = userDir;
process.env.JINRISHI_PLAIN_KEYS = '1'; // 截图不碰系统钥匙串
const fake = await startFakeModel();
const demo = process.env.JINRISHI_DEMO === '1';

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const now = new Date();
const today = fmt(now);
const yesterday = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
const iso = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).toISOString();
const write = (file, json) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(json, null, 2));
};
write(path.join(userDir, 'data/days', `${yesterday}.json`), { date: yesterday, nextId: 3, todos: [{ id: 1, text: '更新订单导出的接口文档', tag: '订单导出', done: false, note: '', createdAt: iso(9, 0), doneAt: '', carriedTo: today }, { id: 2, text: '首页加载优化上线', tag: '性能', done: true, note: '首屏由 2.4 秒降到 1.6 秒', createdAt: iso(9, 0), doneAt: iso(17, 0) }] });
write(path.join(userDir, 'data/days', `${today}.json`), {
	date: today,
	nextId: 6,
	todos: [
		{ id: 1, text: '更新订单导出的接口文档', tag: '订单导出', done: false, note: '', createdAt: iso(9, 0), doneAt: '', originDate: yesterday },
		{ id: 2, text: '修复导出页的 2 个样式问题', tag: '订单导出', done: false, note: '', createdAt: iso(9, 5), doneAt: '' },
		{ id: 3, text: '准备周五的迭代复盘材料', tag: '团队', done: false, note: '', createdAt: iso(9, 6), doneAt: '' },
		{ id: 4, text: '订单导出功能提测', tag: '订单导出', done: true, note: '已提测，遗留 2 个样式问题', createdAt: iso(9, 7), doneAt: iso(11, 20) },
		{ id: 5, text: '参加 Q1 需求评审', tag: '规划', done: true, note: '', createdAt: iso(9, 8), doneAt: iso(15, 5) },
	],
});
write(path.join(userDir, 'agent/models.json'), { providers: { [demo ? 'demo' : 'fake']: { name: demo ? '演示' : '假服务', baseUrl: fake.baseUrl, api: 'openai-completions', apiKey: 'sk-test', models: [{ id: 'fake-model', name: demo ? 'demo-model' : 'fake-model', input: ['text'], contextWindow: 128000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } });
write(path.join(userDir, 'settings.json'), { quickAddShortcut: '' });

await import('../electron/main.js');
// 注意：ESM 入口里不能在顶层 await app.whenReady()，Electron 要等入口模块执行完才会触发 ready。
app.whenReady().then(async () => {
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	let win;
	for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(100);
	const errors = [];
	win.webContents.on('console-message', (event) => {
		if (event.level === 'error' || event.level === 'warning') errors.push(`${event.level}: ${event.message}`);
	});
	if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
	const js = (code) => win.webContents.executeJavaScript(code, true);
	const shot = async (name) => {
		await sleep(350);
		fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
		console.log(`shot ${name}`);
	};
	const click = (selector, textIncludes) =>
		js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${textIncludes ? `e.textContent.includes(${JSON.stringify(textIncludes)})` : 'true'}); if (!el) return 'NOT FOUND: ${selector} ${textIncludes || ''}'; el.click(); return 'ok'; })()`).then((r) => r !== 'ok' && errors.push(r));
	const type = (selector, text) =>
		js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
	const waitIdle = async () => {
		for (let i = 0; i < 100; i++) {
			await sleep(150);
			if (!(await js(`Boolean(document.querySelector('.busy, .step.run'))`))) return;
		}
		errors.push('timeout waiting for idle');
	};

	const enter = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	const say = async (text) => {
		await type('.chat-box textarea', text);
		await js(`document.querySelector('.send').click()`);
	};
	const toggleChat = () => js(`document.querySelector('[aria-label="打开或关闭助手"]').click()`);
	const toggleTheme = () => js(`document.querySelector('[aria-label="切换浅色 / 深色主题"]').click()`);
	// README 展示截图：每张图突出一个功能
	const demoFlow = async () => {
		await sleep(800);
		await click('.btn', '新建分组');
		await sleep(200);
		await type('.tgroup-head.creating input', '个人');
		await enter('.tgroup-head.creating input');
		await sleep(500);
		await type('.tgroup-add input', '预约体检');
		await enter('.tgroup-add input');
		await sleep(400);
		await js(`document.activeElement.blur()`);
		await js(`document.querySelector('[aria-label="折叠分组「规划」"]').click()`);
		await sleep(500);
		await shot('todo');
		await toggleChat();
		await say('加一条：周五前提交报销单');
		await waitIdle();
		await say('把接口文档那条删掉');
		await sleep(1500);
		await js(`document.activeElement.blur()`);
		await shot('chat-tools');
		await click('.step-ask .btn', '拒绝');
		await waitIdle();
		await js(`document.querySelector('[aria-label="新对话"]').click()`);
		await sleep(400);
		await say('今天还剩什么没做？');
		await waitIdle();
		await js(`document.activeElement.blur()`);
		await sleep(600);
		await shot('chat-markdown');
		await toggleTheme();
		await sleep(500);
		await shot('dark');
		await toggleTheme();
		await toggleChat();
		await click('.seg button', '日报');
		await sleep(400);
		await click('.btn', '生成日报');
		for (let i = 0; i < 60 && !(await js(`[...document.querySelectorAll('.btn')].some((b) => b.textContent.includes('复制'))`)); i++) await sleep(150);
		await sleep(500);
		await shot('report');
		await js(`document.querySelector('[aria-label="设置"]').click()`);
		await sleep(800);
		await shot('settings');
	};

	try {
		if (demo) return await demoFlow();
		await sleep(800);
		await shot('1-todo');
		const enter_ = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
		await js(`document.querySelector('[aria-label="折叠分组「团队」"]').click()`);
		await click('.btn', '新建分组');
		await sleep(200);
		await type('.tgroup-head.creating input', '个人');
		await enter('.tgroup-head.creating input');
		await sleep(500);
		await type('.tgroup-add input', '预约体检');
		await enter('.tgroup-add input');
		await sleep(600);
		console.log('groups', await js(`[...document.querySelectorAll('.tgroup')].map((g) => g.getAttribute('aria-label') + ':' + g.querySelectorAll('.todo').length + (g.querySelector('.tgroup-body.collapsed') ? '(折叠)' : '')).join(' | ')`));
		await shot('1b-groups');
			await js(`document.querySelector('[aria-label="打开或关闭助手"]').click()`);
		await type('.chat-box textarea', '加一条：周五前提交报销单');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		await shot('2-chat-add');
		await type('.chat-box textarea', '把接口文档那条删掉');
		await js(`document.querySelector('.send').click()`);
		await sleep(1500);
		await shot('3-chat-confirm');
		await click('.step-ask .btn', '允许');
		await waitIdle();
		await click('.step-head', '添加待办');
		await shot('4-chat-after-delete');
		await type('.chat-box textarea', '生成今天的日报');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		await shot('5-daily-report');
		await click('.seg button', '周报');
		await shot('6-weekly-empty');
		await js(`document.querySelector('[aria-label="设置"]').click()`);
		await sleep(300);
		await sleep(500);
		await shot('7-settings');
		await click('.btn', '添加模型服务');
		await js(`document.querySelector('.content').scrollTo({ top: 150, behavior: 'instant' })`);
		await shot('8-settings-provider');
		await js(`document.querySelector('[aria-label="切换浅色 / 深色主题"]').click()`);
		await js(`document.querySelector('[aria-label="返回"]').click()`);
		await sleep(400);
		await click('.seg button', '待办');
		await sleep(400);
		await shot('9-dark');
		await js(`document.querySelector('[aria-label="切换浅色 / 深色主题"]').click()`);
		await js(`document.querySelector('[aria-label="新对话"]').click()`);
		await sleep(400);
		await type('.chat-box textarea', '今天还剩什么没做？');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		await sleep(600);
		await shot('10-chat-markdown');
		const before = await js(`document.querySelector('.chat').offsetWidth`);
		await js(`(() => { const h = document.querySelector('.chat-resizer'); const x = h.getBoundingClientRect().left; h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x })); window.dispatchEvent(new PointerEvent('pointermove', { clientX: x - 180 })); window.dispatchEvent(new PointerEvent('pointerup', { clientX: x - 180 })); })()`);
		await sleep(300);
		console.log('chat width', before, '->', await js(`document.querySelector('.chat').offsetWidth`), 'saved', await js(`localStorage.getItem('toduo.chatWidth')`));
		await shot('11-chat-wide');
	} catch (e) {
		errors.push(String(e.stack || e));
	} finally {
		console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no errors');
		fake.close();
		fs.rmSync(userDir, { recursive: true, force: true });
		app.exit(errors.length ? 1 : 0);
	}
});
