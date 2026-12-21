import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from './+server';

function event(query: string, signedIn = true) {
	return {
		locals: { auth: vi.fn(async () => (signedIn ? { user: { login: 'alice' } } : null)) },
		url: new URL(`https://dashboard.test/api/weather/preview?${query}`)
	} as never;
}

const forecast = {
	current: {
		temperature_2m: 61.6,
		apparent_temperature: 58.2,
		relative_humidity_2m: 40.4,
		weather_code: 0,
		is_day: 1,
		wind_speed_10m: 7.5
	},
	daily: { temperature_2m_max: [70.2], temperature_2m_min: [48.7] }
};

afterEach(() => vi.unstubAllGlobals());

describe('/api/weather/preview', () => {
	it('answers 401 without a session and sends nothing upstream', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const res = await GET(event('lat=1&lon=1', false));
		expect(res.status).toBe(401);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each(['', 'lat=44.1', 'lon=-70.2', 'lat=91&lon=0', 'lat=0&lon=181', 'lat=abc&lon=1', 'lat=%20&lon=1'])(
		'rejects bad coordinates (%s) with 400',
		async (query) => {
			const fetchMock = vi.fn();
			vi.stubGlobal('fetch', fetchMock);
			const res = await GET(event(query));
			expect(res.status).toBe(400);
			expect(fetchMock).not.toHaveBeenCalled();
		}
	);

	it('rounds the current conditions and serves a repeat from the cache', async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(forecast)));
		vi.stubGlobal('fetch', fetchMock);
		const body = await (await GET(event('lat=10.001&lon=20.001'))).json();
		expect(body).toMatchObject({ temperature: 62, feelsLike: 58, humidity: 40, windSpeed: 8, high: 70, low: 49 });
		// About a kilometre away shares the answer.
		const again = await (await GET(event('lat=10.002&lon=20.003'))).json();
		expect(again).toEqual(body);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('retries once after a dropped upstream call', async () => {
		let calls = 0;
		const fetchMock = vi.fn(async () => {
			calls++;
			return calls === 1 ? new Response('down', { status: 503 }) : new Response(JSON.stringify(forecast));
		});
		vi.stubGlobal('fetch', fetchMock);
		const res = await GET(event('lat=11&lon=21'));
		expect(res.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('answers 502 when both tries fail, and does not cache the failure', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
		expect((await GET(event('lat=12&lon=22'))).status).toBe(502);
		vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(forecast))));
		expect((await GET(event('lat=12&lon=22'))).status).toBe(200);
	});
});
