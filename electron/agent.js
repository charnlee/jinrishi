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

/** 原子写入一个只有本人可读的文件：先写临时文件再改名，写到一半崩溃也不会留下损坏的文件。 */
function writePrivate(file, text) {
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, text, { mode: 0o600 });
	fs.chmodSync(tmp, 0o600);
	fs.renameSync(tmp, file);
}

/**
 * 把模型服务返回的原始错误（常常是一段 JSON）翻成用户看得懂的话，原文附在后面方便排查。
 * 已经是中文提示的（应用自己抛的错误）原样返回。
 */
export function friendlyError(raw) {
	const text = String(raw || '').trim();
	if (!text) return '模型请求失败';
	if (/[一-鿿]/.test(text) && !/^\d{3}\b|[{"]/.test(text)) return text;
	const status = Number(text.match(/^(\d{3})\b/)?.[1] || text.match(/\b(?:status|code)\D{0,4}(\d{3})\b/i)?.[1]) || 0;
	const detail = (text.match(/"message"\s*:\s*"([^"]+)"/)?.[1] || text).slice(0, 160);
	const has = (re) => re.test(text);
	let hint = '';
	if (status === 401 || has(/authentication|invalid.*api.?key|api.?key.*invalid|unauthorized|incorrect api key/i)) hint = 'API Key 无效或已过期，请到「设置 › 模型」里检查';
	else if (status === 402 || has(/insufficient.?(balance|quota|credit)|余额不足|billing|payment required/i)) hint = '模型服务的账户余额不足，请先充值';
	else if (status === 403 || has(/permission|forbidden|not allowed/i)) hint = '这个 API Key 没有权限使用该模型';
	else if (status === 404 || has(/model.*(not found|does not exist)|no such model/i)) hint = '找不到这个模型，请检查模型 ID 或 Base URL';
	else if (status === 429 || has(/rate.?limit|too many requests/i)) hint = '请求太频繁或超出额度，请稍后再试';
	else if (status >= 500 || has(/overloaded|server error|bad gateway|service unavailable/i)) hint = '模型服务暂时不可用，请稍后再试';
	else if (has(/context.?(length|window)|maximum context|too long|token limit/i)) hint = '内容太长，超出了模型能处理的长度';
	else if (has(/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network|connection error|bad port|socket/i)) hint = '连不上模型服务，请检查网络或 Base URL';
	else if (has(/timeout|timed out/i)) hint = '模型服务响应超时，请稍后再试';
	return hint ? `${hint}（${detail}）` : `模型请求失败：${detail}`;
}

function lastAssistantError(session) {
	const last = [...session.messages].reverse().find((m) => m.role === 'assistant');
	if (last && (last.stopReason === 'error' || last.stopReason === 'aborted')) {
		return last.stopReason === 'aborted' ? '已停止' : friendlyError(last.errorMessage);
	}
	return null;
}

export class Agent {
	/**
	 * @param {{ agentDir: string, store: import('./store.js').Store, settings: import('./store.js').SettingsStore,
	 *   emit: (channel: string, payload: any) => void,
	 *   secrets?: { encrypt: (text: string) => string, decrypt: (data: string) => string } | null }} deps
	 *   secrets 用来加密 API Key（应用里是系统钥匙串）；不提供时密钥以明文保存在仅本人可读的文件里。
	 */
	constructor({ agentDir, store, settings, emit, secrets = null }) {
		this.secrets = secrets;
		this.keysFile = path.join(agentDir, 'keys.json');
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
		this.chatFile = path.join(agentDir, 'chat.json');
		this.transcript = this.readChatFile().transcript;
		// 轮次编号接着上次的往下排，避免撤销时把旧记录里同号的轮次也标成已撤销
		this.turnSeq = Math.max(0, ...this.transcript.map((e) => Number(e.turnId) || 0));
		this.syncKeys();
	}

	// ---- API Key ----
	// 密钥不写进 models.json，加密后单独存在 keys.json；运行时解密放在本进程内存里，
	// 通过 pi 的 setRuntimeApiKey 交给模型运行时，不进环境变量（避免被子进程继承）。
	readKeys() {
		let text;
		try {
			text = fs.readFileSync(this.keysFile, 'utf8');
		} catch {
			return {};
		}
		try {
			const json = JSON.parse(text);
			if (json && typeof json === 'object' && !Array.isArray(json)) return json;
		} catch {}
		// 文件损坏：先挪到一边留作备份，避免下次保存时把其他密钥一起覆盖掉
		const backup = `${this.keysFile}.broken-${Date.now()}`;
		try {
			fs.renameSync(this.keysFile, backup);
			console.error(`keys.json 无法解析，已备份为 ${backup}`);
		} catch {}
		return {};
	}
	writeKeys(keys) {
		writePrivate(this.keysFile, JSON.stringify(keys, null, 2));
	}
	decodeKey(entry) {
		if (!entry || typeof entry.value !== 'string') return '';
		if (!entry.enc) return entry.value;
		try {
			return this.secrets ? this.secrets.decrypt(entry.value) : '';
		} catch {
			return ''; // 解不开（例如钥匙串拒绝访问）就当作没填；keys.json 里的条目保留，下次能解开时照常使用
		}
	}
	encodeKey(key) {
		if (this.secrets) {
			try {
				return { enc: true, value: this.secrets.encrypt(key) };
			} catch (e) {
				console.error('加密 API Key 失败，暂以明文保存：', e?.message);
			}
		}
		return { enc: false, value: key };
	}
	getKey(id) {
		return this.keys.get(id) || '';
	}
	/** keys.json 里有没有这个服务的条目（不管能不能解开）。 */
	hasStoredKey(id) {
		return Object.hasOwn(this.readKeys(), id);
	}
	setKey(id, key) {
		const keys = this.readKeys();
		keys[id] = this.encodeKey(key);
		this.writeKeys(keys);
		this.keys.set(id, key);
	}
	dropKey(id) {
		const keys = this.readKeys();
		if (Object.hasOwn(keys, id)) {
			const rest = Object.fromEntries(Object.entries(keys).filter(([k]) => k !== id));
			this.writeKeys(rest);
		}
		this.keys.delete(id);
	}
	/** 启动时：把写在 models.json 里的密钥搬到 keys.json；能加密时把明文条目升级为加密；解密到内存。 */
	syncKeys() {
		this.keys = new Map();
		const json = this.readModelsFile();
		const keys = this.readKeys();
		let keysChanged = false;
		let modelsChanged = false;
		for (const [id, provider] of Object.entries(json.providers)) {
			if (typeof provider.apiKey !== 'string') continue;
			// 开发过程中的一个版本在这里存过 `$JINRISHI_KEY_…` 引用，不是密钥本身，直接去掉
			if (provider.apiKey && !provider.apiKey.startsWith('$JINRISHI_KEY_')) {
				keys[id] = this.encodeKey(provider.apiKey);
				keysChanged = true;
			}
			const rest = Object.fromEntries(Object.entries(provider).filter(([k]) => k !== 'apiKey'));
			json.providers = Object.fromEntries(Object.entries(json.providers).filter(([k]) => k !== id));
			if (Object.keys(rest).length) json.providers[id] = rest; // 去掉密钥后什么都不剩的条目（内置服务商）整个拿掉
			modelsChanged = true;
		}
		for (const [id, entry] of Object.entries(keys)) {
			const key = this.decodeKey(entry);
			if (!key) continue;
			this.keys.set(id, key);
			if (!entry.enc && this.secrets) {
				const upgraded = this.encodeKey(key);
				if (upgraded.enc) {
					keys[id] = upgraded;
					keysChanged = true;
				}
			}
		}
		// 先写 keys.json 再改 models.json：中途失败时密钥至少还在原处
		if (keysChanged) this.writeKeys(keys);
		if (modelsChanged) writePrivate(this.modelsFile, JSON.stringify(json, null, 2));
	}

	// ---- 模型与服务配置 ----
	async runtime() {
		if (!this._rt) {
			const rt = await ModelRuntime.create({ authPath: path.join(this.agentDir, 'auth.json'), modelsPath: this.modelsFile });
			for (const [id, key] of this.keys) await rt.setRuntimeApiKey(id, key);
			this._rt = rt;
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
		writePrivate(this.modelsFile, JSON.stringify(json, null, 2));
		this._rt = null;
		// 不在这里中断对话：正在进行的一轮照常跑完，撤销记录也保留；下一轮开始时用新配置重建会话
		if (this.chat) this.chat.signature = null;
	}
	/** 给界面看的服务列表；API Key 不返回，只返回是否已填。 */
	async listProviders() {
		const builtin = new Set((await this.builtinProviders()).map((p) => p.id));
		const { providers } = this.readModelsFile();
		const entries = new Map(Object.entries(providers));
		// 只填了 API Key、没改其他设置的内置服务商不在 models.json 里（空条目 pi 不接受），从密钥文件补上
		for (const id of Object.keys(this.readKeys())) if (builtin.has(id) && !entries.has(id)) entries.set(id, {});
		return [...entries].map(([id, p]) => ({
			id,
			kind: builtin.has(id) ? 'builtin' : 'custom',
			name: p.name || id,
			baseUrl: p.baseUrl || '',
			api: p.api || '',
			hasKey: Boolean(this.getKey(id)),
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
		// 只有填了新密钥才写入；没填就保留原来的（即使暂时解不开，也不能顺手删掉）
		const typed = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
		if (typed) this.setKey(id, typed);
		else if (builtin.has(id) && !this.getKey(id) && !this.hasStoredKey(id)) throw new Error('请填写 API Key');
		// 内置服务商没有任何自定义项时不写条目：pi 不接受空的服务配置
		json.providers = Object.fromEntries(Object.entries(json.providers).filter(([k]) => k !== id));
		if (Object.keys(next).length) json.providers[id] = next;
		this.writeModelsFile(json);
		return this.listProviders();
	}
	async deleteProvider(id) {
		const json = this.readModelsFile();
		delete json.providers[id];
		this.dropKey(id);
		this.writeModelsFile(json);
		return this.listProviders();
	}
	async listModels() {
		const rt = await this.runtime();
		const configured = new Set([...Object.keys(this.readModelsFile().providers), ...Object.keys(this.readKeys())]);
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
			return { ok: false, message: friendlyError(e.message) };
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
		// 在任何 await 之前先占位：同一篇报告不能同时生成两份；会话建好之前点「停止」也要生效
		const job = { session: null, aborted: false, content: '' };
		this.reportJobs.set(jobKey, job);
		const s = this.settings.get();
		let session;
		let content = '';
		this.emit('report:event', { type, key, phase: 'start' });
		try {
			session = await this.openSession({ modelRef: s.reportModel || s.chatModel, systemPrompt: REPORT_SYSTEM });
			job.session = session;
			if (job.aborted) throw new Error('已停止');
			session.subscribe((event) => {
				if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
					content += event.assistantMessageEvent.delta;
					job.content = content;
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
			const message = friendlyError(e.message);
			this.emit('report:event', { type, key, phase: 'error', message });
			throw new Error(message);
		} finally {
			this.reportJobs.delete(jobKey);
			session?.dispose();
		}
	}
	async abortReport(type, key) {
		const job = this.reportJobs.get(`${type}/${key}`);
		if (!job) return;
		job.aborted = true;
		await job.session?.abort();
	}
	/** 这篇报告是否正在生成：界面切走再切回来时用来恢复「生成中」的状态。 */
	reportProgress(type, key) {
		const job = this.reportJobs.get(`${type}/${key}`);
		return job ? { generating: true, partial: job.content } : { generating: false, partial: '' };
	}

	// ---- 对话 ----
	chatSignature() {
		const s = this.settings.get();
		return JSON.stringify([s.chatModel, s.thinking, s.perms]);
	}
	// ---- 对话记录 ----
	// chat.json 里存两样东西：messages 是界面上的消息（含工具调用），原样存取；
	// transcript 是纯文字的问答，用来在会话重建后（重启、换模型）让模型接上之前的上下文。
	readChatFile() {
		try {
			const json = JSON.parse(fs.readFileSync(this.chatFile, 'utf8'));
			const valid = (e) => e && typeof e === 'object' && (e.role === 'user' || e.role === 'assistant') && typeof e.text === 'string';
			return {
				messages: Array.isArray(json?.messages) ? json.messages : [],
				transcript: Array.isArray(json?.transcript) ? json.transcript.filter(valid) : [],
			};
		} catch {
			return { messages: [], transcript: [] };
		}
	}
	/** 写对话记录失败只记日志：记录丢了可以接受，不能因此让对话卡住。 */
	writeChatFile(patch) {
		try {
			writePrivate(this.chatFile, JSON.stringify({ ...this.readChatFile(), ...patch }));
		} catch (e) {
			console.error('保存对话记录失败：', e?.message);
		}
	}
	loadHistory() {
		return this.readChatFile().messages;
	}
	saveHistory(messages) {
		if (Array.isArray(messages)) this.writeChatFile({ messages: messages.slice(-200) });
	}
	/** 用户点「新对话」：连同保存的记录一起清空。 */
	clearChat() {
		this.resetChat();
		this.transcript = [];
		this.writeChatFile({ messages: [], transcript: [] });
	}
	/** 之前的问答，截取最近的一段，放在新会话的第一条消息前面。 */
	transcriptDigest(limit = 8000) {
		const lines = [];
		let size = 0;
		for (let i = this.transcript.length - 1; i >= 0 && size < limit; i--) {
			const { role, text, undone } = this.transcript[i];
			const line = `${role === 'user' ? '用户' : '助手'}：${String(text).slice(0, 2000)}${undone && role === 'assistant' ? '\n（注意：这一轮做的更改后来被用户撤销了，已经不存在）' : ''}`;
			lines.unshift(line);
			size += line.length;
		}
		return lines.length ? `[之前的对话记录，仅供了解上下文；助手说已完成的操作确实执行过（标注撤销的除外），不要重复执行]\n${lines.join('\n')}\n[记录结束]` : '';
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
		// 会话重建（换了模型、权限或模型服务）时，「本次对话都允许」不再沿用：
		// 用户把某类操作改回「每次询问」后必须重新被问到
		this.alwaysAllow.clear();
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
				this.turn.reply += event.assistantMessageEvent.delta;
				this.emit('chat:event', { turnId, type: 'text', delta: event.assistantMessageEvent.delta });
			} else if (event.type === 'tool_execution_start') {
				this.emit('chat:event', { turnId, type: 'tool_start', callId: event.toolCallId, tool: event.toolName, label: labels.get(event.toolName) || event.toolName, args: event.args });
			} else if (event.type === 'tool_execution_end') {
				const text = (event.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
				this.emit('chat:event', { turnId, type: 'tool_end', callId: event.toolCallId, isError: Boolean(event.isError), denied: this.turn.denied.has(event.toolCallId), result: text });
			}
		});
		this.chat = { session, signature, seeded: false };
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
		const turn = { id: ++this.turnSeq, snapshots: new Map(), changed: false, denied: new Set(), reply: '' };
		this.turn = turn;
		this.emit('chat:event', { turnId: turn.id, type: 'start' });
		let error = null;
		try {
			const session = await this.ensureChat();
			const context = `[环境信息] 今天是 ${today()}（${weekdayOf(today())}）。界面正在查看 ${this.view.date}（${weekdayOf(this.view.date)}）的「${{ todo: '待办', daily: '日报', weekly: '周报' }[this.view.tab] || '待办'}」标签。`;
			// 会话是新建的（刚启动、换了模型或权限）而之前聊过：把之前的问答带上
			const history = this.chat.seeded ? '' : this.transcriptDigest();
			this.chat.seeded = true;
			await session.prompt(`${history ? `${history}\n\n` : ''}${context}\n\n${text}`);
			error = lastAssistantError(session);
		} catch (e) {
			error = friendlyError(e.message);
		} finally {
			this.turn = null;
			if (turn.changed) {
				// 同时记下这一轮结束时各天文件的样子：撤销前要确认之后没人再动过这些天
				const after = new Map([...turn.snapshots.keys()].map((date) => [date, this.store.snapshotDay(date)]));
				this.undoLog.set(turn.id, { before: turn.snapshots, after });
				if (this.undoLog.size > 30) this.undoLog.delete(this.undoLog.keys().next().value);
			}
			this.emit('chat:event', { turnId: turn.id, type: 'done', error, canUndo: turn.changed && turn.snapshots.size > 0 });
			// 只记下顺利完成的轮次：失败或中断的请求不能在下次被当成「已经做过」
			if (!error && turn.reply.trim()) {
				this.transcript.push({ role: 'user', text, turnId: turn.id }, { role: 'assistant', text: turn.reply.trim(), turnId: turn.id });
				this.transcript = this.transcript.slice(-60);
				this.writeChatFile({ transcript: this.transcript });
			}
		}
		return { turnId: turn.id, error };
	}
	async chatAbort() {
		for (const resolve of this.pendingConfirm.values()) resolve({ allow: false });
		await this.chat?.session.abort();
	}
	chatUndo(turnId) {
		const entry = this.undoLog.get(turnId);
		if (!entry) throw new Error('这一轮的更改已无法撤销');
		// 撤销是把整天的文件恢复成这一轮之前的样子；如果之后这一天又被改过（手动或后面的对话），
		// 恢复会把那些改动一起抹掉，所以这种情况拒绝撤销
		for (const [date, text] of entry.after) {
			if (this.store.snapshotDay(date) !== text) throw new Error(`${date} 在这之后又有改动，为了不丢掉那些改动，这一轮已不能撤销`);
		}
		for (const [date, text] of entry.before) this.store.restoreDay(date, text);
		this.undoLog.delete(turnId);
		this.transcript = this.transcript.map((e) => (e.turnId === turnId ? { ...e, undone: true } : e));
		this.writeChatFile({ transcript: this.transcript });
		this.emit('data:changed', {});
		return true;
	}
	dispose() {
		this.resetChat();
	}
}
