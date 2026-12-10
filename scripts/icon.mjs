// 把 build/icon.svg 渲染成 build/icon.png（1024×1024，透明底）。打包时 electron-builder 会据此生成各平台图标。
// 用法：npm run icon
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../build');
app.dock?.hide();
app.whenReady().then(async () => {
	const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
	const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
	await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0;background:transparent;overflow:hidden">${svg}</body>`)}`);
	await new Promise((r) => setTimeout(r, 300));
	const image = (await win.webContents.capturePage()).resize({ width: 1024, height: 1024, quality: 'best' });
	fs.writeFileSync(path.join(dir, 'icon.png'), image.toPNG());
	console.log('已生成 build/icon.png', image.getSize());
	app.exit(0);
});
