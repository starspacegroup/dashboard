<script lang="ts">
	import { onDestroy } from 'svelte';
	import { commands, type Command } from '$lib/stores/commands';
	import { fly, fade } from 'svelte/transition';
	import { get } from 'svelte/store';
	import { widgets, sections } from '$lib/stores/widgets';
	import Widget from '$lib/components/Widget.svelte';
	import WeatherWidget from '$lib/components/WeatherWidget.svelte';
	import { goToWidget } from '$lib/stores/widgetCommands';
	import { revealWidget } from '$lib/utils/revealWidget';
	import { findWeatherWidgetAt, looksLikePlaceQuery, newWeatherWidget, type Place } from '$lib/utils/placeSearch';

	export let isOpen = false;
	export let onClose: () => void;

	let searchInput: HTMLInputElement;
	let searchQuery = '';
	let selectedIndex = 0;
	let baseFiltered: Command[] = [];
	let placeRows: Command[] = [];
	let allCommandsRaw: Command[] = [];
	// Commands first, then any places the text matched: "boston" lands on the
	// existing Boston widget before it offers a new one.
	$: filteredCommands = [...baseFiltered, ...placeRows];

	// Subscribe to commands store
	const unsubscribe = commands.subscribe(cmds => {
		allCommandsRaw = cmds;
		filterCommands();
	});

	$: {
		searchQuery;
		isOpen;
		filterCommands();
	}

	/** A command with live wording is asked for its current name and description. */
	function live(cmd: Command): Command {
		return cmd.resolve ? { ...cmd, ...cmd.resolve() } : cmd;
	}

	function filterCommands() {
		const allCommands = allCommandsRaw.map(live);
		if (!searchQuery.trim()) {
			baseFiltered = allCommands;
			selectedIndex = 0;
			return;
		}

		const query = searchQuery.toLowerCase().trim();
		
		// Check if it's a shortcut command (e.g., "g hello" or "am product")
		const shortcutMatch = query.match(/^(\w+)\s+(.+)$/);
		if (shortcutMatch) {
			const [, shortcut, searchTerm] = shortcutMatch;
			const matchingCommand = allCommands.find(cmd => cmd.shortcut === shortcut);
			if (matchingCommand) {
				baseFiltered = [{ ...matchingCommand, name: `${matchingCommand.name}: ${searchTerm}` }];
				selectedIndex = 0;
				return;
			}
		}

		// Regular search through command names and descriptions
		baseFiltered = allCommands.filter(cmd => 
			cmd.name.toLowerCase().includes(query) ||
			cmd.description.toLowerCase().includes(query) ||
			(cmd.shortcut && cmd.shortcut.toLowerCase().includes(query))
		);
		
		selectedIndex = 0;
	}

	// ── Place lookup: type a city, see its weather, add it or jump to it ──
	interface Preview {
		temperature: number;
		feelsLike: number;
		humidity: number;
		windSpeed: number;
		high: number | null;
		low: number | null;
		description: string;
		condition: string;
	}

	let places: Place[] = [];
	let previews = new Map<string, Preview | 'error'>();
	let lookupTimer: ReturnType<typeof setTimeout> | undefined;
	let lookupSeq = 0;
	let lookingUp = false;
	let useCelsius = false;

	const placeKey = (p: { lat: number; lon: number }) => `${p.lat},${p.lon}`;

	function scheduleLookup() {
		clearTimeout(lookupTimer);
		const shortcuts = allCommandsRaw.map((c) => c.shortcut).filter((x): x is string => !!x);
		const q = searchQuery.trim();
		if (!isOpen || !looksLikePlaceQuery(q, shortcuts)) {
			lookupSeq++;
			places = [];
			lookingUp = false;
			return;
		}
		lookingUp = true;
		lookupTimer = setTimeout(() => lookupPlaces(q), 180);
	}

	async function lookupPlaces(q: string) {
		const seq = ++lookupSeq;
		try {
			const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
			const data = res.ok ? await res.json() : { results: [] };
			if (seq !== lookupSeq) return; // a newer keystroke owns the list
			places = ((data.results ?? []) as Place[]).slice(0, 3);
		} catch {
			if (seq !== lookupSeq) return;
			places = [];
		}
		lookingUp = false;
		places.forEach((p) => void loadPreview(p));
	}

	// Light endpoint (current conditions only), one automatic retry, and a
	// failure is never remembered: picking the place again tries again.
	async function loadPreview(place: Place, retry = true) {
		const key = placeKey(place);
		const known = previews.get(key);
		if (known && known !== 'error') return;
		previews.delete(key);
		try {
			const res = await fetch(`/api/weather/preview?lat=${place.lat}&lon=${place.lon}`);
			if (!res.ok) throw new Error(String(res.status));
			previews.set(key, (await res.json()) as Preview);
			previews = previews;
		} catch {
			if (retry) {
				setTimeout(() => void loadPreview(place, false), 700);
			} else {
				previews.set(key, 'error');
				previews = previews;
			}
		}
	}

	function addPlaceWidget(place: Place) {
		const ids = get(sections).map((s) => s.id).sort((a, b) => a - b);
		const widget = newWeatherWidget(place, ids[0] ?? 0);
		widgets.addWidget(widget);
		closeAndReset();
		revealWidget(widget.id, 250);
	}

	function openPlace(place: Place, existingId: string | undefined, forceAdd = false) {
		if (existingId && !forceAdd) {
			closeAndReset();
			void goToWidget(existingId);
		} else {
			addPlaceWidget(place);
		}
	}

	function placeCommand(place: Place): Command {
		const existing = findWeatherWidgetAt($widgets, place);
		return {
			id: `place:${placeKey(place)}`,
			name: `Weather: ${place.displayName}`,
			description: existing ? 'Already on your dashboard · Enter to go to it' : 'Enter to add a weather widget',
			category: 'custom',
			execute: () => openPlace(place, existing?.id),
			place,
			existingWidgetId: existing?.id
		};
	}

	// A place that is already on the dashboard goes first, so "lewiston" previews and
	// jumps to your Lewiston widget before it offers a different one.
	$: placeRows = ($widgets, places.map(placeCommand)).sort(
		(a, b) => Number(!!b.existingWidgetId) - Number(!!a.existingWidgetId)
	);

	$: {
		searchQuery;
		isOpen;
		scheduleLookup();
	}

	$: if (isOpen && typeof localStorage !== 'undefined') {
		useCelsius = localStorage.getItem('dashboard-temp-unit-global') === 'celsius';
	}

	// The preview follows the highlighted place, else the first one found.
	$: activePlaceCmd =
		filteredCommands[selectedIndex]?.place ? filteredCommands[selectedIndex] : placeRows[0];
	$: activePlace = activePlaceCmd?.place;

	// ── Live view: a mirror of the highlighted widget, refreshed while it's up ──
	let liveFrame: HTMLDivElement | undefined;
	let liveTimer: ReturnType<typeof setInterval> | undefined;
	let lastLiveHtml = '';

	$: highlightedWidgetId = filteredCommands[selectedIndex]?.id.startsWith('widget:')
		? filteredCommands[selectedIndex].id.slice('widget:'.length)
		: '';

	// A weather widget is tall: its reading sits below a clipped mirror's fold, and
	// its own data may not be loaded when it is collapsed. Show the reading itself,
	// from its location, in the same card a place preview uses.
	$: widgetPlace = !activePlace
		? ($widgets.find((w) => w.id === highlightedWidgetId && w.type === 'weather')?.config
				?.location as Place | undefined)
		: undefined;
	$: if (isOpen && widgetPlace && typeof widgetPlace.lat === 'number') void loadPreview(widgetPlace);
	$: if (!isOpen) previews = new Map(); // fresh readings each time the palette opens
	// Preview widgets cache their forecast under their own throwaway id; don't keep those.
	$: if (!isOpen && typeof localStorage !== 'undefined') {
		Object.keys(localStorage)
			.filter((k) => k.startsWith('dashboard-weather-data-preview-'))
			.forEach((k) => localStorage.removeItem(k));
	}
	$: cardPlace = activePlace ?? (widgetPlace && typeof widgetPlace.lat === 'number' ? widgetPlace : undefined);
	$: cardPreview = cardPlace ? previews.get(placeKey(cardPlace)) : undefined;

	// A place already on the dashboard mirrors that widget; a new place gets a real
	// (inert) weather widget of its own, so the preview is the full thing either way.
	$: activeWidgetId = activePlace ? (activePlaceCmd?.existingWidgetId ?? '') : highlightedWidgetId;
	$: previewWidget = activePlace && !activeWidgetId ? { ...newWeatherWidget(activePlace, 0, 0), id: `preview-${placeKey(activePlace)}` } : null;

	function renderLive() {
		if (!liveFrame || !activeWidgetId) return;
		const src = document.getElementById(`widget-${activeWidgetId}`);
		if (!src) return;
		const html = src.outerHTML;
		if (html === lastLiveHtml) return; // nothing changed: don't touch the DOM (no iframe reloads)
		lastLiveHtml = html;
		const clone = src.cloneNode(true) as HTMLElement;
		clone.removeAttribute('id');
		clone.removeAttribute('tabindex');
		clone.setAttribute('inert', '');
		clone.classList.remove('widget-flash');
		clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
		clone.querySelectorAll('iframe, script').forEach((n) => n.remove());
		// A collapsed widget is shown open: that is the point of looking.
		clone.querySelectorAll('.widget-content.collapsed').forEach((n) => n.classList.remove('collapsed'));
		liveFrame.replaceChildren(clone);
	}

	// Switching widgets forces a fresh render; the timer keeps the one on show current.
	$: if (liveFrame && activeWidgetId) {
		lastLiveHtml = '';
		renderLive();
	}

	$: if (isOpen && activeWidgetId) {
		if (!liveTimer) liveTimer = setInterval(renderLive, 1000);
	} else if (liveTimer) {
		clearInterval(liveTimer);
		liveTimer = undefined;
	}

	function shown(f: number): string {
		return useCelsius ? `${Math.round(((f - 32) * 5) / 9)}°C` : `${Math.round(f)}°F`;
	}

	function executeCommand(command: Command) {
		const query = searchQuery.trim();
		const shortcutMatch = query.match(/^(\w+)\s+(.+)$/);
		
		if (shortcutMatch && command.shortcut === shortcutMatch[1]) {
			// Execute with the search term
			command.execute(shortcutMatch[2]);
			closeAndReset();
		} else if (command.shortcut && command.category === 'search') {
			// For search commands without a query, insert the shortcut with a space
			searchQuery = `${command.shortcut} `;
			selectedIndex = 0;
			// Focus the input and move cursor to the end
			setTimeout(() => {
				if (searchInput) {
					searchInput.focus();
					searchInput.setSelectionRange(searchQuery.length, searchQuery.length);
				}
			}, 0);
		} else {
			// Execute without parameters
			command.execute();
			closeAndReset();
		}
	}

	function handleKeyDown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation(); // Stop the event from bubbling to global handler
			// If search query is not empty, clear it first
			// If search query is empty, close the palette
			if (searchQuery.trim()) {
				searchQuery = '';
				selectedIndex = 0;
			} else {
				closeAndReset();
			}
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			selectedIndex = (selectedIndex + 1) % filteredCommands.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			selectedIndex = selectedIndex === 0 ? filteredCommands.length - 1 : selectedIndex - 1;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const picked = filteredCommands[selectedIndex];
			if (picked?.place && event.shiftKey) {
				openPlace(picked.place, picked.existingWidgetId, true);
			} else if (picked) {
				executeCommand(picked);
			}
		}
	}

	function closeAndReset() {
		searchQuery = '';
		selectedIndex = 0;
		onClose();
	}

	function handleBackdropClick(event: MouseEvent) {
		if (event.target === event.currentTarget) {
			closeAndReset();
		}
	}

	$: if (isOpen && searchInput) {
		setTimeout(() => searchInput.focus(), 0);
	}

	onDestroy(() => {
		clearTimeout(lookupTimer);
		clearInterval(liveTimer);
		unsubscribe();
	});
