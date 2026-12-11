// 文件与命令工具：直接复用 pi 自带的 read / ls / find / grep / edit / write / bash（Windows 上是 powershell），
// 外面再包一层今日事自己的保护——pi 本身不限制路径，所以限制全在这里：
//   1. 只能访问「数据目录 + 设置里添加的工作文件夹」，越界一律拒绝（会先解开符号链接再判断）；
//   2. 密钥、SSH、.env 这类敏感位置不管怎么设置都不能访问；应用自己的配置目录（含 API Key）也不能访问；
//   3. 数据目录里的待办和报告只能读，改动必须走待办 / 报告工具（有校验、可撤销）；
//   4. 改文件、执行命令按权限设置询问，确认框里写清楚改哪个文件、执行什么命令；
//   5. 命令在工作文件夹里执行，去掉环境变量里看起来像密钥的值，默认 2 分钟超时。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, createPowerShellToolDefinition, createReadToolDefinition, createWriteToolDefinition } from '@earendil-works/pi-coding-agent';

const IS_WIN = process.platform === 'win32';
const DEFAULT_TIMEOUT = 120; // 秒
const MAX_TIMEOUT = 600;

/** 不管在不在工作文件夹里都不能碰的文件 / 目录名 */
const DENY_NAMES = [/^\.env(\..+)?$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /\.(pem|p12|pfx|key|keychain|keychain-db)$/i, /^\.netrc$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^credentials(\.json)?$/i];
const DENY_DIRS = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gcloud', 'Library/Keychains'];
/** 环境变量名里带这些词的不传给命令 */
const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION)/i;

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
/** 解开符号链接后的真实路径；文件还不存在时，解开最近一层存在的上级目录再拼回去。 */
function realPath(p) {
	let cur = p;
	const rest = [];
	for (;;) {
		try {
			return path.join(fs.realpathSync.native(cur), ...rest.reverse());
		} catch {
			const parent = path.dirname(cur);
			if (parent === cur) return p;
			rest.push(path.basename(cur));
			cur = parent;
		}
	}
}

/**
 * @param {object} o
 * @param {() => string} o.dataDir 数据目录（待办、报告）
 * @param {string} o.agentDir 应用配置目录（API Key、模型配置、对话记录）
 * @param {() => string[]} o.workDirs 用户添加的工作文件夹
 */
export function createGuard({ dataDir, agentDir, workDirs }) {
	const home = os.homedir();
	const roots = () => [dataDir(), ...workDirs()].filter(Boolean).map((d) => realPath(path.resolve(d)));
	const cwd = () => workDirs()[0] || dataDir();
	const resolve = (p) => {
		let s = String(p ?? '').trim();
		if (s.startsWith('@')) s = s.slice(1);
		if (!s) return realPath(path.resolve(cwd()));
		if (s === '~' || s.startsWith('~/')) s = path.join(home, s.slice(1));
		return realPath(path.resolve(cwd(), s));
	};
	const denied = (abs) => {
		if (inside(abs, realPath(agentDir))) return '应用自己的配置（含 API Key）不能通过文件工具访问';
		const parts = abs.split(path.sep);
		if (parts.some((part) => DENY_NAMES.some((re) => re.test(part)))) return '这是密钥或凭据类文件，不能访问';
		for (const d of DENY_DIRS) if (inside(abs, realPath(path.join(home, d)))) return `${path.join('~', d)} 里是密钥或凭据，不能访问`;
		return '';
	};
	/** 检查一个路径；write 为真时还要求不在数据目录里。返回真实绝对路径，不允许时抛错。 */
	const check = (p, { write = false } = {}) => {
		const abs = resolve(p);
		const why = denied(abs);
		if (why) throw new Error(`拒绝访问 ${p}：${why}`);
		const allowed = roots();
		if (!allowed.some((r) => inside(abs, r))) throw new Error(`拒绝访问 ${p}：不在允许的文件夹里。可访问：${allowed.join('、')}。需要访问别的文件夹，请让用户在「设置 › 文件与命令」里添加。`);
		const data = realPath(path.resolve(dataDir()));
		if (write && inside(abs, data)) throw new Error(`拒绝修改 ${p}：这是今日事的数据目录，待办和报告请用对应的工具修改`);
		return abs;
	};
	const display = (abs) => (inside(abs, home) ? `~${abs.slice(home.length)}` : abs);
	return { check, cwd, roots, display, denied };
}

