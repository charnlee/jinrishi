import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { DndContext, DragOverlay, KeyboardSensor, MeasuringStrategy, PointerSensor, closestCenter, pointerWithin, rectIntersection, useDroppable, useSensor, useSensors, type Announcements, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent, type UniqueIdentifier } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { toast } from 'sonner';
import { api, clock, errorText, longDate, type Day, type Todo } from './api';
import { IconCheck, IconChevron, IconPlus, IconTodo, IconTrash } from './icons';
import { EASE, SPRING, collapse } from './motion';
import { dueLabel, localToday } from './due';

/** 「写文档 #订单导出」→ 内容 + 项目 */
export function parseInput(input: string, knownTag = '') {
	// 原来的项目名可能带空格（\S+ 匹配不到），编辑时如果结尾原样保留着它，就按原项目处理
	const clean = input.trim();
	if (knownTag && clean.endsWith(` #${knownTag}`)) return { text: clean.slice(0, -(knownTag.length + 2)).trim(), tag: knownTag };
	const match = clean.match(/^(.*?)\s+#(\S+)$/);
	return match ? { text: match[1], tag: match[2] } : { text: input.trim(), tag: '' };
}
const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229;

// 最近一次可撤销的删除：提示条上的「撤销」和 ⌘Z 都用它
let lastUndo: { token: number; toastId: string | number } | null = null;
async function undo(token: number) {
	if (lastUndo?.token === token) {
		toast.dismiss(lastUndo.toastId);
		lastUndo = null;
	}
	try {
		await api.undo(token);
	} catch (e) {
		toast.error(errorText(e));
	}
}
/** 删除并弹出「已删除 · 撤销」提示条。 */
async function removeWithUndo(label: string, remove: () => Promise<{ undo: number }>) {
	try {
		const { undo: token } = await remove();
		const toastId = toast(label, { duration: 6000, action: { label: '撤销', onClick: () => undo(token) } });
		lastUndo = { token, toastId };
	} catch (e) {
		toast.error(errorText(e));
	}
}
const short = (text: string) => (text.length > 18 ? `${text.slice(0, 18)}…` : text);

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

/** 截止日期：显示成「今天截止」之类的小标签，点一下改日期或清除。没有截止日时悬停出现「截止」按钮。 */
function DueTag({ todo, editing, onEdit, onDone }: { todo: Todo; editing: boolean; onEdit: () => void; onDone: (due: string | null) => void }) {
	const [value, setValue] = useState(todo.due || '');
	const finished = useRef(false);
	useEffect(() => {
		if (editing) {
			setValue(todo.due || localToday());
			finished.current = false;
		}
	}, [editing, todo.due]);
	const finish = (next: string | null) => {
		if (finished.current) return;
		finished.current = true;
		onDone(next);
	};
	if (editing)
		return (
			<span className="due-edit" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && finish(value)}>
				<input
					type="date"
					autoFocus
					aria-label="截止日期"
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={(e) => {
						if (isEnter(e)) finish(value);
						else if (e.key === 'Escape') finish(null);
					}}
				/>
				{todo.due && (
					<button className="due-clear" onMouseDown={(e) => e.preventDefault()} onClick={() => finish('')}>
						清除
					</button>
				)}
			</span>
		);
	if (todo.done) return null;
	if (!todo.due)
		return (
			<button className="note-add due-add" title="设一个截止日期" onClick={onEdit}>
				截止
			</button>
		);
	const label = dueLabel(todo.due);
	return (
		<button className={`tag due ${label.level}`} title={label.title} onClick={onEdit}>
			{label.text}
		</button>
	);
}

/** 列表动画的共享参数。
 *  layoutKey 只跟着「已保存的数据」变（勾选、增删、换组、排序落库），不跟拖动中的临时顺序变：
 *  拖动时的让位由 dnd-kit 完成，放下时页面已经在最终位置，Motion 不会再补一次移动。
 *  quiet 为真（正在拖动）时，跨分组挪动引起的卸载 / 挂载不播出现、消失动画。 */
type Anim = { layoutKey: string; quiet: boolean };

