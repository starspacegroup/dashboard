import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
	MAX_STATS,
	analyticsStats,
	cloudflareStats,
	compactBytes,
	compactNumber,
	nebulakitStats,
	analyticsSeries,
	cloudflareSeries,
	nebulakitSeries,
	sparkPath,
	percentOf
} from './statsDigest';

const anyNumber = fc.oneof(fc.double({ noNaN: false }), fc.integer(), fc.constant(Infinity), fc.constant(-Infinity));
const clean = (s: string) => !/NaN|Infinity|undefined/.test(s);

describe('formatters', () => {
	it('abbreviates', () => {
		expect(compactNumber(999)).toBe('999');
		expect(compactNumber(1500)).toBe('1.5k');
		expect(compactNumber(2_500_000)).toBe('2.50M');
		expect(compactBytes(1500)).toBe('1.5 KB');
	});
	it('never prints NaN or Infinity', () => {
		fc.assert(
			fc.property(anyNumber, (n) => {
				expect(clean(compactNumber(n))).toBe(true);
				expect(clean(compactBytes(n))).toBe(true);
			})
		);
	});
	it('percentOf stays in range for sane input and is 0 with no whole', () => {
		expect(percentOf(5, 0)).toBe(0);
		fc.assert(
			fc.property(fc.nat(1e6), fc.integer({ min: 1, max: 1e6 }), (a, b) => {
				const p = percentOf(Math.min(a, b), b);
				expect(p).toBeGreaterThanOrEqual(0);
				expect(p).toBeLessThanOrEqual(100);
			})
		);
	});
});

describe('analyticsStats', () => {
	it('puts sessions and users first, formats ratios and caps the list', () => {
		const s = analyticsStats(
			{ bounceRate: 0.42, sessions: 1800, totalUsers: 900, newUsers: 5, screenPageViews: 4000 },
			['bounceRate', 'newUsers', 'totalUsers', 'sessions', 'screenPageViews'],
			3
		);
		expect(s.map((x) => x.label)).toEqual(['Online now', 'Sessions', 'Users', 'Page views']);
		expect(s.length).toBeLessThanOrEqual(MAX_STATS);
		expect(analyticsStats({ bounceRate: 0.425 }, ['bounceRate'], 0)[0].value).toBe('42.5%');
	});
	it('ignores unknown or missing metrics and handles no data', () => {
		expect(analyticsStats(null, undefined, null)).toEqual([]);
		expect(analyticsStats({ sessions: 1 }, ['sessions', 'bogus'], undefined)).toHaveLength(1);
	});
	it('is always clean and capped', () => {
		fc.assert(
			fc.property(fc.dictionary(fc.constantFrom('sessions', 'totalUsers', 'bounceRate', 'averageSessionDuration', 'x'), anyNumber), (totals) => {
				const s = analyticsStats(totals, Object.keys(totals), 2);
				expect(s.length).toBeLessThanOrEqual(MAX_STATS);
				for (const x of s) expect(clean(x.value)).toBe(true);
			})
		);
	});
});

describe('cloudflareStats', () => {
	it('summarises totals', () => {
		const s = cloudflareStats({ totals: { requests: 2000, bytes: 3e9, threats: 4, cachedRequests: 500 } });
		expect(s.map((x) => x.value)).toEqual(['2.0k', '3.00 GB', '25%', '4']);
	});
	it('is empty without totals', () => {
		expect(cloudflareStats(null)).toEqual([]);
		expect(cloudflareStats({})).toEqual([]);
	});
});

describe('nebulakitStats', () => {
	const traffic = {
		daily: [
			{ views: 100, signedIn: 25 },
			{ views: 100, signedIn: 25 }
		],
		hourly: [{ views: 7, signedIn: 7 }]
	};
	it('uses hourly rows for a 1-day window, daily otherwise', () => {
		expect(nebulakitStats({ traffic }, 7)[0].value).toBe('200');
		expect(nebulakitStats({ traffic }, 1)[0].value).toBe('7');
		expect(nebulakitStats({ traffic }, 7)[1].value).toBe('25%');
	});
	it('marks plan use by how close it is to the limit', () => {
		const tone = (p: number, x = false) =>
			nebulakitStats({ usage: { projection: { percentUsed: p, willExhaustToday: x } } }, 7)[0].tone;
		expect(tone(10)).toBe('ok');
		expect(tone(75)).toBe('warn');
		expect(tone(95)).toBe('crit');
		expect(tone(10, true)).toBe('crit');
	});
	it('handles a site with nothing yet', () => {
		expect(nebulakitStats(null, 7)).toEqual([]);
		expect(nebulakitStats({ stats: null, traffic: null, usage: null }, 7)).toEqual([]);
	});
});

describe('series and sparkPath', () => {
	it('picks sessions first, then the first known metric', () => {
		const rows = [{ date: 'a', sessions: 1, totalUsers: 5 }, { date: 'b', sessions: 3, totalUsers: 6 }];
		expect(analyticsSeries(rows, ['totalUsers', 'sessions'])?.values).toEqual([1, 3]);
		expect(analyticsSeries(rows, ['totalUsers'])?.label).toBe('Users');
		expect(analyticsSeries([], ['sessions'])).toBeNull();
		expect(analyticsSeries(rows, ['bogus'])).toBeNull();
	});
	it('reads the other two sources', () => {
		expect(cloudflareSeries({ series: [{ requests: 4 }, { requests: 9 }] })?.values).toEqual([4, 9]);
		expect(cloudflareSeries(null)).toBeNull();
		const traffic = { daily: [{ views: 2, signedIn: 0 }], hourly: [{ views: 1, signedIn: 0 }, { views: 5, signedIn: 0 }] };
		expect(nebulakitSeries({ traffic }, 1)?.values).toEqual([1, 5]);
		expect(nebulakitSeries({ traffic: { daily: [], hourly: [] } }, 7)).toBeNull();
	});
	it('needs two points and handles a flat line', () => {
		expect(sparkPath([5], 100, 20)).toBeNull();
		const flat = sparkPath([3, 3, 3], 100, 20)!;
		expect(flat.line).not.toMatch(/NaN/);
	});
	it('keeps every point inside the box, whatever the numbers', () => {
		fc.assert(
			fc.property(fc.array(anyNumber, { minLength: 2, maxLength: 60 }), (vals) => {
				const p = sparkPath(vals, 120, 30);
				expect(p).not.toBeNull();
				expect(clean(p!.line + p!.area)).toBe(true);
				expect(p!.last.y).toBeGreaterThanOrEqual(0);
				expect(p!.last.y).toBeLessThanOrEqual(30);
				expect(p!.last.x).toBeLessThanOrEqual(120);
			})
		);
	});
});
