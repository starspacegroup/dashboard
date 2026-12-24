<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import type { Widget } from '$lib/types/widget';
	import { widgets } from '$lib/stores/widgets';
	import { countsLocalDays, dayInZone, nebulakitDays, viewerZone } from '$lib/utils/localTime';
	import { BOARD_CACHE_KEY, isFresh, readEntry, writeEntry, type BoardEntry } from '$lib/utils/boardCache';
	import { analyticsConnection } from '$lib/stores/analyticsConnection';
	import { cloudflareCredentials, resolveToken } from '$lib/stores/cloudflareCredentials';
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
		fillDays,
		hostInName,
		trimDays,
		nebulakitTops,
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
	let expanded = new Set<string>();
	function toggle(key: string) {
		const next = new Set(expanded);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		expanded = next;
	}

	// ─── Parts: one entry per site as one source sees it ─
	let parts: Record<string, SitePart> = {};
	let notices: Partial<Record<SourceKind, string>> = {};
	let generation = 0;
	let timer: ReturnType<typeof setInterval> | null = null;
	let mounted = false;

	// Every widget instance already on the dashboard says which sites it covers. They are rolled up here:
	// a NebulaKit widget claims its site, a Google Analytics widget its property, a Cloudflare widget its
	// account's domains (or the one domain it is set to). A row jumps to the widget behind it.
	$: roll = (() => {
		const widgetFor: Record<string, string> = {};
		const cfByAccount: Record<string, string> = {};
		const cfZones: Record<string, string> = {};
		const nk = new Set<string>();
		const ga = new Set<string>();
		for (const w of $widgets as Widget[]) {
			if (w.type === 'nebulakit') {
				const site = resolveSite($nebulakitSites.sites, w.config?.nebulakit?.siteId);
				if (site) {
					nk.add(site.id);
					widgetFor[`nk:${site.id}`] ??= w.id;
				}
			} else if (w.type === 'google-analytics' && w.config?.analytics?.propertyId) {
				ga.add(w.config.analytics.propertyId);
				widgetFor[`ga:${w.config.analytics.propertyId}`] ??= w.id;
			} else if (w.type === 'cloudflare') {
				const token = resolveToken($cloudflareCredentials.credentials, w.config?.cloudflare?.credentialId);
				if (!token) continue;
				const c = w.config?.cloudflare;
				cfByAccount[`${token.slice(-8)}:${c?.accountId || '*'}`] ??= w.id;
				if (c?.zoneId) cfZones[c.zoneId] ??= w.id;
			}
		}
		const cfWidget = (part: SitePart): string | undefined =>
			cfZones[part.id.slice(3)] ?? (part.group ? (cfByAccount[part.group] ?? cfByAccount[part.group.replace(/:[^:]*$/, ':*')]) : undefined);
		return { widgetFor, cfWidget, nk, ga, zones: new Set(Object.keys(cfZones)), key: JSON.stringify([[...nk].sort(), [...ga].sort(), cfByAccount, cfZones]) };
	})();
	$: coverage = roll;

	$: allParts = Object.values(parts).map((p) => {
		const id = p.kind === 'cloudflare' ? roll.cfWidget(p) : roll.widgetFor[p.id];
		const shown: SitePart = {
			...p,
			traffic: trimDays(p.traffic, days, today(p.traffic)),
			// Top page/source/country come from the whole fetched window, so say so when the view is shorter.
			tops: days === 1 || days === 30 ? p.tops : p.tops?.map((t) => ({ ...t, label: `${t.label} (30d)` }))
		};
		return id ? { ...shown, widgetId: id } : shown;
	});
	$: rows = mergeSites(allParts);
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
	const zone = viewerZone();
	// A series counted in another zone's days can be a day ahead of the viewer, so don't cut that day off.
	const today = (series?: TrafficSeries | null) => {
		const local = dayInZone(Date.now(), zone);
		const utc = dayInZone(Date.now(), 'UTC');
		return series?.foreignDays && utc > local ? utc : local;
	};
	// One 30-day copy serves the 7d and 30d views (cut down for display), so switching between them never refetches.
	// Only 24h is its own fetch: NebulaKit's hourly data differs from its daily data.
	const win = () => (days === 1 ? 1 : 30);

	/** Days to fetch for a site: just the recent ones when the cache holds the rest. */
	const TOPS_MAX_AGE = 6 * 3600 * 1000;
	function plan(id: string, allowed?: number[]): number {
		// A NebulaKit card's top page/source/country only come from a whole-window fetch; keep them under 6h old.
		if (id.startsWith('nk:') && !(cachedById[id]?.fullAt && Date.now() - cachedById[id].fullAt! < TOPS_MAX_AGE)) return win();
		const old = cachedById[id]?.traffic;
		// Cloudflare decides by the range asked whether it can give local days, so always ask for the whole window.
		// A copy in other days can't be topped up either.
		if (id.startsWith('cf:') || old?.foreignDays) return win();
		let n = tailDays(old, win(), today(), cacheAgeDays);
		if (n !== null && allowed) n = allowed.find((v) => v >= n!) ?? null;
		return n !== null && n < win() ? n : win();
	}
	function settle(id: string, fresh: TrafficSeries | null, used: number, local: boolean): TrafficSeries | null {
		if (!fresh) return null;
		// A top-up in other days would mix two calendars: keep the local copy until a whole fetch.
		if (!local && used < win()) return cachedById[id]?.traffic ?? null;
		const series: TrafficSeries = local ? fresh : { ...fresh, foreignDays: true };
		const day = today(series);
		const stamped = series.dates ? { ...series, from: shiftDay(day, -(used - 1)) } : series;
		const joined = used < win() ? spliceSeries(cachedById[id]?.traffic, stamped, win(), day, used) : stamped;
		return fillDays(joined, win(), day);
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
			const r = await post(`/api/nebulakit?${new URLSearchParams({ action: 'summary', days: String(used), tz: zone })}`, {
				url: s.url,
				token: s.token
			});
			const days_ = r.ok ? nebulakitDays(r.data, zone) : null;
			if (r.ok && days_) setPart(gen, `nk:${s.id}`, {
					traffic: settle(
						`nk:${s.id}`,
						nebulakitTraffic(used === 1 ? r.data : { traffic: { ...r.data.traffic, daily: days_.daily } }, used),
						used,
						used === 1 || days_.local
					),
					...(used === win()
						? { tops: nebulakitTops(r.data), fullAt: Date.now() }
						: { tops: cachedById[`nk:${s.id}`]?.tops, fullAt: cachedById[`nk:${s.id}`]?.fullAt }),
					state: 'ok',
					error: undefined
				});
			else {
				const f = failure(r);
				setPart(gen, `nk:${s.id}`, { state: 'error', error: f.reconnect ? 'Reconnect needed' : f.text });
			}
		});
	}

	async function cloudflareTasks(gen: number): Promise<Task[]> {
		if (coverage.nk.size + coverage.ga.size + coverage.zones.size === 0) return [];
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
						const zones = ((z.data.zones ?? []) as { id: string; name: string }[]).filter((x) => !seen.has(x.id));
						zones.forEach((x) => seen.add(x.id));
						for (const cfZone of zones) {
							tasks.push(async () => {
								// A domain is only shown, and only fetched, when a site we have a widget for lives in it.
								const zoneHost = hostOf(cfZone.name);
								const claimed =
									zoneHost &&
									Object.values(parts).some(
										(x) => x.kind !== 'cloudflare' && x.host && (x.host === zoneHost || x.host.endsWith('.' + zoneHost))
									);
								if (!claimed && !coverage.zones.has(cfZone.id)) return;
								addParts(gen, [
									{
										kind: 'cloudflare' as const,
										id: `cf:${cfZone.id}`,
										name: cfZone.name,
										host: zoneHost,
										group: `${token.slice(-8)}:${account.id}`,
										url: FALLBACK_URL.cloudflare,
										traffic: null,
										state: 'loading' as const
									}
								]);
								const used = plan(`cf:${cfZone.id}`);
								const r = await post(
									`/api/cloudflare?${new URLSearchParams({ action: 'zone-analytics', zoneId: cfZone.id, days: String(used), tz: zone })}`,
									{ apiToken: token }
								);
								if (r.ok) setPart(gen, `cf:${cfZone.id}`, { traffic: settle(`cf:${cfZone.id}`, cloudflareTraffic(r.data), used, countsLocalDays(r.data.bucketZone, zone)), state: 'ok', error: undefined });
								else setPart(gen, `cf:${cfZone.id}`, { state: 'error', error: failure(r).text });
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
					`/api/analytics?${new URLSearchParams({ action: 'report', propertyId: p.propertyId, metrics: 'sessions,screenPageViews', days: String(used), tz: zone, through: 'today' })}`,
					{ refreshToken: token }
				);
				if (rep.ok) setPart(gen, `ga:${p.propertyId}`, { traffic: settle(`ga:${p.propertyId}`, analyticsTraffic(rep.data.rows), used, countsLocalDays(rep.data.bucketZone, zone)), state: 'ok', error: undefined });
				else setPart(gen, `ga:${p.propertyId}`, { state: 'error', error: failure(rep).text });
			});
		} catch {
			notice(gen, 'analytics', 'Google Analytics could not be reached.');
			return [];
		}
	}

	function readCache(): BoardEntry | null {
		try {
			const entry = readEntry(localStorage.getItem(BOARD_CACHE_KEY), win(), Date.now());
			// A copy counted for another time zone has different days.
			return entry?.sig.startsWith(JSON.stringify([zone]).slice(0, -1)) ? entry : null;
		} catch {
			return null;
		}
	}
	function saveCache() {
		try {
			const entry: BoardEntry = { at: Date.now(), sig: connections, parts: Object.values(parts) };
			localStorage.setItem(BOARD_CACHE_KEY, writeEntry(localStorage.getItem(BOARD_CACHE_KEY), win(), entry));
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
		// Paint the saved numbers, or (a window with no copy yet) keep the cards and let their numbers refill.
		parts = entry
			? { ...cachedById }
			: Object.fromEntries(Object.entries(parts).map(([id, p]) => [id, { ...p, traffic: null, state: 'loading' as const }]));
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
		zone,
		$nebulakitSites.sites.map((s) => [s.id, s.url, s.token, s.label]),
		$cloudflareCredentials.credentials.map((c) => c.token),
		$analyticsConnection.refreshToken,
		coverage.key
	]);
	$: signature = `${days === 1 ? 1 : 30}|${connections}`;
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
				{@const spark = row.traffic ? sparkPath(row.traffic.values, SPARK_W, SPARK_H, 2) : null}
				{@const color = row.traffic ? colorFor(row.traffic) : ''}
				{@const open_ = expanded.has(row.key)}
				<li class="tile {row.trend.state}" class:open={open_}>
					<button
						type="button"
						class="face"
						aria-expanded={open_}
						aria-label={describe(row)}
						title={open_ ? 'Hide details' : 'Show details'}
						on:click={() => toggle(row.key)}
					>
						<span class="head">
							<span class="text">{row.host && row.name.toLowerCase() !== row.host ? row.name : (row.host ?? row.name)}</span>
							<span class="chg">{row.traffic ? formatChange(row.trend) : ''}</span>
						</span>
						<span class="hero">
							{#if row.traffic}
								<b>{compactNumber(row.trend.total)}</b><span class="unit">{MEASURE_LABEL[row.traffic.measure]}</span>
							{:else if row.loading}
								<span class="shimmer"></span>
							{:else}
								<span class="unit" title={row.error ?? ''}>{row.error ? '⚠ error' : 'no data'}</span>
							{/if}
						</span>
						<span class="graph">
							{#if spark}
								<svg viewBox="0 0 {SPARK_W} {SPARK_H}" preserveAspectRatio="none" aria-hidden="true">
									<path d={spark.area} style="fill: {color}" fill-opacity="0.16" />
									<path d={spark.line} class="line" style="stroke: {color}" />
								</svg>
							{/if}
						</span>
						<span class="chips">
							{#each row.sources as b (b.kind)}
								<span class="chip" title="{SOURCE_NAME[b.kind]}: {b.total} {b.unit}{b.note ? ` (${b.note})` : ''}"><span aria-hidden="true">{ICON[b.kind]}</span>{b.total}</span>
							{/each}
						</span>
						<span class="bar" style="width: {Math.round(barShare(row, maxes) * 100)}%"></span>
					</button>
					{#if row.widgetId || row.url}
						<button type="button" class="go" title={actionHint(row)} aria-label="{actionHint(row)}: {row.name}" on:click={() => open(row)}>↗</button>
					{/if}
					{#if open_ && row.sources.length}
						<div class="blocks">
							{#each row.sources as b (b.kind)}
								<button
									type="button"
									class="block"
									disabled={!(b.widgetId || b.url)}
									title={b.widgetId ? `Open the ${SOURCE_NAME[b.kind]} widget` : `Open ${SOURCE_NAME[b.kind]}`}
									on:click={() => (b.widgetId ? revealWidget(b.widgetId) : b.url && window.open(b.url, '_blank', 'noopener,noreferrer'))}
								>
									<span class="bhead"><span class="ico" aria-hidden="true">{ICON[b.kind]}</span><span class="bname">{SOURCE_NAME[b.kind]}</span><b>{b.total}</b><span class="unit">{b.unit}{b.note ? ` · ${b.note}` : ''}</span></span>
									{#each b.facts as f (f.label)}
										<span class="fact"><span class="flabel">{f.label}</span><span class="fval">{f.value}</span></span>
									{/each}
								</button>
							{/each}
						</div>
					{/if}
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
	.tile:focus-visible {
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
		max-height: 34rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.5rem), 1fr));
		gap: 0.4rem;
		align-content: start;
	}
	.tile {
		position: relative;
		background: var(--surface-variant);
		border-radius: var(--radius-card, 12px);
		overflow: hidden;
		min-width: 0;
	}
	.tile.open {
		grid-column: 1 / -1;
	}
	.tile.hot,
	.tile.new {
		background: color-mix(in oklab, var(--primary-color) 9%, var(--surface-variant));
		box-shadow: inset 3px 0 0 var(--primary-color);
	}
	.face {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		width: 100%;
		box-sizing: border-box;
		padding: 0.45rem 0.55rem 0.5rem;
		background: none;
		border: none;
		font: inherit;
		color: var(--text-primary);
		text-align: left;
		cursor: pointer;
		position: relative;
	}
	.face:hover {
		background: color-mix(in oklab, var(--text-primary) 5%, transparent);
	}
	.face:focus-visible,
	.go:focus-visible,
	.block:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: -2px;
	}
	/* A strip along the bottom, sized against sites that count the same thing: long = a lot of traffic. */
	.bar {
		position: absolute;
		inset: auto auto 0 0;
		height: 2px;
		background: color-mix(in oklab, var(--primary-color) 60%, transparent);
		transition: width 0.3s ease;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.3rem;
		min-width: 0;
		padding-right: 1.1rem;
	}
	.text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		font-weight: 700;
		min-width: 0;
	}
	.chg {
		flex: none;
		font-size: 0.62rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		padding: 0 0.3rem;
		border-radius: 999px;
		color: var(--text-secondary);
	}
	.tile.hot .chg,
	.tile.new .chg {
		color: var(--primary-color);
		background: color-mix(in oklab, var(--primary-color) 16%, transparent);
	}
	.tile.up .chg {
		color: var(--text-primary);
	}
	.go {
		position: absolute;
		top: 0.3rem;
		right: 0.3rem;
		width: 1.2rem;
		height: 1.2rem;
		padding: 0;
		display: grid;
		place-items: center;
		background: none;
		border: none;
		border-radius: 50%;
		color: var(--text-secondary);
		font-size: 0.75rem;
		line-height: 1;
		cursor: pointer;
		opacity: 0.55;
	}
	.go:hover {
		opacity: 1;
		background: var(--surface);
		color: var(--text-primary);
	}
	.hero {
		display: flex;
		align-items: baseline;
		gap: 0.25rem;
		font-variant-numeric: tabular-nums;
	}
	.hero b {
		font-size: 1.15rem;
		line-height: 1.1;
	}
	.unit {
		font-size: 0.6rem;
		color: var(--text-secondary);
	}
	.graph {
		display: block;
		height: 1.5rem;
	}
	.graph svg {
		display: block;
		width: 100%;
		height: 100%;
		overflow: visible;
	}
	.line {
		fill: none;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
		vector-effect: non-scaling-stroke;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.1rem 0.5rem;
		min-height: 0.8rem;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		font-size: 0.62rem;
		color: var(--text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.chip > span {
		font-size: 0.5rem;
	}
	.blocks {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
		gap: 0.3rem;
		padding: 0 0.45rem 0.5rem;
	}
	.block {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		column-gap: 0.6rem;
		row-gap: 0.05rem;
		align-content: start;
		padding: 0.3rem 0.4rem;
		background: color-mix(in oklab, var(--surface) 60%, transparent);
		border: none;
		border-radius: var(--radius-control);
		font: inherit;
		color: var(--text-primary);
		text-align: left;
		cursor: pointer;
	}
	.block:hover:not(:disabled) {
		background: var(--surface);
	}
	.block:disabled {
		cursor: default;
		color: var(--text-primary);
	}
	.bhead {
		grid-column: 1 / -1;
		display: flex;
		align-items: baseline;
		gap: 0.3rem;
		font-size: 0.72rem;
		font-variant-numeric: tabular-nums;
	}
	.bname {
		flex: 1;
		color: var(--text-secondary);
		font-size: 0.65rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.ico {
		font-size: 0.6rem;
	}
	.fact {
		display: flex;
		justify-content: space-between;
		gap: 0.4rem;
		min-width: 0;
		font-size: 0.68rem;
	}
	.flabel {
		color: var(--text-secondary);
		white-space: nowrap;
	}
	.fval {
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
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

	@media (prefers-reduced-motion: reduce) {
		.bar {
			transition: none;
		}
		.shimmer {
			animation: none;
		}
	}
</style>
