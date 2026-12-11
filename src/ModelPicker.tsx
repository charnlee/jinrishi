import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelInfo } from './api';
import { IconCheck, IconChevron } from './icons';

/**
 * 对话输入框下面的模型切换：点开列出已配置的模型（订阅账号的排在前面），按服务分组；
 * 模型多（比如 OpenRouter 几百个）时可以搜索。底部可以去设置里管理。
 */
export function ModelPicker({ models, current, disabled, onPick, onManage }: { models: ModelInfo[]; current?: ModelInfo; disabled: boolean; onPick: (ref: string) => void; onManage: () => void }) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const box = useRef<HTMLDivElement>(null);
	const search = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!open) return;
		setQuery('');
		requestAnimationFrame(() => search.current?.focus());
		const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
		const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false));
		document.addEventListener('mousedown', close);
		window.addEventListener('keydown', esc, true);
		return () => {
			document.removeEventListener('mousedown', close);
			window.removeEventListener('keydown', esc, true);
		};
	}, [open]);

	// 只列已经配好（有 Key 或已登录）的服务；订阅账号在前，其余按名字
	const groups = useMemo(() => {
		const q = query.trim().toLowerCase();
		const list = models.filter((m) => m.configured && (!q || `${m.providerName} ${m.name} ${m.id}`.toLowerCase().includes(q)));
		const map = new Map<string, { name: string; account: boolean; items: ModelInfo[] }>();
		for (const m of list) {
			if (!map.has(m.provider)) map.set(m.provider, { name: m.providerName, account: m.account, items: [] });
			map.get(m.provider)!.items.push(m);
		}
		return [...map.entries()].sort(([, a], [, b]) => Number(b.account) - Number(a.account) || a.name.localeCompare(b.name));
	}, [models, query]);
	const total = models.filter((m) => m.configured).length;

	if (!current) return <span className="small muted grow model-name">未配置模型</span>;
	return (
		<div className="model-picker grow" ref={box}>
			<button className="model-btn" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} title={disabled ? '回复结束后可以切换模型' : '切换对话模型'} onClick={() => setOpen((v) => !v)}>
				<span className="model-name">
					{current.providerName} / {current.name}
				</span>
				<span className={`model-caret${open ? ' open' : ''}`}>
					<IconChevron />
				</span>
			</button>
			{open && (
				<div className="model-pop" role="listbox" aria-label="对话模型">
					{total > 8 && <input ref={search} className="model-search" placeholder="搜索模型" value={query} onChange={(e) => setQuery(e.target.value)} />}
					<div className="model-list">
						{groups.map(([id, g]) => (
							<div key={id} className="model-group">
								<div className="model-group-name">
									{g.name}
									{g.account && <em>订阅账号</em>}
								</div>
								{g.items.map((m) => (
									<button
										key={m.ref}
										role="option"
										aria-selected={m.ref === current.ref}
										className={m.ref === current.ref ? 'on' : ''}
										onClick={() => {
											setOpen(false);
											if (m.ref !== current.ref) onPick(m.ref);
										}}
									>
										<span className="grow">{m.name}</span>
										{m.images && <span className="model-cap">图片</span>}
										{m.reasoning && <span className="model-cap">思考</span>}
										<span className="model-check">{m.ref === current.ref && <IconCheck />}</span>
									</button>
								))}
							</div>
						))}
						{!groups.length && <div className="model-empty">没有匹配的模型</div>}
					</div>
					<button
						className="model-manage"
						onClick={() => {
							setOpen(false);
							onManage();
						}}
					>
						添加模型服务或登录账号…
					</button>
				</div>
			)}
		</div>
	);
}
