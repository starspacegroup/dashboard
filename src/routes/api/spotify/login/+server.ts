import { redirect, text } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const SCOPES = 'user-read-currently-playing playlist-read-private';
const STATE_COOKIE = 'spotify-oauth-state';

/**
 * First step of per-user Spotify sign-in: send the signed-in user to Spotify's
 * consent page. Spotify returns to `/api/spotify/callback`, which compares
 * `state` with the cookie set here and exchanges the code.
 */
export const GET: RequestHandler = async ({ locals, url, cookies }) => {
  const session = await locals.auth();
  if (!session?.user) {
    return text('Sign in to the dashboard first.', { status: 401 });
  }

  const clientId = (env.SPOTIFY_CLIENT_ID ?? '').trim();
  if (!clientId) {
    return text('Spotify sign-in is not configured on this dashboard.', { status: 503 });
  }

  const state = crypto.randomUUID();
  cookies.set(STATE_COOKIE, state, {
    path: '/api/spotify',
    httpOnly: true,
    sameSite: 'lax',
    secure: url.protocol === 'https:',
    maxAge: 600
  });

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: `${url.origin}/api/spotify/callback`,
    scope: SCOPES,
    state
  });
  redirect(302, `${AUTHORIZE_URL}?${params}`);
};
