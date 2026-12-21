import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
});
