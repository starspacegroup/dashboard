import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import { streamHosts } from '$lib/utils/siteBoard';
import { canRebuild, rebuildRows, rebuiltTotals } from '$lib/utils/gaLocal';
import { dayInZone, fromWallClock, parseZone, sameClock } from '$lib/utils/localTime';
import { shiftDay } from '$lib/utils/siteBoard';

// Server-side cache for analytics data
interface CacheEntry {
  data: unknown;
  timestamp: number;
}

const cache = new Map<string, CacheEntry>();
const CACHE_DURATION = 10 * 60 * 1000; // 10 minutes
const REALTIME_CACHE_DURATION = 30 * 1000; // 30 seconds for realtime data
const MAX_CACHE_ENTRIES = 200; // keys carry per-user property ids and ranges, so the map needs a ceiling
const FETCH_TIMEOUT_MS = 12_000;

// Every Google call goes through here so a hung upstream answers with an error
// (the route's catch turns it into a 500) instead of a stuck request.
function fetchWithTimeout(input: string, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

function getCached(key: string): unknown | null {
  const entry = cache.get(key);
  if (!entry) return null;
  const ttl = key.startsWith('realtime') ? REALTIME_CACHE_DURATION : CACHE_DURATION;
  if (Date.now() - entry.timestamp < ttl) {
    return entry.data;
  }
  cache.delete(key);
  return null;
}

function setCache(key: string, data: unknown) {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
    // Map iterates in insertion order, so the first key is the oldest write.
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { data, timestamp: Date.now() });
}

/** Thrown when the refresh token itself is dead and the user must re-consent. */
class ReconnectRequiredError extends Error {
  constructor() {
    super('Google connection expired. Reconnect your Google account.');
    this.name = 'ReconnectRequiredError';
  }
}

/**
 * Exchange a refresh token for a fresh access token using Google OAuth.
 */
async function getAccessTokenFromRefresh(refreshToken: string): Promise<string> {
  const clientId = env.GA_OAUTH_CLIENT_ID ?? '';
  const clientSecret = env.GA_OAUTH_CLIENT_SECRET ?? '';

  if (!clientId || !clientSecret) {
    throw new Error('GA_OAUTH_CLIENT_ID / GA_OAUTH_CLIENT_SECRET not configured on the server');
  }

  const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    })
  });

  if (!res.ok) {
    const errBody = await res.text();
    console.error('Token refresh failed:', res.status, errBody);

    // invalid_grant = the refresh token is expired or revoked. Retrying will
    // never work; the user has to go through the OAuth consent flow again.
    if (errBody.includes('invalid_grant')) {
      throw new ReconnectRequiredError();
    }

    throw new Error('Google token refresh failed. Try reconnecting your account.');
  }

  const data = (await res.json()) as { access_token: string; };
  return data.access_token;
}

// Available metrics the widget can display
const VALID_METRICS = [
  'sessions',
  'totalUsers',
  'newUsers',
  'activeUsers',
  'screenPageViews',
  'bounceRate',
  'averageSessionDuration',
  'engagedSessions',
  'engagementRate',
  'eventsPerSession',
  'sessionsPerUser',
  'conversions'
];

export const POST: RequestHandler = async ({ url, request, locals }) => {
  const session = await locals.auth();
  if (!session?.user) {
    return json({ error: 'Authentication required' }, { status: 401 });
  }

  let refreshToken = '';
  try {
    const body = await request.json();
    refreshToken = body.refreshToken || '';
  } catch {
    // invalid body
  }

  if (!refreshToken) {
    return json({ error: 'Not connected. Open settings and connect your Google account.' }, { status: 400 });
  }

  const action = url.searchParams.get('action');
  const skipCache = url.searchParams.get('skipCache') === '1';

  try {
    const accessToken = await getAccessTokenFromRefresh(refreshToken);

    // Scope cache entries to this connection so one user's cached reports
    // are never served to a different user asking about the same property
    const cacheScope = refreshToken.slice(-12);

    if (action === 'properties') {
      return await handleProperties(accessToken, cacheScope);
    } else if (action === 'domains') {
      return await handleDomains(url, accessToken, cacheScope);
    } else if (action === 'report') {
      return await handleReport(url, skipCache, accessToken, cacheScope);
    } else if (action === 'realtime') {
      return await handleRealtime(url, accessToken, cacheScope);
    } else if (action === 'realtime-history') {
      return await handleRealtimeHistory(url, accessToken, cacheScope);
    } else {
      return json({ error: 'Invalid action. Use: properties, domains, report, realtime, realtime-history' }, { status: 400 });
    }
  } catch (error) {
    console.error('Analytics API error:', error);
    if (error instanceof ReconnectRequiredError) {
      return json({ error: error.message, code: 'reconnect_required' }, { status: 401 });
    }
    const message = error instanceof Error ? error.message : 'Failed to fetch analytics data';
    return json({ error: message }, { status: 500 });
  }
};

