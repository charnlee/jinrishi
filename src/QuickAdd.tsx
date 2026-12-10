import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { IconPlus } from './icons';

/** 全局快捷键呼出的小窗：输入一行，回车加入今天的待办。 */
export function QuickAdd() {
	const [text, setText] = useState('');
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		api.init().then((init) => {
			document.documentElement.dataset.theme = init.settings.theme;
		});
		const focus = () => ref.current?.focus();
		focus();
		window.addEventListener('focus', focus);
		return () => window.removeEventListener('focus', focus);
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
				placeholder="记下一件事，回车添加到今天（Esc 关闭）"
				onChange={(e) => setText(e.target.value)}
				onKeyDown={async (e) => {
					if (e.key === 'Escape') {
						setText('');
						api.quickHide();
					} else if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && text.trim()) {
						await api.quickAdd(text);
						setText('');
					}
				}}
			/>
		</div>
	);
}
