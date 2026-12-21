// 界面与主进程之间的类型和调用封装。
export interface Todo {
	id: number;
	text: string;
	tag: string;
	done: boolean;
	note: string;
	createdAt: string;
	doneAt: string;
	originDate?: string;
	carriedTo?: string;
	carried: number;
	/** 截止日期 YYYY-MM-DD，没有就不出现 */
	due?: string;
	/** 由谁添加（命令行、外部 Agent），应用里自己加的没有 */
	source?: string;
}
export interface CliInfo {
	file: string;
	dir: string;
	/** 用 ~ 表示主目录的写法，给人看 */
	shownFile: string;
	shownDir: string;
	installed: boolean;
	/** 那个位置已经有别的同名程序 */
	foreign: boolean;
	/** 在终端里能不能直接敲 jrs；null 表示没查出来 */
	inPath: boolean | null;
	/** 给外部 Agent 的使用说明 */
	guide: string;
}
export interface Day {
	date: string;
	groups: string[];
	todos: Todo[];
}
export interface WeekDay {
	date: string;
	weekday: string;
	total: number;
	done: number;
	/** 这天截止的未完成待办数 */
	due: number;
}
export interface Week {
	start: string;
	end: string;
	week: number;
	days: WeekDay[];
}
export interface Month {
	month: string;
	days: { date: string; total: number; done: number; due: number }[];
}
export type ReportType = 'daily' | 'weekly';
export interface Report {
	type: ReportType;
	key: string;
	content: string;
	updatedAt: string;
}
export type Perm = 'auto' | 'ask' | 'off';
export interface Settings {
	theme: 'light' | 'dark';
	fontSize: number;
	weekStart: 0 | 1;
	autoCarry: boolean;
	dataDir: string;
	chatModel: string;
	reportModel: string;
	thinking: 'off' | 'low' | 'medium' | 'high';
	showTrace: boolean;
	quickAddShortcut: string;
	perms: { todoWrite: Perm; todoDelete: Perm; report: Perm; navigate: Perm; settings: Perm; fileRead: Perm; fileWrite: Perm; shell: Perm; mcp: Perm };
	workDirs: string[];
	prompts: PromptTemplate[];
	dailyTemplate: string;
	weeklyTemplate: string;
}
export interface PromptTemplate {
	name: string;
	description: string;
	body: string;
}
/** 对话附件：图片（base64）或文本文件 */
export interface Attachment {
	kind: 'image' | 'file';
	name: string;
	mimeType?: string;
	data?: string;
	text?: string;
	truncated?: boolean;
}
export interface Account {
	id: string;
	name: string;
	label: string;
	subscription: boolean;
	signedIn: boolean;
}
export type LoginEvent = { loginId: string; providerId: string } & (
	| { type: 'auth_url' | 'device_code' | 'info' | 'progress'; message: string; url: string; code: string; links: { url: string; label?: string }[] }
	| { type: 'prompt'; promptId: string; kind: 'text' | 'secret' | 'select' | 'manual_code'; message: string; placeholder: string; options: { id: string; label: string }[] }
	| { type: 'prompt_closed'; promptId: string }
	| { type: 'done' }
	| { type: 'error'; message: string }
);
export interface McpServer {
	name: string;
	enabled: boolean;
	command: string;
	args: string[];
	env: Record<string, string>;
	url: string;
	headers: Record<string, string>;
}
export interface ModelInfo {
	ref: string;
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	images: boolean;
	configured: boolean;
	/** 服务的显示名 */
	providerName: string;
	/** 来自订阅账号登录 */
	account: boolean;
}
export interface ProviderModel {
	id: string;
	name: string;
	contextWindow: number;
	maxTokens: number;
	reasoning: boolean;
	images?: boolean;
}
export interface Provider {
	id: string;
	kind: 'builtin' | 'custom';
	name: string;
	baseUrl: string;
	api: string;
	hasKey: boolean;
	models: ProviderModel[];
}
export interface ProviderInput extends Omit<Provider, 'kind' | 'hasKey'> {
	apiKey?: string;
}
export interface BuiltinProvider {
	id: string;
	models: { id: string; name: string }[];
}
export type Tab = 'todo' | ReportType;
export interface ReportEvent {
	type: ReportType;
	key: string;
	phase: 'start' | 'delta' | 'done' | 'error';
	delta?: string;
	content?: string;
	updatedAt?: string;
	message?: string;
}
export interface PlanItem {
	text: string;
	date: string;
	tag: string;
	due?: string;
}
/** 一轮对话结束时汇总的改动 */
export interface TurnChanges {
	todos: { date: string; kind: 'added' | 'completed' | 'reopened' | 'updated' | 'deleted'; text: string }[];
	reports: { type: ReportType; date: string }[];
	settings: string[];
	files: string[];
}
export type ChatEvent =
	| { turnId: number; type: 'start'; at: number }
	| { turnId: number; type: 'thinking_start' | 'thinking_end'; at: number }
	| { turnId: number; type: 'thinking'; delta: string }
	| { turnId: number; type: 'plan'; callId: string; plan: { title: string; note: string; items: PlanItem[] } }
	| { turnId: number; type: 'text'; delta: string }
	| { turnId: number; type: 'tool_start'; callId: string; tool: string; label: string; args: unknown }
	| { turnId: number; type: 'confirm'; callId: string; question: string; allowAlways?: boolean; preview?: string }
	| { turnId: number; type: 'confirm_done'; callId: string; allow: boolean }
	| { turnId: number; type: 'tool_end'; callId: string; isError: boolean; denied: boolean; result: string }
	| { turnId: number; type: 'steer'; text: string; attachments: { kind: Attachment['kind']; name: string }[] }
	| { turnId: number; type: 'done'; error: string | null; canUndo: boolean; ms?: number; changes?: TurnChanges };
