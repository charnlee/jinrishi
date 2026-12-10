import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, errorText, type Day, type Report, type ReportEvent, type ReportType } from './api';
import { IconDoc, IconSpark } from './icons';
import { Markdown } from './Markdown';

const NAME = { daily: '日报', weekly: '周报' } as const;

export function ReportView({ type, date, day, slot, hasModel, onOpenSettings }: { type: ReportType; date: string; day: Day | null; slot: HTMLElement | null; hasModel: boolean; onOpenSettings: () => void }) {
	const [key, setKey] = useState('');
	const [report, setReport] = useState<Report | null>(null);
	const [loading, setLoading] = useState(true);
	const [generating, setGenerating] = useState(false);
	const [stream, setStream] = useState('');
	const [error, setError] = useState('');
	const [draft, setDraft] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		let alive = true;
		setLoading(true);
		setError('');
		setDraft(null);
		setGenerating(false);
		setStream('');
		api.getReport(type, date).then((r) => {
			if (!alive) return;
			setKey(r.key);
			setReport(r.report);
			// 切走时这篇报告还在生成：恢复「生成中」和已经写出来的部分
			setGenerating(r.generating);
			setStream(r.partial);
			setLoading(false);
		});
		return () => {
			alive = false;
		};
	}, [type, date]);

	useEffect(
		() =>
			api.on<ReportEvent>('report:event', (e) => {
				if (e.type !== type || e.key !== key) return;
				if (e.phase === 'start') {
					setGenerating(true);
					setStream('');
					setError('');
					setDraft(null);
				} else if (e.phase === 'delta') {
					setGenerating(true);
					setStream((s) => s + (e.delta || ''));
				} else if (e.phase === 'done') {
					setGenerating(false);
					setReport({ type, key, content: e.content || '', updatedAt: e.updatedAt || new Date().toISOString() });
				} else {
					setGenerating(false);
					setError(e.message || '生成失败');
				}
			}),
		[type, key],
	);

	const generate = async () => {
		if (!hasModel) return onOpenSettings();
		setGenerating(true);
		setStream('');
		setError('');
		const result = await api.generateReport(type, date);
		if (!result.ok) {
			setGenerating(false);
			setError(result.message || '生成失败');
		}
	};
	const save = async () => {
		if (draft === null) return;
		try {
			setReport(await api.saveReport(type, key, draft));
			setDraft(null);
		} catch (e) {
			setError(errorText(e));
		}
	};
	const copy = async () => {
		if (!report) return;
		await navigator.clipboard.writeText(report.content);
		setCopied(true);
		setTimeout(() => setCopied(false), 1500);
	};

	const stale =
		type === 'daily' && report && day && day.date === key && day.todos.some((t) => (t.doneAt > t.createdAt ? t.doneAt : t.createdAt) > report.updatedAt || false);

	const actions = (
		<div className="tab-actions">
			{generating ? (
				<button className="btn" onClick={() => api.abortReport(type, key)}>
					停止
				</button>
			) : draft !== null ? (
				<>
					<button className="btn" onClick={() => setDraft(null)}>
						取消
					</button>
					<button className="btn primary" onClick={save}>
						保存
					</button>
				</>
			) : (
				<>
					<button className="btn" onClick={generate} disabled={loading}>
						{report ? '重新生成' : `生成${NAME[type]}`}
					</button>
					{report && (
						<>
							<button className="btn" onClick={() => setDraft(report.content)}>
								编辑
							</button>
							<button className="btn primary" onClick={copy}>
								{copied ? '已复制' : '复制'}
							</button>
						</>
					)}
				</>
			)}
		</div>
	);

	return (
		<div className="page">
			{slot && createPortal(actions, slot)}
			{error && (
				<div className="notice err selectable">
					{NAME[type]}生成失败：{error}{' '}
					<button className="link" onClick={onOpenSettings}>
						检查模型设置
					</button>
				</div>
			)}
			{stale && !generating && draft === null && <div className="notice">待办在这篇日报生成之后有变动，可以点「重新生成」更新。</div>}
			{generating ? (
				<>
					<div className="busy">
						<span className="spin" />
						<span>正在撰写{NAME[type]}…</span>
					</div>
					{stream ? (
						<Markdown text={stream} />
					) : (
						<div className="skeleton" aria-hidden="true">
							<i style={{ width: '42%', height: 20 }} />
							<i style={{ width: '88%' }} />
							<i style={{ width: '94%' }} />
							<i style={{ width: '64%' }} />
						</div>
					)}
				</>
			) : draft !== null ? (
				<textarea className="ctl report-editor" aria-label={`编辑${NAME[type]}`} value={draft} onChange={(e) => setDraft(e.target.value)} />
			) : report ? (
				<Markdown text={report.content} />
			) : (
				!loading && (
					<div className="empty">
						<span className="empty-icon">
							<IconDoc />
						</span>
						<span>
							还没有{type === 'weekly' ? '这一周的周报' : '这一天的日报'}。
							<br />
							{type === 'weekly' ? '会根据本周每天的待办和已有日报来写。' : '会根据当天的待办和完成备注来写。'}
						</span>
						{hasModel ? (
							<button className="btn primary lg" onClick={generate}>
								<IconSpark />
								生成{NAME[type]}
							</button>
						) : (
							<button className="btn primary lg" onClick={onOpenSettings}>
								先去配置模型
							</button>
						)}
					</div>
				)
			)}
		</div>
	);
}