function TodoRow({ todo, date, grouped, anim, onError }: { todo: Todo; date: string; grouped: boolean; anim: Anim; onError: (message: string) => void }) {
	const [editing, setEditing] = useState<'text' | 'note' | 'due' | null>(null);
	// 勾选先在原地播完动画，再写入数据；随后这一行会平滑移到「已完成」。
	const [optimistic, setOptimistic] = useState<boolean | null>(null);
	useEffect(() => setOptimistic(null), [todo.done]);
	const done = optimistic ?? todo.done;
	// 已完成的不参与排序（它们总排在未完成后面）
	const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: todo.id, disabled: todo.done, attributes: { roleDescription: '可拖动的待办' } });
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
		<motion.div layout="position" layoutDependency={anim.layoutKey} initial={anim.quiet ? false : collapse.initial} animate={collapse.animate} exit={anim.quiet ? undefined : collapse.exit} transition={{ ...EASE, layout: SPRING }}>
			<div ref={setNodeRef} className={`todo${done ? ' is-done' : ''}${isDragging ? ' is-dragging' : ''}`} style={{ transform: CSS.Translate.toString(transform), transition }}>
				{!todo.done && (
					<button ref={setActivatorNodeRef} className="grip" title="拖动排序，或拖到其他分组" aria-label={`拖动「${todo.text}」`} {...attributes} {...listeners}>
						<i />
					</button>
				)}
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
					) : (
						todo.note && (
							<button className="todo-note" title="点击修改备注" onClick={() => setEditing('note')}>
								{todo.note}
							</button>
						)
					)}
				</div>
				<div className="todo-meta">
					{/* 「添加备注」放在右侧、悬停才出现，不再占一整行，已完成的行和其他行一样高 */}
					{todo.done && !todo.note && editing !== 'note' && (
						<button className="note-add" onClick={() => setEditing('note')}>
							添加备注
						</button>
					)}
					{todo.source && (
						<span className="tag source" title={`由 ${todo.source} 通过命令行添加`}>
							{todo.source}
						</span>
					)}
					{todo.carriedTo && <span className="tag carried">已顺延</span>}
					{/* 有截止日时只看离截止还有几天，不再提顺延了几天 */}
					{!todo.done && todo.carried > 0 && !todo.due && <span className="tag carried">顺延 {todo.carried} 天</span>}
					<DueTag
						todo={todo}
						editing={editing === 'due'}
						onEdit={() => setEditing('due')}
						onDone={(next) => {
							setEditing(null);
							if (next !== null && next !== (todo.due || '')) run(api.updateTodo(date, todo.id, { due: next }));
						}}
					/>
					{todo.tag && !grouped && <span className="tag">{todo.tag}</span>}
					{todo.done && <span className="todo-time">{clock(todo.doneAt)}</span>}
				</div>
				<button className="icon-btn del" aria-label="删除这条待办" title="删除" onClick={() => removeWithUndo(`已删除「${short(todo.text)}」`, () => api.removeTodo(date, todo.id))}>
					<IconTrash />
				</button>
			</div>
		</motion.div>
	);
}

/** 拖动时跟着指针走的那张卡片。 */
function DragCard({ todo, grouped }: { todo: Todo; grouped: boolean }) {
	return (
		<div className="todo drag-card">
			<span className="grip">
				<i />
			</span>
			<span className="check">
				<span className="box" />
			</span>
			<div className="todo-body">
				<span className="todo-text">{todo.text}</span>
				{todo.note && <span className="todo-note">{todo.note}</span>}
			</div>
			<div className="todo-meta">
				{todo.due && <span className={`tag due ${dueLabel(todo.due).level}`}>{dueLabel(todo.due).text}</span>}
				{todo.tag && !grouped && <span className="tag">{todo.tag}</span>}
			</div>
		</div>
	);
}

