/** Rebuild a GA report's days in the viewer's zone from its hourly rows (GA counts in the property's zone). */
import { fromWallClock, sumByDay } from './localTime';

/** Counts of events: hours add up exactly. */
const ADDITIVE = new Set(['sessions', 'screenPageViews', 'eventCount', 'newUsers', 'conversions', 'engagedSessions']);
/** Per-session figures: hours combine exactly when weighted by their sessions. */
const PER_SESSION = new Set(['bounceRate', 'engagementRate', 'averageSessionDuration', 'screenPageViewsPerSession']);

/** Anything else (user counts) can't be rebuilt from hours, so it keeps the property's days. */
export function canRebuild(metric: string): boolean {
	return ADDITIVE.has(metric) || PER_SESSION.has(metric);
}

export interface GaHour {
	/** GA's `dateHour`, YYYYMMDDHH in the property's zone. */
	dateHour: string;
	/** Must include `sessions` when any per-session metric is asked for. */
	values: Record<string, number>;
}

export type GaRow = Record<string, string | number>;

/**
 * Days `from`..`to` (inclusive) in `zone`. `propertyRows` are the report by property day; metrics that
 * cannot be rebuilt are copied from the row with the same date.
 */
export function rebuildRows(
	hours: GaHour[],
	propertyRows: GaRow[],
	metrics: string[],
	propertyZone: string,
	zone: string,
	from: string,
	to: string
): GaRow[] {
	const weighted = metrics.filter((m) => PER_SESSION.has(m));
	const timed = hours.map((h) => {
		const m = h.dateHour.match(/^(\d{4})(\d{2})(\d{2})(\d{2})$/);
		const at = m ? fromWallClock(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]), propertyZone) : NaN;
		const counts: Record<string, number> = { sessions: h.values.sessions ?? 0 };
		for (const name of metrics) {
			if (ADDITIVE.has(name)) counts[name] = h.values[name] ?? 0;
			else if (PER_SESSION.has(name)) counts[name] = (h.values[name] ?? 0) * (h.values.sessions ?? 0);
		}
		return { at, counts };
	});
	const byDate = new Map(propertyRows.map((r) => [String(r.date), r]));
	return sumByDay(timed, zone)
		.filter((d) => d.date >= from && d.date <= to)
		.map(({ date, counts }) => {
			const row: GaRow = { date };
			for (const name of metrics) {
				if (weighted.includes(name)) row[name] = counts.sessions ? counts[name] / counts.sessions : 0;
				else if (ADDITIVE.has(name)) row[name] = counts[name] ?? 0;
				else row[name] = byDate.get(date)?.[name] ?? 0;
			}
			return row;
		});
}

/** Window totals for rebuilt rows. Metrics that can't be rebuilt keep the report's own total. */
export function rebuiltTotals(rows: GaRow[], hours: Record<string, number>[], metrics: string[], reportTotals: Record<string, number>): Record<string, number> {
	const totals: Record<string, number> = {};
	for (const name of metrics) {
		if (ADDITIVE.has(name)) totals[name] = rows.reduce((a, r) => a + Number(r[name]), 0);
		else if (PER_SESSION.has(name)) {
			const sessions = hours.reduce((a, h) => a + h.sessions, 0);
			totals[name] = sessions ? hours.reduce((a, h) => a + h[name] * h.sessions, 0) / sessions : 0;
		} else totals[name] = reportTotals[name] ?? 0;
	}
	return totals;
}
