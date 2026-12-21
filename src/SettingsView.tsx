import { useEffect, useState } from 'react';
import { api, errorText, type BuiltinProvider, type ModelInfo, type Perm, type Provider, type ProviderModel, type Settings } from './api';
import { IconClose } from './icons';
import { AccountsSection, CliSection, McpSection, PromptsSection } from './SettingsExtra';

const API_TYPES = [
	['openai-completions', 'OpenAI 兼容（Chat Completions）'],
	['openai-responses', 'OpenAI 兼容（Responses）'],
	['anthropic-messages', 'Anthropic 兼容（Messages）'],
	['google-generative-ai', 'Google Generative AI'],
] as const;
const PERM_ROWS: { key: keyof Settings['perms']; title: string; tools: string }[] = [
	{ key: 'todoWrite', title: '添加、修改、完成待办', tools: 'todo_add · todo_update · todo_complete' },
	{ key: 'todoDelete', title: '删除待办', tools: 'todo_delete' },
	{ key: 'report', title: '生成与改写报告', tools: 'report_generate · report_update' },
	{ key: 'navigate', title: '切换页面与日期', tools: 'app_navigate' },
	{ key: 'settings', title: '修改设置', tools: 'settings_update（模型密钥始终不对模型可见）' },
];
const IS_WIN = navigator.userAgent.includes('Windows');
const FILE_PERM_ROWS: typeof PERM_ROWS = [
	{ key: 'fileRead', title: '读取文件', tools: 'read · ls · find · grep' },
	{ key: 'fileWrite', title: '修改文件', tools: 'edit · write' },
	{ key: 'shell', title: '执行命令', tools: `${IS_WIN ? 'powershell' : 'bash'}（每条命令都会单独询问，不能「都允许」）` },
];
function PermSelect({ row, value, onChange }: { row: (typeof PERM_ROWS)[number]; value: Perm; onChange: (v: Perm) => void }) {
	return (
		<div className="item">
			<div className="label">
				<div>{row.title}</div>
				<div className="small muted mono">{row.tools}</div>
			</div>
			<select className="ctl" aria-label={`${row.title}的权限`} style={{ width: 120 }} value={value} onChange={(e) => onChange(e.target.value as Perm)}>
				<option value="auto">自动执行</option>
				<option value="ask">每次询问</option>
				<option value="off">禁用</option>
			</select>
		</div>
	);
}
const emptyModel = (): ProviderModel => ({ id: '', name: '', contextWindow: 128000, maxTokens: 16384, reasoning: false });

