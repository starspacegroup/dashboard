import { decode, encode } from '@auth/core/jwt';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

import { GET } from './+server';

function event(signedIn = true, cookie?: string) {
	return {
		locals: { auth: vi.fn(async () => (signedIn ? { user: { login: 'alice' } } : null)) },
		cookies: { get: () => cookie }
	} as never;
}

const fetchMock = vi.fn();

beforeEach(() => {
	mockEnv.SPOTIFY_CLIENT_ID = 'id';
	mockEnv.SPOTIFY_CLIENT_SECRET = 'secret';
	mockEnv.SPOTIFY_REFRESH_TOKEN = 'refresh';
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const tokenOk = () => new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
const noContent = () => new Response(null, { status: 204 });

describe('/api/spotify', () => {
	it('answers 401 without a session', async () => {
		const res = await GET(event(false));
		expect(res.status).toBe(401);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each(['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET', 'SPOTIFY_REFRESH_TOKEN'])(
		'reports not configured when %s is blank, without calling Spotify',
		async (key) => {
			mockEnv[key] = '  ';
			const res = await GET(event());
			expect(await res.json()).toEqual({ configured: false });
			expect(fetchMock).not.toHaveBeenCalled();
		}
	);

	it('reports the signed-in user as connected only for their own stored token', async () => {
		delete mockEnv.SPOTIFY_REFRESH_TOKEN;
		mockEnv.AUTH_SECRET = 'test-auth-secret';
		const stored = (login: string) =>
			encode({
				token: { login, refreshToken: 'r' },
				secret: 'test-auth-secret',
				salt: 'spotify-token'
			});
		const answer = async (cookie?: string) => (await GET(event(true, cookie))).json();

		for (const cookie of [undefined, 'garbage', await stored('bob')]) {
			expect(await answer(cookie)).toEqual({ configured: true, connected: false });
		}
		delete mockEnv.AUTH_SECRET;
		expect(await answer()).toEqual({ configured: false });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	// With or without a shared player: a user's own sign-in wins.
	it.each(['refresh', ''])(
		'shows a signed-in user their own player and playlists (shared token "%s")',
		async (shared) => {
			mockEnv.SPOTIFY_REFRESH_TOKEN = shared;
			mockEnv.AUTH_SECRET = 'test-auth-secret';
			const cookie = await encode({
				token: { login: 'alice', accessToken: 'mine', refreshToken: 'r' },
				secret: 'test-auth-secret',
				salt: 'spotify-token'
			});
			fetchMock
				.mockResolvedValueOnce(
					new Response(JSON.stringify({ is_playing: true, item: { type: 'track', name: 'Song' } }))
				)
				.mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ name: 'Mix' }] })));

			expect(await (await GET(event(true, cookie))).json()).toMatchObject({
				configured: true,
				playing: true,
				track: { name: 'Song' },
				playlists: [{ name: 'Mix', image: null, url: null }]
			});
			delete mockEnv.AUTH_SECRET;
			expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
				expect.stringContaining('/currently-playing'),
				expect.stringContaining('/me/playlists')
			]);
			for (const [, init] of fetchMock.mock.calls) {
				expect(init.headers.Authorization).toBe('Bearer mine');
			}
		}
	);

	it("never uses another user's stored token", async () => {
		mockEnv.AUTH_SECRET = 'test-auth-secret';
		await fc.assert(
			fc.asyncProperty(
				fc.string({ minLength: 1 }).filter((login) => login !== 'alice'),
				async (login) => {
					const cookie = await encode({
						token: { login, accessToken: 'theirs', refreshToken: 'their-refresh' },
						secret: 'test-auth-secret',
						salt: 'spotify-token'
					});
					fetchMock.mockReset();
					fetchMock.mockImplementation(async () => tokenOk());
					await GET(event(true, cookie));
					expect(JSON.stringify(fetchMock.mock.calls)).not.toMatch(/theirs|their-refresh/);
				}
			),
			{ numRuns: 25 }
		);
		delete mockEnv.AUTH_SECRET;
	});

	it('refreshes a rejected user token once, saves it, and asks to connect if that fails', async () => {
		delete mockEnv.SPOTIFY_REFRESH_TOKEN;
		mockEnv.AUTH_SECRET = 'test-auth-secret';
		const key = { secret: 'test-auth-secret', salt: 'spotify-token' };
		const cookie = await encode({
			token: { login: 'alice', accessToken: 'old', refreshToken: 'r' },
			...key
		});
		const set = vi.fn();
		const answer = async () =>
			(
				await GET({
					locals: { auth: async () => ({ user: { login: 'alice' } }) },
					cookies: { get: () => cookie, set },
					url: new URL('https://dash.test/api/spotify')
				} as never)
			).json();
		const rejected = () => new Response('{}', { status: 401 });

		fetchMock
			.mockResolvedValueOnce(rejected())
			.mockResolvedValueOnce(tokenOk())
			.mockResolvedValueOnce(noContent())
			.mockResolvedValueOnce(new Response('{}', { status: 403 }));
		expect(await answer()).toEqual({ configured: true, playing: false, playlists: [] });
		expect(fetchMock.mock.calls[1][1].body.toString()).toBe(
			'grant_type=refresh_token&refresh_token=r'
		);
		expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer at');
		expect(await decode({ token: set.mock.calls[0][1], ...key })).toMatchObject({
			login: 'alice',
			accessToken: 'at',
			refreshToken: 'r'
		});

		fetchMock
			.mockResolvedValueOnce(rejected())
			.mockResolvedValueOnce(new Response('{}', { status: 400 }));
		expect(await answer()).toEqual({ configured: true, connected: false });
		expect(set).toHaveBeenCalledTimes(1);
		delete mockEnv.AUTH_SECRET;
	});

	it.each([200, 400])('offers sign-in on the shared player (token swap %i)', async (status) => {
		mockEnv.SPOTIFY_REFRESH_TOKEN = 'offer-' + status;
		mockEnv.AUTH_SECRET = 'test-auth-secret';
		fetchMock
			.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'at' }), { status }))
			.mockResolvedValueOnce(noContent())
			.mockResolvedValueOnce(new Response('{}'));
		expect(await (await GET(event())).json()).toMatchObject({ canConnect: true });
		delete mockEnv.AUTH_SECRET;
	});

	it('returns the current track', async () => {
		fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					is_playing: true,
					item: {
						type: 'track',
						name: 'Song',
						artists: [{ name: 'A' }, { name: 'B' }],
						album: { name: 'Album', images: [{ url: 'http://img/1' }] },
						external_urls: { spotify: 'http://open/1' }
					}
				}),
				{ status: 200 }
			)
		);
		const body = await (await GET(event())).json();
		expect(body).toEqual({
			configured: true,
			playing: true,
			playlists: [],
			track: {
				name: 'Song',
				artists: 'A, B',
				album: 'Album',
				image: 'http://img/1',
				url: 'http://open/1'
			}
		});
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Basic ' + btoa('id:secret'));
		expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer at');
	});

	it('reads env per request', async () => {
		mockEnv.SPOTIFY_CLIENT_ID = '';
		expect(await (await GET(event())).json()).toEqual({ configured: false });
		mockEnv.SPOTIFY_CLIENT_ID = 'id';
		fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(noContent());
		expect((await (await GET(event())).json()).configured).toBe(true);
	});

	it('reports nothing playing on 204', async () => {
		fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(noContent());
		expect(await (await GET(event())).json()).toEqual({
			configured: true,
			playing: false,
			playlists: []
		});
	});

	it('returns the recent playlists, even when nothing is playing', async () => {
		fetchMock
			.mockResolvedValueOnce(tokenOk())
			.mockResolvedValueOnce(noContent())
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						items: [
							{ name: 'Mix', images: [{ url: 'http://img/p' }], external_urls: { spotify: 'http://open/p' } },
							null,
							{ name: 'Bare', images: null }
						]
					}),
					{ status: 200 }
				)
			);
		const body = await (await GET(event())).json();
		expect(body.playlists).toEqual([
			{ name: 'Mix', image: 'http://img/p', url: 'http://open/p' },
			{ name: 'Bare', image: null, url: null }
		]);
		expect(fetchMock.mock.calls[2][0]).toContain('/v1/me/playlists');
		expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer at');
	});

	it('leaves playlists empty, not failed, when Spotify refuses them (missing scope)', async () => {
		fetchMock
			.mockResolvedValueOnce(tokenOk())
			.mockResolvedValueOnce(noContent())
			.mockResolvedValueOnce(new Response('{}', { status: 403 }));
		const res = await GET(event());
		expect(res.status).toBe(200);
		expect((await res.json()).playlists).toEqual([]);
	});

	it('treats a non-track item (podcast, ad) as nothing playing', async () => {
		fetchMock
			.mockResolvedValueOnce(tokenOk())
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ is_playing: true, item: { type: 'episode' } }), {
					status: 200
				})
			);
		expect(await (await GET(event())).json()).toEqual({
			configured: true,
			playing: false,
			playlists: []
		});
	});

	it('answers 502 when Spotify rejects the credentials', async () => {
		fetchMock.mockResolvedValueOnce(new Response('{}', { status: 400 }));
		expect((await GET(event())).status).toBe(502);
	});

	it('answers 502 when Spotify errors on the player call', async () => {
		fetchMock
			.mockResolvedValueOnce(tokenOk())
			.mockResolvedValueOnce(new Response('{}', { status: 500 }));
		expect((await GET(event())).status).toBe(502);
	});

	describe('access token reuse', () => {
		const tokenLong = () =>
			new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200 });

		it('swaps the refresh token once, then reuses the access token', async () => {
			mockEnv.SPOTIFY_REFRESH_TOKEN = 'reuse-a';
			fetchMock
				.mockResolvedValueOnce(tokenLong())
				.mockResolvedValueOnce(noContent())
				.mockResolvedValueOnce(new Response('{}', { status: 200 }))
				.mockResolvedValueOnce(noContent())
				.mockResolvedValueOnce(new Response('{}', { status: 200 }));
			await GET(event());
			await GET(event());
			const urls = fetchMock.mock.calls.map((c) => c[0] as string);
			expect(urls.filter((u) => u.includes('/api/token'))).toHaveLength(1);
		});

		it('swaps again after Spotify answers 401 to the player call', async () => {
			mockEnv.SPOTIFY_REFRESH_TOKEN = 'reuse-b';
			fetchMock
				.mockResolvedValueOnce(tokenLong())
				.mockResolvedValueOnce(new Response('{}', { status: 401 }))
				.mockResolvedValueOnce(tokenLong())
				.mockResolvedValueOnce(noContent())
				.mockResolvedValueOnce(new Response('{}', { status: 200 }));
			expect((await GET(event())).status).toBe(502);
			expect((await (await GET(event())).json()).playing).toBe(false);
			const urls = fetchMock.mock.calls.map((c) => c[0] as string);
			expect(urls.filter((u) => u.includes('/api/token'))).toHaveLength(2);
		});

		it('does not reuse a token after the refresh token changes', async () => {
			mockEnv.SPOTIFY_REFRESH_TOKEN = 'reuse-c';
			fetchMock.mockResolvedValue(noContent());
			fetchMock.mockResolvedValueOnce(tokenLong());
			await GET(event());
			mockEnv.SPOTIFY_REFRESH_TOKEN = 'reuse-d';
			fetchMock.mockResolvedValueOnce(tokenLong());
			await GET(event());
			const urls = fetchMock.mock.calls.map((c) => c[0] as string);
			expect(urls.filter((u) => u.includes('/api/token'))).toHaveLength(2);
		});
	});

	it('answers 502 when the network fails', async () => {
		fetchMock.mockRejectedValueOnce(new Error('boom'));
		expect((await GET(event())).status).toBe(502);
	});
});