</script>

{#if isOpen}
	<div 
		class="command-palette-backdrop" 
		on:click={handleBackdropClick}
		transition:fade={{ duration: 150 }}
		role="presentation"
	>
		<div class="command-palette" transition:fly={{ y: -20, duration: 200 }}>
			<div class="search-container">
				<div class="search-icon">⌘</div>
				<input
					bind:this={searchInput}
					bind:value={searchQuery}
					on:keydown={handleKeyDown}
					type="text"
					placeholder="Type a command or search... (e.g., 'g hello' for Google)"
					class="search-input"
					autocomplete="off"
					spellcheck="false"
				/>
				<div class="escape-hint">ESC</div>
			</div>

			{#if cardPlace}
				<div class="place-preview" class:has-mirror={!!activeWidgetId || !!previewWidget} aria-live="polite">
					{#if activeWidgetId}
						<div class="live-view-frame weather-frame" bind:this={liveFrame}></div>
					{:else if previewWidget}
						{#key previewWidget.id}
							<div class="live-view-frame weather-frame" inert>
								<Widget widget={previewWidget}>
									<WeatherWidget widget={previewWidget} />
								</Widget>
							</div>
						{/key}
					{/if}
					<div class="place-preview-head">
						<span class="place-preview-name">{cardPlace.displayName ?? cardPlace.name}</span>
						<span class="place-preview-tag">{activePlace ? 'Weather preview' : 'Weather now'}</span>
					</div>
					{#if cardPreview && cardPreview !== 'error'}
						<div class="place-preview-body">
							<span class="place-preview-temp">{shown(cardPreview.temperature)}</span>
							<span class="place-preview-detail">
								<span class="place-preview-desc">{cardPreview.description}</span>
								<span>
									{#if cardPreview.high !== null && cardPreview.low !== null}H {shown(cardPreview.high)} · L {shown(cardPreview.low)} · {/if}Feels {shown(cardPreview.feelsLike)} · {cardPreview.humidity}% humidity · {cardPreview.windSpeed} mph
								</span>
							</span>
						</div>
					{:else if cardPreview === 'error'}
						<div class="place-preview-body place-preview-muted">
							Couldn't load the weather.
							<button type="button" class="place-btn" on:click={() => cardPlace && loadPreview(cardPlace)}>Retry</button>
						</div>
					{:else}
						<div class="place-preview-body" aria-label="Loading weather">
							<span class="skeleton skeleton-temp"></span>
							<span class="place-preview-detail">
								<span class="skeleton skeleton-line"></span>
								<span class="skeleton skeleton-line short"></span>
							</span>
						</div>
					{/if}
					{#if activePlace}
					<div class="place-preview-actions">
						{#if activePlaceCmd?.existingWidgetId}
							<button type="button" class="place-btn primary" on:click={() => openPlace(activePlace, activePlaceCmd?.existingWidgetId)}>Go to widget</button>
							<button type="button" class="place-btn" on:click={() => openPlace(activePlace, undefined, true)}>Add another</button>
						{:else}
							<button type="button" class="place-btn primary" on:click={() => openPlace(activePlace, undefined)}>Add weather widget</button>
						{/if}
					</div>
					{/if}
				</div>
			{:else if activeWidgetId}
				<div class="live-view">
					<div class="place-preview-head">
						<span class="place-preview-name">Live view</span>
						<span class="place-preview-tag">Updates as you look</span>
					</div>
					<div class="live-view-frame" bind:this={liveFrame}></div>
				</div>
			{:else if lookingUp}
				<div class="place-preview place-preview-muted">Looking up places…</div>
			{/if}

			<div class="commands-list">
				{#if filteredCommands.length === 0}
					<div class="no-results">
						<div class="no-results-icon">🔍</div>
						<div class="no-results-text">No commands found</div>
					</div>
				{:else}
					{#each filteredCommands as command, index}
						<button
							class="command-item"
							class:selected={index === selectedIndex}
							on:click={() => executeCommand(command)}
							on:mouseenter={() => selectedIndex = index}
						>
							<div class="command-main">
								<div class="command-name">{command.name}</div>
								<div class="command-description">{command.description}</div>
							</div>
							{#if command.shortcut}
								<div class="command-shortcut">{command.shortcut}</div>
							{/if}
						</button>
					{/each}
				{/if}
			</div>

			<div class="footer">
				<div class="footer-hint">
					<kbd>↑↓</kbd> Navigate
					<kbd>↵</kbd> Execute
					{#if activePlace}<kbd>⇧↵</kbd> Add{/if}
					<kbd>ESC</kbd> Close
				</div>
			</div>
		</div>
	</div>
{/if}

<style>
	.command-palette-backdrop {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		background-color: var(--overlay);
		backdrop-filter: blur(4px);
		z-index: 9999;
		display: flex;
		justify-content: center;
		align-items: flex-start;
		padding: 15vh 1rem 1rem;
	}

	.command-palette {
		background-color: var(--surface);
		border-radius: var(--radius-modal);
		box-shadow: var(--shadow-modal);
		width: 100%;
		max-width: 680px;
		max-height: 70vh;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border: 1px solid var(--border);
	}

	.search-container {
		display: flex;
		align-items: center;
		padding: 1.125rem 1.5rem;
		border-bottom: 1px solid var(--border);
		gap: 1rem;
		position: relative;
		background-color: var(--surface);
	}

	.search-icon {
		font-size: 1.25rem;
		color: var(--primary-color);
	}

	.search-input {
		flex: 1;
		background: transparent;
		border: none;
		outline: none;
		font-size: 1.05rem;
		color: var(--text-primary);
		font-family: inherit;
		box-shadow: none;
	}

	.search-input::placeholder {
		color: var(--text-secondary);
		opacity: 0.7;
	}

	.escape-hint {
		font-size: 0.7rem;
		color: var(--text-secondary);
		padding: 0.375rem 0.625rem;
		background-color: var(--surface-variant);
		border-radius: 0.375rem;
		font-weight: 600;
		letter-spacing: 0.05em;
		border: 1px solid var(--border);
		transition: all var(--transition-fast) var(--ease-out);
	}

	.escape-hint:hover {
		background-color: var(--primary-color-light);
		border-color: var(--primary-color);
		color: var(--primary-color);
	}

	.commands-list {
		flex: 1;
		overflow-y: auto;
		padding: 0.5rem;
	}

	.commands-list::-webkit-scrollbar {
		width: 10px;
	}

	.commands-list::-webkit-scrollbar-track {
		background: transparent;
	}

	.commands-list::-webkit-scrollbar-thumb {
		background: var(--surface-variant);
		border-radius: 0.5rem;
		border: 2px solid var(--surface);
	}

	.commands-list::-webkit-scrollbar-thumb:hover {
		background: var(--border);
	}

	.command-item {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0.7rem 1rem;
		border: 0;
		border-radius: var(--radius-control);
		background: transparent;
		cursor: pointer;
		transition: background-color var(--transition-fast) var(--ease-out);
		text-align: left;
		gap: 1rem;
		position: relative;
	}

	.command-item:hover {
		background-color: var(--surface-hover);
	}

	.command-item.selected {
		background-color: var(--primary-color-light);
		box-shadow: inset 3px 0 0 var(--primary-color);
	}

	.command-main {
		flex: 1;
		min-width: 0;
	}

	.command-name {
		font-size: 0.95rem;
		color: var(--text-primary);
		font-weight: 600;
		margin-bottom: 0.25rem;
		transition: color var(--transition-fast) var(--ease-out);
	}

	.command-item.selected .command-name {
		color: var(--primary-color);
	}

	.command-description {
		font-size: 0.8rem;
		color: var(--text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		transition: color var(--transition-fast) var(--ease-out);
	}


	.command-shortcut {
		font-size: 0.75rem;
		color: var(--text-secondary);
		padding: 0.375rem 0.625rem;
		background-color: var(--surface-variant);
		border-radius: 0.375rem;
		font-family: monospace;
		font-weight: 600;
		border: 1px solid var(--border);
	}

	.command-item.selected .command-shortcut {
		background-color: var(--surface);
		border-color: var(--primary-color);
		color: var(--primary-color);
	}

	.place-preview {
		margin: 0.5rem 0.5rem 0;
		padding: 0.875rem 1rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		background: var(--surface-variant);
	}

	.place-preview-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.75rem;
	}

	.place-preview-name {
		font-weight: 700;
		font-size: 0.95rem;
		color: var(--text-primary);
	}

	.place-preview-tag {
		font-size: 0.65rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--primary-color);
	}

	.place-preview-body {
		display: flex;
		align-items: center;
		gap: 1rem;
		margin-top: 0.5rem;
	}

	.place-preview-temp {
		font-size: 2.25rem;
		font-weight: 700;
		line-height: 1;
		color: var(--text-primary);
	}

	.place-preview-detail {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		font-size: 0.8rem;
		color: var(--text-secondary);
	}

	.place-preview-desc {
		font-size: 0.95rem;
		font-weight: 600;
		color: var(--text-primary);
	}

	.live-view {
		margin: 0.5rem 0.5rem 0;
		padding: 0.75rem 1rem 0;
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		background: var(--surface-variant);
		overflow: hidden;
	}

	.live-view-frame {
		position: relative;
		max-height: 240px;
		margin-top: 0.5rem;
		overflow: hidden;
		pointer-events: none;
		user-select: none;
		-webkit-mask-image: linear-gradient(to bottom, var(--surface) 80%, transparent);
		mask-image: linear-gradient(to bottom, var(--surface) 80%, transparent);
	}

	/* Weather: the whole widget (orb, moon, graph, forecast) shrunk to sit beside the reading. */
	.place-preview.has-mirror {
		display: grid;
		grid-template-columns: 13rem 1fr;
		column-gap: 1rem;
		align-content: start;
	}

	.place-preview.has-mirror > :not(.weather-frame) {
		grid-column: 2;
	}

	.weather-frame {
		grid-column: 1;
		grid-row: 1 / span 4;
		max-height: none;
		margin: 0;
		zoom: 0.6;
		-webkit-mask-image: none;
		mask-image: none;
	}

	.weather-frame :global(.widget) {
		max-width: 340px;
		box-shadow: none;
	}

	.live-view-frame :global(.widget) {
		margin: 0;
		max-width: 420px;
		margin-inline: auto;
	}

	.skeleton {
		display: block;
		border-radius: 0.375rem;
		background: linear-gradient(90deg, var(--surface-container-high) 25%, var(--surface-hover) 50%, var(--surface-container-high) 75%);
		background-size: 200% 100%;
		animation: shimmer 1.1s linear infinite;
	}

	.skeleton-temp {
		width: 5.5rem;
		height: 2.25rem;
	}

	.skeleton-line {
		width: 11rem;
		height: 0.8rem;
	}

	.skeleton-line.short {
		width: 8rem;
	}

	@keyframes shimmer {
		to {
			background-position: -200% 0;
		}
	}

	.place-preview-muted {
		font-size: 0.8rem;
		color: var(--text-secondary);
	}

	.place-preview-actions {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}

	.place-btn {
		padding: 0.45rem 0.9rem;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text-primary);
		font-family: inherit;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}

	.place-btn:hover {
		border-color: var(--primary-color);
		color: var(--primary-color);
	}

	.place-btn.primary {
		background: var(--primary-color);
		border-color: var(--primary-color);
		color: var(--surface);
	}

	.place-btn.primary:hover {
		background: var(--primary-color-hover);
		color: var(--surface);
	}

	.no-results {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		padding: 4rem 1rem;
		color: var(--text-secondary);
	}

	.no-results-icon {
		font-size: 3.5rem;
		margin-bottom: 1rem;
		opacity: 0.4;
		animation: float 3s ease-in-out infinite;
	}

	@keyframes float {
		0%, 100% {
			transform: translateY(0);
		}
		50% {
			transform: translateY(-10px);
		}
	}

	.no-results-text {
		font-size: 0.95rem;
		font-weight: 500;
	}

	.footer {
		border-top: 1px solid var(--border);
		padding: 0.75rem 1.5rem;
		background: var(--surface-variant);
	}

	.footer-hint {
		display: flex;
		gap: 1.25rem;
		font-size: 0.8rem;
		color: var(--text-secondary);
		align-items: center;
		flex-wrap: wrap;
	}

	kbd {
		background-color: var(--surface-container-high);
		padding: 0.25rem 0.5rem;
		border-radius: 0.375rem;
		font-family: monospace;
		font-size: 0.7rem;
		font-weight: 600;
		border: 1px solid var(--border);
		margin-right: 0.375rem;
	}

	/* Mobile optimizations */
	@media (max-width: 768px) {
		.command-palette-backdrop {
			padding: 10vh 0.75rem 0.75rem;
		}

		.command-palette {
			max-height: 75vh;
			border-radius: 0.875rem;
		}

		.search-container {
			padding: 1rem 1.25rem;
		}

		.search-input {
			font-size: 1rem;
		}

		.search-input::placeholder {
			font-size: 0.9rem;
		}

		.command-item {
			padding: 1rem 1rem;
		}

		.footer-hint {
			gap: 0.75rem;
			font-size: 0.75rem;
		}

		kbd {
			padding: 0.2rem 0.4rem;
		}
	}

	@media (max-width: 480px) {
		.command-palette-backdrop {
			padding: 5vh 0.5rem 0.5rem;
		}

		.search-container {
			padding: 0.875rem 1rem;
			gap: 0.75rem;
		}

		.escape-hint {
			display: none;
		}

		.command-item {
			padding: 0.875rem 0.875rem;
		}

		.command-description {
			display: none;
		}

		.footer {
			padding: 0.75rem 1rem;
		}
	}
</style>
