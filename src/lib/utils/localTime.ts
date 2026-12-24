/**
 * Days in the viewer's time zone, shared by the API routes (which get the zone as `?tz=`) and the widgets.
 * Sources count in their own zones, so local days can only be built from hourly (or finer) counts.
 */

/** The browser's own IANA zone. */
export function viewerZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** `value` as a zone name `Intl` accepts, else null. Request input goes through this. */
export function parseZone(value: unknown): string | null {
	if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return null;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: value });
		return value;
	} catch {
		return null;
	}
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Wall-clock time of `ms` in `zone`, written as if it were UTC (so plain arithmetic works on it). */
function wallClock(ms: number, zone: string): number {
	let f = formatters.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23'
		});
		formatters.set(zone, f);
	}
	const p: Record<string, number> = {};
	for (const part of f.formatToParts(ms)) p[part.type] = Number(part.value);
	return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute);
}

/** The YYYY-MM-DD that `ms` falls on in `zone`. */
export function dayInZone(ms: number, zone: string): string {
	return new Date(wallClock(ms, zone)).toISOString().slice(0, 10);
}

/** The instant at which clocks in `zone` read `wall` (a wall time written as UTC). Used for GA's `dateHour`. */
export function fromWallClock(wall: number, zone: string): number {
	const offset = (ms: number) => wallClock(ms, zone) - ms;
	const guess = wall - offset(wall);
	return wall - offset(guess);
}

/** True when `a` and `b` read the same clock all year, so their days are the same days. */
export function sameClock(a: string, b: string, now = Date.now()): boolean {
	const hour = now - (now % 3_600_000);
	return [0, 91, 182, 273].every((d) => wallClock(hour - d * 86_400_000, a) === wallClock(hour - d * 86_400_000, b));
}

/** Sum the named counts of timed rows into days of `zone`, oldest first. */
export function sumByDay<K extends string>(
	rows: { at: number; counts: Record<K, number> }[],
	zone: string
): { date: string; counts: Record<K, number> }[] {
	const days = new Map<string, Record<K, number>>();
	for (const row of rows) {
		if (!Number.isFinite(row.at)) continue;
		const date = dayInZone(row.at, zone);
		let sum = days.get(date);
		if (!sum) days.set(date, (sum = {} as Record<K, number>));
		for (const key of Object.keys(row.counts) as K[]) {
			const n = Number(row.counts[key]);
			sum[key] = (sum[key] ?? 0) + (Number.isFinite(n) ? n : 0);
		}
	}
	return [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, counts]) => ({ date, counts }));
}

/** True when a source that counted days in `bucketZone` (UTC if it says nothing) counted the viewer's days. */
export function countsLocalDays(bucketZone: string | null | undefined, viewer: string): boolean {
	return sameClock(parseZone(bucketZone) ?? 'UTC', viewer);
}

export interface NebulaKitTraffic {
	daily?: { day: string; views: number; signedIn?: number }[];
	hourly?: { hourKey: string; views: number; signedIn?: number }[];
}

/**
 * A NebulaKit summary's daily rows in the viewer's days. A current site asked with `tz` answers with
 * `bucketZone` and UTC-hour counters to build them from; otherwise its UTC days come back with `local: false`.
 */
export function nebulakitDays(
	summary: { bucketZone?: string; traffic?: NebulaKitTraffic | null } | null | undefined,
	viewer: string,
	now = Date.now()
): { daily: NonNullable<NebulaKitTraffic['daily']>; local: boolean } {
	const daily = summary?.traffic?.daily ?? [];
	if (sameClock(viewer, 'UTC')) return { daily, local: true };
	const hourly = summary?.traffic?.hourly ?? [];
	if (!summary?.bucketZone || !countsLocalDays(summary.bucketZone, viewer) || !hourly.length) return { daily, local: false };
	const today = dayInZone(now, viewer);
	const rows = sumByDay(
		hourly.map((h) => ({ at: Date.parse(`${h.hourKey}:00:00Z`), counts: { views: h.views, signedIn: h.signedIn ?? 0 } })),
		viewer
	)
		// The hours reach a little past both ends of the window.
		.filter((d) => d.date <= today)
		.map((d) => ({ day: d.date, views: d.counts.views, signedIn: d.counts.signedIn }));
	return { daily: rows, local: true };
}
