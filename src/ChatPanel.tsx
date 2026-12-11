import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { toast } from 'sonner';
import { api, errorText, type Attachment, type PromptTemplate, type Tab } from './api';
import type { ChatDispatch, Message, ShownAttachment, Step } from './chat';
import { Markdown } from './Markdown';
import { IconAdd, IconAlert, IconArrowUp, IconCheck, IconChevron, IconClose, IconCross, IconImage, IconPaperclip, IconPlus, IconStop } from './icons';

type Draft = Attachment & { preview?: string };
const MAX_ATTACHMENTS = 10;
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_TEXT = 256 * 1024;
const previewOf = (a: Attachment) => (a.kind === 'image' && a.data ? `data:${a.mimeType};base64,${a.data}` : undefined);

/** 粘贴、拖进来的文件：图片读成 base64，其余当作文本读开头部分 */
async function readDropped(file: File): Promise<Draft> {
	if (file.type.startsWith('image/')) {
		if (!IMAGE_MIMES.includes(file.type)) throw new Error(`${file.name}：只支持 PNG、JPG、GIF、WebP 图片`);
		if (file.size > MAX_IMAGE) throw new Error(`${file.name} 太大，图片最大 8 MB`);
		const url = await new Promise<string>((resolve, reject) => {
			const r = new FileReader();
			r.onload = () => resolve(String(r.result));
			r.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
			r.readAsDataURL(file);
		});
		return { kind: 'image', name: file.name || '粘贴的图片.png', mimeType: file.type, data: url.slice(url.indexOf(',') + 1), preview: url };
	}
	const head = await file.slice(0, MAX_TEXT).arrayBuffer();
	if (new Uint8Array(head.slice(0, 8192)).includes(0)) throw new Error(`${file.name} 不是文本文件，目前支持图片和文本类文件`);
	return { kind: 'file', name: file.name, text: new TextDecoder().decode(head), truncated: file.size > MAX_TEXT };
}

