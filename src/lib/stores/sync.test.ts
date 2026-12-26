import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';

vi.mock('$app/environment', () => ({ browser: true }));
const loadable = () => ({ load: vi.fn(), reload: vi.fn() });
vi.mock('$lib/stores/widgets', () => ({
	widgets: loadable(),
	sections: loadable(),
	gridColumns: loadable()
}));
vi.mock('$lib/stores/analyticsConnection', () => ({ analyticsConnection: loadable() }));
vi.mock('$lib/stores/cloudflareConnection', () => ({ cloudflareConnection: loadable() }));
vi.mock('$lib/stores/cloudflareCredentials', () => ({ cloudflareCredentials: loadable() }));
vi.mock('$lib/stores/nebulakitSites', () => ({ nebulakitSites: loadable() }));

function memoryStorage() {
	const m = new Map<string, string>();
	return {
		getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
		setItem: (k: string, v: string) => void m.set(k, String(v)),
		removeItem: (k: string) => void m.delete(k),
		key: (i: number) => [...m.keys()][i] ?? null,
		get length() {
			return m.size;
		}
	};
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('sync engine', () => {
	let fetchMock: ReturnType<typeof vi.fn>;
	let storage: ReturnType<typeof memoryStorage>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.resetModules();
		storage = memoryStorage();
		fetchMock = vi.fn();
		vi.stubGlobal('localStorage', storage);
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('document', {
			visibilityState: 'visible',
			addEventListener: vi.fn(),
			removeEventListener: vi.fn()
		});
		vi.stubGlobal('window', {
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn()
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('pushes a pending change when sync stops instead of dropping it', async () => {
		fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
			init?.method === 'PUT' ? json({ ok: true }) : json({ state: null, updatedAt: 0 })
		);
		const { startSync, markDirty, syncReady } = await import('./sync');
		const stop = startSync('alice');
		await syncReady();

		storage.setItem('dashboard-widgets', '[1]');
		markDirty();
		stop(); // before the 2s debounce fires
		await vi.advanceTimersByTimeAsync(0);

		const puts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
		expect(puts).toHaveLength(1);
		expect(JSON.parse(puts[0][1].body).state['dashboard-widgets']).toBe('[1]');
	});

	it('pulls again after a stop with a pending change and a restart', async () => {
		fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
			init?.method === 'PUT' ? json({ ok: true }) : json({ state: null, updatedAt: 0 })
		);
		const { startSync, markDirty, syncReady } = await import('./sync');
		const stop = startSync('alice');
		await syncReady();
		storage.setItem('dashboard-widgets', '[1]');
		markDirty();
		stop();
		await vi.advanceTimersByTimeAsync(0);

		fetchMock.mockClear();
		fetchMock.mockImplementation(async () => json({ state: null, updatedAt: 0 }));
		startSync('alice');
		await syncReady();
		expect(fetchMock).toHaveBeenCalledWith('/api/dashboard-state');
	});

	it('does not write to KV again when nothing changed since the last push', async () => {
		fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
			init?.method === 'PUT' ? json({ ok: true }) : json({ state: null, updatedAt: 0 })
		);
		const { startSync, markDirty, syncReady } = await import('./sync');
		const stop = startSync('alice');
		await syncReady();
		storage.setItem('dashboard-widgets', '[1]');
		markDirty();
		await vi.advanceTimersByTimeAsync(2500);
		fetchMock.mockClear();
		markDirty(); // same bytes
		await vi.advanceTimersByTimeAsync(2500);
		stop();
		expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);
	});

	it('wipes local state when a different user signs in', async () => {
		storage.setItem('dashboard-sync-user', 'alice');
		storage.setItem('dashboard-widgets', '[1]');
		storage.setItem('dashboard-weather-data-w1', 'x');
		fetchMock.mockImplementation(async () => json({ state: null, updatedAt: 0 }));
		const { startSync, syncReady } = await import('./sync');
		const stop = startSync('bob');
		await syncReady();
		stop();
		expect(storage.getItem('dashboard-widgets')).toBeNull();
		expect(storage.getItem('dashboard-weather-data-w1')).toBeNull();
		expect(storage.getItem('dashboard-sync-user')).toBe('bob');
	});

	it('keeps a local key that is absent from a remote snapshot', async () => {
		storage.setItem('dashboard-cloudflare-credentials', '[{"id":"a"}]');
		fetchMock.mockImplementation(async () =>
			json({ state: { 'dashboard-widgets': '[2]' }, updatedAt: 10 })
		);
		const { startSync, syncReady } = await import('./sync');
		const stop = startSync('alice');
		await syncReady();
		stop();
		expect(storage.getItem('dashboard-widgets')).toBe('[2]');
		expect(storage.getItem('dashboard-cloudflare-credentials')).toBe('[{"id":"a"}]');
	});

	// A server that keeps one snapshot with last-write-wins, like the real route.
	function server(state: Record<string, string | null> | null = null, updatedAt = 0) {
		const remote = { state, updatedAt, offline: false };
		fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
			if (init?.method !== 'PUT') return json({ state: remote.state, updatedAt: remote.updatedAt });
			if (remote.offline) throw new Error('offline');
			const body = JSON.parse(init.body as string);
			if (remote.updatedAt > body.updatedAt)
				return json({ ok: false, conflict: true, updatedAt: remote.updatedAt });
			remote.state = body.state;
			remote.updatedAt = body.updatedAt;
			return json({ ok: true, updatedAt: body.updatedAt });
		});
		return remote;
	}

	// A page load: fresh module state, same localStorage.
	async function load(user = 'alice') {
		vi.resetModules();
		const sync = await import('./sync');
		const stop = sync.startSync(user);
		await sync.syncReady();
		await vi.advanceTimersByTimeAsync(2500);
		return { ...sync, stop };
	}

	function syncedBefore(at: number) {
		storage.setItem('dashboard-sync-user', 'alice');
		storage.setItem('dashboard-sync-updated-at', String(at));
	}

	it('sends a change on the next load when the tab closed before the debounce', async () => {
		vi.setSystemTime(1000);
		syncedBefore(500);
		const remote = server({ 'dashboard-widgets': '[1]' }, 500);
		const first = await load();
		storage.setItem('dashboard-widgets', '[1,2]');
		first.markDirty();
		// The tab dies here: no timer runs and nothing is stopped.
		vi.clearAllTimers();
		await load();
		expect(remote.state?.['dashboard-widgets']).toBe('[1,2]');
		expect(storage.getItem('dashboard-widgets')).toBe('[1,2]');
	});

	it('retries a push that failed, without needing another edit', async () => {
		vi.setSystemTime(1000);
		syncedBefore(500);
		const remote = server({ 'dashboard-widgets': '[1]' }, 500);
		const sync = await load();
		remote.offline = true;
		storage.setItem('dashboard-widgets', '[1,2]');
		sync.markDirty();
		await vi.advanceTimersByTimeAsync(2500);
		remote.offline = false;
		await vi.advanceTimersByTimeAsync(61_000);
		expect(remote.state?.['dashboard-widgets']).toBe('[1,2]');
		sync.stop();
	});

	it('keeps whichever edit is newer: the unsent local one or the remote one', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1000, max: 100_000 }),
				fc.integer({ min: 1000, max: 100_000 }),
				async (localAt, remoteAt) => {
					fc.pre(localAt !== remoteAt);
					storage = memoryStorage();
					vi.stubGlobal('localStorage', storage);
					syncedBefore(500);
					storage.setItem('dashboard-widgets', '["local"]');
					storage.setItem('dashboard-sync-unsent-at', String(localAt));
					const remote = server({ 'dashboard-widgets': '["remote"]' }, remoteAt);
					vi.setSystemTime(200_000);
					const sync = await load();
					sync.stop();
					const winner = localAt > remoteAt ? '["local"]' : '["remote"]';
					expect(storage.getItem('dashboard-widgets')).toBe(winner);
					expect(remote.state?.['dashboard-widgets']).toBe(winner);
					expect(storage.getItem('dashboard-sync-unsent-at')).toBeNull();
				}
			),
			{ numRuns: 50 }
		);
	});

	it('keeps what was changed while a pull was waiting, and takes the rest from the server', async () => {
		const groups = [
			['dashboard-widgets', 'dashboard-sections'],
			['dashboard-zip-code'],
			['dashboard-location']
		];
		await fc.assert(
			fc.asyncProperty(
				fc.subarray([0, 1, 2], { minLength: 1 }),
				// Before or after the 2s debounce: the push may or may not have gone out.
				fc.constantFrom(0, 2500),
				async (edited, wait) => {
					storage = memoryStorage();
					vi.stubGlobal('localStorage', storage);
					vi.resetModules();
					vi.setSystemTime(10_000);
					syncedBefore(500);
					const keys = groups.flat();
					for (const k of keys) storage.setItem(k, '"old"');
					const remote = server(Object.fromEntries(keys.map((k) => [k, '"remote"'])), 900);
					const answer = fetchMock.getMockImplementation()!;
					let release = () => {};
					const held = new Promise<void>((r) => (release = r));
					fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
						if (init?.method === 'PUT') return answer(url, init);
						const res = await answer(url, init); // read before the edit
						await held;
						return res;
					});

					const sync = await import('./sync');
					const stop = sync.startSync('alice');
					// Editing one key of a group is an edit of the group.
					for (const g of edited) storage.setItem(groups[g][0], '"mine"');
					sync.markDirty();
					await vi.advanceTimersByTimeAsync(wait);
					release();
					await sync.syncReady();
					await vi.advanceTimersByTimeAsync(2500);
					stop();

					for (const [g, group] of groups.entries()) {
						for (const [i, k] of group.entries()) {
							// A push that left before the answer carried this device's whole state.
							const local = edited.includes(g) ? (i === 0 ? '"mine"' : '"old"') : null;
							const want = local ?? (wait ? '"old"' : '"remote"');
							expect(storage.getItem(k)).toBe(want);
							expect(remote.state?.[k]).toBe(want);
						}
					}
				}
			),
			{ numRuns: 30 }
		);
	});

	it('never lets a browser that has not synced yet overwrite the remote state', async () => {
		storage.setItem('dashboard-widgets', '["defaults"]');
		storage.setItem('dashboard-sync-unsent-at', '999999');
		const remote = server({ 'dashboard-widgets': '["mine"]' }, 500);
		const sync = await load();
		sync.stop();
		expect(storage.getItem('dashboard-widgets')).toBe('["mine"]');
		expect(remote.state?.['dashboard-widgets']).toBe('["mine"]');
	});
});
