#!/usr/bin/env node
// 今日事命令行 jrs：让外部 Agent（Claude Code、Codex、脚本等）对待办增删改查。
// 和应用共用同一份数据与规则（store.js）；不需要打开应用，应用开着时列表会自动刷新。
// 只用 Node 自带模块，不依赖 Electron：打包后用应用自带的 Electron 以 Node 模式运行。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { dueText, resolveDay } from './due.js';
import { addDays, SettingsStore, Store, today, weekdayOf } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const HELP = `今日事命令行（jrs）：查看和修改今日事里的待办。

用法：
  jrs list [--date 日期] [--open | --done] [--tag 分组]   查看某天的待办（默认今天）
  jrs add "内容" [选项]                                   添加一条待办
  jrs add [选项] < 文件                                   从标准输入每行添加一条
  jrs done <待办>...                                      标为已完成
  jrs undone <待办>...                                    标回未完成
  jrs edit <待办> [--text …] [--tag …] [--due … | --no-due] [--note …]
  jrs rm <待办>...                                        删除
  jrs deadlines                                           未完成且设了截止日的待办（按截止日排）
  jrs help | --version

<待办> 可以是编号（5 或 #5，见 jrs list），也可以是内容里的一段文字（要能唯一确定一条）。

选项：
  --date, -d   哪一天：今天、明天、昨天、周五、2026-12-25 等（默认今天）
  --done       add：记成已完成（用来记录做完的事）；list：只看已完成的
  --open       list：只看未完成的
  --tag, -t    分组；add 时也可以在内容末尾写「 #分组」
  --due        截止日期：周五、下周三、月底、2026-12-31 等；内容里写「周五前…」也会自动识别
  --no-due     edit：清除截止日期
  --note, -n   备注（多行用 \\n）
  --from       记录来源，显示在待办旁边（默认 CLI），例如 --from "Claude Code"
  --json       输出 JSON，便于程序解析

例子：
  jrs add --done "修复登录页白屏" --tag 开发 --from "Claude Code"
  jrs add "补充登录模块的单元测试" --due 周五
  jrs list --open --json
  jrs done 3
  jrs done "单元测试"`;

export const AGENT_GUIDE = `## 待办记录（今日事）
本机装有今日事的命令行 \`jrs\`，用来记录工作：
- 完成一项有意义的工作后，用一句话记下来：\`jrs add --done "做了什么" --from "<你的名字>"\`
- 发现需要之后做、但这次不做的事，记成待办：\`jrs add "要做什么" [--due 周五] --from "<你的名字>"\`
- 做完了列表里已有的待办：先 \`jrs list --open --json\` 找到编号，再 \`jrs done <编号>\`
- 内容写成人能看懂的一句话（不要写命令、路径、提交号），一件事一条；不要重复记已有的条目
- 运行 \`jrs help\` 查看全部用法`;

class UsageError extends Error {}

const OPTIONS = {
	date: { type: 'string', short: 'd' },
	done: { type: 'boolean' },
	open: { type: 'boolean' },
	tag: { type: 'string', short: 't' },
	due: { type: 'string' },
	'no-due': { type: 'boolean' },
	note: { type: 'string', short: 'n' },
	text: { type: 'string' },
	from: { type: 'string' },
	json: { type: 'boolean' },
};

/** 今日事的应用数据目录（和应用里 app.getPath('userData') 一致） */
export function userDir(env = process.env) {
	if (env.JINRISHI_USER_DIR) return env.JINRISHI_USER_DIR;
	const home = os.homedir();
	const base = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : process.platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME || path.join(home, '.config');
	const dir = path.join(base, 'Jinrishi');
	// 应用早期叫 Toduo，旧版数据还没迁移过来时先用旧目录（迁移由应用来做）
	const old = path.join(base, 'Toduo');
	return !fs.existsSync(dir) && fs.existsSync(old) ? old : dir;
}

/** 「今天、明天、昨天、周五、2026-12-25」→ 日期 */
function toDate(word, flag) {
	const w = String(word).trim();
	const back = { 昨天: -1, 前天: -2, 大前天: -3 }[w];
	if (back !== undefined) return addDays(today(), back);
	const d = resolveDay(w, today());
	if (!d) throw new UsageError(`${flag} 看不懂「${w}」，可以写今天、明天、周五、2026-12-25 这样的日期`);
	return d;
}