/** List all GA4 properties the user has access to via the Admin API. */
async function handleProperties(accessToken: string, cacheScope: string) {
  // Keyed by the connection, like every other handler: the access token is
  // minted fresh on each request, so keying on it meant the cache never hit.
  const cacheKey = `properties:${cacheScope}`;
  const cached = getCached(cacheKey);
  if (cached) return json(cached);

  // List all account summaries (includes properties) in a single call
  const res = await fetchWithTimeout(
    'https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200',
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );

  if (!res.ok) {
    const errBody = await res.text();
    console.error('GA4 accountSummaries error:', res.status, errBody);

    // Parse the Google error for a meaningful message
    let detail = `Failed to list properties (HTTP ${res.status})`;
    try {
      const errJson = JSON.parse(errBody);
      if (errJson?.error?.message) {
        detail = errJson.error.message;
      }
    } catch {
      // use default detail
    }

    return json({ error: detail }, { status: 502 });
  }

  interface PropertySummary {
    property: string; // "properties/123456789"
    displayName: string;
  }

  const data = (await res.json()) as {
    accountSummaries?: {
      name: string;
      displayName: string;
      propertySummaries?: PropertySummary[];
    }[];
  };

  interface PropertyInfo {
    propertyId: string;
    displayName: string;
    accountDisplayName: string;
  }

  const properties: PropertyInfo[] = [];

  for (const account of data.accountSummaries || []) {
    for (const prop of account.propertySummaries || []) {
      properties.push({
        propertyId: prop.property.replace('properties/', ''),
        displayName: prop.displayName,
        accountDisplayName: account.displayName
      });
    }
  }

  const result = { properties };
  setCache(cacheKey, result);
  return json(result);
}

/** The site domains a property measures, read from its web data streams. */
async function handleDomains(url: URL, accessToken: string, cacheScope: string) {
  const propertyId = url.searchParams.get('propertyId') || '';
  if (!/^\d+$/.test(propertyId)) {
    return json({ error: 'Missing or invalid propertyId parameter' }, { status: 400 });
  }
  const cacheKey = `domains:${cacheScope}:${propertyId}`;
  const cached = getCached(cacheKey);
  if (cached) return json(cached);

  const res = await fetchWithTimeout(
    `https://analyticsadmin.googleapis.com/v1beta/properties/${propertyId}/dataStreams?pageSize=50`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    // Best effort: the widget falls back to matching the property's name.
    return json({ error: `Failed to list data streams (HTTP ${res.status})` }, { status: 502 });
  }
  const data = (await res.json()) as { dataStreams?: unknown };
  const result = { domains: streamHosts(data.dataStreams) };
  setCache(cacheKey, result);
  return json(result);
}

