// 预加载脚本：只把白名单内的 IPC 通道暴露给界面。
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
	'state:init',
	'day:get',
	'week:get',
	'month:get',
	'group:add',
	'group:rename',
	'group:remove',
	'todo:add',
	'todo:move',
	'todo:update',
	'todo:remove',
	'undo:apply',
	'quick:add',
	'quick:hide',
	'report:get',
	'report:save',
	'report:list',
	'report:generate',
	'report:abort',
	'chat:send',
	'chat:pickAttachments',
	'plan:apply',
	'account:list',
	'account:login',
	'account:answer',
	'account:cancel',
	'account:logout',
	'mcp:list',
	'mcp:save',
	'mcp:delete',
	'mcp:status',
	'chat:abort',
	'chat:reset',
	'chat:history',
	'chat:saveHistory',
	'chat:confirm',
	'chat:undo',
	'settings:update',
	'models:list',
	'models:test',
	'providers:builtin',
	'providers:list',
	'providers:save',
	'providers:delete',
	'dialog:pickDir',
	'data:changeDir',
	'shell:openDataDir',
	'cli:status',
	'cli:install',
	'cli:uninstall',
]);
const EVENTS = new Set(['data:changed', 'report:event', 'chat:event', 'app:navigate', 'settings:changed', 'login:event', 'app:openChat']);

contextBridge.exposeInMainWorld('toduo', {
	invoke(channel, ...args) {
		if (!INVOKE.has(channel)) return Promise.reject(new Error(`未知通道：${channel}`));
		return ipcRenderer.invoke(channel, ...args);
	},
	on(channel, listener) {
		if (!EVENTS.has(channel)) throw new Error(`未知事件：${channel}`);
		const wrapped = (_event, payload) => listener(payload);
		ipcRenderer.on(channel, wrapped);
		return () => ipcRenderer.removeListener(channel, wrapped);
	},
});
