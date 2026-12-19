import { describe, it, expect } from 'vitest';
import { findWeatherWidgetAt, looksLikePlaceQuery, newWeatherWidget, samePlace, type Place } from './placeSearch';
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

	it('looks up places for plain text, not shortcuts or tiny input', () => {
		expect(looksLikePlaceQuery('bo', ['g', 'am'])).toBe(false);
		expect(looksLikePlaceQuery('g best pizza', ['g', 'am'])).toBe(false);
		expect(looksLikePlaceQuery('boston', ['g', 'am'])).toBe(true);
		expect(looksLikePlaceQuery('new york', ['g', 'am'])).toBe(true);
	});
});
