import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from './+server';

// The route keeps a module-level cache keyed by place, so each test uses its own coordinates.
function event(query: string, signedIn = true) {
	return {
		locals: { auth: vi.fn(async () => (signedIn ? { user: { login: 'alice' } } : null)) },
		url: new URL(`https://dashboard.test/api/weather/preview?${query}`)
	} as never;
}

const upstream = {
	current: {
		temperature_2m: 61.6,
		apparent_temperature: 58.2,
		relative_humidity_2m: 71.4,
		weather_code: 0,
		is_day: 1,
		wind_speed_10m: 7.5
	},
	daily: { temperature_2m_max: [66.4], temperature_2m_min: [49.5] }
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('/api/weather/preview', () => {
	it('answers 401 without a session and calls nothing upstream', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const res = await GET(event('lat=10&lon=10', false));
		expect(res.status).toBe(401);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('answers 400 for missing, blank, non-numeric or out-of-range coordinates', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		for (const q of ['', 'lat=10', 'lat=10&lon=', 'lat=abc&lon=10', 'lat=91&lon=10', 'lat=10&lon=-181', 'lat=Infinity&lon=10']) {
			expect((await GET(event(q))).status, q).toBe(400);
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('shapes a rounded answer in Fahrenheit and mph', async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(upstream)));
		vi.stubGlobal('fetch', fetchMock);
		const res = await GET(event('lat=20.1&lon=30.1'));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ temperature: 62, feelsLike: 58, humidity: 71, windSpeed: 8, high: 66, low: 50 });
		expect(typeof body.condition).toBe('string');
		const sent = new URL((fetchMock.mock.calls[0] as unknown as [URL])[0]);
		expect(sent.searchParams.get('temperature_unit')).toBe('fahrenheit');
		expect(sent.searchParams.get('latitude')).toBe('20.1');
	});

	it('answers a nearby repeat from the cache without a second upstream call', async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(upstream)));
		vi.stubGlobal('fetch', fetchMock);
		await GET(event('lat=21.001&lon=31.001'));
		await GET(event('lat=21.004&lon=31.004'));
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('gives null high and low when the daily block is missing', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ current: upstream.current }))));
		const body = await (await GET(event('lat=22&lon=32'))).json();
		expect(body.high).toBeNull();
		expect(body.low).toBeNull();
	});

	it('retries once when the first upstream call fails', async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new Error('dropped'))
			.mockResolvedValueOnce(new Response(JSON.stringify(upstream)));
		vi.stubGlobal('fetch', fetchMock);
		const res = await GET(event('lat=23&lon=33'));
		expect(res.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('answers 502 after two failures, and does not cache the failure', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 503 })));
		const bad = await GET(event('lat=24&lon=34'));
		expect(bad.status).toBe(502);
		expect(await bad.json()).toEqual({ error: 'Weather unavailable' });

		vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(upstream))));
		expect((await GET(event('lat=24&lon=34'))).status).toBe(200);
	});

	it('treats an answer without current conditions as a failure', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}))));
		expect((await GET(event('lat=25&lon=35'))).status).toBe(502);
	});
});
