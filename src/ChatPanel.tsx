import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { toast } from 'sonner';
import { api, errorText, type Attachment, type ModelInfo, type PromptTemplate, type Tab } from './api';
import type { ChatDispatch, Message, ShownAttachment, Step } from './chat';
import { BotMessage, type Navigate } from './ChatParts';
import { ModelPicker } from './ModelPicker';
import { IconAdd, IconArrowUp, IconChevron, IconClose, IconCross, IconImage, IconPaperclip, IconPlus, IconStop } from './icons';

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

export function ChatPanel(props: { open: boolean; messages: Message[]; busy: boolean; dispatch: ChatDispatch; view: { date: string; tab: Tab }; showTrace: boolean; models: ModelInfo[]; currentModel?: ModelInfo; onPickModel: (ref: string) => void; prompts: PromptTemplate[]; onClose: () => void; onOpenSettings: () => void; onNavigate: Navigate }) {
	const { open, messages, busy, dispatch, view, showTrace, models, currentModel, onPickModel, prompts, onClose, onOpenSettings, onNavigate } = props;
	const modelImages = Boolean(currentModel?.images);
	const hasModel = models.length > 0;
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

	// 正在等用户确认的那一步（只看最后一条回复）
	const lastBot = [...messages].reverse().find((m) => m.role === 'bot');
	const waiting = lastBot?.role === 'bot' && lastBot.busy ? lastBot.items.find((i): i is Step => i.kind === 'step' && i.status === 'wait') : undefined;
	// 回车允许、Esc 拒绝：输入框里正在打字时不抢回车
	useEffect(() => {
		if (!open || !waiting) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
			// 只在「没有聚焦任何控件」或「助手输入框是空的」时接管按键：
			// 在别处（报告编辑器、设置里的输入框、按钮）按回车不能被当成「允许」，尤其是执行命令
			const target = e.target as HTMLElement | null;
			const free = !target || target === document.body || (target === input.current && !draft.trim() && !slashList.length);
			if (!free) return;
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				api.chatConfirm(waiting.callId, { allow: true });
			} else if (e.key === 'Escape') {
				e.preventDefault();
				api.chatConfirm(waiting.callId, { allow: false });
			}
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [open, waiting, draft, slashList.length]);
	// 重试 / 重新回答：重发这条回复前面那句用户的话（带附件的消息附件没保存，不提供）
	const retryFor = (index: number) => {
		if (busy) return undefined;
		const later = messages.slice(index + 1).some((m) => m.role === 'bot');
		if (later) return undefined;
		const user = [...messages.slice(0, index)].reverse().find((m) => m.role === 'user');
		if (!user || user.role !== 'user' || user.steer || user.attachments?.length || !user.text) return undefined;
		return () => send(user.text);
	};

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
							<BotMessage key={m.id} message={m} showTrace={showTrace} dispatch={dispatch} onOpenSettings={onOpenSettings} onNavigate={onNavigate} onRetry={retryFor(messages.indexOf(m))} />
						),
					)}
				</div>
				<div className="chat-foot">
					{waiting && (
						<button className="confirm-banner" onClick={() => document.querySelector(`[data-step="${CSS.escape(waiting.callId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
							<i />
							助手在等你确认：{waiting.question.split('\n')[0]}
							<span className="muted">回车允许 · Esc 拒绝</span>
						</button>
					)}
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
							<ModelPicker models={models} current={currentModel} disabled={busy} onPick={onPickModel} onManage={onOpenSettings} />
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
