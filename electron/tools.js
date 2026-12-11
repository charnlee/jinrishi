// 对话里模型可以调用的工具。每个工具都落到 store / settings 上的一个具体操作。
import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { isDate, today, weekdayOf } from './store.js';
import { dueText } from './due.js';

const DateParam = Type.Optional(Type.String({ description: '日期，格式 YYYY-MM-DD。省略时为界面当前查看的日期。' }));
const ReportType = Type.String({ enum: ['daily', 'weekly'], description: 'daily = 日报，weekly = 周报' });

const describeTodo = (t) => {
	const extra = [t.tag && `项目：${t.tag}`, t.due && (t.done ? `截止 ${t.due}` : dueText(t.due, today())), t.carried ? `已顺延 ${t.carried} 天` : '', t.carriedTo && `已顺延到 ${t.carriedTo}`, t.note && `备注：${t.note}`].filter(Boolean).join('；');
	return `#${t.id} [${t.done ? '已完成' : '未完成'}] ${t.text}${extra ? `（${extra}）` : ''}`;
};

/** @param {import('./agent.js').Agent} agent */
export function buildTools(agent) {
	const { store, settings } = agent;
	const perms = settings.get().perms;
	const dateOf = (params) => {
		if (params.date === undefined || params.date === null || params.date === '') return agent.view.date;
		if (!isDate(params.date)) throw new Error(`日期格式不对：${params.date}，应为 YYYY-MM-DD`);
		return params.date;
	};
	const text = (s) => ({ content: [{ type: 'text', text: s }], details: {} });
	const DENIED = '用户拒绝了这次操作，没有执行。';

	/** group: 权限分组；read 始终可用。ask(params) 返回确认时展示给用户的问题。 */
	const tool = ({ group, ask, run, ...def }) => ({
		group,
		def: defineTool({
			...def,
			executionMode: 'sequential',
			async execute(callId, params) {
				if (group !== 'read') {
					const ok = await agent.confirm(callId, group, ask ? ask(params) : `允许执行「${def.label}」吗？`);
					if (!ok) return text(DENIED);
				}
				return text(await run(params, callId));
			},
		}),
	});

	const tools = [
		tool({
			group: 'read',
			name: 'todo_list',
			label: '读取待办',
			description: '列出某一天的待办，返回每条的编号、状态、内容、项目、备注。可按状态或关键词筛选。',
			parameters: Type.Object({
				date: DateParam,
				status: Type.Optional(Type.String({ enum: ['all', 'todo', 'done'], description: '默认 all' })),
				query: Type.Optional(Type.String({ description: '只返回内容、项目或备注里包含这个关键词的待办' })),
			}),
			run(params) {
				const date = dateOf(params);
				let todos = store.getDay(date).todos;
				if (params.status === 'todo') todos = todos.filter((t) => !t.done);
				if (params.status === 'done') todos = todos.filter((t) => t.done);
				if (params.query) todos = todos.filter((t) => `${t.text} ${t.tag} ${t.note}`.toLowerCase().includes(params.query.toLowerCase()));
				if (!todos.length) return `${date}（${weekdayOf(date)}）没有符合条件的待办。`;
				return `${date}（${weekdayOf(date)}）共 ${todos.length} 条：\n${todos.map(describeTodo).join('\n')}`;
			},
		}),
		tool({
			group: 'todoWrite',
			name: 'todo_add',
			label: '添加待办',
			description: '在某一天添加一条待办。',
			parameters: Type.Object({
				text: Type.String({ description: '待办内容。截止的日子放到 due 里，不写进内容；但「下午三点前」这类具体时间要保留在内容里' }),
				tag: Type.Optional(Type.String({ description: '所属项目或分类' })),
				date: DateParam,
				due: Type.Optional(Type.String({ description: '截止日期 YYYY-MM-DD（最晚哪天要完成）；没有截止日就省略。date 是打算哪天做，两者可以不同' })),
			}),
			ask: (p) => `要添加待办「${p.text}」${p.due ? `（${p.due} 截止）` : ''}吗？`,
			run(params) {
				const date = dateOf(params);
				agent.touchDay(date);
				const todo = store.addTodo(date, params);
				agent.dataChanged(date);
				return `已添加到 ${date}：${describeTodo(todo)}`;
			},
		}),
		tool({
			group: 'todoWrite',
			name: 'todo_update',
			label: '修改待办',
			description: '修改一条待办的内容、项目、备注或截止日期。只传需要改的字段。',
			parameters: Type.Object({
				id: Type.Number({ description: '待办编号' }),
				date: DateParam,
				text: Type.Optional(Type.String()),
				tag: Type.Optional(Type.String()),
				note: Type.Optional(Type.String({ description: '完成备注或进展说明' })),
				due: Type.Optional(Type.String({ description: '截止日期 YYYY-MM-DD；传空字符串表示取消截止日' })),
			}),
			ask: (p) => `要修改 #${p.id} 这条待办吗？`,
			run(params) {
				const date = dateOf(params);
				agent.touchDay(date);
				const todo = store.updateTodo(date, params.id, params);
				agent.dataChanged(date);
				return `已修改：${describeTodo(todo)}`;
			},
		}),
		tool({
			group: 'todoWrite',
			name: 'todo_complete',
			label: '完成待办',
			description: '把一条待办标记为完成（或恢复为未完成），可以同时写一句完成备注。',
			parameters: Type.Object({
				id: Type.Number({ description: '待办编号' }),
				date: DateParam,
				done: Type.Optional(Type.Boolean({ description: '默认 true；传 false 表示恢复为未完成' })),
				note: Type.Optional(Type.String({ description: '完成备注，例如结果或遗留问题' })),
			}),
			ask: (p) => `要把 #${p.id} 标记为${p.done === false ? '未完成' : '完成'}吗？`,
			run(params) {
				const date = dateOf(params);
				agent.touchDay(date);
				const patch = { done: params.done !== false };
				if (typeof params.note === 'string') patch.note = params.note;
				const todo = store.updateTodo(date, params.id, patch);
				agent.dataChanged(date);
				return `已更新：${describeTodo(todo)}`;
			},
		}),
		tool({
			group: 'todoDelete',
			name: 'todo_delete',
			label: '删除待办',
			description: '删除一条待办。',
			parameters: Type.Object({ id: Type.Number({ description: '待办编号' }), date: DateParam }),
			ask(p) {
				const date = isDate(p.date) ? p.date : agent.view.date;
				const todo = store.getDay(date).todos.find((t) => t.id === p.id);
				return todo ? `要删除「${todo.text}」吗？` : `要删除 ${date} 的 #${p.id} 吗？`;
			},
			run(params) {
				const date = dateOf(params);
				agent.touchDay(date);
				const todo = store.removeTodo(date, params.id);
				agent.dataChanged(date);
				return `已删除：${todo.text}`;
			},
		}),
		tool({
			group: 'read',
			name: 'plan_propose',
			label: '整理计划',
			description:
				'把一组拟新增的待办（可以跨多天）做成计划卡片展示给用户。用户在卡片上勾选、调整日期后自己点「加入待办」，所以调用后不要再用 todo_add 添加这些事项。适合拆解任务、安排一周计划、从会议纪要里整理待办。',
			parameters: Type.Object({
				title: Type.String({ description: '计划标题，例如「订单导出上线拆解」' }),
				items: Type.Array(
					Type.Object({
						text: Type.String({ description: '待办内容，具体、可执行' }),
						date: Type.String({ description: '安排在哪天，YYYY-MM-DD' }),
						tag: Type.Optional(Type.String({ description: '所属项目' })),
						due: Type.Optional(Type.String({ description: '截止日期 YYYY-MM-DD（可选，用于要连续做几天、有交付期限的事项）' })),
					}),
					{ description: '按执行顺序排列，最多 30 条' },
				),
				note: Type.Optional(Type.String({ description: '一句话说明安排思路（可选）' })),
			}),
			run(params, callId) {
				const raw = (params.items || []).slice(0, 30).filter((i) => String(i?.text || '').trim());
				if (!raw.length) throw new Error('计划里没有事项');
				// 日期不对就报回给模型改，不要悄悄放到界面正在看的那天
				const bad = raw.filter((i) => !isDate(i.date));
				if (bad.length) throw new Error(`这些事项的日期不对，应为 YYYY-MM-DD：${bad.map((i) => `「${i.text}」→ ${i.date ?? '（没有日期）'}`).join('；')}`);
				const badDue = raw.filter((i) => i.due && !isDate(i.due));
				if (badDue.length) throw new Error(`这些事项的截止日期不对，应为 YYYY-MM-DD：${badDue.map((i) => `「${i.text}」→ ${i.due}`).join('；')}`);
				const items = raw.map((i) => ({ text: String(i.text).trim(), date: i.date, tag: String(i.tag || '').trim(), ...(i.due ? { due: i.due } : {}) }));
				agent.emit('chat:event', { turnId: agent.turn?.id, type: 'plan', callId, plan: { title: String(params.title || '计划').trim(), note: String(params.note || '').trim(), items } });
				return `已把 ${items.length} 条事项以计划卡片展示给用户，用户会勾选、调整后自己加入待办。不要再调用 todo_add 添加这些事项；简短说明安排思路即可，不要逐条复述。`;
			},
		}),
		tool({
			group: 'read',
			name: 'report_read',
			label: '读取报告',
			description: '读取已保存的日报或周报全文。周报按所在周查找。',
			parameters: Type.Object({ type: ReportType, date: DateParam }),
			run(params) {
				const key = store.reportKey(params.type, dateOf(params));
				const report = store.getReport(params.type, key);
				return report ? report.content : `还没有 ${key} 的${params.type === 'weekly' ? '周报' : '日报'}。`;
			},
		}),
		tool({
			group: 'report',
			name: 'report_generate',
			label: '生成报告',
			description: '根据待办记录生成并保存日报或周报，界面会切到对应标签。可以附带额外的写作要求。',
			parameters: Type.Object({
				type: ReportType,
				date: DateParam,
				instructions: Type.Optional(Type.String({ description: '额外的写作要求，例如语气、侧重点' })),
			}),
			ask: (p) => `要生成${p.type === 'weekly' ? '周报' : '日报'}吗？已有内容会被覆盖。`,
			async run(params) {
				const date = dateOf(params);
				agent.emit('app:navigate', { view: params.type, date });
				const saved = await agent.generateReport({ type: params.type, date, instructions: params.instructions || '' });
				agent.noteChange('report', { type: params.type, date });
				return `已生成并保存。全文如下：\n${saved.content}`;
			},
		}),
		tool({
			group: 'report',
			name: 'report_update',
			label: '改写报告',
			description: '用新的全文替换已保存的日报或周报。先用 report_read 读出原文，再传入修改后的完整 Markdown。',
			parameters: Type.Object({ type: ReportType, date: DateParam, content: Type.String({ description: '修改后的完整 Markdown 正文' }) }),
			ask: (p) => `要用新内容替换这篇${p.type === 'weekly' ? '周报' : '日报'}吗？`,
			run(params) {
				const date = dateOf(params);
				const key = store.reportKey(params.type, date);
				const saved = store.saveReport(params.type, key, params.content.trim());
				agent.noteChange('report', { type: params.type, date });
				agent.emit('report:event', { type: params.type, key, phase: 'done', content: saved.content, updatedAt: saved.updatedAt });
				agent.emit('app:navigate', { view: params.type, date });
				return '已保存。';
			},
		}),
		tool({
			group: 'navigate',
			name: 'app_navigate',
			label: '切换页面',
			description: '切换界面：待办、日报、周报或设置页，并可跳到指定日期。',
			parameters: Type.Object({
				view: Type.String({ enum: ['todo', 'daily', 'weekly', 'settings'] }),
				date: DateParam,
			}),
			ask: () => '允许切换页面吗？',
			run(params) {
				const date = params.view === 'settings' ? undefined : dateOf(params);
				if (date) agent.view = { date, tab: params.view };
				agent.emit('app:navigate', { view: params.view, date });
				return `已切换到${{ todo: '待办', daily: '日报', weekly: '周报', settings: '设置' }[params.view]}${date ? `（${date}）` : ''}。`;
			},
		}),
		tool({
			group: 'read',
			name: 'settings_get',
			label: '读取设置',
			description: '读取应用当前的设置（不包含任何密钥）。',
			parameters: Type.Object({}),
			run() {
				const s = settings.get();
				return JSON.stringify({ theme: s.theme, fontSize: s.fontSize, weekStart: s.weekStart, autoCarry: s.autoCarry, showTrace: s.showTrace, chatModel: s.chatModel || '（默认）', reportModel: s.reportModel || '（与对话模型相同）', today: today() });
			},
		}),
		tool({
			group: 'settings',
			name: 'settings_update',
			label: '修改设置',
			description: '修改应用设置。只传需要改的字段。',
			parameters: Type.Object({
				theme: Type.Optional(Type.String({ enum: ['light', 'dark'], description: '主题' })),
				fontSize: Type.Optional(Type.Number({ description: '界面字号，13 到 16' })),
				weekStart: Type.Optional(Type.Number({ description: '一周开始于：1 = 周一，0 = 周日' })),
				autoCarry: Type.Optional(Type.Boolean({ description: '未完成事项是否自动顺延到第二天' })),
				showTrace: Type.Optional(Type.Boolean({ description: '对话里是否显示工具调用过程' })),
			}),
			ask(p) {
				const names = { theme: '主题', fontSize: '字号', weekStart: '一周起始日', autoCarry: '自动顺延', showTrace: '显示工具调用' };
				const changed = Object.keys(names).filter((k) => p[k] !== undefined).map((k) => names[k]);
				return `要修改设置（${changed.join('、') || '无'}）吗？`;
			},
			run(params) {
				const patch = {};
				if (params.theme === 'light' || params.theme === 'dark') patch.theme = params.theme;
				if (typeof params.fontSize === 'number') patch.fontSize = Math.min(16, Math.max(13, Math.round(params.fontSize)));
				if (params.weekStart === 0 || params.weekStart === 1) patch.weekStart = params.weekStart;
				if (typeof params.autoCarry === 'boolean') patch.autoCarry = params.autoCarry;
				if (typeof params.showTrace === 'boolean') patch.showTrace = params.showTrace;
				if (!Object.keys(patch).length) return '没有可修改的设置项。';
				agent.emit('settings:changed', settings.update(patch));
				agent.noteChange('settings', Object.keys(patch));
				return `已更新设置：${JSON.stringify(patch)}`;
			},
		}),
	];

	return tools.filter((t) => t.group === 'read' || perms[t.group] !== 'off').map((t) => t.def);
}
