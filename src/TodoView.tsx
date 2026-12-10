import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { api, clock, errorText, longDate, type Day, type Todo } from './api';
import { IconCheck, IconPlus, IconTodo, IconTrash } from './icons';

/** 「写文档 #订单导出」→ 内容 + 项目 */
export function parseInput(input: string) {
	const match = input.trim().match(/^(.*?)\s+#(\S+)$/);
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

function TodoRow({ todo, date, onError }: { todo: Todo; date: string; onError: (message: string) => void }) {
	const [editing, setEditing] = useState<'text' | 'note' | null>(null);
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
	const full = todo.tag ? `${todo.text} #${todo.tag}` : todo.text;
	return (
		<div className={`todo${done ? ' is-done' : ''}`} style={{ viewTransitionName: `todo-${todo.id}` } as CSSProperties}>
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
							if (next !== null && next.trim() && next.trim() !== full) run(api.updateTodo(date, todo.id, parseInput(next)));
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
				{todo.tag && <span className="tag">{todo.tag}</span>}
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

export function TodoView({ day, isToday }: { day: Day; isToday: boolean }) {
	const [draft, setDraft] = useState('');
	const [error, setError] = useState('');
	const pending = day.todos.filter((t) => !t.done);
	const done = day.todos.filter((t) => t.done);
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
			<div className="composer">
				<IconPlus />
				<input id="new-todo" aria-label="添加待办" value={draft} placeholder="记下一件事，回车添加；结尾写 #项目 可归类" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => isEnter(e) && add()} />
				{draft.trim() && <span className="kbd">↵</span>}
			</div>
			{error && <div className="notice err">{error}</div>}
			{day.todos.length === 0 && (
				<div className="empty">
					<span className="empty-icon">
						<IconTodo />
					</span>
					<span>{isToday ? '今天还没有待办，写下第一件事吧。' : '这一天没有记录待办。'}</span>
				</div>
			)}
			{pending.length > 0 && (
				<section className="todo-list" aria-label="待完成">
					<div className="sec">待完成 {pending.length}</div>
					{pending.map((t) => (
						<TodoRow key={t.id} todo={t} date={day.date} onError={setError} />
					))}
				</section>
			)}
			{done.length > 0 && (
				<section className="todo-list" aria-label="已完成">
					<div className="sec">已完成 {done.length}</div>
					{done.map((t) => (
						<TodoRow key={t.id} todo={t} date={day.date} onError={setError} />
					))}
				</section>
			)}
		</div>
	);
}
