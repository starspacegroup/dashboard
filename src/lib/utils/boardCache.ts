/**
 * Local copy of the Sites board's numbers, so the board paints at once and only
 * refetches when the copy is old. Holds names, domains and traffic counts only;
 * never a token. It is not synced between devices.
 */
import type { SitePart } from './siteBoard';

export const BOARD_CACHE_KEY = 'dashboard-stats-board';
/** Younger than this and a refresh is skipped. */
export const FRESH_MS = 3 * 60 * 1000;
/** Older than this and the copy is not even shown. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface BoardEntry {
	at: number;
	/** Which connections the numbers came from; a change means refetch. */
	sig: string;
	parts: SitePart[];
}
type Store = Record<string, BoardEntry>;

function validPart(p: unknown): p is SitePart {
	const x = p as SitePart | null;
	return !!x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.kind === 'string';
}

/** Read the stored entry for a window. Anything malformed or too old gives null. */
export function readEntry(raw: string | null, days: number, now: number): BoardEntry | null {
	if (!raw) return null;
	try {
		const e = (JSON.parse(raw) as Store | null)?.[String(days)];
		if (!e || typeof e.at !== 'number' || typeof e.sig !== 'string' || !Array.isArray(e.parts)) return null;
		if (!(now - e.at < MAX_AGE_MS) || e.at > now + 60_000) return null;
		const parts = e.parts.filter(validPart).map((p) => ({ ...p, state: p.traffic ? ('ok' as const) : p.state }));
		return { at: e.at, sig: e.sig, parts };
	} catch {
		return null;
	}
}

/** Put one window's entry into the stored text, keeping the other windows. */
export function writeEntry(raw: string | null, days: number, entry: BoardEntry): string {
	let store: Store = {};
	try {
		const old = raw ? JSON.parse(raw) : null;
		if (old && typeof old === 'object' && !Array.isArray(old)) store = old as Store;
	} catch {
		store = {};
	}
	const settled = entry.parts.filter((p) => p.state === 'ok' && p.traffic);
	store[String(days)] = { ...entry, parts: settled };
	return JSON.stringify(store);
}

export function isFresh(entry: BoardEntry | null, sig: string, now: number): boolean {
	return !!entry && entry.sig === sig && now - entry.at >= 0 && now - entry.at < FRESH_MS;
}
