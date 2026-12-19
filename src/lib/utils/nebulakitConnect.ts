import { siteOrigin } from '$lib/utils/siteOrigin';

/**
 * One-click NebulaKit connect: the handoff contract with a NebulaKit site.
 *
 * The site's /admin/analytics sends the owner's browser to
 *   https://dashboard.starspace.group/connect/nebulakit#site=<origin>&token=<stats token>&name=<site name>
 * The values ride in the URL FRAGMENT on purpose: a fragment is never sent to
 * any server, so the token stays out of request logs and Referer headers. The
 * page reads it, strips it from history at once, and keeps it only in memory
 * plus sessionStorage (to survive the GitHub sign-in round trip) until the
 * owner confirms, cancels, or it expires. A link alone never connects
 * anything — the Confirm click is the consent.
 */

export interface PendingConnection {
	/** Validated origin, e.g. `https://example.com`. */
	site: string;
	token: string;
	/** Display name, already cleaned (no control/format characters, capped). */
	name: string;
}

export type ParseResult = { ok: true; value: PendingConnection } | { ok: false; error: string };

export const MAX_FRAGMENT_LENGTH = 4096;
export const MAX_NAME_LENGTH = 80;
export const MIN_TOKEN_LENGTH = 8;
export const MAX_TOKEN_LENGTH = 512;
export const PENDING_KEY = 'dashboard-nebulakit-connect-pending';
export const PENDING_TTL_MS = 10 * 60 * 1000;

const KEYS = ['site', 'token', 'name'] as const;

/**
 * Cc (controls), Cf (format: bidi overrides, zero-width joiners, BOM…),
 * line/paragraph separators and lone surrogates. These can reorder or hide
 * text, so a link could make "evil.test" render as something trustworthy.
 */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;

/** A display name made safe to show as text: no hidden characters, one line, capped. */
export function cleanName(raw: string): string {
	const cleaned = raw.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim();
	// Cap by code points so a cut can't split a surrogate pair.
	return Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join('').trim();
}

/** Printable ASCII without spaces — what any bearer token looks like. */
export function isPlausibleToken(token: string): boolean {
	return (
		token.length >= MIN_TOKEN_LENGTH &&
		token.length <= MAX_TOKEN_LENGTH &&
		/^[\x21-\x7e]+$/.test(token)
	);
}

/** Validate a site URL + token + optional name the same way for the link and the manual form. */
export function validateConnection(
	rawSite: string,
	rawToken: string,
	rawName: string,
	{ dev }: { dev: boolean }
): ParseResult {
	const site = siteOrigin(rawSite, { dev, httpsOnly: true });
	if (!site) {
		return {
			ok: false,
			error: 'That site address is not allowed. It must be a public https:// address.'
		};
	}
	const token = rawToken.trim();
	if (!isPlausibleToken(token)) {
		return { ok: false, error: 'The stats token is missing or malformed.' };
	}
	const name = cleanName(rawName) || new URL(site).host;
	return { ok: true, value: { site, token, name } };
}

/**
 * Parse `location.hash`. Returns null when there is no connect fragment at all
 * (a plain visit), or a result. Anything odd — oversized, a repeated key, a
 * key missing, a bad origin or token — is an error, never a partial value.
 */
export function parseConnectFragment(hash: string, { dev }: { dev: boolean }): ParseResult | null {
	const raw = hash.startsWith('#') ? hash.slice(1) : hash;
	if (!raw) return null;
	if (raw.length > MAX_FRAGMENT_LENGTH) {
		return { ok: false, error: 'That connect link is too long to be genuine.' };
	}
	let params: URLSearchParams;
	try {
		params = new URLSearchParams(raw);
	} catch {
		return { ok: false, error: 'That connect link could not be read.' };
	}
	for (const key of KEYS) {
		if (params.getAll(key).length > 1) {
			return { ok: false, error: 'That connect link is malformed (a value appears twice).' };
		}
	}
	const site = params.get('site');
	const token = params.get('token');
	if (site === null && token === null) return null; // some other fragment, not ours
	if (!site || !token) {
		return { ok: false, error: 'That connect link is incomplete. Use the button on the site again.' };
	}
	return validateConnection(site, token, params.get('name') ?? '', { dev });
}

interface StoredPending extends PendingConnection {
	savedAt: number;
}

/** Keep a pending connection across the sign-in redirect (this tab only). */
export function savePending(storage: Storage, value: PendingConnection, now = Date.now()): void {
	try {
		const stored: StoredPending = { ...value, savedAt: now };
		storage.setItem(PENDING_KEY, JSON.stringify(stored));
	} catch {
		// storage full or blocked — the connection just won't survive a redirect
	}
}

export function clearPending(storage: Storage): void {
	try {
		storage.removeItem(PENDING_KEY);
	} catch {
		// nothing to clear
	}
}

/**
 * Read back a pending connection, re-validating it (storage is not trusted
 * more than the link was). Expired or invalid entries are removed.
 */
export function loadPending(storage: Storage, { dev }: { dev: boolean }, now = Date.now()): PendingConnection | null {
	let raw: string | null;
	try {
		raw = storage.getItem(PENDING_KEY);
	} catch {
		return null;
	}
	if (!raw) return null;
	try {
		const p = JSON.parse(raw) as Partial<StoredPending>;
		const age = now - Number(p.savedAt);
		if (
			typeof p.site === 'string' &&
			typeof p.token === 'string' &&
			typeof p.name === 'string' &&
			Number.isFinite(age) &&
			age >= 0 &&
			age <= PENDING_TTL_MS
		) {
			const checked = validateConnection(p.site, p.token, p.name, { dev });
			if (checked.ok) return checked.value;
		}
	} catch {
		// unparseable — fall through and clear
	}
	clearPending(storage);
	return null;
}

/**
 * Read the fragment, then strip it from the address bar and history before
 * anything else runs. A fresh link replaces any older pending one.
 */
export function takeFragment(
	loc: { hash: string; pathname: string; search: string },
	hist: { replaceState(data: unknown, unused: string, url?: string): void; state: unknown },
	storage: Storage,
	{ dev }: { dev: boolean }
): ParseResult | null {
	const hash = loc.hash;
	if (hash) {
		hist.replaceState(hist.state, '', loc.pathname + loc.search);
	}
	const parsed = parseConnectFragment(hash, { dev });
	if (parsed?.ok) savePending(storage, parsed.value);
	else if (parsed) clearPending(storage);
	return parsed;
}
