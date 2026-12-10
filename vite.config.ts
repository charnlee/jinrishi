import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 界面用 Vite 构建；Electron 主进程（electron/）是原生 ESM，不经过打包。
export default defineConfig({
	base: './',
	plugins: [
		react(),
		{
			// 开发服务器需要注入内联脚本做热更新，所以只在正式构建里保留严格的 CSP。
			name: 'toduo-dev-csp',
			apply: 'serve',
			transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, ''),
		},
	],
	build: { outDir: 'dist', emptyOutDir: true },
	server: { port: 5183, strictPort: true },
});
