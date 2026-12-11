// MCP：让对话助手用上外部服务的工具（日历、Notion、GitHub……）。
// 用 pi 自带的 MCP 客户端扩展；服务器列表由今日事自己保存（agent/mcp.json，仅本人可读，可能含令牌），
// 再包一个拦截扩展：每次调用 MCP 工具前按「MCP 工具」权限询问用户。
import fs from 'node:fs';
import path from 'node:path';
import { createMcpExtension } from '@earendil-works/pi-coding-agent';

// MCP 服务器的 OAuth 令牌存储类没有从包入口导出，按文件位置加载（不经过包的 exports 限制）
const { McpOAuthCredentialStore } = await import(new URL('./extensions/mcp/oauth.js', import.meta.resolve('@earendil-works/pi-coding-agent')).href);

/**
 * MCP 服务器登录拿到的令牌：加密后存在今日事自己的配置目录里（默认会明文写到 ~/.pi/agent/mcp-auth.json）。
 * 实现 pi 的 AuthStorageBackend：读出整个文件内容交给回调，回调给出新内容就写回去。
 */
export class EncryptedAuthBackend {
	constructor(file, { encode, decode, write }) {
		this.file = file;
		this.encode = encode;
		this.decode = decode;
		this.write = write;
		this.queue = Promise.resolve();
	}
	read() {
		try {
			return this.decode(JSON.parse(fs.readFileSync(this.file, 'utf8'))) || undefined;
		} catch {
			return undefined;
		}
	}
	save(next) {
		if (next !== undefined) this.write(this.file, JSON.stringify(this.encode(next)));
	}
	withLock(fn) {
		const { result, next } = fn(this.read());
		this.save(next);
		return result;
	}
	withLockAsync(fn) {
		const run = this.queue.then(async () => {
			const { result, next } = await fn(this.read());
			this.save(next);
			return result;
		});
		this.queue = run.catch(() => {});
		return run;
	}
}

// 不能含连续两个下划线：工具全名是 mcp__服务名__工具名，按 __ 拆分
const NAME_RE = /^(?!.*__)[A-Za-z0-9_-]{1,40}$/;

/** 读服务器列表：[{ name, enabled, command, args, env, url, headers }] */
export function readMcpServers(file) {
	try {
		const json = JSON.parse(fs.readFileSync(file, 'utf8'));
		return Object.entries(json.mcpServers || {}).map(([name, c]) => ({ name, enabled: c.enabled !== false, command: c.command || '', args: c.args || [], env: c.env || {}, url: c.url || '', headers: c.headers || {} }));
	} catch {
		return [];
	}
}

/** 校验并整理一个服务器配置；返回写进 mcp.json 的形状 */
export function normalizeMcpServer(input) {
	const name = String(input?.name || '').trim();
	if (!NAME_RE.test(name)) throw new Error('名称只能用英文字母、数字、- 和 _（不能连续两个 _），最多 40 个字符');
	const pairs = (obj) => Object.fromEntries(Object.entries(obj && typeof obj === 'object' ? obj : {}).filter(([k, v]) => k && typeof v === 'string').map(([k, v]) => [String(k).trim(), v]));
	const url = String(input.url || '').trim();
	const command = String(input.command || '').trim();
	if (!url && !command) throw new Error('请填写启动命令，或者服务器地址（URL）');
	if (url && !/^https?:\/\//i.test(url)) throw new Error('服务器地址要以 http:// 或 https:// 开头');
	const config = url ? { url, headers: pairs(input.headers) } : { command, args: (Array.isArray(input.args) ? input.args : []).map(String), env: pairs(input.env) };
	if (input.enabled === false) config.enabled = false;
	config.exposure = 'direct'; // 工具直接交给模型（不走 codemode / 工具搜索）
	return { name, config };
}

export function writeMcpServers(file, servers, write) {
	const mcpServers = Object.fromEntries(servers.map((s) => {
		const { name, config } = normalizeMcpServer(s);
		return [name, config];
	}));
	write(file, JSON.stringify({ mcpServers }, null, 2));
}

/**
 * 给对话会话用的扩展：MCP 客户端 + 调用前确认。
 * @param {{ file: string, logPath: string, authFile: string, agentDir: string, codec: { encode: Function, decode: Function, write: Function }, confirm: (callId: string, group: string, question: string) => Promise<boolean>, openUrl: (url: string) => void }} o
 */
export function mcpExtensions({ file, logPath, authFile, agentDir, codec, confirm, openUrl }) {
	const loadConfig = () => {
		const servers = readMcpServers(file).map((s) => {
			const { name, config } = normalizeMcpServer(s);
			return { name, config, source: file, scope: 'global' };
		});
		return { servers, autoEnableCodemode: false, errors: [] };
	};
	const credentials = new McpOAuthCredentialStore(new EncryptedAuthBackend(authFile, codec), agentDir);
	const client = createMcpExtension({ loadConfig, logPath, openUrl, credentials, startupWaitMs: 8000 });
	const gate = (pi) => {
		pi.on('tool_call', async (event) => {
			if (!event.toolName?.startsWith('mcp__')) return undefined;
			const [, server, ...rest] = event.toolName.split('__');
			const ok = await confirm(event.toolCallId, 'mcp', `要调用 MCP 服务「${server}」的工具 ${rest.join('__')} 吗？`);
			return ok ? undefined : { block: true, reason: '用户拒绝了这次操作，没有执行。' };
		});
	};
	return [
		{ name: 'jinrishi-mcp', factory: client },
		{ name: 'jinrishi-mcp-gate', factory: gate },
	];
}

/** mcp__server__tool → 「server · tool」 */
export const mcpLabel = (toolName) => {
	const [, server, ...rest] = toolName.split('__');
	return `${server} · ${rest.join('__')}`;
};

export const mcpPaths = (agentDir) => ({ file: path.join(agentDir, 'mcp.json'), logPath: path.join(agentDir, 'mcp.log'), authFile: path.join(agentDir, 'mcp-auth.json'), agentDir });
