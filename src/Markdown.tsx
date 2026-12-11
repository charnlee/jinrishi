import { useState, type ReactNode } from 'react';

// 轻量 Markdown 渲染：标题、段落、嵌套列表、任务列表、引用、分隔线、代码块、表格，
// 以及加粗、斜体、删除线、行内代码、链接。
// 直接生成 React 节点，不经过 innerHTML，模型输出里的 HTML 只会被当作文字显示。
// 流式输出时文本可能不完整（例如代码块还没闭合），解析要能容忍。

// 最后一项是待办编号「#5」：模型偶尔会写出来，显示成淡色小标签，免得看着像没渲染的 Markdown 符号
const INLINE = /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__(?!\w)|~~(.+?)~~|\*([^*\s](?:[^*]*[^*\s])?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"'，。；、）)\]]+)|(?<![\w#&])#(\d{1,4})(?![\w.])/g;

function inline(text: string): ReactNode[] {
	const out: ReactNode[] = [];
	let last = 0;
	let key = 0;
	for (const m of text.matchAll(INLINE)) {
		if (m.index > last) out.push(text.slice(last, m.index));
		const k = key++;
		if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
		else if (m[3] !== undefined || m[4] !== undefined) out.push(<strong key={k}>{inline(m[3] ?? m[4])}</strong>);
		else if (m[5] !== undefined) out.push(<del key={k}>{inline(m[5])}</del>);
		else if (m[6] !== undefined) out.push(<em key={k}>{inline(m[6])}</em>);
		else if (m[10] !== undefined)
			out.push(
				<span key={k} className="todo-ref" title={`待办编号 ${m[10]}`}>
					#{m[10]}
				</span>,
			);
		else {
			const href = m[8] ?? m[9];
			out.push(
				<a key={k} href={href} target="_blank" rel="noreferrer">
					{m[7] !== undefined ? inline(m[7]) : href}
				</a>,
			);
		}
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

function lines(parts: string[]): ReactNode[] {
	return parts.flatMap((part, i) => (i ? [<br key={`br${i}`} />, ...inline(part)] : inline(part)));
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
	const [copied, setCopied] = useState(false);
	const copy = async () => {
		await navigator.clipboard.writeText(code);
		setCopied(true);
		setTimeout(() => setCopied(false), 1500);
	};
	return (
		<div className="code">
			<div className="code-head">
				<span>{lang || '代码'}</span>
				<button onClick={copy}>{copied ? '已复制' : '复制'}</button>
			</div>
			<pre>
				<code>{code}</code>
			</pre>
		</div>
	);
}

type Item = { indent: number; ordered: boolean; start: number; checked: boolean | null; text: string[] };

const LIST = /^(\s*)(?:([-*+])\s+|(\d+)(?:[.)]\s+|、\s*))(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line: string) =>
	line
		.trim()
		.replace(/^\||\|$/g, '')
		.split('|')
		.map((c) => c.trim());

function renderList(items: Item[], key: number): ReactNode {
	const base = Math.min(...items.map((i) => i.indent));
	const groups: { item: Item; children: Item[] }[] = [];
	for (const item of items) {
		if (item.indent <= base || groups.length === 0) groups.push({ item, children: [] });
		else groups[groups.length - 1].children.push(item);
	}
	const first = groups[0].item;
	const body = groups.map(({ item, children }, i) => (
		<li key={i} className={item.checked === null ? undefined : 'task'}>
			{item.checked !== null && <span className={`task-box${item.checked ? ' on' : ''}`} aria-hidden="true" />}
			{lines(item.text)}
			{children.length > 0 && renderList(children, 0)}
		</li>
	));
	return first.ordered ? (
		<ol key={key} start={first.start}>
			{body}
		</ol>
	) : (
		<ul key={key}>{body}</ul>
	);
}

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
	const src = text.replace(/\r\n?/g, '\n').split('\n');
	const blocks: ReactNode[] = [];
	let para: string[] = [];
	const flushPara = () => {
		if (para.length) blocks.push(<p key={blocks.length}>{lines(para)}</p>);
		para = [];
	};
	let i = 0;
	while (i < src.length) {
		const raw = src[i];
		const line = raw.trimEnd();

		const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
		if (fence) {
			flushPara();
			const body: string[] = [];
			i++;
			while (i < src.length && !src[i].trim().startsWith(fence[1])) body.push(src[i++]);
			i++;
			blocks.push(<CodeBlock key={blocks.length} lang={fence[2]} code={body.join('\n')} />);
			continue;
		}
		if (!line.trim()) {
			flushPara();
			i++;
			continue;
		}
		// 标题：允许前面有 1～3 个空格；5、6 级按 4 级显示；「##标题」这种 # 后没空格的也认（单个 # 不认，免得把「#团队」当成标题）
		const heading = line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*#*$/) || line.match(/^ {0,3}(#{2,6})([^\s#\d].*?)\s*#*$/);
		if (heading && heading[2].trim()) {
			flushPara();
			const Tag = (['h1', 'h2', 'h3', 'h4'] as const)[Math.min(heading[1].length, 4) - 1];
			blocks.push(<Tag key={blocks.length}>{inline(heading[2])}</Tag>);
			i++;
			continue;
		}
		if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
			flushPara();
			blocks.push(<hr key={blocks.length} />);
			i++;
			continue;
		}
		if (/^\s*>/.test(line)) {
			flushPara();
			const body: string[] = [];
			while (i < src.length && /^\s*>/.test(src[i])) body.push(src[i++].replace(/^\s*>\s?/, ''));
			blocks.push(
				<blockquote key={blocks.length}>
					<Markdown text={body.join('\n')} />
				</blockquote>,
			);
			continue;
		}
		if (line.includes('|') && i + 1 < src.length && TABLE_SEP.test(src[i + 1])) {
			flushPara();
			const head = cells(line);
			const rows: string[][] = [];
			i += 2;
			while (i < src.length && src[i].includes('|') && src[i].trim()) rows.push(cells(src[i++]));
			blocks.push(
				<div key={blocks.length} className="table-wrap">
					<table>
						<thead>
							<tr>
								{head.map((c, n) => (
									<th key={n}>{inline(c)}</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((row, r) => (
								<tr key={r}>
									{head.map((_, n) => (
										<td key={n}>{inline(row[n] ?? '')}</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>,
			);
			continue;
		}
		if (LIST.test(line)) {
			flushPara();
			const items: Item[] = [];
			while (i < src.length) {
				const cur = src[i];
				const m = cur.match(LIST);
				// 同一层级里从「- 」换成「1. 」（或反过来）就是另一个列表，不能并进来把编号变成圆点
				if (m && items.length && m[1].replace(/\t/g, '  ').length <= items[0].indent && (m[3] !== undefined) !== items[0].ordered) break;
				if (m) {
					const task = m[4].match(/^\[([ xX])\]\s+(.*)$/);
					items.push({ indent: m[1].replace(/\t/g, '  ').length, ordered: m[3] !== undefined, start: Number(m[3] ?? 1), checked: task ? task[1] !== ' ' : null, text: [task ? task[2] : m[4]] });
				} else if (cur.trim() && /^\s+\S/.test(cur)) items[items.length - 1].text.push(cur.trim());
				else if (!cur.trim() && i + 1 < src.length && LIST.test(src[i + 1])) {
					// 列表项之间的空行
				} else break;
				i++;
			}
			blocks.push(renderList(items, blocks.length));
			continue;
		}
		para.push(line.trim());
		i++;
	}
	flushPara();
	return <div className={`md selectable ${className}`}>{blocks}</div>;
}
