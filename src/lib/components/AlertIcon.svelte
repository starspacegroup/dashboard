<script lang="ts">
	// Icon for an NWS alert, picked from the event name ("High Wind Warning" →
	// wind, "Flood Watch" → waves). One glyph set, drawn as SVG on a 24 grid with
	// currentColor, so it takes the severity colour and sits on the text's centre
	// line. The old "⚠" text glyph rode the font's baseline and looked small and low.
	export let event: string;
	export let size = '1.15em';

	type Kind =
		| 'tornado' | 'lightning' | 'flood' | 'cold' | 'wind' | 'heat' | 'fire' | 'fog' | 'rain' | 'generic';

	// Order matters: first match wins ("Wind Chill" is cold, not wind;
	// "Flash Flood" is flood, not rain).
	const RULES: [RegExp, Kind][] = [
		[/tornado|waterspout/i, 'tornado'],
		[/chill|freez|frost|winter|snow|blizzard|ice|sleet|cold/i, 'cold'],
		[/flood|surge|tsunami|coastal|seiche|hydrologic/i, 'flood'],
		[/thunder|lightning/i, 'lightning'],
		[/fire|red flag/i, 'fire'],
		[/heat/i, 'heat'],
		[/fog|smoke|dust|air quality|air stagnation|visibility|haze/i, 'fog'],
		[/hurricane|tropical|typhoon|wind|gale|squall/i, 'wind'],
		[/rain|shower|precip/i, 'rain']
	];

	$: kind = (RULES.find(([re]) => re.test(event))?.[1] ?? 'generic') as Kind;

	const CLOUD = 'M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2';
	const PATHS: Record<Kind, string[]> = {
		tornado: ['M21 4H3', 'M18 8H6', 'M19 12H9', 'M16 16h-6', 'M11 20H9'],
		lightning: ['M6 16.3A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 .5 9', 'm13 12-3 5h4l-3 5'],
		flood: [
			'M2 7c.6.5 1.2 1 2.500 1 2.500 0 2.500-2 5-2 2.600 0 2.400 2 5 2 2.500 0 2.500-2 5-2 1.300 0 1.900.5 2.500 1',
			'M2 13c.6.5 1.2 1 2.500 1 2.500 0 2.500-2 5-2 2.600 0 2.400 2 5 2 2.500 0 2.500-2 5-2 1.300 0 1.900.5 2.500 1',
			'M2 19c.6.5 1.2 1 2.500 1 2.500 0 2.500-2 5-2 2.600 0 2.400 2 5 2 2.500 0 2.500-2 5-2 1.300 0 1.900.5 2.500 1'
		],
		cold: ['M12 2v20', 'M3.300 7l17.400 10', 'M3.300 17 20.700 7', 'm9 4 3 2.500L15 4', 'm9 20 3-2.500 3 2.500'],
		wind: ['M12.800 19.600A2 2 0 1 0 14 16H2', 'M17.500 8a2.500 2.500 0 1 1 2 4H2', 'M9.800 4.400A2 2 0 1 1 11 8H2'],
		heat: [
			'M12 2v2', 'M12 20v2', 'm4.900 4.900 1.400 1.400', 'm17.700 17.700 1.400 1.400',
			'M2 12h2', 'M20 12h2', 'm6.300 17.700-1.400 1.400', 'm19.100 4.900-1.400 1.400'
		],
		fire: [
			'M8.500 14.500A2.500 2.500 0 0 0 11 12c0-1.400-.5-2-1-3-1.100-2.100-.2-4.100 2-6 .5 2.500 2 4.900 4 6.500 2 1.600 3 3.500 3 5.500a7 7 0 1 1-14 0c0-1.200.4-2.300 1-3a2.500 2.500 0 0 0 2.500 2.500z'
		],
		fog: [CLOUD, 'M16 17H7', 'M17 21H9'],
		rain: [CLOUD, 'M16 14v6', 'M8 14v6', 'M12 16v6'],
		generic: ['m21.700 18-8-14a2 2 0 0 0-3.500 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.700-3', 'M12 9v4', 'M12 17h.01']
	};
</script>

<svg
	class="alert-icon"
	viewBox="0 0 24 24"
	width={size}
	height={size}
	fill="none"
	stroke="currentColor"
	stroke-width="2"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	focusable="false"
>
	{#each PATHS[kind] as d}<path {d} />{/each}
	{#if kind === 'heat'}<circle cx="12" cy="12" r="4" />{/if}
</svg>

<style>
	.alert-icon {
		display: block;
		flex: none;
	}
</style>
