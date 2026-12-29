import { decode } from '@auth/core/jwt';
import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const NOW_PLAYING_URL = 'https://api.spotify.com/v1/me/player/currently-playing';
const PLAYLISTS_URL = 'https://api.spotify.com/v1/me/playlists?limit=5';
const TOKEN_COOKIE = 'spotify-token';
const TIMEOUT_MS = 12_000;

// The access token lives about an hour and the widget polls every 15s, so it is kept
// and reused instead of swapped on every poll. One entry: there is one operator account.
const TOKEN_MARGIN_S = 60;
let tokenCache: { key: string; token: string; expiresAt: number } | null = null;

function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

interface Playlist {
  name: string;
  image: string | null;
  url: string | null;
}

/**
 * The account's most recent playlists (Spotify lists them in the order the user
 * sees in the app). Best-effort: a refresh token granted without the
 * playlist-read-private scope, or any upstream failure, gives an empty list and
 * never fails the now-playing answer.
 */
async function fetchPlaylists(headers: Record<string, string>): Promise<Playlist[]> {
  try {
    const res = await fetchWithTimeout(PLAYLISTS_URL, { headers });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: ({
        name?: string;
        images?: { url: string }[] | null;
        external_urls?: { spotify?: string };
      } | null)[];
    };
    return (data.items ?? [])
      .filter((p): p is NonNullable<typeof p> => !!p)
      .map((p) => ({
        name: p.name ?? '',
        image: p.images?.[0]?.url ?? null,
        url: p.external_urls?.spotify ?? null
      }));
  } catch {
    return [];
  }
}

/**
 * Whether the cookie `/api/spotify/callback` set holds tokens for this user. It
 * outlives a sign-out, so another user's cookie counts as none.
 */
async function hasStoredToken(
  cookie: string | undefined,
  secret: string,
  login: string | undefined
): Promise<boolean> {
  if (!cookie || !login) return false;
  try {
    const token = await decode({ token: cookie, secret, salt: TOKEN_COOKIE });
    return token?.login === login && !!token.refreshToken;
  } catch {
    return false;
  }
}

/**
 * A user who signed in to Spotify themselves gets `{ connected: true }`; nothing
 * reads their Spotify data yet. Everyone else gets now-playing for the one account
 * the operator configured, or, without one, `{ connected: false }` when sign-in
 * is set up and `{ configured: false }` when it is not.
 * Env is read per request (like /api/maps-config), so credentials added after
 * deploy take effect without a rebuild.
 */
export const GET: RequestHandler = async ({ locals, cookies }) => {
  const session = await locals.auth();
  if (!session?.user) {
    return json({ error: 'Authentication required' }, { status: 401 });
  }

  const clientId = (env.SPOTIFY_CLIENT_ID ?? '').trim();
  const clientSecret = (env.SPOTIFY_CLIENT_SECRET ?? '').trim();
  const refreshToken = (env.SPOTIFY_REFRESH_TOKEN ?? '').trim();
  const authSecret = (env.AUTH_SECRET ?? '').trim();
  const canSignIn = !!(clientId && clientSecret && authSecret);
  const login = (session.user as { login?: string }).login;
  if (canSignIn && (await hasStoredToken(cookies.get(TOKEN_COOKIE), authSecret, login))) {
    return json({ configured: true, connected: true });
  }
  if (!clientId || !clientSecret || !refreshToken) {
    return json(canSignIn ? { configured: true, connected: false } : { configured: false });
  }

  try {
    const cacheKey = clientId + ':' + refreshToken;
    let accessToken =
      tokenCache && tokenCache.key === cacheKey && Date.now() < tokenCache.expiresAt
        ? tokenCache.token
        : null;
    if (!accessToken) {
      const tokenRes = await fetchWithTimeout(TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + btoa(clientId + ':' + clientSecret),
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken })
      });
      if (!tokenRes.ok) {
        return json({ configured: true, error: 'Spotify rejected the credentials' }, { status: 502 });
      }
      const tokenBody = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
      if (!tokenBody.access_token) {
        return json({ configured: true, error: 'Spotify sent no access token' }, { status: 502 });
      }
      accessToken = tokenBody.access_token;
      const lifetimeMs = Math.max(0, (tokenBody.expires_in ?? 0) - TOKEN_MARGIN_S) * 1000;
      tokenCache = lifetimeMs > 0 ? { key: cacheKey, token: accessToken, expiresAt: Date.now() + lifetimeMs } : null;
    }

    const headers = { Authorization: 'Bearer ' + accessToken };
    const res = await fetchWithTimeout(NOW_PLAYING_URL, { headers });
    // A token Spotify no longer accepts is dropped, so the next poll swaps for a fresh one.
    if (res.status === 401) tokenCache = null;
    // 204: nothing is playing. A non-track item (ad, podcast) is treated the same.
    if (res.status === 204) {
      return json({ configured: true, playing: false, playlists: await fetchPlaylists(headers) });
    }
    if (!res.ok) {
      return json({ configured: true, error: 'Spotify is unavailable' }, { status: 502 });
    }
    const data = (await res.json()) as {
      is_playing?: boolean;
      item?: {
        type?: string;
        name?: string;
        artists?: { name: string }[];
        album?: { name?: string; images?: { url: string }[] };
        external_urls?: { spotify?: string };
      } | null;
    };
    const item = data.item;
    const playlists = await fetchPlaylists(headers);
    if (!item || item.type !== 'track') {
      return json({ configured: true, playing: false, playlists });
    }
    return json({
      configured: true,
      playing: !!data.is_playing,
      playlists,
      track: {
        name: item.name ?? '',
        artists: (item.artists ?? []).map((a) => a.name).join(', '),
        album: item.album?.name ?? '',
        image: item.album?.images?.[0]?.url ?? null,
        url: item.external_urls?.spotify ?? null
      }
    });
  } catch {
    return json({ configured: true, error: 'Spotify is unreachable' }, { status: 502 });
  }
};
