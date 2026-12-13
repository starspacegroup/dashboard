import { describe, it, expect } from 'vitest';
import { clockRings } from './spacetimeClock';

const LEWISTON = { lat: 44.0992, lon: -70.2185 };

describe('clockRings', () => {
	it('puts mid-December 175 days round the northern year, as the website shows (172°)', () => {
		const r = clockRings(new Date('2026-12-13T12:53:00Z'), LEWISTON.lat, LEWISTON.lon);
		expect(Math.round(r.dateAngle)).toBe(172);
		expect(r.south).toBe(false);
	});

	it('starts the southern year at the December solstice', () => {
		const r = clockRings(new Date('2026-12-22T00:00:00Z'), -33.87, 151.21);
		expect(r.south).toBe(true);
		expect(r.dateAngle).toBeGreaterThanOrEqual(0);
		expect(r.dateAngle).toBeLessThan(2);
		// the same instant is nearly half a year round in the north
		expect(clockRings(new Date('2026-12-22T00:00:00Z'), 33.87, 151.21).dateAngle).toBeGreaterThan(170);
	});

	it('is at the top of the time ring at solar noon and a quarter turn six hours later', () => {
		const noon = clockRings(new Date('2026-12-13T12:00:00Z'), LEWISTON.lat, LEWISTON.lon).solarNoon;
		const at = (offsetHours: number) =>
			clockRings(new Date(noon.getTime() + offsetHours * 3600000), LEWISTON.lat, LEWISTON.lon).timeAngle;
		expect(at(0)).toBeCloseTo(0, 0);
		expect(at(6)).toBeCloseTo(89.75, 0);
		expect(at(12)).toBeCloseTo(179.5, 0);
		expect(at(23.9)).toBeLessThan(359);
	});

	it('draws daylight as an arc centred on the top, about 9 hours wide in a Maine December', () => {
		const r = clockRings(new Date('2026-12-13T15:00:00Z'), LEWISTON.lat, LEWISTON.lon);
		if (r.day === 'all' || r.day === 'none') throw new Error('expected an arc');
		expect((r.day.from + r.day.to) / 2).toBeCloseTo(360, 5);
		const hours = ((r.day.to - r.day.from) / 360) * 24;
		expect(hours).toBeGreaterThan(8.7);
		expect(hours).toBeLessThan(9.2);
	});

	it('reports polar night and midnight sun', () => {
		expect(clockRings(new Date('2026-12-13T12:00:00Z'), 78.2, 15.6).day).toBe('none');
		expect(clockRings(new Date('2026-06-21T12:00:00Z'), 78.2, 15.6).day).toBe('all');
	});
});
