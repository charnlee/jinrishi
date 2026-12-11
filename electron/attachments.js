// 对话附件：图片按图片交给模型（模型要支持看图），文本类文件把内容附在消息后面。
import fs from 'node:fs';
import path from 'node:path';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT_BYTES = 256 * 1024;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const IMAGE_MIMES = new Set(Object.values(IMAGE_TYPES));

const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
/** 前 8KB 里没有 0 字节、能按 UTF-8 解开，就当作文本 */
function looksLikeText(buf) {
	const head = buf.subarray(0, 8192);
	if (head.includes(0)) return false;
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, Math.max(0, head.length - 4)));
		return true;
	} catch {
		return false;
	}
}

/** 从磁盘读一个文件，变成附件。返回 { kind, name, mimeType?, data?, text?, truncated? } */
export function readAttachment(file) {
	const name = path.basename(file);
	const stat = fs.statSync(file);
	if (!stat.isFile()) throw new Error(`${name} 不是文件`);
	const mime = IMAGE_TYPES[path.extname(file).toLowerCase()];
	if (mime) {
		if (stat.size > MAX_IMAGE_BYTES) throw new Error(`${name} 太大（${size(stat.size)}），图片最大 ${size(MAX_IMAGE_BYTES)}`);
		return { kind: 'image', name, mimeType: mime, data: fs.readFileSync(file).toString('base64'), size: stat.size };
	}
	const fd = fs.openSync(file, 'r');
	try {
		const buf = Buffer.alloc(Math.min(stat.size, MAX_TEXT_BYTES));
		fs.readSync(fd, buf, 0, buf.length, 0);
		if (!looksLikeText(buf)) throw new Error(`${name} 不是文本文件。目前支持图片（PNG、JPG、GIF、WebP）和文本类文件（如 .md、.txt、.csv、.json、代码）`);
		return { kind: 'file', name, text: buf.toString('utf8'), truncated: stat.size > MAX_TEXT_BYTES, size: stat.size };
	} finally {
		fs.closeSync(fd);
	}
}

/** 校验界面直接传来的附件（粘贴、拖入的图片） */
export function checkAttachment(a) {
	const name = String(a?.name || '附件').slice(0, 200);
	if (a?.kind === 'image') {
		if (!IMAGE_MIMES.has(a.mimeType)) throw new Error(`${name}：不支持的图片格式`);
		const data = String(a.data || '');
		if (!/^[A-Za-z0-9+/=]+$/.test(data)) throw new Error(`${name}：图片数据不完整`);
		if ((data.length * 3) / 4 > MAX_IMAGE_BYTES) throw new Error(`${name} 太大，图片最大 ${size(MAX_IMAGE_BYTES)}`);
		return { kind: 'image', name, mimeType: a.mimeType, data };
	}
	if (a?.kind === 'file') {
		const text = String(a.text ?? '');
		return { kind: 'file', name, text: text.slice(0, MAX_TEXT_BYTES), truncated: Boolean(a.truncated) || text.length > MAX_TEXT_BYTES };
	}
	throw new Error('无法识别的附件');
}

/** 把文本附件拼进消息；图片单独交给模型 */
export function composeMessage(text, attachments) {
	const files = attachments.filter((a) => a.kind === 'file');
	const images = attachments.filter((a) => a.kind === 'image').map((a) => ({ type: 'image', data: a.data, mimeType: a.mimeType }));
	const blocks = files.map((f) => `<附件 文件名="${f.name.replace(/"/g, "'")}"${f.truncated ? ' 说明="文件太长，只附上了开头部分"' : ''}>\n${f.text}\n</附件>`);
	const body = text.trim() || (attachments.length ? '请看附件。' : '');
	return { text: blocks.length ? `${body}\n\n${blocks.join('\n\n')}` : body, images };
}
