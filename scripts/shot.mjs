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
process.env.JINRISHI_CLI_DIR = path.join(userDir, 'bin'); // 命令行工具装到临时目录，不碰 ~/.local/bin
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
		{ id: 1, text: '更新订单导出的接口文档', tag: '订单导出', done: false, note: '', createdAt: iso(9, 0), doneAt: '', originDate: yesterday, ...(demo ? {} : { due: yesterday }) },
		{ id: 2, text: '修复导出页的 2 个样式问题', tag: '订单导出', done: false, note: '', createdAt: iso(9, 5), doneAt: '', ...(demo ? {} : { due: today }) },
		{ id: 3, text: '准备周五的迭代复盘材料', tag: '团队', done: false, note: '', createdAt: iso(9, 6), doneAt: '', ...(demo ? {} : { due: fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3)) }) },
		{ id: 4, text: '订单导出功能提测', tag: '订单导出', done: true, note: '已提测，遗留 2 个样式问题', createdAt: iso(9, 7), doneAt: iso(11, 20) },
		{ id: 5, text: '参加 Q1 需求评审', tag: '规划', done: true, note: '', createdAt: iso(9, 8), doneAt: iso(15, 5) },
	],
});
write(path.join(userDir, 'agent/models.json'), { providers: { [demo ? 'demo' : 'fake']: { name: demo ? '演示' : '假服务', baseUrl: fake.baseUrl, api: 'openai-completions', apiKey: 'sk-test', models: [{ id: 'fake-model', name: demo ? 'demo-model' : 'fake-model', input: ['text', 'image'], contextWindow: 128000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }, ...(demo ? [] : [{ id: 'fake-model-2', name: 'fake-model-2', reasoning: true, input: ['text'], contextWindow: 128000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }])] } } });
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
	// 等元素出现（最多 3 秒）：动画、异步渲染时固定的 sleep 不够稳
	const waitFor = async (selector) => {
		for (let i = 0; i < 30 && !(await js(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)); i++) await sleep(100);
	};
	const type = async (selector, text) =>
		(await waitFor(selector),
		js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`));
	const waitIdle = async () => {
		for (let i = 0; i < 100; i++) {
			await sleep(150);
			if (!(await js(`Boolean(document.querySelector('.status-line, .tl-row.tl-step.run'))`))) return;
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
		if (!demo) {
			// 外部 Agent 用命令行加待办：应用开着时列表要自己刷新，并标出来源；用完删掉，不影响后面的场景
			const { execFileSync } = await import('node:child_process');
			const jrs = (...args) => execFileSync(process.execPath, [path.resolve('electron/cli.js'), ...args], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
			jrs('add', '--done', '修复登录页白屏', '--tag', '订单导出', '--from', 'Claude Code');
			jrs('add', '补充登录模块的单元测试', '--due', '周五', '--from', 'Codex');
			let seen = false;
			for (let i = 0; i < 30 && !(seen = await js(`document.body.innerText.includes('补充登录模块的单元测试')`)); i++) await sleep(100);
			if (!seen) errors.push('命令行加的待办没有自动出现在列表里');
			const chips = await js(`[...document.querySelectorAll('.tag.source')].map((e) => e.textContent).join('|')`);
			if (chips !== 'Codex|Claude Code' && chips !== 'Claude Code|Codex') errors.push(`来源标签：${chips}`);
			await shot('1e-cli-added');
			jrs('rm', '修复登录页白屏', '补充登录模块的单元测试');
			for (let i = 0; i < 30 && (await js(`document.body.innerText.includes('补充登录模块的单元测试')`)); i++) await sleep(100);
			if (await js(`document.body.innerText.includes('补充登录模块的单元测试')`)) errors.push('命令行删除后列表没有刷新');
		}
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

		// 截止日期：输入「后天前…」自动识别；点标签可以改日期
		await type('#new-todo', '后天前交方案');
		await enter('#new-todo');
		await sleep(500);
		const dueTags = await js(`[...document.querySelectorAll('.todo')].map((r) => r.querySelector('.todo-text')?.textContent + '=' + (r.querySelector('.tag.due')?.textContent || '')).join(' | ')`);
		console.log('due', dueTags);
		for (const want of ['交方案=周', '更新订单导出的接口文档=已逾期 1 天', '修复导出页的 2 个样式问题=今天截止']) if (!dueTags.includes(want)) errors.push(`截止标签缺少 ${want}：${dueTags}`);
		if (!(await js(`Boolean(document.querySelector('.cal-day.has-due.due-over'))`))) errors.push('日历上没有标出逾期的截止日');
		await shot('1c-due');
		await js(`[...document.querySelectorAll('.todo')].find((r) => r.textContent.includes('交方案')).querySelector('.tag.due').click()`);
		await sleep(300);
		if (!(await js(`Boolean(document.querySelector('.due-edit input[type=date]'))`))) errors.push('点截止标签没有出现日期选择');
		await shot('1d-due-edit');
		await js(`document.querySelector('.due-clear').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.querySelector('.due-clear').click()`);
		await sleep(400);
		if (await js(`[...document.querySelectorAll('.todo')].find((r) => r.textContent.includes('交方案')).querySelector('.tag.due') !== null`)) errors.push('清除截止日后标签还在');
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
		await click('.trace-head', '步操作');
		await sleep(300);
		await click('.tl-head', '添加');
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
		await js(`[...document.querySelectorAll('h2')].find((h) => h.textContent === '文件与命令')?.scrollIntoView({ block: 'start' })`);
		await shot('7b-settings-files');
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

		// 「+」：鼠标移上去出菜单，移进菜单里不消失
		const rect = (sel) => js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
		const plus = await rect('.add-btn');
		win.webContents.sendInputEvent({ type: 'mouseMove', x: plus.x, y: plus.y });
		await sleep(200);
		if (!(await js(`Boolean(document.querySelector('.add-pop'))`))) errors.push('鼠标移到「+」上没有出现菜单');
		const item = await rect('.add-pop button:last-child');
		win.webContents.sendInputEvent({ type: 'mouseMove', x: plus.x + 4, y: Math.round((plus.y + item.y) / 2) });
		win.webContents.sendInputEvent({ type: 'mouseMove', x: item.x, y: item.y });
		await sleep(200);
		if (!(await js(`[...document.querySelectorAll('.add-pop button')].map((b) => b.textContent).join()`)).includes('上传文件')) errors.push('鼠标移进菜单时菜单消失了');
		await shot('12-chat-plus-menu');
		win.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 20 });
		await sleep(200);
		if (await js(`Boolean(document.querySelector('.add-pop'))`)) errors.push('鼠标移开后菜单没有收起');

		// 拖进一张图片和一个文本文件，发出去
		await js(`(async () => {
			const c = document.createElement('canvas'); c.width = 120; c.height = 80;
			const g = c.getContext('2d'); g.fillStyle = '#2563eb'; g.fillRect(0, 0, 120, 80); g.fillStyle = '#fff'; g.fillRect(20, 20, 80, 40);
			const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
			const dt = new DataTransfer();
			dt.items.add(new File([blob], '白板照片.png', { type: 'image/png' }));
			dt.items.add(new File(['- 周三前给出排期\\n- 导出功能下周上线'], '会议纪要.md', { type: 'text/markdown' }));
			document.querySelector('.chat-box').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
		})()`);
		await sleep(400);
		const chips = await js(`document.querySelectorAll('.chat-box .att').length`);
		if (chips !== 2) errors.push(`拖入两个文件后附件数是 ${chips}`);
		await type('.chat-box textarea', '根据纪要和白板加待办');
		await shot('13-chat-attachments');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		const sent = await js(`document.querySelectorAll('.msg-user .att').length`);
		if (sent !== 2) errors.push(`发出的消息里附件数是 ${sent}`);
		const req = fake.requests.at(-1)?.messages.findLast((m) => m.role === 'user');
		const parts = JSON.stringify(req?.content ?? '');
		if (!parts.includes('image_url') || !parts.includes('导出功能下周上线')) errors.push('模型没有收到图片或文件内容');
		await shot('14-chat-attachment-sent');

		// 斜杠命令
		await type('.chat-box textarea', '/');
		await sleep(200);
		const slash = await js(`[...document.querySelectorAll('.slash-menu button strong')].map((b) => b.textContent).join()`);
		if (!slash.includes('/拆任务')) errors.push(`斜杠菜单：${slash}`);
		await shot('15-chat-slash');
		await js(`document.querySelector('.chat-box textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`);
		await sleep(100);
		const filled = await js(`document.querySelector('.chat-box textarea').value`);
		if (!/^\/\S+ $/.test(filled)) errors.push(`按 Tab 没有选中指令：${JSON.stringify(filled)}`);
		await type('.chat-box textarea', '');

		// 思考过程：思考时展开，结束后收起成「思考了 N 秒」
		await js(`document.querySelector('[aria-label="新对话"]').click()`);
		await sleep(300);
		await type('.chat-box textarea', 'THINK 今天先做什么');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		const thought = await js(`document.querySelector('.tl-row.thinking .tl-head')?.textContent || ''`);
		if (!/思考了/.test(thought)) errors.push(`思考过程标题：${thought}`);
		await click('.tl-row.thinking .tl-head', '思考');
		await sleep(200);
		if (!(await js(`document.querySelector('.thinking-text')?.textContent || ''`)).includes('轻重缓急')) errors.push('展开后看不到思考内容');
		await shot('17-chat-thinking');

		// 输入框下面切换模型
		await click('.model-btn');
		await sleep(250);
		const opts = await js(`[...document.querySelectorAll('.model-list [role=option]')].map((b) => b.textContent).join(' | ')`);
		if (!/fake-model-2/.test(opts)) errors.push(`切换菜单里没有第二个模型：${opts}`);
		await shot('16b-chat-model-picker');
		await click('.model-list [role=option]', 'fake-model-2');
		await sleep(500);
		const picked = JSON.parse(fs.readFileSync(path.join(userDir, 'settings.json'), 'utf8')).chatModel;
		if (picked !== 'fake/fake-model-2') errors.push(`切换后设置里的对话模型：${picked}`);
		if (!(await js(`document.querySelector('.model-btn').textContent`)).includes('fake-model-2')) errors.push('切换后输入框下面的模型名没变');
		await click('.model-btn');
		await sleep(200);
		await click('.model-list [role=option]', '思考');
		await sleep(200);
		await click('.model-btn');
		await sleep(200);
		await click('.model-list [role=option]');
		await sleep(400);

		// 长列表排版
		await type('.chat-box textarea', 'LIST 整理一下');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		await shot('17b-chat-list');
		{
			// 标题都要渲染出来，正文里不能残留 Markdown 的 # 号（待办编号显示成小标签）
			const md = await js(`(() => { const m = [...document.querySelectorAll('.msg-bot .md')].at(-1); const c = m.cloneNode(true); c.querySelectorAll('.todo-ref').forEach((e) => e.remove()); return { heads: [...m.querySelectorAll('h1,h2,h3,h4')].map((h) => h.textContent), text: c.textContent, refs: m.querySelectorAll('.todo-ref').length }; })()`);
			if (md.heads.join('|') !== '整理结果|建议') errors.push(`标题没渲染出来：${md.heads.join('|')}`);
			if (md.text.includes('#')) errors.push(`回复里还有 # 号：${md.text.slice(0, 80)}`);
			if (md.refs < 4) errors.push(`待办编号没显示成小标签：${md.refs}`);
		}

		// 计划卡片：取消一项、加入待办、看改动
		await type('.chat-box textarea', '帮我把上线拆一下');
		await js(`document.querySelector('.send').click()`);
		await waitIdle();
		const planItems = await js(`document.querySelectorAll('.plan-item').length`);
		if (planItems !== 3) errors.push(`计划卡片有 ${planItems} 项`);
		await js(`document.querySelectorAll('.plan-item input[type=checkbox]')[2].click()`);
		await sleep(150);
		await shot('18-chat-plan');
		await click('.plan-foot .btn', '加入待办');
		await sleep(500);
		const tomorrow = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
		const added = JSON.parse(fs.readFileSync(path.join(userDir, 'data/days', `${tomorrow}.json`), 'utf8')).todos.map((t) => t.text);
		if (!added.includes('联调导出接口')) errors.push(`加入后明天的待办：${added.join('、')}`);
		const after = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3));
		if (fs.existsSync(path.join(userDir, 'data/days', `${after}.json`)) && JSON.parse(fs.readFileSync(path.join(userDir, 'data/days', `${after}.json`), 'utf8')).todos.some((t) => t.text === '上线并通知运营')) errors.push('取消勾选的那项也被加进去了');
		if (!(await js(`document.querySelector('.plan-foot')?.textContent || ''`)).includes('已加入 2 条')) errors.push('计划卡片没有显示已加入');
		await shot('19-chat-plan-applied');

		// 改动汇总 + 键盘确认
		await type('.chat-box textarea', '把 #2 删掉');
		await js(`document.querySelector('.send').click()`);
		for (let i = 0; i < 40 && !(await js(`Boolean(document.querySelector('.confirm-banner'))`)); i++) await sleep(100);
		if (!(await js(`Boolean(document.querySelector('.confirm-banner'))`))) errors.push('等确认时输入框上方没有提示');
		await shot('20-chat-confirm-banner');
		// 焦点在别的输入框里时按回车，不能被当成「允许」
		await js(`document.querySelector('.add input, input').focus()`);
		win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
		win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
		await sleep(300);
		if (!(await js(`Boolean(document.querySelector('.confirm-banner'))`))) errors.push('在别的输入框里按回车也允许了操作');
		await js(`document.activeElement.blur()`);
		win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
		win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
		win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
		await waitIdle();
		const changes = await js(`document.querySelector('.msg-bot:last-child .changes-chips')?.textContent || ''`);
		if (!changes.includes('删除 1 条')) errors.push(`回车确认后改动汇总：${changes}`);
		await click('.msg-bot:last-child .changes-head', '改动');
		await sleep(200);
		await shot('21-chat-changes');

		// 设置：账号、MCP、快捷指令
		await js(`document.querySelector('[aria-label="设置"]').click()`);
		await sleep(600);
		await js(`[...document.querySelectorAll('h2')].find((h) => h.textContent === 'MCP 服务')?.scrollIntoView({ block: 'start' })`);
		await click('.btn', '添加服务器');
		await sleep(200);
		await shot('16-settings-mcp');
		await click('.btn', '取消');
		if (!demo) {
			await js(`[...document.querySelectorAll('h2')].find((h) => h.textContent === '命令行工具')?.scrollIntoView({ block: 'start' })`);
			await click('.btn', '安装');
			for (let i = 0; i < 80 && !(await js(`Boolean(document.querySelector('.cli-guide'))`)); i++) await sleep(100);
			const wrapper = path.join(userDir, 'bin', 'jrs');
			if (!fs.existsSync(wrapper)) errors.push('点安装后没有生成 jrs');
			else {
				const { execFileSync } = await import('node:child_process');
				const listed = JSON.parse(execFileSync(wrapper, ['list', '--json'], { encoding: 'utf8' }));
				if (!listed.todos.length) errors.push('装好的 jrs 读不到待办');
			}
			await sleep(200);
			await shot('16c-settings-cli');
			await click('.btn', '卸载');
			await sleep(300);
			if (fs.existsSync(wrapper)) errors.push('卸载后 jrs 还在');
		}
		await js(`document.querySelector('.content').scrollTo({ top: 0, behavior: 'instant' })`);
		await js(`(() => { const s = document.querySelector('[aria-label="选择要登录的服务"]'); return [...s.options].map((o) => o.textContent).join('、'); })()`).then((t) => console.log('可登录：', t));
		await js(`document.querySelector('[aria-label="返回"]').click()`);
		await sleep(400);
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
