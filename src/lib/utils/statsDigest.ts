/**
 * The numbers the Stats Summary widget shows. Pure functions: each takes the
 * raw answer one of the source widgets already gets from its API and returns a
 * short list of `{ label, value }` stats. No fetching, no DOM.
 *
 * Every function tolerates missing or partial data (a token without every
 * scope, a site with no traffic yet) and never prints NaN or Infinity.
 */

export interface DigestStat {
	label: string;
	value: string;
	/** Optional state colour: only for values with a direction (a meter running hot). */
	tone?: 'ok' | 'warn' | 'crit';
}

/** How many stats one source shows. The widget is a digest, not a dashboard. */
export const MAX_STATS = 4;

function finite(n: unknown): number {
	// Clamped so later maths (x100, differences) can't overflow to Infinity.
	return typeof n === 'number' && Number.isFinite(n) ? Math.max(-1e15, Math.min(1e15, n)) : 0;
}

export function compactNumber(input: number): string {
	const n = finite(input);
	const abs = Math.abs(n);
	if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
	if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
	if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
	return String(Math.round(n));
}

export function compactBytes(input: number): string {
	const n = Math.max(0, finite(input));
	if (n >= 1e12) return `${(n / 1e12).toFixed(2)} TB`;
	if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
	if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
	if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
	return `${Math.round(n)} B`;
}

/** `part` as a whole-number percent of `whole`; 0 when there is no whole. */
export function percentOf(part: number, whole: number): number {
	const w = finite(whole);
	if (w <= 0) return 0;
	return Math.max(0, Math.round((finite(part) / w) * 100));
}

