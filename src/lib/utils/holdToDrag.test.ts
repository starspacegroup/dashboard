import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdToDrag } from './holdToDrag';

const DELAY = 300;

function setup() {
	const target = new EventTarget();
	const log: string[] = [];
	const hold = holdToDrag(target, {
		delay: DELAY,
		slop: 10,
		start: () => log.push('start'),
		move: () => log.push('move'),
		drop: () => log.push('drop')
	});
	const fire = (type: string, identifier: number, x = 0, y = 0) => {
		const event = Object.assign(new Event(type, { cancelable: true }), {
			changedTouches: [{ identifier, clientX: x, clientY: y }]
		});
		target.dispatchEvent(event);
		return event;
	};
	const down = (identifier: number) => hold.begin({ identifier, clientX: 0, clientY: 0 });
	return { hold, log, fire, down };
}

describe('holdToDrag', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('never starts a drag for a finger that lifted early (a tap)', () => {
		const { log, fire, down } = setup();
		down(1);
		vi.advanceTimersByTime(DELAY - 1);
		const lift = fire('touchend', 1);
		vi.advanceTimersByTime(DELAY * 2);
		expect(log).toEqual([]);
		expect(lift.defaultPrevented).toBe(true);
	});

	it('never starts a drag for a finger that scrolled away', () => {
		const { log, fire, down } = setup();
		down(1);
		const move = fire('touchmove', 1, 0, 40);
		vi.advanceTimersByTime(DELAY * 2);
		expect(log).toEqual([]);
		expect(move.defaultPrevented).toBe(false); // the page still scrolls
	});

	it('picks up after the hold, follows the finger and drops on lift', () => {
		const { log, fire, down } = setup();
		down(1);
		vi.advanceTimersByTime(DELAY);
		expect(fire('touchmove', 1, 0, 40).defaultPrevented).toBe(true);
		fire('touchend', 1);
		fire('touchmove', 1, 0, 80);
		expect(log).toEqual(['start', 'move', 'drop']);
	});

	it('any gesture: a drag never outlives the finger that started it', () => {
		const step = fc.oneof(
			fc.record({ kind: fc.constant('down'), id: fc.integer({ min: 0, max: 2 }) }),
			fc.record({
				kind: fc.constantFrom('touchend', 'touchcancel'),
				id: fc.integer({ min: 0, max: 2 })
			}),
			fc.record({
				kind: fc.constant('touchmove'),
				id: fc.integer({ min: 0, max: 2 }),
				y: fc.integer({ min: -50, max: 50 })
			}),
			fc.record({ kind: fc.constant('wait'), ms: fc.integer({ min: 0, max: 500 }) })
		);
		fc.assert(
			fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
				const { hold, log, fire, down } = setup();
				let held: number | null = null;
				for (const s of steps) {
					if (s.kind === 'wait') vi.advanceTimersByTime((s as { ms: number }).ms);
					else {
						const { id, y } = s as { id: number; y?: number };
						if (s.kind === 'down') {
							down(id);
							held ??= id;
						} else {
							fire(s.kind, id, 0, y);
							const wandered = s.kind === 'touchmove' && Math.abs(y ?? 0) > 10;
							const dragging = log.lastIndexOf('start') > log.lastIndexOf('drop');
							if (id === held && (s.kind !== 'touchmove' || (wandered && !dragging))) held = null;
						}
					}
					const dragging = log.lastIndexOf('start') > log.lastIndexOf('drop');
					if (held === null) expect(dragging).toBe(false);
				}
				hold.cancel();
				const before = log.length;
				vi.advanceTimersByTime(DELAY * 2);
				expect(log.length).toBe(before);
			})
		);
	});
});
