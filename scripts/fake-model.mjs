// 测试用的假模型服务：实现 OpenAI Chat Completions 的流式接口，按最后一条消息决定回文字还是调工具。
import http from 'node:http';

export async function startFakeModel() {
	const requests = [];
	const auths = []; // 每次请求带的 Authorization 头，用来确认密钥真的发出去了
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (c) => (body += c));
		req.on('end', () => {
			const json = JSON.parse(body);
			requests.push(json);
			auths.push(req.headers.authorization || '');
			const last = json.messages[json.messages.length - 1];
			let lastText = typeof last.content === 'string' ? last.content : (last.content || []).map((c) => c.text || '').join('');
			// 只看用户真正说的话：前面的对话摘要和 [环境信息]（里面有近期截止的待办）不参与关键词判断
			const env = lastText.indexOf('[环境信息]');
			if (env >= 0 && lastText.indexOf('\n\n', env) >= 0) lastText = lastText.slice(lastText.indexOf('\n\n', env) + 2);
			const send = (delta, finish) => res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: json.model, choices: [{ index: 0, delta, finish_reason: finish ?? null }] })}\n\n`);
			const call = (name, args) => {
				send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
				send({}, 'tool_calls');
			};
			res.writeHead(200, { 'content-type': 'text/event-stream' });
			// 测试插话用：消息里带 SLOW 时先停一会儿再回
			if (lastText.includes('SLOW')) {
				send({ role: 'assistant', content: '我先想想…' });
				return setTimeout(() => {
					send({}, 'stop');
					res.write('data: [DONE]\n\n');
					res.end();
				}, 700);
			}
			// 测试思考过程：先推送几段 reasoning_content，再给正文
			// 测试长列表的排版
			if (lastText.includes('LIST')) {
				send({ role: 'assistant', content: '###整理结果\n\n 已把 6 条待办都扩充成带步骤和产出物的备注：\n\n- #5 listing skill 取数逻辑调整：梳理链路 → 定口径 → 改造自测 → 真实数据验证\n- #6 渠道商品经营页面：先定页面结构，再接数据，最后补交互\n- #9 浏览器操作工具调研：多维度对比后给推荐方案\n- #7 素材库二期：标为可后延，剩余工作写了收尾项\n\n1. 先做 #5\n2. 再做 #6\n\n##### 建议\n\n另外补两个建议：如果今天精力有限，可以按 #5、#6 优先，#8、#9 调研并行，#7 后延的节奏推进。' });
				send({}, 'stop');
				res.write('data: [DONE]\n\n');
				return res.end();
			}
			if (lastText.includes('THINK')) {
				send({ role: 'assistant', reasoning_content: '先看看今天有哪些待办，' });
				send({ reasoning_content: '再按轻重缓急排个序。' });
				send({ content: '想好了：先做样式问题。' });
				send({}, 'stop');
				res.write('data: [DONE]\n\n');
				return res.end();
			}
			if (last.role === 'tool') {
				send({ role: 'assistant', content: '处理好了。' });
				send({}, 'stop');
			} else if (lastText.split('\n').at(-1).startsWith('TOOL {')) {
				// 测试用：「TOOL {"name": "...", "args": {...}}」让假模型调用指定的工具
				// 只认最后一行：前面可能带着环境信息和之前对话的摘要
				const { name, args } = JSON.parse(lastText.split('\n').at(-1).slice(5));
				call(name, args);
			} else if (lastText.includes('请写')) {
				send({ role: 'assistant', content: '# 工作日报\n\n## 今日完成\n' });
				send({ content: '1. 订单导出功能提测' });
				send({ content: '，遗留 2 个样式问题待修复\n2. 参加 Q1 需求评审，确认了导出功能的排期\n\n## 进行中\n- **接口文档**：更新订单导出的接口文档（已顺延 1 天）\n- **样式问题**：修复导出页的 2 个样式问题\n\n## 明日计划\n- 收掉样式问题，补完接口文档\n- 准备周五的迭代复盘材料\n\n## 风险与需要协助\n- 接口文档已顺延一次，再拖会影响联调，需要明天上午完成' });
				send({}, 'stop');
			} else if (lastText.includes('还剩')) {
				const reply = '今天还有 **3 件事**没完成，建议按这个顺序处理：\n\n1. 修复导出页的 2 个样式问题\n   - 表头错位\n   - 按钮在窄屏下换行\n2. 准备周五的迭代复盘材料\n3. 周五前提交报销单\n\n| 事项 | 项目 | 预计 |\n| --- | --- | --- |\n| 样式问题 | 订单导出 | 1 小时 |\n| 复盘材料 | 团队 | 2 小时 |\n\n> 其中 *样式问题* 已顺延过一次，最好今天收掉。\n\n可以用 `#项目` 给待办归类，例如：\n\n```text\n写复盘提纲 #团队\n```\n\n- [x] 订单导出功能提测\n- [ ] 复盘材料\n\n详见 https://example.com/docs 。';
				send({ role: 'assistant', content: reply.slice(0, 40) });
				send({ content: reply.slice(40) });
				send({}, 'stop');
			} else if (lastText.includes('报销')) call('todo_add', { text: '周五前提交报销单', tag: '团队' });
			else if (lastText.includes('坏日期')) call('plan_propose', { title: 'x', items: [{ text: '某件事', date: '下周一' }] });
			else if (lastText.includes('拆一下')) {
				const d = new Date();
				const day = (n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).toLocaleDateString('sv-SE');
				call('plan_propose', { title: '订单导出上线拆解', note: '先联调再验收', items: [{ text: '联调导出接口', date: day(1), tag: '订单导出' }, { text: '修复验收问题', date: day(2), tag: '订单导出' }, { text: '上线并通知运营', date: day(3) }] });
			} else if (lastText.includes('删')) call('todo_delete', { id: Number(lastText.match(/#(\d+)/)?.[1] || 1) });
			else if (lastText.includes('深色')) call('settings_update', { theme: 'dark' });
			else if (lastText.includes('日报')) call('report_generate', { type: 'daily' });
			else {
				send({ role: 'assistant', content: 'OK' });
				send({}, 'stop');
			}
			res.write('data: [DONE]\n\n');
			res.end();
		});
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	return { requests, auths, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}
