export type TemperatureUnit = 'celsius' | 'fahrenheit';

/** The dashboard-wide unit, set in Settings and synced across devices. */
export const TEMPERATURE_UNIT_KEY = 'dashboard-temp-unit-global';

/**
 * What a dashboard with no saved unit shows. The weather widgets and both
 * settings panels read this, so the panels can't highlight a unit the widgets
 * aren't drawing.
 */
export const DEFAULT_TEMPERATURE_UNIT: TemperatureUnit = 'celsius';

export function globalUnit(saved: string | null): TemperatureUnit {
	if (saved === null) return DEFAULT_TEMPERATURE_UNIT;
	return saved === 'celsius' ? 'celsius' : 'fahrenheit';
}

/** Weather payloads are always Fahrenheit; this is the whole number to show. */
export function inUnit(fahrenheit: number, unit: TemperatureUnit): number {
	return unit === 'celsius' ? Math.round(((fahrenheit - 32) * 5) / 9) : fahrenheit;
}
