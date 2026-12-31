import { browser } from '$app/environment';
import { widgets, sections, gridColumns } from '$lib/stores/widgets';
import { analyticsConnection } from '$lib/stores/analyticsConnection';
import { cloudflareConnection } from '$lib/stores/cloudflareConnection';
import { cloudflareCredentials } from '$lib/stores/cloudflareCredentials';
import { nebulakitSites } from '$lib/stores/nebulakitSites';

/**
 * Cross-instance dashboard sync.
 *
 * Snapshots a fixed set of localStorage keys and persists them server-side
 * (Cloudflare KV, keyed by the logged-in user) via /api/dashboard-state.
 * Other instances pull on load, on tab focus, and on a slow interval.
 * Conflicts resolve last-write-wins by timestamp.
 */

const SYNCED_KEYS = [
	'dashboard-widgets',
	'dashboard-sections',
	'dashboard-layout-widgets',
	'dashboard-current-layout',
	'dashboard-grid-columns',
	'dashboard-location',
	'dashboard-zip-code',
	'dashboard-temp-unit-global',
	'dashboard-analytics-connection',
	'dashboard-cloudflare-connection',
	'dashboard-cloudflare-credentials',
	'dashboard-nebulakit-sites'
] as const;

// Keys that only make sense together: widgets sit in sections, sized to a
// column count. A local change to one keeps all of them.
const LAYOUT_KEYS: readonly string[] = [
	'dashboard-widgets',
	'dashboard-sections',
	'dashboard-layout-widgets',
	'dashboard-current-layout',
	'dashboard-grid-columns'
];

const LOCAL_META_KEY = 'dashboard-sync-updated-at';
const LOCAL_USER_KEY = 'dashboard-sync-user';
// When the newest local change that the server has not confirmed was made.
// It outlives the tab, so a change cut off by a closed tab or a failed request
// is still sent on a later pull or page load.
const LOCAL_UNSENT_KEY = 'dashboard-sync-unsent-at';
const PUSH_DEBOUNCE_MS = 2000;
const PULL_INTERVAL_MS = 60 * 1000;

let started = false;
let syncAvailable = true; // set false on 501 (KV not configured) or 401
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pushPending = false;
let sending = false;
let applyingRemote = false;
// Serialized snapshot of the last state we pushed (or just pulled+applied).
// Guards against redundant KV writes when a `dashboard-state-changed` event
// fires but the synced state didn't actually change — belt-and-suspenders on
// top of moving volatile widget titles out of synced state entirely.
let lastPushedState = '';
// The first pull after startSync — a page that writes synced state before
// handing off (the /connect/nebulakit page) waits on it so a newer remote
// snapshot can't land after its write and wipe it.
let initialPull: Promise<void> = Promise.resolve();

function localUpdatedAt(): number {
	const raw = localStorage.getItem(LOCAL_META_KEY);
	const n = raw ? parseInt(raw, 10) : 0;
	return Number.isFinite(n) ? n : 0;
}

function unsentAt(): number {
	const n = parseInt(localStorage.getItem(LOCAL_UNSENT_KEY) ?? '', 10);
	return Number.isFinite(n) ? n : 0;
}

/** Forget the unsent change, unless a newer one was made since `at` was read. */
function clearUnsent(at: number) {
	if (unsentAt() === at) localStorage.removeItem(LOCAL_UNSENT_KEY);
}

function snapshot(): Record<string, string | null> {
	const state: Record<string, string | null> = {};
	for (const key of SYNCED_KEYS) {
		state[key] = localStorage.getItem(key);
	}
	return state;
}