/**
 * 一行结果里可能是哪个文件：ls / find 是整行（或冒号、制表符前面），
 * grep 的匹配行是「文件:行号: 内容」，带上下文时周围的行是「文件-行号- 内容」。
 * 文件名本身也可能含这些符号，所以把每个可能的切分位置都列出来，只要有一个是敏感文件就整行去掉。
 */
function candidateFiles(line) {
	const out = [line.split(/[:\t]/)[0]];
	for (const m of line.matchAll(/(?::\d+:|-\d+-)(?= |$)/g)) out.push(line.slice(0, m.index));
	return out.map((f) => f.replace(/\/$/, '')).filter(Boolean);
}
/** grep / find / ls 的结果里可能列出敏感文件（比如工作文件夹里的 .env）或带出它的内容，逐行过滤掉 */
function scrubListing(result, guard, base) {
	const bad = (file) => Boolean(guard.denied(path.resolve(base, file))) || file.split(/[\\/]/).some((part) => DENY_NAMES.some((re) => re.test(part)));
	const content = (result?.content || []).map((c) => {
		if (c.type !== 'text') return c;
		const lines = c.text.split('\n').filter((line) => !candidateFiles(line).some(bad));
		return { ...c, text: lines.join('\n') };
	});
	return { ...result, content };
}

/**
 * @param {object} o
 * @param {ReturnType<typeof createGuard>} o.guard
 * @param {(callId: string, group: string, question: string) => Promise<boolean>} o.confirm
 * @param {Record<string, string>} o.perms
 */
