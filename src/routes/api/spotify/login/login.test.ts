import { describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

import { GET } from './+server';

describe('/api/spotify/login', () => {
	it('says not configured without a client id, and redirects to Spotify with one', async () => {
		const set = vi.fn();
		const event = () =>
			({
				locals: { auth: async () => ({ user: { login: 'alice' } }) },
				url: new URL('https://dash.example/api/spotify/login'),
				cookies: { set }
			}) as never;

		mockEnv.SPOTIFY_CLIENT_ID = '  ';
		const unconfigured = await GET(event());
		expect(unconfigured.status).toBe(503);
		expect(await unconfigured.text()).toContain('not configured');

		mockEnv.SPOTIFY_CLIENT_ID = 'client-id';
		const thrown = await Promise.resolve(GET(event())).catch((e) => e);
		expect(thrown.status).toBe(302);
		const target = new URL(thrown.location);
		expect(target.origin + target.pathname).toBe('https://accounts.spotify.com/authorize');
		expect(target.searchParams.get('client_id')).toBe('client-id');
		expect(target.searchParams.get('response_type')).toBe('code');
		expect(target.searchParams.get('redirect_uri')).toBe(
			'https://dash.example/api/spotify/callback'
		);
		expect(target.searchParams.get('state')).toBe(set.mock.calls[0][1]);
	});
});
