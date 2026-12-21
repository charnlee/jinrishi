// Electron 主进程：窗口、全局快捷键，以及界面与数据层 / AI 内核之间的 IPC。
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, Notification, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent } from './agent.js';
import { readAttachment } from './attachments.js';
import { AGENT_GUIDE } from './cli.js';
import { cliStatus, dirInShellPath, installCli, refreshCli, uninstallCli } from './cli-install.js';
import { copyData, countData, isDate, migrateUserDir, SettingsStore, Store, today } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const devUrl = process.env.VITE_DEV_SERVER_URL;

app.setName('Jinrishi');
if (process.env.JINRISHI_USER_DIR) app.setPath('userData', process.env.JINRISHI_USER_DIR);
else {
	// 应用早期叫 Toduo，数据目录跟着改名
	const userDir = app.getPath('userData');
	const oldDir = path.join(path.dirname(userDir), 'Toduo');
	try {
		migrateUserDir(oldDir, userDir);
	} catch (e) {
		// 迁移失败（例如旧版还开着、文件被占用）：这次继续用旧目录，下次启动再试
		console.error('迁移旧数据目录失败，本次继续使用旧目录：', e);
		app.setPath('userData', oldDir);
	}
}

let mainWindow = null;
let quickWindow = null;
let settings;
let store;
let agent;

const openExternal = (url) => {
	if (/^https?:\/\//i.test(String(url || ''))) shell.openExternal(url);
};
/** 用户不在看窗口时：助手等确认、或者一轮跑了比较久才结束，发一条系统通知，点一下回到窗口 */
function notifyChat(e) {
	if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFocused() || !Notification.isSupported()) return;
	let body = '';
	if (e.type === 'confirm') body = `助手在等你确认：${String(e.question).split('\n')[0]}`;
	else if (e.type === 'done' && e.ms > 10000 && e.error !== '已停止' && e.error !== '已中断') body = e.error ? `出错了：${e.error}` : e.reply || '助手处理好了';
	if (!body) return;
	const n = new Notification({ title: '今日事', body: body.slice(0, 120), silent: e.type === 'done' });
	n.on('click', () => {
		mainWindow.show();
		mainWindow.focus();
		mainWindow.webContents.send('app:openChat', {});
	});
	n.show();
}
const broadcast = (channel, payload) => {
	for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
};

function loadPage(win, query = '') {
	if (devUrl) return win.loadURL(`${devUrl}${query}`);
	return win.loadFile(path.join(here, '..', 'dist', 'index.html'), query ? { search: query.slice(1) } : undefined);
}

const webPreferences = { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true };
const background = () => (settings.get().theme === 'dark' ? '#111113' : '#FFFFFF');

function lockDown(win) {
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:\/\//.test(url)) shell.openExternal(url);
		return { action: 'deny' };
	});
	win.webContents.on('will-navigate', (event, url) => {
		if (!devUrl || !url.startsWith(devUrl)) event.preventDefault();
	});
}

function createMainWindow() {
	mainWindow = new BrowserWindow({
		width: 1280,
		height: 860,
		minWidth: 820,
		minHeight: 540,
		title: '今日事',
		backgroundColor: background(),
		show: false,
		// macOS 上隐藏标题栏，红绿灯悬浮在侧栏上方；其他平台保留系统标题栏。
		...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } } : {}),
		webPreferences,
	});
	lockDown(mainWindow);
	mainWindow.once('ready-to-show', () => mainWindow.show());
	mainWindow.on('closed', () => (mainWindow = null));
	loadPage(mainWindow);
	return mainWindow;
}

