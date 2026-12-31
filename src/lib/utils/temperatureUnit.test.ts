import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { DEFAULT_TEMPERATURE_UNIT, globalUnit, inUnit } from './temperatureUnit';

describe('temperature unit', () => {
	it('keeps a saved choice and falls back to the default only when there is none', () => {
		expect(globalUnit('celsius')).toBe('celsius');
		expect(globalUnit('fahrenheit')).toBe('fahrenheit');
		expect(globalUnit(null)).toBe(DEFAULT_TEMPERATURE_UNIT);
	});

	it('leaves Fahrenheit readings alone', () => {
		fc.assert(fc.property(fc.integer(), (f) => inUnit(f, 'fahrenheit') === f));
	});

	it('converts to Celsius within rounding', () => {
		fc.assert(
			fc.property(fc.integer({ min: -200, max: 200 }), (f) => {
				const c = inUnit(f, 'celsius');
				return Number.isInteger(c) && Math.abs(c - ((f - 32) * 5) / 9) <= 0.5;
			})
		);
	});
});