function applySnapshot(state: Record<string, string | null>) {
	applyingRemote = true;
	try {
		const oldLocation = localStorage.getItem('dashboard-location');

		for (const key of SYNCED_KEYS) {
			// A key ABSENT from the remote snapshot means that snapshot predates
			// the key (saved before it was added to SYNCED_KEYS) — NOT a delete.
			// Skip it so a stale blob can't wipe a value only newer clients know
			// about (e.g. a freshly connected Cloudflare/Analytics token). An
			// explicit null (present but cleared) still deletes.
			if (!(key in state)) continue;
			const value = state[key];
			if (value === null) {
				localStorage.removeItem(key);
			} else {
				localStorage.setItem(key, value);
			}
		}

		// Reload stores that cache localStorage state in memory. Columns first:
		// sections are packed against the column count as they load.
		gridColumns.load();
		sections.load();
		widgets.load();
		analyticsConnection.reload();
		cloudflareConnection.reload();
		cloudflareCredentials.reload();
		nebulakitSites.reload();

		// Notify widgets that listen for location changes
		const newLocation = localStorage.getItem('dashboard-location');
		if (newLocation !== oldLocation) {
			if (newLocation) {
				try {
					window.dispatchEvent(
						new CustomEvent('location-changed', { detail: JSON.parse(newLocation) })
					);
				} catch {
					// unparseable location — skip the notification
				}
			} else {
				window.dispatchEvent(new CustomEvent('location-cleared'));
			}
		}

		// We now hold exactly the remote state — record it so an incidental
		// markDirty right after a pull doesn't push the same bytes back.
		lastPushedState = JSON.stringify(snapshot());
	} finally {
		applyingRemote = false;
	}
}

async function pull() {
	if (!syncAvailable || pushPending) return;
	// Read before the request: a change made while it runs has its own push.
	const unsent = unsentAt();
	const before = snapshot();
	try {
		const res = await fetch('/api/dashboard-state');
		if (res.status === 501 || res.status === 401) {
			syncAvailable = false;
			return;
		}
		if (!res.ok) return;

		const data = (await res.json()) as {
			state: Record<string, string | null> | null;
			updatedAt: number;
		};

		if (!data.state) {
			// No remote state yet — seed it with what we have locally
			if (localStorage.getItem('dashboard-widgets')) {
				markDirty();
			}
			return;
		}

		// Last write wins, by when each change was made. A browser that has never
		// synced holds only defaults, so it never beats what the server has.
		if (unsent > data.updatedAt && localUpdatedAt() > 0) {
			if (!sending) await push();
		} else if (data.updatedAt > localUpdatedAt()) {
			// What changed here while the request was out is newer than the
			// answer: keep it, take the rest, and send the two together. A
			// browser that has never synced takes everything.
			const now = snapshot();
			const changed: string[] =
				localUpdatedAt() > 0 ? SYNCED_KEYS.filter((k) => now[k] !== before[k]) : [];
			if (changed.some((k) => LAYOUT_KEYS.includes(k))) changed.push(...LAYOUT_KEYS);
			const incoming = { ...data.state };
			for (const key of changed) delete incoming[key];

			applySnapshot(incoming);
			localStorage.setItem(LOCAL_META_KEY, String(data.updatedAt));
			if (changed.length) {
				lastPushedState = '';
				markDirty();
			} else {
				localStorage.removeItem(LOCAL_UNSENT_KEY);
			}
		} else {
			clearUnsent(unsent);
		}
	} catch {
		// network hiccup — try again next cycle
	}
}

async function push() {
	if (!syncAvailable) return;
	pushPending = false;

	// Nothing actually changed since the last push/pull? Don't burn a KV write.
	const unsent = unsentAt();
	const state = snapshot();
	const stateStr = JSON.stringify(state);
	if (stateStr === lastPushedState) {
		clearUnsent(unsent);
		return;
	}

	const updatedAt = Date.now();
	sending = true;
	try {
		const res = await fetch('/api/dashboard-state', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ state, updatedAt })
		});
		if (res.status === 501 || res.status === 401) {
			syncAvailable = false;
			return;
		}
		if (res.ok) {
			const data = (await res.json()) as { ok: boolean; conflict?: boolean; updatedAt: number };
			if (data.ok) {
				lastPushedState = stateStr;
				localStorage.setItem(LOCAL_META_KEY, String(updatedAt));
				clearUnsent(unsent);
			} else if (data.conflict) {
				// Remote is newer than us — pick it up
				sending = false;
				await pull();
			}
		}
	} catch {
		// network hiccup — the next pull sends it again
	} finally {
		sending = false;
	}
}

