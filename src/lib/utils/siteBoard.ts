/**
 * The maths behind the Sites board (Stats Summary widget): merge the same site
 * seen by NebulaKit, Cloudflare and Google Analytics into one row, work out how
 * much traffic it had and whether that is rising, and rank/filter the rows.
 *
 * Pure functions only: no fetching, no DOM. Every input may be missing or
 * hostile (huge, NaN, empty); nothing here prints NaN or Infinity.
 */

// ─── Numbers ─────────────────────────────────────────

function finite(n: unknown): number {
	// Clamped so later maths (sums, ratios) can't overflow to Infinity.
	return typeof n === 'number' && Number.isFinite(n) ? Math.max(-1e15, Math.min(1e15, n)) : 0;
}

export function compactNumber(input: number): string {
	const n = finite(input);
	const abs = Math.abs(n);
	if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
	if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
	if (abs >= 1e4) return `${Math.round(n / 1e3)}k`;
	if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
	return String(Math.round(n));
}

// ─── Series ──────────────────────────────────────────

/** What a traffic number counts. Different sources count different things, so rows are never summed across them. */
export type Measure = 'views' | 'sessions' | 'requests';

export interface TrafficSeries {
	measure: Measure;
	/** Oldest first. Hourly for a 24h NebulaKit window, daily otherwise. */
	values: number[];
	/** Daily series only: the UTC day (YYYY-MM-DD) of each value. */
	dates?: string[];
	/** Daily series only: the first day the fetch covered. Days before the first date with no row had no traffic. */
	from?: string;
}

