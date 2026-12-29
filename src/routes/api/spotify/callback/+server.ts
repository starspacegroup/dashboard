import { encode } from '@auth/core/jwt';
import { text } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const STATE_COOKIE = 'spotify-oauth-state';
const TOKEN_COOKIE = 'spotify-token';
const COOKIE_PATH = '/api/spotify';
const TOKEN_MAX_AGE_S = 30 * 24 * 60 * 60;

function reply(message: string, status: number): Response {
  return text(message, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Where Spotify returns the user after `/api/spotify/login`. The tokens are kept
 * the way Auth.js keeps the GitHub ones: in an encrypted, httpOnly cookie under
 * AUTH_SECRET, never in the page or in KV. The cookie outlives a sign-out, so a
 * reader must check that its `login` is the signed-in user's, as `/api/spotify` does.
 */
export const GET: RequestHandler = async ({ locals, url, cookies }) => {
  const session = await locals.auth();
  const login = (session?.user as { login?: string } | undefined)?.login;
  if (!login) {
    return reply('Sign in to the dashboard first.', 401);
  }

  const clientId = (env.SPOTIFY_CLIENT_ID ?? '').trim();
  const clientSecret = (env.SPOTIFY_CLIENT_SECRET ?? '').trim();
  const authSecret = (env.AUTH_SECRET ?? '').trim();
  if (!clientId || !clientSecret || !authSecret) {
    return reply('Spotify sign-in is not configured on this dashboard.', 503);
  }

  const state = url.searchParams.get('state');
  const savedState = cookies.get(STATE_COOKIE);
  if (!state || state !== savedState) {
    return reply('This Spotify sign-in expired or did not start here. Start it again.', 400);
  }
  cookies.delete(STATE_COOKIE, { path: COOKIE_PATH });

  // Spotify's `error` text is whatever the link says, so it is never echoed back.
  const error = url.searchParams.get('error');
  if (error === 'access_denied') {
    return reply('Spotify was not connected, because access was not allowed.', 400);
  }
  const code = url.searchParams.get('code');
  if (error || !code) {
    return reply('Spotify could not complete the sign-in. Start it again.', 400);
  }

  let tokens: { access_token?: string; refresh_token?: string; expires_in?: number };
  try {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + btoa(clientId + ':' + clientSecret),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${url.origin}/api/spotify/callback`
      }),
      signal: AbortSignal.timeout(12_000)
    });
    if (!res.ok) {
      console.error('Spotify token exchange failed:', res.status);
      return reply('Spotify rejected the sign-in. Start it again.', 502);
    }
    tokens = await res.json();
  } catch (err) {
    console.error('Spotify token exchange error:', err);
    return reply('Could not reach Spotify. Start the sign-in again.', 502);
  }

  if (!tokens?.access_token || !tokens.refresh_token) {
    return reply('Spotify sent an incomplete answer. Start the sign-in again.', 502);
  }

  const value = await encode({
    token: {
      login,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Math.floor(Date.now() / 1000) + (tokens.expires_in ?? 3600)
    },
    secret: authSecret,
    salt: TOKEN_COOKIE,
    maxAge: TOKEN_MAX_AGE_S
  });
  cookies.set(TOKEN_COOKIE, value, {
    path: COOKIE_PATH,
    httpOnly: true,
    sameSite: 'lax',
    secure: url.protocol === 'https:',
    maxAge: TOKEN_MAX_AGE_S
  });

  return reply('Spotify sign-in saved. You can go back to your dashboard.', 200);
};
