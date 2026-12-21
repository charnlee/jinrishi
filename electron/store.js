// 本地数据：每天一个 JSON（待办）、每篇报告一个 Markdown、一份设置。不依赖 Electron，方便单独测试。
import fs from 'node:fs';
import path from 'node:path';
import { dueText, parseDue } from './due.js';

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
	perms: { todoWrite: 'auto', todoDelete: 'ask', report: 'auto', navigate: 'auto', settings: 'ask', fileRead: 'auto', fileWrite: 'ask', shell: 'ask', mcp: 'ask' },
	workDirs: [], // 文件与命令工具可以访问的文件夹（数据目录总是可以访问）
	// 斜杠命令：在对话框里输入「/名称 补充内容」，展开成下面的正文；$ARGUMENTS 换成补充内容
	prompts: [
		{ name: '拆任务', description: '把一件大事拆成小步骤，确认后加入待办', body: '把这件事拆成几个半小时到半天就能做完的小步骤：$ARGUMENTS\n\n先看一下相关日期已有的待办，再用计划卡片给出拆分和排期方案（每一步写清楚做什么、放在哪一天），我确认后自己加入。' },
		{ name: '晨会', description: '根据昨天和今天的待办，整理晨会发言', body: '看一下昨天和今天的待办，帮我整理一段晨会发言：昨天完成了什么、今天打算做什么、有没有需要协助的地方。简洁，适合口头说，不超过 150 字。$ARGUMENTS' },
		{ name: '整理', description: '归类、合并今天的待办，先给方案再改', body: '看一下今天的待办，帮我按项目归类、合并重复的、把含糊的描述改具体。先给出修改方案，我确认后再改。$ARGUMENTS' },
		{ name: '复盘', description: '回顾本周完成情况和下周重点', body: '回顾本周每天的待办和日报：总结完成了什么、哪些没完成以及可能的原因，最后给出下周最该优先做的三件事。$ARGUMENTS' },
	],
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
// 格式化回去必须和原字符串一致：挡住 2025-02-30 这种会被 Date 自动进位成别的日子的日期
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && fmtDate(parseDate(s)) === s;
export const addDays = (s, n) => {
	const d = parseDate(s);
	d.setDate(d.getDate() + n);
	return fmtDate(d);
};
/** 截止日只认 YYYY-MM-DD；空字符串表示没有 */
const checkDue = (due) => {
	if (due === undefined || due === null || due === '') return '';
	if (!isDate(due)) throw new Error(`截止日期格式不对：${due}，应为 YYYY-MM-DD`);
	return due;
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
		// 工作文件夹：只收绝对路径，去重，最多 20 个
		// 斜杠命令：名称不能有空格、不能重复，正文不能为空
		if (patch.prompts !== undefined) {
			const seen = new Set();
			next.prompts = (Array.isArray(patch.prompts) ? patch.prompts : [])
				.map((p) => ({ name: String(p?.name || '').trim().replace(/^\/+/, ''), description: String(p?.description || '').trim().slice(0, 100), body: String(p?.body || '').trim().slice(0, 4000) }))
				.filter((p) => p.name && !/\s/.test(p.name) && p.body && !seen.has(p.name) && seen.add(p.name))
				.slice(0, 50);
		}
		if (patch.workDirs !== undefined) next.workDirs = [...new Set((Array.isArray(patch.workDirs) ? patch.workDirs : []).filter((d) => typeof d === 'string' && path.isAbsolute(d)).map((d) => path.resolve(d)))].slice(0, 20);
		if (!next.dataDir) next.dataDir = this.defaultDataDir;
		this.value = next;
		writeFileAtomic(this.file, JSON.stringify(next, null, 2));
		return next;
	}
}

/**
 * 应用改名后的一次性迁移：新的应用数据目录还不存在、旧的存在时，把旧目录整个改名过来，
 * 并把设置里指向旧目录的数据路径改成新路径。返回是否做了迁移。
 */
export function migrateUserDir(oldDir, newDir) {
	if (fs.existsSync(newDir) || !fs.existsSync(oldDir)) return false;
	// 先在原地改好设置里的数据路径，再整体改名；改名失败就把设置恢复原样，旧目录保持可用
	const file = path.join(oldDir, 'settings.json');
	let original = null;
	try {
		original = fs.readFileSync(file, 'utf8');
	} catch {}
	const saved = original ? readJson(file, null) : null;
	const rewrite = saved && typeof saved.dataDir === 'string' && (saved.dataDir === oldDir || saved.dataDir.startsWith(oldDir + path.sep));
	if (rewrite) writeFileAtomic(file, JSON.stringify({ ...saved, dataDir: newDir + saved.dataDir.slice(oldDir.length) }, null, 2));
	try {
		fs.renameSync(oldDir, newDir);
	} catch (e) {
		if (rewrite) writeFileAtomic(file, original);
		throw e;
	}
	return true;
}

