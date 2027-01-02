import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DISMISS_DISTANCE, swipeToDismiss } from './swipeToDismiss';

function setup() {
	const node = new EventTarget();
	const offsets: (number | null)[] = [];
	let dismissed = 0;
	const action = swipeToDismiss(node, {
		drag: (offset) => offsets.push(offset),
		dismiss: () => dismissed++
	});
	const fire = (type: string, y?: number) =>
		node.dispatchEvent(
			Object.assign(new Event(type), { touches: y === undefined ? [] : [{ clientY: y }] })
		);
	return { action, fire, offsets, dismissed: () => dismissed };
}

const y = fc.integer({ min: -2000, max: 2000 });
const path = fc.array(y, { maxLength: 20 });

describe('swipeToDismiss', () => {
	it('closes only when the finger lets go far enough below where it landed', () => {
		fc.assert(
			fc.property(y, path, (start, moves) => {
				const { fire, dismissed, offsets } = setup();
				fire('touchstart', start);
				moves.forEach((move) => fire('touchmove', move));
				fire('touchend');
				const last = moves.length ? moves[moves.length - 1] : start;
				expect(dismissed()).toBe(last - start > DISMISS_DISTANCE ? 1 : 0);
				expect(offsets.every((offset) => offset === null || offset >= 0)).toBe(true);
				expect(offsets[offsets.length - 1]).toBeNull();
			})
		);
	});

	it('never closes on a touch the browser took away', () => {
		fc.assert(
			fc.property(y, path, (start, moves) => {
				const { fire, dismissed } = setup();
				fire('touchstart', start);
				moves.forEach((move) => fire('touchmove', move));
				fire('touchcancel');
				fire('touchend');
				expect(dismissed()).toBe(0);
			})
		);
	});

	it('ignores a finger that did not land on the grip, and stops listening when destroyed', () => {
		const { action, fire, offsets, dismissed } = setup();
		fire('touchmove', 500);
		fire('touchend');
		action.destroy();
		fire('touchstart', 0);
		fire('touchmove', 500);
		fire('touchend');
		expect(offsets).toEqual([]);
		expect(dismissed()).toBe(0);
	});
});

describe.each([
	'SettingsModal',
	'WeatherWidgetSettings',
	'CloudflareWidgetSettings',
	'NebulaKitWidgetSettings'
])('%s', (name) => {
	const source = readFileSync(`src/lib/components/${name}.svelte`, 'utf8');

	it('takes the swipe on its grip, not over the scrolling content', () => {
		expect(source).not.toMatch(/on:touch/);
		const grip = source.indexOf('class="sheet-grip"');
		expect(grip).toBeGreaterThan(-1);
		expect(source.slice(grip, grip + 200)).toContain('use:swipeToDismiss');
		expect(grip).toBeLessThan(source.indexOf('class="modal-content"'));
	});
});
