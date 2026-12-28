import type { Widget } from '$lib/types/widget';

/** A place the geocoder found, in the shape `/api/geocode` returns it. */
export interface Place {
	name: string;
	state: string;
	country: string;
	lat: number;
	lon: number;
	timezone?: string;
	displayName: string;
}

/** Two weather widgets closer than this (degrees, about 5 km) are the same place. */
const SAME_PLACE_DEGREES = 0.05;

export function samePlace(a: { lat: number; lon: number }, b: { lat: number; lon: number }): boolean {
	return Math.abs(a.lat - b.lat) <= SAME_PLACE_DEGREES && Math.abs(a.lon - b.lon) <= SAME_PLACE_DEGREES;
}

/** The weather widget already showing this place, if any. */
export function findWeatherWidgetAt(list: Widget[], place: { lat: number; lon: number }): Widget | undefined {
	return list.find((w) => w.type === 'weather' && w.config?.location && samePlace(w.config.location, place));
}

/** A new weather widget already pointed at `place`, so it needs no setup step. */
export function newWeatherWidget(place: Place, section: number, now = Date.now()): Widget {
	return {
		id: `weather-${now}`,
		type: 'weather',
		title: 'Weather',
		section,
		order: 0, // the store assigns the real order
		size: { width: 300, height: 200 },
		config: {
			location: {
				name: place.name,
				state: place.state,
				country: place.country,
				lat: place.lat,
				lon: place.lon,
				displayName: place.displayName,
				timezone: place.timezone
			}
		}
	};
}

/** What a place search came back with. `notice` is set whenever there is nothing to list. */
export interface PlaceSearchAnswer {
	places: Place[];
	notice: string;
	failed: boolean;
}

/**
 * Ask the geocoder for `query`. A failed request is reported as a failure, never
 * as "no matches".
 */
export async function searchPlaces(query: string, fetcher: typeof fetch = fetch): Promise<PlaceSearchAnswer> {
	try {
		const res = await fetcher(`/api/geocode?q=${encodeURIComponent(query)}`);
		if (res.ok) {
			const data = await res.json();
			if (Array.isArray(data.results)) {
				const places = data.results as Place[];
				const notice = places.length ? '' : `No places match “${query.trim()}”.`;
				return { places, notice, failed: false };
			}
		}
	} catch {
		// offline, timed out or not JSON: the same answer as an error status
	}
	return { places: [], notice: 'Place search failed. Check your connection and try again.', failed: true };
}

/**
 * Whether the text is worth looking up as a place. Short text and "g hello"-style
 * search shortcuts are not: the first matches everything, the second is a command.
 */
export function looksLikePlaceQuery(query: string, shortcuts: string[]): boolean {
	const q = query.trim();
	if (q.length < 3) return false;
	const m = q.toLowerCase().match(/^(\w+)\s+(.+)$/);
	if (m && shortcuts.includes(m[1])) return false;
	return true;
}