/** Fetch a date-range report from GA4 Data API */
async function handleReport(url: URL, skipCache: boolean, accessToken: string, cacheScope: string) {
  const propertyId = url.searchParams.get('propertyId');
  const metricsParam = url.searchParams.get('metrics');
  const parsedDays = parseInt(url.searchParams.get('days') || '7', 10);
  // A non-numeric `days` would otherwise reach Google as "NaNdaysAgo".
  const days = Number.isFinite(parsedDays) ? parsedDays : 7;

  if (!propertyId) {
    return json({ error: 'Missing propertyId parameter' }, { status: 400 });
  }

  const requestedMetrics = (metricsParam || 'sessions,totalUsers,screenPageViews')
    .split(',')
    .filter((m) => VALID_METRICS.includes(m));

  if (requestedMetrics.length === 0) {
    return json({ error: 'No valid metrics specified' }, { status: 400 });
  }

  const clampedDays = Math.min(Math.max(days, 1), 365);

  const zone = parseZone(url.searchParams.get('tz'));
  const throughToday = url.searchParams.get('through') === 'today';
  const cacheKey = `report:${cacheScope}:${propertyId}:${requestedMetrics.join(',')}:${clampedDays}:${zone}:${throughToday}`;
  if (!skipCache) {
    const cached = getCached(cacheKey);
    if (cached) return json(cached);
  }

  const endDate = throughToday ? 'today' : 'yesterday';
  const startDate = `${clampedDays}daysAgo`;

  const body = {
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: 'date' }],
    metrics: requestedMetrics.map((m) => ({ name: m })),
    orderBys: [{ dimension: { dimensionName: 'date', orderType: 'ALPHANUMERIC' } }],
    keepEmptyRows: true,
    metricAggregations: ['TOTAL']
  };

  const runReport = (request: unknown) =>
    fetchWithTimeout(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(request)
    });
  const res = await runReport(body);

  if (!res.ok) {
    const errBody = await res.text();
    console.error('GA4 report error:', res.status, errBody);
    return json({ error: `GA4 API error: ${res.status}` }, { status: 502 });
  }

  const raw = (await res.json()) as {
    rows?: { dimensionValues: { value: string; }[]; metricValues: { value: string; }[]; }[];
    metricHeaders?: { name: string; type: string; }[];
    totals?: { metricValues: { value: string; }[]; }[];
    metadata?: { timeZone?: string };
  };

  const metricNames = raw.metricHeaders?.map((h) => h.name) || requestedMetrics;
  const rows = (raw.rows || []).map((row) => {
    const dateStr = row.dimensionValues[0].value;
    const entry: Record<string, string | number> = {
      date: `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`
    };
    metricNames.forEach((name, i) => {
      const val = row.metricValues[i]?.value || '0';
      entry[name] = val.includes('.') ? parseFloat(val) : parseInt(val, 10);
    });
    return entry;
  });

  // Use GA4-computed totals for accurate weighted averages on rate metrics
  const totals: Record<string, number> = {};
  if (raw.totals && raw.totals.length > 0) {
    const totalRow = raw.totals[0];
    metricNames.forEach((name, i) => {
      const val = totalRow.metricValues[i]?.value || '0';
      totals[name] = val.includes('.') ? parseFloat(val) : parseInt(val, 10);
    });
  } else {
    // Fallback: manual sum (accurate for count metrics)
    metricNames.forEach((name) => {
      const values = rows.map((r) => r[name] as number);
      totals[name] = values.reduce((a, b) => a + b, 0);
    });
  }

  // GA counts days in the property's zone. When the viewer's differs, rebuild them from hours.
  const propertyZone = parseZone(raw.metadata?.timeZone);
  let outRows = rows;
  let outTotals = totals;
  let bucketZone = propertyZone ?? 'UTC';
  if (zone && propertyZone && sameClock(zone, propertyZone)) bucketZone = zone;
  else if (zone && propertyZone && metricNames.some(canRebuild)) {
    const asked = [...new Set([...metricNames.filter(canRebuild), 'sessions'])];
    const hourly = await runReport({
      // A day either side covers the offset between the two zones.
      dateRanges: [{ startDate: `${clampedDays + 1}daysAgo`, endDate: 'today' }],
      dimensions: [{ name: 'dateHour' }],
      metrics: asked.map((name) => ({ name })),
      limit: 10000
    });
    if (hourly.ok) {
      const data = (await hourly.json()) as typeof raw;
      const hours = (data.rows || []).map((row) => ({
        dateHour: row.dimensionValues[0].value,
        values: Object.fromEntries(asked.map((name, i) => [name, Number(row.metricValues[i]?.value) || 0]))
      }));
      const today = dayInZone(Date.now(), zone);
      const from = shiftDay(today, -clampedDays);
      const to = throughToday ? today : shiftDay(today, -1);
      outRows = rebuildRows(hours, rows, metricNames, propertyZone, zone, from, to) as typeof rows;
      const inWindow = hours.filter((h) => {
        const d = h.dateHour;
        const at = fromWallClock(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(8, 10)), propertyZone);
        const day = dayInZone(at, zone);
        return day >= from && day <= to;
      });
      outTotals = rebuiltTotals(outRows, inWindow.map((h) => h.values), metricNames, totals);
      bucketZone = zone;
    } else console.warn('GA4 hourly report unavailable, using property days:', hourly.status);
  }

  const result = {
    rows: outRows,
    totals: outTotals,
    metrics: metricNames,
    days: clampedDays,
    bucketZone,
    // Metrics still counted in the property's days.
    propertyDayMetrics: zone && bucketZone === zone && propertyZone && !sameClock(zone, propertyZone) ? metricNames.filter((m) => !canRebuild(m)) : []
  };
  setCache(cacheKey, result);
  return json(result);
}