function ProviderEditor({ provider, builtin, onSaved, onCancel }: { provider: Provider | null; builtin: BuiltinProvider[]; onSaved: () => Promise<ModelInfo[]>; onCancel: () => void }) {
	const [kind, setKind] = useState<'builtin' | 'custom'>(provider?.kind ?? 'custom');
	const [id, setId] = useState(provider?.id ?? '');
	const [name, setName] = useState(provider?.name ?? '');
	const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
	const [apiType, setApiType] = useState(provider?.api || 'openai-completions');
	const [apiKey, setApiKey] = useState('');
	const [models, setModels] = useState<ProviderModel[]>(provider?.models.length ? provider.models : [emptyModel()]);
	const [status, setStatus] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'err'; text: string }>({ kind: 'idle', text: '' });
	const setModel = (i: number, patch: Partial<ProviderModel>) => setModels((list) => list.map((m, j) => (j === i ? { ...m, ...patch } : m)));
	const builtinId = kind === 'builtin' ? id || builtin[0]?.id || '' : '';

	const save = async (test: boolean) => {
		const providerId = kind === 'builtin' ? builtinId : id.trim();
		setStatus({ kind: 'busy', text: '正在保存…' });
		try {
			await api.saveProvider({ id: providerId, name: name.trim() || providerId, baseUrl: baseUrl.trim(), api: kind === 'custom' ? apiType : '', apiKey: apiKey || undefined, models: kind === 'custom' ? models : [] });
			const available = await onSaved();
			if (!test) return onCancel();
			const target = kind === 'custom' ? `${providerId}/${models.find((m) => m.id.trim())?.id.trim()}` : available.find((m) => m.provider === providerId)?.ref;
			if (!target) return setStatus({ kind: 'err', text: '已保存，但这个服务下没有可用的模型' });
			setStatus({ kind: 'busy', text: `已保存，正在测试 ${target}…` });
			const result = await api.testModel(target);
			setStatus(result.ok ? { kind: 'ok', text: `连接成功（${result.ms} 毫秒），模型回复：${result.message}` } : { kind: 'err', text: `连接失败：${result.message}` });
		} catch (e) {
			setStatus({ kind: 'err', text: errorText(e) });
		}
	};

	return (
		<div className="card">
			<div className="card-head">
				<strong>{provider ? `编辑 ${provider.name}` : '添加模型服务'}</strong>
				<button className="icon-btn" aria-label="关闭" onClick={onCancel}>
					<IconClose />
				</button>
			</div>
			<div className="card-body">
				{!provider && (
					<label className="field">
						<span className="small muted">类型</span>
						<select className="ctl" value={kind} onChange={(e) => setKind(e.target.value as 'builtin' | 'custom')}>
							<option value="custom">自定义接口（填 Base URL）</option>
							<option value="builtin">内置服务商（只填 API Key）</option>
						</select>
					</label>
				)}
				{kind === 'builtin' ? (
					<label className="field">
						<span className="small muted">服务商</span>
						<select className="ctl" value={builtinId} disabled={Boolean(provider)} onChange={(e) => setId(e.target.value)}>
							{builtin.map((p) => (
								<option key={p.id} value={p.id}>
									{p.id}（{p.models.length} 个模型）
								</option>
							))}
						</select>
					</label>
				) : (
					<>
						<label className="field">
							<span className="small muted">标识（英文，保存后不可改）</span>
							<input className="ctl" value={id} disabled={Boolean(provider)} placeholder="my-gateway" onChange={(e) => setId(e.target.value)} />
						</label>
						<label className="field">
							<span className="small muted">显示名称</span>
							<input className="ctl" value={name} placeholder="公司网关" onChange={(e) => setName(e.target.value)} />
						</label>
						<label className="field">
							<span className="small muted">接口类型</span>
							<select className="ctl" value={apiType} onChange={(e) => setApiType(e.target.value)}>
								{API_TYPES.map(([value, label]) => (
									<option key={value} value={value}>
										{label}
									</option>
								))}
							</select>
						</label>
					</>
				)}
				<label className="field">
					<span className="small muted">Base URL{kind === 'builtin' ? '（可选，留空用官方地址）' : ''}</span>
					<input className="ctl" value={baseUrl} placeholder="https://llm.example.com/v1" onChange={(e) => setBaseUrl(e.target.value)} />
				</label>
				<label className="field">
					<span className="small muted">API Key{provider?.hasKey ? '（已保存，留空则不修改）' : ''}</span>
					<input className="ctl" type="password" value={apiKey} placeholder={provider?.hasKey ? '••••••••' : 'sk-…'} onChange={(e) => setApiKey(e.target.value)} />
				</label>
				{kind === 'custom' && (
					<div className="field wide">
						<span className="small muted">模型：模型 ID · 上下文长度 · 最大输出 · 是否支持思考 / 看图片</span>
						{models.map((m, i) => (
							<div className="model-row" key={i}>
								<input className="ctl" aria-label="模型 ID" value={m.id} placeholder="my-model" onChange={(e) => setModel(i, { id: e.target.value })} />
								<input className="ctl" aria-label="上下文长度" type="number" value={m.contextWindow} onChange={(e) => setModel(i, { contextWindow: Number(e.target.value) })} />
								<input className="ctl" aria-label="最大输出" type="number" value={m.maxTokens} onChange={(e) => setModel(i, { maxTokens: Number(e.target.value) })} />
								<label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
									<input type="checkbox" checked={m.reasoning} onChange={(e) => setModel(i, { reasoning: e.target.checked })} />
									思考
								</label>
								<label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
									<input type="checkbox" checked={Boolean(m.images)} onChange={(e) => setModel(i, { images: e.target.checked })} />
									图片
								</label>
								<button className="icon-btn" aria-label="移除这个模型" disabled={models.length === 1} onClick={() => setModels((list) => list.filter((_, j) => j !== i))}>
									<IconClose />
								</button>
							</div>
						))}
						<div>
							<button className="link" onClick={() => setModels((list) => [...list, emptyModel()])}>
								再加一个模型
							</button>
						</div>
					</div>
				)}
			</div>
			<div className="card-foot">
				<button className="btn primary" disabled={status.kind === 'busy'} onClick={() => save(true)}>
					保存并测试
				</button>
				<button className="btn" disabled={status.kind === 'busy'} onClick={() => save(false)}>
					仅保存
				</button>
				{status.text && <span className={`small selectable ${status.kind === 'err' ? '' : 'muted'}`} style={status.kind === 'err' ? { color: 'var(--err)' } : undefined}>{status.text}</span>}
			</div>
		</div>
	);
}

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
	return <button role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)} />;
}

