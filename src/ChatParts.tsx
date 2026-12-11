// 对话里助手回复的各个部分：思考过程、执行步骤时间线、等待状态、计划卡片、改动汇总、消息操作。
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { addDays, api, errorText, shortDate, type ReportType, type Tab, type TurnChanges } from './api';
import type { ChatDispatch, Item, Message, Plan, Step, Thinking } from './chat';
import { Markdown } from './Markdown';
import { IconAlert, IconCheck, IconChevron, IconCopy, IconCross, IconRetry, IconSpark, IconUndo } from './icons';

type Bot = Extract<Message, { role: 'bot' }>;
export type Navigate = (view: Tab | 'settings', date?: string) => void;

// ---- 文字 ----
const secs = (ms: number) => (ms < 1000 ? '不到 1 秒' : ms < 60000 ? `${Math.round(ms / 1000)} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`);
/** 「用时 8 秒」；不到 1 秒的不提 */
const took = (ms?: number) => (ms && ms >= 1000 ? `用时 ${secs(ms)}` : '');
const today = () => {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** 日期说成人话：今天、明天、昨天，否则 12/14 */
export const dayName = (date?: string) => {
	if (!date) return '当天';
	const t = today();
	if (date === t) return '今天';
	if (date === addDays(t, 1)) return '明天';
	if (date === addDays(t, -1)) return '昨天';
	return shortDate(date);
};
const clip = (s: unknown, n = 24) => {
	const t = String(s ?? '').replace(/\s+/g, ' ').trim();
	return t.length > n ? `${t.slice(0, n)}…` : t;
};
const REPORT: Record<string, string> = { daily: '日报', weekly: '周报' };
const VIEW: Record<string, string> = { todo: '待办', daily: '日报', weekly: '周报', settings: '设置' };

/** 一步工具调用用一句话描述，比如「添加「周五前提交报销单」到明天」 */
export function describeStep(step: Pick<Step, 'tool' | 'label' | 'args'>): string {
	const a = (step.args ?? {}) as Record<string, any>;
	const on = a.date ? `（${dayName(a.date)}）` : '';
	switch (step.tool) {
		case 'todo_list':
			return `查看${dayName(a.date)}的待办${a.query ? `里的「${clip(a.query, 10)}」` : ''}`;
		case 'todo_add':
			return `添加「${clip(a.text)}」${a.date ? `到${dayName(a.date)}` : ''}`;
		case 'todo_update':
			return `修改第 ${a.id} 条待办${on}`;
		case 'todo_complete':
			return `${a.done === false ? '恢复' : '完成'}第 ${a.id} 条待办${on}`;
		case 'todo_delete':
			return `删除第 ${a.id} 条待办${on}`;
		case 'report_read':
			return `读取${dayName(a.date)}的${REPORT[a.type] || '报告'}`;
		case 'report_generate':
			return `生成${REPORT[a.type] || '报告'}`;
		case 'report_update':
			return `改写${REPORT[a.type] || '报告'}`;
		case 'app_navigate':
			return `切换到${VIEW[a.view] || '页面'}${a.date && a.view !== 'settings' ? `（${dayName(a.date)}）` : ''}`;
		case 'settings_get':
			return '读取设置';
		case 'settings_update':
			return '修改设置';
		case 'plan_propose':
			return `整理计划「${clip(a.title, 16)}」`;
		case 'read':
			return `读取 ${clip(a.path, 32)}`;
		case 'ls':
			return `列出 ${clip(a.path || '工作文件夹', 32)}`;
		case 'find':
			return `查找 ${clip(a.pattern, 24)}`;
		case 'grep':
			return `搜索「${clip(a.pattern, 16)}」`;
		case 'edit':
			return `修改文件 ${clip(a.path, 32)}`;
		case 'write':
			return `写入文件 ${clip(a.path, 32)}`;
		case 'bash':
		case 'powershell':
			return `执行 ${clip(a.command, 32)}`;
		default:
			return step.label || step.tool;
	}
}

// ---- 等待状态 ----
/** 等模型的时候轮流显示：贴着待办主题的俏皮话，夹着几条小提示 */
const IDLE_LINES = [
	'正在翻翻你的待办本…',
	'正在给事情排排队…',
	'正在掂量轻重缓急…',
	'正在对一对日历…',
	'小提示：回复中途可以直接插话，补充或纠正要求',
	'正在把大象装进冰箱，分三步…',
	'正在磨墨，马上落笔…',
	'小提示：输入 / 可以用快捷指令，比如 /拆任务',
	'正在数一数还剩几件…',
	'正在想怎么说更简洁…',
	'小提示：图片和文件可以直接拖进输入框',
	'正在泡杯茶，马上就好…',
	'小提示：每一轮的改动都能一键撤销',
];

function useNow(active: boolean, every = 1000) {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		if (!active) return;
		const t = setInterval(() => setNow(Date.now()), every);
		return () => clearInterval(t);
	}, [active, every]);
	return now;
}

