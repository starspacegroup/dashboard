import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canRebuild, rebuildRows, rebuiltTotals } from './gaLocal';
import { nebulakitDays } from './localTime';

describe('GA days in the viewer zone', () => {
	const hours = [
		// 01:00 UTC on the 23rd is the evening of the 22nd in Phoenix.
		{ dateHour: '2026122301', values: { sessions: 2, bounceRate: 1 } },
		{ dateHour: '2026122220', values: { sessions: 6, bounceRate: 0 } }
	];

	it('moves hours onto the local day and weights rates by sessions', () => {
		const rows = rebuildRows(hours, [{ date: '2026-12-22', totalUsers: 5 }], ['sessions', 'bounceRate', 'totalUsers'], 'UTC', 'America/Phoenix', '2026-12-01', '2026-12-31');
		expect(rows).toEqual([{ date: '2026-12-22', sessions: 8, bounceRate: 0.25, totalUsers: 5 }]);
		expect(rebuiltTotals(rows, hours.map((h) => h.values), ['sessions', 'bounceRate', 'totalUsers'], { totalUsers: 9 })).toEqual({ sessions: 8, bounceRate: 0.25, totalUsers: 9 });
	});

	it('does not claim to rebuild user counts', () => {
		expect(canRebuild('totalUsers')).toBe(false);
		expect(canRebuild('screenPageViews')).toBe(true);
	});

	it('keeps every session inside a wide window', () => {
		const hour = fc.record({ d: fc.integer({ min: 2, max: 27 }), h: fc.integer({ min: 0, max: 23 }), sessions: fc.nat(500) });
		fc.assert(
			fc.property(fc.array(hour), (list) => {
				const data = list.map((x) => ({ dateHour: `202606${String(x.d).padStart(2, '0')}${String(x.h).padStart(2, '0')}`, values: { sessions: x.sessions } }));
				const rows = rebuildRows(data, [], ['sessions'], 'Asia/Kolkata', 'America/Phoenix', '2026-05-30', '2026-06-30');
				expect(rows.reduce((a, r) => a + Number(r.sessions), 0)).toBe(list.reduce((a, x) => a + x.sessions, 0));
			})
		);
	});
});

describe('NebulaKit days in the viewer zone', () => {
	const now = Date.parse('2026-12-22T20:00:00Z');
	const traffic = { daily: [{ day: '2026-12-23', views: 4 }], hourly: [{ hourKey: '2026-12-23T02', views: 4 }] };

	it('builds local days from a current site', () => {
		const out = nebulakitDays({ bucketZone: 'America/Phoenix', traffic }, 'America/Phoenix', Date.parse('2026-12-23T03:00:00Z'));
		expect(out).toEqual({ daily: [{ day: '2026-12-22', views: 4, signedIn: 0 }], local: true });
	});

	it('says so when an older site only has UTC days', () => {
		expect(nebulakitDays({ traffic }, 'America/Phoenix', now)).toEqual({ daily: traffic.daily, local: false });
		expect(nebulakitDays({ traffic }, 'UTC', now).local).toBe(true);
	});
});