function TemplateEditor({ title, value, onSave }: { title: string; value: string; onSave: (next: string) => void }) {
	const [draft, setDraft] = useState<string | null>(null);
	const headings = value
		.split('\n')
		.filter((l) => l.startsWith('## '))
		.map((l) => l.slice(3))
		.join(' / ');
	return (
		<>
			<div className="item">
				<div className="label">
					<div>{title}</div>
					<div className="small muted">{headings || '自定义模板'}</div>
				</div>
				{draft === null ? (
					<button className="btn" onClick={() => setDraft(value)}>
						编辑模板
					</button>
				) : (
					<div className="ctls">
						<button className="btn" onClick={() => setDraft(null)}>
							取消
						</button>
						<button
							className="btn primary"
							onClick={() => {
								onSave(draft);
								setDraft(null);
							}}
						>
							保存
						</button>
					</div>
				)}
			</div>
			{draft !== null && (
				<div className="group-pad">
					<textarea className="ctl mono small" rows={12} aria-label={title} value={draft} onChange={(e) => setDraft(e.target.value)} />
				</div>
			)}
		</>
	);
}

export function SettingsView({ settings, models, shortcutOk, onChange, onModelsChanged }: { settings: Settings; models: ModelInfo[]; shortcutOk: boolean; onChange: (patch: Partial<Settings> | { perms: Partial<Settings['perms']> }) => void; onModelsChanged: () => Promise<ModelInfo[]> }) {
	const [providers, setProviders] = useState<Provider[]>([]);
	const [dirNote, setDirNote] = useState<{ ok: boolean; text: string } | null>(null);
	const [builtin, setBuiltin] = useState<BuiltinProvider[]>([]);
	const [editing, setEditing] = useState<string | null>(null); // 服务 id，'+' 表示新增
	const [shortcut, setShortcut] = useState(settings.quickAddShortcut);
	const [error, setError] = useState('');
	useEffect(() => {
		api.listProviders().then(setProviders);
		api.builtinProviders().then(setBuiltin);
	}, []);
	const reload = async () => {
		setProviders(await api.listProviders());
		return onModelsChanged();
	};
	const remove = async (id: string) => {
		try {
			await api.deleteProvider(id);
			await reload();
		} catch (e) {
			setError(errorText(e));
		}
	};
	const modelOptions = models.map((m) => (
		<option key={m.ref} value={m.ref}>
			{m.provider} / {m.name}
		</option>
	));
	const missing = (ref: string) => ref && !models.some((m) => m.ref === ref) && <option value={ref}>{ref}（当前不可用）</option>;

	return (
		<div className="page settings">
						{error && <div className="notice err">{error}</div>}

			<section>
				<h2>模型</h2>
				<div className="group" style={{ marginBottom: 12 }}>
				<div className="item">
					<div className="label">
						<div>对话模型</div>
						<div className="small muted">对话侧边栏使用的模型，需要支持工具调用。</div>
					</div>
					<select className="ctl" aria-label="对话模型" style={{ width: 220 }} value={settings.chatModel} onChange={(e) => onChange({ chatModel: e.target.value })}>
						<option value="">自动（第一个可用的模型）</option>
						{missing(settings.chatModel)}
						{modelOptions}
					</select>
				</div>
				<div className="item">
					<div className="label">
						<div>报告模型</div>
						<div className="small muted">生成日报、周报时使用，可以单独选一个更便宜的模型。</div>
					</div>
					<select className="ctl" aria-label="报告模型" style={{ width: 220 }} value={settings.reportModel} onChange={(e) => onChange({ reportModel: e.target.value })}>
						<option value="">与对话模型相同</option>
						{missing(settings.reportModel)}
						{modelOptions}
					</select>
				</div>
				<div className="item">
					<div className="label">
						<div>思考强度</div>
						<div className="small muted">只对支持思考的模型生效。</div>
					</div>
					<select className="ctl" aria-label="思考强度" style={{ width: 220 }} value={settings.thinking} onChange={(e) => onChange({ thinking: e.target.value as Settings['thinking'] })}>
						<option value="off">关闭</option>
						<option value="low">低</option>
						<option value="medium">中</option>
						<option value="high">高</option>
					</select>
				</div>
				<AccountsSection onModelsChanged={onModelsChanged} />
				<div className="item">
					<div className="label">
						<div>模型服务</div>
						<div className="small muted">可以接入任何 OpenAI 或 Anthropic 兼容的接口，也可以给内置服务商填 API Key。配置和密钥只保存在本机。</div>
					</div>
					<button className="btn" onClick={() => setEditing('+')}>
						添加模型服务
					</button>
				</div>
				</div>
				{providers.length === 0 && editing !== '+' && <div className="notice" style={{ marginBottom: 10 }}>还没有模型服务。添加一个之后，日报周报和对话才能使用。</div>}
				{editing === '+' && <ProviderEditor provider={null} builtin={builtin} onSaved={reload} onCancel={() => setEditing(null)} />}
				{providers.map((p) =>
					editing === p.id ? (
						<ProviderEditor key={p.id} provider={p} builtin={builtin} onSaved={reload} onCancel={() => setEditing(null)} />
					) : (
						<div className="card" key={p.id}>
							<div className="card-head">
								<div>
									<strong>{p.name}</strong>
									<span className="small muted">
										{' '}
										· {p.kind === 'builtin' ? '内置服务商' : p.models.map((m) => m.id).join('、')} · {p.hasKey ? '已填 API Key' : '未填 API Key'}
									</span>
								</div>
								<div className="ctls" style={{ display: 'flex', gap: 8 }}>
									<button className="btn" onClick={() => setEditing(p.id)}>
										编辑
									</button>
									<button className="btn danger" onClick={() => remove(p.id)}>
										删除
									</button>
								</div>
							</div>
						</div>
					),
				)}
			</section>

			<section>
				<h2>报告</h2>
				<div className="group">
				<TemplateEditor title="日报模板" value={settings.dailyTemplate} onSave={(dailyTemplate) => onChange({ dailyTemplate })} />
				<TemplateEditor title="周报模板" value={settings.weeklyTemplate} onSave={(weeklyTemplate) => onChange({ weeklyTemplate })} />
				<div className="item">
					<div className="label">
						<div>未完成事项自动顺延</div>
						<div className="small muted">第二天第一次打开时带到当天，并记录已顺延的天数。</div>
					</div>
					<Switch label="未完成事项自动顺延" checked={settings.autoCarry} onChange={(v) => onChange({ autoCarry: v })} />
				</div>
				<div className="item">
					<div className="label">一周开始于</div>
					<select className="ctl" aria-label="一周开始于" style={{ width: 120 }} value={settings.weekStart} onChange={(e) => onChange({ weekStart: Number(e.target.value) as 0 | 1 })}>
						<option value={1}>周一</option>
						<option value={0}>周日</option>
					</select>
				</div>
				</div>
			</section>

			<section>
				<h2>对话与工具</h2>
				<div className="group">
				{PERM_ROWS.map((row) => (
					<PermSelect key={row.key} row={row} value={settings.perms[row.key]} onChange={(v) => onChange({ perms: { [row.key]: v } })} />
				))}
				<div className="item">
					<div className="label">
						<div>在对话中显示工具调用</div>
						<div className="small muted">关闭后只显示最终回复；出错和需要确认时仍会显示。</div>
					</div>
					<Switch label="在对话中显示工具调用" checked={settings.showTrace} onChange={(v) => onChange({ showTrace: v })} />
				</div>
				</div>
			</section>

			<section>
				<h2>文件与命令</h2>
				<p className="small muted section-note">助手可以读写下面这些文件夹里的文件、执行命令，用来读项目资料、整理信息。密钥、SSH、.env 这类文件始终不能访问；数据目录里的待办和报告只能通过待办 / 报告工具修改。文件和命令的改动不能用「撤销更改」恢复。</p>
				<div className="group">
				{FILE_PERM_ROWS.map((row) => (
					<PermSelect key={row.key} row={row} value={settings.perms[row.key]} onChange={(v) => onChange({ perms: { [row.key]: v } })} />
				))}
				<div className="item">
					<div className="label">
						<div>允许访问的文件夹</div>
						<div className="small muted">数据目录总是可以访问；第一个文件夹是执行命令的位置。</div>
					</div>
					<button
						className="btn"
						onClick={async () => {
							const dir = await api.pickDir();
							if (dir) onChange({ workDirs: [...settings.workDirs, dir] });
						}}
					>
						添加文件夹
					</button>
				</div>
				{settings.workDirs.map((dir) => (
					<div className="item" key={dir}>
						<div className="label">
							<div className="small mono selectable">{dir}</div>
						</div>
						<button className="btn" aria-label={`移除 ${dir}`} onClick={() => onChange({ workDirs: settings.workDirs.filter((d) => d !== dir) })}>
							移除
						</button>
					</div>
				))}
				</div>
			</section>

			<McpSection perm={settings.perms.mcp} onPerm={(v) => onChange({ perms: { mcp: v } })} />

			<PromptsSection prompts={settings.prompts || []} onChange={onChange} />

			<CliSection />

			<section>
				<h2>外观</h2>
				<div className="group">
				<div className="item">
					<div className="label">主题</div>
					<select className="ctl" aria-label="主题" style={{ width: 120 }} value={settings.theme} onChange={(e) => onChange({ theme: e.target.value as Settings['theme'] })}>
						<option value="light">浅色</option>
						<option value="dark">深色</option>
					</select>
				</div>
				<div className="item">
					<div className="label">字号</div>
					<select className="ctl" aria-label="字号" style={{ width: 120 }} value={settings.fontSize} onChange={(e) => onChange({ fontSize: Number(e.target.value) })}>
						{[13, 14, 15, 16].map((n) => (
							<option key={n} value={n}>
								{n} px
							</option>
						))}
					</select>
				</div>
				</div>
			</section>

			<section>
				<h2>数据与快捷键</h2>
				<div className="group">
				<div className="item">
					<div className="label">
						<div>数据目录</div>
						<div className="small muted mono selectable">{settings.dataDir}</div>
					</div>
					<div className="ctls">
						<button
							className="btn"
							onClick={async () => {
								try {
									const r = await api.changeDataDir();
									if (r.changed) setDirNote({ ok: true, text: r.copied ? `已切换，并复制了 ${r.copied} 个文件。原目录的数据仍保留在 ${r.from}` : '已切换到新目录。' });
								} catch (e) {
									setDirNote({ ok: false, text: `没有切换：${errorText(e)}` });
								}
							}}
						>
							更改
						</button>
						<button className="btn" onClick={() => api.openDataDir()}>
							打开
						</button>
					</div>
					{dirNote && <div className={`notice selectable${dirNote.ok ? '' : ' err'}`} style={{ flexBasis: '100%' }}>{dirNote.text}</div>}
				</div>
				<div className="item">
					<div className="label">
						<div>全局快速添加</div>
						<div className="small muted" style={shortcutOk ? undefined : { color: 'var(--err)' }}>
							{shortcutOk ? '在任何应用里按下，弹出小窗记一条待办。格式如 Alt+Space、CommandOrControl+Shift+T；留空则停用。' : '这个快捷键注册失败，可能已被其他应用占用，请换一个。'}
						</div>
					</div>
					<input className="ctl mono" aria-label="全局快速添加快捷键" style={{ width: 200 }} value={shortcut} onChange={(e) => setShortcut(e.target.value)} onBlur={() => shortcut !== settings.quickAddShortcut && onChange({ quickAddShortcut: shortcut.trim() })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
				</div>
				</div>
			</section>
		</div>
	);
}
