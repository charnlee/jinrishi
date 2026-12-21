// 设置页里的几块：订阅账号登录、MCP 服务器、快捷指令（斜杠命令）、命令行工具。
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, errorText, type Account, type CliInfo, type LoginEvent, type McpServer, type Perm, type PromptTemplate, type Settings } from './api';

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
	return <button role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)} />;
}

// ---- 订阅账号 ----
type Prompt = Extract<LoginEvent, { type: 'prompt' }>;
interface LoginState {
	providerId: string;
	loginId: string;
	notes: string[];
	url: string;
	code: string;
	prompt: Prompt | null;
}

export function AccountsSection({ onModelsChanged }: { onModelsChanged: () => Promise<unknown> }) {
	const [accounts, setAccounts] = useState<Account[]>([]);
	const [choice, setChoice] = useState('');
	const [login, setLogin] = useState<LoginState | null>(null);
	const [answer, setAnswer] = useState('');
	const [error, setError] = useState('');
	useEffect(() => {
		api.listAccounts().then(setAccounts).catch(() => {});
	}, []);
	useEffect(
		() =>
			api.on<LoginEvent>('login:event', (e) => {
				setLogin((prev) => {
					const base: LoginState = prev && prev.loginId === e.loginId ? prev : { providerId: e.providerId, loginId: e.loginId, notes: [], url: '', code: '', prompt: null };
					switch (e.type) {
						case 'auth_url':
						case 'device_code':
							return { ...base, url: e.url, code: e.code || base.code, notes: e.message ? [...base.notes, e.message] : base.notes };
						case 'info':
						case 'progress':
							return e.message ? { ...base, notes: [...base.notes, e.message].slice(-4) } : base;
						case 'prompt':
							setAnswer('');
							return { ...base, prompt: e };
						case 'prompt_closed':
							return base.prompt?.promptId === e.promptId ? { ...base, prompt: null } : base;
						default:
							return base;
					}
				});
			}),
		[],
	);
	const signedIn = accounts.filter((a) => a.signedIn);
	const available = accounts.filter((a) => !a.signedIn);
	const start = async (id: string) => {
		setError('');
		setLogin({ providerId: id, loginId: '', notes: ['正在打开登录页面…'], url: '', code: '', prompt: null });
		try {
			setAccounts(await api.login(id));
			await onModelsChanged();
		} catch (e) {
			const msg = errorText(e);
			if (msg !== '已取消登录') setError(msg);
		} finally {
			setLogin(null);
		}
	};
	const submit = (value: string | null) => {
		if (!login?.prompt) return;
		api.loginAnswer(login.loginId, login.prompt.promptId, value);
		setLogin({ ...login, prompt: null });
	};
	const nameOf = (id: string) => accounts.find((a) => a.id === id)?.name || id;

	return (
		<>
			<div className="item">
				<div className="label">
					<div>用订阅账号登录</div>
					<div className="small muted">已经有 ChatGPT、GitHub Copilot 等订阅的话，登录后可以直接用，不用另外买 API Key。登录凭据加密保存在本机。</div>
				</div>
				<div className="ctls" style={{ display: 'flex', gap: 8 }}>
					<select className="ctl" aria-label="选择要登录的服务" style={{ width: 170 }} value={choice} onChange={(e) => setChoice(e.target.value)} disabled={Boolean(login)}>
						<option value="">选择服务…</option>
						{available.map((a) => (
							<option key={a.id} value={a.id}>
								{a.name}
							</option>
						))}
					</select>
					<button className="btn" disabled={!choice || Boolean(login)} onClick={() => start(choice)}>
						登录
					</button>
				</div>
			</div>
			{error && <div className="notice err group-pad">{error}</div>}
			{login && (
				<div className="group-pad login-box" aria-live="polite">
					<div>
						正在登录 <strong>{nameOf(login.providerId)}</strong>
					</div>
					{login.url && (
						<div className="small muted">
							已在浏览器打开登录页面，完成后回到这里。没有自动打开的话，复制这个地址到浏览器：
							<div className="mono selectable login-url">{login.url}</div>
						</div>
					)}
					{login.code && (
						<div>
							<span className="small muted">验证码：</span>
							<strong className="mono selectable login-code">{login.code}</strong>
						</div>
					)}
					{login.notes.map((n, i) => (
						<div key={i} className="small muted">
							{n}
						</div>
					))}
					{login.prompt && (
						<div className="login-prompt">
							<div>{login.prompt.message}</div>
							{login.prompt.kind === 'select' ? (
								<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
									{login.prompt.options.map((o) => (
										<button key={o.id} className="btn" onClick={() => submit(o.id)}>
											{o.label}
										</button>
									))}
								</div>
							) : (
								<form
									style={{ display: 'flex', gap: 8 }}
									onSubmit={(e) => {
										e.preventDefault();
										submit(answer);
									}}
								>
									<input className="ctl" autoFocus aria-label={login.prompt.message} type={login.prompt.kind === 'secret' ? 'password' : 'text'} placeholder={login.prompt.placeholder} value={answer} onChange={(e) => setAnswer(e.target.value)} />
									<button className="btn primary" type="submit" disabled={!answer.trim()}>
										确定
									</button>
								</form>
							)}
						</div>
					)}
					<div>
						<button className="btn" onClick={() => api.loginCancel(login.loginId || login.providerId)}>
							取消登录
						</button>
					</div>
				</div>
			)}
			{signedIn.map((a) => (
				<div className="item" key={a.id}>
					<div className="label">
						<div>{a.name}</div>
						<div className="small muted">已登录{a.subscription ? ' · 使用订阅额度' : ''}</div>
					</div>
					<button
						className="btn"
						onClick={async () => {
							setAccounts(await api.logout(a.id));
							await onModelsChanged();
						}}
					>
						退出登录
					</button>
				</div>
			))}
		</>
	);
}

