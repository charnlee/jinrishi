// 截止日期：从「周五前提交报销单」「报销单 截止周五」这样的输入里识别出截止日，
// 以及把截止日写成给人看、给模型看的说法。只精确到天。
// 这里不引用 store.js（store 会引用这里），日期小工具自己带一份。

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y, m - 1, d);
};
const add = (s, n) => {
	const d = parse(s);
	d.setDate(d.getDate() + n);
	return fmt(d);
};
const diff = (a, b) => Math.round((parse(a) - parse(b)) / 86400000);
/** 年月日拼成日期；不存在的日子（2 月 30 日）返回空 */
const ymd = (y, m, d) => {
	const s = `${y}-${pad(m)}-${pad(d)}`;
	return fmt(parse(s)) === s ? s : '';
};
const WEEK = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
/** 周一为 1、周日为 7 */
const isoDay = (s) => ((parse(s).getDay() + 6) % 7) + 1;

// 能当截止日的说法。顺序有讲究：长的写在前面，免得「大后天」被「后天」抢先匹配
const DAY =
	'(?:大后天|今天|明天|后天|(?:下下|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]|(?:下)?周末|(?:本月|这个月|下个?月)?月底|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}月\\d{1,2}[日号]?|\\d{1,2}[/.]\\d{1,2}|\\d{1,2}[日号])';

/** 把一个说法换算成日期；base 是「今天」（或待办所在的那天） */
export function resolveDay(word, base) {
	const w = String(word).trim();
	const rel = { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[w];
	if (rel !== undefined) return add(base, rel);
	let m = w.match(/^(下下|下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])$/);
	if (m) {
		const target = WEEK[m[2]];
		const monday = add(base, 1 - isoDay(base));
		if (!m[1]) {
			// 只说「周五」：今天或之后最近的那个周五
			const ahead = (target - isoDay(base) + 7) % 7;
			return add(base, ahead);
		}
		const weeks = m[1] === '下下' ? 2 : m[1] === '下' ? 1 : 0;
		return add(monday, weeks * 7 + target - 1);
	}
	m = w.match(/^(下)?周末$/);
	if (m) return add(add(base, 1 - isoDay(base)), (m[1] ? 7 : 0) + 6);
	m = w.match(/^(本月|这个月|下个?月)?月底$/);
	if (m) {
		const d = parse(base);
		const next = m[1] && m[1].startsWith('下') ? 1 : 0;
		return fmt(new Date(d.getFullYear(), d.getMonth() + next + 1, 0));
	}
	m = w.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
	if (m) return ymd(+m[1], +m[2], +m[3]);
	m = w.match(/^(\d{1,2})月(\d{1,2})[日号]?$/) || w.match(/^(\d{1,2})[/.](\d{1,2})$/);
	if (m) {
		// 没写年份：今年的这一天已经过了，就是明年的
		const y = parse(base).getFullYear();
		const s = ymd(y, +m[1], +m[2]);
		return s && s < base ? ymd(y + 1, +m[1], +m[2]) : s;
	}
	m = w.match(/^(\d{1,2})[日号]$/);
	if (m) {
		const d = parse(base);
		const s = ymd(d.getFullYear(), d.getMonth() + 1, +m[1]);
		if (s && s >= base) return s;
		const n = new Date(d.getFullYear(), d.getMonth() + 1, 1);
		return ymd(n.getFullYear(), n.getMonth() + 1, +m[1]);
	}
	return '';
}

const PATTERNS = [
	// 「报销单（截止周五）」「报销单 [截止 12月20日]」
	new RegExp(`\\s*[(（\\[【]\\s*截止(?:日期|到)?[:：]?\\s*(${DAY})(?:之?前)?\\s*[)）\\]】]`),
	// 「报销单 截止周五」「报销单，截止到下周三前」——写在结尾
	new RegExp(`[\\s,，;；]*截止(?:日期|到)?[:：]?\\s*(${DAY})(?:之?前)?\\s*$`),
	// 「截止周五：报销单」——写在开头
	new RegExp(`^\\s*截止(?:日期|到)?[:：]?\\s*(${DAY})(?:之?前)?[\\s,，:：]*`),
	// 「周五前提交报销单」「提交报销单，月底前」
	new RegExp(`(?<!\\d)(${DAY})之?前[\\s,，:：]*`),
];

/**
 * 从输入里找出截止日，并把那几个字从内容里去掉。
 * 「下午三点前」这类没有日子的说法不算；找不到时 due 为空、text 原样返回。
 */
export function parseDue(input, base) {
	const text = String(input ?? '');
	for (const re of PATTERNS) {
		const m = text.match(re);
		if (!m) continue;
		const due = resolveDay(m[1], base);
		if (!due) continue;
		const left = text.slice(0, m.index);
		const right = text.slice(m.index + m[0].length);
		// 中文前后直接接上；两边都是英文或数字时才补一个空格
		const sep = /[A-Za-z0-9]\s*$/.test(left) && /^\s*[A-Za-z0-9]/.test(right) ? ' ' : '';
		const rest = (left.trimEnd() + sep + right.trimStart())
			.replace(/\s+/g, ' ')
			.replace(/^[\s,，;；:：]+|[\s,，;；:：]+$/g, '')
			.trim();
		// 整句只剩截止日（比如只写了「周五前」）就不拆，免得内容变空
		if (!rest) return { text: text.trim(), due: '' };
		return { text: rest, due };
	}
	return { text: text.trim(), due: '' };
}

/** 截止日相对今天的说法：给模型和报告看的，带上具体日期 */
export function dueText(due, today) {
	if (!due) return '';
	const n = diff(due, today);
	if (n < 0) return `截止 ${due}，已逾期 ${-n} 天`;
	if (n === 0) return `截止 ${due}，就是今天`;
	if (n === 1) return `截止 ${due}，明天`;
	return `截止 ${due}，还剩 ${n} 天`;
}
