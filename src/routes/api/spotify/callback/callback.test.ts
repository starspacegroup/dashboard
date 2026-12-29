import { decode } from '@auth/core/jwt';
import { describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

import { GET } from './+server';

describe('/api/spotify/callback', () => {
	it('refuses bad returns and stores the exchanged tokens encrypted', async () => {
		const upstream = vi.fn(async () =>
			Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })
		);
		vi.stubGlobal('fetch', upstream);
		const set = vi.fn();
		const call = (query: string) =>
			GET({
				locals: { auth: async () => ({ user: { login: 'alice' } }) },
				url: new URL(`https://dash.example/api/spotify/callback?${query}`),
				cookies: { get: () => 'expected', set, delete: vi.fn() }
			} as never) as Promise<Response>;

		const unconfigured = await call('code=c&state=expected');
		expect(unconfigured.status).toBe(503);
		expect(await unconfigured.text()).toContain('not configured');

		Object.assign(mockEnv, {
			SPOTIFY_CLIENT_ID: 'id',
			SPOTIFY_CLIENT_SECRET: 'secret',
			AUTH_SECRET: 'test-auth-secret'
		});
		expect((await call('code=c&state=other')).status).toBe(400);
		const denied = await call('error=access_denied&state=expected');
		expect(await denied.text()).toContain('not allowed');
		expect(upstream).not.toHaveBeenCalled();

		expect((await call('code=c&state=expected')).status).toBe(200);
		const [name, value, options] = set.mock.calls[0];
		expect(options).toMatchObject({ httpOnly: true, secure: true, path: '/api/spotify' });
		expect(value).not.toContain('refresh');
		expect(await decode({ token: value, secret: 'test-auth-secret', salt: name })).toMatchObject({
			login: 'alice',
			accessToken: 'access',
			refreshToken: 'refresh'
		});
		vi.unstubAllGlobals();
	});
});
