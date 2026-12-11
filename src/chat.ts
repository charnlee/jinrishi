import { useEffect, useReducer, useState } from 'react';
import { api, type Attachment, type ChatEvent, type PlanItem, type TurnChanges } from './api';

export interface Step {
	kind: 'step';
	callId: string;
	tool: string;
	label: string;
	args: unknown;
	status: 'run' | 'wait' | 'ok' | 'err' | 'deny';
	result: string;
	question: string;
	allowAlways?: boolean;
	preview?: string;
	open: boolean;
	/** 界面收到开始、结束的时间，用来算耗时 */
	start?: number;
	end?: number;
}
export interface Thinking {
	kind: 'thinking';
	text: string;
	start: number;
	end?: number;
}
export interface Plan {
	kind: 'plan';
	callId: string;
	title: string;
	note: string;
	items: (PlanItem & { on: boolean })[];
	/** 已加入待办的位置；撤销后清空并标记 undone */
	applied?: { date: string; id: number }[];
	undone?: boolean;
}
export type Item = { kind: 'text'; text: string } | Step | Thinking | Plan;
/** 消息里显示的附件：preview 是图片缩略图（只在本次运行里有，不保存） */
export interface ShownAttachment {
	kind: Attachment['kind'];
	name: string;
	preview?: string;
}
export type Message =
	| { id: number; role: 'user'; text: string; attachments?: ShownAttachment[]; steer?: boolean }
	// continued：这一轮中途用户插了话，后面的回复接在插话下面的新气泡里
	| { id: number; role: 'bot'; turnId: number | null; items: Item[]; busy: boolean; error: string | null; canUndo: boolean; undone: boolean; continued?: boolean; startedAt?: number; ms?: number; changes?: TurnChanges };

type Action = { type: 'send'; text: string; attachments?: ShownAttachment[] } | { type: 'event'; event: ChatEvent } | { type: 'toggle'; turnId: number; callId: string } | { type: 'plan'; turnId: number; callId: string; patch: Partial<Plan> } | { type: 'undone'; turnId: number } | { type: 'undoFailed'; turnId: number; message: string } | { type: 'fail'; message: string } | { type: 'reset' } | { type: 'load'; messages: Message[] };

/**
 * 把上次保存的消息整理成可以直接显示的样子：
 * 轮次编号改成不会和新一轮撞车的负数，没跑完的步骤标成中断，撤销不再可用（撤销记录只在内存里）。
 */
function restore(saved: unknown[]): Message[] {
	const out: Message[] = [];
	for (const raw of saved) {
		const m = raw as Message;
		if (!m || typeof m !== 'object') continue;
		const id = ++seq;
		if (m.role === 'user' && typeof m.text === 'string') out.push({ id, role: 'user', text: m.text, steer: Boolean(m.steer), attachments: Array.isArray(m.attachments) ? m.attachments.map((a) => ({ kind: a.kind, name: String(a.name) })) : undefined });
		else if (m.role === 'bot' && Array.isArray(m.items)) {
			const items = m.items
				.filter((i) => i && ['text', 'step', 'thinking', 'plan'].includes(i.kind))
				.map((i): Item => (i.kind === 'step' ? { ...i, open: false, status: i.status === 'run' || i.status === 'wait' ? 'deny' : i.status } : i.kind === 'thinking' ? { ...i, end: i.end ?? i.start } : i));
			out.push({ id, role: 'bot', turnId: -id, items, busy: false, error: m.busy ? '已中断' : (m.error ?? null), canUndo: false, undone: Boolean(m.undone), continued: Boolean(m.continued), ms: m.ms, changes: m.changes });
		}
	}
	return out;
}

