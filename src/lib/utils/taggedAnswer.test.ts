import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { accept, shown, type Tagged } from './taggedAnswer';

const key = fc.constantFrom('bitcoin:usd', 'ethereum:usd', 'bitcoin:eur');
/** Either the user picks something, or an answer for some earlier pick lands. */
const event = fc.oneof(
	key.map((k) => ({ select: k })),
	key.map((k) => ({ answer: k }))
);

describe('tagged answers', () => {
	it('never shows another selection, and a late answer never hides a good one', () => {
		fc.assert(
			fc.property(key, fc.array(event), (first, events) => {
				let selected = first;
				let held: Tagged<string> | null = null;
				for (const e of events) {
					const before = shown(held, selected);
					if ('select' in e) {
						selected = e.select;
					} else {
						held = accept(held, selected, { key: e.answer, value: e.answer });
						if (e.answer === selected) expect(shown(held, selected)).toBe(selected);
						else expect(shown(held, selected)).toBe(before);
					}
					expect([null, selected]).toContain(shown(held, selected));
				}
			})
		);
	});
});
