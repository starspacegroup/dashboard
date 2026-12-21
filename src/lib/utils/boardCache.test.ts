import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { readEntry, writeEntry, isFresh, FRESH_MS, MAX_AGE_MS, type BoardEntry } from './boardCache';
import type { SitePart } from './siteBoard';

const part = (id: string, ok = true): SitePart => ({
	kind: 'analytics',
	id,
	name: id,
	host: null,
	traffic: ok ? { measure: 'sessions', values: [1, 2, 3] } : null,
	state: ok ? 'ok' : 'loading'
});
const entry = (at: number, parts: SitePart[] = [part('a')]): BoardEntry => ({ at, sig: 's', parts });

describe('boardCache', () => {
	it('round-trips one window and keeps the others', () => {
		let raw = writeEntry(null, 7, entry(1000, [part('a')]));
		raw = writeEntry(raw, 30, entry(1000, [part('b')]));
		expect(readEntry(raw, 7, 2000)?.parts.map((p) => p.id)).toEqual(['a']);
		expect(readEntry(raw, 30, 2000)?.parts.map((p) => p.id)).toEqual(['b']);
		expect(readEntry(raw, 1, 2000)).toBeNull();
	});
	it('stores only parts that have numbers', () => {
		const raw = writeEntry(null, 7, entry(1000, [part('a'), part('b', false)]));
		expect(readEntry(raw, 7, 2000)?.parts.map((p) => p.id)).toEqual(['a']);
	});
	it('drops an entry that is too old or from the future', () => {
		const raw = writeEntry(null, 7, entry(1000));
		expect(readEntry(raw, 7, 1000 + MAX_AGE_MS + 1)).toBeNull();
		expect(readEntry(raw, 7, 1000 - 10 * 60_000)).toBeNull();
	});
	it('is fresh only inside the window and for the same connections', () => {
		const e = entry(1000);
		expect(isFresh(e, 's', 1000 + FRESH_MS - 1)).toBe(true);
		expect(isFresh(e, 's', 1000 + FRESH_MS)).toBe(false);
		expect(isFresh(e, 'other', 1001)).toBe(false);
		expect(isFresh(null, 's', 1001)).toBe(false);
	});
	it('never throws on garbage and never returns a malformed part', () => {
		fc.assert(
			fc.property(fc.string(), fc.integer({ min: 1, max: 90 }), (raw, d) => {
				const e = readEntry(raw, d, 5000);
				expect(e === null || e.parts.every((p) => typeof p.id === 'string')).toBe(true);
			})
		);
		fc.assert(
			fc.property(fc.jsonValue(), (v) => {
				const e = readEntry(JSON.stringify({ '7': v }), 7, 5000);
				expect(e === null || Array.isArray(e.parts)).toBe(true);
			})
		);
	});
	it('writeEntry survives a broken stored value', () => {
		fc.assert(
			fc.property(fc.string(), (raw) => {
				const out = writeEntry(raw, 7, entry(1000));
				expect(readEntry(out, 7, 2000)?.parts).toHaveLength(1);
			})
		);
	});
});
