import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { api, errorText, type Tab } from './api';
import type { ChatDispatch, Message, Step } from './chat';
import { Markdown } from './Markdown';
import { IconAlert, IconArrowUp, IconCheck, IconChevron, IconClose, IconCross, IconPlus, IconStop } from './icons';

const WIDTH_KEY = 'toduo.chatWidth';
const DEFAULT_WIDTH = 384;
const MIN_WIDTH = 300;
const MAX_WIDTH = 760;
const clampWidth = (w: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

const SUGGESTIONS = ['今天还剩什么没做？', '总结今天，生成日报', '生成本周周报', '切换到深色主题'];

function StepView({ step, turnId, dispatch }: { step: Step; turnId: number; dispatch: ChatDispatch }) {
	const args = JSON.stringify(step.args ?? {}, null, 1).replace(/\n\s*/g, ' ');
	return (
		<div className={`step ${step.status}`}>
			<button className="step-head" aria-expanded={step.open} aria-label={`${step.label}，展开或收起调用详情`} onClick={() => dispatch({ type: 'toggle', turnId, callId: step.callId })}>
				<span className={`step-icon ${step.status}`}>
					{step.status === 'run' && <span className="spin" />}
					{step.status === 'ok' && <IconCheck size={12} />}
					{step.status === 'wait' && <i />}
					{step.status === 'deny' && <IconCross />}
					{step.status === 'err' && <IconAlert />}
				</span>
				<span className="grow step-label">{step.status === 'err' ? `${step.label}失败` : step.label}</span>
				<span className="step-tool">{step.tool}</span>
				<span className="step-chevron">
					<IconChevron />
				</span>
			</button>
			{step.status === 'wait' && (
				<div className="step-ask">
					<span>{step.question}</span>
					<div>
						<button className="btn primary" onClick={() => api.chatConfirm(step.callId, { allow: true })}>
							允许
						</button>
						<button className="btn" onClick={() => api.chatConfirm(step.callId, { allow: false })}>
							拒绝
						</button>
						<button className="btn" onClick={() => api.chatConfirm(step.callId, { allow: true, always: true })}>
							本次对话都允许
						</button>
					</div>
				</div>
			)}
			{(step.open || step.status === 'err') && (
				<div className="step-body selectable">
					<div className="muted">参数</div>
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
	);
}

function BotMessage({ message, showTrace, dispatch, onOpenSettings }: { message: Extract<Message, { role: 'bot' }>; showTrace: boolean; dispatch: ChatDispatch; onOpenSettings: () => void }) {
	const steps = message.items.filter((i): i is Step => i.kind === 'step');
	const running = steps.some((s) => s.status === 'run' || s.status === 'wait');
	const lastItem = message.items[message.items.length - 1];
	const streaming = lastItem?.kind === 'text' && lastItem.text.trim() !== '';
	const undo = async () => {
		if (message.turnId === null) return;
		try {
			await api.chatUndo(message.turnId);
			dispatch({ type: 'undone', turnId: message.turnId });
		} catch (e) {
			dispatch({ type: 'undoFailed', turnId: message.turnId, message: errorText(e) });
		}
	};
	return (
		<div className="msg-bot">
			{message.items.map((item, i) => {
				if (item.kind === 'text') {
					const last = i === message.items.length - 1;
					return item.text.trim() && <Markdown key={i} text={item.text.trim()} className={message.busy && last ? 'streaming' : ''} />;
				}
				return showTrace || item.status === 'wait' || item.status === 'err' ? <StepView key={item.callId} step={item} turnId={message.turnId ?? -1} dispatch={dispatch} /> : null;
			})}
			{message.busy && !running && !streaming && (
				<div className="busy">
					<span className="spin" />
					<span>正在思考…</span>
				</div>
			)}
			{message.error && (
				<div className="notice err selectable">
					{message.error}{' '}
					{message.error !== '已停止' && message.error !== '已中断' && !message.error.includes('撤销') && (
						<button className="link" onClick={onOpenSettings}>
							检查模型设置
						</button>
					)}
				</div>
			)}
			{!message.busy && steps.length > 0 && (
				<div className="msg-meta">
					<span>
						{steps.length} 次工具调用{message.undone ? ' · 已撤销' : ''}
					</span>
					{message.canUndo && (
						<button className="link" onClick={undo}>
							撤销更改
						</button>
					)}
				</div>
			)}
		</div>
	);
}

export function ChatPanel(props: { open: boolean; messages: Message[]; busy: boolean; dispatch: ChatDispatch; view: { date: string; tab: Tab }; showTrace: boolean; hasModel: boolean; modelName: string; onClose: () => void; onOpenSettings: () => void }) {
	const { open, messages, busy, dispatch, view, showTrace, hasModel, modelName, onClose, onOpenSettings } = props;
	const [draft, setDraft] = useState('');
	const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH));
	const [resizing, setResizing] = useState(false);
	const saveWidth = (next: number) => {
		const w = clampWidth(next);
		setWidth(w);
		localStorage.setItem(WIDTH_KEY, String(w));
	};
	// 拖动左边缘调整宽度；双击恢复默认；聚焦后可用左右方向键微调。
	const startResize = (e: ReactPointerEvent) => {
		e.preventDefault();
		const startX = e.clientX;
		const startWidth = (e.currentTarget.parentElement as HTMLElement).offsetWidth;
		let latest = startWidth;
		const move = (ev: PointerEvent) => {
			latest = clampWidth(startWidth + startX - ev.clientX);
			setWidth(latest);
		};
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			setResizing(false);
			saveWidth(latest);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
		setResizing(true);
	};
	const log = useRef<HTMLDivElement>(null);
	const input = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		log.current?.scrollTo({ top: log.current.scrollHeight, behavior: busy ? 'instant' : 'smooth' });
	}, [messages]);
	useEffect(() => {
		if (open) setTimeout(() => input.current?.focus(), 120);
	}, [open]);
	// 输入框随内容自动增高
	useEffect(() => {
		const el = input.current;
		if (!el) return;
		el.style.height = 'auto';
		el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
	}, [draft]);

	const send = async (text: string) => {
		const clean = text.trim();
		if (!clean || busy) return;
		if (!hasModel) return onOpenSettings();
		setDraft('');
		dispatch({ type: 'send', text: clean });
		try {
			await api.chatSend(clean, view);
		} catch (e) {
			dispatch({ type: 'fail', message: errorText(e) });
		}
	};
	const reset = async () => {
		if (busy) await api.chatAbort();
		await api.chatReset();
		dispatch({ type: 'reset' });
		input.current?.focus();
	};

	return (
		<div className={`chat-wrap${open ? ' open' : ''}${resizing ? ' resizing' : ''}`} style={{ '--chat-w': `${width}px` } as CSSProperties} aria-hidden={!open} inert={!open}>
			<aside className="chat" aria-label="助手">
				<div
					className="chat-resizer"
					role="separator"
					aria-orientation="vertical"
					aria-label="调整助手栏宽度"
					aria-valuenow={width}
					aria-valuemin={MIN_WIDTH}
					aria-valuemax={MAX_WIDTH}
					tabIndex={0}
					title="拖动调整宽度，双击恢复默认"
					onPointerDown={startResize}
					onDoubleClick={() => saveWidth(DEFAULT_WIDTH)}
					onKeyDown={(e) => {
						if (e.key === 'ArrowLeft') saveWidth(width + 24);
						else if (e.key === 'ArrowRight') saveWidth(width - 24);
					}}
				/>
				<div className="chat-head drag">
					<strong>助手</strong>
					<div>
						<button className="icon-btn" aria-label="新对话" title="新对话" onClick={reset}>
							<IconPlus />
						</button>
						<button className="icon-btn" aria-label="关闭对话" title="关闭（⌘L）" onClick={onClose}>
							<IconClose />
						</button>
					</div>
				</div>
				<div className="chat-log" ref={log}>
					{messages.length === 0 &&
						(hasModel ? (
							<div className="chat-empty">
								<div>
									<h2>想做点什么？</h2>
									<div className="muted">直接说就行：添加或完成待办、写日报周报、切换页面、改设置。</div>
								</div>
								<div className="suggest">
									{SUGGESTIONS.map((s) => (
										<button key={s} onClick={() => send(s)}>
											<span>{s}</span>
											<IconChevron />
										</button>
									))}
								</div>
							</div>
						) : (
							<div className="chat-empty">
								<div>
									<h2>还没有可用的模型</h2>
									<div className="muted">添加一个模型服务后，助手才能工作。</div>
								</div>
								<div>
									<button className="btn primary" onClick={onOpenSettings}>
										去设置里添加
									</button>
								</div>
							</div>
						))}
					{messages.map((m) =>
						m.role === 'user' ? (
							<div key={m.id} className="msg-user selectable">
								{m.text}
							</div>
						) : (
							<BotMessage key={m.id} message={m} showTrace={showTrace} dispatch={dispatch} onOpenSettings={onOpenSettings} />
						),
					)}
				</div>
				<div className="chat-foot">
					<div className="chat-box">
						<textarea
							ref={input}
							rows={1}
							aria-label="给助手发消息"
							value={draft}
							placeholder="让助手操作待办、写报告、改设置…"
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
									e.preventDefault();
									send(draft);
								}
							}}
						/>
						<div className="chat-box-row">
							<span className="small muted">{hasModel ? modelName : '未配置模型'}</span>
							{busy ? (
								<button className="send" aria-label="停止" title="停止" onClick={() => api.chatAbort()}>
									<IconStop />
								</button>
							) : (
								<button className="send" aria-label="发送" title="发送（回车）" onClick={() => send(draft)} disabled={!draft.trim()}>
									<IconArrowUp />
								</button>
							)}
						</div>
					</div>
				</div>
			</aside>
		</div>
	);
}
