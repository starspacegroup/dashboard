import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
	isoDay,
	shiftDay,
	spliceSeries,
	tailDays,
	streamHosts,
	factsOf,
	fillDays,
	trimDays,
	formatBytes,
	nebulakitTops,
	sourceBlocks,
	type TrafficSeries,
	analyticsTraffic,
	barShare,
	cloudflareTraffic,
	compactNumber,
	formatChange,
	hostInName,
	hostOf,
	maxByMeasure,
	mergeSites,
	nebulakitTraffic,
	rankSites,
	sparkPath,
	summarize,
	trendOf,
	type Measure,
	type SitePart,
	type SortMode
} from './siteBoard';

const anyNumber = fc.oneof(fc.double({ noNaN: false }), fc.integer(), fc.constant(Infinity), fc.constant(-Infinity));
const clean = (s: string) => !/NaN|Infinity|undefined/.test(s);

function part(over: Partial<SitePart> & Pick<SitePart, 'kind' | 'id'>): SitePart {
	return { name: over.id, host: null, traffic: null, state: 'ok', ...over };
}
const series = (measure: Measure, values: number[]) => ({ measure, values });

describe('formatting', () => {
	it('abbreviates and never prints junk', () => {
		expect(compactNumber(999)).toBe('999');
		expect(compactNumber(1500)).toBe('1.5k');
		expect(compactNumber(48_000)).toBe('48k');
		expect(compactNumber(2_500_000)).toBe('2.5M');
		fc.assert(
			fc.property(anyNumber, (n) => {
				expect(clean(compactNumber(n))).toBe(true);
			})
		);
	});
});

describe('trendOf', () => {
	it('is none for fewer than two points', () => {
		expect(trendOf([]).state).toBe('none');
		expect(trendOf([50]).state).toBe('none');
		expect(trendOf(null).state).toBe('none');
	});
	it('compares the last quarter against the rest as rates', () => {
		// 8 points: last 2 vs first 6.
		const t = trendOf([10, 10, 10, 10, 10, 10, 40, 40]);
		expect(t.change).toBeCloseTo(3);
		expect(t.state).toBe('hot');
		expect(trendOf([10, 10, 10, 10, 10, 10, 12, 12]).state).toBe('up');
		expect(trendOf([10, 10, 10, 10, 10, 10, 10, 10]).state).toBe('flat');
		expect(trendOf([40, 40, 40, 40, 40, 40, 28, 28]).state).toBe('down');
		expect(trendOf([40, 40, 40, 40, 40, 40, 5, 5]).state).toBe('cool');
	});
	it('ignores tiny numbers and calls traffic from nothing new', () => {
		expect(trendOf([0, 0, 0, 0, 0, 0, 3, 4]).state).toBe('flat');
		expect(trendOf([0, 0, 0, 0, 0, 0, 30, 40]).state).toBe('new');
	});
	it('total is the sum', () => {
		expect(trendOf([1, 2, 3]).total).toBe(6);
	});
	it('never yields NaN and keeps state consistent with change', () => {
		fc.assert(
			fc.property(fc.array(anyNumber, { maxLength: 40 }), (vals) => {
				const t = trendOf(vals);
				expect(Number.isFinite(t.total)).toBe(true);
				if (t.change !== null) expect(Number.isFinite(t.change)).toBe(true);
				expect(clean(formatChange(t))).toBe(true);
				if (t.state === 'hot') expect(t.change!).toBeGreaterThanOrEqual(0.5);
				if (t.state === 'cool') expect(t.change!).toBeLessThanOrEqual(-0.5);
			})
		);
	});
	it('formats rises, falls, multiples and new', () => {
		expect(formatChange({ total: 1, change: 0.45, state: 'up' })).toBe('▲ 45%');
		expect(formatChange({ total: 1, change: 2.4, state: 'hot' })).toBe('▲ 3.4×');
		expect(formatChange({ total: 1, change: -0.3, state: 'down' })).toBe('▼ 30%');
		expect(formatChange({ total: 1, change: null, state: 'new' })).toBe('new');
		expect(formatChange({ total: 1, change: 0, state: 'flat' })).toBe('–');
	});
});

describe('hosts', () => {
	it('normalises', () => {
		expect(hostOf('https://WWW.Example.com:8080/a')).toBe('example.com');
		expect(hostOf('example.com.')).toBe('example.com');
		expect(hostOf('localhost')).toBeNull();
		expect(hostOf('not a host')).toBeNull();
		expect(hostOf(null)).toBeNull();
	});
	it('finds a domain inside a name', () => {
		expect(hostInName('Example.com – GA4')).toBe('example.com');
		expect(hostInName('Marketing site')).toBeNull();
	});
});

