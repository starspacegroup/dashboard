import { decode } from '@auth/core/jwt';
import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { saveSpotifyToken, TOKEN_COOKIE, type SpotifyToken } from '$lib/server/spotifyToken';
import type { RequestHandler } from './$types';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const NOW_PLAYING_URL = 'https://api.spotify.com/v1/me/player/currently-playing';
const PLAYLISTS_URL = 'https://api.spotify.com/v1/me/playlists?limit=5';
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
 * The tokens the cookie `/api/spotify/callback` set holds for this user, or null.
 * It outlives a sign-out, so another user's cookie counts as none.
 */
async function storedToken(
  cookie: string | undefined,
  secret: string,
  login: string | undefined
): Promise<SpotifyToken | null> {
  if (!cookie || !login) return null;
  try {
    const token = await decode({ token: cookie, secret, salt: TOKEN_COOKIE });
    if (token?.login !== login || !token.refreshToken) return null;
    return {
      login,
      accessToken: String(token.accessToken ?? ''),
      refreshToken: String(token.refreshToken),
      // No recorded expiry counts as still good; a 401 from the player catches it.
      expiresAt: Number(token.expiresAt) || Infinity
    };
  } catch {
    return null;
  }
}

/** A new access token for a user's own refresh token, or null when Spotify gives none. */
async function refreshUserToken(
  token: SpotifyToken,
  clientId: string,
  clientSecret: string
): Promise<SpotifyToken | null> {
  try {
    const res = await fetchWithTimeout(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + btoa(clientId + ':' + clientSecret),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refreshToken })
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!body.access_token) return null;
    return {
      login: token.login,
      accessToken: body.access_token,
      // Spotify usually sends no new refresh token, and then the old one stays good.
      refreshToken: body.refresh_token || token.refreshToken,
      expiresAt: Math.floor(Date.now() / 1000) + (body.expires_in ?? 3600)
    };
  } catch {
    return null;
  }
}

/** What a 200 or 204 from the player says. A non-track item (ad, podcast) is nothing playing. */
async function readPlayer(res: Response) {
  if (res.status === 204) return { playing: false };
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
  if (!item || item.type !== 'track') return { playing: false };
  return {
    playing: !!data.is_playing,
    track: {
      name: item.name ?? '',
      artists: (item.artists ?? []).map((a) => a.name).join(', '),
      album: item.album?.name ?? '',
      image: item.album?.images?.[0]?.url ?? null,
      url: item.external_urls?.spotify ?? null
    }
  };
}

/**
 * Now-playing and recent playlists for a user's own stored token. An expired or rejected access token
 * is refreshed once; the user is asked to connect again only if that gives nothing
 * or Spotify rejects the new token too.
 */
async function userNowPlaying(
  token: SpotifyToken,
  refresh: () => Promise<SpotifyToken | null>
): Promise<Response> {
  const askToConnect = () => json({ configured: true, connected: false });
  const player = (accessToken: string) =>
    fetchWithTimeout(NOW_PLAYING_URL, { headers: { Authorization: 'Bearer ' + accessToken } });
  try {
    const expired = Date.now() / 1000 >= token.expiresAt - TOKEN_MARGIN_S;
    let current = expired ? await refresh() : token;
    if (!current) return askToConnect();
    let res = await player(current.accessToken);
    if (res.status === 401 && !expired) {
      current = await refresh();
      if (!current) return askToConnect();
      res = await player(current.accessToken);
    }
    if (res.status === 401) return askToConnect();
    if (!res.ok) {
      return json({ configured: true, error: 'Spotify is unavailable' }, { status: 502 });
    }
    const playing = await readPlayer(res);
    const headers = { Authorization: 'Bearer ' + current.accessToken };
    return json({ configured: true, ...playing, playlists: await fetchPlaylists(headers) });
  } catch {
    return json({ configured: true, error: 'Spotify is unreachable' }, { status: 502 });
  }
}

/**
 * A user who signed in to Spotify themselves gets their own player and playlists.
 * Everyone else gets the shared player (the one account the operator configured);
 * without one they get `{ connected: false }` when sign-in is set up and
 * `{ configured: false }` when it is not.
 * Env is read per request (like /api/maps-config), so credentials added after
 * deploy take effect without a rebuild.
 */
export const GET: RequestHandler = async ({ locals, cookies, url }) => {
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
  const own = canSignIn ? await storedToken(cookies.get(TOKEN_COOKIE), authSecret, login) : null;
  if (own) {
    return userNowPlaying(own, async () => {
      const fresh = await refreshUserToken(own, clientId, clientSecret);
      if (fresh) await saveSpotifyToken(cookies, url, authSecret, fresh);
      return fresh;
    });
  }
  if (!clientId || !clientSecret || !refreshToken) {
    return json(canSignIn ? { configured: true, connected: false } : { configured: false });
  }

  // Every shared-player answer, failures included, says whether to offer sign-in.
  const offer = canSignIn ? { canConnect: true } : {};
  const shared = (body: object, init?: ResponseInit) => json({ ...body, ...offer }, init);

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
        return shared({ configured: true, error: 'Spotify rejected the credentials' }, { status: 502 });
      }
      const tokenBody = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
      if (!tokenBody.access_token) {
        return shared({ configured: true, error: 'Spotify sent no access token' }, { status: 502 });
      }
      accessToken = tokenBody.access_token;
      const lifetimeMs = Math.max(0, (tokenBody.expires_in ?? 0) - TOKEN_MARGIN_S) * 1000;
      tokenCache = lifetimeMs > 0 ? { key: cacheKey, token: accessToken, expiresAt: Date.now() + lifetimeMs } : null;
    }

    const headers = { Authorization: 'Bearer ' + accessToken };
    const res = await fetchWithTimeout(NOW_PLAYING_URL, { headers });
    // A token Spotify no longer accepts is dropped, so the next poll swaps for a fresh one.
    if (res.status === 401) tokenCache = null;
    if (!res.ok) {
      return shared({ configured: true, error: 'Spotify is unavailable' }, { status: 502 });
    }
    const player = await readPlayer(res);
    return shared({ configured: true, ...player, playlists: await fetchPlaylists(headers) });
  } catch {
    return shared({ configured: true, error: 'Spotify is unreachable' }, { status: 502 });
  }
};
