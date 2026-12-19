<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { dev } from '$app/environment';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { widgets, sections, gridColumns } from '$lib/stores/widgets';
	import { nebulakitSites } from '$lib/stores/nebulakitSites';
	import { startSync, syncReady, flushSync } from '$lib/stores/sync';
	import { newWidget } from '$lib/utils/newWidget';
	import { revealWidget } from '$lib/utils/revealWidget';
	import {
		takeFragment,
		loadPending,
		savePending,
		clearPending,
		validateConnection,
		PENDING_TTL_MS,
		type PendingConnection
	} from '$lib/utils/nebulakitConnect';

	type Phase = 'idle' | 'verifying' | 'ready' | 'rejected' | 'saving' | 'cancelled' | 'expired';

	let mounted = false;
	let pending: PendingConnection | null = null;
	let phase: Phase = 'idle';
	let linkError = '';
	let verifyError = '';
	let expiryTimer: ReturnType<typeof setTimeout> | null = null;
	let stopSync: (() => void) | null = null;

	$: user = $page.data.user as { login?: string; email?: string | null } | undefined;
	$: signedIn = !!user;
	$: alreadyConnected = pending ? $nebulakitSites.sites.find((s) => s.url === pending?.site) ?? null : null;

	function forget() {
		if (expiryTimer) clearTimeout(expiryTimer);
		expiryTimer = null;
		clearPending(sessionStorage);
		pending = null;
	}

	function armExpiry() {
		if (expiryTimer) clearTimeout(expiryTimer);
		expiryTimer = setTimeout(() => {
			forget();
			phase = 'expired';
		}, PENDING_TTL_MS);
	}

	async function verify() {
		if (!pending || !signedIn) return;
		phase = 'verifying';
		verifyError = '';
		try {
			const res = await fetch('/api/nebulakit?action=verify', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ url: pending.site, token: pending.token })
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data.valid) {
				phase = 'rejected';
				verifyError =
					data.code === 'reconnect_required'
						? 'The site did not accept this stats token. It may have been revoked — press the button on the site again to issue a fresh one.'
						: data.error || 'The site could not be verified.';
				return;
			}
			phase = 'ready';
		} catch {
			phase = 'rejected';
			verifyError = 'Could not reach the dashboard to verify the site. Check your connection and try again.';
		}
	}

	onMount(() => {
		mounted = true;
		// First thing: read the fragment and strip it from the address bar and history.
		const fromLink = takeFragment(window.location, window.history, sessionStorage, { dev });
		if (fromLink && !fromLink.ok) {
			linkError = fromLink.error;
		} else {
			pending = fromLink?.ok ? fromLink.value : loadPending(sessionStorage, { dev });
		}
		if (pending) armExpiry();

		if (signedIn) {
			gridColumns.load();
			sections.load();
			widgets.load();
			nebulakitSites.reload();
			stopSync = startSync(user?.login ?? user?.email ?? '');
			if (pending) void verify();
		}
	});

	onDestroy(() => {
		if (expiryTimer) clearTimeout(expiryTimer);
		stopSync?.();
	});

	async function confirm() {
		if (!pending || phase !== 'ready') return;
		phase = 'saving';
		const conn = pending;
		// Don't let a newer remote snapshot land after (and over) this write.
		await syncReady();
		nebulakitSites.reload();
		widgets.load();

		const existing = $nebulakitSites.sites.find((s) => s.url === conn.site);
		let siteId: string;
		if (existing) {
			nebulakitSites.update(existing.id, { token: conn.token });
			siteId = existing.id;
		} else {
			siteId = nebulakitSites.add(conn.name, conn.site, conn.token);
		}

		let widgetId = $widgets.find((w) => w.type === 'nebulakit' && w.config?.nebulakit?.siteId === siteId)?.id;
		if (!widgetId) {
			const section = [...$sections].map((s) => s.id).sort((a, b) => a - b)[0] ?? 0;
			const w = newWidget('nebulakit', 'NebulaKit Site', section, { nebulakit: { siteId } });
			widgets.addWidget(w);
			widgetId = w.id;
		}

		forget();
		await flushSync();
		await goto('/');
		revealWidget(widgetId, 600);
	}

	function cancel() {
		forget();
		phase = 'cancelled';
	}

	// ─── Manual fallback: paste URL + token ───
	let manualUrl = '';
	let manualToken = '';
	let manualName = '';
	let manualError = '';

	function submitManual() {
		const raw = manualUrl.trim();
		const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw;
		const result = validateConnection(withScheme, manualToken, manualName, { dev });
		if (!result.ok) {
			manualError = result.error;
			return;
		}
		manualError = '';
		linkError = '';
		pending = result.value;
		savePending(sessionStorage, pending);
		armExpiry();
		manualToken = '';
		void verify();
	}
</script>

<svelte:head>
	<title>Connect a NebulaKit site - Dashboard</title>
	<meta name="referrer" content="no-referrer" />
</svelte:head>

