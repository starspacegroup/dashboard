import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { findWeatherWidgetAt, looksLikePlaceQuery, newWeatherWidget, samePlace, searchPlaces, type Place } from './placeSearch';
import type { Widget } from '$lib/types/widget';

const boston: Place = { name: 'Boston', state: 'MA', country: 'US', lat: 42.36, lon: -71.06, timezone: 'America/New_York', displayName: 'Boston, MA, US' };

describe('placeSearch', () => {
	it('builds a weather widget with the location already set', () => {
		const w = newWeatherWidget(boston, 2, 5);
		expect(w.type).toBe('weather');
		expect(w.section).toBe(2);
		expect(w.config?.location).toMatchObject({ lat: 42.36, lon: -71.06, displayName: 'Boston, MA, US' });
	});

	it('finds an existing weather widget for the same place, not other kinds or places', () => {
		const here = newWeatherWidget(boston, 0, 1);
		const other = newWeatherWidget({ ...boston, lat: 40.7, lon: -74 }, 0, 2);
		const clock: Widget = { ...newWeatherWidget(boston, 0, 3), type: 'spacetime-clock' };
		expect(findWeatherWidgetAt([other, clock, here], { lat: 42.361, lon: -71.059 })).toBe(here);
		expect(findWeatherWidgetAt([other, clock], boston)).toBeUndefined();
	});

	it('samePlace is symmetric', () => {
		const a = { lat: 1, lon: 1 };
		const b = { lat: 1.04, lon: 0.97 };
		expect(samePlace(a, b)).toBe(samePlace(b, a));
		expect(samePlace(a, { lat: 1.2, lon: 1 })).toBe(false);
	});

	it('always has places or a notice, and only calls it a failure when the request failed', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.string(),
				fc.integer({ min: 200, max: 599 }),
				fc.oneof(
					fc.array(fc.constant(boston), { maxLength: 3 }).map((results) => JSON.stringify({ results })),
					fc.constant('{"error":"Failed to geocode location"}'),
					fc.constant('<html>Bad gateway</html>')
				),
				async (query, status, body) => {
					const ok = status < 300;
					const answer = await searchPlaces(query, async () =>
						// 204/205/304 may not carry a body
						new Response([204, 205, 304].includes(status) ? null : body, { status })
					);
					const readable = ok && ![204, 205].includes(status) && body.startsWith('{"results"');
					expect(answer.failed).toBe(!readable);
					expect(answer.places.length > 0).toBe(answer.notice === '');
					if (answer.failed) expect(answer.places).toEqual([]);
				}
			)
		);
	});

	it('reports an unreachable server as a failure', async () => {
		const answer = await searchPlaces('boston', async () => {
			throw new TypeError('Failed to fetch');
		});
		expect(answer).toMatchObject({ places: [], failed: true });
	});

	it('looks up places for plain text, not shortcuts or tiny input', () => {
		expect(looksLikePlaceQuery('bo', ['g', 'am'])).toBe(false);
		expect(looksLikePlaceQuery('g best pizza', ['g', 'am'])).toBe(false);
		expect(looksLikePlaceQuery('boston', ['g', 'am'])).toBe(true);
		expect(looksLikePlaceQuery('new york', ['g', 'am'])).toBe(true);
	});
});
