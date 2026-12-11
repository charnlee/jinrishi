// 界面交互检查：在真实窗口里用鼠标事件拖动待办、勾选、折叠分组，核对落库结果，并截下拖动中的画面。
// 用法：npx electron scripts/ui-drag.mjs <输出目录>
import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const out = path.resolve(process.argv[2] || 'shots');
fs.mkdirSync(out, { recursive: true });
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jinrishi-drag-'));
process.env.JINRISHI_USER_DIR = userDir;
process.env.JINRISHI_PLAIN_KEYS = '1';

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const dayFile = path.join(userDir, 'data/days', `${today}.json`);
const todo = (id, text, tag, done = false) => ({ id, text, tag, done, note: '', createdAt: now.toISOString(), doneAt: done ? now.toISOString() : '' });
fs.mkdirSync(path.dirname(dayFile), { recursive: true });
fs.writeFileSync(
	dayFile,
	JSON.stringify({
		date: today,
		nextId: 7,
		carryDone: true,
		groups: ['订单导出', '团队'],
		todos: [todo(1, '更新接口文档', '订单导出'), todo(2, '修复导出页样式', '订单导出'), todo(3, '准备迭代复盘', '团队'), todo(4, '约设计评审', '团队'), todo(5, '订单导出提测', '订单导出', true), todo(6, '回复邮件', '')],
	}),
);
fs.writeFileSync(path.join(userDir, 'settings.json'), JSON.stringify({ quickAddShortcut: '' }));

