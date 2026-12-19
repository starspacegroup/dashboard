<script lang="ts">
	import { onDestroy } from 'svelte';
	import { commands, type Command } from '$lib/stores/commands';
	import { fly, fade } from 'svelte/transition';
	import { get } from 'svelte/store';
	import { widgets, sections } from '$lib/stores/widgets';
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
		lookupTimer = setTimeout(() => lookupPlaces(q), 300);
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
		places.forEach(loadPreview);
	}

	async function loadPreview(place: Place) {
		const key = placeKey(place);
		if (previews.has(key)) return;
		try {
			const res = await fetch(`/api/weather?lat=${place.lat}&lon=${place.lon}`);
			if (!res.ok) throw new Error(String(res.status));
			const w = await res.json();
			previews.set(key, {
				temperature: w.temperature,
				feelsLike: w.feelsLike,
				humidity: w.humidity,
				windSpeed: w.windSpeed,
				description: w.description,
				condition: w.condition
			});
		} catch {
			previews.set(key, 'error');
		}
		previews = previews;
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
	$: activePreview = activePlace ? previews.get(placeKey(activePlace)) : undefined;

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

			{#if activePlace}
				<div class="place-preview" aria-live="polite">
					<div class="place-preview-head">
						<span class="place-preview-name">{activePlace.displayName}</span>
						<span class="place-preview-tag">Weather preview</span>
					</div>
					{#if activePreview && activePreview !== 'error'}
						<div class="place-preview-body">
							<span class="place-preview-temp">{shown(activePreview.temperature)}</span>
							<span class="place-preview-detail">
								<span class="place-preview-desc">{activePreview.description}</span>
								<span>Feels {shown(activePreview.feelsLike)} · {activePreview.humidity}% humidity · {activePreview.windSpeed} mph wind</span>
							</span>
						</div>
					{:else if activePreview === 'error'}
						<div class="place-preview-body place-preview-muted">Weather isn't available for this place right now.</div>
					{:else}
						<div class="place-preview-body place-preview-muted">Loading weather…</div>
					{/if}
					<div class="place-preview-actions">
						{#if activePlaceCmd?.existingWidgetId}
							<button type="button" class="place-btn primary" on:click={() => openPlace(activePlace, activePlaceCmd?.existingWidgetId)}>Go to widget</button>
							<button type="button" class="place-btn" on:click={() => openPlace(activePlace, undefined, true)}>Add another</button>
						{:else}
							<button type="button" class="place-btn primary" on:click={() => openPlace(activePlace, undefined)}>Add weather widget</button>
						{/if}
					</div>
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
