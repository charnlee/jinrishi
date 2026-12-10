import { flushSync } from 'react-dom';

/** 用 View Transitions 包住一次状态更新：用于整页切换（换日期、换标签、开设置）的淡入淡出。
 *  列表里的移动、增删、折叠交给 Motion 做，不走这里。 */
export function transition(update: () => void) {
	type Transition = { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };
	const doc = document as Document & { startViewTransition?: (callback: () => void) => Transition };
	if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
	const t = doc.startViewTransition(() => flushSync(update));
	// 连续触发时，前一次过渡会被新的打断并抛出 AbortError，属于正常情况。
	for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => {});
}

/** 位置移动用的弹簧：快速到位、几乎不回弹。 */
export const SPRING = { type: 'spring', stiffness: 520, damping: 42, mass: 0.9 } as const;
/** 展开、收起、出现、消失用的缓动。 */
export const EASE = { duration: 0.22, ease: [0.22, 1, 0.36, 1] } as const;

/** 高度从 0 展开 / 收回 0；动画期间裁掉溢出，结束后恢复，免得挡住拖动手柄和焦点框。 */
export const collapse = {
	initial: { height: 0, opacity: 0, overflow: 'hidden' },
	animate: { height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } },
	exit: { height: 0, opacity: 0, overflow: 'hidden' },
} as const;
