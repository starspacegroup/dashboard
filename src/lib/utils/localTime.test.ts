import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dayInZone, fromWallClock, parseZone, sameClock, sumByDay } from './localTime';

const zones = fc.constantFrom('UTC', 'America/Phoenix', 'America/New_York', 'Asia/Kolkata', 'Pacific/Auckland', 'Australia/Lord_Howe');
const instant = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 0, 1) });

describe('localTime', () => {
	it('puts a UTC evening on the local day', () => {
		const at = Date.UTC(2026, 11, 23, 3);
		expect(dayInZone(at, 'America/Phoenix')).toBe('2026-12-22');
		expect(dayInZone(at, 'UTC')).toBe('2026-12-23');
	});

	it('reads a wall clock back to its instant', () => {
		expect(fromWallClock(Date.UTC(2026, 11, 22, 20), 'America/Phoenix')).toBe(Date.UTC(2026, 11, 23, 3));
	});

	it('round-trips wall clocks outside a clock change', () => {
		fc.assert(
			fc.property(instant, zones, (ms, zone) => {
				const day = dayInZone(ms, zone);
				const noon = fromWallClock(Date.parse(`${day}T12:00:00Z`), zone);
				expect(dayInZone(noon, zone)).toBe(day);
			})
		);
	});

	it('loses and duplicates nothing when summing into days', () => {
		fc.assert(
			fc.property(fc.array(fc.record({ at: instant, n: fc.nat(1000) })), zones, (rows, zone) => {
				const out = sumByDay(
					rows.map((r) => ({ at: r.at, counts: { n: r.n } })),
					zone
				);
				expect(out.reduce((a, d) => a + d.counts.n, 0)).toBe(rows.reduce((a, r) => a + r.n, 0));
				expect(new Set(out.map((d) => d.date)).size).toBe(out.length);
			})
		);
	});

	it('knows which zones share a clock', () => {
		expect(sameClock('America/Phoenix', 'America/Phoenix')).toBe(true);
		expect(sameClock('America/Phoenix', 'America/Denver')).toBe(false);
		expect(sameClock('UTC', 'Etc/UTC')).toBe(true);
	});

	it('refuses input that is not a zone', () => {
		for (const bad of [null, 5, '', 'Mars/Base', '+05:00', 'a b', 'x'.repeat(80)]) expect(parseZone(bad)).toBe(null);
		expect(parseZone('America/Phoenix')).toBe('America/Phoenix');
	});
});
