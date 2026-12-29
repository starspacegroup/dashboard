import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { moveSelection } from './listSelection';

describe('moveSelection', () => {
	it('always lands on a row, or on 0 when there are none', () => {
		fc.assert(
			fc.property(
				fc.nat(50),
				fc.constantFrom(1 as const, -1 as const),
				fc.nat(50),
				(index, step, length) => {
					const next = moveSelection(index, step, length);
					if (length === 0) expect(next).toBe(0);
					else {
						expect(Number.isInteger(next)).toBe(true);
						expect(next).toBeGreaterThanOrEqual(0);
						expect(next).toBeLessThan(length);
					}
				}
			)
		);
	});

	it('down then up returns to the same row', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 50 }), fc.nat(), (length, n) => {
				const index = n % length;
				expect(moveSelection(moveSelection(index, 1, length), -1, length)).toBe(index);
			})
		);
	});
});
