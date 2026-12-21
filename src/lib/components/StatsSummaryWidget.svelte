<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import type { Widget } from '$lib/types/widget';
	import { widgets } from '$lib/stores/widgets';
	import { BOARD_CACHE_KEY, isFresh, readEntry, writeEntry, type BoardEntry } from '$lib/utils/boardCache';
	import { analyticsConnection } from '$lib/stores/analyticsConnection';
	import { cloudflareCredentials } from '$lib/stores/cloudflareCredentials';
	import { nebulakitSites, resolveSite } from '$lib/stores/nebulakitSites';
	import { revealWidget } from '$lib/utils/revealWidget';
	import { metricColor } from '$lib/utils/metricColors';
	import {
		MEASURE_LABEL,
		analyticsTraffic,
		barShare,
		cloudflareTraffic,
		compactNumber,
		formatChange,
		hostInName,
		shiftDay,
		spliceSeries,
		tailDays,
		hostOf,
		maxByMeasure,
		mergeSites,
		nebulakitTraffic,
		rankSites,
		sparkPath,
		summarize,
		type SiteRow,
		type SitePart,
		type SortMode,
		type SourceKind,
		type TrafficSeries
	} from '$lib/utils/siteBoard';

	// A board of every site the dashboard can see, one row per site, merged across
	// NebulaKit, Cloudflare and Google Analytics. It has no settings of its own:
	// it uses the connections you already made. Only the time window and sort
	// order are remembered (in this widget's config).
	export let widget: Widget;

	const REFRESH_INTERVAL = 5 * 60 * 1000;
	const CONCURRENCY = 5;
	const SPARK_W = 100;
	const SPARK_H = 24;
	const SHOW_SEARCH_AT = 8;

	const WINDOWS = [
		{ days: 1, label: '24h', long: 'the last 24 hours', recent: 'last 6 hours' },
		{ days: 7, label: '7d', long: 'the last 7 days', recent: 'last 2 days' },
		{ days: 30, label: '30d', long: 'the last 30 days', recent: 'last 8 days' }
	];
	const SORTS: { id: SortMode; label: string; hint: string }[] = [
		{ id: 'traffic', label: 'Traffic', hint: 'Busiest first' },
		{ id: 'trending', label: 'Trending', hint: 'Biggest recent rise first' },
		{ id: 'name', label: 'A–Z', hint: 'Alphabetical' }
	];
	const ICON: Record<SourceKind, string> = { nebulakit: '🌌', cloudflare: '🟠', analytics: '📊' };
	const SOURCE_NAME: Record<SourceKind, string> = {
		nebulakit: 'NebulaKit',
		cloudflare: 'Cloudflare',
		analytics: 'Google Analytics'
	};
	const FALLBACK_URL: Partial<Record<SourceKind, string>> = {
		cloudflare: 'https://dash.cloudflare.com/',
		analytics: 'https://analytics.google.com/'
	};

	const saved = widget.config?.statsSummary;
	let days = WINDOWS.some((w) => w.days === saved?.days) ? saved!.days! : 7;
	let sort: SortMode = SORTS.some((s) => s.id === saved?.sort) ? saved!.sort! : 'traffic';
	let query = '';

	// ─── Parts: one entry per site as one source sees it ─
	let parts: Record<string, SitePart> = {};
	let notices: Partial<Record<SourceKind, string>> = {};
	let generation = 0;
	let timer: ReturnType<typeof setInterval> | null = null;
	let mounted = false;

	// Which dashboard widget shows a given site, so a row can jump to it.
	$: widgetBySite = (() => {
		const map: Record<string, string> = {};
		for (const w of $widgets as Widget[]) {
			if (w.type === 'nebulakit') {
				const site = resolveSite($nebulakitSites.sites, w.config?.nebulakit?.siteId);
				if (site) map[`nk:${site.id}`] ??= w.id;
			} else if (w.type === 'google-analytics' && w.config?.analytics?.propertyId) {
				map[`ga:${w.config.analytics.propertyId}`] ??= w.id;
			}
		}
		return map;
	})();

	// Only sites that already have a widget on the dashboard get a row; their Cloudflare domains ride along.
	$: coverage = (() => {
		const nk = new Set<string>();
		const ga = new Set<string>();
		for (const w of $widgets as Widget[]) {
			if (w.type === 'nebulakit') {
				const site = resolveSite($nebulakitSites.sites, w.config?.nebulakit?.siteId);
				if (site) nk.add(site.id);
			} else if (w.type === 'google-analytics' && w.config?.analytics?.propertyId) {
				ga.add(w.config.analytics.propertyId);
			}
		}
		return { nk, ga, key: JSON.stringify([[...nk].sort(), [...ga].sort()]) };
	})();

	$: allParts = Object.values(parts).map((p) => (widgetBySite[p.id] ? { ...p, widgetId: widgetBySite[p.id] } : p));
	$: rows = mergeSites(allParts).filter((r) => r.parts.some((p) => p.kind !== 'cloudflare'));
	$: ranked = rankSites(rows, sort, query);
	$: maxes = maxByMeasure(rows);
	$: info = summarize(rows);
	$: windowInfo = WINDOWS.find((w) => w.days === days) ?? WINDOWS[1];
	$: noticeList = (Object.entries(notices) as [SourceKind, string][]).filter(([, m]) => m);

	// ─── Talking to the APIs ────────────────────────────
	interface Reply {
		ok: boolean;
		status: number;
		data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
	}
	async function post(url: string, body: unknown): Promise<Reply> {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		const data = await res.json().catch(() => ({}));
		return { ok: res.ok, status: res.status, data };
	}

	function setPart(gen: number, id: string, patch: Partial<SitePart>) {
		if (gen !== generation || !parts[id]) return;
		parts = { ...parts, [id]: { ...parts[id], ...patch } };
	}
	// Ids a source listed in this refresh; the cached ones that were not listed are gone.
	let listed = new Set<string>();
	function addParts(gen: number, list: SitePart[]) {
		if (gen !== generation) return;
		const next = { ...parts };
		for (const p of list) {
			const old = next[p.id];
			listed.add(p.id);
			// Keep what the cache already knows while the fresh numbers come in.
			next[p.id] = old
				? {
						...p,
						traffic: old.traffic,
						state: old.traffic ? 'ok' : 'loading',
						host: old.domainKnown ? old.host : p.host,
						domainKnown: old.domainKnown
					}
				: p;
		}
		parts = next;
	}

	// ─── Local copy: paint from it at once, fetch only what it lacks ───
	let cachedById: Record<string, SitePart> = {};
	let cacheAgeDays = 0;
	const today = () => new Date().toISOString().slice(0, 10);

	/** Days to fetch for a site: just the recent ones when the cache holds the rest. */
	function plan(id: string, allowed?: number[]): number {
		let n = tailDays(cachedById[id]?.traffic, days, today(), cacheAgeDays);
		if (n !== null && allowed) n = allowed.find((v) => v >= n!) ?? null;
		return n !== null && n < days ? n : days;
	}
	function settle(id: string, fresh: TrafficSeries | null, used: number): TrafficSeries | null {
		if (!fresh) return null;
		const stamped = fresh.dates ? { ...fresh, from: shiftDay(today(), -(used - 1)) } : fresh;
		return used < days ? spliceSeries(cachedById[id]?.traffic, stamped, days, today(), used) : stamped;
	}
	function notice(gen: number, kind: SourceKind, message: string) {
		if (gen === generation) notices = { ...notices, [kind]: message };
	}
	function failure(r: Reply): { reconnect: boolean; text: string } {
		return { reconnect: r.data?.code === 'reconnect_required' || r.status === 401, text: r.data?.error || `HTTP ${r.status}` };
	}

	type Task = () => Promise<void>;

	/** Run `tasks` a few at a time; a newer refresh (or unmount) stops the old one. */
	async function runQueue(tasks: Task[], gen: number) {
		let next = 0;
		const worker = async () => {
			while (next < tasks.length && gen === generation) {
				const task = tasks[next++];
				try {
					await task();
				} catch {
					/* each task reports its own failure */
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
	}

	function nebulakitTasks(gen: number): Task[] {
		const sites = $nebulakitSites.sites.filter((s) => coverage.nk.has(s.id));
		addParts(
			gen,
			sites.map((s) => ({
				kind: 'nebulakit' as const,
				id: `nk:${s.id}`,
				name: s.label || hostOf(s.url) || s.url,
				host: hostOf(s.url),
				url: s.url,
				traffic: null,
				state: 'loading' as const
			}))
		);
		return sites.map((s) => async () => {
			const used = plan(`nk:${s.id}`, [7, 30, 90]);
			const r = await post(`/api/nebulakit?${new URLSearchParams({ action: 'summary', days: String(used) })}`, {
				url: s.url,
				token: s.token
			});
			if (r.ok) setPart(gen, `nk:${s.id}`, { traffic: settle(`nk:${s.id}`, nebulakitTraffic(r.data, used), used), state: 'ok', error: undefined });
			else {
				const f = failure(r);
				setPart(gen, `nk:${s.id}`, { state: 'error', error: f.reconnect ? 'Reconnect needed' : f.text });
			}
		});
	}

	async function cloudflareTasks(gen: number): Promise<Task[]> {
		if (coverage.nk.size + coverage.ga.size === 0) return [];
		const tokens = [...new Set($cloudflareCredentials.credentials.map((c) => c.token).filter(Boolean))];
		const tasks: Task[] = [];
		const seen = new Set<string>();
		await Promise.all(
			tokens.map(async (token) => {
				try {
					const acc = await post('/api/cloudflare?action=accounts', { apiToken: token });
					if (!acc.ok) {
						const f = failure(acc);
						notice(gen, 'cloudflare', f.reconnect ? 'A Cloudflare key needs reconnecting; its domains are left out.' : `Cloudflare: ${f.text}`);
						return;
					}
					for (const account of acc.data.accounts ?? []) {
						const z = await post(`/api/cloudflare?${new URLSearchParams({ action: 'zones', accountId: account.id })}`, { apiToken: token });
						if (!z.ok) continue;
						const zones = ((z.data.zones ?? []) as { id: string; name: string }[]).filter((zone) => !seen.has(zone.id));
						zones.forEach((zone) => seen.add(zone.id));
						for (const zone of zones) {
							tasks.push(async () => {
								// A domain is only shown, and only fetched, when a site we have a widget for lives in it.
								const zoneHost = hostOf(zone.name);
								const claimed =
									zoneHost &&
									Object.values(parts).some(
										(x) => x.kind !== 'cloudflare' && x.host && (x.host === zoneHost || x.host.endsWith('.' + zoneHost))
									);
								if (!claimed) return;
								addParts(gen, [
									{
										kind: 'cloudflare' as const,
										id: `cf:${zone.id}`,
										name: zone.name,
										host: zoneHost,
										url: FALLBACK_URL.cloudflare,
										traffic: null,
										state: 'loading' as const
									}
								]);
								const used = plan(`cf:${zone.id}`);
								const r = await post(
									`/api/cloudflare?${new URLSearchParams({ action: 'zone-analytics', zoneId: zone.id, days: String(used) })}`,
									{ apiToken: token }
								);
								if (r.ok) setPart(gen, `cf:${zone.id}`, { traffic: settle(`cf:${zone.id}`, cloudflareTraffic(r.data), used), state: 'ok', error: undefined });
								else setPart(gen, `cf:${zone.id}`, { state: 'error', error: failure(r).text });
							});
						}
					}
				} catch {
					notice(gen, 'cloudflare', 'Cloudflare could not be reached.');
				}
			})
		);
		return tasks;
	}

	/** Of a property's domains, prefer one that sits in a known Cloudflare zone. */
	function pickHost(hosts: string[]): string | null {
		const zones = Object.values(parts).filter((x) => x.kind === 'cloudflare' && x.host).map((x) => x.host!);
		const inZone = hosts.find((h) => zones.some((z) => h === z || h.endsWith('.' + z)));
		return inZone ?? hosts[0] ?? null;
	}

	async function analyticsTasks(gen: number): Promise<Task[]> {
		const token = $analyticsConnection.refreshToken;
		if (!token) return [];
		try {
			const r = await post('/api/analytics?action=properties', { refreshToken: token });
			if (!r.ok) {
				const f = failure(r);
				notice(gen, 'analytics', f.reconnect ? 'Google Analytics needs reconnecting; its properties are left out.' : `Google Analytics: ${f.text}`);
				return [];
			}
			const props = ((r.data.properties ?? []) as { propertyId: string; displayName: string }[]).filter((p) => coverage.ga.has(p.propertyId));
			addParts(
				gen,
				props.map((p) => ({
					kind: 'analytics' as const,
					id: `ga:${p.propertyId}`,
					name: p.displayName,
					host: hostInName(p.displayName),
					url: FALLBACK_URL.analytics,
					traffic: null,
					state: 'loading' as const
				}))
			);
			return props.map((p) => async () => {
				// The property's real domain, so it can join its Cloudflare and NebulaKit rows.
				if (!cachedById[`ga:${p.propertyId}`]?.domainKnown) {
					try {
						const d = await post(`/api/analytics?${new URLSearchParams({ action: 'domains', propertyId: p.propertyId })}`, { refreshToken: token });
						const host = pickHost(d.ok ? ((d.data.domains ?? []) as string[]) : []);
						if (host) setPart(gen, `ga:${p.propertyId}`, { host, domainKnown: true });
					} catch {
						// Best effort: the name-based guess stays.
					}
				}
				const used = plan(`ga:${p.propertyId}`);
				const rep = await post(
					`/api/analytics?${new URLSearchParams({ action: 'report', propertyId: p.propertyId, metrics: 'sessions', days: String(used) })}`,
					{ refreshToken: token }
				);
				if (rep.ok) setPart(gen, `ga:${p.propertyId}`, { traffic: settle(`ga:${p.propertyId}`, analyticsTraffic(rep.data.rows), used), state: 'ok', error: undefined });
				else setPart(gen, `ga:${p.propertyId}`, { state: 'error', error: failure(rep).text });
			});
		} catch {
			notice(gen, 'analytics', 'Google Analytics could not be reached.');
			return [];
		}
	}

	function readCache(): BoardEntry | null {
		try {
			return readEntry(localStorage.getItem(BOARD_CACHE_KEY), days, Date.now());
		} catch {
			return null;
		}
	}
	function saveCache() {
		try {
			const entry: BoardEntry = { at: Date.now(), sig: connections, parts: Object.values(parts) };
			localStorage.setItem(BOARD_CACHE_KEY, writeEntry(localStorage.getItem(BOARD_CACHE_KEY), days, entry));
		} catch {
			// Storage full or blocked: the board still works, it just refetches next time.
		}
	}

	async function refresh() {
		const gen = ++generation;
		notices = {};
		listed = new Set();
		// Paint the saved numbers first; a recent copy needs no fetch at all.
		const entry = readCache();
		cachedById = Object.fromEntries((entry?.parts ?? []).map((p) => [p.id, p]));
		cacheAgeDays = entry ? (Date.now() - entry.at) / 86_400_000 : 0;
		parts = { ...cachedById };
		if (isFresh(entry, connections, Date.now())) return;
		// Rows appear as soon as each source lists its sites; the numbers fill in after.
		const nk = nebulakitTasks(gen);
		const [cf, ga] = await Promise.all([cloudflareTasks(gen), analyticsTasks(gen)]);
		// Cloudflare last: it needs the other sources' domains to know which zones to show.
		await runQueue([...nk, ...ga], gen);
		await runQueue(cf, gen);
		if (gen !== generation) return;
		parts = Object.fromEntries(Object.entries(parts).filter(([id]) => listed.has(id)));
		saveCache();
	}

	// Refresh when the window or the connections change, not on every widget-store tick.
	$: connections = JSON.stringify([
		$nebulakitSites.sites.map((s) => [s.id, s.url, s.token, s.label]),
		$cloudflareCredentials.credentials.map((c) => c.token),
		$analyticsConnection.refreshToken,
		coverage.key
	]);
	$: signature = `${days}|${connections}`;
	let lastSignature = '';
	$: if (browser && mounted && signature !== lastSignature) {
		lastSignature = signature;
		void refresh();
	}

	onMount(() => {
		mounted = true;
		timer = setInterval(() => {
			if (!document.hidden) void refresh();
		}, REFRESH_INTERVAL);
	});
	onDestroy(() => {
		generation++;
		if (timer) clearInterval(timer);
	});

	// ─── Controls ───────────────────────────────────────
	function save() {
		widgets.updateWidgetConfig(widget.id, { statsSummary: { days, sort } });
	}
	function setDays(d: number) {
		if (d === days) return;
		days = d;
		save();
	}
	function setSort(s: SortMode) {
		if (s === sort) return;
		sort = s;
		save();
	}

	function open(row: SiteRow) {
		if (row.widgetId) revealWidget(row.widgetId);
		else if (row.url) window.open(row.url, '_blank', 'noopener,noreferrer');
	}
	function actionHint(row: SiteRow): string {
		if (row.widgetId) return 'Go to its widget';
		const p = row.parts.find((x) => x.url && x.url === row.url);
		return p ? `Open in ${SOURCE_NAME[p.kind]}` : '';
	}
	function describe(row: SiteRow): string {
		if (!row.traffic) return `${row.name}: ${row.loading ? 'loading' : (row.error ?? 'no traffic data')}`;
		const t = row.trend;
		const mood =
			t.state === 'hot' || t.state === 'up'
				? `, busier lately (${formatChange(t)})`
				: t.state === 'new'
					? ', new traffic lately'
					: t.state === 'down' || t.state === 'cool'
						? `, quieter lately (${formatChange(t)})`
						: '';
		return `${row.name}: ${compactNumber(t.total)} ${MEASURE_LABEL[row.traffic.measure]} in ${windowInfo.long}${mood}`;
	}
	function colorFor(series: TrafficSeries): string {
		return metricColor(series.measure);
	}
</script>

<div class="board">
	{#if rows.length === 0 && !mounted}
		<p class="note">Loading sites…</p>
	{:else if rows.length === 0}
		<p class="note">
			Add a NebulaKit or Google Analytics widget and its site shows up here, with its Cloudflare domain and a trend graph.
		</p>
	{:else}
		<p class="summary" aria-live="polite">
			<b>{info.sites}</b>
			{info.sites === 1 ? 'site' : 'sites'}
			{#if info.hot > 0}<span class="sep">·</span><span class="hot-count">▲ {info.hot} busier lately</span>{/if}
			{#if info.loaded < info.sites}<span class="sep">·</span><span class="progress">loading {info.loaded}/{info.sites}</span>{/if}
		</p>

		<div class="controls">
			<div class="seg" role="group" aria-label="Time window">
				{#each WINDOWS as w (w.days)}
					<button type="button" class:on={days === w.days} aria-pressed={days === w.days} title="Traffic over {w.long}" on:click={() => setDays(w.days)}>{w.label}</button>
				{/each}
			</div>
			<div class="seg" role="group" aria-label="Sort sites">
				{#each SORTS as s (s.id)}
					<button type="button" class:on={sort === s.id} aria-pressed={sort === s.id} title={s.hint} on:click={() => setSort(s.id)}>{s.label}</button>
				{/each}
			</div>
		</div>
		{#if rows.length > SHOW_SEARCH_AT}
			<input class="search" type="search" placeholder="Find a site" aria-label="Find a site" bind:value={query} />
		{/if}

		<ul class="list">
			{#each ranked as row (row.key)}
				{@const spark = row.traffic ? sparkPath(row.traffic.values, SPARK_W, SPARK_H) : null}
				{@const color = row.traffic ? colorFor(row.traffic) : ''}
				{@const clickable = !!(row.widgetId || row.url)}
				<li>
					<button
						type="button"
						class="row {row.trend.state}"
						class:inert={!clickable}
						disabled={!clickable}
						aria-label={describe(row)}
						title={actionHint(row)}
						on:click={() => open(row)}
					>
						<span class="bar" style="width: {Math.round(barShare(row, maxes) * 100)}%"></span>
						<span class="name">
							<span class="text">{row.name}</span>
							<span class="srcs" aria-hidden="true">
								{#each row.parts as p (p.id)}<span title={SOURCE_NAME[p.kind]}>{ICON[p.kind]}</span>{/each}
							</span>
						</span>
						<span class="trend" aria-hidden="true">
							{#if spark}
								<svg viewBox="0 0 {SPARK_W} {SPARK_H}" preserveAspectRatio="none">
									<path d={spark.area} style="fill: {color}" fill-opacity="0.16" />
									<path d={spark.line} class="line" style="stroke: {color}" />
								</svg>
							{/if}
						</span>
						<span class="total" aria-hidden="true">
							{#if row.traffic}
								<b>{compactNumber(row.trend.total)}</b><span class="unit">{MEASURE_LABEL[row.traffic.measure]}</span>
							{:else if row.loading}
								<span class="shimmer"></span>
							{:else}
								<span class="unit" title={row.error ?? ''}>{row.error ? '⚠ error' : 'no data'}</span>
							{/if}
						</span>
						<span class="chg" aria-hidden="true">{row.traffic ? formatChange(row.trend) : ''}</span>
					</button>
				</li>
			{:else}
				<li class="note">No site matches “{query}”.</li>
			{/each}
		</ul>

		<p class="legend">
			Showing {windowInfo.long}. <span class="hot-key">▲</span> = busier lately: the {windowInfo.recent} against the rest. {SORTS.find((s) => s.id === sort)?.hint}.
		</p>
		{#each noticeList as [kind, message] (kind)}
			<p class="note warn">{ICON[kind]} {message}</p>
		{/each}
	{/if}
</div>

<style>
	.board {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		min-width: 0;
	}
	.summary {
		margin: 0;
		font-size: 0.85rem;
		color: var(--text-secondary);
	}
	.summary b {
		color: var(--text-primary);
		font-size: 1rem;
	}
	.sep {
		margin: 0 0.35rem;
	}
	.hot-count {
		color: var(--primary-color);
		font-weight: 700;
	}
	.progress {
		font-variant-numeric: tabular-nums;
	}

	.controls {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		justify-content: space-between;
	}
	.seg {
		display: inline-flex;
		background: var(--surface-variant);
		border-radius: var(--radius-control);
		padding: 2px;
	}
	.seg button {
		background: none;
		border: none;
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.72rem;
		font-weight: 600;
		padding: 0.25rem 0.6rem;
		border-radius: calc(var(--radius-control) - 2px);
		cursor: pointer;
	}
	.seg button:hover {
		color: var(--text-primary);
	}
	.seg button.on {
		background: var(--surface);
		color: var(--text-primary);
		box-shadow: 0 1px 2px color-mix(in oklab, var(--text-primary) 18%, transparent);
	}
	.seg button:focus-visible,
	.search:focus-visible,
	.row:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 1px;
	}
	.search {
		width: 100%;
		box-sizing: border-box;
		padding: 0.35rem 0.6rem;
		font: inherit;
		font-size: 0.78rem;
		color: var(--text-primary);
		background: var(--surface-variant);
		border: 1px solid transparent;
		border-radius: var(--radius-control);
	}

	.list {
		list-style: none;
		margin: 0;
		padding: 0;
		max-height: 26rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		display: flex;
		flex-direction: column;
	}
	.row {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 3.4rem 3.9rem 3.1rem;
		align-items: center;
		gap: 0.4rem;
		width: 100%;
		box-sizing: border-box;
		padding: 0.2rem 0.4rem;
		background: none;
		border: none;
		border-left: 3px solid transparent;
		border-radius: var(--radius-control);
		font: inherit;
		color: var(--text-primary);
		text-align: left;
		cursor: pointer;
		overflow: hidden;
	}
	.row:hover:not(:disabled) {
		background: var(--surface-variant);
	}
	.row.inert {
		cursor: default;
	}
	.row:disabled {
		color: var(--text-primary);
	}
	.row.hot,
	.row.new {
		border-left-color: var(--primary-color);
	}
	/* A bar behind the row, sized against sites that count the same thing: long = a lot of traffic. */
	.bar {
		position: absolute;
		inset: 0 auto 0 0;
		background: color-mix(in oklab, var(--primary-color) 11%, transparent);
		pointer-events: none;
		transition: width 0.3s ease;
	}
	.name,
	.trend,
	.total,
	.chg {
		position: relative;
	}
	.name {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		min-width: 0;
		font-size: 0.8rem;
		font-weight: 600;
	}
	.text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.srcs {
		flex: none;
		font-size: 0.55rem;
		opacity: 0.65;
		display: inline-flex;
	}
	.trend {
		height: 1.3rem;
	}
	.trend svg {
		display: block;
		width: 100%;
		height: 100%;
		overflow: visible;
	}
	.line {
		fill: none;
		stroke-width: 1.6;
		stroke-linecap: round;
		stroke-linejoin: round;
		vector-effect: non-scaling-stroke;
	}
	.total {
		display: flex;
		align-items: baseline;
		justify-content: flex-end;
		gap: 0.25rem;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.total b {
		font-size: 0.85rem;
	}
	.unit {
		font-size: 0.58rem;
		color: var(--text-secondary);
	}
	.chg {
		justify-self: end;
		font-size: 0.7rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		padding: 0.05rem 0.35rem;
		border-radius: 999px;
		color: var(--text-secondary);
	}
	.row.hot .chg,
	.row.new .chg {
		color: var(--primary-color);
		background: color-mix(in oklab, var(--primary-color) 16%, transparent);
	}
	.row.up .chg {
		color: var(--text-primary);
	}
	.shimmer {
		width: 2.2rem;
		height: 0.7rem;
		border-radius: 4px;
		background: var(--surface-variant);
		animation: pulse 1.2s ease-in-out infinite;
	}
	@keyframes pulse {
		50% {
			opacity: 0.45;
		}
	}

	.legend,
	.note {
		margin: 0;
		font-size: 0.68rem;
		line-height: 1.35;
		color: var(--text-secondary);
	}
	.note {
		font-size: 0.8rem;
	}
	.note.warn {
		color: var(--warning);
	}
	.hot-key {
		color: var(--primary-color);
		font-weight: 700;
	}

	/* Narrow widget: drop the little graph before squeezing the names. */
	@container (max-width: 22rem) {
		.row {
			grid-template-columns: minmax(0, 1fr) 3.9rem 3rem;
		}
		.trend {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.bar {
			transition: none;
		}
		.shimmer {
			animation: none;
		}
	}
</style>