let seq = 0;
type Bot = Extract<Message, { role: 'bot' }>;
const mapBot = (list: Message[], turnId: number, fn: (m: Bot) => Bot): Message[] => list.map((m) => (m.role === 'bot' && m.turnId === turnId ? fn(m) : m));
const lastBotIndex = (list: Message[], turnId: number) => {
	for (let i = list.length - 1; i >= 0; i--) {
		const m = list[i];
		if (m.role === 'bot' && m.turnId === turnId) return i;
	}
	return -1;
};
/** 只改这一轮最后一个气泡（插话后新内容都接在最后） */
const mapLastBot = (list: Message[], turnId: number, fn: (m: Bot) => Bot): Message[] => {
	const i = lastBotIndex(list, turnId);
	return i < 0 ? list : list.map((m, j) => (j === i ? fn(m as Bot) : m));
};
const mapStep = (items: Item[], callId: string, fn: (s: Step) => Step): Item[] => items.map((i) => (i.kind === 'step' && i.callId === callId ? fn(i) : i));

function reducer(state: Message[], action: Action): Message[] {
	switch (action.type) {
		case 'send':
			return [...state, { id: ++seq, role: 'user', text: action.text, attachments: action.attachments }, { id: ++seq, role: 'bot', turnId: null, items: [], busy: true, error: null, canUndo: false, undone: false, startedAt: Date.now() }];
		case 'fail':
			return state.map((m) => (m.role === 'bot' && m.busy ? { ...m, busy: false, error: action.message } : m));
		case 'reset':
			return [];
		case 'load':
			// 读回来之前用户可能已经发了消息：把历史接在前面，而不是丢掉
			return [...action.messages, ...state];
		case 'undone':
			return mapBot(state, action.turnId, (m) => ({ ...m, canUndo: false, undone: true }));
		case 'undoFailed':
			// 撤销不了就收起按钮，并把原因显示在这条回复下面
			return mapBot(state, action.turnId, (m) => ({ ...m, canUndo: false, error: action.message }));
		case 'plan':
			return mapBot(state, action.turnId, (m) => ({ ...m, items: m.items.map((i) => (i.kind === 'plan' && i.callId === action.callId ? { ...i, ...action.patch } : i)) }));
		case 'toggle':
			return mapBot(state, action.turnId, (m) => ({ ...m, items: mapStep(m.items, action.callId, (s) => ({ ...s, open: !s.open })) }));
		case 'event': {
			const e = action.event;
			if (e.type === 'start') {
				// 把这一轮的编号绑到刚才发送时占位的那条回复上。
				let bound = false;
				const next = state.map((m) => {
					if (!bound && m.role === 'bot' && m.turnId === null && m.busy) {
						bound = true;
						return { ...m, turnId: e.turnId, startedAt: Date.now() };
					}
					return m;
				});
				return bound ? next : [...state, { id: ++seq, role: 'bot', turnId: e.turnId, items: [], busy: true, error: null, canUndo: false, undone: false, startedAt: Date.now() }];
			}
			if (e.type === 'steer') {
				// 插话：前面的气泡收尾，插入用户这句话，后面的回复放进新气泡
				const i = lastBotIndex(state, e.turnId);
				if (i < 0) return state;
				const prev = state[i] as Bot;
				return [
					...state.slice(0, i),
					{ ...prev, busy: false, continued: true },
					...state.slice(i + 1),
					{ id: ++seq, role: 'user', text: e.text, steer: true, attachments: e.attachments },
					{ id: ++seq, role: 'bot', turnId: e.turnId, items: [], busy: true, error: null, canUndo: false, undone: false, startedAt: prev.startedAt },
				];
			}
			if (e.type === 'done') {
				const ended = mapBot(state, e.turnId, (m) => ({ ...m, busy: false }));
				const now = Date.now();
				// 没收到结束信号的思考、步骤（被中断）一并收尾
				const closed = mapBot(ended, e.turnId, (m) => ({ ...m, items: m.items.map((i) => (i.kind === 'thinking' && !i.end ? { ...i, end: now } : i.kind === 'step' && !i.end ? { ...i, end: now } : i)) }));
				return mapLastBot(closed, e.turnId, (m) => ({ ...m, error: e.error, canUndo: e.canUndo, ms: e.ms, changes: e.changes }));
			}
			if (e.type === 'thinking_start' || e.type === 'thinking') {
				return mapLastBot(state, e.turnId, (m) => {
					const last = m.items[m.items.length - 1];
					if (last?.kind === 'thinking' && !last.end) return e.type === 'thinking' ? { ...m, items: [...m.items.slice(0, -1), { ...last, text: last.text + e.delta }] } : m;
					return { ...m, items: [...m.items, { kind: 'thinking', text: e.type === 'thinking' ? e.delta : '', start: Date.now() }] };
				});
			}
			if (e.type === 'thinking_end') {
				return mapLastBot(state, e.turnId, (m) => ({ ...m, items: m.items.map((i) => (i.kind === 'thinking' && !i.end ? { ...i, end: Date.now() } : i)) }));
			}
			if (e.type === 'plan') {
				return mapLastBot(state, e.turnId, (m) => ({ ...m, items: [...m.items, { kind: 'plan', callId: e.callId, title: e.plan.title, note: e.plan.note, items: e.plan.items.map((i) => ({ ...i, on: true })) }] }));
			}
			if (e.type === 'text') {
				return mapLastBot(state, e.turnId, (m) => {
					// 正文开始输出，说明思考已经结束（pi 的思考结束信号有时在正文之后才到）
					if (m.items.some((i) => i.kind === 'thinking' && !i.end)) m = { ...m, items: m.items.map((i) => (i.kind === 'thinking' && !i.end ? { ...i, end: Date.now() } : i)) };
					const last = m.items[m.items.length - 1];
					if (last && last.kind === 'text') return { ...m, items: [...m.items.slice(0, -1), { kind: 'text', text: last.text + e.delta }] };
					return { ...m, items: [...m.items, { kind: 'text', text: e.delta }] };
				});
			}
			if (e.type === 'tool_start') {
				return mapLastBot(state, e.turnId, (m) => ({ ...m, items: [...m.items, { kind: 'step', callId: e.callId, tool: e.tool, label: e.label, args: e.args, status: 'run', result: '', question: '', open: false, start: Date.now() }] }));
			}
			return mapBot(state, e.turnId, (m) => {
				switch (e.type) {
					case 'confirm':
						return { ...m, items: mapStep(m.items, e.callId, (s) => ({ ...s, status: 'wait', question: e.question, allowAlways: e.allowAlways !== false, preview: e.preview || '' })) };
					case 'confirm_done':
						return { ...m, items: mapStep(m.items, e.callId, (s) => ({ ...s, status: e.allow ? 'run' : 'deny' })) };
					case 'tool_end':
						return { ...m, items: mapStep(m.items, e.callId, (s) => ({ ...s, status: e.denied ? 'deny' : e.isError ? 'err' : 'ok', result: e.result, end: Date.now() })) };
					default:
						return m;
				}
			});
		}
	}
}

export function useChat() {
	const [messages, dispatch] = useReducer(reducer, []);
	const [loaded, setLoaded] = useState(false);
	useEffect(() => api.on<ChatEvent>('chat:event', (event) => dispatch({ type: 'event', event })), []);
	const busy = messages.some((m) => m.role === 'bot' && m.busy);
	// 启动时读回上次的对话；之后每轮结束（以及清空、撤销时）保存一次。
	useEffect(() => {
		api.chatHistory()
			.then((saved) => dispatch({ type: 'load', messages: restore(saved) }))
			.catch(() => {})
			.finally(() => setLoaded(true));
	}, []);
	useEffect(() => {
		// 图片缩略图不保存，只留文件名
		if (loaded && !busy) api.chatSaveHistory(messages.map((m) => (m.role === 'user' && m.attachments ? { ...m, attachments: m.attachments.map(({ kind, name }) => ({ kind, name })) } : m))).catch(() => {});
	}, [loaded, busy, messages]);
	return { messages, dispatch, busy };
}
export type ChatDispatch = ReturnType<typeof useChat>['dispatch'];