await import('../electron/main.js');
app.whenReady().then(async () => {
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	let win;
	for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(100);
	const errors = [];
	win.webContents.on('console-message', (e) => {
		if (e.level === 'error' || e.level === 'warning') errors.push(`${e.level}: ${e.message}`);
	});
	if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
	const js = (code) => win.webContents.executeJavaScript(code, true);
	const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
	const saved = () => JSON.parse(fs.readFileSync(dayFile, 'utf8')).todos;
	const order = (tag) => saved().filter((t) => t.tag === tag && !t.done).map((t) => t.text);
	// 某条待办（按文字找）的拖动手柄中心
	const grip = (text) => js(`(() => { const row = [...document.querySelectorAll('.todo:not(.drag-card)')].find(r => r.querySelector('.todo-text')?.textContent === ${JSON.stringify(text)}); const b = row.querySelector('.grip').getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`);
	const rowBox = (text) => js(`(() => { const row = [...document.querySelectorAll('.todo:not(.drag-card)')].find(r => r.querySelector('.todo-text')?.textContent === ${JSON.stringify(text)}); const b = row.getBoundingClientRect(); return { x: Math.round(b.x + 60), top: Math.round(b.top), bottom: Math.round(b.bottom) }; })()`);
	// 等到条件成立（最多 3 秒），而不是固定睡一段时间：动画和落库的耗时每次不一样
	const until = async (check, what) => {
		for (let i = 0; i < 60; i++) {
			if (await check()) return;
			await sleep(50);
		}
		throw new Error(`等待超时：${what}`);
	};
	const mouse = (type, x, y) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
	const drag = async (from, to, name) => {
		await mouse('mouseMove', from.x, from.y);
		await mouse('mouseDown', from.x, from.y);
		// 分很多步移动，像真人拖动一样
		const steps = 24;
		for (let i = 1; i <= steps; i++) {
			await mouse('mouseMove', Math.round(from.x + ((to.x - from.x) * i) / steps), Math.round(from.y + ((to.y - from.y) * i) / steps));
			await sleep(16);
		}
		await sleep(250);
		if (name) await shot(name);
		await mouse('mouseUp', to.x, to.y);
		await until(() => js(`!document.querySelector('.drag-card')`), '拖动卡片消失');
		await sleep(400);
	};
	await sleep(800);
	await shot('drag-0-before');

	// 1. 同组内：「修复导出页样式」拖到「更新接口文档」上方
	{
		const a = await grip('修复导出页样式');
		const b = await rowBox('更新接口文档');
		await drag(a, { x: a.x, y: b.top + 4 }, 'drag-1-within');
		await until(() => order('订单导出')[0] === '修复导出页样式', '同组排序落库').catch(() => {});
		assert.deepEqual(order('订单导出'), ['修复导出页样式', '更新接口文档']);
		console.log('✓ 同组内拖动排序已保存');
	}
	// 2. 跨组：「约设计评审」拖进「订单导出」，放在两条之间
	{
		const a = await grip('约设计评审');
		const b = await rowBox('更新接口文档');
		await drag(a, { x: a.x, y: b.top + 6 }, 'drag-2-across');
		const o = order('订单导出');
		assert.ok(o.includes('约设计评审'), o.join('、'));
		assert.deepEqual(order('团队'), ['准备迭代复盘']);
		console.log(`✓ 拖到其他分组已保存（订单导出：${o.join('、')}）`);
	}
	// 3. 拖出分组：「准备迭代复盘」拖到「未分组」里
	{
		const a = await grip('准备迭代复盘');
		const b = await rowBox('回复邮件');
		await drag(a, { x: a.x, y: b.bottom - 4 }, 'drag-3-ungroup');
		assert.ok(order('').includes('准备迭代复盘'), order('').join('、'));
		console.log(`✓ 拖出分组已保存（未分组：${order('').join('、')}）`);
	}
	// 4. 拖到外面松手：不改变任何数据
	{
		const before = JSON.stringify(saved());
		const a = await grip('回复邮件');
		await drag(a, { x: a.x + 900, y: 5 });
		assert.equal(JSON.stringify(saved()), before);
		console.log('✓ 拖到列表外松手不改数据');
	}
	// 5. 勾选：截一张动画途中的画面，最后核对已保存
	{
		await js(`[...document.querySelectorAll('.todo')].find(r => r.querySelector('.todo-text')?.textContent === '更新接口文档').querySelector('.check').click()`);
		await sleep(330);
		await shot('drag-5-check-mid');
		await sleep(800);
		assert.equal(saved().find((t) => t.text === '更新接口文档').done, true);
		console.log('✓ 勾选完成已保存');
	}
	// 6. 折叠再展开分组
	{
		await js(`document.querySelector('[aria-label="折叠分组「订单导出」"]').click()`);
		await sleep(120);
		await shot('drag-6-collapse-mid');
		await sleep(500);
		const hidden = await js(`![...document.querySelectorAll('.todo-text')].some(e => e.textContent === '修复导出页样式')`);
		assert.ok(hidden, '折叠后应看不到组内待办');
		await js(`document.querySelector('[aria-label="展开分组「订单导出」"]').click()`);
		await sleep(600);
		console.log('✓ 折叠与展开');
	}
	// 7. 键盘拖动：Tab 到手柄，空格拿起，下移一位，空格放下
	{
		const first = order('订单导出')[0];
		await js(`[...document.querySelectorAll('.todo')].find(r => r.querySelector('.todo-text')?.textContent === ${JSON.stringify(first)}).querySelector('.grip').focus()`);
		const press = (key) => {
			win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key });
			win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key });
		};
		await until(() => js(`document.activeElement?.classList.contains('grip')`), '手柄获得焦点');
		press('Space');
		await until(() => js(`Boolean(document.querySelector('.todo.is-dragging'))`), '键盘拿起');
		await sleep(150);
		press('Down');
		await sleep(300);
		press('Space');
		await until(() => order('订单导出')[1] === first, '键盘排序落库').catch(() => {});
		assert.equal(order('订单导出')[1], first, order('订单导出').join('、'));
		console.log('✓ 键盘拖动排序');
	}
	// 8. 删除 → 提示条 → 点「撤销」放回原位
	{
		const rowDel = (text) => js(`[...document.querySelectorAll('.todo')].find(r => r.querySelector('.todo-text')?.textContent === ${JSON.stringify(text)}).querySelector('.del').click()`);
		const before = saved().map((t) => t.id).join();
		await rowDel('回复邮件');
		await sleep(500);
		assert.equal(saved().some((t) => t.text === '回复邮件'), false);
		const label = await js(`document.querySelector('.toast')?.textContent || ''`);
		assert.ok(label.includes('已删除「回复邮件」') && label.includes('撤销'), label);
		await shot('toast-1-deleted');
		await js(`document.querySelector('.toast-action').click()`);
		await sleep(600);
		assert.equal(saved().map((t) => t.id).join(), before);
		console.log('✓ 删除后点「撤销」放回原位');
		// ⌘Z 撤销
		await rowDel('准备迭代复盘');
		await sleep(400);
		await js(`document.activeElement.blur()`);
		win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'z', modifiers: ['meta'] });
		win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'z', modifiers: ['meta'] });
		await sleep(600);
		assert.equal(saved().map((t) => t.id).join(), before);
		console.log('✓ ⌘Z 撤销删除');
		// 删除分组 → 撤销
		const tags = saved().map((t) => t.tag).join();
		await js(`document.querySelector('[aria-label="删除分组「订单导出」"]').click()`);
		await sleep(500);
		assert.equal(saved().some((t) => t.tag === '订单导出'), false);
		await js(`document.querySelector('.toast-action').click()`);
		await sleep(600);
		assert.equal(saved().map((t) => t.tag).join(), tags);
		console.log('✓ 删除分组后撤销');
	}
	await shot('drag-9-after');
	if (process.env.DEBUG_LAYOUT) console.log(await js(`JSON.stringify([...document.querySelectorAll('.todo:not(.drag-card)')].map(r => ({ t: r.querySelector('.todo-text').textContent, h: Math.round(r.getBoundingClientRect().height), top: Math.round(r.getBoundingClientRect().top), wrap: r.parentElement.getAttribute('style'), body: r.closest('.tgroup-body')?.getAttribute('style') })), null, 1)`));
	console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no errors');
	app.exit(errors.length ? 1 : 0);
});
process.on('unhandledRejection', (e) => {
	console.error('✗', e.message);
	app.exit(1);
});
