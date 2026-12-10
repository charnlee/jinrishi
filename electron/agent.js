// AI 内核：把内置的 pi 封装成「写报告」和「带工具的对话」两种用法。不依赖 Electron。
import fs from 'node:fs';
import path from 'node:path';
import { createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { isDate, today, weekdayOf, addDays, weekNumber } from './store.js';
import { buildTools } from './tools.js';

const REPORT_SYSTEM = `你是一个工作报告撰写助手。根据用户给出的待办记录和模板，写出可以直接发给上级的报告。
要求：
- 只依据给出的记录，不编造没有发生的事情、数字或结论。
- 严格按模板的标题结构输出 Markdown，把模板里括号中的说明替换成实际内容；某一节没有内容就写「无」。
- 合并同一项目的事项，语言简洁、书面、具体；优先使用完成备注里的结果。
- 直接输出报告正文，不要加开场白、解释或代码块围栏。`;

const CHAT_SYSTEM = `你是待办桌面应用「今日事」里的助手，通过工具帮用户操作这个应用：管理待办、生成和修改日报周报、切换页面、调整设置。
规则：
- 需要改动数据时一定调用工具完成，不要只在文字里声称已经完成。
- 用户用描述指代某条待办时，先用 todo_list 找到它的编号，再操作；有多条都匹配且无法判断时，先问用户。
- 日期一律用 YYYY-MM-DD。用户没说日期时，默认是界面当前正在查看的那一天。
- 工具返回「用户拒绝」时，不要重试，简单说明没有执行即可。
- 操作完成后用一两句话说明结果，不要复述工具的原始输出。回答用简体中文，不使用表情符号。`;

function makeLoader(systemPrompt) {
	return {
		getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
		getSkills: () => ({ skills: [], diagnostics: [] }),
		getPrompts: () => ({ prompts: [], diagnostics: [] }),
		getThemes: () => ({ themes: [], diagnostics: [] }),
		getAgentsFiles: () => ({ agentsFiles: [] }),
		getSystemPrompt: () => systemPrompt,
		getSystemPromptSource: () => undefined,
		getAppendSystemPrompt: () => [],
		getAppendSystemPromptSources: () => [],
		extendResources: () => {},
		reload: async () => {},
	};
}

function lastAssistantError(session) {
	const last = [...session.messages].reverse().find((m) => m.role === 'assistant');
	if (last && (last.stopReason === 'error' || last.stopReason === 'aborted')) {
		return last.stopReason === 'aborted' ? '已停止' : last.errorMessage || '模型请求失败';
	}
	return null;
}

export class Agent {
	/**
	 * @param {{ agentDir: string, store: import('./store.js').Store, settings: import('./store.js').SettingsStore,
	 *   emit: (channel: string, payload: any) => void }} deps
	 */
	constructor({ agentDir, store, settings, emit }) {
		this.agentDir = agentDir;
		this.store = store;
		this.settings = settings;
		this.emit = emit;
		this.modelsFile = path.join(agentDir, 'models.json');
		fs.mkdirSync(agentDir, { recursive: true });
		this._rt = null;
		this._builtin = null;
		this.chat = null; // { session, signature }
		this.turn = null;
		this.turnSeq = 0;
		this.undoLog = new Map();
		this.pendingConfirm = new Map();
		this.alwaysAllow = new Set();
		this.view = { date: today(), tab: 'todo' };
		this.reportJobs = new Map();
	}

	// ---- 模型与服务配置 ----
	async runtime() {
		if (!this._rt) {
			this._rt = await ModelRuntime.create({ authPath: path.join(this.agentDir, 'auth.json'), modelsPath: this.modelsFile });
		}
		return this._rt;
	}
	async builtinProviders() {
		if (!this._builtin) {
			const rt = await ModelRuntime.create({ authPath: path.join(this.agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
			const byProvider = new Map();
			for (const m of rt.getAllModels()) {
				if (m.type && m.type !== 'chat' && m.type !== 'text') continue;
				if (!byProvider.has(m.provider)) byProvider.set(m.provider, []);
				byProvider.get(m.provider).push({ id: m.id, name: m.name || m.id });
			}
			this._builtin = [...byProvider.entries()].map(([id, models]) => ({ id, models })).sort((a, b) => a.id.localeCompare(b.id));
		}
		return this._builtin;
	}
	readModelsFile() {
		try {
			const json = JSON.parse(fs.readFileSync(this.modelsFile, 'utf8'));
			if (json && typeof json.providers === 'object') return json;
		} catch {}
		return { providers: {} };
	}
	writeModelsFile(json) {
		fs.writeFileSync(this.modelsFile, JSON.stringify(json, null, 2), { mode: 0o600 });
		fs.chmodSync(this.modelsFile, 0o600);
		this._rt = null;
		this.resetChat();
	}
	/** 给界面看的服务列表；API Key 不返回，只返回是否已填。 */
	async listProviders() {
		const builtin = new Set((await this.builtinProviders()).map((p) => p.id));
		const { providers } = this.readModelsFile();
		return Object.entries(providers).map(([id, p]) => ({
			id,
			kind: builtin.has(id) ? 'builtin' : 'custom',
			name: p.name || id,
			baseUrl: p.baseUrl || '',
			api: p.api || '',
			hasKey: Boolean(p.apiKey),
			models: (p.models || []).map((m) => ({ id: m.id, name: m.name || '', contextWindow: m.contextWindow || 128000, maxTokens: m.maxTokens || 16384, reasoning: Boolean(m.reasoning) })),
		}));
	}
	async saveProvider(input) {
		const id = String(input.id || '').trim();
		if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error('服务标识只能包含字母、数字、短横线和下划线');
		const builtin = new Set((await this.builtinProviders()).map((p) => p.id));
		const json = this.readModelsFile();
		const prev = json.providers[id] || {};
		const next = {};
		if (builtin.has(id)) {
			if (input.baseUrl) next.baseUrl = String(input.baseUrl).trim();
		} else {
			if (!input.baseUrl) throw new Error('自定义服务需要填写 Base URL');
			if (!input.api) throw new Error('请选择接口类型');
			const models = (input.models || []).filter((m) => String(m.id || '').trim());
			if (!models.length) throw new Error('至少填写一个模型 ID');
			next.name = String(input.name || id).trim();
			next.baseUrl = String(input.baseUrl).trim();
			next.api = input.api;
			next.models = models.map((m) => ({
				id: String(m.id).trim(),
				name: String(m.name || m.id).trim(),
				reasoning: Boolean(m.reasoning),
				input: ['text'],
				contextWindow: Number(m.contextWindow) || 128000,
				maxTokens: Number(m.maxTokens) || 16384,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			}));
		}
		const key = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : prev.apiKey;
		if (key) next.apiKey = key;
		else if (builtin.has(id)) throw new Error('请填写 API Key');
		json.providers[id] = next;
		this.writeModelsFile(json);
		return this.listProviders();
	}
	async deleteProvider(id) {
		const json = this.readModelsFile();
		delete json.providers[id];
		this.writeModelsFile(json);
		return this.listProviders();
	}
	async listModels() {
		const rt = await this.runtime();
		const configured = new Set(Object.keys(this.readModelsFile().providers));
		const available = await rt.getAvailable();
		return available
			.filter((m) => !m.type || m.type === 'chat' || m.type === 'text')
			.map((m) => ({ ref: `${m.provider}/${m.id}`, provider: m.provider, id: m.id, name: m.name || m.id, reasoning: Boolean(m.reasoning), configured: configured.has(m.provider) }))
			.sort((a, b) => Number(b.configured) - Number(a.configured) || a.ref.localeCompare(b.ref));
	}
	async resolveModel(ref) {
		const rt = await this.runtime();
		if (ref) {
			const slash = ref.indexOf('/');
			const model = rt.getModel(ref.slice(0, slash), ref.slice(slash + 1));
			if (model) return model;
		}
		const models = await this.listModels();
		if (!models.length) throw new Error('还没有可用的模型，请先在「设置 › 模型」里添加模型服务');
		return rt.getModel(models[0].provider, models[0].id);
	}
	async openSession({ modelRef, systemPrompt, tools = [], customTools = [] }) {
		const model = await this.resolveModel(modelRef);
		fs.mkdirSync(this.store.dir, { recursive: true });
		const { session } = await createAgentSession({
			cwd: this.store.dir,
			agentDir: this.agentDir,
			model,
			thinkingLevel: model.reasoning ? this.settings.get().thinking : 'off',
			modelRuntime: await this.runtime(),
			resourceLoader: makeLoader(systemPrompt),
			tools,
			customTools,
			sessionManager: SessionManager.inMemory(this.store.dir),
			settingsManager: SettingsManager.inMemory({}),
		});
		return session;
	}
	async testModel(ref) {
		const started = Date.now();
		let session;
		try {
			session = await this.openSession({ modelRef: ref, systemPrompt: '你是连接测试助手。' });
			await session.prompt('只回复两个字母：OK');
			const error = lastAssistantError(session);
			if (error) return { ok: false, message: error };
			return { ok: true, message: (session.getLastAssistantText() || '').trim().slice(0, 80), ms: Date.now() - started };
		} catch (e) {
			return { ok: false, message: e.message };
		} finally {
			session?.dispose();
		}
	}

	// ---- 报告 ----
	reportPrompt(type, key, instructions) {
		const s = this.settings.get();
		if (type === 'daily') {
			const template = s.dailyTemplate.replaceAll('{日期}', `${key}（${weekdayOf(key)}）`);
			return `请写 ${key} 的工作日报。\n\n【当天待办记录】\n${this.store.dayDigest(key)}\n\n【模板】\n${template}${instructions ? `\n\n【额外要求】\n${instructions}` : ''}`;
		}
		const end = addDays(key, 6);
		const parts = [];
		for (let i = 0; i < 7; i++) {
			const d = addDays(key, i);
			if (d > today()) break;
			parts.push(this.store.dayDigest(d));
			const daily = this.store.getReport('daily', d);
			if (daily) parts.push(`${d} 的日报：\n${daily.content}`);
		}
		const template = s.weeklyTemplate.replaceAll('{周数}', String(weekNumber(addDays(key, 3)))).replaceAll('{起止日期}', `${key} 至 ${end}`);
		return `请写 ${key} 至 ${end} 这一周的工作周报。\n\n【本周每天的待办记录与日报】\n${parts.join('\n\n')}\n\n【模板】\n${template}${instructions ? `\n\n【额外要求】\n${instructions}` : ''}`;
	}
	async generateReport({ type, date, instructions = '' }) {
		if (type !== 'daily' && type !== 'weekly') throw new Error('报告类型只能是 daily 或 weekly');
		const key = this.store.reportKey(type, isDate(date) ? date : today());
		const jobKey = `${type}/${key}`;
		if (this.reportJobs.has(jobKey)) throw new Error('这篇报告正在生成中');
		const s = this.settings.get();
		let session;
		let content = '';
		this.emit('report:event', { type, key, phase: 'start' });
		try {
			session = await this.openSession({ modelRef: s.reportModel || s.chatModel, systemPrompt: REPORT_SYSTEM });
			this.reportJobs.set(jobKey, session);
			session.subscribe((event) => {
				if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
					content += event.assistantMessageEvent.delta;
					this.emit('report:event', { type, key, phase: 'delta', delta: event.assistantMessageEvent.delta });
				}
			});
			await session.prompt(this.reportPrompt(type, key, instructions));
			const error = lastAssistantError(session);
			if (error) throw new Error(error);
			content = content.trim();
			if (!content) throw new Error('模型没有返回内容');
			const saved = this.store.saveReport(type, key, content);
			this.emit('report:event', { type, key, phase: 'done', content, updatedAt: saved.updatedAt });
			return saved;
		} catch (e) {
			this.emit('report:event', { type, key, phase: 'error', message: e.message });
			throw e;
		} finally {
			this.reportJobs.delete(jobKey);
			session?.dispose();
		}
	}
	async abortReport(type, key) {
		await this.reportJobs.get(`${type}/${key}`)?.abort();
	}

	// ---- 对话 ----
	chatSignature() {
		const s = this.settings.get();
		return JSON.stringify([s.chatModel, s.thinking, s.perms]);
	}
	resetChat() {
		for (const resolve of this.pendingConfirm.values()) resolve({ allow: false });
		this.pendingConfirm.clear();
		this.chat?.session.dispose();
		this.chat = null;
		this.alwaysAllow.clear();
		this.undoLog.clear();
	}
	async ensureChat() {
		const signature = this.chatSignature();
		if (this.chat && this.chat.signature === signature) return this.chat.session;
		this.chat?.session.dispose();
		const tools = buildTools(this);
		const session = await this.openSession({
			modelRef: this.settings.get().chatModel,
			systemPrompt: CHAT_SYSTEM,
			tools: tools.map((t) => t.name),
			customTools: tools,
		});
		const labels = new Map(tools.map((t) => [t.name, t.label]));
		session.subscribe((event) => {
			const turnId = this.turn?.id;
			if (!turnId) return;
			if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
				this.emit('chat:event', { turnId, type: 'text', delta: event.assistantMessageEvent.delta });
			} else if (event.type === 'tool_execution_start') {
				this.emit('chat:event', { turnId, type: 'tool_start', callId: event.toolCallId, tool: event.toolName, label: labels.get(event.toolName) || event.toolName, args: event.args });
			} else if (event.type === 'tool_execution_end') {
				const text = (event.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
				this.emit('chat:event', { turnId, type: 'tool_end', callId: event.toolCallId, isError: Boolean(event.isError), denied: this.turn.denied.has(event.toolCallId), result: text });
			}
		});
		this.chat = { session, signature };
		return session;
	}
	/** 工具执行前的确认。返回 true 表示可以执行。 */
	async confirm(callId, group, question) {
		const perm = this.settings.get().perms[group] || 'auto';
		if (perm === 'auto' || this.alwaysAllow.has(group)) return true;
		const turnId = this.turn?.id;
		this.emit('chat:event', { turnId, type: 'confirm', callId, question });
		const answer = await new Promise((resolve) => this.pendingConfirm.set(callId, resolve));
		this.pendingConfirm.delete(callId);
		if (answer.allow && answer.always) this.alwaysAllow.add(group);
		if (!answer.allow) this.turn?.denied.add(callId);
		this.emit('chat:event', { turnId, type: 'confirm_done', callId, allow: Boolean(answer.allow) });
		return Boolean(answer.allow);
	}
	answerConfirm(callId, answer) {
		this.pendingConfirm.get(callId)?.(answer);
	}
	/** 工具改动某天的待办前调用：记下原样，供「撤销更改」恢复。 */
	touchDay(date) {
		this.store.getDay(date);
		if (this.turn && !this.turn.snapshots.has(date)) this.turn.snapshots.set(date, this.store.snapshotDay(date));
	}
	dataChanged(date) {
		if (this.turn) this.turn.changed = true;
		this.emit('data:changed', { date });
	}
	async chatSend(text, view) {
		if (this.turn) throw new Error('上一条消息还在处理中');
		if (view && isDate(view.date)) this.view = { date: view.date, tab: view.tab || 'todo' };
		const turn = { id: ++this.turnSeq, snapshots: new Map(), changed: false, denied: new Set() };
		this.turn = turn;
		this.emit('chat:event', { turnId: turn.id, type: 'start' });
		let error = null;
		try {
			const session = await this.ensureChat();
			const context = `[环境信息] 今天是 ${today()}（${weekdayOf(today())}）。界面正在查看 ${this.view.date}（${weekdayOf(this.view.date)}）的「${{ todo: '待办', daily: '日报', weekly: '周报' }[this.view.tab] || '待办'}」标签。`;
			await session.prompt(`${context}\n\n${text}`);
			error = lastAssistantError(session);
		} catch (e) {
			error = e.message;
		} finally {
			this.turn = null;
			if (turn.changed) {
				this.undoLog.set(turn.id, turn.snapshots);
				if (this.undoLog.size > 30) this.undoLog.delete(this.undoLog.keys().next().value);
			}
			this.emit('chat:event', { turnId: turn.id, type: 'done', error, canUndo: turn.changed && turn.snapshots.size > 0 });
		}
		return { turnId: turn.id, error };
	}
	async chatAbort() {
		for (const resolve of this.pendingConfirm.values()) resolve({ allow: false });
		await this.chat?.session.abort();
	}
	chatUndo(turnId) {
		const snapshots = this.undoLog.get(turnId);
		if (!snapshots) throw new Error('这一轮的更改已无法撤销');
		for (const [date, text] of snapshots) this.store.restoreDay(date, text);
		this.undoLog.delete(turnId);
		this.emit('data:changed', {});
		return true;
	}
	dispose() {
		this.resetChat();
	}
}