export function buildFileTools({ guard, confirm, perms, onWrite = () => {} }) {
	const cwd = guard.cwd();
	const DENIED = { content: [{ type: 'text', text: '用户拒绝了这次操作，没有执行。' }], details: {} };
	const env = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !SECRET_ENV.test(k) && !k.startsWith('JINRISHI_')));
	const shellOptions = { exposeSessionEnvironment: false, spawnHook: (ctx) => ({ ...ctx, cwd, env: env() }) };

	/** 把 pi 的工具定义包一层：改中文名、检查路径、按权限询问。 */
	const wrap = (group, def, { label, paths, ask, preview, after }) => ({
		group,
		def: {
			...def,
			label,
			executionMode: 'sequential',
			async execute(callId, params, signal, onUpdate, ctx) {
				const checked = paths(params);
				if (group !== 'fileRead') {
					const ok = await confirm(callId, group, ask(params, checked), preview ? preview(params) : '');
					if (!ok) return DENIED;
				}
				const result = await def.execute(callId, params, signal, onUpdate, { ...ctx, cwd });
				if (group === 'fileWrite') onWrite(checked[0]);
				return after ? after(result, params, checked) : result;
			},
		},
	});
	const one = (write) => (p) => [guard.check(p.path, { write })];
	// find 的 pattern、grep 的 glob 是相对搜索目录的通配符，不能用 ../ 或绝对路径跳出去（grep 的 pattern 是正则，不是路径）
	const noEscape = (g) => {
		if (typeof g === 'string' && (path.isAbsolute(g) || g.startsWith('~') || g.split(/[\\/]/).includes('..'))) throw new Error(`拒绝：通配符 ${g} 不能跳出搜索目录`);
	};
	const optional = (p) => [guard.check(p.path ?? '')];
	const findPaths = (p) => (noEscape(p.pattern), optional(p));
	const grepPaths = (p) => (noEscape(p.glob), optional(p));
	const scrub = (result, _p, [base]) => scrubListing(result, guard, base);
	const lines = (s) => String(s ?? '').split('\n').length;

	const shell = IS_WIN ? createPowerShellToolDefinition(cwd, shellOptions) : createBashToolDefinition(cwd, shellOptions);
	const tools = [
		wrap('fileRead', createReadToolDefinition(cwd), { label: '读取文件', paths: one(false) }),
		wrap('fileRead', createLsToolDefinition(cwd), { label: '列出目录', paths: optional, after: scrub }),
		wrap('fileRead', createFindToolDefinition(cwd), { label: '查找文件', paths: findPaths, after: scrub }),
		wrap('fileRead', createGrepToolDefinition(cwd), { label: '搜索内容', paths: grepPaths, after: scrub }),
		wrap('fileWrite', createEditToolDefinition(cwd), {
			label: '修改文件',
			paths: one(true),
			ask: (p, [abs]) => `要修改文件 ${guard.display(abs)} 吗？（${(p.edits || []).length || 1} 处替换）`,
			// 确认框里给出改动对比：- 原文 / + 新文
			preview: (p) => {
				const all = (p.edits || [])
					.map((e) => [...String(e.oldText ?? '').split('\n').map((l) => `- ${l}`), ...String(e.newText ?? '').split('\n').map((l) => `+ ${l}`)].join('\n'))
					.join('\n···\n')
					.split('\n');
				// 太长时截断，但要写明还有多少没显示，避免用户以为看到的就是全部改动
				let size = 0;
				const shown = [];
				for (const l of all) {
					if (size + l.length > 5000 || shown.length >= 120) break;
					shown.push(l);
					size += l.length + 1;
				}
				return shown.join('\n') + (shown.length < all.length ? `\n…（还有 ${all.length - shown.length} 行改动没有显示，可以拒绝后让助手分几次修改）` : '');
			},
		}),
		wrap('fileWrite', createWriteToolDefinition(cwd), {
			label: '写入文件',
			paths: one(true),
			ask: (p, [abs]) => `要${fs.existsSync(abs) ? '覆盖' : '新建'}文件 ${guard.display(abs)} 吗？（${lines(p.content)} 行）`,
			preview: (p) => {
				const all = String(p.content ?? '').split('\n');
				return all.slice(0, 40).map((l) => `+ ${l}`).join('\n') + (all.length > 40 ? `\n…（还有 ${all.length - 40} 行）` : '');
			},
		}),
		wrap('shell', shell, {
			label: '执行命令',
			// 命令能访问的范围没法逐条检查，所以靠「每次询问」把关：确认框里给出完整命令和执行位置
			paths: (p) => {
				const t = Number(p.timeout);
				p.timeout = Number.isFinite(t) && t > 0 ? Math.min(t, MAX_TIMEOUT) : DEFAULT_TIMEOUT;
				return [cwd];
			},
			ask: (p) => `要在 ${guard.display(cwd)} 里执行这条命令吗？\n${p.command}`,
		}),
	];
	return tools.filter((t) => perms[t.group] !== 'off').map((t) => t.def);
}

/** 给系统提示词用：说明文件工具能访问哪里、怎么用 */
export function fileToolsPrompt(guard, perms) {
	const on = ['fileRead', 'fileWrite', 'shell'].filter((g) => perms[g] !== 'off');
	if (!on.length) return '';
	const names = { fileRead: '读取文件（read、ls、find、grep）', fileWrite: '修改文件（edit、write）', shell: `执行命令（${IS_WIN ? 'powershell' : 'bash'}）` };
	return `
文件与命令工具：
- 可用：${on.map((g) => names[g]).join('；')}。
- 只能访问这些文件夹：${guard.roots().map(guard.display).join('、')}；相对路径从 ${guard.display(guard.cwd())} 算起。越界或敏感文件会被拒绝，不要尝试绕过。
- 待办和报告一律用待办 / 报告工具读写，不要直接改数据目录里的文件。
- 这些工具用来读项目资料、整理信息、按用户要求改文件或运行命令。改文件、执行命令前先想清楚，一次只做必要的改动；命令不要做删除、安装、联网上传这类有破坏性或副作用的事，除非用户明确要求。
- 文件和命令的改动不能通过「撤销更改」恢复，完成后说清楚改了哪些文件。`;
}