function toggleQuickWindow() {
	if (quickWindow && !quickWindow.isDestroyed()) {
		if (quickWindow.isVisible()) quickWindow.hide();
		else quickWindow.show();
		return;
	}
	quickWindow = new BrowserWindow({ width: 600, height: 68, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, show: false, backgroundColor: background(), webPreferences });
	lockDown(quickWindow);
	quickWindow.once('ready-to-show', () => quickWindow.show());
	quickWindow.on('blur', () => quickWindow && !quickWindow.isDestroyed() && quickWindow.hide());
	quickWindow.on('closed', () => (quickWindow = null));
	loadPage(quickWindow, '?quick=1');
}

/** 注册全局快速添加快捷键；返回是否成功（被别的应用占用时会失败）。 */
function registerShortcut() {
	globalShortcut.unregisterAll();
	const accelerator = settings.get().quickAddShortcut;
	if (!accelerator) return true;
	try {
		return globalShortcut.register(accelerator, toggleQuickWindow);
	} catch {
		return false;
	}
}

function applySettings(next, prev) {
	nativeTheme.themeSource = next.theme === 'dark' ? 'dark' : 'light';
	for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(background());
	if (!prev || prev.quickAddShortcut !== next.quickAddShortcut) registerShortcut();
}

const assertDate = (date) => {
	if (!isDate(date)) throw new Error(`日期格式不对：${date}`);
	return date;
};
const assertType = (type) => {
	if (type !== 'daily' && type !== 'weekly') throw new Error('报告类型不对');
	return type;
};

/** 命令行脚本里要写的路径：应用自带的 Electron 和 cli.js */
const cliOpts = () => ({ exe: app.getPath('exe'), cli: path.join(here, 'cli.js'), userDir: process.env.JINRISHI_USER_DIR ? app.getPath('userData') : '' });

/**
 * 监听数据目录：命令行、同步盘等外部程序改了待办文件时通知界面刷新。
 * 本进程自己写的文件不重复通知（界面那边已经在 IPC 调用后刷新过了）。
 */
let dataWatcher = null;
function watchData() {
	dataWatcher?.close();
	dataWatcher = null;
	const dir = path.join(settings.get().dataDir, 'days');
	const pending = new Set();
	let timer = null;
	try {
		fs.mkdirSync(dir, { recursive: true });
		dataWatcher = fs.watch(dir, (_event, name) => {
			if (!name || !/^\d{4}-\d{2}-\d{2}\.json$/.test(name) || store.isOwnWrite(path.join(dir, name))) return;
			pending.add(name.slice(0, 10));
			clearTimeout(timer);
			timer = setTimeout(() => {
				for (const date of pending) broadcast('data:changed', { date });
				pending.clear();
			}, 150);
		});
		dataWatcher.on('error', () => {});
	} catch (e) {
		console.error('监听数据目录失败：', e);
	}
}