describe('series extractors', () => {
	it('read each source', () => {
		const traffic = { daily: [{ views: 2 }], hourly: [{ views: 1 }, { views: 5 }] };
		expect(nebulakitTraffic({ traffic }, 1)?.values).toEqual([1, 5]);
		expect(nebulakitTraffic({ traffic }, 7)?.measure).toBe('views');
		expect(nebulakitTraffic(null, 7)).toBeNull();
		expect(cloudflareTraffic({ series: [{ requests: 4 }] })?.measure).toBe('requests');
		expect(analyticsTraffic([{ date: 'a', sessions: 3 }])?.values).toEqual([3]);
		expect(analyticsTraffic([])).toBeNull();
	});
});

describe('mergeSites', () => {
	it('puts a site and its Cloudflare zone on one row, preferring people-counts', () => {
		const rows = mergeSites([
			part({ kind: 'nebulakit', id: 'nk:1', name: 'Preview', host: 'preview.example.com', widgetId: 'w1', traffic: series('views', [1, 2]) }),
			part({ kind: 'cloudflare', id: 'cf:1', name: 'example.com', host: 'example.com', traffic: series('requests', [100, 200]) })
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0].name).toBe('Preview');
		expect(rows[0].traffic?.measure).toBe('views');
		expect(rows[0].widgetId).toBe('w1');
		expect(rows[0].parts).toHaveLength(2);
	});
	it('keeps two sites under one zone apart', () => {
		const rows = mergeSites([
			part({ kind: 'nebulakit', id: 'nk:1', host: 'a.example.com' }),
			part({ kind: 'nebulakit', id: 'nk:2', host: 'b.example.com' }),
			part({ kind: 'cloudflare', id: 'cf:1', host: 'example.com' })
		]);
		expect(rows).toHaveLength(3);
	});
	it('lets the apex site join the zone even when others share it', () => {
		const rows = mergeSites([
			part({ kind: 'nebulakit', id: 'nk:1', host: 'example.com' }),
			part({ kind: 'nebulakit', id: 'nk:2', host: 'b.example.com' }),
			part({ kind: 'cloudflare', id: 'cf:1', host: 'example.com' })
		]);
		expect(rows).toHaveLength(2);
	});
	it('joins an Analytics property that names the domain', () => {
		const rows = mergeSites([
			part({ kind: 'analytics', id: 'ga:1', name: 'Example.com GA4', host: hostInName('Example.com GA4') }),
			part({ kind: 'cloudflare', id: 'cf:1', host: 'example.com' })
		]);
		expect(rows).toHaveLength(1);
	});
	it('keeps a hostless part on its own row and surfaces an error only when nothing answered', () => {
		const rows = mergeSites([
			part({ kind: 'analytics', id: 'ga:9', name: 'Mobile app' }),
			part({ kind: 'nebulakit', id: 'nk:1', host: 'x.com', state: 'error', error: 'down' }),
			part({ kind: 'cloudflare', id: 'cf:1', host: 'y.com', state: 'error', error: 'bad', traffic: series('requests', [1, 2]) })
		]);
		expect(rows).toHaveLength(3);
		expect(rows.find((r) => r.key === 'x.com')?.error).toBe('down');
		expect(rows.find((r) => r.key === 'y.com')?.error).toBeUndefined();
	});
	it('is loading while any part is', () => {
		const rows = mergeSites([
			part({ kind: 'nebulakit', id: 'nk:1', host: 'x.com', traffic: series('views', [1, 2]) }),
			part({ kind: 'cloudflare', id: 'cf:1', host: 'x.com', state: 'loading' })
		]);
		expect(rows[0].loading).toBe(true);
	});
	it('every part lands in exactly one row, whatever the hosts', () => {
		const host = fc.constantFrom('a.com', 'b.a.com', 'c.com', 'www.a.com', null);
		const p = fc.record({ kind: fc.constantFrom('nebulakit', 'cloudflare', 'analytics' as const), host });
		fc.assert(
			fc.property(fc.array(p, { maxLength: 25 }), (specs) => {
				const parts = specs.map((s, i) => part({ kind: s.kind as SitePart['kind'], id: String(i), host: hostOf(s.host) }));
				const rows = mergeSites(parts);
				const ids = rows.flatMap((r) => r.parts.map((x) => x.id)).sort();
				expect(ids).toEqual(parts.map((x) => x.id).sort());
			})
		);
	});
});

