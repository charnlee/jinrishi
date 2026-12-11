import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { addDays, api, errorText, shortDate, type Day, type ModelInfo, type NavigateEvent, type ReportEvent, type ReportType, type Settings, type Tab, type Week } from './api';
import { useChat } from './chat';
import { ChatPanel } from './ChatPanel';
import { IconChat, IconLeft, IconMoon, IconRight, IconSettings, IconSun } from './icons';
import { transition } from './motion';
import { Calendar } from './Calendar';
import { ReportView } from './ReportView';
import { SettingsView } from './SettingsView';
import { TodoView } from './TodoView';
import { Toaster, toast } from 'sonner';

const TABS: { id: Tab; label: string }[] = [
	{ id: 'todo', label: '待办' },
	{ id: 'daily', label: '日报' },
	{ id: 'weekly', label: '周报' },
];

const IS_MAC = navigator.userAgent.includes('Mac');

export function App() {
	const [settings, setSettings] = useState<Settings | null>(null);
	const [today, setToday] = useState('');
	const [date, setDate] = useState('');
	const [tab, setTab] = useState<Tab>('todo');
	const [view, setView] = useState<'main' | 'settings'>('main');
	const [chatOpen, setChatOpen] = useState(false);
	const [day, setDay] = useState<Day | null>(null);
	const [week, setWeek] = useState<Week | null>(null);
	const [reports, setReports] = useState<{ type: ReportType; key: string }[]>([]);
	const [models, setModels] = useState<ModelInfo[]>([]);
	const [shortcutOk, setShortcutOk] = useState(true);
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const chat = useChat();

	const loadModels = useCallback(async () => {
		const list = await api.listModels().catch(() => [] as ModelInfo[]);
		setModels(list);
		return list;
	}, []);
	const shownDate = useRef('');
	const loadData = useCallback(async (d: string) => {
		const [nextDay, nextWeek] = await Promise.all([api.getDay(d), api.getWeek(d)]);
		const apply = () => {
			setDay(nextDay);
			setWeek(nextWeek);
		};
		// 换了一天：整页淡入淡出；同一天的数据刷新（勾选、增删、拖动）交给列表自己的动画
		if (shownDate.current === nextDay.date) apply();
		else transition(apply);
		shownDate.current = nextDay.date;
	}, []);

	// 启动：读设置、定位到今天。窗口重新获得焦点时检查是否已跨天。
	useEffect(() => {
		const sync = async () => {
			const init = await api.init();
			setSettings(init.settings);
			setShortcutOk(init.shortcutOk);
			setToday((prev) => {
				setDate((current) => (!current || current === prev ? init.today : current));
				return init.today;
			});
		};
		sync();
		loadModels();
		api.listReports().then(setReports);
		window.addEventListener('focus', sync);
		return () => window.removeEventListener('focus', sync);
	}, [loadModels]);

	useEffect(() => {
		if (!date) return;
		loadData(date);
		return api.on<{ date?: string }>('data:changed', () => loadData(date));
	}, [date, loadData, settings?.weekStart, settings?.dataDir]);

	useEffect(() => {
		const offs = [
			api.on<Settings>('settings:changed', (next) => transition(() => setSettings(next))),
			api.on<ReportEvent>('report:event', (e) => e.phase === 'done' && api.listReports().then(setReports)),
			api.on('app:openChat', () => setChatOpen(true)),
			api.on<NavigateEvent>('app:navigate', (e) => {
				transition(() => {
					if (e.view === 'settings') return setView('settings');
					setView('main');
					setTab(e.view);
					if (e.date) setDate(e.date);
				});
			}),
		];
		return () => offs.forEach((off) => off());
	}, []);

	useLayoutEffect(() => {
		if (!settings) return;
		document.documentElement.dataset.theme = settings.theme;
		document.documentElement.style.setProperty('--fs', `${settings.fontSize}px`);
	}, [settings]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
			const key = e.key.toLowerCase();
			if (key === 'l') setChatOpen((open) => !open);
			else if (key === ',') transition(() => setView((v) => (v === 'settings' ? 'main' : 'settings')));
			else if (key === '1' || key === '2' || key === '3') {
				transition(() => {
					setView('main');
					setTab(TABS[Number(key) - 1].id);
				});
			} else if (key === 'n') {
				transition(() => {
					setView('main');
					setTab('todo');
				});
				setTimeout(() => document.getElementById('new-todo')?.focus(), 60);
			} else return;
			e.preventDefault();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	const updateSettings = async (patch: Parameters<typeof api.updateSettings>[0]) => {
		const result = await api.updateSettings(patch);
		if ('theme' in patch) transition(() => setSettings(result.settings));
		else setSettings(result.settings);
		setShortcutOk(result.shortcutOk);
		if ('chatModel' in patch || 'reportModel' in patch) loadModels();
	};

	if (!settings || !date || !day || !week) return null;

	const hasModel = models.length > 0;
	const chatModel = models.find((m) => m.ref === settings.chatModel) ?? models[0];
	const open = (d: string, t: Tab = tab) =>
		transition(() => {
			setDate(d);
			setTab(t);
			setView('main');
		});
	const openSettings = () => transition(() => setView('settings'));

	return (
		<div className={`app${IS_MAC ? ' mac' : ''}`}>
			<aside className="sidebar" aria-label="日期与报告">
				<div className="sidebar-top drag" />
				<div className="sidebar-scroll">
					<Calendar date={date} today={today} weekStart={settings.weekStart} dataDir={settings.dataDir} onPick={(d) => open(d)} />
					<div>
						<div className="sec-row">
							<span className="sec">
								第 {week.week} 周 · {shortDate(week.start)}–{shortDate(week.end)}
							</span>
							<span>
								<button className="icon-btn sm" aria-label="上一周" title="上一周" onClick={() => open(addDays(date, -7))}>
									<IconLeft />
								</button>
								<button className="icon-btn sm" aria-label="下一周" title="下一周" onClick={() => open(addDays(date, 7))}>
									<IconRight />
								</button>
							</span>
						</div>
						{week.days.map((d) => (
							<button key={d.date} className={`nav-row${d.date === date && view === 'main' ? ' on' : ''}${d.date > today ? ' future' : ''}`} onClick={() => open(d.date)}>
								<span>
									{d.weekday} {shortDate(d.date)}
									{d.date === today && <i className="today-dot" title="今天" />}
								</span>
								<span className="count">
									{d.due > 0 && (
										<em className={`due-count${d.date < today ? ' over' : ''}`} title={`${d.due} 件事这天截止`}>
											截止 {d.due}
										</em>
									)}
									{d.total > 0 && <span>{`${d.done}/${d.total}`}</span>}
								</span>
							</button>
						))}
						{(today < week.start || today > week.end) && (
							<button className="nav-row link" onClick={() => open(today)}>
								回到今天
							</button>
						)}
					</div>
					<div>
						<div className="sec-row">
							<span className="sec">历史报告</span>
						</div>
						{reports.length === 0 && (
							<div className="small muted" style={{ padding: '2px 10px' }}>
								生成过的日报、周报会列在这里。
							</div>
						)}
						{reports.map((r) => (
							<button key={`${r.type}/${r.key}`} className="nav-row" onClick={() => open(r.key, r.type)}>
								<span>{r.type === 'weekly' ? '周报' : '日报'}</span>
								<span className="count">{r.type === 'weekly' ? `${shortDate(r.key)} 起` : shortDate(r.key)}</span>
							</button>
						))}
					</div>
				</div>
				<div className="sidebar-foot">
					<button className="model-chip" title="模型设置" onClick={openSettings}>
						<span className={`dot${hasModel ? '' : ' off'}`} />
						<span>{hasModel ? chatModel!.name : '未配置模型'}</span>
					</button>
					<button className="icon-btn" aria-label="切换浅色 / 深色主题" title="切换主题" onClick={() => updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}>
						{settings.theme === 'dark' ? <IconSun /> : <IconMoon />}
					</button>
					<button className={`icon-btn${view === 'settings' ? ' on' : ''}`} aria-label="设置" title="设置（⌘,）" onClick={() => transition(() => setView(view === 'settings' ? 'main' : 'settings'))}>
						<IconSettings />
					</button>
				</div>
			</aside>

			<main className="main">
				<div className="topbar drag">
					{view === 'settings' ? (
						<>
							<button className="icon-btn" aria-label="返回" title="返回" onClick={() => transition(() => setView('main'))}>
								<IconLeft />
							</button>
							<span className="topbar-title">设置</span>
						</>
					) : (
						<div className="seg" role="tablist">
							{TABS.map((t, i) => (
								<button key={t.id} role="tab" aria-selected={tab === t.id} title={`⌘${i + 1}`} className={tab === t.id ? 'on' : ''} onClick={() => transition(() => setTab(t.id))}>
									{tab === t.id && <span className="pill" />}
									<span className="label">{t.label}</span>
								</button>
							))}
						</div>
					)}
					<div className="topbar-actions">
						<div ref={setSlot} />
						<button className={`icon-btn${chatOpen ? ' on' : ''}`} aria-label="打开或关闭助手" title="助手（⌘L）" onClick={() => setChatOpen(!chatOpen)}>
							<IconChat />
						</button>
					</div>
				</div>
				<div className="content">
					{view === 'settings' ? (
						<SettingsView settings={settings} models={models} shortcutOk={shortcutOk} onChange={updateSettings} onModelsChanged={loadModels} />
					) : tab === 'todo' ? (
						<TodoView day={day} isToday={date === today} />
					) : (
						<ReportView key={tab} type={tab} date={date} day={day} slot={slot} hasModel={hasModel} onOpenSettings={openSettings} />
					)}
				</div>
			</main>

			<ChatPanel
				open={chatOpen}
				messages={chat.messages}
				busy={chat.busy}
				dispatch={chat.dispatch}
				view={{ date, tab }}
				showTrace={settings.showTrace}
				models={models}
				currentModel={chatModel}
				onPickModel={(ref) => updateSettings({ chatModel: ref }).catch((e) => toast.error(errorText(e)))}
				prompts={settings.prompts || []}
				onClose={() => setChatOpen(false)}
				onOpenSettings={openSettings}
				onNavigate={(v, d) =>
					transition(() => {
						if (v === 'settings') return setView('settings');
						setView('main');
						setTab(v);
						if (d) setDate(d);
					})
				}
			/>
			{/* 底部提示条：删除后可撤销等。样式用 .toast 系列类名，跟随主题 */}
			<Toaster position="bottom-center" theme={settings.theme} offset={20} gap={8} visibleToasts={3} toastOptions={{ unstyled: true, classNames: { toast: 'toast', title: 'toast-title', actionButton: 'toast-action', error: 'toast-error' } }} />
		</div>
	);
}