function registerIpc() {
	const handle = (channel, fn) => ipcMain.handle(channel, (_event, ...args) => fn(...args));
	const changed = (date) => broadcast('data:changed', { date });
	// 界面上的删除可以撤销：主进程记下怎么恢复，界面只拿到一个编号，不用把待办内容传回来
	const undos = new Map();
	let undoSeq = 0;
	const remember = (date, restore) => {
		const token = ++undoSeq;
		undos.set(token, { date, restore });
		if (undos.size > 30) undos.delete(undos.keys().next().value);
		return token;
	};

	handle('state:init', () => ({ settings: settings.get(), today: today(), shortcutOk: !settings.get().quickAddShortcut || globalShortcut.isRegistered(settings.get().quickAddShortcut) }));

	handle('day:get', (date) => store.getDay(assertDate(date)));
	handle('week:get', (date) => store.weekSummary(assertDate(date)));
	handle('month:get', (date) => store.monthSummary(assertDate(date)));
	handle('group:add', (date, name) => {
		const result = store.addGroup(assertDate(date), name);
		changed(date);
		return result;
	});
	handle('group:rename', (date, from, to) => {
		const result = store.renameGroup(assertDate(date), String(from), to);
		changed(date);
		return result;
	});
	handle('group:remove', (date, name) => {
		const info = store.removeGroup(assertDate(date), String(name));
		changed(date);
		return { undo: remember(date, () => store.restoreGroup(date, info)) };
	});
	handle('todo:add', (date, input) => {
		const todo = store.addTodo(assertDate(date), input);
		changed(date);
		return todo;
	});
	handle('todo:update', (date, id, patch) => {
		const todo = store.updateTodo(assertDate(date), id, patch);
		changed(date);
		return todo;
	});
	handle('todo:move', (date, id, targetId, after) => {
		const todo = store.moveTodo(assertDate(date), Number(id), Number(targetId), Boolean(after));
		changed(date);
		return todo;
	});
	handle('todo:remove', (date, id) => {
		const todo = store.removeTodo(assertDate(date), id);
		changed(date);
		return { undo: remember(date, () => store.restoreTodo(date, todo, todo.removedAt)) };
	});
	handle('undo:apply', (token) => {
		const entry = undos.get(Number(token));
		if (!entry) throw new Error('这次操作已无法撤销');
		undos.delete(Number(token));
		entry.restore();
		changed(entry.date);
		return true;
	});
	handle('quick:add', (textInput) => {
		const todo = store.addTodo(today(), parseQuick(textInput));
		changed(today());
		quickWindow?.hide();
		return todo;
	});
	handle('quick:hide', () => quickWindow?.hide());

	handle('report:get', (type, date) => {
		const key = store.reportKey(assertType(type), assertDate(date));
		return { key, report: store.getReport(type, key), ...agent.reportProgress(type, key) };
	});
	handle('report:save', (type, key, content) => store.saveReport(assertType(type), assertDate(key), String(content)));
	handle('report:list', () => store.listReports());
	handle('report:generate', async (type, date) => {
		try {
			await agent.generateReport({ type: assertType(type), date: assertDate(date) });
			return { ok: true };
		} catch (e) {
			return { ok: false, message: e.message };
		}
	});
	handle('report:abort', (type, key) => agent.abortReport(type, key));

	handle('chat:send', (textInput, view, attachments) => agent.chatSend(String(textInput ?? ''), view, attachments));
	// 「+」上传：选文件 → 读成附件（图片 / 文本）；读不了的给出原因
	handle('chat:pickAttachments', async (kind) => {
		const images = kind === 'image';
		const picked = await dialog.showOpenDialog(mainWindow, {
			title: images ? '选择图片' : '选择文件',
			properties: ['openFile', 'multiSelections'],
			filters: images ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] : [],
		});
		if (picked.canceled) return { attachments: [], errors: [] };
		const attachments = [];
		const errors = [];
		for (const file of picked.filePaths.slice(0, 10)) {
			try {
				attachments.push(readAttachment(file));
			} catch (e) {
				errors.push(e.message);
			}
		}
		return { attachments, errors };
	});
	// 计划卡片：用户勾选后批量加入待办，返回新加的 { date, id }，界面可以据此撤销
	handle('plan:apply', (items) => {
		const added = [];
		const dates = new Set();
		for (const item of (Array.isArray(items) ? items : []).slice(0, 30)) {
			const text = String(item?.text || '').trim();
			if (!text || !isDate(item.date)) continue;
			const todo = store.addTodo(item.date, { text, tag: String(item.tag || '').trim(), due: isDate(item.due) ? item.due : '' });
			added.push({ date: item.date, id: todo.id });
			dates.add(item.date);
		}
		for (const date of dates) broadcast('data:changed', { date });
		return added;
	});
	// 订阅账号登录
	handle('account:list', () => agent.listAccounts());
	handle('account:login', (providerId) => agent.login(String(providerId)));
	handle('account:answer', (loginId, promptId, value) => agent.loginAnswer(String(loginId), String(promptId), value === null ? null : String(value)));
	handle('account:cancel', (loginId) => agent.loginCancel(String(loginId)));
	handle('account:logout', (providerId) => agent.logout(String(providerId)));
	// MCP 服务器
	handle('mcp:list', () => agent.listMcp());
	handle('mcp:save', (server, previousName) => agent.saveMcp(server, previousName ? String(previousName) : ''));
	handle('mcp:delete', (name) => agent.deleteMcp(String(name)));
	handle('mcp:status', () => agent.mcpStatus());
	handle('chat:abort', () => agent.chatAbort());
	handle('chat:reset', () => agent.clearChat());
	handle('chat:history', () => agent.loadHistory());
	handle('chat:saveHistory', (messages) => agent.saveHistory(messages));
	handle('chat:confirm', (callId, answer) => agent.answerConfirm(callId, answer));
	handle('chat:undo', (turnId) => agent.chatUndo(turnId));

	const updateSettings = (patch) => {
		const prev = settings.get();
		const next = settings.update(patch);
		applySettings(next, prev);
		broadcast('settings:changed', next);
		if (prev.dataDir !== next.dataDir) {
			watchData();
			changed();
		}
		return { settings: next, shortcutOk: !next.quickAddShortcut || globalShortcut.isRegistered(next.quickAddShortcut) };
	};
	handle('settings:update', updateSettings);

	// 更换数据目录：选文件夹 → 视情况询问是否把现有数据带过去 → 切换。
	handle('data:changeDir', async () => {
		const picked = await dialog.showOpenDialog(mainWindow, { title: '选择数据目录', properties: ['openDirectory', 'createDirectory'] });
		if (picked.canceled) return { changed: false };
		const from = settings.get().dataDir;
		const to = picked.filePaths[0];
		if (path.resolve(to) === path.resolve(from)) return { changed: false };
		const under = (dir) => (path.resolve(to) + path.sep).startsWith(path.resolve(dir) + path.sep);
		if (under(path.join(from, 'days')) || under(path.join(from, 'reports'))) throw new Error('不能选当前数据目录里的 days 或 reports 文件夹');
		const have = countData(from);
		const there = countData(to);
		const ask = (options) => dialog.showMessageBox(mainWindow, { type: 'question', cancelId: options.buttons.length - 1, defaultId: 0, ...options }).then((r) => r.response);

		let copied = 0;
		if (there > 0) {
			const detail = have > 0 ? `切换后会显示那里的 ${there} 个文件。当前目录里的 ${have} 个文件不会合并过去，仍留在原位置。` : `切换后会显示那里的 ${there} 个文件。`;
			if ((await ask({ message: '这个文件夹里已经有今日事的数据', detail, buttons: ['使用那里的数据', '取消'] })) !== 0) return { changed: false };
		} else if (have > 0) {
			const choice = await ask({ message: '要把现有的待办和报告带到新目录吗？', detail: `当前目录里有 ${have} 个文件。选择「复制过去」后，原目录的数据会保留，不会被删除。\n\n新目录：${to}`, buttons: ['复制过去', '不复制，从空白开始', '取消'] });
			if (choice === 2) return { changed: false };
			if (choice === 0) copied = copyData(from, to);
		}
		updateSettings({ dataDir: to });
		return { changed: true, copied, from };
	});
	handle('models:list', () => agent.listModels());
	handle('models:test', (ref) => agent.testModel(ref));
	handle('providers:builtin', () => agent.builtinProviders());
	handle('providers:list', () => agent.listProviders());
	handle('providers:save', (input) => agent.saveProvider(input));
	handle('providers:delete', (id) => agent.deleteProvider(id));

	handle('dialog:pickDir', async () => {
		const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
		return result.canceled ? null : result.filePaths[0];
	});
	handle('shell:openDataDir', () => shell.openPath(settings.get().dataDir));

	// 命令行工具
	const cliInfo = async (s) => ({ ...s, guide: AGENT_GUIDE, inPath: s.installed ? await dirInShellPath(s.dir) : null });
	handle('cli:status', () => cliInfo(cliStatus(cliOpts())));
	handle('cli:install', () => cliInfo(installCli(cliOpts())));
	handle('cli:uninstall', () => cliInfo(uninstallCli(cliOpts())));
}

