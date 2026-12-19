import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getWeatherFromWMO } from '$lib/server/wmo';

/**
 * Current conditions only, for the command palette's place preview. The full
 * /api/weather answer (10-day hourly forecast, sun and moon, NWS alerts, a
 * place-name lookup) is several upstream calls; a preview needs one small one,
 * so it can appear as fast as the user stops typing.
 */

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 200;
const cache = new Map<string, { at: number; body: Preview }>();

interface Preview {
	temperature: number;
	feelsLike: number;
	humidity: number;
	windSpeed: number;
	high: number | null;
	low: number | null;
	condition: string;
	description: string;
	icon: string;
}

function coord(raw: string | null, limit: number): number | null {
	if (raw === null || raw.trim() === '') return null;
	const n = Number(raw);
	return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function setCache(key: string, body: Preview) {
	cache.delete(key);
	cache.set(key, { at: Date.now(), body });
	while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
}

async function fetchOnce(lat: number, lon: number): Promise<Preview> {
	const u = new URL('https://api.open-meteo.com/v1/forecast');
	u.searchParams.set('latitude', String(lat));
	u.searchParams.set('longitude', String(lon));
	u.searchParams.set('current', 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m');
	u.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min');
	u.searchParams.set('temperature_unit', 'fahrenheit');
	u.searchParams.set('wind_speed_unit', 'mph');
	u.searchParams.set('timezone', 'auto');
	u.searchParams.set('forecast_days', '1');
	const res = await fetch(u, { headers: { Accept: 'application/json', 'User-Agent': 'StarspaceDashboard/1.0' }, signal: AbortSignal.timeout(5000) });
	if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
	const d = await res.json();
	const c = d.current;
	if (!c || typeof c.temperature_2m !== 'number') throw new Error('no current conditions');
	const info = getWeatherFromWMO(c.weather_code, c.is_day === 0);
	return {
		temperature: Math.round(c.temperature_2m),
		feelsLike: Math.round(c.apparent_temperature ?? c.temperature_2m),
		humidity: Math.round(c.relative_humidity_2m ?? 0),
		windSpeed: Math.round(c.wind_speed_10m ?? 0),
		high: typeof d.daily?.temperature_2m_max?.[0] === 'number' ? Math.round(d.daily.temperature_2m_max[0]) : null,
		low: typeof d.daily?.temperature_2m_min?.[0] === 'number' ? Math.round(d.daily.temperature_2m_min[0]) : null,
		condition: info.condition,
		description: info.description,
		icon: info.icon
	};
}

export const GET: RequestHandler = async ({ url, locals }) => {
	const session = await locals.auth();
	if (!session?.user) return json({ error: 'Authentication required' }, { status: 401 });

	const lat = coord(url.searchParams.get('lat'), 90);
	const lon = coord(url.searchParams.get('lon'), 180);
	if (lat === null || lon === null) return json({ error: 'Invalid lat/lon' }, { status: 400 });

	// Two decimals is about a kilometre: close enough to share an answer.
	const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < TTL_MS) return json(hit.body);

	// One quick retry: a single dropped upstream call shouldn't read as "unavailable".
	let body: Preview | undefined;
	for (let attempt = 0; attempt < 2 && !body; attempt++) {
		try {
			body = await fetchOnce(lat, lon);
		} catch (err) {
			if (attempt === 1) console.error('weather preview failed:', err);
		}
	}
	if (!body) return json({ error: 'Weather unavailable' }, { status: 502 });
	setCache(key, body);
	return json(body);
};
