// 本地数据：每天一个 JSON（待办）、每篇报告一个 Markdown、一份设置。不依赖 Electron，方便单独测试。
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_DAILY_TEMPLATE = `# {日期} 工作日报

## 今日完成
（逐条列出已完成事项，带上完成备注里的结果）

## 未完成与风险
（未完成事项、已顺延天数、需要协助的地方）

## 明日计划
（按优先级列出）`;

export const DEFAULT_WEEKLY_TEMPLATE = `# 第 {周数} 周工作周报（{起止日期}）

## 本周重点进展
（按项目或主题归并，不要逐天罗列）

## 延期与遗留
（未完成或多次顺延的事项及原因）

## 下周计划
（按优先级列出）`;

export const DEFAULT_SETTINGS = {
	theme: 'light',
	fontSize: 14,
	weekStart: 1, // 1 = 周一，0 = 周日
	autoCarry: true,
	dataDir: '',
	chatModel: '', // "provider/modelId"，空 = 第一个可用模型
	reportModel: '', // 空 = 与对话模型相同
	thinking: 'off',
	showTrace: true,
	quickAddShortcut: 'Alt+Space',
	perms: { todoWrite: 'auto', todoDelete: 'ask', report: 'auto', navigate: 'auto', settings: 'ask' },
	dailyTemplate: DEFAULT_DAILY_TEMPLATE,
	weeklyTemplate: DEFAULT_WEEKLY_TEMPLATE,
};

const pad = (n) => String(n).padStart(2, '0');
export const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDate = (s) => {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y, m - 1, d);
};
export const today = () => fmtDate(new Date());
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseDate(s).getTime());
export const addDays = (s, n) => {
	const d = parseDate(s);
	d.setDate(d.getDate() + n);
	return fmtDate(d);
};
export const diffDays = (a, b) => Math.round((parseDate(a) - parseDate(b)) / 86400000);
export const weekStartOf = (s, weekStart = 1) => addDays(s, -((parseDate(s).getDay() - weekStart + 7) % 7));
export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const weekdayOf = (s) => WEEKDAYS[parseDate(s).getDay()];
/** ISO 周数（周一为一周之始）。 */
export const weekNumber = (s) => {
	const d = parseDate(s);
	const day = (d.getDay() + 6) % 7;
	d.setDate(d.getDate() - day + 3);
	const firstThursday = new Date(d.getFullYear(), 0, 4);
	return 1 + Math.round(((d - firstThursday) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
};

function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return fallback;
	}
}
function writeFileAtomic(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, text);
	fs.renameSync(tmp, file);
}

export class SettingsStore {
	constructor(file, defaultDataDir) {
		this.file = file;
		this.defaultDataDir = defaultDataDir;
		const saved = readJson(file, {});
		this.value = { ...DEFAULT_SETTINGS, ...saved, perms: { ...DEFAULT_SETTINGS.perms, ...(saved.perms || {}) } };
		if (!this.value.dataDir) this.value.dataDir = defaultDataDir;
	}
	get() {
		return this.value;
	}
	update(patch) {
		const next = { ...this.value, ...patch };
		if (patch.perms) next.perms = { ...this.value.perms, ...patch.perms };
		if (!next.dataDir) next.dataDir = this.defaultDataDir;
		this.value = next;
		writeFileAtomic(this.file, JSON.stringify(next, null, 2));
		return next;
	}
}

export class Store {
	/** @param {() => typeof DEFAULT_SETTINGS} getSettings */
	constructor(getSettings) {
		this.getSettings = getSettings;
	}
	get dir() {
		return this.getSettings().dataDir;
	}
	dayFile(date) {
		return path.join(this.dir, 'days', `${date}.json`);
	}
	reportFile(type, key) {
		return path.join(this.dir, 'reports', type, `${key}.md`);
	}