describe('rankSites', () => {
	const rows = () =>
		mergeSites([
			part({ kind: 'nebulakit', id: 'nk:a', name: 'Alpha', host: 'alpha.com', traffic: series('views', [10, 10, 10, 10, 10, 10, 10, 10]) }),
			part({ kind: 'nebulakit', id: 'nk:b', name: 'Bravo', host: 'bravo.com', traffic: series('views', [1, 1, 1, 1, 1, 1, 60, 60]) }),
			part({ kind: 'nebulakit', id: 'nk:c', name: 'Charlie', host: 'charlie.com', traffic: series('views', [90, 90, 90, 90, 90, 90, 30, 30]) }),
			part({ kind: 'cloudflare', id: 'cf:d', name: 'delta.com', host: 'delta.com', traffic: series('requests', [500, 500]) }),
			part({ kind: 'nebulakit', id: 'nk:e', name: 'Echo', host: 'echo.com', state: 'loading' })
		]);
	const order = (s: SortMode, q = '') => rankSites(rows(), s, q).map((r) => r.name);
	it('traffic: biggest first within a measure, people-counts before requests, unloaded last', () => {
		expect(order('traffic')).toEqual(['Charlie', 'Bravo', 'Alpha', 'delta.com', 'Echo']);
	});
	it('trending: biggest rise first', () => {
		const o = order('trending');
		expect(o[0]).toBe('Bravo');
		expect(o.indexOf('Alpha')).toBeLessThan(o.indexOf('Charlie'));
		expect(o.at(-1)).toBe('Echo');
	});
	it('name: A to Z', () => {
		expect(order('name')).toEqual(['Alpha', 'Bravo', 'Charlie', 'delta.com', 'Echo']);
	});
	it('filters by name or host', () => {
		expect(order('traffic', 'BRA')).toEqual(['Bravo']);
		expect(order('traffic', 'delta.c')).toEqual(['delta.com']);
	});
	it('never drops or duplicates rows without a query, whatever the sort', () => {
		fc.assert(
			fc.property(fc.constantFrom<SortMode>('traffic', 'trending', 'name'), (m) => {
				expect(order(m)).toHaveLength(5);
				expect(new Set(order(m)).size).toBe(5);
			})
		);
	});
	it('sizes bars against rows that count the same thing', () => {
		const r = rows();
		const max = maxByMeasure(r);
		expect(max.views).toBe(Math.max(...r.filter((x) => x.traffic?.measure === 'views').map((x) => x.trend.total)));
		const delta = r.find((x) => x.host === 'delta.com')!;
		expect(barShare(delta, max)).toBe(1);
		expect(barShare(r.find((x) => x.name === 'Echo')!, max)).toBe(0);
	});
	it('summarises', () => {
		expect(summarize(rows())).toEqual({ sites: 5, loaded: 4, hot: 1 });
	});
});

describe('sparkPath', () => {
	it('needs two points and survives a flat line', () => {
		expect(sparkPath([5], 100, 20)).toBeNull();
		expect(sparkPath([3, 3, 3], 100, 20)!.line).not.toMatch(/NaN/);
	});
	it('keeps every point inside the box, whatever the numbers', () => {
		fc.assert(
			fc.property(fc.array(anyNumber, { minLength: 2, maxLength: 60 }), (vals) => {
				const p = sparkPath(vals, 120, 30)!;
				expect(clean(p.line + p.area)).toBe(true);
				expect(p.last.y).toBeGreaterThanOrEqual(0);
				expect(p.last.y).toBeLessThanOrEqual(30);
				expect(p.last.x).toBeLessThanOrEqual(120);
			})
		);
	});
});


