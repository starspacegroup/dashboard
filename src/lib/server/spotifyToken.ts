import { encode } from '@auth/core/jwt';
import type { Cookies } from '@sveltejs/kit';

export const TOKEN_COOKIE = 'spotify-token';
const COOKIE_PATH = '/api/spotify';
const TOKEN_MAX_AGE_S = 30 * 24 * 60 * 60;

export interface SpotifyToken {
  login: string;
  accessToken: string;
  refreshToken: string;
  /** When the access token stops working, in seconds since 1970. */
  expiresAt: number;
}

/**
 * Keeps a user's Spotify tokens the way Auth.js keeps the GitHub ones: in an
 * encrypted, httpOnly cookie under AUTH_SECRET, never in the page or in KV.
 */
export async function saveSpotifyToken(
  cookies: Cookies,
  url: URL,
  secret: string,
  token: SpotifyToken
): Promise<void> {
  const value = await encode({
    token: { ...token },
    secret,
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
}
