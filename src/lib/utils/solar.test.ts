import { describe, it, expect } from 'vitest';
import { sunTimes } from './solar';

const minutesBetween = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) / 60000;

describe('sunTimes', () => {
	it('matches known sunrise and sunset for Lewiston, Maine in December', () => {
		// SunCalc / timeanddate: 07:08 EST (12:08 UTC) and 16:03 EST (21:03 UTC)
		const t = sunTimes(new Date('2026-12-13T15:00:00Z'), 44.0992, -70.2185);
		expect(minutesBetween(t.sunrise, new Date('2026-12-13T12:08:00Z'))).toBeLessThan(3);
		expect(minutesBetween(t.sunset, new Date('2026-12-13T21:03:00Z'))).toBeLessThan(3);
	});

	it('puts solar noon near 12:00 UTC on the prime meridian and sets the day symmetric around it', () => {
		const t = sunTimes(new Date('2026-03-20T12:00:00Z'), 0, 0);
		expect(minutesBetween(t.solarNoon, new Date('2026-03-20T12:00:00Z'))).toBeLessThan(10);
		const before = t.solarNoon.getTime() - t.sunrise.getTime();
		const after = t.sunset.getTime() - t.solarNoon.getTime();
		expect(Math.abs(before - after)).toBeLessThan(1000);
		// about 12 hours of daylight at the equinox
		expect((t.sunset.getTime() - t.sunrise.getTime()) / 3600000).toBeGreaterThan(11.9);
		expect((t.sunset.getTime() - t.sunrise.getTime()) / 3600000).toBeLessThan(12.3);
	});

	it('has no sunrise or sunset in polar night and midnight sun', () => {
		const night = sunTimes(new Date('2026-12-13T12:00:00Z'), 78.2, 15.6);
		expect(Number.isNaN(night.sunrise.getTime())).toBe(true);
		expect(Number.isNaN(night.sunset.getTime())).toBe(true);
		const midnightSun = sunTimes(new Date('2026-06-21T12:00:00Z'), 78.2, 15.6);
		expect(Number.isNaN(midnightSun.sunrise.getTime())).toBe(true);
	});

	it('swaps the seasons in the southern hemisphere', () => {
		const length = (lat: number) => {
			const t = sunTimes(new Date('2026-12-21T12:00:00Z'), lat, 0);
			return t.sunset.getTime() - t.sunrise.getTime();
		};
		expect(length(-40)).toBeGreaterThan(length(40));
	});
});