// ---- MCP ----
/** 把一行命令拆成程序和参数，支持引号 */
export function splitCommand(line: string): string[] {
	const out: string[] = [];
	const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
	for (const m of line.matchAll(re)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : (m[2] ?? m[3]));
	return out;
}
const joinCommand = (s: McpServer) => [s.command, ...s.args].map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ');
const pairsToText = (obj: Record<string, string>, sep: string) =>
	Object.entries(obj)
		.map(([k, v]) => `${k}${sep}${v}`)
		.join('\n');
const textToPairs = (text: string, sep: string) =>
	Object.fromEntries(
		text
			.split('\n')
			.map((l) => l.trim())
			.filter((l) => l.includes(sep))
			.map((l) => [l.slice(0, l.indexOf(sep)).trim(), l.slice(l.indexOf(sep) + sep.length).trim()]),
	);

function McpEditor({ server, onSaved, onCancel }: { server: McpServer | null; onSaved: (list: McpServer[]) => void; onCancel: () => void }) {
	const [name, setName] = useState(server?.name || '');
	const [kind, setKind] = useState<'command' | 'url'>(server?.url ? 'url' : 'command');
	const [command, setCommand] = useState(server && !server.url ? joinCommand(server) : '');
	const [env, setEnv] = useState(server ? pairsToText(server.env, '=') : '');
	const [url, setUrl] = useState(server?.url || '');
	const [headers, setHeaders] = useState(server ? pairsToText(server.headers, ': ') : '');
	const [error, setError] = useState('');
	const save = async () => {
		const parts = splitCommand(command);
		const next: McpServer =
			kind === 'url'
				? { name: name.trim(), enabled: server?.enabled ?? true, command: '', args: [], env: {}, url: url.trim(), headers: textToPairs(headers, ':') }
				: { name: name.trim(), enabled: server?.enabled ?? true, command: parts[0] || '', args: parts.slice(1), env: textToPairs(env, '='), url: '', headers: {} };
		try {
			onSaved(await api.saveMcp(next, server?.name));
		} catch (e) {
			setError(errorText(e));
		}
	};
	return (
		<div className="card form">
			<div className="row2">
				<label>
					<span className="small muted">名称</span>
					<input className="ctl" aria-label="MCP 服务器名称" placeholder="如 notion、github" value={name} onChange={(e) => setName(e.target.value)} />
				</label>
				<label>
					<span className="small muted">连接方式</span>
					<select className="ctl" aria-label="连接方式" value={kind} onChange={(e) => setKind(e.target.value as 'command' | 'url')}>
						<option value="command">本机命令（stdio）</option>
						<option value="url">远程地址（HTTP）</option>
					</select>
				</label>
			</div>
			{kind === 'command' ? (
				<>
					<label>
						<span className="small muted">启动命令</span>
						<input className="ctl mono" aria-label="启动命令" placeholder="npx -y @modelcontextprotocol/server-memory" value={command} onChange={(e) => setCommand(e.target.value)} />
					</label>
					<label>
						<span className="small muted">环境变量（每行一个 KEY=VALUE，可选）</span>
						<textarea className="ctl mono small" rows={2} aria-label="环境变量" value={env} onChange={(e) => setEnv(e.target.value)} />
					</label>
				</>
			) : (
				<>
					<label>
						<span className="small muted">服务器地址</span>
						<input className="ctl mono" aria-label="服务器地址" placeholder="https://example.com/mcp" value={url} onChange={(e) => setUrl(e.target.value)} />
					</label>
					<label>
						<span className="small muted">请求头（每行一个 Name: Value，可选；不填时需要授权的服务会打开浏览器登录）</span>
						<textarea className="ctl mono small" rows={2} aria-label="请求头" value={headers} onChange={(e) => setHeaders(e.target.value)} />
					</label>
				</>
			)}
			{error && <div className="notice err">{error}</div>}
			<div className="ctls" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
				<button className="btn" onClick={onCancel}>
					取消
				</button>
				<button className="btn primary" onClick={save}>
					保存
				</button>
			</div>
		</div>
	);
}