/** `20261220`, `2026-12-20` or an ISO timestamp → `2026-12-20`; anything else null. */
export function isoDay(x: unknown): string | null {
	const s = String(x ?? '');
	const m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
	if (!m) return null;
	const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
	return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** `day` moved by `n` days (UTC). */
export function shiftDay(day: string, n: number): string {
	const [y, m, d] = day.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function datedValues(rows: Record<string, unknown>[], dateKey: string, valueKey: string): Pick<TrafficSeries, 'values' | 'dates'> {
	const points = rows
		.map((r) => ({ d: isoDay(r[dateKey]), v: Math.max(0, finite(Number(r[valueKey]))) }))
		.filter((p): p is { d: string; v: number } => p.d !== null)
		.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
	return points.length === rows.length
		? { values: points.map((p) => p.v), dates: points.map((p) => p.d) }
		: { values: clean(rows.map((r) => r[valueKey])) };
}

/** Days a fetch must cover: the cache's age plus a few days, because a source can revise its latest days. */
export const TAIL_DAYS = 3;

/**
 * How many days to fetch when `old` already holds the rest, or null for a full fetch.
 * Only a daily series that reaches back to the window's start can be topped up.
 */
export function tailDays(old: TrafficSeries | null | undefined, days: number, today: string, ageDays: number, minTail = TAIL_DAYS): number | null {
	if (!old?.dates || !old.from || days <= 1) return null;
	if (old.from > shiftDay(today, -(days - 1))) return null;
	const n = Math.max(minTail, Math.ceil(Math.max(0, ageDays)) + minTail);
	return n >= days ? null : n;
}

/** Old days that the fresh fetch did not cover, plus the fresh days, trimmed to the window. */
export function spliceSeries(old: TrafficSeries | null | undefined, fresh: TrafficSeries | null, days: number, today: string, freshDays: number): TrafficSeries | null {
	if (!fresh) return null;
	if (!old?.dates || !old.from || !fresh.dates || old.measure !== fresh.measure) return fresh;
	const freshFrom = shiftDay(today, -(freshDays - 1));
	const winFrom = shiftDay(today, -(days - 1));
	const values: number[] = [];
	const dates: string[] = [];
	old.dates.forEach((d, i) => {
		if (d >= winFrom && d < freshFrom) {
			dates.push(d);
			values.push(old.values[i]);
		}
	});
	fresh.dates.forEach((d, i) => {
		if (d >= winFrom && d >= freshFrom) {
			dates.push(d);
			values.push(fresh.values[i]);
		}
	});
	return { measure: fresh.measure, values, dates, from: old.from <= winFrom ? winFrom : old.from };
}

function clean(values: unknown[]): number[] {
	return values.map((v) => Math.max(0, finite(Number(v))));
}

export function nebulakitTraffic(
	summary: { traffic?: { daily?: { views: number }[]; hourly?: { views: number }[] } | null } | null | undefined,
	days: number
): TrafficSeries | null {
	const t = summary?.traffic;
	if (!t) return null;
	const rows = (days === 1 ? t.hourly : t.daily) ?? [];
	if (!rows.length) return null;
	if (days === 1) return { measure: 'views', values: clean(rows.map((r) => r.views)) };
	return { measure: 'views', ...datedValues(rows as unknown as Record<string, unknown>[], 'day', 'views') };
}

export function cloudflareTraffic(
	analytics: { series?: { requests?: number; date?: string }[] } | null | undefined
): TrafficSeries | null {
	const s = analytics?.series;
	return s?.length ? { measure: 'requests', ...datedValues(s as Record<string, unknown>[], 'date', 'requests') } : null;
}

export function analyticsTraffic(rows: Record<string, string | number>[] | null | undefined): TrafficSeries | null {
	return rows?.length ? { measure: 'sessions', ...datedValues(rows, 'date', 'sessions') } : null;
}

/** Highest first: people-only counts beat sessions, which beat every request (bots included). */
const MEASURE_RANK: Record<Measure, number> = { views: 0, sessions: 1, requests: 2 };

export const MEASURE_LABEL: Record<Measure, string> = { views: 'views', sessions: 'sessions', requests: 'requests' };

// ─── Trend ───────────────────────────────────────────

export type TrendState = 'hot' | 'up' | 'flat' | 'down' | 'cool' | 'new' | 'none';

export interface Trend {
	total: number;
	/** Recent rate vs the earlier rate: 0.5 = 50% busier, -0.5 = half as busy. Null when it can't be told. */
	change: number | null;
	state: TrendState;
}

/** A site must have at least this many events in the recent stretch for its trend to count, or tiny numbers swing wildly. */
const MIN_RECENT_EVENTS = 10;
export const HOT_AT = 0.5;
const MOVE_AT = 0.1;

/**
 * "Recent" is the last quarter of the window (6h of 24h, 2 of 7 days, 8 of 30);
 * "earlier" is the rest. Comparing rates (averages), not totals, so the two
 * stretches' different lengths don't matter.
 */
export function trendOf(input: number[] | null | undefined): Trend {
	const v = (input ?? []).map((n) => Math.max(0, finite(n)));
	const total = v.reduce((a, b) => a + b, 0);
	if (v.length < 2) return { total, change: null, state: 'none' };
	const k = Math.ceil(v.length / 4);
	const recent = v.slice(v.length - k);
	const earlier = v.slice(0, v.length - k);
	const recentSum = recent.reduce((a, b) => a + b, 0);
	if (recentSum < MIN_RECENT_EVENTS) return { total, change: null, state: 'flat' };
	const recentRate = recentSum / recent.length;
	const earlierRate = earlier.reduce((a, b) => a + b, 0) / earlier.length;
	// Under half an event per period before: effectively nothing, so "new" (and no divide-by-almost-zero).
	if (earlierRate < 0.5) return { total, change: null, state: 'new' };
	const change = recentRate / earlierRate - 1;
	if (!Number.isFinite(change)) return { total, change: null, state: 'flat' };
	const state: TrendState =
		change >= HOT_AT ? 'hot' : change >= MOVE_AT ? 'up' : change <= -HOT_AT ? 'cool' : change <= -MOVE_AT ? 'down' : 'flat';
	return { total, change, state };
}

/** "▲ 3.4×" for at least double, "▲ 45%" for a smaller rise, "▼ 30%" for a fall, "new" for traffic from nothing. */
export function formatChange(t: Trend): string {
	if (t.state === 'new') return 'new';
	if (t.change === null || t.state === 'flat' || t.state === 'none') return '–';
	const up = t.change > 0;
	const arrow = up ? '▲' : '▼';
	if (up && t.change >= 1) return `${arrow} ${Math.min(99, t.change + 1).toFixed(1)}×`;
	return `${arrow} ${Math.min(99, Math.round(Math.abs(t.change) * 100))}%`;
}

// ─── Sites ───────────────────────────────────────────

export type SourceKind = 'nebulakit' | 'cloudflare' | 'analytics';

/** One site as one source sees it. */
export interface SitePart {
	kind: SourceKind;
	/** Unique across parts, e.g. `nk:<site id>`. */
	id: string;
	name: string;
	/** Domain, when the source knows one. */
	host: string | null;
	/** The widget that shows this on the dashboard, if there is one. */
	widgetId?: string;
	/** Where to send the user when there is no widget. */
	url?: string;
	traffic: TrafficSeries | null;
	/** True once `host` came from the source itself (a GA data stream), not from a guess at the name. */
	domainKnown?: boolean;
	state: 'loading' | 'ok' | 'error';
	error?: string;
}

export interface SiteRow {
	key: string;
	name: string;
	host: string | null;
	parts: SitePart[];
	widgetId?: string;
	url?: string;
	traffic: TrafficSeries | null;
	trend: Trend;
	/** True until every source for this row has answered. */
	loading: boolean;
	error?: string;
}

/** "https://WWW.Example.com:8080/x" or "example.com." → "example.com"; null when it isn't a hostname. */
export function hostOf(input: string | null | undefined): string | null {
	if (!input) return null;
	let s = input.trim().toLowerCase();
	if (!s) return null;
	if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
		try {
			s = new URL(s).hostname;
		} catch {
			return null;
		}
	}
	s = s.replace(/^www\./, '').replace(/\.$/, '').replace(/:\d+$/, '');
	return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : null;
}

/** A domain written in a name such as "Example.com – GA4"; null when there isn't one. */
export function hostInName(name: string | null | undefined): string | null {
	const m = (name ?? '').toLowerCase().match(/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/);
	return m ? hostOf(m[0]) : null;
}

/**
 * The hosts of a GA4 property's web data streams (`webStreamData.defaultUri`),
 * normalised, without duplicates. App streams and bad values are skipped.
 */
export function streamHosts(streams: unknown): string[] {
	if (!Array.isArray(streams)) return [];
	const out: string[] = [];
	for (const st of streams) {
		const uri = (st as { webStreamData?: { defaultUri?: unknown } } | null)?.webStreamData?.defaultUri;
		const h = typeof uri === 'string' ? hostOf(uri) : null;
		if (h && !out.includes(h)) out.push(h);
	}
	return out;
}

/**
 * Fold parts that are the same site into one row each. Parts meet on a domain:
 * a host inside a Cloudflare zone (`preview.example.com` in zone `example.com`)
 * joins that zone's row. Two sources that are both inside one zone are two
 * different sites, so they keep their own rows rather than being glued
 * together by a shared parent domain.
 */
export function mergeSites(parts: SitePart[]): SiteRow[] {
	const zones = [...new Set(parts.filter((p) => p.kind === 'cloudflare' && p.host).map((p) => p.host!))];
	const zoneFor = (host: string): string | null => {
		let best: string | null = null;
		for (const z of zones) {
			if ((host === z || host.endsWith('.' + z)) && (!best || z.length > best.length)) best = z;
		}
		return best;
	};

	// How many non-Cloudflare parts claim each zone.
	const claims = new Map<string, number>();
	for (const p of parts) {
		if (p.kind === 'cloudflare' || !p.host) continue;
		const z = zoneFor(p.host);
		if (z) claims.set(z, (claims.get(z) ?? 0) + 1);
	}

	const groups = new Map<string, SitePart[]>();
	for (const p of parts) {
		let key: string;
		if (p.kind === 'cloudflare' && p.host) key = p.host;
		else if (p.host) {
			const z = zoneFor(p.host);
			key = z && (claims.get(z) === 1 || p.host === z) ? z : p.host;
		} else key = `${p.kind}:${p.id}`;
		const g = groups.get(key);
		if (g) g.push(p);
		else groups.set(key, [p]);
	}

	return [...groups.entries()].map(([key, group]) => {
		const withTraffic = group
			.filter((p) => p.traffic)
			.sort((a, b) => MEASURE_RANK[a.traffic!.measure] - MEASURE_RANK[b.traffic!.measure]);
		const traffic = withTraffic[0]?.traffic ?? null;
		const named = group.find((p) => p.kind === 'nebulakit') ?? group.find((p) => p.kind === 'analytics') ?? group[0];
		const linked = group.find((p) => p.widgetId);
		const firstError = group.find((p) => p.state === 'error');
		return {
			key,
			name: named.name,
			host: key.includes('.') && !key.includes(':') ? key : (group.find((p) => p.host)?.host ?? null),
			parts: group,
			widgetId: linked?.widgetId,
			url: group.find((p) => p.url)?.url,
			traffic,
			trend: trendOf(traffic?.values),
			loading: group.some((p) => p.state === 'loading'),
			// An error only shows when nothing else answered for the site.
			error: !traffic && firstError ? firstError.error : undefined
		};
	});
}

// ─── Ranking ─────────────────────────────────────────

export type SortMode = 'traffic' | 'trending' | 'name';

const byName = (a: SiteRow, b: SiteRow) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** Rows that have numbers come first; ones still loading or without traffic sink to the bottom, then A–Z. */
export function rankSites(rows: SiteRow[], sort: SortMode, query = ''): SiteRow[] {
	const q = query.trim().toLowerCase();
	const shown = q
		? rows.filter((r) => r.name.toLowerCase().includes(q) || (r.host ?? '').includes(q))
		: rows.slice();
	const has = (r: SiteRow) => !!r.traffic;
	return shown.sort((a, b) => {
		if (sort === 'name') return byName(a, b);
		if (has(a) !== has(b)) return has(a) ? -1 : 1;
		if (!has(a)) return byName(a, b);
		if (sort === 'trending') {
			// Biggest rise first; "new" counts as the biggest; a flat or unknown trend after any real rise.
			const score = (r: SiteRow) => (r.trend.state === 'new' ? Infinity : (r.trend.change ?? -Infinity));
			const d = score(b) - score(a);
			if (d !== 0 && !Number.isNaN(d)) return d;
			return b.trend.total - a.trend.total || byName(a, b);
		}
		const m = MEASURE_RANK[a.traffic!.measure] - MEASURE_RANK[b.traffic!.measure];
		return m || b.trend.total - a.trend.total || byName(a, b);
	});
}

/** The biggest total per measure, so each row's bar is sized against rows that count the same thing. */
export function maxByMeasure(rows: SiteRow[]): Record<Measure, number> {
	const max: Record<Measure, number> = { views: 0, sessions: 0, requests: 0 };
	for (const r of rows) if (r.traffic) max[r.traffic.measure] = Math.max(max[r.traffic.measure], r.trend.total);
	return max;
}

export function barShare(row: SiteRow, max: Record<Measure, number>): number {
	if (!row.traffic) return 0;
	const m = max[row.traffic.measure];
	return m > 0 ? Math.min(1, row.trend.total / m) : 0;
}

export interface BoardSummary {
	sites: number;
	loaded: number;
	hot: number;
}

export function summarize(rows: SiteRow[]): BoardSummary {
	return {
		sites: rows.length,
		loaded: rows.filter((r) => !r.loading).length,
		hot: rows.filter((r) => r.trend.state === 'hot' || r.trend.state === 'new').length
	};
}

// ─── Sparkline ───────────────────────────────────────

/**
 * SVG path data for a sparkline in a `width` × `height` box: `line` is the
 * stroke, `area` the same line closed to the baseline, `last` the end point.
 * Null under two points. A flat series draws a flat middle line.
 */
export function sparkPath(
	values: number[],
	width: number,
	height: number,
	pad = 3
): { line: string; area: string; last: { x: number; y: number } } | null {
	const v = values.map(finite);
	if (v.length < 2) return null;
	const min = Math.min(...v);
	const max = Math.max(...v);
	const span = max - min;
	const innerW = Math.max(1, width - pad * 2);
	const innerH = Math.max(1, height - pad * 2);
	const pts = v.map((n, i) => ({
		x: pad + (i / (v.length - 1)) * innerW,
		y: span === 0 ? height / 2 : pad + (1 - (n - min) / span) * innerH
	}));
	const r = (n: number) => Math.round(n * 100) / 100;
	const line = 'M' + pts.map((p) => `${r(p.x)},${r(p.y)}`).join(' L');
	const last = pts[pts.length - 1];
	const area = `${line} L${r(last.x)},${height} L${r(pts[0].x)},${height} Z`;
	return { line, area, last: { x: r(last.x), y: r(last.y) } };
}
