import { useEffect, useReducer } from 'react';
import { api, type ChatEvent } from './api';

export interface Step {
	kind: 'step';
	callId: string;
	tool: string;
	label: string;
	args: unknown;
	status: 'run' | 'wait' | 'ok' | 'err' | 'deny';
	result: string;
	question: string;
	open: boolean;
}
export type Item = { kind: 'text'; text: string } | Step;
export type Message =
	| { id: number; role: 'user'; text: string }
	| { id: number; role: 'bot'; turnId: number | null; items: Item[]; busy: boolean; error: string | null; canUndo: boolean; undone: boolean };

type Action = { type: 'send'; text: string } | { type: 'event'; event: ChatEvent } | { type: 'toggle'; turnId: number; callId: string } | { type: 'undone'; turnId: number } | { type: 'fail'; message: string } | { type: 'reset' };

let seq = 0;
const mapBot = (list: Message[], turnId: number, fn: (m: Extract<Message, { role: 'bot' }>) => Extract<Message, { role: 'bot' }>): Message[] => list.map((m) => (m.role === 'bot' && m.turnId === turnId ? fn(m) : m));
const mapStep = (items: Item[], callId: string, fn: (s: Step) => Step): Item[] => items.map((i) => (i.kind === 'step' && i.callId === callId ? fn(i) : i));

function reducer(state: Message[], action: Action): Message[] {
	switch (action.type) {
		case 'send':
			return [...state, { id: ++seq, role: 'user', text: action.text }, { id: ++seq, role: 'bot', turnId: null, items: [], busy: true, error: null, canUndo: false, undone: false }];
		case 'fail':
			return state.map((m) => (m.role === 'bot' && m.busy ? { ...m, busy: false, error: action.message } : m));
		case 'reset':
			return [];
		case 'undone':
			return mapBot(state, action.turnId, (m) => ({ ...m, canUndo: false, undone: true }));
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
						return { ...m, turnId: e.turnId };
					}
					return m;
				});
				return bound ? next : [...state, { id: ++seq, role: 'bot', turnId: e.turnId, items: [], busy: true, error: null, canUndo: false, undone: false }];
			}
			return mapBot(state, e.turnId, (m) => {
				switch (e.type) {
					case 'text': {
						const last = m.items[m.items.length - 1];
						if (last && last.kind === 'text') return { ...m, items: [...m.items.slice(0, -1), { kind: 'text', text: last.text + e.delta }] };
						return { ...m, items: [...m.items, { kind: 'text', text: e.delta }] };
					}
					case 'tool_start':
						return { ...m, items: [...m.items, { kind: 'step', callId: e.callId, tool: e.tool, label: e.label, args: e.args, status: 'run', result: '', question: '', open: false }] };
					case 'confirm':
						return { ...m, items: mapStep(m.items, e.callId, (s) => ({ ...s, status: 'wait', question: e.question })) };
					case 'confirm_done':
						return { ...m, items: mapStep(m.items, e.callId, (s) => ({ ...s, status: e.allow ? 'run' : 'deny' })) };
					case 'tool_end':
						return { ...m, items: mapStep(m.items, e.callId, (s) => ({ ...s, status: e.denied ? 'deny' : e.isError ? 'err' : 'ok', result: e.result })) };
					case 'done':
						return { ...m, busy: false, error: e.error, canUndo: e.canUndo };
					default:
						return m;
				}
			});
		}
	}
}

export function useChat() {
	const [messages, dispatch] = useReducer(reducer, []);
	useEffect(() => api.on<ChatEvent>('chat:event', (event) => dispatch({ type: 'event', event })), []);
	return { messages, dispatch, busy: messages.some((m) => m.role === 'bot' && m.busy) };
}
export type ChatDispatch = ReturnType<typeof useChat>['dispatch'];