/** 「写文档 #订单导出」→ { text: '写文档', tag: '订单导出' } */
export function parseQuick(input) {
	const match = String(input).trim().match(/^(.*?)\s+#(\S+)$/);
	return match ? { text: match[1], tag: match[2] } : { text: String(input).trim(), tag: '' };
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
	app.on('second-instance', () => {
		// 主窗口已经关掉（macOS 上关窗口不退出）时，重新打开一个，而不是什么都不做
		if (!app.isReady()) return;
		if (!mainWindow || mainWindow.isDestroyed()) return createMainWindow();
		if (mainWindow.isMinimized()) mainWindow.restore();
		mainWindow.show();
		mainWindow.focus();
	});
	app.whenReady().then(() => {
		// 开发时（未打包）程序坞显示的是 Electron 默认图标，换成应用图标；打包后由安装包自带。
		if (!app.isPackaged) app.dock?.setIcon(path.join(path.dirname(fileURLToPath(import.meta.url)), '../build/icon.png'));
		const userDir = app.getPath('userData');
		settings = new SettingsStore(path.join(userDir, 'settings.json'), path.join(userDir, 'data'));
		store = new Store(() => settings.get());
		agent = new Agent({
			agentDir: path.join(userDir, 'agent'),
			store,
			settings,
			// API Key 用系统钥匙串加密；JINRISHI_PLAIN_KEYS=1（自动化脚本用）或系统不支持时退回明文文件
			secrets:
				process.env.JINRISHI_PLAIN_KEYS !== '1' && safeStorage.isEncryptionAvailable()
					? { encrypt: (text) => safeStorage.encryptString(text).toString('base64'), decrypt: (data) => safeStorage.decryptString(Buffer.from(data, 'base64')) }
					: null,
			emit(channel, payload) {
				if (channel === 'settings:changed') applySettings(payload);
				// 登录页面、MCP 授权页面用系统浏览器打开（只放行 http / https）
				if (channel === 'app:openUrl') return openExternal(payload.url);
				if (channel === 'login:event' && (payload.type === 'auth_url' || payload.type === 'device_code')) openExternal(payload.url);
				if (channel === 'chat:event') notifyChat(payload);
				broadcast(channel, payload);
			},
		});
		registerIpc();
		watchData();
		// 只有正式安装的应用才自动更新脚本里的路径；开发、测试时（未打包或用了临时数据目录）不碰用户装好的 jrs，
		// 除非测试明确指定了安装位置
		try {
			if (process.env.JINRISHI_CLI_DIR || (app.isPackaged && !process.env.JINRISHI_USER_DIR)) refreshCli(cliOpts());
		} catch (e) {
			console.error('更新命令行工具失败：', e);
		}
		applySettings(settings.get());
		createMainWindow();
		app.on('activate', () => {
			if (BrowserWindow.getAllWindows().filter((w) => w !== quickWindow).length === 0) createMainWindow();
			else mainWindow?.show();
		});
	});
	app.on('window-all-closed', () => {
		if (process.platform !== 'darwin') app.quit();
	});
	// 退出前先断开 MCP 服务器（它们是今日事启动的子进程），最多等 3 秒
	let disposed = false;
	app.on('will-quit', (e) => {
		globalShortcut.unregisterAll();
		if (disposed || !agent) return;
		e.preventDefault();
		disposed = true;
		// 在 will-quit 里拦下之后再调 app.quit() 不一定生效，进程会没有窗口地一直挂着，
		// 下次打开时被单实例锁挡住，表现为「打不开」。收尾完成后直接 app.exit()
		Promise.race([agent.dispose(), new Promise((r) => setTimeout(r, 3000))])
			.catch(() => {})
			.finally(() => app.exit(0));
	});
}