// ---- 更换数据目录 ----
const DATA_PARTS = ['days', 'reports'];
const countFiles = (dir) => {
	try {
		return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && /\.(json|md)$/.test(e.name)).length;
	} catch {
		return 0;
	}
};
/** 目录里有多少个待办 / 报告文件。 */
export const countData = (dir) => DATA_PARTS.reduce((n, part) => n + countFiles(path.join(dir, part)), 0);
/** 把待办和报告复制到新目录；原目录不动。返回复制的文件数，数量对不上就抛错。 */
export function copyData(from, to) {
	const expected = countData(from);
	for (const part of DATA_PARTS) {
		const src = path.join(from, part);
		if (fs.existsSync(src)) fs.cpSync(src, path.join(to, part), { recursive: true, errorOnExist: true, force: false });
	}
	const copied = countData(to);
	if (copied !== expected) throw new Error(`复制后文件数不一致（应为 ${expected}，实际 ${copied}）`);
	return copied;
}

export class Store {
	/** @param {() => typeof DEFAULT_SETTINGS} getSettings */
	constructor(getSettings) {
		this.getSettings = getSettings;
		/** 本进程写过的文件 → 写完时的修改时间；应用据此分辨「自己写的」和「命令行等外部改动」 */
		this.ownWrites = new Map();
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
		const file = this.dayFile(day.date);
		writeFileAtomic(file, JSON.stringify(day, null, 2));
		try {
			this.ownWrites.delete(file);
			this.ownWrites.set(file, fs.statSync(file).mtimeMs);
			if (this.ownWrites.size > 50) this.ownWrites.delete(this.ownWrites.keys().next().value);
		} catch {}
	}
	/** 文件现在的内容是不是本进程最后写进去的（之后没有被别的程序改过） */
	isOwnWrite(file) {
		try {
			return this.ownWrites.get(file) === fs.statSync(file).mtimeMs;
		} catch {
			return false;
		}
	}
	/**
	 * 读取某天的原始数据。还没有文件时：今天及以后的日子沿用上一个有记录日子的分组；
	 * 如果是今天，再按设置把未完成的事项顺延过来。
	 */
	load(date) {
		let day = this.rawDay(date);
		const isNew = !day;
		if (day) {
			if (!Array.isArray(day.groups)) day.groups = [];
		} else day = { date, nextId: 1, groups: [], todos: [] };
		if (date < today()) return day;
		// 顺延按「这一天有没有做过顺延」判断，而不是按文件在不在：
		// 提前给明天加了待办（文件已经建好），到了明天照样要把前一天没做完的带过来
		const needCarry = date === today() && this.getSettings().autoCarry && !day.carryDone;
		if (!isNew && !needCarry) return day;
		const prevDate = this.listDayDates()
			.filter((d) => d < date)
			.pop();
		const prev = prevDate && this.rawDay(prevDate);
		if (prev && isNew) day.groups = [...new Set([...(prev.groups || []), ...prev.todos.map((t) => t.tag).filter(Boolean)])];
		if (needCarry) {
			day.carryDone = true;
			if (prev) this.carryInto(day, prev, prevDate);
			if (!isNew || day.todos.length) this.saveDay(day);
		}
		return day;
	}
	getDay(date) {
		return this.present(this.load(date));
	}
	carryInto(day, prev, prevDate) {
		const open = prev.todos.filter((t) => !t.done && !t.carriedTo);
		if (!open.length) return;
		// 今天截止和已经逾期的排在前面，其余保持原来的先后
		const urgent = (t) => Boolean(t.due && t.due <= day.date);
		const ordered = [...open.filter(urgent), ...open.filter((t) => !urgent(t))];
		for (const t of ordered) {
			day.todos.push({ id: day.nextId++, text: t.text, tag: t.tag || '', done: false, note: '', createdAt: new Date().toISOString(), doneAt: '', originDate: t.originDate || prevDate, ...(t.due ? { due: t.due } : {}) });
			t.carriedTo = day.date;
		}
		this.saveDay(prev);
		this.saveDay(day);
	}
	/** 分组 = 待办的「项目」。顺序：显式建的分组在前，其余按待办里出现的先后。 */
	groupsOf(day) {
		return [...new Set([...(day.groups || []), ...day.todos.map((t) => t.tag).filter(Boolean)])];
	}
	present(day) {
		return {
			date: day.date,
			groups: this.groupsOf(day),
			todos: day.todos.map((t) => ({ ...t, carried: t.originDate ? Math.max(0, diffDays(day.date, t.originDate)) : 0 })),
		};
	}
	mutate(date, fn) {
		const day = this.load(date);
		const result = fn(day);
		this.saveDay(day);
		return result;
	}
	addGroup(date, name) {
		const clean = String(name || '').trim();
		if (!clean) throw new Error('分组名称不能为空');
		return this.mutate(date, (day) => {
			const all = this.groupsOf(day);
			if (all.includes(clean)) throw new Error(`已经有「${clean}」这个分组`);
			day.groups = [...all, clean]; // 新分组排在最后
			return clean;
		});
	}
	renameGroup(date, from, to) {
		const clean = String(to || '').trim();
		if (!clean) throw new Error('分组名称不能为空');
		return this.mutate(date, (day) => {
			const all = this.groupsOf(day);
			if (!all.includes(from)) throw new Error(`没有「${from}」这个分组`);
			if (clean !== from && all.includes(clean)) throw new Error(`已经有「${clean}」这个分组`);
			day.groups = all.map((g) => (g === from ? clean : g));
			for (const t of day.todos) if (t.tag === from) t.tag = clean;
			return clean;
		});
	}
	/** 删除分组：里面的待办保留，变成未分组。 */
	/** 删除分组：里面的待办移到未分组。返回撤销所需的信息（分组原来的位置、被移出的待办）。 */
	removeGroup(date, name) {
		return this.mutate(date, (day) => {
			const all = this.groupsOf(day);
			const index = all.indexOf(name);
			day.groups = all.filter((g) => g !== name);
			const moved = [];
			for (const t of day.todos)
				if (t.tag === name) {
					t.tag = '';
					moved.push(t.id);
				}
			return { name, index, moved };
		});
	}
	/** 撤销删除分组：放回原来的位置；只把那时移出、现在仍在未分组里的待办放回去，期间别的改动不受影响。 */
	restoreGroup(date, { name, index, moved }) {
		return this.mutate(date, (day) => {
			const all = this.groupsOf(day);
			if (!all.includes(name)) all.splice(Math.max(0, Math.min(index, all.length)), 0, name);
			day.groups = all;
			for (const t of day.todos) if (moved.includes(t.id) && !t.tag) t.tag = name;
			return true;
		});
	}
	/**
	 * due 省略时从内容里识别（「周五前提交报销单」）；传 '' 表示没有截止日。
	 * 相对说法按「今天」和待办所在那天里较晚的一天来算。
	 */
	addTodo(date, { text, tag = '', due, note = '', done = false, source = '' }) {
		let clean = String(text || '').trim();
		if (!clean) throw new Error('待办内容不能为空');
		if (due === undefined) ({ text: clean, due } = parseDue(clean, date > today() ? date : today()));
		due = checkDue(due);
		return this.mutate(date, (day) => {
			const now = new Date().toISOString();
			const from = String(source || '').trim().slice(0, 40);
			const todo = { id: day.nextId++, text: clean, tag: String(tag || '').trim(), done: Boolean(done), note: String(note || '').trim(), createdAt: now, doneAt: done ? now : '', ...(due ? { due } : {}), ...(from ? { source: from } : {}) };
			day.todos.unshift(todo);
			return todo;
		});
	}
	updateTodo(date, id, patch) {
		return this.mutate(date, (day) => {
			const todo = day.todos.find((t) => t.id === id);
			if (!todo) throw new Error(`${date} 没有编号为 ${id} 的待办`);
			// 改内容时如果写了「周五前」之类，顺带设上截止日（没写就不动原来的截止日）
			if (typeof patch.text === 'string' && patch.due === undefined) {
				const found = parseDue(patch.text, date > today() ? date : today());
				if (found.due) patch = { ...patch, text: found.text, due: found.due };
			}
			for (const key of ['text', 'tag', 'note']) if (typeof patch[key] === 'string') todo[key] = patch[key].trim();
			if (patch.due !== undefined) {
				const due = checkDue(patch.due);
				if (due) todo.due = due;
				else delete todo.due;
			}
			if (typeof patch.done === 'boolean' && patch.done !== todo.done) {
				todo.done = patch.done;
				todo.doneAt = patch.done ? new Date().toISOString() : '';
			}
			if (!todo.text) throw new Error('待办内容不能为空');
			return todo;
		});
	}
	/**
	 * 手动排序：把一条待办挪到另一条的前面或后面，并归到那一条所在的分组。
	 * 列表里未完成排在已完成前面，所以这里的先后只在同一状态的待办之间体现。
	 */
	moveTodo(date, id, targetId, after = false) {
		return this.mutate(date, (day) => {
			const from = day.todos.findIndex((t) => t.id === id);
			const target = day.todos.find((t) => t.id === targetId);
			if (from < 0 || !target) throw new Error(`${date} 没有这条待办`);
			if (id === targetId) return day.todos[from];
			const [todo] = day.todos.splice(from, 1);
			todo.tag = target.tag;
			day.todos.splice(day.todos.indexOf(target) + (after ? 1 : 0), 0, todo);
			return todo;
		});
	}
	removeTodo(date, id) {
		return this.mutate(date, (day) => {
			const index = day.todos.findIndex((t) => t.id === id);
			if (index < 0) throw new Error(`${date} 没有编号为 ${id} 的待办`);
			const [todo] = day.todos.splice(index, 1);
			// 不可枚举：不会被写进文件，也不影响调用方原来对返回值的用法；撤销时用来放回原位
			Object.defineProperty(todo, 'removedAt', { value: index, enumerable: false });
			return todo;
		});
	}
	/** 撤销删除：按原编号放回原来的位置；分组已不存在时会随这条待办重新出现。 */
	restoreTodo(date, todo, index) {
		return this.mutate(date, (day) => {
			if (day.todos.some((t) => t.id === todo.id)) throw new Error('这条待办已经恢复过了');
			day.todos.splice(Math.max(0, Math.min(index, day.todos.length)), 0, { ...todo });
			day.nextId = Math.max(day.nextId, todo.id + 1);
			return todo;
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
		const dues = this.dueCounts();
		const days = [];
		for (let i = 0; i < 7; i++) {
			const d = addDays(start, i);
			const day = this.rawDay(d);
			days.push({ date: d, weekday: weekdayOf(d), total: day ? day.todos.length : 0, done: day ? day.todos.filter((t) => t.done).length : 0, due: dues.get(d) || 0 });
		}
		return { start, end: addDays(start, 6), week: weekNumber(addDays(start, 3)), days };
	}

	/**
	 * 还没完成、带截止日的待办（每件事只取它最新的那一份：顺延走了的旧份不算）。
	 * 只看最近 120 天的记录，未完成的事项基本都在这个范围里。
	 */
	openDeadlines() {
		const since = addDays(today(), -120);
		const out = [];
		for (const date of this.listDayDates().filter((d) => d >= since)) {
			const day = this.rawDay(date);
			for (const t of day?.todos || []) if (t.due && !t.done && !t.carriedTo) out.push({ date, id: t.id, text: t.text, tag: t.tag || '', due: t.due });
		}
		return out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
	}
	/** 每个截止日有几件事要交 */
	dueCounts() {
		const map = new Map();
		for (const t of this.openDeadlines()) map.set(t.due, (map.get(t.due) || 0) + 1);
		return map;
	}

	/** 月历：从当月 1 号所在周的周首开始，固定 6 周 42 天。 */
	monthSummary(date) {
		const first = `${date.slice(0, 7)}-01`;
		const start = weekStartOf(first, this.getSettings().weekStart);
		const dues = this.dueCounts();
		const days = [];
		for (let i = 0; i < 42; i++) {
			const d = addDays(start, i);
			const day = this.rawDay(d);
			days.push({ date: d, total: day ? day.todos.length : 0, done: day ? day.todos.filter((t) => t.done).length : 0, due: dues.get(d) || 0 });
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
			const extra = [t.tag && `项目：${t.tag}`, t.due && (t.done ? `截止 ${t.due}` : dueText(t.due, date < today() ? date : today())), t.carried && `已顺延 ${t.carried} 天`, t.note && `备注：${t.note}`].filter(Boolean).join('；');
			return `- [${state}] ${t.text}${extra ? `（${extra}）` : ''}`;
		});
		return `${date}（${weekdayOf(date)}）：\n${lines.join('\n')}`;
	}
}