/** 回复底部的状态行：正在做什么（具体到哪一步）+ 已用时间；没有具体事情时轮播俏皮话 */
function StatusLine({ message }: { message: Bot }) {
	const now = useNow(true, 500);
	// 状态行可能比这一轮的开始时间先显示出来，时间差不能为负
	const elapsed = Math.max(0, now - (message.startedAt ?? now));
	const steps = message.items.filter((i): i is Step => i.kind === 'step');
	const waiting = steps.find((s) => s.status === 'wait');
	const running = steps.find((s) => s.status === 'run');
	const last = message.items[message.items.length - 1];
	const thinking = last?.kind === 'thinking' && !last.end;
	// 每 2.8 秒换一句，起点随机，避免每次都从同一句开始
	const offset = useMemo(() => Math.floor(Math.random() * IDLE_LINES.length), []);
	const idle = IDLE_LINES[(offset + Math.floor(elapsed / 2800)) % IDLE_LINES.length];
	const text = waiting ? '等你确认后继续' : running ? `${describeStep(running)}…` : thinking ? '思考中…' : idle;
	const tip = text.startsWith('小提示');
	return (
		<div className="status-line" role="status" aria-live="polite">
			<span className={`spin${waiting ? ' paused' : ''}`} />
			<AnimatePresence mode="wait" initial={false}>
				<motion.span key={text} className={`status-text${tip ? ' tip' : ' shimmer'}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }}>
					{text}
				</motion.span>
			</AnimatePresence>
			{elapsed >= 3000 && <span className="status-time">{secs(elapsed)}</span>}
		</div>
	);
}

// ---- 思考与步骤 ----
function ThinkingRow({ item, live }: { item: Thinking; live: boolean }) {
	const [open, setOpen] = useState<boolean | null>(null);
	const now = useNow(live && !item.end);
	const show = open ?? (live && !item.end); // 思考时展开、实时滚动；结束后自动收起
	const ms = (item.end ?? now) - item.start;
	return (
		<div className="tl-row thinking">
			<span className="tl-dot">{item.end ? <IconSpark /> : <span className="spin" />}</span>
			<div className="tl-main">
				<button className="tl-head" aria-expanded={show} onClick={() => setOpen(!show)}>
					<span className="grow">{item.end ? (ms < 1000 ? '思考了一下' : `思考了 ${secs(ms)}`) : '思考中…'}</span>
					{item.text && (
						<span className={`tl-chevron${show ? ' open' : ''}`}>
							<IconChevron />
						</span>
					)}
				</button>
				{show && item.text && <div className="thinking-text selectable">{item.end ? item.text.trim() : item.text.trim().slice(-1200)}</div>}
			</div>
		</div>
	);
}

function ConfirmBox({ step }: { step: Step }) {
	return (
		<div className="step-ask">
			{/* 问题第一行是说明，后面（如果有）是要执行的命令，用等宽字体原样显示 */}
			<span>{step.question.split('\n')[0]}</span>
			{step.question.includes('\n') && <pre className="step-cmd">{step.question.slice(step.question.indexOf('\n') + 1)}</pre>}
			{step.preview && (
				<pre className="step-diff">
					{step.preview.split('\n').map((l, i) => (
						<span key={i} className={l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : ''}>
							{l}
							{'\n'}
						</span>
					))}
				</pre>
			)}
			<div>
				<button className="btn primary" onClick={() => api.chatConfirm(step.callId, { allow: true })}>
					允许
				</button>
				<button className="btn" onClick={() => api.chatConfirm(step.callId, { allow: false })}>
					拒绝
				</button>
				{step.allowAlways !== false && (
					<button className="btn" onClick={() => api.chatConfirm(step.callId, { allow: true, always: true })}>
						本次对话都允许
					</button>
				)}
				<span className="small muted kbd-hint">回车允许 · Esc 拒绝</span>
			</div>
		</div>
	);
}

function StepRow({ step, turnId, dispatch }: { step: Step; turnId: number; dispatch: ChatDispatch }) {
	const args = JSON.stringify(step.args ?? {}, null, 1).replace(/\n\s*/g, ' ');
	const text = describeStep(step);
	return (
		<div className={`tl-row tl-step ${step.status}`} data-step={step.callId}>
			<span className={`tl-dot ${step.status}`}>
				{step.status === 'run' && <span className="spin" />}
				{step.status === 'ok' && <IconCheck size={11} />}
				{step.status === 'wait' && <i />}
				{step.status === 'deny' && <IconCross />}
				{step.status === 'err' && <IconAlert />}
			</span>
			<div className="tl-main">
				<button className="tl-head" aria-expanded={step.open} aria-label={`${text}，展开或收起详情`} onClick={() => dispatch({ type: 'toggle', turnId, callId: step.callId })}>
					<span className="grow tl-text">
						{text}
						{step.status === 'err' && <em>失败</em>}
						{step.status === 'deny' && <em>未执行</em>}
					</span>
					{step.end && step.start && step.end - step.start >= 1000 && <span className="tl-time">{secs(step.end - step.start)}</span>}
					<span className={`tl-chevron${step.open ? ' open' : ''}`}>
						<IconChevron />
					</span>
				</button>
				{step.status === 'wait' && <ConfirmBox step={step} />}
				{(step.open || step.status === 'err') && (
					<div className="step-body selectable">
						<div className="muted">
							{step.label} · <span className="mono">{step.tool}</span>
						</div>
						<div className="pre">{args}</div>
						{step.result && (
							<>
								<div className="muted">结果</div>
								<div className="pre">{step.result}</div>
							</>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** 连续的思考和工具调用合成一组：进行中展开，结束后收成一行摘要「思考 5 秒 · 3 步操作 · 用时 8 秒」 */
function TraceGroup({ items, live, showTrace, turnId, dispatch }: { items: (Step | Thinking)[]; live: boolean; showTrace: boolean; turnId: number; dispatch: ChatDispatch }) {
	const [manual, setManual] = useState<boolean | null>(null);
	const steps = items.filter((i): i is Step => i.kind === 'step');
	const urgent = steps.filter((s) => s.status === 'wait' || s.status === 'err');
	// 不显示过程时，只把要确认和出错的步骤单独露出来
	if (!showTrace) return urgent.length ? <div className="timeline">{urgent.map((s) => <StepRow key={s.callId} step={s} turnId={turnId} dispatch={dispatch} />)}</div> : null;
	const thinkMs = items.reduce((sum, i) => (i.kind === 'thinking' && i.end ? sum + (i.end - i.start) : sum), 0);
	const first = items[0]?.start;
	const lastEnd = Math.max(...items.map((i) => i.end ?? 0));
	const open = urgent.length > 0 || (manual ?? live);
	const parts = [thinkMs >= 1000 && `思考 ${secs(thinkMs)}`, steps.length > 0 && `${steps.length} 步操作`, steps.some((s) => s.status === 'deny') && '有操作被拒绝'].filter(Boolean);
	const summary = live ? (steps.length ? `正在处理 · 第 ${steps.length} 步` : '正在思考') : `${parts.join(' · ') || '思考'}${first && steps.length && took(lastEnd - first) ? ` · ${took(lastEnd - first)}` : ''}`;
	// 只有一段思考、没有步骤时，不再套一层摘要
	if (!steps.length && items.length === 1) return <div className="timeline solo-think">{<ThinkingRow item={items[0] as Thinking} live={live} />}</div>;
	return (
		<div className={`trace${open ? ' open' : ''}`}>
			<button className="trace-head" aria-expanded={open} onClick={() => setManual(!open)}>
				<span className="grow">{summary}</span>
				<span className={`tl-chevron${open ? ' open' : ''}`}>
					<IconChevron />
				</span>
			</button>
			<AnimatePresence initial={false}>
				{open && (
					<motion.div className="timeline" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} style={{ overflow: 'hidden' }}>
						{items.map((i, k) => (i.kind === 'thinking' ? <ThinkingRow key={`t${k}`} item={i} live={live} /> : <StepRow key={i.callId} step={i} turnId={turnId} dispatch={dispatch} />))}
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
}

// ---- 计划卡片 ----
function PlanCard({ plan, turnId, live, dispatch, onNavigate }: { plan: Plan; turnId: number; live: boolean; dispatch: ChatDispatch; onNavigate: Navigate }) {
	const [busy, setBusy] = useState(false);
	const patch = (p: Partial<Plan>) => dispatch({ type: 'plan', turnId, callId: plan.callId, patch: p });
	const setItem = (k: number, p: Partial<Plan['items'][number]>) => patch({ items: plan.items.map((x, j) => (j === k ? { ...x, ...p } : x)) });
	const chosen = plan.items.filter((i) => i.on && i.text.trim());
	const applied = Boolean(plan.applied?.length);
	const apply = async () => {
		setBusy(true);
		try {
			const added = await api.applyPlan(chosen.map(({ text, date, tag, due }) => ({ text: text.trim(), date, tag, due })));
			patch({ applied: added, undone: false });
			toast(`已加入 ${added.length} 条待办`);
		} catch (e) {
			toast.error(errorText(e));
		} finally {
			setBusy(false);
		}
	};
	const undo = async () => {
		setBusy(true);
		// 删不掉的（已经被改动、移走或删掉）留在 applied 里，不当作已撤销，免得重新加入时出现重复
		const left: { date: string; id: number }[] = [];
		for (const a of plan.applied || []) {
			try {
				await api.removeTodo(a.date, a.id);
			} catch {
				left.push(a);
			}
		}
		if (left.length) {
			patch({ applied: left });
			toast.error(`有 ${left.length} 条没能撤销（可能已经改动或删除），请到待办里手动处理`);
		} else patch({ applied: [], undone: true });
		setBusy(false);
	};
	const dates = [...new Set(chosen.map((i) => i.date))].sort();
	return (
		<div className={`plan-card${applied ? ' applied' : ''}`}>
			<div className="plan-head">
				<strong>{plan.title}</strong>
				<span className="small muted">
					{plan.items.length} 项{dates.length > 1 ? ` · ${dayName(dates[0])} 至 ${dayName(dates[dates.length - 1])}` : dates.length ? ` · ${dayName(dates[0])}` : ''}
				</span>
			</div>
			{plan.note && <div className="small muted plan-note">{plan.note}</div>}
			<div className="plan-items">
				{plan.items.map((item, k) => (
					<div key={k} className={`plan-item${item.on ? '' : ' off'}`}>
						<input type="checkbox" aria-label={`选择「${item.text}」`} checked={item.on} disabled={applied} onChange={(e) => setItem(k, { on: e.target.checked })} />
						<input className="plan-text" aria-label="事项内容" value={item.text} disabled={applied} onChange={(e) => setItem(k, { text: e.target.value })} />
						{item.tag && <span className="plan-tag">#{item.tag}</span>}
						{item.due && <span className="plan-tag plan-due" title={`截止 ${item.due}`}>截止 {Number(item.due.slice(5, 7))}/{Number(item.due.slice(8, 10))}</span>}
						<input className="plan-date" type="date" aria-label="安排日期" value={item.date} disabled={applied} onChange={(e) => e.target.value && setItem(k, { date: e.target.value })} />
					</div>
				))}
			</div>
			<div className="plan-foot">
				{applied ? (
					<>
						<span className="small">
							<IconCheck size={11} /> 已加入 {plan.applied!.length} 条
						</span>
						<button className="link" onClick={() => onNavigate('todo', plan.applied![0].date)}>
							去看看
						</button>
						<button className="link" disabled={busy} onClick={undo}>
							撤销
						</button>
					</>
				) : (
					<>
						{plan.undone && <span className="small muted">已撤销，可以调整后重新加入</span>}
						{/* 回复还在进行时先不让加入：否则这些待办会被算进这一轮的改动，「撤销更改」时被一起删掉 */}
						{live && <span className="small muted">回复结束后可以加入</span>}
						<button className="btn primary" disabled={busy || live || !chosen.length} onClick={apply}>
							加入待办（{chosen.length} 条）
						</button>
					</>
				)}
			</div>
		</div>
	);
}

// ---- 改动汇总 ----
const KIND: Record<TurnChanges['todos'][number]['kind'], string> = { added: '新增', completed: '完成', reopened: '恢复', updated: '修改', deleted: '删除' };
function ChangesCard({ changes, onNavigate }: { changes: TurnChanges; onNavigate: Navigate }) {
	const [open, setOpen] = useState(false);
	const counts = (Object.keys(KIND) as (keyof typeof KIND)[]).map((k) => [k, changes.todos.filter((t) => t.kind === k).length] as const).filter(([, n]) => n);
	const chips = [...counts.map(([k, n]) => `${KIND[k]} ${n} 条`), changes.reports.length && `报告 ${changes.reports.length} 篇`, changes.settings.length && '设置', changes.files.length && `文件 ${changes.files.length} 个`].filter(Boolean);
	if (!chips.length) return null;
	return (
		<div className="changes">
			<button className="changes-head" aria-expanded={open} onClick={() => setOpen(!open)}>
				<span className="changes-title">这一轮改动</span>
				<span className="grow changes-chips">{chips.join(' · ')}</span>
				<span className={`tl-chevron${open ? ' open' : ''}`}>
					<IconChevron />
				</span>
			</button>
			{open && (
				<div className="changes-list">
					{changes.todos.map((t, i) => (
						<button key={`t${i}`} className="changes-row" onClick={() => onNavigate('todo', t.date)}>
							<span className={`changes-kind ${t.kind}`}>{KIND[t.kind]}</span>
							<span className="grow">{t.text}</span>
							<span className="muted small">{dayName(t.date)}</span>
						</button>
					))}
					{changes.reports.map((r, i) => (
						<button key={`r${i}`} className="changes-row" onClick={() => onNavigate(r.type as ReportType, r.date)}>
							<span className="changes-kind updated">报告</span>
							<span className="grow">{REPORT[r.type]}</span>
							<span className="muted small">{dayName(r.date)}</span>
						</button>
					))}
					{changes.settings.length > 0 && (
						<button className="changes-row" onClick={() => onNavigate('settings')}>
							<span className="changes-kind updated">设置</span>
							<span className="grow">{changes.settings.join('、')}</span>
						</button>
					)}
					{changes.files.map((f, i) => (
						<div key={`f${i}`} className="changes-row">
							<span className="changes-kind updated">文件</span>
							<span className="grow mono small">{f}</span>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

// ---- 整条回复 ----
type Segment = { kind: 'trace'; items: (Step | Thinking)[] } | { kind: 'text'; text: string; last: boolean } | { kind: 'plan'; plan: Plan };
function segments(items: Item[]): Segment[] {
	const out: Segment[] = [];
	items.forEach((item, i) => {
		const prev = out[out.length - 1];
		if (item.kind === 'step' || item.kind === 'thinking') {
			if (prev?.kind === 'trace') prev.items.push(item);
			else out.push({ kind: 'trace', items: [item] });
		} else if (item.kind === 'text') {
			if (item.text.trim()) out.push({ kind: 'text', text: item.text.trim(), last: i === items.length - 1 });
		} else out.push({ kind: 'plan', plan: item });
	});
	return out;
}

export function BotMessage(props: { message: Bot; showTrace: boolean; dispatch: ChatDispatch; onOpenSettings: () => void; onNavigate: Navigate; onRetry?: () => void }) {
	const { message, showTrace, dispatch, onOpenSettings, onNavigate, onRetry } = props;
	const turnId = message.turnId ?? -1;
	const segs = segments(message.items);
	const steps = message.items.filter((i): i is Step => i.kind === 'step');
	const last = message.items[message.items.length - 1];
	const streaming = message.busy && last?.kind === 'text' && last.text.trim() !== '';
	const replyText = message.items
		.filter((i) => i.kind === 'text')
		.map((i) => (i as { text: string }).text)
		.join('')
		.trim();
	const undo = async () => {
		if (message.turnId === null) return;
		try {
			await api.chatUndo(message.turnId);
			dispatch({ type: 'undone', turnId: message.turnId });
		} catch (e) {
			dispatch({ type: 'undoFailed', turnId: message.turnId, message: errorText(e) });
		}
	};
	const stopped = message.error === '已停止' || message.error === '已中断';
	const modelProblem = message.error && !stopped && !message.error.includes('撤销');
	return (
		<div className="msg-bot">
			{segs.map((s, i) =>
				s.kind === 'trace' ? (
					<TraceGroup key={`g${i}`} items={s.items} live={message.busy && i === segs.length - 1} showTrace={showTrace} turnId={turnId} dispatch={dispatch} />
				) : s.kind === 'text' ? (
					<Markdown key={`x${i}`} text={s.text} className={message.busy && s.last ? 'streaming' : ''} />
				) : (
					<PlanCard key={s.plan.callId} plan={s.plan} turnId={turnId} live={message.busy} dispatch={dispatch} onNavigate={onNavigate} />
				),
			)}
			{message.busy && !streaming && <StatusLine message={message} />}
			{message.error && (
				<div className="notice err selectable">
					<span>{message.error}</span>
					<span className="notice-actions">
						{onRetry && !message.error.includes('撤销') && (
							<button className="link" onClick={onRetry}>
								重试
							</button>
						)}
						{modelProblem && (
							<button className="link" onClick={onOpenSettings}>
								检查模型设置
							</button>
						)}
					</span>
				</div>
			)}
			{!message.busy && !message.continued && message.changes && !message.undone && <ChangesCard changes={message.changes} onNavigate={onNavigate} />}
			{!message.busy && !message.continued && Boolean(replyText || message.canUndo || message.ms) && (
				<div className="msg-meta">
					{/* 用时在前：图标平时隐藏，不会把它顶到右边；操作次数上面的「N 步操作」已经写了，这里不重复 */}
					{(took(message.ms) || message.undone) && <span className="msg-stat">{[took(message.ms), message.undone ? '已撤销' : ''].filter(Boolean).join(' · ')}</span>}
					<span className="msg-actions">
						{replyText && (
							<button
								className="msg-act"
								title="复制回答"
								aria-label="复制回答"
								onClick={() => {
									navigator.clipboard.writeText(replyText).then(() => toast('已复制'));
								}}
							>
								<IconCopy />
							</button>
						)}
						{onRetry && !message.error && !message.canUndo && !message.changes?.todos.length && (
							<button className="msg-act" title="重新回答" aria-label="重新回答" onClick={onRetry}>
								<IconRetry />
							</button>
						)}
						{message.canUndo && (
							<button className="msg-act with-text" title="撤销这一轮对数据的改动" onClick={undo}>
								<IconUndo />
								撤销更改
							</button>
						)}
					</span>
				</div>
			)}
		</div>
	);
}
