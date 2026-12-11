// electron-builder 只支持到 ULFO（lzfse）。打完包后用 hdiutil 把 DMG 转成 ULMO（lzma），
// 体积能再小两成左右；ULMO 需要 macOS 10.15+，而 Electron 本身要求 macOS 12+，没有兼容问题。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') process.exit(0);
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dir = path.resolve(fileURLToPath(new URL('..', import.meta.url)), pkg.build.directories.output);
for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.dmg') && f.includes(`-${pkg.version}-`))) {
	const file = path.join(dir, name);
	const tmp = `${file}.ulmo.dmg`;
	fs.rmSync(tmp, { force: true });
	const before = fs.statSync(file).size;
	execFileSync('hdiutil', ['convert', file, '-format', 'ULMO', '-o', tmp, '-quiet']);
	fs.renameSync(tmp, file);
	// 原来的 blockmap 是按旧文件算的，已经对不上了；应用没有用自动更新，直接删掉
	fs.rmSync(`${file}.blockmap`, { force: true });
	console.log(`${name}: ${(before / 1e6).toFixed(1)} MB → ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
}
