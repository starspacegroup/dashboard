/**
 * Touch hold-to-drag: a finger that stays put on a handle for `delay` ms picks
 * something up. A finger that lifts or wanders first does not.
 *
 * The finger's listeners go on when it lands, not when the drag starts: a lift
 * or a scroll during the hold has to be heard, or the timer starts a drag with
 * no finger on the screen.
 */
export interface HoldToDragOptions {
	delay: number;
	/** How far (px, either axis) the finger may wander and still be holding. */
	slop: number;
	start: (x: number, y: number) => void;
	move: (x: number, y: number) => void;
	drop: (x: number, y: number) => void;
}

export function holdToDrag(target: EventTarget, options: HoldToDragOptions) {
	let finger: number | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let dragging = false;
	let origin = { x: 0, y: 0 };
	let last = { x: 0, y: 0 };

	function ours(event: Event): Touch | undefined {
		return Array.from((event as TouchEvent).changedTouches).find((t) => t.identifier === finger);
	}

	function onMove(event: Event) {
		const touch = ours(event);
		if (!touch) return;
		last = { x: touch.clientX, y: touch.clientY };
		if (dragging) {
			event.preventDefault(); // no page scroll under a drag
			options.move(last.x, last.y);
		} else if (
			Math.abs(last.x - origin.x) > options.slop ||
			Math.abs(last.y - origin.y) > options.slop
		) {
			cancel();
		}
	}

	function onEnd(event: Event) {
		if (!ours(event)) return;
		// Also stops the browser's imitation mouse events, which would start a
		// second, mouse-driven drag after a tap.
		event.preventDefault();
		const wasDragging = dragging;
		cancel();
		if (wasDragging) options.drop(last.x, last.y);
	}

	/** Forget the finger. Nothing is dropped. */
	function cancel() {
		if (timer !== null) clearTimeout(timer);
		timer = null;
		finger = null;
		dragging = false;
		target.removeEventListener('touchmove', onMove);
		target.removeEventListener('touchend', onEnd);
		target.removeEventListener('touchcancel', onEnd);
	}

	/** Call from the handle's `touchstart`. A second finger is ignored. */
	function begin(touch: Pick<Touch, 'identifier' | 'clientX' | 'clientY'>) {
		if (finger !== null) return;
		finger = touch.identifier;
		origin = last = { x: touch.clientX, y: touch.clientY };
		target.addEventListener('touchmove', onMove, { passive: false });
		target.addEventListener('touchend', onEnd);
		target.addEventListener('touchcancel', onEnd);
		timer = setTimeout(() => {
			timer = null;
			dragging = true;
			options.start(last.x, last.y);
		}, options.delay);
	}

	return { begin, cancel };
}