<main class="connect-page">
	<div class="card">
		<h1>🌌 Connect a NebulaKit site</h1>

		{#if !mounted}
			<p class="muted">Loading…</p>
		{:else if linkError}
			<p class="error" role="alert">{linkError}</p>
			<p class="muted">Nothing was connected. You can paste the address and token below instead.</p>
		{:else if pending}
			<div class="site">
				<div class="site-name">{pending.name}</div>
				<div class="site-origin">{pending.site}</div>
			</div>
			<p>
				This lets your dashboard show <strong>read-only traffic and usage stats</strong> for this site. It
				can't change anything on the site, and you can remove it any time from the widget's settings.
			</p>
			{#if alreadyConnected}
				<p class="note">This site is already connected. Confirming replaces its stats token with the new one.</p>
			{/if}

			{#if !signedIn}
				<p class="muted">Sign in first — you'll come straight back here to confirm.</p>
				<div class="actions">
					<a class="btn primary" href="/signin?next=/connect/nebulakit">Sign in with GitHub</a>
					<button class="btn" type="button" on:click={cancel}>Cancel</button>
				</div>
			{:else}
				{#if phase === 'verifying'}
					<p class="muted" aria-live="polite">Checking the site accepts this token…</p>
				{:else if phase === 'rejected'}
					<p class="error" role="alert">{verifyError}</p>
				{/if}
				<div class="actions">
					<button class="btn primary" type="button" on:click={confirm} disabled={phase !== 'ready'}>
						{phase === 'saving' ? 'Connecting…' : alreadyConnected ? 'Update token' : 'Confirm'}
					</button>
					{#if phase === 'rejected'}
						<button class="btn" type="button" on:click={verify}>Try again</button>
					{/if}
					<button class="btn" type="button" on:click={cancel} disabled={phase === 'saving'}>Cancel</button>
				</div>
			{/if}
		{:else if phase === 'cancelled'}
			<p>Cancelled — nothing was connected.</p>
			<p><a href="/">Back to the dashboard</a></p>
		{:else if phase === 'expired'}
			<p class="error" role="alert">That connect request expired. Press the button on the site again.</p>
		{:else}
			<p>
				On your NebulaKit site, open <strong>Admin → Analytics</strong> and press
				<strong>Add to StarSpace Dashboard</strong>. It sends you here with the site filled in; you check it and
				press Confirm. The site's stats token travels in the part of the link after <code>#</code>, which
				browsers never send to any server.
			</p>
		{/if}
	</div>

	{#if mounted && !pending && phase !== 'cancelled'}
		<details class="card manual" open={!!linkError}>
			<summary>Or paste the address and token yourself</summary>
			{#if !signedIn}
				<p class="muted">
					<a href="/signin?next=/connect/nebulakit">Sign in</a> first, then come back to this page.
				</p>
			{:else}
				<form on:submit|preventDefault={submitManual}>
					<label for="nk-url">Site URL</label>
					<input id="nk-url" bind:value={manualUrl} placeholder="https://example.com" autocomplete="off" spellcheck="false" inputmode="url" />
					<label for="nk-token">Stats token</label>
					<input id="nk-token" type="password" bind:value={manualToken} autocomplete="off" spellcheck="false" />
					<label for="nk-name">Name (optional)</label>
					<input id="nk-name" bind:value={manualName} maxlength="80" autocomplete="off" />
					<p class="muted small">Issue the token on the site under Admin → Analytics → Dashboard access.</p>
					{#if manualError}<p class="error" role="alert">{manualError}</p>{/if}
					<button class="btn primary" type="submit">Check site</button>
				</form>
			{/if}
		</details>
	{/if}
</main>

<style>
	.connect-page {
		min-height: 100vh;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		padding: 2rem 1rem;
		background: var(--background);
		color: var(--text-primary);
	}
	.card {
		width: 100%;
		max-width: 30rem;
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--surface);
		box-shadow: 0 8px 32px var(--shadow);
		line-height: 1.55;
	}
	h1 {
		margin: 0 0 1rem;
		font-size: 1.25rem;
	}
	.site {
		padding: 0.8rem 1rem;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--background);
		margin-bottom: 1rem;
		overflow-wrap: anywhere;
	}
	.site-name {
		font-weight: 700;
		font-size: 1.05rem;
	}
	.site-origin {
		font-family: ui-monospace, monospace;
		font-size: 0.85rem;
		color: var(--text-secondary);
	}
	.muted {
		color: var(--text-secondary);
	}
	.small {
		font-size: 0.78rem;
	}
	.note {
		padding: 0.6rem 0.8rem;
		border-radius: 10px;
		background: color-mix(in srgb, var(--primary-color) 12%, transparent);
	}
	.error {
		margin: 0.75rem 0 0;
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--warning);
		border-radius: 10px;
		background: color-mix(in srgb, var(--warning) 12%, transparent);
	}
	.actions {
		display: flex;
		gap: 0.6rem;
		flex-wrap: wrap;
		margin-top: 1rem;
	}
	.btn {
		padding: 0.6rem 1.2rem;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--background);
		color: var(--text-primary);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
		text-decoration: none;
	}
	.btn.primary {
		background: var(--primary-color);
		border-color: var(--primary-color);
		color: var(--background);
	}
	.btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.btn:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 2px;
	}
	.manual summary {
		cursor: pointer;
		font-weight: 600;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin-top: 0.8rem;
	}
	label {
		font-size: 0.75rem;
		font-weight: 700;
		color: var(--text-secondary);
	}
	input {
		padding: 0.55rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--background);
		color: var(--text-primary);
		font: inherit;
	}
	a {
		color: var(--primary-color);
	}
	.btn.primary:is(a) {
		color: var(--background);
	}
</style>
