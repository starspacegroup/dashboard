// The pure half of the Data Table widget: which weather cache it mirrors, and how
// it writes a UTC offset.

const WEATHER_CACHE_PREFIX = 'dashboard-weather-data';
// The command palette's throwaway preview widgets cache under this prefix. They
// are places the user is only looking at, so they are never mirrored.
const PREVIEW_CACHE_PREFIX = `${WEATHER_CACHE_PREFIX}-preview-`;

/** The freshest cached weather payload from any real weather widget, or null. */
export function newestWeather<T extends { temperature: number; timestamp?: number }>(
	entries: Iterable<readonly [key: string, raw: string | null]>
): T | null {
	let newest: T | null = null;
	for (const [key, raw] of entries) {
		if (!key.startsWith(WEATHER_CACHE_PREFIX) || key.startsWith(PREVIEW_CACHE_PREFIX)) continue;
		try {
			const parsed = JSON.parse(raw ?? '') as T;
			if (typeof parsed?.temperature !== 'number') continue;
			if (!newest || (parsed.timestamp ?? 0) > (newest.timestamp ?? 0)) newest = parsed;
		} catch {
			// unparseable entry — skip it
		}
	}
	return newest;
}

/** Seconds east of UTC as `+5:30`, `-7:00` or `+0:00`. */
export function formatUtcOffset(seconds: number): string {
	const minutes = Math.round(Math.abs(seconds) / 60);
	const sign = seconds < 0 && minutes > 0 ? '-' : '+';
	return `${sign}${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
