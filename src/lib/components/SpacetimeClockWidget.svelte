<script lang="ts">
	import { onMount } from 'svelte';
	import tzlookup from 'tz-lookup';
	import type { Widget } from '$lib/types/widget';
	import { clockSecond } from '$lib/stores/clock';
	import { getSavedLocation } from '$lib/utils/geolocation';
	import { clockRings } from '$lib/utils/spacetimeClock';

	// The location is the widget's own (config.location) or the dashboard's.
	export let widget: Widget;

	const SITE = 'https://clock.starspace.group';

	let saved = getSavedLocation();
	onMount(() => {
		const reread = () => (saved = getSavedLocation());
		reread();
		window.addEventListener('location-changed', reread);
		return () => window.removeEventListener('location-changed', reread);
	});

	$: place = widget?.config?.location ?? saved;
	$: hasPlace = !!place && typeof place.lat === 'number' && typeof place.lon === 'number';

	$: timeZone = (() => {
		if (!hasPlace || !place) return Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (widget?.config?.location?.timezone) return widget.config.location.timezone;
		try {
			return tzlookup(place.lat, place.lon);
		} catch {
			return Intl.DateTimeFormat().resolvedOptions().timeZone;
		}
	})();

	$: now = new Date($clockSecond);
	$: rings = hasPlace && place ? clockRings(now, place.lat, place.lon) : null;

	const hms = (d: Date, tz: string) =>
		new Intl.DateTimeFormat('en-GB', {
			timeZone: tz,
			hour12: false,
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit'
		}).format(d);
	const hm = (d: Date, tz: string) =>
		Number.isNaN(d.getTime())
			? ''
			: new Intl.DateTimeFormat('en-GB', {
					timeZone: tz,
					hour12: false,
					hour: '2-digit',
					minute: '2-digit'
				}).format(d);
	$: zoneName =
		new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
			.formatToParts(now)
			.find((p) => p.type === 'timeZoneName')?.value ?? '';

	// ── geometry: two rings side by side in one 440 x 220 drawing ──────────────
	const R = 66;
	const W = 26;
	const CY = 110;
	const DATE_X = 112;
	const TIME_X = 328;
	const SEASONS = ['--sc-summer', '--sc-autumn', '--sc-winter', '--sc-spring'];

	/** Point at `a` degrees clockwise from the top. */
	const pt = (cx: number, r: number, a: number) => {
		const t = (a * Math.PI) / 180;
		return [cx + r * Math.sin(t), CY - r * Math.cos(t)] as const;
	};
	function arc(cx: number, r: number, a1: number, a2: number) {
		const [x1, y1] = pt(cx, r, a1);
		const [x2, y2] = pt(cx, r, a2);
		return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${(a2 - a1 + 720) % 360 > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
	}

	$: sun = rings ? pt(TIME_X, R + W / 2, rings.timeAngle) : null;
	$: link = hasPlace && place ? `${SITE}/${Number(place.lat.toFixed(4))},${Number(place.lon.toFixed(4))}` : SITE;
	$: label = place?.displayName || place?.name || '';
</script>

<div class="spacetime">
	{#if !rings || !place}
		<p class="state">No location set.</p>
		<p class="muted">Choose one in Settings and the clock follows it.</p>
	{:else}
		<svg viewBox="0 0 440 220" role="img" aria-label="Year ring {rings.dateAngle.toFixed(0)} degrees, day ring {rings.timeAngle.toFixed(2)} degrees">
			<!-- date ring: the seasons, with how far round the year as an outer arc -->
			{#each SEASONS as c, i}
				<path d={arc(DATE_X, R, i * 90, i * 90 + 90.5)} class="ring" style="stroke: var({c});" />
			{/each}
			<path d={arc(DATE_X, R + W / 2 + 7, 0, Math.max(1, Math.min(359, rings.dateAngle)))} class="year" />
			<text x={DATE_X} y={CY} class="num" dominant-baseline="central">{rings.dateAngle.toFixed(0)}</text>
			<text x={DATE_X} y={CY + 22} class="cap">DATE</text>

			<!-- time ring: night underneath, the daylight arc on top, the sun on the rim -->
			<circle cx={TIME_X} cy={CY} r={R} class="night" />
			{#if rings.day === 'all'}
				<circle cx={TIME_X} cy={CY} r={R} class="daylight" />
			{:else if rings.day !== 'none'}
				<path d={arc(TIME_X, R, rings.day.from, rings.day.to)} class="daylight" />
			{/if}
			{#if sun}
				<circle cx={sun[0]} cy={sun[1]} r="11" class="sun" />
			{/if}
			<text x={TIME_X} y={CY} class="num" dominant-baseline="central">{rings.timeAngle.toFixed(2)}</text>
			<text x={TIME_X} y={CY + 22} class="cap">TIME</text>
		</svg>

		<dl>
			<div><dt>Local</dt><dd>{hms(now, timeZone)} <span>{zoneName}</span></dd></div>
			<div><dt>UTC</dt><dd>{hms(now, 'UTC')}</dd></div>
			{#if rings.day === 'none'}
				<div class="wide"><dt>Sun</dt><dd>Polar night</dd></div>
			{:else if rings.day === 'all'}
				<div class="wide"><dt>Sun</dt><dd>Midnight sun</dd></div>
			{:else}
				<div>
					<dt>Sunrise</dt>
					<dd>{hm(rings.sunrise, timeZone)} <span>{hm(rings.sunrise, 'UTC')} UTC</span></dd>
				</div>
				<div>
					<dt>Sunset</dt>
					<dd>{hm(rings.sunset, timeZone)} <span>{hm(rings.sunset, 'UTC')} UTC</span></dd>
				</div>
			{/if}
		</dl>

		<a class="open" href={link} target="_blank" rel="noopener noreferrer">
			{label ? label + ' · ' : ''}Open the full clock ↗
		</a>
	{/if}
</div>

<style>
	.spacetime {
		/* Season and daylight colours are data colours, the same on every theme,
		   so the widget matches the website's rings. Everything else follows the theme. */
		--sc-summer: #ffe100;
		--sc-autumn: #e8721c;
		--sc-winter: #59b6e6;
		--sc-spring: #3bd16a;
		--sc-day: #ffa600;
		--sc-sun: #ff00cc;
		--sc-year: #0f9a35;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		width: 100%;
	}
	svg {
		width: 100%;
		height: auto;
		max-height: 220px;
	}
	.ring {
		fill: none;
		stroke-width: 26;
	}
	.year {
		fill: none;
		stroke: var(--sc-year);
		stroke-width: 7;
		stroke-linecap: round;
	}
	.night {
		fill: none;
		stroke: var(--surface-variant);
		stroke-width: 26;
	}
	.daylight {
		fill: none;
		stroke: var(--sc-day);
		stroke-width: 26;
	}
	.sun {
		fill: var(--sc-sun);
	}
	.num {
		fill: var(--text-primary);
		font-size: 25px;
		font-weight: 300;
		text-anchor: middle;
		font-variant-numeric: tabular-nums;
	}
	.cap {
		fill: var(--text-secondary);
		font-size: 11px;
		letter-spacing: 0.18em;
		text-anchor: middle;
	}
	dl {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
		gap: 0.35rem 1rem;
		margin: 0;
	}
	dl > div {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.5rem;
	}
	dl > .wide {
		grid-column: 1 / -1;
	}
	dt {
		color: var(--text-secondary);
		font-size: 0.8rem;
	}
	dd {
		margin: 0;
		color: var(--text-primary);
		font-size: 0.9rem;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	dd span {
		color: var(--text-secondary);
		font-size: 0.75rem;
	}
	.open {
		color: var(--primary-color);
		font-size: 0.8rem;
		text-decoration: none;
		align-self: flex-start;
	}
	.open:hover {
		text-decoration: underline;
	}
	.state {
		color: var(--text-primary);
		margin: 0;
	}
	.muted {
		color: var(--text-secondary);
		font-size: 0.8rem;
		margin: 0;
	}
</style>