/** 一组待办：未完成的按顺序可拖动，已完成的排在后面。doneLabel 用于不分组时显示「已完成 N」分隔。 */
function TodoRows({ ids, done, byId, date, grouped, anim, doneLabel, onError }: { ids: number[]; done: Todo[]; byId: Map<number, Todo>; date: string; grouped: boolean; anim: Anim; doneLabel?: boolean; onError: (message: string) => void }) {
	return (
		<SortableContext items={ids} strategy={verticalListSortingStrategy}>
			<AnimatePresence initial={false}>
				{ids.map((id) => {
					const t = byId.get(id);
					return t && <TodoRow key={id} todo={t} date={date} grouped={grouped} anim={anim} onError={onError} />;
				})}
				{doneLabel && done.length > 0 && (
					<motion.div key="done-sec" className="sec-wrap" layout="position" layoutDependency={anim.layoutKey} {...collapse} transition={{ ...EASE, layout: SPRING }}>
						<div className="sec">已完成 {done.length}</div>
					</motion.div>
				)}
				{done.map((t) => (
					<TodoRow key={t.id} todo={t} date={date} grouped={grouped} anim={anim} onError={onError} />
				))}
			</AnimatePresence>
		</SortableContext>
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

const COLLAPSED_KEY = 'toduo.collapsedGroups';
const readCollapsed = (): string[] => {
	try {
		const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
		return Array.isArray(value) ? value.map(String) : [];
	} catch {
		return [];
	}
};
/** 分组在拖放里的 id；待办的 id 是数字，不会和它撞上。 */
const groupId = (name: string) => `group:${name}`;

/** 一个分组：标题行可折叠、改名、删除、往里加待办；整块是拖放目标。name 为空表示「未分组」。 */
function GroupSection(props: { name: string; ids: number[]; done: Todo[]; byId: Map<number, Todo>; date: string; anim: Anim; highlight: boolean; collapsed: boolean; adding: boolean; onToggle: () => void; onAdding: (adding: boolean) => void; onError: (message: string) => void }) {
	const { name, ids, done, byId, date, anim, highlight, collapsed, adding, onToggle, onAdding, onError } = props;
	const { setNodeRef } = useDroppable({ id: groupId(name) });
	const [renaming, setRenaming] = useState(false);
	const [draft, setDraft] = useState('');
	const run = (p: Promise<unknown>) => p.catch((e) => onError(errorText(e)));
	const total = ids.length + done.length;
	const add = async () => {
		const text = draft.trim();
		if (!text) return;
		setDraft('');
		await run(api.addTodo(date, { text, tag: name }));
	};
	return (
		<section ref={setNodeRef} className={`tgroup${highlight ? ' over' : ''}`} aria-label={name || '未分组'}>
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
				<span className="tgroup-count">{total > 0 ? `${done.length} / ${total}` : ''}</span>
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
						<button className="icon-btn sm" aria-label={`删除分组「${name}」`} title="删除分组（里面的待办会移到未分组）" onClick={() => removeWithUndo(`已删除分组「${short(name)}」，里面的待办移到了未分组`, () => api.removeGroup(date, name))}>
							<IconTrash />
						</button>
					)}
				</span>
			</div>
			<AnimatePresence initial={false}>
				{!collapsed && (
					<motion.div key="body" className="tgroup-body" {...collapse} transition={EASE}>
						<AnimatePresence initial={false}>
							{adding && (
								<motion.div key="add" {...collapse} transition={EASE}>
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
								</motion.div>
							)}
						</AnimatePresence>
						<TodoRows ids={ids} done={done} byId={byId} date={date} grouped anim={anim} onError={onError} />
						{total === 0 && !adding && (
							<button className="tgroup-empty" onClick={() => onAdding(true)}>
								还没有待办，点这里添加，或把待办拖进来
							</button>
						)}
					</motion.div>
				)}
			</AnimatePresence>
		</section>
	);
}

type Lists = Record<string, number[]>;

// 屏幕阅读器播报（dnd-kit 默认是英文）
const announcements: Announcements = {
	onDragStart: () => '拿起了一条待办。用上下方向键移动，空格放下，Esc 取消。',
	onDragOver: ({ over }) => (over ? '已移动到新位置。' : '当前不在可放置的位置。'),
	onDragEnd: ({ over }) => (over ? '已放下。' : '已放回原处。'),
	onDragCancel: () => '已取消拖动，放回原处。',
};

