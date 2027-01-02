/** How far down a sheet's grip must be pulled before letting go closes the sheet. */
export const DISMISS_DISTANCE = 100;

export interface SwipeToDismissOptions {
	/** How far the sheet is pulled down, in pixels; `null` once the finger is gone. */
	drag(offset: number | null): void;
	dismiss(): void;
}

/**
 * Swipe-down-to-close for a bottom sheet, as a Svelte action. Put it on the
 * sheet's grip (drag handle and header), never on anything that contains the
 * scrolling content: a finger swiping down there is scrolling back up.
 */
export function swipeToDismiss(node: EventTarget, options: SwipeToDismissOptions) {
	let startY: number | null = null;
	let offset = 0;

	const fingerY = (event: Event) => (event as TouchEvent).touches[0].clientY;

	function onStart(event: Event) {
		startY = fingerY(event);
		offset = 0;
		options.drag(0);
	}

	function onMove(event: Event) {
		if (startY === null) return;
		offset = Math.max(0, fingerY(event) - startY);
		options.drag(offset);
	}

	function finish(close: boolean) {
		if (startY === null) return;
		startY = null;
		options.drag(null);
		if (close) options.dismiss();
	}

	const onEnd = () => finish(offset > DISMISS_DISTANCE);
	// The browser took the touch away, so nobody let go on purpose.
	const onCancel = () => finish(false);

	const listeners = {
		touchstart: onStart,
		touchmove: onMove,
		touchend: onEnd,
		touchcancel: onCancel
	};
	for (const [type, listener] of Object.entries(listeners)) {
		node.addEventListener(type, listener, { passive: true });
	}

	return {
		update(next: SwipeToDismissOptions) {
			options = next;
		},
		destroy() {
			for (const [type, listener] of Object.entries(listeners)) {
				node.removeEventListener(type, listener);
			}
		}
	};
}