describe('daily series top-up', () => {
	const today = '2026-12-21';
	const mk = (from: string, n: number): TrafficSeries => {
		const dates = Array.from({ length: n }, (_, i) => shiftDay(from, i));
		return { measure: 'sessions', values: dates.map(() => 10), dates, from };
	};

	it('reads the date formats the sources use', () => {
		expect(isoDay('20261220')).toBe('2026-12-20');
		expect(isoDay('2026-12-20T03:00:00Z')).toBe('2026-12-20');
		expect(isoDay('2026-02-31')).toBeNull();
		expect(isoDay('soon')).toBeNull();
	});

	it('asks for only the recent days when the cache reaches back to the window start', () => {
		expect(tailDays(mk('2026-11-22', 30), 30, today, 0)).toBe(3);
		expect(tailDays(mk('2026-11-22', 30), 30, today, 1.2)).toBe(5);
	});

	it('asks for everything when the cache is short, old, or undated', () => {
		expect(tailDays(mk('2026-12-10', 12), 30, today, 0)).toBeNull();
		expect(tailDays(mk('2026-11-22', 30), 30, today, 40)).toBeNull();
		expect(tailDays({ measure: 'views', values: [1, 2] }, 7, today, 0)).toBeNull();
		expect(tailDays(null, 7, today, 0)).toBeNull();
		expect(tailDays(mk('2026-12-20', 2), 1, today, 0)).toBeNull();
	});

	it('replaces the recent days and keeps the settled ones', () => {
		const old = mk('2026-11-22', 30);
		const fresh: TrafficSeries = { measure: 'sessions', values: [99, 99, 99], dates: ['2026-12-19', '2026-12-20', '2026-12-21'] };
		const out = spliceSeries(old, fresh, 30, today, 3)!;
		expect(out.values).toHaveLength(30);
		expect(out.values.slice(-3)).toEqual([99, 99, 99]);
		expect(out.values[0]).toBe(10);
		expect(out.dates![0]).toBe('2026-11-22');
	});

	it('a different measure or no old data takes the fresh series as is', () => {
		const fresh = mk('2026-12-19', 3);
		expect(spliceSeries(null, fresh, 30, today, 3)).toBe(fresh);
		expect(spliceSeries({ ...mk('2026-11-22', 30), measure: 'views' }, fresh, 30, today, 3)).toBe(fresh);
		expect(spliceSeries(mk('2026-11-22', 30), null, 30, today, 3)).toBeNull();
	});

	it('property: the result is sorted, inside the window, with no repeated day', () => {
		fc.assert(
			fc.property(fc.integer({ min: 2, max: 60 }), fc.integer({ min: 1, max: 10 }), fc.integer({ min: 0, max: 5 }), (days, tail, gap) => {
				const old = mk(shiftDay(today, -(days - 1) - gap), days + gap);
				const used = Math.min(tail, days);
				const fresh = mk(shiftDay(today, -(used - 1)), used);
				const out = spliceSeries(old, fresh, days, today, used)!;
				const d = out.dates!;
				expect(d.length).toBe(out.values.length);
				expect(new Set(d).size).toBe(d.length);
				expect(d.every((x, i) => i === 0 || d[i - 1] < x)).toBe(true);
				expect(d.every((x) => x >= shiftDay(today, -(days - 1)) && x <= today)).toBe(true);
			})
		);
	});
});

describe('streamHosts', () => {
	it('reads web streams and skips app streams and junk', () => {
		const streams = [
			{ webStreamData: { defaultUri: 'https://www.example.com' } },
			{ androidAppStreamData: { packageName: 'x' } },
			{ webStreamData: { defaultUri: 'example.com' } },
			{ webStreamData: { defaultUri: 'https://shop.example.com/' } },
			{ webStreamData: { defaultUri: 42 } },
			null
		];
		expect(streamHosts(streams)).toEqual(['example.com', 'shop.example.com']);
		expect(streamHosts(undefined)).toEqual([]);
	});
	it('property: never throws and gives clean hosts', () => {
		fc.assert(
			fc.property(fc.jsonValue(), (v) => {
				const out = streamHosts(v);
				expect(new Set(out).size).toBe(out.length);
				expect(out.every((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h))).toBe(true);
			})
		);
	});
});