export function TodoView({ day, isToday }: { day: Day; isToday: boolean }) {
	const [draft, setDraft] = useState('');
	const [error, setError] = useState('');
	const [collapsed, setCollapsed] = useState(readCollapsed);
	const [adding, setAdding] = useState<string | null>(null); // 正在往哪个分组里加待办
	const [creating, setCreating] = useState(false);
	// 拖动中：哪一条、从哪个分组拿起；override 是拖动中 / 刚放下还没落库时的临时顺序
	const [active, setActive] = useState<{ id: number; from: string } | null>(null);
	const [override, setOverride] = useState<Lists | null>(null);
	useEffect(() => {
		setAdding(null);
		setCreating(false);
	}, [day.date]);
	// ⌘Z / Ctrl+Z：撤销最近一次删除（正在输入框里打字时不拦截，留给输入框自己的撤销）
	useEffect(() => {
		const onKey = (e: globalThis.KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z' || !lastUndo) return;
			const el = document.activeElement;
			if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable) return;
			e.preventDefault();
			undo(lastUndo.token);
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);
	// 新数据到了，临时顺序就不再需要（拖动途中除外）
	useEffect(() => {
		if (!active) setOverride(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [day]);

	const grouped = day.groups.length > 0;
	const byId = useMemo(() => new Map(day.todos.map((t) => [t.id, t])), [day]);
	const base = useMemo<Lists>(() => Object.fromEntries((grouped ? ['', ...day.groups] : ['']).map((c) => [c, day.todos.filter((t) => !t.done && (!grouped || (t.tag || '') === c)).map((t) => t.id)])), [day, grouped]);
	const lists = override ?? base;
	const doneOf = (c: string) => day.todos.filter((t) => t.done && (!grouped || (t.tag || '') === c));
	const doneCount = day.todos.filter((t) => t.done).length;
	const pendingCount = day.todos.length - doneCount;
	const anim: Anim = { layoutKey: day.todos.map((t) => `${t.id}${t.done ? '+' : '-'}${t.tag}`).join(), quiet: active !== null };

	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
	// 先看指针下面有没有待办，有就按最近的待办排；没有再看是不是落在某个分组上；
	// 都不是（比如键盘拖动没有指针，或指针在行间缝隙里），就看拖动的卡片碰到了谁。
	// 卡片已经离开列表时返回空：松手即取消，不改任何数据。
	const collision: CollisionDetection = (args) => {
		const nearestRow = (hits: { id: UniqueIdentifier }[]) => {
			const rows = hits.filter((h) => typeof h.id === 'number');
			return rows.length ? closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => rows.some((r) => r.id === c.id)) }) : null;
		};
		const hits = pointerWithin(args);
		if (hits.length) return nearestRow(hits) ?? hits;
		const touching = rectIntersection(args);
		return touching.length ? (nearestRow(touching) ?? touching) : [];
	};
	const containerOf = (cur: Lists, id: UniqueIdentifier) => {
		if (typeof id === 'string' && id.startsWith('group:')) return id.slice(6);
		return Object.keys(cur).find((k) => cur[k].includes(Number(id)));
	};

	const onDragStart = ({ active: a }: DragStartEvent) => {
		setActive({ id: Number(a.id), from: containerOf(base, a.id) ?? '' });
		setOverride(base);
	};
	// 拖到另一个分组上方时，先把它挪进那个分组，让那边的待办给它让位
	const onDragOver = ({ active: a, over }: DragOverEvent) => {
		if (!over) return;
		// 指针在目标那一行的下半部分，就插到它后面
		const card = a.rect.current.translated;
		const below = card ? card.top + card.height / 2 > over.rect.top + over.rect.height / 2 : false;
		setOverride((prev) => {
			const cur = prev ?? base;
			const from = containerOf(cur, a.id);
			const to = containerOf(cur, over.id);
			if (from === undefined || to === undefined || from === to) return prev;
			const id = Number(a.id);
			const target = cur[to].indexOf(Number(over.id));
			const next = [...cur[to]];
			next.splice(target < 0 ? next.length : target + (below ? 1 : 0), 0, id);
			return { ...cur, [from]: cur[from].filter((x) => x !== id), [to]: next };
		});
	};
	const onDragEnd = ({ active: a, over }: DragEndEvent) => {
		const id = Number(a.id);
		const from = active?.from ?? '';
		setActive(null);
		const cur = override ?? base;
		const to = containerOf(cur, id);
		if (!over || to === undefined) return setOverride(null);
		let list = cur[to];
		if (typeof over.id === 'number' && list.includes(over.id)) list = arrayMove(list, list.indexOf(id), list.indexOf(over.id));
		if (to === from && list.join() === base[to].join()) return setOverride(null);
		// 先按新顺序显示，等落库后的数据回来再替换，避免放下后闪回原位
		setOverride({ ...cur, [to]: list });
		// 落库：挪到前一条之后；是第一条就挪到后一条之前；组里没有别的未完成待办，就排在已完成的前面，或直接改分组
		const index = list.indexOf(id);
		const firstDone = doneOf(to)[0];
		const write = index > 0 ? api.moveTodo(day.date, id, list[index - 1], true) : list.length > 1 ? api.moveTodo(day.date, id, list[1], false) : firstDone ? api.moveTodo(day.date, id, firstDone.id, false) : api.updateTodo(day.date, id, { tag: to });
		write.catch((e) => {
			setOverride(null);
			setError(errorText(e));
		});
	};
	const onDragCancel = () => {
		setActive(null);
		setOverride(null);
	};

	const toggle = (name: string) => {
		const next = collapsed.includes(name) ? collapsed.filter((n) => n !== name) : [...collapsed, name];
		setCollapsed(next);
		localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
	};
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
	const section = (name: string) => (
		<GroupSection
			key={name}
			name={name}
			ids={lists[name] ?? []}
			done={doneOf(name)}
			byId={byId}
			date={day.date}
			anim={anim}
			highlight={active !== null && name !== active.from && containerOf(lists, active.id) === name}
			collapsed={collapsed.includes(name)}
			adding={adding === name}
			onToggle={() => toggle(name)}
			onAdding={(on) => setAdding(on ? name : (cur) => (cur === name ? null : cur))}
			onError={setError}
		/>
	);
	const activeTodo = active ? byId.get(active.id) : undefined;
	// 「未分组」平时没有待办就不显示；拖动时显示出来，好把待办拖出分组
	const showUngrouped = (lists[''] ?? []).length > 0 || doneOf('').length > 0 || active !== null || adding === '';
	return (
		<MotionConfig reducedMotion="user">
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
						<div className="progress" aria-label={`已完成 ${doneCount}，共 ${day.todos.length}`}>
							<Ring done={doneCount} total={day.todos.length} />
							<span>
								{doneCount} / {day.todos.length}
							</span>
						</div>
					)}
				</header>
				<div className="composer-row">
					<div className="composer">
						<IconPlus />
						<input id="new-todo" aria-label="添加待办" value={draft} placeholder="记下一件事，回车添加；#分组 可归类，写「周五前」可设截止" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => isEnter(e) && add()} />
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
				<DndContext
					sensors={sensors}
					collisionDetection={collision}
					measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
					accessibility={{ announcements, screenReaderInstructions: { draggable: '按空格拿起这条待办，再用上下方向键移动，空格放下，Esc 取消。' } }}
					onDragStart={onDragStart}
					onDragOver={onDragOver}
					onDragEnd={onDragEnd}
					onDragCancel={onDragCancel}
				>
					{!grouped && day.todos.length > 0 && (
						<section className="todo-list" aria-label="待办">
							{pendingCount > 0 && <div className="sec">待完成 {pendingCount}</div>}
							<TodoRows ids={lists[''] ?? []} done={doneOf('')} byId={byId} date={day.date} grouped={false} anim={anim} doneLabel onError={setError} />
						</section>
					)}
					{(grouped || creating) && (
						<div className={`tgroups${active ? ' dragging' : ''}`}>
							{grouped && showUngrouped && section('')}
							{day.groups.map(section)}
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
					<DragOverlay dropAnimation={{ duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>{activeTodo && <DragCard todo={activeTodo} grouped={grouped} />}</DragOverlay>
				</DndContext>
			</div>
		</MotionConfig>
	);
}
