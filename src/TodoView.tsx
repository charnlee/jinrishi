import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { api, clock, errorText, longDate, type Day, type Todo } from './api';
import { IconCheck, IconChevron, IconPlus, IconTodo, IconTrash } from './icons';
import { transition } from './motion';

/** 「写文档 #订单导出」→ 内容 + 项目 */
export function parseInput(input: string, knownTag = '') {
	// 原来的项目名可能带空格（\S+ 匹配不到），编辑时如果结尾原样保留着它，就按原项目处理
	const clean = input.trim();
	if (knownTag && clean.endsWith(` #${knownTag}`)) return { text: clean.slice(0, -(knownTag.length + 2)).trim(), tag: knownTag };
	const match = clean.match(/^(.*?)\s+#(\S+)$/);
	return match ? { text: match[1], tag: match[2] } : { text: input.trim(), tag: '' };
}
const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229;

function InlineEdit({ value, placeholder, onDone }: { value: string; placeholder?: string; onDone: (next: string | null) => void }) {
	const [text, setText] = useState(value);
	const ref = useRef<HTMLInputElement>(null);
	const finished = useRef(false);
	useEffect(() => ref.current?.select(), []);
	const finish = (next: string | null) => {
		if (finished.current) return;
		finished.current = true;
		onDone(next);
	};
	return (
		<input
			ref={ref}
			className="inline-edit"
			value={text}
			placeholder={placeholder}
			onChange={(e) => setText(e.target.value)}
			onBlur={() => finish(text)}
			onKeyDown={(e) => {
				if (isEnter(e)) finish(text);
				else if (e.key === 'Escape') finish(null);
			}}
		/>
	);
}

function TodoRow({ todo, date, grouped, onError, onDrag }: { todo: Todo; date: string; grouped: boolean; onError: (message: string) => void; onDrag: (dragging: boolean) => void }) {
	const row = useRef<HTMLDivElement>(null);
	const [editing, setEditing] = useState<'text' | 'note' | null>(null);
	const [drop, setDrop] = useState<'before' | 'after' | null>(null); // 拖动排序时的落点提示
	// 勾选先在原地播完动画，再写入数据；随后这一行会平滑移到「已完成」。
	const [optimistic, setOptimistic] = useState<boolean | null>(null);
	useEffect(() => setOptimistic(null), [todo.done]);
	const done = optimistic ?? todo.done;
	const run = (p: Promise<unknown>) => p.catch((e) => onError(errorText(e)));
	const toggle = () => {
		if (optimistic !== null) return;
		const next = !todo.done;
		setOptimistic(next);
		setTimeout(() => run(api.updateTodo(date, todo.id, { done: next })).then(() => setOptimistic(null)), 240);
	};
	// 分组视图里项目就是所在的分组，只改文字；不分组时可以连 #项目 一起改
	const full = todo.tag && !grouped ? `${todo.text} #${todo.tag}` : todo.text;
	return (
		<div
			ref={row}
			className={`todo${done ? ' is-done' : ''}${drop ? ` drop-${drop}` : ''}`}
			style={{ viewTransitionName: `todo-${todo.id}` } as CSSProperties}
			onDragOver={(e) => {
				if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
				e.preventDefault();
				e.stopPropagation();
				e.dataTransfer.dropEffect = 'move';
				const box = e.currentTarget.getBoundingClientRect();
				setDrop(e.clientY < box.top + box.height / 2 ? 'before' : 'after');
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
			}}
			onDrop={(e) => {
				if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
				e.preventDefault();
				e.stopPropagation();
				const id = Number(e.dataTransfer.getData(DRAG_TYPE));
				const after = drop === 'after';
				setDrop(null);
				if (id && id !== todo.id) run(api.moveTodo(date, id, todo.id, after));
			}}
		>
			<span
				className="grip"
				draggable
				title="拖动排序，或拖到其他分组"
				aria-hidden="true"
				onDragStart={(e) => {
					e.dataTransfer.setData(DRAG_TYPE, String(todo.id));
					e.dataTransfer.effectAllowed = 'move';
					if (row.current) e.dataTransfer.setDragImage(row.current, 12, 20);
					// 等浏览器截好拖影再改布局（显示「未分组」放置区）
					setTimeout(() => onDrag(true));
				}}
				onDragEnd={() => onDrag(false)}
			>
				<i />
			</span>
			<button className={`check${done ? ' done' : ''}`} aria-label={done ? '恢复为未完成' : '标记为完成'} onClick={toggle}>
				<span className="box">
					<IconCheck />
				</span>
			</button>
			<div className="todo-body">
				{editing === 'text' ? (
					<InlineEdit
						value={full}
						onDone={(next) => {
							setEditing(null);
							if (next !== null && next.trim() && next.trim() !== full) run(api.updateTodo(date, todo.id, grouped ? { text: next.trim() } : parseInput(next, todo.tag)));
						}}
					/>
				) : (
					<span className="todo-text selectable" title="双击修改" onDoubleClick={() => setEditing('text')}>
						{todo.text}
					</span>
				)}
				{editing === 'note' ? (
					<InlineEdit
						value={todo.note}
						placeholder="写一句结果或进展，日报会更具体"
						onDone={(next) => {
							setEditing(null);
							if (next !== null && next.trim() !== todo.note) run(api.updateTodo(date, todo.id, { note: next }));
						}}
					/>
				) : todo.note ? (
					<button className="todo-note" title="点击修改备注" onClick={() => setEditing('note')}>
						{todo.note}
					</button>
				) : (
					todo.done && (
						<button className="todo-note add" onClick={() => setEditing('note')}>
							添加完成备注
						</button>
					)
				)}
			</div>
			<div className="todo-meta">
				{todo.carriedTo && <span className="tag carried">已顺延</span>}
				{!todo.done && todo.carried > 0 && <span className="tag carried">顺延 {todo.carried} 天</span>}
				{todo.tag && !grouped && <span className="tag">{todo.tag}</span>}
				{todo.done && <span className="todo-time">{clock(todo.doneAt)}</span>}
			</div>
			<button className="icon-btn del" aria-label="删除这条待办" title="删除" onClick={() => run(api.removeTodo(date, todo.id))}>
				<IconTrash />
			</button>
		</div>
	);
}

function Ring({ done, total }: { done: number; total: number }) {
	const r = 11;
	const c = 2 * Math.PI * r;
	return (
		<svg className="ring" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
			<circle className="track" cx="14" cy="14" r={r} />
			<circle className="bar" cx="14" cy="14" r={r} strokeDasharray={c} strokeDashoffset={total ? c * (1 - done / total) : c} />
		</svg>
	);
}

const DRAG_TYPE = 'application/x-toduo-todo';
const COLLAPSED_KEY = 'toduo.collapsedGroups';
const readCollapsed = (): string[] => {
	try {
		const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
		return Array.isArray(value) ? value.map(String) : [];
	} catch {
		return [];
	}
};

/** 一个分组：标题行可折叠、改名、删除、往里加待办；整块是拖放目标。name 为空表示「未分组」。 */
function GroupSection(props: { name: string; todos: Todo[]; date: string; collapsed: boolean; adding: boolean; onToggle: () => void; onAdding: (adding: boolean) => void; onError: (message: string) => void; onDrag: (dragging: boolean) => void }) {
	const { name, todos, date, collapsed, adding, onToggle, onAdding, onError, onDrag } = props;
	const [renaming, setRenaming] = useState(false);
	const [over, setOver] = useState(false);
	// 放到某一行上时，行会拦下 drop 事件，分组自己的 onDrop 收不到；
	// 所以在捕获阶段监听整个窗口的 drop / dragend，任何一次拖放结束都清掉高亮。
	useEffect(() => {
		const clear = () => setOver(false);
		window.addEventListener('drop', clear, true);
		window.addEventListener('dragend', clear, true);
		return () => {
			window.removeEventListener('drop', clear, true);
			window.removeEventListener('dragend', clear, true);
		};
	}, []);
	const [draft, setDraft] = useState('');
	const run = (p: Promise<unknown>) => p.catch((e) => onError(errorText(e)));
	const sorted = [...todos.filter((t) => !t.done), ...todos.filter((t) => t.done)];
	const doneCount = todos.filter((t) => t.done).length;
	const add = async () => {
		const text = draft.trim();
		if (!text) return;
		setDraft('');
		await run(api.addTodo(date, { text, tag: name }));
	};
	return (
		<section
			className={`tgroup${over ? ' over' : ''}`}
			aria-label={name || '未分组'}
			onDragOver={(e) => {
				if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
				e.preventDefault();
				e.dataTransfer.dropEffect = 'move';
				setOver(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
			}}
			onDrop={(e) => {
				e.preventDefault();
				setOver(false);
				const id = Number(e.dataTransfer.getData(DRAG_TYPE));
				if (id && !todos.some((t) => t.id === id)) run(api.updateTodo(date, id, { tag: name }));
			}}
		>
			<div className="tgroup-head">
				<button className="tgroup-toggle" aria-expanded={!collapsed} aria-label={`${collapsed ? '展开' : '折叠'}分组「${name || '未分组'}」`} onClick={onToggle}>
					<IconChevron />
				</button>
				{renaming ? (
					<InlineEdit
						value={name}
						onDone={(next) => {
							setRenaming(false);
							if (next !== null && next.trim() && next.trim() !== name) run(api.renameGroup(date, name, next));
						}}
					/>
				) : (
					<span className={`tgroup-name${name ? '' : ' none'}`} title={name ? '双击改名' : undefined} onClick={onToggle} onDoubleClick={() => name && setRenaming(true)}>
						{name || '未分组'}
					</span>
				)}
				<span className="tgroup-count">{todos.length > 0 ? `${doneCount} / ${todos.length}` : ''}</span>
				<span className="grow" />
				<span className="tgroup-actions">
					<button
						className="icon-btn sm"
						aria-label={`在「${name || '未分组'}」里添加待办`}
						title="添加待办"
						onClick={() => {
							if (collapsed) onToggle();
							onAdding(true);
						}}
					>
						<IconPlus />
					</button>
					{name && (
						<button className="icon-btn sm" aria-label={`删除分组「${name}」`} title="删除分组（里面的待办会移到未分组）" onClick={() => run(api.removeGroup(date, name))}>
							<IconTrash />
						</button>
					)}
				</span>
			</div>
			<div className={`tgroup-body${collapsed ? ' collapsed' : ''}`} inert={collapsed}>
				<div>
					{adding && (
						<div className="tgroup-add">
							<input
								autoFocus
								aria-label={`添加到「${name || '未分组'}」`}
								value={draft}
								placeholder="回车添加，Esc 结束"
								onChange={(e) => setDraft(e.target.value)}
								onBlur={() => !draft.trim() && onAdding(false)}
								onKeyDown={(e) => {
									if (isEnter(e)) add();
									else if (e.key === 'Escape') {
										setDraft('');
										onAdding(false);
									}
								}}
							/>
						</div>
					)}
					{sorted.map((t) => (
						<TodoRow key={t.id} todo={t} date={date} grouped onError={onError} onDrag={onDrag} />
					))}
					{todos.length === 0 && !adding && (
						<button className="tgroup-empty" onClick={() => onAdding(true)}>
							还没有待办，点这里添加，或把待办拖进来
						</button>
					)}
				</div>
			</div>
		</section>
	);
}

export function TodoView({ day, isToday }: { day: Day; isToday: boolean }) {
	const [draft, setDraft] = useState('');
	const [error, setError] = useState('');
	const [collapsed, setCollapsed] = useState(readCollapsed);
	const [adding, setAdding] = useState<string | null>(null); // 正在往哪个分组里加待办
	const [creating, setCreating] = useState(false);
	const [dragging, setDragging] = useState(false);
	useEffect(() => {
		setAdding(null);
		setCreating(false);
	}, [day.date]);
	const pending = day.todos.filter((t) => !t.done);
	const done = day.todos.filter((t) => t.done);
	const grouped = day.groups.length > 0;
	const ungrouped = day.todos.filter((t) => !t.tag);
	const toggle = (name: string) =>
		transition(() => {
			const next = collapsed.includes(name) ? collapsed.filter((n) => n !== name) : [...collapsed, name];
			setCollapsed(next);
			localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
		});
	const add = async () => {
		const input = parseInput(draft);
		if (!input.text) return;
		setDraft('');
		try {
			await api.addTodo(day.date, input);
			setError('');
		} catch (e) {
			setDraft(draft);
			setError(errorText(e));
		}
	};
	const section = (name: string, todos: Todo[]) => (
		<GroupSection key={name} name={name} todos={todos} date={day.date} collapsed={collapsed.includes(name)} adding={adding === name} onToggle={() => toggle(name)} onAdding={(on) => setAdding(on ? name : (cur) => (cur === name ? null : cur))} onError={setError} onDrag={setDragging} />
	);
	return (
		<div className="page">
			<header className="page-head">
				<div>
					<h1>{longDate(day.date).replace(/ 周.$/, '')}</h1>
					<div className="page-sub">
						{longDate(day.date).slice(-2)}
						{isToday ? ' · 今天' : ''}
					</div>
				</div>
				{day.todos.length > 0 && (
					<div className="progress" aria-label={`已完成 ${done.length}，共 ${day.todos.length}`}>
						<Ring done={done.length} total={day.todos.length} />
						<span>
							{done.length} / {day.todos.length}
						</span>
					</div>
				)}
			</header>
			<div className="composer-row">
				<div className="composer">
					<IconPlus />
					<input id="new-todo" aria-label="添加待办" value={draft} placeholder="记下一件事，回车添加；结尾写 #分组 可归类" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => isEnter(e) && add()} />
					{draft.trim() && <span className="kbd">↵</span>}
				</div>
				<button className="btn lg" onClick={() => setCreating(true)}>
					新建分组
				</button>
			</div>
			{error && <div className="notice err">{error}</div>}
			{day.todos.length === 0 && !grouped && !creating && (
				<div className="empty">
					<span className="empty-icon">
						<IconTodo />
					</span>
					<span>{isToday ? '今天还没有待办，写下第一件事吧。' : '这一天没有记录待办。'}</span>
				</div>
			)}
			{!grouped && pending.length > 0 && (
				<section className="todo-list" aria-label="待完成">
					<div className="sec">待完成 {pending.length}</div>
					{pending.map((t) => (
						<TodoRow key={t.id} todo={t} date={day.date} grouped={false} onError={setError} onDrag={setDragging} />
					))}
				</section>
			)}
			{!grouped && done.length > 0 && (
				<section className="todo-list" aria-label="已完成">
					<div className="sec">已完成 {done.length}</div>
					{done.map((t) => (
						<TodoRow key={t.id} todo={t} date={day.date} grouped={false} onError={setError} onDrag={setDragging} />
					))}
				</section>
			)}
			{(grouped || creating) && (
				<div className={`tgroups${dragging ? ' dragging' : ''}`}>
					{grouped && (ungrouped.length > 0 || dragging || adding === '') && section('', ungrouped)}
					{day.groups.map((name) =>
						section(
							name,
							day.todos.filter((t) => t.tag === name),
						),
					)}
					{creating && (
						<div className="tgroup-head creating">
							<span className="tgroup-toggle">
								<IconChevron />
							</span>
							<InlineEdit
								value=""
								placeholder="分组名称，回车创建"
								onDone={async (next) => {
									setCreating(false);
									const name = next?.trim();
									if (!name) return;
									try {
										await api.addGroup(day.date, name);
										setError('');
										setAdding(name);
									} catch (e) {
										setError(errorText(e));
									}
								}}
							/>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