export function McpSection({ perm, onPerm }: { perm: Perm; onPerm: (v: Perm) => void }) {
	const [servers, setServers] = useState<McpServer[]>([]);
	const [editing, setEditing] = useState<string | null>(null); // 名称，'+' 表示新增
	const [status, setStatus] = useState<Record<string, string[]> | null>(null);
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState('');
	useEffect(() => {
		api.listMcp().then(setServers).catch(() => {});
	}, []);
	const saved = (list: McpServer[]) => {
		setServers(list);
		setEditing(null);
		setStatus(null);
	};
	const check = async () => {
		setChecking(true);
		setError('');
		try {
			const list = await api.mcpStatus();
			setStatus(Object.fromEntries(list.map((s) => [s.name, s.tools])));
		} catch (e) {
			setError(errorText(e));
		} finally {
			setChecking(false);
		}
	};
	return (
		<section>
			<h2>MCP 服务</h2>
			<p className="small muted section-note">接入 MCP 服务后，助手可以用它们提供的工具，比如查日历、读 Notion、看 GitHub issue。只接入你信任的服务：本机命令会以你的身份运行。</p>
			<div className="group" style={{ marginBottom: 12 }}>
				<div className="item">
					<div className="label">
						<div>调用 MCP 工具</div>
						<div className="small muted mono">mcp__服务名__工具名</div>
					</div>
					<select className="ctl" aria-label="调用 MCP 工具的权限" style={{ width: 120 }} value={perm} onChange={(e) => onPerm(e.target.value as Perm)}>
						<option value="auto">自动执行</option>
						<option value="ask">每次询问</option>
						<option value="off">禁用</option>
					</select>
				</div>
				<div className="item">
					<div className="label">
						<div>服务器</div>
						<div className="small muted">{servers.length ? `已添加 ${servers.length} 个` : '还没有添加'}</div>
					</div>
					<div className="ctls" style={{ display: 'flex', gap: 8 }}>
						{servers.some((s) => s.enabled) && perm !== 'off' && (
							<button className="btn" disabled={checking} onClick={check}>
								{checking ? '连接中…' : '检查连接'}
							</button>
						)}
						<button className="btn" onClick={() => setEditing('+')}>
							添加服务器
						</button>
					</div>
				</div>
			</div>
			{error && <div className="notice err" style={{ marginBottom: 10 }}>{error}</div>}
			{editing === '+' && <McpEditor server={null} onSaved={saved} onCancel={() => setEditing(null)} />}
			{servers.map((s) =>
				editing === s.name ? (
					<McpEditor key={s.name} server={s} onSaved={saved} onCancel={() => setEditing(null)} />
				) : (
					<div className="card" key={s.name}>
						<div className="card-head">
							<div style={{ minWidth: 0 }}>
								<strong>{s.name}</strong>
								<div className="small muted mono ellipsis">{s.url || joinCommand(s)}</div>
								{status && s.enabled && (
									<div className={`small ${status[s.name]?.length ? 'muted' : 'err-text'}`}>{status[s.name]?.length ? `${status[s.name].length} 个工具：${status[s.name].join('、')}` : '没有连上，或没有提供工具（详情见 agent/mcp.log）'}</div>
								)}
							</div>
							<div className="ctls" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
								<Switch label={`启用 ${s.name}`} checked={s.enabled} onChange={async (enabled) => saved(await api.saveMcp({ ...s, enabled }, s.name))} />
								<button className="btn" onClick={() => setEditing(s.name)}>
									编辑
								</button>
								<button className="btn danger" onClick={async () => saved(await api.deleteMcp(s.name))}>
									删除
								</button>
							</div>
						</div>
					</div>
				),
			)}
		</section>
	);
}

