import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { latestOnly } from './latestOnly';

describe('latestOnly', () => {
	it('lets only the newest request write, in whatever order the answers land', () => {
		const order = fc
			.integer({ min: 1, max: 8 })
			.chain((n) =>
				fc.shuffledSubarray([...Array(n).keys()], { minLength: n, maxLength: n })
			);
		fc.assert(
			fc.property(order, (landing) => {
				const start = latestOnly();
				const current = landing.map(() => start());
				const written: number[] = [];
				for (const i of landing) if (current[i]()) written.push(i);
				expect(written).toEqual([landing.length - 1]);
			})
		);
	});

	it('keeps separate counts for separate requests', () => {
		const report = latestOnly();
		const list = latestOnly();
		const first = report();
		list();
		expect(first()).toBe(true);
	});
});
