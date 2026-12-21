// 安装命令行工具 jrs：在 ~/.local/bin 下放一个小脚本，用应用自带的 Electron 以 Node 模式运行 electron/cli.js。
// 不需要管理员密码；应用换了位置或升级后，启动时会自动把脚本里的路径更新过来。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CLI_NAME = 'jrs';
const MARK = '# jinrishi-cli';

export const defaultBinDir = () => process.env.JINRISHI_CLI_DIR || path.join(os.homedir(), '.local', 'bin');
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** 脚本内容。userDir 只在应用用了自定义数据目录（测试、开发）时写进去 */
export function wrapperText({ exe, cli, userDir = '' }) {
	return `#!/bin/sh
${MARK}
# 今日事命令行。由今日事「设置 › 命令行工具」安装；应用换了位置后，打开一次今日事会自动更新这里的路径。
APP=${quote(exe)}
if [ ! -x "$APP" ]; then
	echo "jrs：找不到今日事（$APP）。请打开今日事，在「设置 › 命令行工具」里重新安装。" >&2
	exit 1
fi
${userDir ? `export JINRISHI_USER_DIR=${quote(userDir)}\n` : ''}ELECTRON_RUN_AS_NODE=1 exec "$APP" ${quote(cli)} "$@"
`;
}

const read = (file) => {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return null;
	}
};

export function cliStatus(opts) {
	const dir = opts.dir || defaultBinDir();
	const file = path.join(dir, CLI_NAME);
	const text = read(file);
	const home = os.homedir();
	const short = (p) => (p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);
	return { file, dir, shownFile: short(file), shownDir: short(dir), installed: text !== null && text.includes(MARK), foreign: text !== null && !text.includes(MARK), current: text === wrapperText(opts) };
}

export function installCli(opts) {
	const s = cliStatus(opts);
	if (s.foreign) throw new Error(`${s.file} 已经有一个别的程序，没有覆盖。可以先把它改名或删掉再安装`);
	fs.mkdirSync(s.dir, { recursive: true });
	const tmp = `${s.file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, wrapperText(opts), { mode: 0o755 });
	fs.renameSync(tmp, s.file);
	return cliStatus(opts);
}

export function uninstallCli(opts) {
	const s = cliStatus(opts);
	if (s.installed) fs.rmSync(s.file, { force: true });
	return cliStatus(opts);
}

/** 已经装过、但路径过时了（应用换了位置、升级）：静默更新。没装过的不动 */
export function refreshCli(opts) {
	const s = cliStatus(opts);
	if (s.installed && !s.current) installCli(opts);
}

/**
 * 在用户的终端环境里能不能直接敲 jrs：用登录 shell 读一下 PATH（图形应用自己的 PATH 不准）。
 * 读不到时返回 null，界面上就不下结论。
 */
export function dirInShellPath(dir) {
	const shell = process.env.SHELL || '/bin/zsh';
	return new Promise((resolve) => {
		execFile(shell, ['-ilc', `printf '__JRS__%s__JRS__' "$PATH"`], { timeout: 5000, env: { ...process.env, TERM: 'dumb' } }, (err, stdout) => {
			const m = String(stdout || '').match(/__JRS__(.*?)__JRS__/s);
			if (!m) return resolve(null);
			const home = os.homedir();
			resolve(m[1].split(':').some((p) => path.resolve(p.replace(/^~(?=$|\/)/, home)) === path.resolve(dir)));
		});
	});
}