/** Fetch realtime active users */
async function handleRealtime(url: URL, accessToken: string, cacheScope: string) {
  const propertyId = url.searchParams.get('propertyId');
  if (!propertyId) {
    return json({ error: 'Missing propertyId parameter' }, { status: 400 });
  }

  const cacheKey = `realtime:${cacheScope}:${propertyId}`;
  const cached = getCached(cacheKey);
  if (cached) return json(cached);

  const body = {
    metrics: [{ name: 'activeUsers' }]
  };

  const res = await fetchWithTimeout(
    `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runRealtimeReport`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    }
  );

  if (!res.ok) {
    const errBody = await res.text();
    console.error('GA4 realtime error:', res.status, errBody);
    return json({ error: `GA4 API error: ${res.status}` }, { status: 502 });
  }

  const raw = (await res.json()) as {
    rows?: { metricValues: { value: string; }[]; }[];
  };

  const activeUsers = raw.rows?.[0]?.metricValues?.[0]?.value
    ? parseInt(raw.rows[0].metricValues[0].value, 10)
    : 0;

  const result = { activeUsers };
  setCache(cacheKey, result);
  return json(result);
}

/** Fetch per-minute active users for the last 30 minutes via the Realtime API */
async function handleRealtimeHistory(url: URL, accessToken: string, cacheScope: string) {
  const propertyId = url.searchParams.get('propertyId');
  if (!propertyId) {
    return json({ error: 'Missing propertyId parameter' }, { status: 400 });
  }

  const cacheKey = `realtime-history:${cacheScope}:${propertyId}`;
  const cached = getCached(cacheKey);
  if (cached) return json(cached);

  const body = {
    dimensions: [{ name: 'minutesAgo' }],
    metrics: [{ name: 'activeUsers' }],
    minuteRanges: [{ startMinutesAgo: 29, endMinutesAgo: 0 }],
    orderBys: [{ dimension: { dimensionName: 'minutesAgo', orderType: 'NUMERIC' }, desc: true }]
  };

  const res = await fetchWithTimeout(
    `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runRealtimeReport`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    }
  );

  if (!res.ok) {
    const errBody = await res.text();
    console.error('GA4 realtime-history error:', res.status, errBody);
    return json({ error: `GA4 API error: ${res.status}` }, { status: 502 });
  }

  const raw = (await res.json()) as {
    rows?: { dimensionValues: { value: string; }[]; metricValues: { value: string; }[]; }[];
  };

  // Build a map of minutesAgo -> activeUsers
  const minuteMap = new Map<number, number>();
  for (const row of raw.rows ?? []) {
    const minutesAgo = parseInt(row.dimensionValues[0].value, 10);
    const users = parseInt(row.metricValues[0].value, 10);
    minuteMap.set(minutesAgo, users);
  }

  // Fill in all 30 minutes (29 down to 0), defaulting to 0 for missing minutes
  const now = new Date();
  const history: { minutesAgo: number; activeUsers: number; timestamp: string; }[] = [];
  for (let m = 29; m >= 0; m--) {
    const time = new Date(now.getTime() - m * 60 * 1000);
    history.push({
      minutesAgo: m,
      activeUsers: minuteMap.get(m) ?? 0,
      timestamp: time.toISOString()
    });
  }

  const result = { history };
  // Short cache (30 seconds) so it stays fresh
  setCache(cacheKey, result);
  return json(result);
}
