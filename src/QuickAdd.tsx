import { useEffect, useRef, useState } from 'react';
import { api, errorText, type Settings } from './api';
import { IconPlus } from './icons';

/** 全局快捷键呼出的小窗：输入一行，回车加入今天的待办。 */
export function QuickAdd() {
	const [text, setText] = useState('');
	const [error, setError] = useState('');
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		const applyTheme = (s: Settings) => {
			document.documentElement.dataset.theme = s.theme;
		};
		api.init().then((init) => applyTheme(init.settings));
		// 小窗是隐藏后复用的，主窗口里切换主题时要跟着变
		const off = api.on<Settings>('settings:changed', applyTheme);
		const focus = () => ref.current?.focus();
		focus();
		window.addEventListener('focus', focus);
		return () => {
			off();
			window.removeEventListener('focus', focus);
		};
	}, []);
	return (
		<div className="quick">
			<span className="muted">
				<IconPlus />
			</span>
			<input
				ref={ref}
				value={text}
				aria-label="快速添加待办"
				aria-invalid={Boolean(error)}
				placeholder="记下一件事，回车添加到今天（Esc 关闭）"
				onChange={(e) => {
					setText(e.target.value);
					setError('');
				}}
				onKeyDown={async (e) => {
					if (e.key === 'Escape') {
						setText('');
						setError('');
						api.quickHide();
					} else if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && text.trim()) {
						try {
							await api.quickAdd(text);
							setText('');
						} catch (err) {
							setError(errorText(err));
						}
					}
				}}
			/>
			{error && (
				<span className="quick-error" role="alert" title={error}>
					没有添加：{error}
				</span>
			)}
		</div>
	);
}
