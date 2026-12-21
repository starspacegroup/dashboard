<script lang="ts">
	import { onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import type { Widget } from '$lib/types/widget';
	import { widgets } from '$lib/stores/widgets';
	import { analyticsConnection } from '$lib/stores/analyticsConnection';
	import { cloudflareCredentials, resolveToken } from '$lib/stores/cloudflareCredentials';
	import { nebulakitSites, resolveSite } from '$lib/stores/nebulakitSites';
	import { revealWidget } from '$lib/utils/revealWidget';
	import {
		analyticsStats,
		cloudflareStats,
		nebulakitStats,
		type DigestStat
	} from '$lib/utils/statsDigest';

	// The widget needs no settings of its own: it summarises whichever stats
	// widgets are on the dashboard, using their connections and their windows.
	export let widget: Widget;

	const REFRESH_INTERVAL = 5 * 60 * 1000;
	const SOURCE_TYPES = ['google-analytics', 'cloudflare', 'nebulakit'] as const;
	const META = {
		'google-analytics': { icon: '📊', name: 'Analytics' },
		cloudflare: { icon: '🟠', name: 'Cloudflare' },
		nebulakit: { icon: '🌌', name: 'NebulaKit' }
	} as const;

	type Status = 'loading' | 'ok' | 'error' | 'reconnect' | 'setup';
	interface Row {
		status: Status;
		stats: DigestStat[];
		message?: string;
	}
	interface Source {
		id: string;
		type: (typeof SOURCE_TYPES)[number];
		name: string;
		/** What the fetch needs; empty means the source widget isn't connected yet. */
		request: { url: string; body: unknown; days: number } | null;
		extra?: { url: string; body: unknown };
		metrics?: string[];
	}

	$: sources = ($widgets as Widget[])
		.filter((w) => w.id !== widget.id && (SOURCE_TYPES as readonly string[]).includes(w.type))
		.map((w) => toSource(w, $analyticsConnection.refreshToken, $cloudflareCredentials.credentials, $nebulakitSites.sites));

	function toSource(
		w: Widget,
		gaToken: string,
		cfKeys: Parameters<typeof resolveToken>[0],
		nkSites: Parameters<typeof resolveSite>[0]
	): Source {
		const type = w.type as Source['type'];
		if (type === 'google-analytics') {
			const c = w.config?.analytics;
			const days = c?.days ?? 7;
			const metrics = c?.metrics ?? ['sessions', 'totalUsers'];
			const ok = !!(c?.propertyId && gaToken);
			return {
				id: w.id,
				type,
				name: c?.propertyName || w.title,
				metrics,
				request: ok
					? {
							url: `/api/analytics?${new URLSearchParams({ action: 'report', propertyId: c!.propertyId, metrics: metrics.join(','), days: String(days) })}`,
							body: { refreshToken: gaToken },
							days
						}
					: null,
				extra: ok
					? {
							url: `/api/analytics?${new URLSearchParams({ action: 'realtime', propertyId: c!.propertyId })}`,
							body: { refreshToken: gaToken }
						}
					: undefined
			};
		}
		if (type === 'cloudflare') {
			const c = w.config?.cloudflare;
			const days = c?.days ?? 7;
			const token = resolveToken(cfKeys, c?.credentialId);
			const ok = !!(token && c?.accountId);
			return {
				id: w.id,
				type,
				name: c?.accountName || w.title,
				request: ok
					? {
							url: `/api/cloudflare?${new URLSearchParams({ action: 'overview', accountId: c!.accountId!, days: String(days) })}`,
							body: { apiToken: token },
							days
						}
					: null
			};
		}
		const c = w.config?.nebulakit;
		const days = c?.days ?? 7;
		const site = resolveSite(nkSites, c?.siteId);
		return {
			id: w.id,
			type: 'nebulakit',
			name: site?.label || w.title,
			request: site
				? {
						url: `/api/nebulakit?${new URLSearchParams({ action: 'summary', days: String(days) })}`,
						body: { url: site.url, token: site.token },
						days
					}
				: null
		};
	}

	let rows: Record<string, Row> = {};
	// A fetch that finishes after its source changed or vanished must not write.
	const generation: Record<string, string> = {};
	let timer: ReturnType<typeof setInterval> | null = null;

	function signature(s: Source): string {
		return JSON.stringify([s.type, s.request, s.extra, s.metrics]);
	}

	async function post(url: string, body: unknown) {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		const data = await res.json().catch(() => ({}));
		return { res, data };
	}

	async function load(s: Source) {
		if (!s.request) {
			rows = { ...rows, [s.id]: { status: 'setup', stats: [] } };
			return;
		}
		const sig = signature(s);
		generation[s.id] = sig;
		if (!rows[s.id] || rows[s.id].status === 'setup') rows = { ...rows, [s.id]: { status: 'loading', stats: [] } };
		try {
			const [main, extra] = await Promise.all([
				post(s.request.url, s.request.body),
				s.extra ? post(s.extra.url, s.extra.body).catch(() => null) : Promise.resolve(null)
			]);
			if (generation[s.id] !== sig) return;
			if (!main.res.ok) {
				const reconnect = main.data?.code === 'reconnect_required' || main.res.status === 401;
				rows = {
					...rows,
					[s.id]: {
						status: reconnect ? 'reconnect' : 'error',
						stats: rows[s.id]?.stats ?? [],
						message: main.data?.error || `HTTP ${main.res.status}`
					}
				};
				return;
			}
			const d = main.data;
			const stats =
				s.type === 'google-analytics'
					? analyticsStats(d.totals, s.metrics, extra?.res.ok ? extra.data?.activeUsers : null)
					: s.type === 'cloudflare'
						? cloudflareStats(d)
						: nebulakitStats(d, s.request.days);
			rows = { ...rows, [s.id]: { status: 'ok', stats } };
		} catch (e) {
			if (generation[s.id] !== sig) return;
			rows = {
				...rows,
				[s.id]: { status: 'error', stats: rows[s.id]?.stats ?? [], message: e instanceof Error ? e.message : 'Failed to load.' }
			};
		}
	}

	// Refetch only the sources whose request actually changed.
	const seen: Record<string, string> = {};
	function syncSources(list: Source[]) {
		const ids = new Set(list.map((s) => s.id));
		let dropped = false;
		const next = { ...rows };
		for (const id of Object.keys(seen)) {
			if (!ids.has(id)) {
				delete seen[id];
				delete generation[id];
				delete next[id];
				dropped = true;
			}
		}
		if (dropped) rows = next;
		for (const s of list) {
			const sig = signature(s);
			if (seen[s.id] === sig) continue;
			seen[s.id] = sig;
			void load(s);
		}
	}
	$: if (browser) syncSources(sources);

	function startTimer() {
		if (timer) return;
		timer = setInterval(() => {
			if (document.hidden) return;
			for (const s of sources) void load(s);
		}, REFRESH_INTERVAL);
	}
	$: if (browser && sources.length) startTimer();
	onDestroy(() => {
		if (timer) clearInterval(timer);
	});

	const problem = (r: Row | undefined) => (r?.status === 'error' || r?.status === 'reconnect') && !r.stats.length;
</script>

<div class="summary">
	{#if sources.length === 0}
		<p class="empty">
			Add an Analytics, Cloudflare or NebulaKit widget and its key numbers show up here.
		</p>
	{:else}
		{#each sources as s (s.id)}
			{@const row = rows[s.id]}
			<section class="source">
				<button class="source-head" on:click={() => revealWidget(s.id)} title="Go to this widget">
					<span class="icon" aria-hidden="true">{META[s.type].icon}</span>
					<span class="source-name">{s.name}</span>
					<span class="kind">{META[s.type].name}</span>
				</button>

				{#if !row || row.status === 'loading'}
					<div class="grid" style="--cols: 2" aria-busy="true">
						{#each [0, 1, 2, 3] as i (i)}
							<div class="stat skeleton"></div>
						{/each}
					</div>
				{:else if row.status === 'setup'}
					<p class="note">Finish connecting this widget to see its numbers.</p>
				{:else if problem(row)}
					<p class="note warn">
						{row.status === 'reconnect' ? 'Reconnect needed.' : 'Could not load.'}
						{row.message ?? ''}
					</p>
				{:else if row.stats.length === 0}
					<p class="note">No numbers yet.</p>
				{:else}
					<div class="grid" style="--cols: {row.stats.length === 3 ? 3 : Math.min(2, row.stats.length)}">
						{#each row.stats as st (st.label)}
							<div class="stat">
								<span class="val" class:ok={st.tone === 'ok'} class:warn={st.tone === 'warn'} class:crit={st.tone === 'crit'}>{st.value}</span>
								<span class="lbl">{st.label}</span>
							</div>
						{/each}
					</div>
				{/if}
			</section>
		{/each}
	{/if}
</div>

<style>
	.summary {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
	}
	.source {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.source-head {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		color: var(--text-primary);
		cursor: pointer;
		text-align: left;
		min-width: 0;
	}
	.source-head:hover .source-name {
		color: var(--primary-color);
	}
	.source-head:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 2px;
		border-radius: var(--radius-control);
	}
	.source-name {
		font-weight: 700;
		font-size: 0.85rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}
	.kind {
		margin-left: auto;
		flex: none;
		font-size: 0.6rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--text-secondary);
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(var(--cols, 2), minmax(0, 1fr));
		gap: 0.4rem;
	}
	.stat {
		background: var(--surface-variant);
		border-radius: var(--radius-control);
		padding: 0.5rem 0.6rem;
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		min-width: 0;
	}
	.val {
		font-size: 1.15rem;
		font-weight: 800;
		line-height: 1.1;
		font-variant-numeric: tabular-nums;
		color: var(--text-primary);
	}
	.val.ok {
		color: var(--success);
	}
	.val.warn {
		color: var(--warning);
	}
	.val.crit {
		color: var(--error);
	}
	.lbl {
		font-size: 0.6rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--text-secondary);
	}
	.skeleton {
		height: 2.9rem;
		animation: pulse 1.2s ease-in-out infinite;
	}
	@keyframes pulse {
		50% {
			opacity: 0.5;
		}
	}
	.note,
	.empty {
		margin: 0;
		font-size: 0.8rem;
		color: var(--text-secondary);
	}
	.note.warn {
		color: var(--warning);
	}
	@media (prefers-reduced-motion: reduce) {
		.skeleton {
			animation: none;
		}
	}
</style>