describe('card facts', () => {
	const part = (kind: 'nebulakit' | 'analytics' | 'cloudflare', t: TrafficSeries, extra: Partial<Parameters<typeof streamHosts>[0]> = {}) =>
		({ kind, id: `${kind}:1`, name: 'x', host: 'x.com', traffic: t, state: 'ok' as const, ...extra }) as import('./siteBoard').SitePart;

	it('formats bytes', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(1_500_000)).toBe('1.5 MB');
		expect(formatBytes(2.4e9)).toBe('2.4 GB');
		expect(formatBytes(-5)).toBe('0 B');
	});

	it('reads the busiest page, source and country, skipping unknown', () => {
		const tops = nebulakitTops({
			traffic: { byPath: [{ pathKey: '/blog' }], referrers: [{ referrerHost: 'news.example' }], countries: [{ country: '(unknown)' }, { country: 'US' }] }
		});
		expect(tops).toEqual([
			{ label: 'Top page', value: '/blog' },
			{ label: 'Top source', value: 'news.example' },
			{ label: 'Top country', value: 'US' }
		]);
		expect(nebulakitTops(null)).toEqual([]);
	});

	it('NebulaKit: signed-in share, then its tops', () => {
		const p = part('nebulakit', { measure: 'views', values: [50, 50], extra: { signedIn: [10, 15] } }, { tops: [{ label: 'Top page', value: '/' }] } as never);
		expect(factsOf(p)).toEqual([
			{ label: 'Signed in', value: '25%' },
			{ label: 'Top page', value: '/' }
		]);
	});

	it('Analytics: page views and pages per session', () => {
		const p = part('analytics', { measure: 'sessions', values: [10, 10], extra: { pageViews: [30, 30] } });
		expect(factsOf(p)).toEqual([
			{ label: 'Page views', value: '60' },
			{ label: 'Pages / session', value: '3.0' }
		]);
	});

	it('Cloudflare: bandwidth, cache share, threats', () => {
		const p = part('cloudflare', { measure: 'requests', values: [100, 100], extra: { bytes: [1e9, 1e9], cached: [60, 60], threats: [2, 3], pageViews: [1, 1] } });
		expect(factsOf(p).map((f) => f.label)).toEqual(['Bandwidth', 'Cached', 'Threats']);
		expect(factsOf(p)[1].value).toBe('60%');
	});

	it('a card has one block per source with numbers, NebulaKit first, never summed', () => {
		const a = part('cloudflare', { measure: 'requests', values: [100, 200] });
		const b = part('nebulakit', { measure: 'views', values: [5, 5] });
		const c = { ...part('analytics', { measure: 'sessions', values: [1, 1] }), traffic: null };
		const blocks = sourceBlocks([a, b, c]);
		expect(blocks.map((x) => [x.kind, x.total, x.unit])).toEqual([
			['nebulakit', '10', 'views'],
			['cloudflare', '300', 'requests']
		]);
	});

	it('property: facts never throw or show NaN, whatever the series holds', () => {
		fc.assert(
			fc.property(fc.array(fc.double({ noNaN: false }), { maxLength: 40 }), fc.constantFrom('nebulakit', 'analytics', 'cloudflare'), (xs, kind) => {
				const extra = { signedIn: xs, bytes: xs, cached: xs, threats: xs, pageViews: xs };
				const facts = factsOf(part(kind, { measure: 'views', values: xs, extra }));
				expect(facts.every((f) => !/NaN|Infinity/.test(f.value))).toBe(true);
			})
		);
	});
});

describe('filling and trimming daily series', () => {
	const today = '2026-12-21';
	const sparse: TrafficSeries = {
		measure: 'sessions',
		values: [5, 7],
		dates: ['2026-12-10', '2026-12-20'],
		extra: { pageViews: [9, 11] },
		from: '2026-11-22'
	};

	it('fillDays adds the quiet days as zeros so the graph has a shape', () => {
		const f = fillDays(sparse, 30, today)!;
		expect(f.values).toHaveLength(30);
		expect(f.dates![0]).toBe('2026-11-22');
		expect(f.dates![29]).toBe(today);
		expect(f.values[f.dates!.indexOf('2026-12-10')]).toBe(5);
		expect(f.extra!.pageViews.reduce((a, b) => a + b, 0)).toBe(20);
		expect(f.values.reduce((a, b) => a + b, 0)).toBe(12);
	});

	it('trimDays cuts the 30-day copy to 7 days, values and extras together', () => {
		const t = trimDays(fillDays(sparse, 30, today), 7, today)!;
		expect(t.values).toHaveLength(7);
		expect(t.extra!.pageViews).toHaveLength(7);
		expect(t.values.reduce((a, b) => a + b, 0)).toBe(7);
	});

	it('undated series pass through untouched', () => {
		const hourly: TrafficSeries = { measure: 'views', values: [1, 2, 3] };
		expect(trimDays(hourly, 1, today)).toBe(hourly);
		expect(fillDays(hourly, 30, today)).toBe(hourly);
		expect(trimDays(null, 7, today)).toBeNull();
	});

	it('property: trimming never grows a series and totals never rise', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 40 }), (full, cut) => {
				const s = fillDays({ ...sparse, from: shiftDay(today, -(full - 1)) }, full, today)!;
				const t = trimDays(s, cut, today)!;
				expect(t.values.length).toBeLessThanOrEqual(s.values.length);
				expect(t.values.length).toBe(t.dates!.length);
				expect(t.values.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(s.values.reduce((a, b) => a + b, 0));
			})
		);
	});
});
