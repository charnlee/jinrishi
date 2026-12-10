import { flushSync } from 'react-dom';

/** 用 View Transitions 包住一次状态更新：位置变了的元素会平滑移动，新增和消失的元素淡入淡出。 */
export function transition(update: () => void) {
	type Transition = { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };
	const doc = document as Document & { startViewTransition?: (callback: () => void) => Transition };
	if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
	const t = doc.startViewTransition(() => flushSync(update));
	// 连续触发时，前一次过渡会被新的打断并抛出 AbortError，属于正常情况。
	for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => {});
}
