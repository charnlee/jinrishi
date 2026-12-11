// 截止日期在界面上的说法：相对「今天」（真实的今天，不是正在看的那天）。
const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s: string) => {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y, m - 1, d);
};
export const localToday = () => fmt(new Date());
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export type DueLevel = 'over' | 'today' | 'soon' | 'later';

/** 「已逾期 2 天」「今天截止」「明天截止」「周五截止 · 剩 3 天」「1/5 截止 · 剩 25 天」 */
export function dueLabel(due: string, today = localToday()): { text: string; level: DueLevel; title: string } {
	const n = Math.round((parse(due).getTime() - parse(today).getTime()) / 86400000);
	const md = `${Number(due.slice(5, 7))}/${Number(due.slice(8, 10))}`;
	const title = `截止 ${due.slice(0, 4)} 年 ${Number(due.slice(5, 7))} 月 ${Number(due.slice(8, 10))} 日（${WEEKDAYS[parse(due).getDay()]}），点击修改`;
	if (n < 0) return { text: `已逾期 ${-n} 天`, level: 'over', title };
	if (n === 0) return { text: '今天截止', level: 'today', title };
	if (n === 1) return { text: '明天截止', level: 'soon', title };
	// 一周以内说星期几，更远的说日期
	const when = n < 7 ? WEEKDAYS[parse(due).getDay()] : `${md} `;
	return { text: `${when}截止 · 剩 ${n} 天`, level: 'later', title };
}
