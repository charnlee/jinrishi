// 订阅账号登录（ChatGPT、GitHub Copilot 等）拿到的凭据：和 API Key 一样加密后保存。
// 实现 pi 的 CredentialStore 接口，交给 ModelRuntime；pi 负责登录流程和到期刷新，这里只负责存取。
import fs from 'node:fs';

export class SecureCredentialStore {
	/**
	 * @param {string} file 保存位置（仅本人可读）
	 * @param {{ encode: (text: string) => { enc: boolean, value: string }, decode: (entry: any) => string, write: (file: string, text: string) => void }} codec
	 */
	constructor(file, codec) {
		this.file = file;
		this.codec = codec;
		this.queue = Promise.resolve(); // 所有写入排队执行，避免同时刷新令牌时互相覆盖
	}
	readAll() {
		let json = {};
		try {
			json = JSON.parse(fs.readFileSync(this.file, 'utf8'));
		} catch {}
		const out = {};
		for (const [id, entry] of Object.entries(json && typeof json === 'object' ? json : {})) {
			try {
				const text = this.codec.decode(entry);
				if (text) out[id] = JSON.parse(text);
			} catch {} // 解不开的条目当作没有登录
		}
		return out;
	}
	writeAll(all) {
		const json = Object.fromEntries(Object.entries(all).map(([id, cred]) => [id, this.codec.encode(JSON.stringify(cred))]));
		this.codec.write(this.file, JSON.stringify(json, null, 2));
	}
	async read(providerId) {
		return this.readAll()[providerId];
	}
	async list() {
		return Object.entries(this.readAll()).map(([providerId, cred]) => ({ providerId, type: cred.type }));
	}
	modify(providerId, fn) {
		const run = this.queue.then(async () => {
			const all = this.readAll();
			const next = await fn(all[providerId]);
			if (next === undefined) return all[providerId];
			all[providerId] = next;
			this.writeAll(all);
			return next;
		});
		this.queue = run.catch(() => {});
		return run;
	}
	delete(providerId) {
		const run = this.queue.then(() => {
			const all = this.readAll();
			if (!(providerId in all)) return;
			this.writeAll(Object.fromEntries(Object.entries(all).filter(([id]) => id !== providerId)));
		});
		this.queue = run.catch(() => {});
		return run;
	}
}