	// ---- 待办 ----
	listDayDates() {
		try {
			return fs
				.readdirSync(path.join(this.dir, 'days'))
				.filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
				.map((f) => f.slice(0, 10))
				.sort();
		} catch {
			return [];
		}
	}
	rawDay(date) {
		const day = readJson(this.dayFile(date), null);
		return day && Array.isArray(day.todos) ? day : null;
	}
	saveDay(day) {
		writeFileAtomic(this.dayFile(day.date), JSON.stringify(day, null, 2));
	}
	/** 读取某天；如果是今天且还没有文件，按设置把上一个工作日未完成的事项顺延过来。 */
	getDay(date) {
		let day = this.rawDay(date);
		if (!day) {
			day = { date, nextId: 1, todos: [] };
			if (date === today() && this.getSettings().autoCarry) this.carryInto(day);
		}
		return this.present(day);
	}
	carryInto(day) {
		const prevDate = this.listDayDates()
			.filter((d) => d < day.date)
			.pop();
		if (!prevDate) return;
		const prev = this.rawDay(prevDate);
		const open = prev.todos.filter((t) => !t.done && !t.carriedTo);
		if (!open.length) return;
		for (const t of open) {
			day.todos.push({ id: day.nextId++, text: t.text, tag: t.tag || '', done: false, note: '', createdAt: new Date().toISOString(), doneAt: '', originDate: t.originDate || prevDate });
			t.carriedTo = day.date;
		}
		this.saveDay(prev);
		this.saveDay(day);
	}
	present(day) {
		return {
			date: day.date,
			todos: day.todos.map((t) => ({ ...t, carried: t.originDate ? Math.max(0, diffDays(day.date, t.originDate)) : 0 })),
		};
	}
	mutate(date, fn) {
		this.getDay(date); // 触发顺延，保证编号连续
		const day = this.rawDay(date) || { date, nextId: 1, todos: [] };
		const result = fn(day);
		this.saveDay(day);
		return result;
	}
	addTodo(date, { text, tag = '' }) {
		const clean = String(text || '').trim();
		if (!clean) throw new Error('待办内容不能为空');
		return this.mutate(date, (day) => {
			const todo = { id: day.nextId++, text: clean, tag: String(tag || '').trim(), done: false, note: '', createdAt: new Date().toISOString(), doneAt: '' };
			day.todos.unshift(todo);
			return todo;
		});
	}
	updateTodo(date, id, patch) {
		return this.mutate(date, (day) => {
			const todo = day.todos.find((t) => t.id === id);
			if (!todo) throw new Error(`${date} 没有编号为 ${id} 的待办`);
			for (const key of ['text', 'tag', 'note']) if (typeof patch[key] === 'string') todo[key] = patch[key].trim();
			if (typeof patch.done === 'boolean' && patch.done !== todo.done) {
				todo.done = patch.done;
				todo.doneAt = patch.done ? new Date().toISOString() : '';
			}
			if (!todo.text) throw new Error('待办内容不能为空');
			return todo;
		});
	}
	removeTodo(date, id) {
		return this.mutate(date, (day) => {
			const index = day.todos.findIndex((t) => t.id === id);
			if (index < 0) throw new Error(`${date} 没有编号为 ${id} 的待办`);
			return day.todos.splice(index, 1)[0];
		});
	}
	/** 撤销用：原样读出与写回某天的文件内容。 */
	snapshotDay(date) {
		try {
			return fs.readFileSync(this.dayFile(date), 'utf8');
		} catch {
			return null;
		}
	}
	restoreDay(date, text) {
		if (text === null) fs.rmSync(this.dayFile(date), { force: true });
		else writeFileAtomic(this.dayFile(date), text);
	}

	weekSummary(date) {
		const start = weekStartOf(date, this.getSettings().weekStart);
		const days = [];
		for (let i = 0; i < 7; i++) {
			const d = addDays(start, i);
			const day = this.rawDay(d);
			days.push({ date: d, weekday: weekdayOf(d), total: day ? day.todos.length : 0, done: day ? day.todos.filter((t) => t.done).length : 0 });
		}
		return { start, end: addDays(start, 6), week: weekNumber(addDays(start, 3)), days };
	}

	/** 月历：从当月 1 号所在周的周首开始，固定 6 周 42 天。 */
	monthSummary(date) {
		const first = `${date.slice(0, 7)}-01`;
		const start = weekStartOf(first, this.getSettings().weekStart);
		const days = [];
		for (let i = 0; i < 42; i++) {
			const d = addDays(start, i);
			const day = this.rawDay(d);
			days.push({ date: d, total: day ? day.todos.length : 0, done: day ? day.todos.filter((t) => t.done).length : 0 });
		}
		return { month: date.slice(0, 7), days };
	}

	// ---- 报告 ----
	reportKey(type, date) {
		return type === 'weekly' ? weekStartOf(date, this.getSettings().weekStart) : date;
	}
	getReport(type, key) {
		try {
			const file = this.reportFile(type, key);
			return { type, key, content: fs.readFileSync(file, 'utf8'), updatedAt: fs.statSync(file).mtime.toISOString() };
		} catch {
			return null;
		}
	}
	saveReport(type, key, content) {
		writeFileAtomic(this.reportFile(type, key), content);
		return this.getReport(type, key);
	}
	listReports(limit = 12) {
		const out = [];
		for (const type of ['daily', 'weekly']) {
			try {
				for (const f of fs.readdirSync(path.join(this.dir, 'reports', type))) {
					if (/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) out.push({ type, key: f.slice(0, 10) });
				}
			} catch {}
		}
		return out.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : a.type < b.type ? 1 : -1)).slice(0, limit);
	}

	/** 交给模型写报告用的素材。 */
	dayDigest(date) {
		const day = this.getDay(date);
		if (!day.todos.length) return `${date}（${weekdayOf(date)}）：没有记录待办。`;
		const lines = day.todos.map((t) => {
			const state = t.done ? '已完成' : t.carriedTo ? `未完成，已顺延到 ${t.carriedTo}` : '未完成';
			const extra = [t.tag && `项目：${t.tag}`, t.carried && `已顺延 ${t.carried} 天`, t.note && `备注：${t.note}`].filter(Boolean).join('；');
			return `- [${state}] ${t.text}${extra ? `（${extra}）` : ''}`;
		});
		return `${date}（${weekdayOf(date)}）：\n${lines.join('\n')}`;
	}
}
