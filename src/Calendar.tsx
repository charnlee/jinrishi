import { useEffect, useState } from 'react';
import { api, type Month } from './api';
import { IconLeft, IconRight } from './icons';

const NAMES = ['日', '一', '二', '三', '四', '五', '六'];
const shiftMonth = (month: string, n: number) => {
	const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** 侧栏月历：点日期跳转；有未完成待办的日子显示蓝点，全部完成显示灰点。 */
export function Calendar({ date, today, weekStart, dataDir, onPick }: { date: string; today: string; weekStart: 0 | 1; dataDir: string; onPick: (date: string) => void }) {
	const [month, setMonth] = useState(date.slice(0, 7));
	const [data, setData] = useState<Month | null>(null);
	// 选中的日期变了（点侧栏、助手跳转等），月历跟到那个月
	useEffect(() => setMonth(date.slice(0, 7)), [date]);
	useEffect(() => {
		let alive = true;
		const load = () => api.getMonth(`${month}-01`).then((m) => alive && setData(m));
		load();
		const off = api.on('data:changed', load);
		return () => {
			alive = false;
			off();
		};
	}, [month, weekStart, dataDir]);

	return (
		<div aria-label="月历">
			<div className="cal-head">
				<span className="cal-title">
					{Number(month.slice(0, 4))} 年 {Number(month.slice(5, 7))} 月
				</span>
				{(month !== today.slice(0, 7) || date !== today) && (
					<button className="cal-today" onClick={() => onPick(today)}>
						今天
					</button>
				)}
				<button className="icon-btn sm" aria-label="上个月" title="上个月" onClick={() => setMonth(shiftMonth(month, -1))}>
					<IconLeft />
				</button>
				<button className="icon-btn sm" aria-label="下个月" title="下个月" onClick={() => setMonth(shiftMonth(month, 1))}>
					<IconRight />
				</button>
			</div>
			<div className="cal-grid" key={data?.month}>
				{NAMES.map((_, i) => (
					<span key={i} className="cal-wd">
						{NAMES[(i + weekStart) % 7]}
					</span>
				))}
				{data?.days.map((d) => {
					const cls = `cal-day${d.date.slice(0, 7) !== data.month ? ' out' : ''}${d.date === today ? ' today' : ''}${d.date === date ? ' on' : ''}`;
					const tip = [d.total ? `完成 ${d.done}/${d.total}` : '', d.due ? `${d.due} 件事这天截止` : ''].filter(Boolean).join('，');
					const label = `${Number(d.date.slice(5, 7))} 月 ${Number(d.date.slice(8, 10))} 日${tip ? `，${tip}` : ''}`;
					return (
						<button key={d.date} className={`${cls}${d.due ? ' has-due' : ''}${d.due && d.date < today ? ' due-over' : ''}`} aria-label={label} title={tip || undefined} aria-current={d.date === date ? 'date' : undefined} onClick={() => onPick(d.date)}>
							{Number(d.date.slice(8, 10))}
							{d.total > 0 && <i className={d.done === d.total ? 'all' : ''} />}
						</button>
					);
				})}
			</div>
		</div>
	);
}