export interface NavigateEvent {
	view: Tab | 'settings';
	date?: string;
}

interface Bridge {
	invoke(channel: string, ...args: unknown[]): Promise<any>;
	on(channel: string, listener: (payload: any) => void): () => void;
}
declare global {
	interface Window {
		toduo: Bridge;
	}
}
const bridge = window.toduo;

export const api = {
	init: (): Promise<{ settings: Settings; today: string; shortcutOk: boolean }> => bridge.invoke('state:init'),
	getDay: (date: string): Promise<Day> => bridge.invoke('day:get', date),
	getWeek: (date: string): Promise<Week> => bridge.invoke('week:get', date),
	getMonth: (date: string): Promise<Month> => bridge.invoke('month:get', date),
	/** due 省略时主进程会从内容里识别「周五前」之类的说法 */
	addTodo: (date: string, input: { text: string; tag?: string; due?: string }): Promise<Todo> => bridge.invoke('todo:add', date, input),
	updateTodo: (date: string, id: number, patch: Partial<Pick<Todo, 'text' | 'tag' | 'note' | 'done' | 'due'>>): Promise<Todo> => bridge.invoke('todo:update', date, id, patch),
	addGroup: (date: string, name: string): Promise<string> => bridge.invoke('group:add', date, name),
	renameGroup: (date: string, from: string, to: string): Promise<string> => bridge.invoke('group:rename', date, from, to),
	removeGroup: (date: string, name: string): Promise<{ undo: number }> => bridge.invoke('group:remove', date, name),
	moveTodo: (date: string, id: number, targetId: number, after: boolean): Promise<Todo> => bridge.invoke('todo:move', date, id, targetId, after),
	removeTodo: (date: string, id: number): Promise<{ undo: number }> => bridge.invoke('todo:remove', date, id),
	/** 撤销界面上的一次删除（编号来自 removeTodo / removeGroup 的返回值） */
	undo: (token: number): Promise<boolean> => bridge.invoke('undo:apply', token),
	quickAdd: (text: string): Promise<Todo> => bridge.invoke('quick:add', text),
	quickHide: (): Promise<void> => bridge.invoke('quick:hide'),
	getReport: (type: ReportType, date: string): Promise<{ key: string; report: Report | null; generating: boolean; partial: string }> => bridge.invoke('report:get', type, date),
	saveReport: (type: ReportType, key: string, content: string): Promise<Report> => bridge.invoke('report:save', type, key, content),
	listReports: (): Promise<{ type: ReportType; key: string }[]> => bridge.invoke('report:list'),
	generateReport: (type: ReportType, date: string): Promise<{ ok: boolean; message?: string }> => bridge.invoke('report:generate', type, date),
	abortReport: (type: ReportType, key: string): Promise<void> => bridge.invoke('report:abort', type, key),
	/** 上一条还在处理时发出的消息是「插话」：返回 steered: true */
	chatSend: (text: string, view: { date: string; tab: Tab }, attachments: Attachment[] = []): Promise<{ turnId: number; error: string | null; steered?: boolean }> => bridge.invoke('chat:send', text, view, attachments),
	/** 计划卡片里勾选的事项加入待办，返回新加的位置（用来撤销） */
	applyPlan: (items: PlanItem[]): Promise<{ date: string; id: number }[]> => bridge.invoke('plan:apply', items),
	pickAttachments: (kind: 'image' | 'file'): Promise<{ attachments: Attachment[]; errors: string[] }> => bridge.invoke('chat:pickAttachments', kind),
	listAccounts: (): Promise<Account[]> => bridge.invoke('account:list'),
	login: (providerId: string): Promise<Account[]> => bridge.invoke('account:login', providerId),
	loginAnswer: (loginId: string, promptId: string, value: string | null): Promise<void> => bridge.invoke('account:answer', loginId, promptId, value),
	loginCancel: (loginId: string): Promise<void> => bridge.invoke('account:cancel', loginId),
	logout: (providerId: string): Promise<Account[]> => bridge.invoke('account:logout', providerId),
	listMcp: (): Promise<McpServer[]> => bridge.invoke('mcp:list'),
	saveMcp: (server: McpServer, previousName?: string): Promise<McpServer[]> => bridge.invoke('mcp:save', server, previousName),
	deleteMcp: (name: string): Promise<McpServer[]> => bridge.invoke('mcp:delete', name),
	mcpStatus: (): Promise<{ name: string; tools: string[] }[]> => bridge.invoke('mcp:status'),
	chatAbort: (): Promise<void> => bridge.invoke('chat:abort'),
	chatReset: (): Promise<void> => bridge.invoke('chat:reset'),
	chatHistory: (): Promise<unknown[]> => bridge.invoke('chat:history'),
	chatSaveHistory: (messages: unknown[]): Promise<void> => bridge.invoke('chat:saveHistory', messages),
	chatConfirm: (callId: string, answer: { allow: boolean; always?: boolean }): Promise<void> => bridge.invoke('chat:confirm', callId, answer),
	chatUndo: (turnId: number): Promise<boolean> => bridge.invoke('chat:undo', turnId),
	updateSettings: (patch: Partial<Settings> | { perms: Partial<Settings['perms']> }): Promise<{ settings: Settings; shortcutOk: boolean }> => bridge.invoke('settings:update', patch),
	listModels: (): Promise<ModelInfo[]> => bridge.invoke('models:list'),
	testModel: (ref: string): Promise<{ ok: boolean; message: string; ms?: number }> => bridge.invoke('models:test', ref),
	builtinProviders: (): Promise<BuiltinProvider[]> => bridge.invoke('providers:builtin'),
	listProviders: (): Promise<Provider[]> => bridge.invoke('providers:list'),
	saveProvider: (input: ProviderInput): Promise<Provider[]> => bridge.invoke('providers:save', input),
	deleteProvider: (id: string): Promise<Provider[]> => bridge.invoke('providers:delete', id),
	pickDir: (): Promise<string | null> => bridge.invoke('dialog:pickDir'),
	changeDataDir: (): Promise<{ changed: boolean; copied?: number; from?: string }> => bridge.invoke('data:changeDir'),
	openDataDir: (): Promise<void> => bridge.invoke('shell:openDataDir'),
	cliStatus: (): Promise<CliInfo> => bridge.invoke('cli:status'),
	cliInstall: (): Promise<CliInfo> => bridge.invoke('cli:install'),
	cliUninstall: (): Promise<CliInfo> => bridge.invoke('cli:uninstall'),
	on: <T,>(channel: 'data:changed' | 'report:event' | 'chat:event' | 'app:navigate' | 'settings:changed' | 'login:event' | 'app:openChat', listener: (payload: T) => void) => bridge.on(channel, listener),
};

/** Electron 的 IPC 会把错误包成 "Error invoking remote method 'x': Error: 原因"，这里只取原因。 */
export const errorText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const pad = (n: number) => String(n).padStart(2, '0');
export const parseDate = (s: string) => {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y, m - 1, d);
};
export const addDays = (s: string, n: number) => {
	const d = parseDate(s);
	d.setDate(d.getDate() + n);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const weekdayOf = (s: string) => WEEKDAYS[parseDate(s).getDay()];
export const shortDate = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
export const longDate = (s: string) => `${Number(s.slice(5, 7))} 月 ${Number(s.slice(8, 10))} 日 ${weekdayOf(s)}`;
export const clock = (iso: string) => {
	if (!iso) return '';
	const d = new Date(iso);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