/**
 * Call after any local change to synced state. Debounced push.
 * Safe to call from stores even when sync isn't running (no-op).
 */
export function markDirty() {
	if (!browser || !started || !syncAvailable || applyingRemote) return;
	pushPending = true;
	localStorage.setItem(LOCAL_UNSENT_KEY, String(Date.now()));
	if (pushTimer) clearTimeout(pushTimer);
	pushTimer = setTimeout(() => void push(), PUSH_DEBOUNCE_MS);
}

/**
 * Wipe all locally cached dashboard state. Called when a different user
 * signs in on this browser so widget layouts, locations, and the analytics
 * connection never bleed between accounts (locally or up into their KV).
 */
function clearLocalState() {
	for (const key of SYNCED_KEYS) {
		localStorage.removeItem(key);
	}
	localStorage.removeItem(LOCAL_META_KEY);
	localStorage.removeItem(LOCAL_UNSENT_KEY);
	// Not synced, but it is the previous user's layout
	localStorage.removeItem('dashboard-original-layout');
	lastPushedState = ''; // different user — forget the previous account's snapshot

	// Per-widget weather caches hold the previous user's locations
	const stale: string[] = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (key && (key.startsWith('dashboard-weather-data') || key === 'dashboard-stats-board')) stale.push(key);
	}
	stale.forEach((k) => localStorage.removeItem(k));

	gridColumns.load();
	sections.load();
	widgets.load();
	analyticsConnection.reload();
	cloudflareConnection.reload();
	cloudflareCredentials.reload();
	nebulakitSites.reload();
}

/**
 * Start the sync engine. Call once from the dashboard page on mount,
 * passing a stable id for the signed-in user (login or email).
 */
export function startSync(currentUserId: string): () => void {
	if (!browser || started) return () => {};
	started = true;

	// Local state belongs to whoever synced it last. A different account
	// signing in starts from a clean slate, then pulls their own state.
	if (currentUserId) {
		const lastUser = localStorage.getItem(LOCAL_USER_KEY);
		if (lastUser && lastUser !== currentUserId) {
			clearLocalState();
		}
		localStorage.setItem(LOCAL_USER_KEY, currentUserId);
	}

	initialPull = pull();

	const interval = setInterval(() => {
		if (document.visibilityState === 'visible') void pull();
	}, PULL_INTERVAL_MS);

	const onVisible = () => {
		if (document.visibilityState === 'visible') void pull();
	};
	document.addEventListener('visibilitychange', onVisible);

	// Stores dispatch this after writing synced localStorage keys
	const onChanged = () => markDirty();
	window.addEventListener('dashboard-state-changed', onChanged);

	return () => {
		started = false;
		clearInterval(interval);
		document.removeEventListener('visibilitychange', onVisible);
		window.removeEventListener('dashboard-state-changed', onChanged);
		if (pushTimer) clearTimeout(pushTimer);
		pushTimer = null;
		// A change still waiting out its debounce must not be dropped, and
		// `pushPending` must not stay set — pull() skips while it is, so a
		// restarted sync would never pull until the next edit.
		if (pushPending) void push();
	};
}

/** Resolves once the first pull since startSync has finished (or failed). */
export function syncReady(): Promise<void> {
	return initialPull;
}

/**
 * Push any pending change now instead of after the debounce. For a page that
 * changes synced state and then navigates or stops sync straight away.
 */
export async function flushSync(): Promise<void> {
	if (!browser || !started || !syncAvailable) return;
	if (pushTimer) clearTimeout(pushTimer);
	pushTimer = null;
	await push();
}