function AttachmentChip({ a, onRemove }: { a: ShownAttachment; onRemove?: () => void }) {
	return (
		<span className={`att ${a.kind}`} title={a.name}>
			{a.preview ? <img src={a.preview} alt="" /> : <span className="att-icon">{a.kind === 'image' ? <IconImage /> : <IconPaperclip />}</span>}
			<span className="att-name">{a.name}</span>
			{onRemove && (
				<button className="att-x" aria-label={`移除 ${a.name}`} onClick={onRemove}>
					<IconCross />
				</button>
			)}
		</span>
	);
}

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
					{/* 问题第一行是说明，后面（如果有）是要执行的命令，用等宽字体原样显示 */}
					<span>{step.question.split('\n')[0]}</span>
					{step.question.includes('\n') && <pre className="step-cmd">{step.question.slice(step.question.indexOf('\n') + 1)}</pre>}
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
			{!message.busy && !message.continued && steps.length > 0 && (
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

export function ChatPanel(props: { open: boolean; messages: Message[]; busy: boolean; dispatch: ChatDispatch; view: { date: string; tab: Tab }; showTrace: boolean; hasModel: boolean; modelName: string; modelImages: boolean; prompts: PromptTemplate[]; onClose: () => void; onOpenSettings: () => void }) {
	const { open, messages, busy, dispatch, view, showTrace, hasModel, modelName, modelImages, prompts, onClose, onOpenSettings } = props;
	const [draft, setDraft] = useState('');
	const [files, setFiles] = useState<Draft[]>([]);
	const [menu, setMenu] = useState(false); // 「+」菜单（鼠标移上去或点击打开）
	const [dragging, setDragging] = useState(false);
	const [slashIndex, setSlashIndex] = useState(0);
	// 输入「/」开头、还没打空格时，列出匹配的斜杠命令
	const slashQuery = /^\/\S*$/.test(draft) ? draft.slice(1) : null;
	const slashList = slashQuery === null ? [] : prompts.filter((p) => p.name.includes(slashQuery));
	const pickSlash = (p: PromptTemplate) => {
		setDraft(`/${p.name} `);
		input.current?.focus();
	};
	const addFiles = (list: Draft[]) => {
		setFiles((prev) => {
			const next = [...prev, ...list];
			if (next.length > MAX_ATTACHMENTS) toast.error(`一次最多 ${MAX_ATTACHMENTS} 个附件`);
			return next.slice(0, MAX_ATTACHMENTS);
		});
	};
	const pick = async (kind: 'image' | 'file') => {
		setMenu(false);
		try {
			const { attachments, errors } = await api.pickAttachments(kind);
			addFiles(attachments.map((a) => ({ ...a, preview: previewOf(a) })));
			for (const e of errors) toast.error(e);
		} catch (e) {
			toast.error(errorText(e));
		}
		input.current?.focus();
	};
	const addDropped = async (list: File[]) => {
		const out: Draft[] = [];
		for (const f of list) {
			try {
				out.push(await readDropped(f));
			} catch (e) {
				toast.error(errorText(e));
			}
		}
		if (out.length) addFiles(out);
	};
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
		if (!clean && !files.length) return;
		if (!hasModel) return onOpenSettings();
		if (files.some((f) => f.kind === 'image') && !modelImages) {
			toast.error('当前模型不支持看图片：去掉图片，或在设置里换一个支持图片的模型');
			return;
		}
		const sending = files;
		const shown = sending.map((f) => ({ kind: f.kind, name: f.name, preview: f.preview }));
		const payload = sending.map(({ preview: _preview, ...a }) => a);
		setDraft('');
		setFiles([]);
		if (busy) {
			// 插话：送进正在进行的这一轮，模型做完手头这一步就会看到；界面在收到 steer 事件时显示
			try {
				await api.chatSend(clean, view, payload);
			} catch (e) {
				toast.error(errorText(e));
				setDraft(text);
				setFiles(sending);
			}
			return;
		}
		dispatch({ type: 'send', text: clean, attachments: shown.length ? shown : undefined });
		try {
			await api.chatSend(clean, view, payload);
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
							<div key={m.id} className={`msg-user selectable${m.steer ? ' steer' : ''}`}>
								{m.steer && <span className="steer-tag">插话</span>}
								{m.attachments && m.attachments.length > 0 && (
									<div className="att-list">
										{m.attachments.map((a, i) => (
											<AttachmentChip key={i} a={a} />
										))}
									</div>
								)}
								{m.text}
							</div>
						) : (
							<BotMessage key={m.id} message={m} showTrace={showTrace} dispatch={dispatch} onOpenSettings={onOpenSettings} />
						),
					)}
				</div>
				<div className="chat-foot">
					{slashList.length > 0 && (
						<div className="slash-menu" role="listbox" aria-label="斜杠命令">
							{slashList.map((p, i) => (
								<button key={p.name} role="option" aria-selected={i === slashIndex % slashList.length} className={i === slashIndex % slashList.length ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pickSlash(p)}>
									<strong>/{p.name}</strong>
									<span className="muted">{p.description}</span>
								</button>
							))}
						</div>
					)}
					<div
						className={`chat-box${dragging ? ' dragging' : ''}`}
						onDragOver={(e) => {
							if (!e.dataTransfer.types.includes('Files')) return;
							e.preventDefault();
							setDragging(true);
						}}
						onDragLeave={() => setDragging(false)}
						onDrop={(e) => {
							e.preventDefault();
							setDragging(false);
							addDropped([...e.dataTransfer.files]);
						}}
					>
						{files.length > 0 && (
							<div className="att-list">
								{files.map((f, i) => (
									<AttachmentChip key={i} a={f} onRemove={() => setFiles((prev) => prev.filter((_, j) => j !== i))} />
								))}
							</div>
						)}
						<textarea
							ref={input}
							rows={1}
							aria-label="给助手发消息"
							value={draft}
							placeholder={busy ? '插话：补充或纠正，助手下一步会看到' : '让助手操作待办、写报告… 输入 / 用快捷指令'}
							onChange={(e) => {
								setDraft(e.target.value);
								setSlashIndex(0);
							}}
							onPaste={(e) => {
								const pasted = [...e.clipboardData.files];
								if (pasted.length) {
									e.preventDefault();
									addDropped(pasted);
								}
							}}
							onKeyDown={(e) => {
								if (slashList.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
									e.preventDefault();
									setSlashIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : slashList.length - 1)) % slashList.length);
									return;
								}
								if (slashList.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing))) {
									e.preventDefault();
									pickSlash(slashList[slashIndex % slashList.length]);
									return;
								}
								if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
									e.preventDefault();
									send(draft);
								}
							}}
						/>
						<div className="chat-box-row">
							<div className={`add-menu${menu ? ' open' : ''}`} onMouseEnter={() => setMenu(true)} onMouseLeave={() => setMenu(false)}>
								<button className="add-btn" aria-label="添加图片或文件" aria-haspopup="menu" aria-expanded={menu} title="添加图片或文件（也可以直接粘贴、拖进来）" onClick={() => setMenu((v) => !v)}>
									<IconAdd />
								</button>
								{menu && (
									<div className="add-pop" role="menu">
										<button role="menuitem" onClick={() => pick('image')}>
											<IconImage />
											<span>上传图片</span>
											{!modelImages && <em>当前模型不支持</em>}
										</button>
										<button role="menuitem" onClick={() => pick('file')}>
											<IconPaperclip />
											<span>上传文件</span>
										</button>
									</div>
								)}
							</div>
							<span className="small muted grow model-name">{hasModel ? modelName : '未配置模型'}</span>
							{busy && (draft.trim() || files.length) ? (
								<button className="send" aria-label="插话" title="插话：助手做完手头这一步就会看到（回车）" onClick={() => send(draft)}>
									<IconArrowUp />
								</button>
							) : busy ? (
								<button className="send" aria-label="停止" title="停止" onClick={() => api.chatAbort()}>
									<IconStop />
								</button>
							) : (
								<button className="send" aria-label="发送" title="发送（回车）" onClick={() => send(draft)} disabled={!draft.trim() && !files.length}>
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