function duration(seconds: number): string {
	const s = Math.max(0, Math.round(finite(seconds)));
	const m = Math.floor(s / 60);
	return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

// ─── Google Analytics ────────────────────────────────

const GA_METRICS: Record<string, { label: string; kind: 'number' | 'ratio' | 'duration' }> = {
	sessions: { label: 'Sessions', kind: 'number' },
	totalUsers: { label: 'Users', kind: 'number' },
	newUsers: { label: 'New users', kind: 'number' },
	activeUsers: { label: 'Active users', kind: 'number' },
	screenPageViews: { label: 'Page views', kind: 'number' },
	bounceRate: { label: 'Bounce rate', kind: 'ratio' },
	averageSessionDuration: { label: 'Avg session', kind: 'duration' },
	engagementRate: { label: 'Engagement', kind: 'ratio' },
	eventsPerSession: { label: 'Events / session', kind: 'number' },
	sessionsPerUser: { label: 'Sessions / user', kind: 'number' },
	conversions: { label: 'Conversions', kind: 'number' }
};

/** Metrics shown first when the widget has picked them, in this order. */
const GA_PRIORITY = ['sessions', 'totalUsers', 'screenPageViews', 'bounceRate'];

export function analyticsStats(
	totals: Record<string, number> | null | undefined,
	metrics: string[] | undefined,
	realtimeUsers: number | null | undefined
): DigestStat[] {
	const out: DigestStat[] = [];
	if (typeof realtimeUsers === 'number' && realtimeUsers > 0) {
		out.push({ label: 'Online now', value: compactNumber(realtimeUsers) });
	}
	const have = totals ?? {};
	const picked = (metrics ?? []).filter((m) => m in have && m in GA_METRICS);
	const ordered = [
		...GA_PRIORITY.filter((m) => picked.includes(m)),
		...picked.filter((m) => !GA_PRIORITY.includes(m))
	];
	for (const id of ordered) {
		const info = GA_METRICS[id];
		const v = finite(have[id]);
		const value =
			info.kind === 'ratio' ? `${(v * 100).toFixed(1)}%` : info.kind === 'duration' ? duration(v) : compactNumber(v);
		out.push({ label: info.label, value });
	}
	return out.slice(0, MAX_STATS);
}

// ─── Cloudflare ──────────────────────────────────────

export interface CloudflareOverviewLike {
	totals?: { requests?: number; bytes?: number; threats?: number; cachedRequests?: number };
	zonesCount?: number;
	pagesCount?: number;
	workersCount?: number;
}

export function cloudflareStats(overview: CloudflareOverviewLike | null | undefined): DigestStat[] {
	const t = overview?.totals;
	if (!t) return [];
	return [
		{ label: 'Requests', value: compactNumber(finite(t.requests)) },
		{ label: 'Bandwidth', value: compactBytes(finite(t.bytes)) },
		{ label: 'Cached', value: `${percentOf(finite(t.cachedRequests), finite(t.requests))}%` },
		{ label: 'Threats', value: compactNumber(finite(t.threats)) }
	];
}

// ─── NebulaKit ───────────────────────────────────────

export interface NebulaKitSummaryLike {
	stats?: { totalUsers?: number; totalContent?: number } | null;
	traffic?: {
		daily?: { views: number; signedIn: number }[];
		hourly?: { views: number; signedIn: number }[];
	} | null;
	usage?: { today?: number; projection?: { percentUsed?: number; willExhaustToday?: boolean } } | null;
}

export function nebulakitStats(summary: NebulaKitSummaryLike | null | undefined, days: number): DigestStat[] {
	if (!summary) return [];
	const out: DigestStat[] = [];
	const rows = summary.traffic ? (days === 1 ? summary.traffic.hourly : summary.traffic.daily) ?? [] : [];
	if (summary.traffic) {
		const views = rows.reduce((s, r) => s + finite(r.views), 0);
		const signedIn = rows.reduce((s, r) => s + finite(r.signedIn), 0);
		out.push({ label: 'Views', value: compactNumber(views) });
		out.push({ label: 'Signed in', value: `${percentOf(signedIn, views)}%` });
	}
	if (summary.stats) out.push({ label: 'Users', value: compactNumber(finite(summary.stats.totalUsers)) });
	const pct = summary.usage?.projection?.percentUsed;
	if (summary.usage && typeof pct === 'number' && Number.isFinite(pct)) {
		const p = Math.max(0, Math.round(pct));
		const tone = summary.usage.projection?.willExhaustToday || p >= 90 ? 'crit' : p >= 70 ? 'warn' : 'ok';
		out.push({ label: 'Free-plan use', value: `${p}%`, tone });
	}
	return out.slice(0, MAX_STATS);
}

// ─── Trend lines ─────────────────────────────────────

export interface DigestSeries {
	/** What the line shows, e.g. "Sessions". */
	label: string;
	/** `metricColors` id, so the colour matches the same metric in the full widgets. */
	metric: string;
	values: number[];
}

function cleanSeries(values: unknown[]): number[] {
	return values.map((v) => Math.max(0, finite(Number(v))));
}

export function analyticsSeries(
	rows: Record<string, string | number>[] | null | undefined,
	metrics: string[] | undefined
): DigestSeries | null {
	if (!rows?.length) return null;
	const id = (metrics ?? []).includes('sessions') ? 'sessions' : (metrics ?? []).find((m) => m in GA_METRICS);
	if (!id) return null;
	return { label: GA_METRICS[id].label, metric: id, values: cleanSeries(rows.map((r) => r[id])) };
}

export function cloudflareSeries(overview: { series?: { requests?: number }[] } | null | undefined): DigestSeries | null {
	const s = overview?.series;
	if (!s?.length) return null;
	return { label: 'Requests', metric: 'requests', values: cleanSeries(s.map((p) => p.requests)) };
}

export function nebulakitSeries(summary: NebulaKitSummaryLike | null | undefined, days: number): DigestSeries | null {
	const t = summary?.traffic;
	if (!t) return null;
	const rows = (days === 1 ? t.hourly : t.daily) ?? [];
	if (!rows.length) return null;
	return { label: 'Views', metric: 'views', values: cleanSeries(rows.map((r) => r.views)) };
}

/**
 * SVG path data for a sparkline in a `width` × `height` box. `line` is the
 * stroke, `area` the same line closed down to the baseline, `last` the end
 * point (for a dot). Null when there are fewer than two points to draw.
 * A flat series draws a flat line in the middle rather than dividing by zero.
 */
export function sparkPath(
	values: number[],
	width: number,
	height: number,
	pad = 3
): { line: string; area: string; last: { x: number; y: number } } | null {
	// Clamp so max - min can't overflow to Infinity and turn the path into NaN.
	const v = values.map((n) => Math.max(-1e15, Math.min(1e15, finite(n))));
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