// ---- 快捷指令 ----
function PromptEditor({ value, onSave, onCancel }: { value: PromptTemplate; onSave: (p: PromptTemplate) => void; onCancel: () => void }) {
	const [draft, setDraft] = useState(value);
	const nameOk = /^[^\s/]+$/.test(draft.name.trim());
	return (
		<div className="card form">
			<div className="row2">
				<label>
					<span className="small muted">指令名（输入 /名称 使用）</span>
					<input className="ctl" aria-label="指令名" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
				</label>
				<label>
					<span className="small muted">说明</span>
					<input className="ctl" aria-label="指令说明" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
				</label>
			</div>
			<label>
				<span className="small muted">内容（$ARGUMENTS 会换成指令后面输入的文字）</span>
				<textarea className="ctl small" rows={5} aria-label="指令内容" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
			</label>
			<div className="ctls" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
				<button className="btn" onClick={onCancel}>
					取消
				</button>
				<button className="btn primary" disabled={!nameOk || !draft.body.trim()} onClick={() => onSave({ ...draft, name: draft.name.trim() })}>
					保存
				</button>
			</div>
		</div>
	);
}

export function PromptsSection({ prompts, onChange }: { prompts: PromptTemplate[]; onChange: (patch: Partial<Settings>) => void }) {
	const [editing, setEditing] = useState<number | null>(null); // 下标，-1 表示新增
	const [error, setError] = useState('');
	const save = (i: number, p: PromptTemplate) => {
		// 不能和别的指令重名（否则会悄悄把那条替换掉）
		if (prompts.some((x, j) => j !== i && x.name === p.name)) {
			setError(`已经有 /${p.name} 了，换个名字`);
			return;
		}
		setError('');
		onChange({ prompts: i < 0 ? [...prompts, p] : prompts.map((x, j) => (j === i ? p : x)) });
		setEditing(null);
	};
	return (
		<section>
			<h2>快捷指令</h2>
			<p className="small muted section-note">在对话框输入「/」选择指令，后面可以接补充内容，例如「/拆任务 上线订单导出」。</p>
			<div className="group" style={{ marginBottom: 12 }}>
				{prompts.map((p, i) =>
					editing === i ? null : (
						<div className="item" key={p.name}>
							<div className="label">
								<div className="mono">/{p.name}</div>
								<div className="small muted">{p.description || p.body.slice(0, 60)}</div>
							</div>
							<div className="ctls" style={{ display: 'flex', gap: 8 }}>
								<button className="btn" onClick={() => setEditing(i)}>
									编辑
								</button>
								<button className="btn danger" aria-label={`删除 /${p.name}`} onClick={() => onChange({ prompts: prompts.filter((_, j) => j !== i) })}>
									删除
								</button>
							</div>
						</div>
					),
				)}
				<div className="item">
					<div className="label">
						<div>添加快捷指令</div>
					</div>
					<button className="btn" onClick={() => setEditing(-1)}>
						添加
					</button>
				</div>
			</div>
			{error && <div className="notice err" style={{ marginBottom: 10 }}>{error}</div>}
			{editing !== null && <PromptEditor value={editing >= 0 ? prompts[editing] : { name: '', description: '', body: '' }} onSave={(p) => save(editing, p)} onCancel={() => setEditing(null)} />}
		</section>
	);
}