/** 内容末尾的「 #分组」拆出来（和应用的输入框一样） */
function splitTag(text) {
	const m = String(text).trim().match(/^(.*?)\s+#(\S+)$/);
	return m ? { text: m[1].trim(), tag: m[2] } : { text: String(text).trim(), tag: '' };
}

/** 找到一条待办：编号，或者内容里的一段文字 */
function findTodo(day, ref, prefer) {
	const s = String(ref).trim();
	const num = s.match(/^#?(\d+)$/);
	if (num) {
		const t = day.todos.find((x) => x.id === Number(num[1]));
		if (!t) throw new Error(`${day.date} 没有编号为 ${num[1]} 的待办（用 jrs list 查看编号）`);
		return t;
	}
	const key = s.toLowerCase();
	let hits = day.todos.filter((t) => t.text.toLowerCase().includes(key));
	if (hits.length > 1 && prefer) {
		const narrowed = hits.filter(prefer);
		if (narrowed.length) hits = narrowed;
	}
	if (hits.length > 1) {
		const exact = hits.filter((t) => t.text.toLowerCase() === key);
		if (exact.length === 1) hits = exact;
	}
	if (!hits.length) throw new Error(`${day.date} 没有内容包含「${s}」的待办`);
	if (hits.length > 1) throw new Error(`「${s}」对应了 ${hits.length} 条待办，请改用编号：\n${hits.map((t) => `  #${t.id} ${t.text}`).join('\n')}`);
	return hits[0];
}

function shape(t, now) {
	return { id: t.id, text: t.text, done: t.done, tag: t.tag || '', note: t.note || '', due: t.due || '', dueText: t.due ? dueText(t.due, now) : '', carriedDays: t.carried || 0, source: t.source || '', createdAt: t.createdAt || '', doneAt: t.doneAt || '' };
}

function line(t, now) {
	const bits = [`#${t.id}`.padStart(4), t.done ? '[x]' : '[ ]', t.text];
	if (t.tag) bits.push(`#${t.tag}`);
	if (t.due) bits.push(`（${dueText(t.due, now)}）`);
	if (t.carried && !t.done) bits.push(`（顺延 ${t.carried} 天）`);
	let out = bits.join(' ');
	if (t.note) out += `\n${t.note.replace(/^/gm, '        ')}`;
	return out;
}

/**
 * 执行一条命令。返回 { code, out, err }，不直接退出进程，方便测试。
 * @param {string[]} argv 命令行参数（不含 node 和脚本路径）
 * @param {{ env?: NodeJS.ProcessEnv, stdin?: string | null }} io
 */
export function run(argv, { env = process.env, stdin = null } = {}) {
	const out = [];
	let json = argv.includes('--json');
	const print = (s) => out.push(s);
	try {
		const [cmd = 'help', ...rest] = argv;
		if (cmd === 'help' || cmd === '--help' || cmd === '-h') return { code: 0, out: HELP + '\n', err: '' };
		if (cmd === '--version' || cmd === '-v' || cmd === 'version') return { code: 0, out: `${JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8')).version}\n`, err: '' };
		if (cmd === 'guide') return { code: 0, out: AGENT_GUIDE + '\n', err: '' };
		const known = ['list', 'ls', 'add', 'done', 'undone', 'edit', 'rm', 'remove', 'deadlines'];
		if (!known.includes(cmd)) throw new UsageError(`没有「${cmd}」这个命令，运行 jrs help 查看用法`);

		let parsed;
		try {
			parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: OPTIONS,
			});
		} catch (e) {
			throw new UsageError(String(e.message).replace(/^Unknown option '(.+?)'.*/s, '没有 $1 这个选项，运行 jrs help 查看用法'));
		}
		const { values: o, positionals: args } = parsed;
		json = Boolean(o.json);

		const dir = userDir(env);
		const settings = new SettingsStore(path.join(dir, 'settings.json'), path.join(dir, 'data'));
		const store = new Store(() => settings.get());
		const now = today();
		const date = o.date ? toDate(o.date, '--date') : now;
		const due = o.due !== undefined ? (o.due.trim() ? toDate(o.due, '--due') : '') : undefined;
		const note = o.note !== undefined ? o.note.replace(/\\n/g, '\n') : undefined;

		if (cmd === 'list' || cmd === 'ls') {
			if (args.length) throw new UsageError('list 不需要别的参数；要看别的日子用 --date');
			const day = store.getDay(date);
			const todos = day.todos.filter((t) => (o.open ? !t.done : o.done ? t.done : true) && (o.tag === undefined || (t.tag || '') === o.tag.trim()));
			// 未完成在前，和应用里一致
			todos.sort((a, b) => Number(a.done) - Number(b.done));
			if (json) print(JSON.stringify({ date, weekday: weekdayOf(date), groups: day.groups, todos: todos.map((t) => shape(t, now)) }, null, 2));
			else {
				const open = day.todos.filter((t) => !t.done).length;
				print(`${date} ${weekdayOf(date)} · ${open} 项未完成，${day.todos.length - open} 项已完成`);
				print(todos.length ? todos.map((t) => line(t, now)).join('\n') : '（没有待办）');
			}
			return { code: 0, out: out.join('\n') + '\n', err: '' };
		}

		if (cmd === 'add') {
			let items = args.length ? [args.join(' ')] : [];
			if (!items.length && stdin) items = stdin.split(/\r?\n/).map((s) => s.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim()).filter(Boolean);
			if (!items.length) throw new UsageError('要添加什么？例如：jrs add "写周报"，或者从标准输入每行一条');
			if (items.length > 100) throw new UsageError('一次最多添加 100 条');
			const added = items.map((raw) => {
				const { text, tag } = o.tag !== undefined ? { text: raw.trim(), tag: o.tag } : splitTag(raw);
				return store.addTodo(date, { text, tag, due, note, done: Boolean(o.done), source: o.from?.trim() || 'CLI' });
			});
			if (json) print(JSON.stringify({ date, added: added.map((t) => shape(t, now)) }, null, 2));
			else print(added.map((t) => `已添加${t.done ? '（已完成）' : ''}到 ${date}：${line(t, now).trim()}`).join('\n'));
			return { code: 0, out: out.join('\n') + '\n', err: '' };
		}

		if (cmd === 'deadlines') {
			const list = store.openDeadlines();
			if (json) print(JSON.stringify({ today: now, todos: list.map((t) => ({ ...t, dueText: dueText(t.due, now) })) }, null, 2));
			else print(list.length ? list.map((t) => `${t.due}  ${t.text}${t.tag ? ` #${t.tag}` : ''}（${dueText(t.due, now).replace(/^截止 \S+，/, '')}；记在 ${t.date} #${t.id}）`).join('\n') : '没有设了截止日期的未完成待办');
			return { code: 0, out: out.join('\n') + '\n', err: '' };
		}

		// 剩下的都要指定待办
		if (!args.length) throw new UsageError(`${cmd} 要指定待办：编号或内容里的一段文字，例如 jrs ${cmd} 3`);
		if (cmd === 'edit' && args.length > 1) throw new UsageError('edit 一次只改一条；内容里有空格时请加引号');
		const day = store.getDay(date);
		const prefer = cmd === 'done' ? (t) => !t.done : cmd === 'undone' ? (t) => t.done : null;
		// 先全部找到再改：有一个找不到就什么都不改
		const targets = args.map((ref) => findTodo(day, ref, prefer));
		const results = [];
		for (const t of targets) {
			if (cmd === 'done' || cmd === 'undone') results.push(store.updateTodo(date, t.id, { done: cmd === 'done' }));
			else if (cmd === 'rm' || cmd === 'remove') results.push(store.removeTodo(date, t.id));
			else {
				const patch = {};
				if (o.text !== undefined) patch.text = o.text;
				if (o.tag !== undefined) patch.tag = o.tag;
				if (note !== undefined) patch.note = note;
				if (o['no-due']) patch.due = '';
				else if (due !== undefined) patch.due = due;
				if (o.done) patch.done = true;
				if (o.open) patch.done = false;
				if (!Object.keys(patch).length) throw new UsageError('要改什么？用 --text、--tag、--due、--no-due、--note、--done、--open 指定');
				results.push(store.updateTodo(date, t.id, patch));
			}
		}
		const verb = { done: '已完成', undone: '已标回未完成', rm: '已删除', remove: '已删除', edit: '已修改' }[cmd];
		if (json) print(JSON.stringify({ date, [cmd === 'remove' ? 'rm' : cmd]: results.map((t) => shape(t, now)) }, null, 2));
		else print(results.map((t) => `${verb}：${line(t, now).trim()}`).join('\n'));
		return { code: 0, out: out.join('\n') + '\n', err: '' };
	} catch (e) {
		const usage = e instanceof UsageError;
		return { code: usage ? 2 : 1, out: json ? JSON.stringify({ error: e.message }) + '\n' : '', err: `jrs：${e.message}\n` };
	}
}

// 直接运行（而不是被测试脚本 import）时
const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
	const argv = process.argv.slice(2);
	// add 不带内容时才读标准输入；终端里直接敲 jrs add 不会卡住等输入
	let positionals = [];
	try {
		positionals = parseArgs({ args: argv.slice(1), allowPositionals: true, strict: false, options: OPTIONS }).positionals;
	} catch {}
	const wantsStdin = argv[0] === 'add' && !process.stdin.isTTY && !positionals.length;
	let stdin = null;
	if (wantsStdin) {
		try {
			stdin = fs.readFileSync(0, 'utf8');
		} catch {}
	}
	const r = run(argv, { stdin });
	if (r.out) process.stdout.write(r.out);
	if (r.err) process.stderr.write(r.err);
	process.exitCode = r.code;
}
