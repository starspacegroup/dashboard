import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatUtcOffset, newestWeather } from './dataTable';

const payload = (temperature: number, timestamp: number) =>
	JSON.stringify({ temperature, timestamp });

describe('newestWeather', () => {
	it('is null when no weather widget has cached anything', () => {
		expect(newestWeather([])).toBeNull();
		expect(newestWeather([['dashboard-widgets', payload(1, 1)]])).toBeNull();
		expect(newestWeather([['dashboard-weather-data-a', 'not json']])).toBeNull();
		expect(newestWeather([['dashboard-weather-data-a', null]])).toBeNull();
	});

	it('never mirrors a command palette preview, however fresh', () => {
		fc.assert(
			fc.property(fc.nat(), fc.nat(), (real, preview) => {
				const got = newestWeather([
					['dashboard-weather-data-preview-new-paris', payload(2, preview)],
					['dashboard-weather-data-a', payload(1, real)]
				]);
				expect(got?.temperature).toBe(1);
			})
		);
	});

	it('picks the latest timestamp whatever order the keys come in', () => {
		fc.assert(
			fc.property(fc.uniqueArray(fc.nat(), { minLength: 1, maxLength: 8 }), (stamps) => {
				const got = newestWeather(
					stamps.map((t, i) => [`dashboard-weather-data-${i}`, payload(i, t)] as const)
				);
				expect(got?.timestamp).toBe(Math.max(...stamps));
			})
		);
	});
});

describe('formatUtcOffset', () => {
	it('keeps half and quarter hours, and writes UTC as zero', () => {
		expect(formatUtcOffset(19800)).toBe('+5:30');
		expect(formatUtcOffset(20700)).toBe('+5:45');
		expect(formatUtcOffset(-12600)).toBe('-3:30');
		expect(formatUtcOffset(0)).toBe('+0:00');
	});

	it('round-trips every whole-minute offset', () => {
		fc.assert(
			fc.property(fc.integer({ min: -840, max: 840 }), (minutes) => {
				const m = /^([+-])(\d+):(\d\d)$/.exec(formatUtcOffset(minutes * 60))!;
				const back = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
				expect(back).toBe(minutes);
			})
		);
	});
});