/** 命令行工具 jrs：让 Claude Code、Codex 等外部 Agent 记录和查看待办 */
export function CliSection() {
	const [info, setInfo] = useState<CliInfo | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	useEffect(() => {
		api.cliStatus().then(setInfo).catch(() => {});
	}, []);
	const act = async (fn: () => Promise<CliInfo>) => {
		setBusy(true);
		setError('');
		try {
			setInfo(await fn());
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	};
	const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast.success(`已复制${what}`));
	const pathLine = info ? `export PATH="${info.shownDir.replace(/^~(?=\/|$)/, '$HOME')}:$PATH"` : '';
	return (
		<section>
			<h2>命令行工具</h2>
			<p className="small muted section-note">
				安装后可以在终端里用 <code>jrs</code> 查看和修改待办。Claude Code、Codex 这类能运行命令的 Agent 也能用它把做完的事、要做的事记进今日事；应用开着时列表会自动刷新。
			</p>
			<div className="group">
				<div className="item">
					<div className="label">
						<div>jrs 命令</div>
						<div className="small muted selectable cli-path">{info ? info.installed ? <>已安装到 <code>{info.shownFile}</code></> : info.foreign ? <><code>{info.shownFile}</code> 已有别的程序</> : '未安装' : '…'}</div>
					</div>
					<div className="ctls">
						{info?.installed ? (
							<button className="btn" disabled={busy} onClick={() => act(api.cliUninstall)}>
								卸载
							</button>
						) : (
							<button className="btn primary" disabled={busy || !info || info.foreign} onClick={() => act(api.cliInstall)}>
								安装
							</button>
						)}
					</div>
					{error && <div className="notice err selectable" style={{ flexBasis: '100%' }}>{error}</div>}
					{info?.installed && info.inPath === false && (
						<div className="notice small selectable cli-notice">
							<div>
								终端还找不到 <code>{info.shownDir}</code>。把下面这行加到 <code>~/.zshrc</code>（用 bash 的加到 <code>~/.bashrc</code>），然后新开一个终端窗口：
							</div>
							<div className="cli-line">
								<code className="mono">{pathLine}</code>
								<button className="btn" onClick={() => copy(pathLine, '')}>
									复制
								</button>
							</div>
						</div>
					)}
				</div>
				{info?.installed && (
					<div className="item">
						<div className="label">
							<div>告诉 Agent 怎么用</div>
							<div className="small muted">把这段说明贴进 Agent 的配置文件（比如 CLAUDE.md、AGENTS.md），它就会在做完事后记一笔</div>
						</div>
						<div className="ctls">
							<button className="btn" onClick={() => copy(info.guide, '使用说明')}>
								复制说明
							</button>
						</div>
						<pre className="cli-guide selectable">{info.guide}</pre>
					</div>
				)}
			</div>
		</section>
	);
}
