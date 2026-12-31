<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { placeLabel, type Box } from '$lib/utils/labelPlacement';
	import { browser } from '$app/environment';
	import { get } from 'svelte/store';
	import type { Widget } from '$lib/types/widget';
	import { widgets, pendingSetupWidgetId } from '$lib/stores/widgets';
	import { weatherSettings } from '$lib/stores/weatherSettings';
	import { revealWidget } from '$lib/utils/revealWidget';
	import { latestOnly } from '$lib/utils/latestOnly';
	import { DEFAULT_TEMPERATURE_UNIT } from '$lib/utils/temperatureUnit';
	import { getSavedLocation, saveResolvedCoords, getPositionIfGranted } from '$lib/utils/geolocation';
	import { setWidgetAlerts, clearWidgetAlert } from '$lib/stores/widgetAlerts';
	import { setLiveTitle } from '$lib/stores/liveTitles';
	import { clockSecond } from '$lib/stores/clock';
	import { moonPhase as moonPhaseStore, computeMoonPhase } from '$lib/stores/moonPhase';

	export let widget: Widget;
	/** Globe on the left, forecast on the right (the command palette's preview). */
	export let sideBySide = false;

	// Make cache key unique per widget instance
	$: WEATHER_CACHE_KEY = `dashboard-weather-data-${widget.id}`;
	// Client-side cache: 10 minutes to match server-side cache
	// Server caches weather for 10 min, so no point refreshing more often
	const CACHE_DURATION = 10 * 60 * 1000; // 10 minutes in milliseconds
	const GLOBAL_UNIT_PREFERENCE_KEY = 'dashboard-temp-unit-global';

	interface WeatherData {
		temperature: number;
		feelsLike?: number;
		humidity: number;
		dewPoint: number;
		pressure?: number;
		pressureTrend?: { direction: string; change: number };
		windSpeed?: number;
		windDirection?: number;
		windGust?: number;
		condition: string;
		description: string;
		location: string;
		icon: string;
		hourly: HourlyData[];
		timestamp: number;
		sunrise?: number;
		sunset?: number;
		solarNoon?: number;
		dayLength?: number;
		civilTwilightBegin?: number;
		civilTwilightEnd?: number;
		nauticalTwilightBegin?: number;
		nauticalTwilightEnd?: number;
		astronomicalTwilightBegin?: number;
		astronomicalTwilightEnd?: number;
		moonrise?: number;
		moonset?: number;
		moonPhase?: number;
		moonIllumination?: number;
		timezone?: string;
		timezoneOffset?: number;
		alerts?: WeatherAlert[];
	}

	interface WeatherAlert {
		event: string;
		severity: string;
		headline: string;
		ends: number | null; // unix seconds
		description?: string;
		instruction?: string;
		areaDesc?: string;
		senderName?: string;
		onset?: number | null;
		urgency?: string;
		certainty?: string;
	}

	interface HourlyData {
		time: number;
		temperature: number;
		feelsLike: number;
		humidity: number;
		dewPoint: number;
		pressure?: number;
		condition: string;
		icon: string;
	}

	interface DailyForecast {
		date: string;
		tempMax: number;
		tempMin: number;
		condition: string;
		description: string;
		icon: string;
		precipitationSum: number;
		precipitationProbability: number;
		windMax: number;
		gustMax: number;
		sunrise: string;
		sunset: string;
	}

	let currentTime = '';
	let currentDate = '';
	let temperature = 72;
	let humidity = 65;
	let dewPoint = 50;
	let pressure = 1013.25; // Default sea level pressure in hPa
	let pressureTrend: { direction: string; change: number } = { direction: 'steady', change: 0 };
	let windSpeed = 0; // mph
	let windDirection = 0; // degrees (0=N, 90=E, 180=S, 270=W)
	let windGust = 0; // mph
	let location = 'Lewiston, ME';
	let alerts: WeatherAlert[] = [];
	let condition = 'partly-cloudy';

	// Publish alerts so the widget frame can tint its border + header and show
	// the banner up top — the widget body itself stays clean.
	$: if (browser) {
		if (alerts.length) {
			setWidgetAlerts(
				widget.id,
				alerts.map((a) => ({
					event: a.event,
					severity: a.severity,
					headline: a.headline,
					endsText: a.ends ? formatAlertEnds(a.ends) : '',
					description: a.description ?? '',
					instruction: a.instruction ?? '',
					areaDesc: a.areaDesc ?? '',
					senderName: a.senderName ?? '',
					onsetText: a.onset ? formatAlertDateTime(a.onset) : '',
					endsFullText: a.ends ? formatAlertDateTime(a.ends) : '',
					urgency: a.urgency ?? '',
					certainty: a.certainty ?? ''
				}))
			);
		} else {
			clearWidgetAlert(widget.id);
		}
	}

	// "Sat, Dec 12, 3:10 PM" in the widget's own timezone, for the detail modal.
	function formatAlertDateTime(ts: number): string {
		try {
			return new Date(ts * 1000).toLocaleString('en-US', {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				hour: 'numeric',
				minute: '2-digit',
				...(timezone ? { timeZone: timezone } : {})
			});
		} catch {
			return '';
		}
	}

	// "til 9:00 PM" in the widget's own timezone (falls back to browser local).
	function formatAlertEnds(ends: number): string {
		try {
			return new Date(ends * 1000).toLocaleTimeString('en-US', {
				hour: 'numeric',
				minute: '2-digit',
				...(timezone ? { timeZone: timezone } : {})
			});
		} catch {
			return '';
		}
	}
	let weatherCondition = 'clear'; // Raw condition from API for animations: clear, clouds, fog, drizzle, rain, snow, thunderstorm
	
	// Calculate wind effect on animations
	// Wind direction: 0=N, 90=E, 180=S, 270=W (where wind comes FROM)
	// Particles travel in the direction the wind BLOWS (opposite of where it comes from)
	$: windDirectionRadians = (windDirection * Math.PI) / 180;
	
	// Calculate X and Y components of wind direction (for where wind BLOWS TO)
	// Using standard math coordinates: 0° = up, 90° = right, 180° = down, 270° = left
	// But CSS rotation: 0° = up (north), positive = clockwise
	$: windBlowsX = Math.sin(windDirectionRadians + Math.PI); // -1 to 1 (positive = blows east/right)
	$: windBlowsY = Math.cos(windDirectionRadians + Math.PI); // -1 to 1 (positive = blows north/up, negative = south/down)
	
	// Scale by wind speed (0-2 range at 50mph)
	$: windEffectBase = Math.min(windSpeed, 50) / 25;
	$: windEffectGust = Math.min(windGust || windSpeed, 50) / 25;
	
	// Horizontal travel distance for particles (in pixels)
	$: windTravelX = windBlowsX * windEffectGust * 60;
	
	// Starting position offset (particles start from where wind comes FROM)
	$: windStartOffset = -windBlowsX * windEffectGust * 30;
	
	// Wind intensity ranges (for CSS custom properties)
	$: windIntensityBase = Math.min(windSpeed / 40, 1);
	$: windIntensityGust = Math.min((windGust || windSpeed) / 40, 1);
	
	// Rain angle follows wind direction (tilts in direction wind blows)
	$: rainAngleBase = windBlowsX * windEffectBase * 30;
	$: rainAngleGust = windBlowsX * windEffectGust * 40;
	
	// Snow drift (pixels)
	$: snowDriftBase = windBlowsX * windEffectBase * 50;
	$: snowDriftGust = windBlowsX * windEffectGust * 80;
	
	// Gust cycle duration (faster gusts = faster oscillation, 2-6 seconds)
	$: gustCycleDuration = Math.max(2, 6 - windIntensityGust * 4);
	
	// Generate weather particle data reactively
	interface WeatherParticle {
		id: number;
		left: number;
		delay: number;
		duration: number;
		opacity: number;
		size: number;
	}
	
	function generateParticles(count: number, config: { delayMax: number; durationMin: number; durationRange: number; opacityMin: number; opacityRange: number; sizeMin: number; sizeRange: number }): WeatherParticle[] {
		return Array.from({ length: count }, (_, i) => ({
			id: i,
			left: Math.random() * 100,
			delay: Math.random() * config.delayMax,
			duration: config.durationMin + Math.random() * config.durationRange,
			opacity: config.opacityMin + Math.random() * config.opacityRange,
			size: config.sizeMin + Math.random() * config.sizeRange
		}));
	}
	
	$: rainParticles = weatherCondition === 'rain' 
		? generateParticles(40, { delayMax: 0.8, durationMin: 0.4, durationRange: 0.2, opacityMin: 0.5, opacityRange: 0.3, sizeMin: 15, sizeRange: 10 })
		: weatherCondition === 'drizzle'
		? generateParticles(20, { delayMax: 1, durationMin: 0.6, durationRange: 0.3, opacityMin: 0.3, opacityRange: 0.2, sizeMin: 8, sizeRange: 6 })
		: [];
	
	$: snowParticles = weatherCondition === 'snow'
		? generateParticles(30, { delayMax: 1.5, durationMin: 1.2, durationRange: 1, opacityMin: 0.6, opacityRange: 0.3, sizeMin: 10, sizeRange: 8 })
		: [];
	
	$: stormParticles = weatherCondition === 'thunderstorm'
		? generateParticles(50, { delayMax: 0.5, durationMin: 0.3, durationRange: 0.15, opacityMin: 0.6, opacityRange: 0.3, sizeMin: 18, sizeRange: 12 })
		: [];

	// ─── Living sky layers ──────────────────────────────────────────────
	// Deterministic star field (golden-angle scatter, stable across SSR/CSR)
	const SKY_STARS = Array.from({ length: 42 }, (_, i) => ({
		x: (i * 61.803) % 100,
		y: (i * 37.51) % 86,
		size: 1 + ((i * 7) % 3) * 0.7,
		dur: 2.2 + ((i * 13) % 10) * 0.45,
		delay: ((i * 29) % 40) / 10
	}));

	// Drifting cloud bank (negative delays start clouds mid-flight)
	const SKY_CLOUDS = [
		{ top: 10, w: 55, h: 16, dur: 150, delay: -20, a: 0.95 },
		{ top: 28, w: 70, h: 20, dur: 195, delay: -90, a: 0.75 },
		{ top: 50, w: 60, h: 16, dur: 170, delay: -140, a: 0.6 },
		{ top: 66, w: 48, h: 12, dur: 120, delay: -55, a: 0.5 }
	];

	// Clouds cross the globe faster in stronger wind
	$: cloudSpeedFactor = 0.6 + Math.min(windSpeed, 30) / 15;
	
	let hourlyData: HourlyData[] = [];
	let dailyForecast: DailyForecast[] = [];
	let hasLocationData = false;
	let sunrise = 0;
	let sunset = 0;
	let moonrise = 0;
	let moonset = 0;
	let timezone = '';
	let timezoneOffset = 0; // Offset in seconds from UTC
	let isCelsius = DEFAULT_TEMPERATURE_UNIT === 'celsius';
	let cityName = '';
	let sunPosition = { x: -100, y: -100 };
	let moonPosition = { x: -100, y: -100 };
	let earthGradient = '';
	let textColor = 'var(--text-primary)';
	let rimColor = 'transparent';
	let starOpacity = 0;
	let cloudLayerOpacity = 0;
	let moonScale = 1; // Scale factor for moon size (1.0 to 1.9)
	let currentTimestamp = Date.now(); // Track current time for reactive updates
	let moonShadowPath = ''; // SVG path for accurate moon shadow
	
	// Responsive earth size (updated based on container size)
	let earthSize = 320;
	let containerWidth = 600;
	let padding = 90; // Padding to prevent sun/moon clipping
	let containerElement: HTMLDivElement;
	
	// Calculate scale factors for text based on earth size
	// Base size is 320px, minimum is 200px
	$: textScale = earthSize / 320;
	$: timeSize = Math.max(1.2, 1.75 * textScale); // 1.75rem base, min 1.2rem
	$: dateSize = Math.max(0.625, 0.75 * textScale); // 0.75rem base, min 0.625rem
	$: locationSize = Math.max(0.8, 1 * textScale); // 1rem base, min 0.8rem
	$: topSpacing = Math.max(0.5, 0.9 * textScale); // 0.9rem base, min 0.5rem
	$: dateMargin = Math.max(0.15, 0.25 * textScale); // 0.25rem base, min 0.15rem
	$: locationMargin = Math.max(0.25, 0.5 * textScale); // 0.5rem base, min 0.25rem
	$: pressureGraphWidth = Math.max(80, 120 * textScale); // Graph width scales with widget
	$: pressureGraphHeight = Math.max(24, 36 * textScale); // Graph height scales with widget

	// Dynamic importance scaling for bottom info row
	// Wind: higher speeds = more important (scale 0.85 to 1.4)
	$: windImportance = (() => {
		const speed = windGust > windSpeed ? windGust : windSpeed;
		if (speed < 5) return 0.85;      // Calm
		if (speed < 15) return 0.95;     // Light
		if (speed < 25) return 1.1;      // Moderate
		if (speed < 40) return 1.25;     // Strong
		return 1.4;                       // Very strong
	})();

	// Pressure: deviation from normal (1013) or rapid change = more important
	$: pressureImportance = (() => {
		const deviation = Math.abs(pressure - 1013);
		const changeRate = pressureForecast.rateOfChange || 0;
		// Higher importance for extreme values or rapid changes
		if (deviation > 30 || changeRate > 0.5) return 1.3;
		if (deviation > 20 || changeRate > 0.3) return 1.15;
		if (deviation > 10 || changeRate > 0.15) return 1.0;
		return 0.9;
	})();

	// Humidity: extremes are more important
	$: humidityImportance = (() => {
		const h = displayHumidity;
		if (h < 20 || h > 95) return 1.3;   // Extreme
		if (h < 30 || h > 85) return 1.15;  // Notable
		if (h < 40 || h > 75) return 1.0;   // Mild
		return 0.9;                          // Normal
	})();

	// Convert wind direction degrees to compass direction
	function getWindDirection(degrees: number): string {
		const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
		const index = Math.round(degrees / 22.5) % 16;
		return directions[index];
	}
	
	$: windDirectionText = getWindDirection(windDirection);
	
	// Compute pressure forecast for next 24 hours (for graph)
	$: pressureForecast = (() => {
		const nowTimestamp = Math.floor(Date.now() / 1000);
		// Filter to only future hours (next 24 hours)
		const futureData = hourlyData.filter(h => h.time >= nowTimestamp && h.time <= nowTimestamp + 24 * 3600);
		if (futureData.length < 2) return { path: '', minPressure: 0, maxPressure: 0, dropWarning: false, points: [], segments: [], severityColor: '#3b82f6', rateOfChange: 0 };
		
		const pressures = futureData.map(h => h.pressure || 1013);
		const minP = Math.min(...pressures);
		const maxP = Math.max(...pressures);
		const range = maxP - minP || 1; // Avoid division by zero
		
		// Create SVG path points - normalize to graph dimensions
		const width = pressureGraphWidth;
		const height = pressureGraphHeight;
		const padding = 2;
		
		const points = futureData.map((h, i) => {
			const x = padding + (i / (futureData.length - 1)) * (width - padding * 2);
			const pressureVal = h.pressure ?? 1013;
			const y = padding + (1 - (pressureVal - minP) / range) * (height - padding * 2);
			return { x, y, pressure: pressureVal, time: h.time };
		});
		
		// Helper to get color based on rate of change (absolute value for any rapid shift)
		const getSegmentColor = (rate: number): string => {
			// Use absolute rate - any rapid shift (drop or rise) goes towards red
			const absRate = Math.abs(rate);
			// Thresholds (more sensitive - typical sustained drop is 0.3-0.5 hPa/hour):
			// 0-0.15: Stable - blue to cyan
			// 0.15-0.3: Mild shift - cyan to orange
			// 0.3-0.6: Moderate shift - orange to red
			// 0.6+: Rapid shift - red
			if (absRate <= 0.15) {
				const t = absRate / 0.15;
				return interpolateColor('#3b82f6', '#06b6d4', t); // Blue to cyan
			} else if (absRate <= 0.3) {
				const t = (absRate - 0.15) / 0.15;
				return interpolateColor('#06b6d4', '#f59e0b', t); // Cyan to orange
			} else if (absRate <= 0.6) {
				const t = (absRate - 0.3) / 0.3;
				return interpolateColor('#f59e0b', '#ef4444', t); // Orange to red
			} else {
				return '#ef4444'; // Red - rapid shift
			}
		};
		
		// Calculate segments with colors based on local rate of change
		const segments: Array<{ x1: number; y1: number; x2: number; y2: number; color: string; rate: number }> = [];
		let maxShiftRate = 0;

		for (let i = 1; i < points.length; i++) {
			const prevPressure = points[i - 1].pressure;
			const currPressure = points[i].pressure;
			const rate = prevPressure - currPressure; // Positive = pressure dropping
			const absRate = Math.abs(rate);

			if (absRate > maxShiftRate) maxShiftRate = absRate;

			segments.push({
				x1: points[i - 1].x,
				y1: points[i - 1].y,
				x2: points[i].x,
				y2: points[i].y,
				color: getSegmentColor(rate),
				rate
			});
		}

		// Calculate overall severity for the warning badge
		const firstPressure = pressures[0];
		const lowestPressure = minP;
		const totalDrop = firstPressure - lowestPressure;
		const dropWarning = totalDrop > 4;

		// Overall severity color (for the dot and warning) - based on max shift in either direction
		const severityColor = getSegmentColor(maxShiftRate);

		const pathData = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');

		return { path: pathData, minPressure: minP, maxPressure: maxP, dropWarning, points, segments, severityColor, rateOfChange: maxShiftRate };
	})();
	
	let description = '';
	
	// Time test mode
	let testDateOffset = 0; // Minutes offset from current time (negative = past)

	// Loading animation state - uses astronomical data from Feb 22, 2042 at Giza Pyramids, Egypt
	// Coordinates: 29.9792° N, 31.1342° E (Egypt Standard Time UTC+2)
	let loadingAnimationTime = 0; // Seconds since midnight, accelerated
	let loadingSunPosition = { x: -100, y: -100 };
	let loadingMoonPosition = { x: -100, y: -100 };
	let loadingMoonScale = 1;
	let loadingEarthGradient = '';
	let loadingIsNight = false;
	
	// Fixed astronomical data for loading animation (Feb 22, 2042 at Giza, Egypt)
	// Sunrise: 06:23 AM, Sunset: 17:52 PM (5:52 PM)
	// Moonrise: 05:12 AM, Moonset: 15:47 PM (waning crescent ~3% illuminated)
	const LOADING_SUNRISE = 6 * 3600 + 23 * 60; // 6:23 AM in seconds
	const LOADING_SUNSET = 17 * 3600 + 52 * 60; // 5:52 PM in seconds
	const LOADING_MOONRISE = 5 * 3600 + 12 * 60; // 5:12 AM in seconds
	const LOADING_MOONSET = 15 * 3600 + 47 * 60; // 3:47 PM in seconds

	// Track if initial weather load has occurred (to avoid duplicate loads)
	let hasInitiallyLoaded = false;
	
	// Track the current widget location config to detect changes during hydration
	let lastWidgetLocationKey: string | null = null;
	
	// Helper to generate a unique key for the widget's location config
	function getLocationKey(loc: { lat: number; lon: number } | undefined | null): string | null {
		if (!loc) return null;
		return `${loc.lat},${loc.lon}`;
	}
	
	// Reactive statement to detect widget config changes (handles SSR -> client hydration)
	$: if (browser && hasInitiallyLoaded) {
		const currentLocationKey = getLocationKey(widget.config?.location);
		if (currentLocationKey !== lastWidgetLocationKey) {
			lastWidgetLocationKey = currentLocationKey;
			// Widget config changed after initial load - reload weather data
			if (widget.config?.location) {
				fetchWeatherFromAPI(widget.config.location.lat, widget.config.location.lon);
			}
		}
	}

	// Load temperature unit preference (widget-specific or global)
	if (browser) {
		if (widget.config?.temperatureUnit) {
			// Use widget-specific setting
			isCelsius = widget.config.temperatureUnit === 'celsius';
		} else {
			// Fall back to global setting
			const savedUnit = localStorage.getItem(GLOBAL_UNIT_PREFERENCE_KEY);
			if (savedUnit !== null) {
				isCelsius = savedUnit === 'celsius';
			}
		}
	}

	// Reactively load timezone from widget config (for accurate time before weather loads)
	// This ensures the time is correct immediately when the widget renders
	$: if (browser && widget.config?.location) {
		// Only update if we don't already have weather data (avoid overwriting API data)
		if (!hasLocationData) {
			if (widget.config.location.timezone) {
				timezone = widget.config.location.timezone;
			}
			if (widget.config.location.timezoneOffset !== undefined) {
				timezoneOffset = widget.config.location.timezoneOffset;
			}
		}
	}

	// Listen for global temperature unit changes
	if (browser) {
		window.addEventListener('temperature-unit-changed', ((event: CustomEvent) => {
			// Only update if this widget doesn't have a specific unit set
			if (!widget.config?.temperatureUnit) {
				isCelsius = event.detail.unit === 'celsius';
			}
		}) as EventListener);
	}

	// Find the weather data for the current time offset from hourly data
	// testDateOffset is in minutes (negative = past), hourly data has Unix timestamps
	$: timeOffsetData = (() => {
		if (!hourlyData || hourlyData.length === 0 || testDateOffset === 0) {
			return { temperature, humidity, dewPoint, condition };
		}
		
		// Calculate the target timestamp
		const now = Date.now();
		const targetTime = now + testDateOffset * 60 * 1000; // Convert minutes to milliseconds
		const targetTimestamp = Math.floor(targetTime / 1000); // Convert to Unix timestamp (seconds)
		
		// Find the closest hourly data point
		let closest = hourlyData[0];
		let closestDiff = Math.abs(hourlyData[0].time - targetTimestamp);
		
		for (const hour of hourlyData) {
			const diff = Math.abs(hour.time - targetTimestamp);
			if (diff < closestDiff) {
				closest = hour;
				closestDiff = diff;
			}
		}
		
		return {
			temperature: closest.temperature,
			humidity: closest.humidity,
			dewPoint: closest.dewPoint || dewPoint,
			condition: closest.condition || condition
		};
	})();

	// Reactive temperature display - uses time offset data when time traveling
	$: displayTemp = isCelsius
		? Math.round((timeOffsetData.temperature - 32) * 5 / 9)
		: timeOffsetData.temperature;

	// Keep widget title in sync with the location, its current temp/unit, and its
	// own clock — "Lewiston, ME - 72°F · 3:45 PM". Location leads because that's
	// what tells two weather widgets apart; the reading is tinted by how hot it
	// is (see titleTempColor). The time is that location's local time (widgets in
	// different timezones each show their own), so it stays useful when the
	// widget is collapsed.
	//
	// Goes through `liveTitles`, not `widgets.updateTitle`: this ticks with the
	// weather data / time-travel scrubber, and updateTitle mutates persisted
	// state — one debounced KV write per tick. See
	// planning/kv-write-amplification.md.
	$: if (cityName && displayTemp !== undefined) {
		setLiveTitle(widget.id, [
			{ text: cityName },
			{
				text: ` - ${displayTemp}°${isCelsius ? 'C' : 'F'}`,
				// Colour off °F always, so the tint doesn't shift with the unit toggle
				color: titleTempColor(timeOffsetData.temperature)
			},
			// Muted so the temperature stays the thing the eye lands on
			...(headerTime
				? [{ text: ` · ${headerTime}`, color: 'var(--text-secondary)' }]
				: [])
		]);
	} else {
		// No reading yet (still loading, or the location was cleared). Show a
		// neutral title rather than falling through to widget.title, which on
		// dashboards saved by an older build is a frozen temperature.
		setLiveTitle(widget.id, 'Weather');
	}

	// High/Low for next 24 hours
	$: tempHighLow = (() => {
		if (next24HoursData.length === 0) return null;
		const temps = next24HoursData.map(h => h.temperature);
		const highF = Math.max(...temps);
		const lowF = Math.min(...temps);
		return {
			high: isCelsius ? Math.round((highF - 32) * 5 / 9) : highF,
			low: isCelsius ? Math.round((lowF - 32) * 5 / 9) : lowF
		};
	})();

	// Limit forecast days based on container width
	$: maxForecastDays = containerWidth < 400 ? 5 : 9;
	$: visibleForecast = dailyForecast.slice(0, maxForecastDays);

	// Measured width of the forecast graph area. The SVG is built in pixel
	// space at this exact width (viewBox matches rendered size 1:1) so dots
	// stay round and stroke widths stay uniform at every widget width/zoom.
	// Measured via the component ResizeObserver (updateEarthSize) — Svelte's
	// bind:clientWidth iframe technique misses resizes after the first load.
	let forecastGraphWidth = 0;
	let forecastGraphEl: HTMLDivElement | null = null;
	let resizeObserver: ResizeObserver | null = null;
	const FORECAST_GRAPH_HEIGHT = 120;

	// The forecast section mounts only after weather data arrives, well after
	// the observer starts — measure and start observing it when it appears.
	// (Observing an already-observed target is a spec'd no-op, so this is safe
	// to re-run.)
	$: if (browser && forecastGraphEl) {
		forecastGraphWidth = forecastGraphEl.clientWidth;
		resizeObserver?.observe(forecastGraphEl);
	}

	// Forecast graph data: SVG paths + per-day display values
	$: forecastGraph = (() => {
		if (visibleForecast.length === 0) return { highPath: '', lowPath: '', highPoints: [] as {x: number, y: number, temp: number, tempF: number}[], lowPoints: [] as {x: number, y: number, temp: number, tempF: number}[], areaPath: '', min: 0, max: 100, range: 100, maxF: 100, minF: 0, dayRects: [] as {x: number, xDay: number, wDay: number, colW: number}[], svgW: 600, svgH: FORECAST_GRAPH_HEIGHT, ticks: [] as {temp: number, y: number, pct: number}[] };
		const highs = visibleForecast.map(d => isCelsius ? Math.round((d.tempMax - 32) * 5/9) : d.tempMax);
		const lows = visibleForecast.map(d => isCelsius ? Math.round((d.tempMin - 32) * 5/9) : d.tempMin);
		const allTemps = [...highs, ...lows];
		const globalMax = Math.max(...allTemps);
		const globalMin = Math.min(...allTemps);
		const n = visibleForecast.length;
		const svgW = forecastGraphWidth || 600;
		const svgH = FORECAST_GRAPH_HEIGHT;
		const padTop = 24;
		const padBot = 24;
		const graphH = svgH - padTop - padBot;
		const colW = svgW / n;

		// Use actual data range with small padding for Y-axis
		const tickRange = globalMax - globalMin || 1;
		const yPadding = tickRange * 0.1;
		const yMin = globalMin - yPadding;
		const yMax = globalMax + yPadding;
		const yRange = yMax - yMin || 1;

		function toY(temp: number) {
			return padTop + (1 - (temp - yMin) / yRange) * graphH;
		}

		// Only 2-3 ticks: high, low, and optionally a midpoint
		const ticks: {temp: number, y: number, pct: number}[] = [
			{ temp: globalMax, y: toY(globalMax), pct: toY(globalMax) / svgH * 100 },
			...(tickRange >= 10 ? [{ temp: Math.round((globalMax + globalMin) / 2), y: toY(Math.round((globalMax + globalMin) / 2)), pct: toY(Math.round((globalMax + globalMin) / 2)) / svgH * 100 }] : []),
			{ temp: globalMin, y: toY(globalMin), pct: toY(globalMin) / svgH * 100 }
		];

		const highPoints = highs.map((t, i) => ({ x: colW * (i + 0.5), y: toY(t), temp: t, tempF: visibleForecast[i].tempMax }));
		const lowPoints = lows.map((t, i) => ({ x: colW * (i + 0.5), y: toY(t), temp: t, tempF: visibleForecast[i].tempMin }));

		// Daytime rects: sunrise-to-sunset as lighter areas
		const dayRects = visibleForecast.map((day, i) => {
			const sr = new Date(day.sunrise).getHours() + new Date(day.sunrise).getMinutes() / 60;
			const ss = new Date(day.sunset).getHours() + new Date(day.sunset).getMinutes() / 60;
			return {
				x: colW * i,
				xDay: colW * i + (sr / 24) * colW,
				wDay: ((ss - sr) / 24) * colW,
				colW
			};
		});

		function toPath(pts: {x: number, y: number}[]) {
			if (pts.length < 2) return '';
			const segs = pts.map((p, i) => {
				if (i === 0) return `M ${p.x} ${p.y}`;
				const prev = pts[i - 1];
				const cx = (prev.x + p.x) / 2;
				return `C ${cx} ${prev.y}, ${cx} ${p.y}, ${p.x} ${p.y}`;
			});
			return segs.join(' ');
		}

		const highPath = toPath(highPoints);
		const lowPath = toPath(lowPoints);

		// Area between high and low lines
		const areaPath = highPath + ` L ${lowPoints[lowPoints.length - 1].x} ${lowPoints[lowPoints.length - 1].y} ` + 
			toPath([...lowPoints].reverse()).replace('M', 'L') + ' Z';

		const highsF = visibleForecast.map(d => d.tempMax);
		const lowsF = visibleForecast.map(d => d.tempMin);
		const maxF = Math.max(...highsF);
		const minF = Math.min(...lowsF);

		return { highPath, lowPath, highPoints, lowPoints, areaPath, min: globalMin, max: globalMax, range: tickRange, maxF, minF, dayRects, svgW, svgH, ticks };
	})();

	// Reactive humidity display - uses time offset data when time traveling
	$: displayHumidity = timeOffsetData.humidity;

	// First-time setup flow (widget was just added via the widget picker):
	// the settings modal opens right away; when it closes we scroll the new
	// widget into view and flash it so the user knows where it landed.
	let isFirstTimeSetup = false;
	let setupSettingsWereOpen = false;

	const unsubSetupWatch = weatherSettings.subscribe((state) => {
		if (!isFirstTimeSetup) return;
		if (state.isOpen && state.widgetId === widget.id) {
			setupSettingsWereOpen = true;
		} else if (!state.isOpen && setupSettingsWereOpen) {
			// Settings modal just closed for the newly added widget.
			// Delay the reveal: at this moment the modal is still mounted with
			// body scroll locked (overflow: hidden), which cancels smooth
			// scrolling. Wait for it to unmount and restore scrolling first.
			isFirstTimeSetup = false;
			setupSettingsWereOpen = false;
			revealWidget(widget.id, 350);
		}
	});

	// Settings handlers
	export function openSettings() {
		weatherSettings.open(
			widget.id,
			widget.config?.location || null,
			widget.config?.temperatureUnit,
			handleSettingsSave
		);
	}

	function handleSettingsSave(location: { lat: number; lon: number } | null, temperatureUnit?: 'celsius' | 'fahrenheit') {
		// Prepare config update
		const configUpdate: Record<string, unknown> = {};
		
		if (location) {
			configUpdate.location = location;
		} else {
			// Explicitly clear location
			configUpdate.location = undefined;
		}
		
		// Update temperature unit (or clear it to use global)
		configUpdate.temperatureUnit = temperatureUnit;
		
		// Apply config update
		widgets.updateWidgetConfig(widget.id, configUpdate);
		
		// Update temperature display
		if (temperatureUnit) {
			isCelsius = temperatureUnit === 'celsius';
		} else {
			// Fall back to global
			const savedUnit = localStorage.getItem(GLOBAL_UNIT_PREFERENCE_KEY);
			if (savedUnit !== null) {
				isCelsius = savedUnit === 'celsius';
			}
		}
		
		// Reload weather with appropriate location
		localStorage.removeItem(WEATHER_CACHE_KEY);
		hasLocationData = false;
		if (location) {
			fetchWeatherFromAPI(location.lat, location.lon);
		} else {
			loadWeatherData();
		}
	}

	// Load weather data from cache or API
	async function loadWeatherData() {
		if (!browser) return;

		// Track the location we're loading for (to detect hydration changes)
		lastWidgetLocationKey = getLocationKey(widget.config?.location);
		hasInitiallyLoaded = true;

		// Priority 1: Check widget-specific location
		if (widget.config?.location) {
			await fetchWeatherFromAPI(widget.config.location.lat, widget.config.location.lon);
			return;
		}

		// Priority 2: A saved global location — render it instantly (no wait, no
		// prompt), then silently refresh to a live fix *only* if permission is
		// already granted (never triggers a prompt on reload).
		const saved = getSavedLocation();
		if (saved) {
			await fetchWeatherFromAPI(saved.lat, saved.lon);
			void refreshLiveLocationSilently();
			return;
		}

		// Nothing saved yet. Don't auto-prompt — that's what nags on every load.
		// Use a live fix only if we already have permission; otherwise show the
		// default and let the user grant location deliberately (Settings).
		await fetchWeatherData();
	}

	/**
	 * Refresh to a live location without ever prompting. Only does anything when
	 * permission is already granted; a meaningful move re-saves + re-fetches via
	 * the `location-changed` handler, and the move-threshold guard keeps a
	 * jittery fix from rewriting state on every load.
	 */
	async function refreshLiveLocationSilently() {
		const pos = await getPositionIfGranted();
		if (pos) saveResolvedCoords(pos.coords.latitude, pos.coords.longitude);
	}

	async function fetchWeatherData() {
		try {
			const pos = await getPositionIfGranted();
			if (pos) {
				saveResolvedCoords(pos.coords.latitude, pos.coords.longitude);
				await fetchWeatherFromAPI(pos.coords.latitude, pos.coords.longitude);
			} else {
				// No saved location and no silent fix available — show the default
				// (Lewiston, ME) rather than prompting on load.
				await fetchWeatherFromAPI(44.1004, -70.2148);
			}
		} catch (error) {
			console.error('Error fetching weather:', error);
		}
	}

	// A slow answer for a location picked earlier must not replace the newer one
	const startWeatherRequest = latestOnly();

	async function fetchWeatherFromAPI(lat?: number, lon?: number) {
		const isLatest = startWeatherRequest();
		try {
			const url = lat && lon 
				? `/api/weather?lat=${lat}&lon=${lon}`
				: '/api/weather';
			
			// Add a 15-second client-side timeout to prevent hanging forever
			const controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 15000);
			
			const response = await fetch(url, { signal: controller.signal });
			clearTimeout(timeout);
			
			if (!response.ok) {
				const errorText = await response.text();
				console.error('Weather API error:', errorText);
				throw new Error(`Failed to fetch weather: ${response.status}`);
			}

			const data: WeatherData = await response.json();
			if (!isLatest()) return;

			// Save to localStorage
			localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(data));
			
			// Apply the data
			applyWeatherData(data);
		} catch (error) {
			console.error('Error fetching weather from API:', error);
			if (!isLatest()) return;

			// If we don't have data yet, try to use stale cache as absolute fallback
			if (!hasLocationData) {
				const staleCache = localStorage.getItem(WEATHER_CACHE_KEY);
				if (staleCache) {
					try {
						const data: WeatherData = JSON.parse(staleCache);
						applyWeatherData(data);
						console.warn('Using stale weather cache as fallback');
					} catch {
						// Cache is corrupt, nothing we can do
					}
				}
			}
		}
	}

	// Handle location changed event from settings
	function handleLocationChanged(event: CustomEvent) {
		// A widget with its own configured city owns its location — the global
		// location never overrides it. (Without this guard a silent GPS refresh
		// broadcasts onto every widget and they all snap to the current fix.)
		if (widget.config?.location) return;

		const location = event.detail;
		if (location && location.lat && location.lon) {
			// Clear cache and reload with new location
			localStorage.removeItem(WEATHER_CACHE_KEY);
			hasLocationData = false;
			fetchWeatherFromAPI(location.lat, location.lon);
		}
	}

	// Handle location cleared event from settings
	function handleLocationCleared() {
		// Clear cache and use browser location
		localStorage.removeItem(WEATHER_CACHE_KEY);
		hasLocationData = false;
		fetchWeatherData();
	}

	function applyWeatherData(data: WeatherData) {
		temperature = data.temperature;
		humidity = data.humidity;
		dewPoint = data.dewPoint || 0;
		pressure = data.pressure || 1013.25;
		pressureTrend = data.pressureTrend || { direction: 'steady', change: 0 };
		windSpeed = data.windSpeed || 0;
		windDirection = data.windDirection || 0;
		windGust = data.windGust || 0;
		// When the server's place-name lookup fails it answers "Unknown Location"; the
		// location the user picked already has a name, so show that instead.
		const pickedName = widget.config?.location?.displayName || widget.config?.location?.name;
		location = data.location === 'Unknown Location' && pickedName ? pickedName : data.location;
		alerts = data.alerts || [];
		description = data.description || '';
		hourlyData = data.hourly || [];
		dailyForecast = (data as WeatherData & { dailyForecast?: DailyForecast[] }).dailyForecast || [];
		
		// Sun data from sunrise-sunset.org API
		sunrise = data.sunrise || 0;
		sunset = data.sunset || 0;
		
		// Moon data from astronomical calculations
		moonrise = data.moonrise || 0;
		moonset = data.moonset || 0;
		
		timezone = data.timezone || '';
		timezoneOffset = data.timezoneOffset || 0;
		
		// Save timezone to widget config for immediate time display on future loads
		if (widget.config?.location && (data.timezone || data.timezoneOffset)) {
			const updatedLocation = {
				...widget.config.location,
				timezone: data.timezone || widget.config.location.timezone,
				timezoneOffset: data.timezoneOffset ?? widget.config.location.timezoneOffset
			};
			widgets.updateWidgetConfig(widget.id, { location: updatedLocation });
		}
		
		// Mark that we have location data
		hasLocationData = true;
		
		// Update city name for widget title
		if (location) {
			cityName = location.split(',')[0].trim(); // Get just the city name
		}
		
		// Store raw condition for weather animations
		const rawCondition = data.condition.toLowerCase();
		weatherCondition = rawCondition;
		
		// Map weather conditions to our display conditions
		if (rawCondition.includes('clear')) {
			condition = 'sunny';
		} else if (rawCondition.includes('cloud')) {
			condition = 'partly-cloudy';
		} else if (rawCondition.includes('rain')) {
			condition = 'rainy';
		} else {
			condition = 'partly-cloudy';
		}
	}

	// Helper function to generate SVG path from data points
	function generateGraphPath(
		data: number[],
		width: number,
		height: number,
		padding = 0
	): string {
		if (data.length === 0) return '';

		// Find min and max values for scaling
		const minValue = Math.min(...data);
		const maxValue = Math.max(...data);
		const valueRange = maxValue - minValue || 10; // Avoid division by zero

		// Generate path points - simple line connecting all points
		const points = data.map((value, index) => {
			const x = padding + (index / (data.length - 1)) * (width - 2 * padding);
			const normalizedValue = (value - minValue) / valueRange;
			const y = height - padding - normalizedValue * (height - 2 * padding);
			return `${x},${y}`;
		});

		// Create simple polyline path
		return `M ${points.join(' L ')}`;
	}

	// Filter hourly data to only the next 24 hours from now
	$: next24HoursData = (() => {
		const nowTimestamp = Math.floor(Date.now() / 1000);
		return hourlyData.filter(h => h.time >= nowTimestamp && h.time <= nowTimestamp + 24 * 3600);
	})();

	// Generate SVG path for temperature graph (scales with earth size)
	$: temperaturePath = next24HoursData.length > 0
		? generateGraphPath(next24HoursData.map(h => h.temperature), earthSize, 80)
		: '';

	// Where the 24h high and low sit on the graph, in SVG coordinates. Mirrors
	// generateGraphPath (width = earthSize, height 80) plus the 10px translate
	// the line is drawn with, so labels land on the line's own peak and trough.
	$: graphExtremes = (() => {
		const temps = next24HoursData.map((h) => h.temperature);
		if (temps.length < 2 || !tempHighLow) return null;
		const minV = Math.min(...temps);
		const maxV = Math.max(...temps);
		const range = maxV - minV || 10;
		const at = (idx: number) => ({
			x: (idx / (temps.length - 1)) * earthSize,
			y: 10 + 80 - ((temps[idx] - minV) / range) * 80
		});
		return {
			high: { ...at(temps.indexOf(maxV)), text: `H ${tempHighLow.high}°` },
			low: { ...at(temps.indexOf(minV)), text: `L ${tempHighLow.low}°` },
			flat: maxV === minV
		};
	})();

	// Where the high/low labels end up. Each goes on the best free spot near its
	// point — the low prefers straight below, the high straight above — measured
	// against the location text, the temperature and the info row, so a label
	// never lands on any of them. The graph SVG shares a box with those, which
	// is how their rects convert into its coordinates.
	let graphSvg: SVGSVGElement | undefined;
	let extremeLabels: { high?: { x: number; y: number }; low?: { x: number; y: number } } = {};

	async function placeExtremes() {
		await tick();
		const extremes = graphExtremes;
		if (!graphSvg || !extremes) {
			extremeLabels = {};
			return;
		}
		const svgRect = graphSvg.getBoundingClientRect();
		const k = svgRect.width / earthSize || 1;
		const root = graphSvg.parentElement;
		if (!root) return;

		// Text rects hug the glyphs (a Range), not the full-width block around them
		const obstacles: Box[] = [];
		for (const el of root.querySelectorAll('.location, .condition-text, .temperature, .info-item')) {
			const range = document.createRange();
			range.selectNodeContents(el);
			const r = range.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			obstacles.push({ x: (r.left - svgRect.left) / k, y: (r.top - svgRect.top) / k, w: r.width / k, h: r.height / k });
		}

		const line = next24HoursData.length > 1 ? graphLinePoints() : [];
		const bounds = { cx: earthSize / 2, cy: 50, r: earthSize / 2 - 2 };
		const next: typeof extremeLabels = {};

		const measure = (cls: string) => {
			const bb = (graphSvg?.querySelector(`.graph-extreme.${cls}`) as SVGTextElement | null)?.getBBox();
			return bb ? { w: bb.width, h: bb.height } : null;
		};

		const hiSize = measure('high');
		if (hiSize) {
			next.high = placeLabel({ point: extremes.high, size: hiSize, prefer: -Math.PI / 2, obstacles, bounds, line });
			obstacles.push({ x: next.high.x - hiSize.w / 2, y: next.high.y - hiSize.h / 2, w: hiSize.w, h: hiSize.h });
		}
		const loSize = extremes.flat ? null : measure('low');
		if (loSize) {
			next.low = placeLabel({ point: extremes.low, size: loSize, prefer: Math.PI / 2, obstacles, bounds, line });
		}
		extremeLabels = next;
	}

	// The drawn line, sampled, so labels can avoid sitting on it
	function graphLinePoints() {
		const temps = next24HoursData.map((h) => h.temperature);
		const minV = Math.min(...temps);
		const range = Math.max(...temps) - minV || 10;
		return temps.map((t, i) => ({
			x: (i / (temps.length - 1)) * earthSize,
			y: 10 + 80 - ((t - minV) / range) * 80
		}));
	}

	// Re-place whenever anything a label could collide with changes
	$: if (graphSvg && graphExtremes) {
		void [displayTemp, description, location, earthSize];
		placeExtremes();
	}

	function getTemperatureColor(temp: number): string {
		// 32°F or lower = white
		if (temp <= 32) return '#ffffff';
		// 32-77°F = white to blue gradient
		if (temp < 77) {
			const ratio = (temp - 32) / (77 - 32);
			return interpolateColor('#ffffff', '#3b82f6', ratio);
		}
		// 77-80°F = blue to orange gradient
		if (temp < 80) {
			const ratio = (temp - 77) / (80 - 77);
			return interpolateColor('#3b82f6', '#f97316', ratio);
		}
		// 80-100°F = orange to red gradient
		if (temp < 100) {
			const ratio = (temp - 80) / (100 - 80);
			return interpolateColor('#f97316', '#ef4444', ratio);
		}
		// 100°F+ = red
		return '#ef4444';
	}

	// Header-title tint: plain theme text colour when it's cool, ramping to red as
	// it gets hot (white → red in dark mode, since --text-primary is near-white).
	// Kept deliberately separate from getTemperatureColor(), whose white→blue→
	// orange→red scale is tuned for the graphs, not for legible small caps text.
	const TITLE_TINT_START_F = 50; // below this, no tint at all
	const TITLE_TINT_FULL_F = 105; // at/above this, full red
	const TITLE_TINT_CURVE = 1.5; // >1 keeps mild temps close to plain text

	function titleTempColor(tempF: number): string {
		const span = TITLE_TINT_FULL_F - TITLE_TINT_START_F;
		const linear = Math.min(1, Math.max(0, (tempF - TITLE_TINT_START_F) / span));
		// Rounded to whole percent so the colour string is stable between ticks
		const heat = Math.round(Math.pow(linear, TITLE_TINT_CURVE) * 100);
		return `color-mix(in oklab, var(--text-primary) ${100 - heat}%, var(--temp-hot) ${heat}%)`;
	}

	function interpolateColor(color1: string, color2: string, ratio: number): string {
		const hex = (c: string) => parseInt(c.slice(1), 16);
		const r1 = (hex(color1) >> 16) & 255;
		const g1 = (hex(color1) >> 8) & 255;
		const b1 = hex(color1) & 255;
		const r2 = (hex(color2) >> 16) & 255;
		const g2 = (hex(color2) >> 8) & 255;
		const b2 = hex(color2) & 255;
		
		const r = Math.round(r1 + (r2 - r1) * ratio);
		const g = Math.round(g1 + (g2 - g1) * ratio);
		const b = Math.round(b1 + (b2 - b1) * ratio);
		
		return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
	}

	// Update earth size based on available container width
	function updateEarthSize() {
		if (!browser || !containerElement) return;
		
		// Get the available width of the parent container
		// Side by side, the globe gets its half of the width.
		const availableWidth = sideBySide ? containerElement.clientWidth / 2 : containerElement.clientWidth;
		containerWidth = availableWidth;
		
		// Calculate optimal earth size
		// We want: earthSize + 2*padding = availableWidth
		// padding should be approximately 28% of earthSize for proper sun/moon visibility
		// So: earthSize + 2*(0.28*earthSize) = availableWidth
		// earthSize * 1.56 = availableWidth
		// earthSize = availableWidth / 1.56
		
		const calculatedEarthSize = Math.floor(availableWidth / 1.56);
		
		// Set minimum and maximum earth sizes for usability
		const minEarthSize = 200; // Minimum for readability
		const maxEarthSize = 500; // Maximum for aesthetics
		
		earthSize = Math.max(minEarthSize, Math.min(maxEarthSize, calculatedEarthSize));
		padding = Math.floor(earthSize * 0.28); // 28% padding

		// Re-measure the forecast graph so its SVG stays 1:1 with rendered pixels
		if (forecastGraphEl) {
			forecastGraphWidth = forecastGraphEl.clientWidth;
		}
	}

	// Calculate loading animation positions using the same logic as real positions
	function updateLoadingPositions() {
		const secondsSinceMidnight = loadingAnimationTime;
		
		// Calculate sun position for loading animation
		loadingSunPosition = getLoadingSunPosition(secondsSinceMidnight);
		
		// Calculate moon position for loading animation
		const moonData = getLoadingMoonPosition(secondsSinceMidnight);
		loadingMoonPosition = { x: moonData.x, y: moonData.y };
		loadingMoonScale = moonData.scale;
		
		// Determine day/night for text color
		const displayHour = Math.floor(secondsSinceMidnight / 3600);
		loadingIsNight = displayHour < 6 || displayHour >= 18;

		// The loading animation is a full clear-sky day cycle — run it through
		// the same sky engine so it sweeps night → dawn → noon → dusk
		const elev = solarElevation(secondsSinceMidnight, LOADING_SUNRISE, LOADING_SUNSET);
		const toPct = (p: number) => ((p - padding) / Math.max(earthSize, 1)) * 100;
		loadingEarthGradient = buildSky(
			elev,
			'clear',
			toPct(loadingSunPosition.x),
			toPct(loadingSunPosition.y),
			toPct(loadingMoonPosition.x),
			toPct(loadingMoonPosition.y)
		).background;
	}

	// Sun position calculation for loading animation (uses fixed Giza data)
	function getLoadingSunPosition(secondsSinceMidnight: number) {
		const sunriseTime = LOADING_SUNRISE;
		const sunsetTime = LOADING_SUNSET;
		
		const earthRadius = earthSize / 2;
		const sunRadius = earthSize * 0.09375;
		
		let angle;
		let orbitRadius;
		
		if (secondsSinceMidnight >= sunriseTime && secondsSinceMidnight <= sunsetTime) {
			// Sun is visible - daylight hours
			const dayDuration = sunsetTime - sunriseTime;
			const dayProgress = (secondsSinceMidnight - sunriseTime) / dayDuration;
			
			angle = Math.PI + (dayProgress * Math.PI);
			
			const elevationProgress = Math.sin(dayProgress * Math.PI);
			const minOrbitRadius = earthRadius + (sunRadius * 0.1);
			const maxOrbitRadius = earthRadius + sunRadius;
			orbitRadius = minOrbitRadius + (elevationProgress * (maxOrbitRadius - minOrbitRadius));
		} else {
			// Sun is hidden - nighttime hours
			const nightOrbitRadius = earthRadius - (sunRadius * 1.5);
			orbitRadius = nightOrbitRadius;
			
			const nightDuration = (86400 - sunsetTime) + sunriseTime;
			
			if (secondsSinceMidnight > sunsetTime) {
				const timeSinceSunset = secondsSinceMidnight - sunsetTime;
				const nightProgress = timeSinceSunset / nightDuration;
				angle = 0 + (nightProgress * Math.PI);
			} else {
				const timeBeforeSunrise = sunriseTime - secondsSinceMidnight;
				const nightProgress = 1 - (timeBeforeSunrise / nightDuration);
				angle = 0 + (nightProgress * Math.PI);
			}
		}
		
		const x = padding + (earthSize / 2) + Math.cos(angle) * orbitRadius;
		const y = padding + (earthSize / 2) + Math.sin(angle) * orbitRadius;
		
		return { x, y };
	}

	// Moon position calculation for loading animation (uses fixed Giza data)
	function getLoadingMoonPosition(secondsSinceMidnight: number): { x: number; y: number; scale: number } {
		const moonriseTime = LOADING_MOONRISE;
		const moonsetTime = LOADING_MOONSET;
		
		const earthRadius = earthSize / 2;
		const moonRadius = earthSize * 0.09375;
		
		const visibleOrbitRadius = earthRadius + moonRadius;
		const hiddenOrbitRadius = earthRadius + (moonRadius * 0.5);
		
		const horizonScaleDuration = 30 * 60;
		const maxScale = 1.9;
		const normalScale = 1.0;
		const hiddenScale = 0.7;
		let scale = normalScale;
		
		let angle;
		let orbitRadius;
		
		// Moon rises before it sets (same day case for this data)
		if (secondsSinceMidnight >= moonriseTime && secondsSinceMidnight <= moonsetTime) {
			// Moon is visible
			const visibleDuration = moonsetTime - moonriseTime;
			const visibleProgress = (secondsSinceMidnight - moonriseTime) / visibleDuration;
			
			angle = -Math.PI/2 + (visibleProgress * Math.PI);
			orbitRadius = visibleOrbitRadius;
			
			const timeSinceRise = secondsSinceMidnight - moonriseTime;
			const timeBeforeSet = moonsetTime - secondsSinceMidnight;
			
			if (timeSinceRise <= horizonScaleDuration) {
				const scaleProgress = timeSinceRise / horizonScaleDuration;
				scale = maxScale - (scaleProgress * (maxScale - normalScale));
			} else if (timeBeforeSet <= horizonScaleDuration) {
				const scaleProgress = timeBeforeSet / horizonScaleDuration;
				scale = maxScale - (scaleProgress * (maxScale - normalScale));
			}
		} else {
			// Moon is hidden
			const hiddenDuration = (86400 - moonsetTime) + moonriseTime;
			let hiddenProgress;
			if (secondsSinceMidnight > moonsetTime) {
				hiddenProgress = (secondsSinceMidnight - moonsetTime) / hiddenDuration;
			} else {
				hiddenProgress = ((86400 - moonsetTime) + secondsSinceMidnight) / hiddenDuration;
			}
			
			angle = Math.PI/2 + (hiddenProgress * Math.PI);
			orbitRadius = hiddenOrbitRadius;
			scale = hiddenScale;
		}
		
		const x = padding + (earthSize / 2) + Math.cos(angle) * orbitRadius;
		const y = padding + (earthSize / 2) + Math.sin(angle) * orbitRadius;
		
		return { x, y, scale };
	}

	/**
	 * Compact clock for the widget header (no seconds, no leading zero), in the
	 * widget's own timezone — same chain as the body clock: IANA zone, then a
	 * raw offset, then browser local.
	 *
	 * Derived rather than assigned inside `computeCurrentTime` alongside
	 * `currentTime`. That version was set on the first render and then never
	 * again: Svelte decides which reactive blocks to re-run from the identifiers
	 * a block mentions, and an assignment buried inside a called function isn't
	 * one of them — so the title block never learned the clock had moved and the
	 * header sat frozen at whatever minute the widget loaded on. Every input is
	 * named in the reactive statement below, so it can't happen again.
	 */
	function formatHeaderTime(
		nowMs: number,
		offsetMinutes: number,
		tz: string,
		tzOffsetSeconds: number,
		hasLocation: boolean
	): string {
		const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true };
		const adjusted = new Date(nowMs + offsetMinutes * 60 * 1000);

		if (tz) {
			try {
				return adjusted.toLocaleTimeString('en-US', { ...opts, timeZone: tz });
			} catch {
				// invalid timezone string — fall through to the offset path
			}
		}

		if (tzOffsetSeconds !== 0 || hasLocation) {
			const utc = nowMs + new Date(nowMs).getTimezoneOffset() * 60 * 1000;
			return new Date(utc + tzOffsetSeconds * 1000 + offsetMinutes * 60 * 1000)
				.toLocaleTimeString('en-US', opts);
		}

		return adjusted.toLocaleTimeString('en-US', opts);
	}

	$: headerTime = formatHeaderTime(
		currentTimestamp,
		testDateOffset,
		timezone,
		timezoneOffset,
		hasLocationData
	);

	// Function to compute current time based on widget's timezone
	function computeCurrentTime() {
		const now = new Date();
		
		// Apply time travel offset
		const adjustedTime = new Date(now.getTime() + testDateOffset * 60 * 1000);
		
		// Use the location's IANA timezone if available, otherwise fall back to offset calculation
		if (timezone) {
			// Use Intl API with the location's timezone for accurate local time
			try {
				currentTime = adjustedTime.toLocaleTimeString('en-US', { 
					hour: '2-digit', 
					minute: '2-digit', 
					...(hasLocationData ? {} : { second: '2-digit' }),
					hour12: true,
					timeZone: timezone
				});
				
				// Format date with the location's timezone
				const year = adjustedTime.toLocaleString('en-US', { year: 'numeric', timeZone: timezone });
				const month = adjustedTime.toLocaleString('en-US', { month: 'long', timeZone: timezone });
				const day = adjustedTime.toLocaleString('en-US', { day: 'numeric', timeZone: timezone });
				const weekday = adjustedTime.toLocaleString('en-US', { weekday: 'long', timeZone: timezone });
				currentDate = `${year} ${month} ${day} (${weekday})`;
				return;
			} catch (_e) {
				// Fall back to offset calculation if timezone string is invalid
				console.warn('Invalid timezone string, falling back to offset:', timezone);
			}
		}
		
		// Fall back to manual offset calculation if timezone string not available
		if (timezoneOffset !== 0 || hasLocationData) {
			// Apply location's timezone offset
			const utcTime = now.getTime() + (now.getTimezoneOffset() * 60 * 1000);
			const locationTime = utcTime + (timezoneOffset * 1000) + (testDateOffset * 60 * 1000);
			const displayDate = new Date(locationTime);
			
			currentTime = displayDate.toLocaleTimeString('en-US', { 
				hour: '2-digit', 
				minute: '2-digit', 
				...(hasLocationData ? {} : { second: '2-digit' }),
				hour12: true 
			});
			
			const year = displayDate.getFullYear();
			const month = displayDate.toLocaleString('en-US', { month: 'long' });
			const day = displayDate.getDate();
			const weekday = displayDate.toLocaleString('en-US', { weekday: 'long' });
			currentDate = `${year} ${month} ${day} (${weekday})`;
		} else {
			// No location data yet - show local time with seconds
			currentTime = adjustedTime.toLocaleTimeString('en-US', { 
				hour: '2-digit', 
				minute: '2-digit', 
				second: '2-digit',
				hour12: true 
			});
			
			const year = adjustedTime.getFullYear();
			const month = adjustedTime.toLocaleString('en-US', { month: 'long' });
			const day = adjustedTime.getDate();
			const weekday = adjustedTime.toLocaleString('en-US', { weekday: 'long' });
			currentDate = `${year} ${month} ${day} (${weekday})`;
		}
	}

	// Reactive statement to update time when dependencies change
	$: if (browser) {
		// This will re-run whenever currentTimestamp, timezone, timezoneOffset, hasLocationData, or testDateOffset changes
		currentTimestamp; // Trigger on timestamp update
		timezone; // Trigger when timezone changes
		timezoneOffset; // Trigger when offset changes
		hasLocationData; // Trigger when location data arrives
		testDateOffset; // Trigger when time travel offset changes
		computeCurrentTime();
	}

	// Update time every second
	onMount(() => {
		// Set initial earth size after a brief delay to ensure container is rendered
		setTimeout(updateEarthSize, 0);

		// Use ResizeObserver to watch for container size changes
		resizeObserver = new ResizeObserver(() => {
			updateEarthSize();
		});

		if (containerElement) {
			resizeObserver.observe(containerElement);
		}
		if (forecastGraphEl) {
			resizeObserver.observe(forecastGraphEl);
		}
		
		// Listen for window resize as fallback
		const handleResize = () => {
			updateEarthSize();
		};
		window.addEventListener('resize', handleResize);
		
		// Listen for location changes from settings
		window.addEventListener('location-changed', handleLocationChanged as EventListener);
		window.addEventListener('location-cleared', handleLocationCleared);
		
		// Follow the shared clock every second to trigger the reactive time computation
		const unsubClock = clockSecond.subscribe((ms) => {
			currentTimestamp = ms;
		});
		
		// Loading animation - accelerated day cycle (full day in ~40 seconds)
		// Start at 05:23 AM as specified
		loadingAnimationTime = 5 * 3600 + 23 * 60; // 05:23 AM in seconds
		const loadingInterval = setInterval(() => {
			if (!hasLocationData) {
				// Advance time by ~36 minutes per frame at 60fps = full day in ~40 seconds
				loadingAnimationTime = (loadingAnimationTime + 360) % 86400; // 360 seconds = 6 minutes real time per frame
				updateLoadingPositions();
			}
		}, 50); // 20fps for smooth animation
		
		// Initial loading position calculation
		updateLoadingPositions();
		
		// Initial time computation
		computeCurrentTime();
		
		// Load weather data
		loadWeatherData();
		
		// Refresh weather data every 10 minutes (matches server-side cache TTL)
		// Server caches: weather=10min, astronomical=daily, location=24h
		const weatherInterval = setInterval(() => {
			loadWeatherData();
		}, CACHE_DURATION);

		// Newly added via the widget picker? Open settings for initial setup.
		// Small delay lets the picker modal close and the widget render first.
		if (get(pendingSetupWidgetId) === widget.id) {
			pendingSetupWidgetId.set(null);
			isFirstTimeSetup = true;
			setTimeout(() => openSettings(), 150);
		}

		return () => {
			unsubClock();
			clearInterval(loadingInterval);
			clearInterval(weatherInterval);
			window.removeEventListener('resize', handleResize);
			window.removeEventListener('location-changed', handleLocationChanged as EventListener);
			window.removeEventListener('location-cleared', handleLocationCleared);
			resizeObserver?.disconnect();
			unsubSetupWatch();
			clearWidgetAlert(widget.id); // don't leave a tint behind on a deleted widget
		};
	});

	// Get sun/moon position based on time (0-1, where 0.5 is noon)
	$: {
		const now = new Date();
		const hours = now.getHours() + now.getMinutes() / 60;
		
		// Determine if it's day or night
		if (hours >= 6 && hours < 18) {
			condition = temperature > 80 ? 'sunny' : 'partly-cloudy';
		} else {
			condition = 'night';
		}
	}

	// Helper to get seconds since midnight in the widget's location timezone
	function getSecondsSinceMidnightInLocationTime(date: Date): number {
		if (timezone) {
			// Use Intl API with the location's timezone
			try {
				const hours = parseInt(date.toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: timezone }));
				const minutes = parseInt(date.toLocaleString('en-US', { minute: 'numeric', timeZone: timezone }));
				const seconds = parseInt(date.toLocaleString('en-US', { second: 'numeric', timeZone: timezone }));
				return hours * 3600 + minutes * 60 + seconds;
			} catch (_e) {
				// Fall through to offset calculation
			}
		}
		
		if (timezoneOffset !== 0 || hasLocationData) {
			// Manual offset calculation
			const utcTime = date.getTime() + (date.getTimezoneOffset() * 60 * 1000);
			const locationTime = new Date(utcTime + (timezoneOffset * 1000));
			return locationTime.getHours() * 3600 + locationTime.getMinutes() * 60 + locationTime.getSeconds();
		}
		
		// Fall back to local time
		return date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
	}

	// Helper to convert a Unix timestamp to seconds since midnight in the widget's location timezone
	function unixToSecondsSinceMidnightInLocationTime(unixTimestamp: number): number {
		const date = new Date(unixTimestamp * 1000);
		return getSecondsSinceMidnightInLocationTime(date);
	}

	// Calculate sun position based on sunrise/sunset
	function getSunPosition(testDate: Date) {
		// Convert Unix timestamps to seconds since midnight in location's timezone
		let sunriseTime = 6 * 3600; // Default 6am
		let sunsetTime = 18 * 3600; // Default 6pm
		
		if (sunrise) {
			sunriseTime = unixToSecondsSinceMidnightInLocationTime(sunrise);
		}
		if (sunset) {
			sunsetTime = unixToSecondsSinceMidnightInLocationTime(sunset);
		}
		
		// Get current time in seconds since midnight (in location's timezone)
		const secondsSinceMidnight = getSecondsSinceMidnightInLocationTime(testDate);
		
		// Constants for orbit calculation - use reactive values
		const earthRadius = earthSize / 2;
		const sunRadius = earthSize * 0.09375; // Proportional to earth size (30/320 = 0.09375)
		
		// Calculate the angle based on time
		// In screen coordinates: 0°=right, 90°=down, 180°=left, 270°=up
		// We want: sunrise=left(180°), noon=up(270°), sunset=right(0°), midnight=down(90°)
		let angle;
		let orbitRadius;
		
		if (secondsSinceMidnight >= sunriseTime && secondsSinceMidnight <= sunsetTime) {
			// Sun is visible - daylight hours
			const dayDuration = sunsetTime - sunriseTime;
			const dayProgress = (secondsSinceMidnight - sunriseTime) / dayDuration;
			
			// Progress from sunrise (180°) → noon (270°) → sunset (360°/0°)
			// That's 180° total arc
			angle = Math.PI + (dayProgress * Math.PI); // 180° to 360°
			
			// Orbit radius varies: smaller at horizon, larger at peak
			// Use sine curve for smooth expansion/contraction
			const elevationProgress = Math.sin(dayProgress * Math.PI); // 0 → 1 → 0
			const minOrbitRadius = earthRadius + (sunRadius * 0.1);
			const maxOrbitRadius = earthRadius + sunRadius;
			orbitRadius = minOrbitRadius + (elevationProgress * (maxOrbitRadius - minOrbitRadius));
		} else {
			// Sun is hidden - nighttime hours
			// Use smaller orbit radius to keep sun behind Earth
			const nightOrbitRadius = earthRadius - (sunRadius * 1.5);
			orbitRadius = nightOrbitRadius;
			
			// Calculate total night duration
			const nightDuration = (86400 - sunsetTime) + sunriseTime;
			
			if (secondsSinceMidnight > sunsetTime) {
				// Evening after sunset
				// Progress from sunset (0°) to midnight to sunrise (180°)
				const timeSinceSunset = secondsSinceMidnight - sunsetTime;
				const nightProgress = timeSinceSunset / nightDuration;
				angle = 0 + (nightProgress * Math.PI); // 0° to 180°
			} else {
				// Early morning before sunrise
				// Continue from midnight through to sunrise
				// We're in the second half of the night arc
				const timeBeforeSunrise = sunriseTime - secondsSinceMidnight;
				const nightProgress = 1 - (timeBeforeSunrise / nightDuration);
				angle = 0 + (nightProgress * Math.PI); // Continue 0° to 180°
			}
		}
		
		// Calculate position in pixels from Earth's center (including padding offset)
		const x = padding + (earthSize / 2) + Math.cos(angle) * orbitRadius;
		const y = padding + (earthSize / 2) + Math.sin(angle) * orbitRadius;
		
		return { x, y };
	}

	// Calculate moon position based on moonrise/moonset
	function getMoonPosition(testDate: Date): { x: number; y: number; scale: number } {
		// Get current time in seconds since midnight (in location's timezone)
		const secondsSinceMidnight = getSecondsSinceMidnightInLocationTime(testDate);
		
		// Convert Unix timestamps to seconds since midnight (in location's timezone)
		let moonriseTime = 18 * 3600; // Default 6pm
		let moonsetTime = 6 * 3600; // Default 6am
		
		if (moonrise) {
			moonriseTime = unixToSecondsSinceMidnightInLocationTime(moonrise);
		}
		if (moonset) {
			moonsetTime = unixToSecondsSinceMidnightInLocationTime(moonset);
		}
		
		// Constants for orbit calculation - use reactive values
		const earthRadius = earthSize / 2;
		const moonRadius = earthSize * 0.09375; // Proportional to earth size (30/320 = 0.09375)
		
		// Orbit radii - smaller when hidden, larger when visible
		const visibleOrbitRadius = earthRadius + moonRadius; // 190px - moon visible around Earth
		const hiddenOrbitRadius = earthRadius + (moonRadius * 0.5); // Moon stays ~50% visible behind Earth so phase is always visible
		
		// Calculate moon scale (moon illusion near horizon)
		const horizonScaleDuration = 30 * 60; // 30 minutes in seconds
		const maxScale = 1.9;
		const normalScale = 1.0;
		const hiddenScale = 0.7;
		let scale = normalScale;
		
		let angle;
		let orbitRadius;
		
		// Determine if moon is in its visible arc (rise to set) or hidden arc (set to rise)
		if (moonriseTime < moonsetTime) {
			// Normal case: moon rises before it sets (same day)
			// e.g., rises at 18:00, sets at 23:59
			if (secondsSinceMidnight >= moonriseTime && secondsSinceMidnight <= moonsetTime) {
				// Moon is visible - rises from left, peaks at top, sets at right
				const visibleDuration = moonsetTime - moonriseTime;
				const visibleProgress = (secondsSinceMidnight - moonriseTime) / visibleDuration;
				// Progress from 0 (rise/left) to 0.5 (peak/top) to 1 (set/right)
				// Map to angles: left (270°/-90°) -> top (0°/360°) -> right (90°)
				angle = -Math.PI/2 + (visibleProgress * Math.PI); // -90° to 90° (left to top to right)
				
				// Use larger orbit radius when visible
				orbitRadius = visibleOrbitRadius;
				
				// Calculate scale - large near rise and set
				const timeSinceRise = secondsSinceMidnight - moonriseTime;
				const timeBeforeSet = moonsetTime - secondsSinceMidnight;
				
				if (timeSinceRise <= horizonScaleDuration) {
					// 30 mins after moonrise - scale from max to normal
					const scaleProgress = timeSinceRise / horizonScaleDuration;
					scale = maxScale - (scaleProgress * (maxScale - normalScale));
				} else if (timeBeforeSet <= horizonScaleDuration) {
					// 30 mins before moonset - scale from normal to max
					const scaleProgress = timeBeforeSet / horizonScaleDuration;
					scale = maxScale - (scaleProgress * (maxScale - normalScale));
				}
			} else {
				// Moon is hidden - right to bottom to left on the far side
				const hiddenDuration = (86400 - moonsetTime) + moonriseTime;
				let hiddenProgress;
				if (secondsSinceMidnight > moonsetTime) {
					hiddenProgress = (secondsSinceMidnight - moonsetTime) / hiddenDuration;
				} else {
					hiddenProgress = ((86400 - moonsetTime) + secondsSinceMidnight) / hiddenDuration;
				}
				// Progress from right (90°) -> bottom (180°) -> left (270°)
				angle = Math.PI/2 + (hiddenProgress * Math.PI); // 90° to 270° (right to bottom to left)
				
				// Use smaller orbit radius when hidden
				orbitRadius = hiddenOrbitRadius;
				
				// Moon is smaller when hidden
				scale = hiddenScale;
			}
		} else {
			// Moon rises late and sets early next day (crosses midnight)
			// e.g., rises at 22:00, sets at 08:00
			if (secondsSinceMidnight >= moonriseTime || secondsSinceMidnight <= moonsetTime) {
				// Moon is visible
				const visibleDuration = (86400 - moonriseTime) + moonsetTime;
				let visibleProgress;
				let timeSinceRise, timeBeforeSet;
				
				if (secondsSinceMidnight >= moonriseTime) {
					visibleProgress = (secondsSinceMidnight - moonriseTime) / visibleDuration;
					timeSinceRise = secondsSinceMidnight - moonriseTime;
					timeBeforeSet = (86400 - secondsSinceMidnight) + moonsetTime;
				} else {
					visibleProgress = ((86400 - moonriseTime) + secondsSinceMidnight) / visibleDuration;
					timeSinceRise = (86400 - moonriseTime) + secondsSinceMidnight;
					timeBeforeSet = moonsetTime - secondsSinceMidnight;
				}
				// Map to angles: left (270°/-90°) -> top (0°/360°) -> right (90°)
				angle = -Math.PI/2 + (visibleProgress * Math.PI); // -90° to 90° (left to top to right)
				
				// Use larger orbit radius when visible
				orbitRadius = visibleOrbitRadius;
				
				// Calculate scale - large near rise and set
				if (timeSinceRise <= horizonScaleDuration) {
					// 30 mins after moonrise - scale from max to normal
					const scaleProgress = timeSinceRise / horizonScaleDuration;
					scale = maxScale - (scaleProgress * (maxScale - normalScale));
				} else if (timeBeforeSet <= horizonScaleDuration) {
					// 30 mins before moonset - scale from normal to max
					const scaleProgress = timeBeforeSet / horizonScaleDuration;
					scale = maxScale - (scaleProgress * (maxScale - normalScale));
				}
			} else {
				// Moon is hidden
				const hiddenDuration = moonriseTime - moonsetTime;
				const hiddenProgress = (secondsSinceMidnight - moonsetTime) / hiddenDuration;
				// Progress from right (90°) -> bottom (180°) -> left (270°)
				angle = Math.PI/2 + (hiddenProgress * Math.PI); // 90° to 270° (right to bottom to left)
				
				// Use smaller orbit radius when hidden
				orbitRadius = hiddenOrbitRadius;
				
				// Moon is smaller when hidden
				scale = hiddenScale;
			}
		}
		
		// Rotate all angles by -90° to align 0° with top instead of right
		angle = angle - Math.PI/2;
		
		const x = padding + (earthSize / 2) + Math.cos(angle) * orbitRadius;
		const y = padding + (earthSize / 2) + Math.sin(angle) * orbitRadius;
		
		return { x, y, scale };
	}

	// Calculate Earth's color based on time of day and weather
	function mixWithGray(color: { r: number; g: number; b: number }, factor: number) {
		const avg = (color.r + color.g + color.b) / 3;
		return {
			r: Math.round(color.r * (1 - factor) + avg * factor),
			g: Math.round(color.g * (1 - factor) + avg * factor),
			b: Math.round(color.b * (1 - factor) + avg * factor)
		};
	}
	
	function mixColors(
		color1: { r: number; g: number; b: number },
		color2: { r: number; g: number; b: number },
		ratio: number
	) {
		return {
			r: Math.round(color1.r * (1 - ratio) + color2.r * ratio),
			g: Math.round(color1.g * (1 - ratio) + color2.g * ratio),
			b: Math.round(color1.b * (1 - ratio) + color2.b * ratio)
		};
	}

	// ─── Sky engine ─────────────────────────────────────────────────────
	// The globe is the local sky, lit from where the sun actually is.
	// Solar elevation (-1 deep night … +1 high noon) drives a piecewise
	// color ramp; the sun's computed position drives a light bloom.

	interface SkyRGB { r: number; g: number; b: number }
	interface SkyBand { elev: number; zenith: SkyRGB; mid: SkyRGB; horizon: SkyRGB; rim: string }

	const SKY_BANDS: SkyBand[] = [
		{ elev: -1.0,  zenith: { r: 5,  g: 8,   b: 22 },  mid: { r: 13,  g: 19,  b: 40 },  horizon: { r: 24,  g: 33,  b: 58 },  rim: 'rgba(90, 115, 190, 0.22)' },
		{ elev: -0.18, zenith: { r: 10, g: 14,  b: 34 },  mid: { r: 24,  g: 28,  b: 58 },  horizon: { r: 52,  g: 44,  b: 80 },  rim: 'rgba(110, 120, 200, 0.25)' },
		{ elev: -0.04, zenith: { r: 26, g: 32,  b: 74 },  mid: { r: 82,  g: 62,  b: 104 }, horizon: { r: 214, g: 114, b: 74 },  rim: 'rgba(255, 145, 85, 0.34)' },
		{ elev: 0.14,  zenith: { r: 38, g: 86,  b: 160 }, mid: { r: 104, g: 148, b: 198 }, horizon: { r: 238, g: 198, b: 150 }, rim: 'rgba(255, 170, 110, 0.26)' },
		{ elev: 0.45,  zenith: { r: 44, g: 106, b: 190 }, mid: { r: 118, g: 168, b: 216 }, horizon: { r: 214, g: 232, b: 244 }, rim: 'rgba(130, 180, 235, 0.30)' },
		{ elev: 1.0,   zenith: { r: 40, g: 112, b: 198 }, mid: { r: 126, g: 176, b: 222 }, horizon: { r: 222, g: 238, b: 248 }, rim: 'rgba(140, 190, 240, 0.32)' }
	];

	function clamp01(v: number): number {
		return Math.max(0, Math.min(1, v));
	}

	/** Solar elevation proxy: sin curve through the day arc, mirrored (negative) through the night. */
	function solarElevation(nowSec: number, sunriseSec: number, sunsetSec: number): number {
		if (sunriseSec < sunsetSec && nowSec >= sunriseSec && nowSec <= sunsetSec) {
			const p = (nowSec - sunriseSec) / Math.max(sunsetSec - sunriseSec, 1);
			return Math.sin(p * Math.PI);
		}
		const nightDur = 86400 - (sunsetSec - sunriseSec);
		const since = nowSec > sunsetSec ? nowSec - sunsetSec : nowSec + 86400 - sunsetSec;
		const p = since / Math.max(nightDur, 1);
		return -Math.sin(clamp01(p) * Math.PI);
	}

	function lerpSkyBands(elev: number): { zenith: SkyRGB; mid: SkyRGB; horizon: SkyRGB; rim: string } {
		const e = Math.max(-1, Math.min(1, elev));
		for (let i = 0; i < SKY_BANDS.length - 1; i++) {
			const a = SKY_BANDS[i];
			const b = SKY_BANDS[i + 1];
			if (e >= a.elev && e <= b.elev) {
				const t = (e - a.elev) / (b.elev - a.elev);
				return {
					zenith: mixColors(a.zenith, b.zenith, t),
					mid: mixColors(a.mid, b.mid, t),
					horizon: mixColors(a.horizon, b.horizon, t),
					rim: t < 0.5 ? a.rim : b.rim
				};
			}
		}
		const last = SKY_BANDS[SKY_BANDS.length - 1];
		return { zenith: last.zenith, mid: last.mid, horizon: last.horizon, rim: last.rim };
	}

	interface SkyResult {
		background: string;
		textColor: string;
		rim: string;
		starOpacity: number;
		cloudOpacity: number;
	}

	function buildSky(
		elev: number,
		cond: string,
		sunXPct: number,
		sunYPct: number,
		moonXPct: number,
		moonYPct: number
	): SkyResult {
		let { zenith, mid, horizon, rim } = lerpSkyBands(elev);

		// Weather shapes the sky: bloom strength, star visibility, cloud cover
		let bloomMul = 1;
		let starMul = 1;
		let cloudOpacity = 0;
		const tint = (c: SkyRGB, gray: number, toward?: SkyRGB, ratio = 0) => {
			let out = mixWithGray(c, gray);
			if (toward) out = mixColors(out, toward, ratio);
			return out;
		};
		const applyTint = (gray: number, toward?: SkyRGB, ratio = 0) => {
			zenith = tint(zenith, gray, toward, ratio);
			mid = tint(mid, gray, toward, ratio);
			horizon = tint(horizon, gray, toward, ratio);
		};

		if (cond === 'clouds') {
			applyTint(0.45);
			bloomMul = 0.45; starMul = 0.25; cloudOpacity = 0.55;
		} else if (cond === 'fog') {
			applyTint(0.65, { r: 190, g: 195, b: 205 }, 0.25);
			bloomMul = 0.15; starMul = 0; cloudOpacity = 0.7;
		} else if (cond === 'drizzle') {
			applyTint(0.5, { r: 40, g: 60, b: 95 }, 0.25);
			bloomMul = 0.3; starMul = 0.1; cloudOpacity = 0.45;
		} else if (cond === 'rain') {
			applyTint(0.55, { r: 30, g: 48, b: 82 }, 0.35);
			bloomMul = 0.2; starMul = 0.05; cloudOpacity = 0.55;
		} else if (cond === 'snow') {
			applyTint(0.5, { r: 175, g: 190, b: 215 }, 0.22);
			bloomMul = 0.3; starMul = 0.15; cloudOpacity = 0.5;
		} else if (cond === 'thunderstorm') {
			applyTint(0.6, { r: 18, g: 20, b: 34 }, 0.45);
			bloomMul = 0.08; starMul = 0; cloudOpacity = 0.65;
		}

		const rgba = (c: SkyRGB, a: number) => `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
		const layers: string[] = [];

		// Sun bloom: strongest and warmest when the sun is low
		const bloomStrength = (elev > -0.06 ? Math.max(0.12, 0.62 - Math.max(elev - 0.12, 0) * 0.45) : 0) * bloomMul;
		if (bloomStrength > 0.03) {
			const warmth = clamp01(1 - elev * 2.2); // 1 near horizon → 0 high noon
			const bloomColor = mixColors({ r: 255, g: 236, b: 200 }, { r: 255, g: 140, b: 74 }, warmth);
			const size = Math.round(30 + (1 - clamp01(elev)) * 28);
			layers.push(
				`radial-gradient(circle at ${sunXPct.toFixed(1)}% ${sunYPct.toFixed(1)}%, ${rgba(bloomColor, bloomStrength)} 0%, transparent ${size}%)`
			);
		}

		// Faint moon sheen on clear nights
		if (elev < -0.1 && starMul > 0.2) {
			layers.push(
				`radial-gradient(circle at ${moonXPct.toFixed(1)}% ${moonYPct.toFixed(1)}%, rgba(205, 215, 240, 0.10) 0%, transparent 32%)`
			);
		}

		layers.push(`linear-gradient(to top, ${rgba(horizon, 1)} 0%, ${rgba(mid, 1)} 46%, ${rgba(zenith, 1)} 100%)`);

		const avgMid = (mid.r + mid.g + mid.b) / 3;
		return {
			background: layers.join(', '),
			textColor: avgMid > 165 ? 'rgba(40, 40, 40, 0.95)' : 'rgba(255, 255, 255, 0.95)',
			rim,
			starOpacity: clamp01((-elev - 0.05) * 8) * starMul,
			cloudOpacity
		};
	}



	// Reactive calculations for sun/moon positions and night mode
	// Track testDateOffset, currentTimestamp, and timezone to trigger recalculation
	$: if (currentTimestamp && testDateOffset !== undefined) {
		// Reference timezone-related variables to ensure reactivity
		timezone;
		timezoneOffset;
		hasLocationData;
		sunrise;
		sunset;
		moonrise;
		moonset;
		
		const now = new Date(currentTimestamp);
		
		// For sun/moon positions, we need to work with the actual moment in time
		// The sunrise/sunset/moonrise/moonset are Unix timestamps (absolute moments)
		// Apply time offset for time travel
		const testDate = new Date(now.getTime() + testDateOffset * 60 * 1000);
		
		sunPosition = getSunPosition(testDate);
		const moonData = getMoonPosition(testDate);
		moonPosition = { x: moonData.x, y: moonData.y };
		moonScale = moonData.scale;

		// Use the global store for current time; recompute only when time-travelling
		const mpd = testDateOffset === 0 ? $moonPhaseStore : computeMoonPhase(testDate);
		moonShadowPath = mpd.shadowPath;
		
		// Rebuild the sky from solar elevation + the sun/moon's actual positions
		const locationSeconds = getSecondsSinceMidnightInLocationTime(testDate);
		const sunriseSec = sunrise ? unixToSecondsSinceMidnightInLocationTime(sunrise) : 6 * 3600;
		const sunsetSec = sunset ? unixToSecondsSinceMidnightInLocationTime(sunset) : 18 * 3600;
		const elev = solarElevation(locationSeconds, sunriseSec, sunsetSec);
		const toPct = (p: number) => ((p - padding) / Math.max(earthSize, 1)) * 100;
		const sky = buildSky(
			elev,
			weatherCondition,
			toPct(sunPosition.x),
			toPct(sunPosition.y),
			toPct(moonPosition.x),
			toPct(moonPosition.y)
		);
		earthGradient = sky.background;
		textColor = sky.textColor;
		rimColor = sky.rim;
		starOpacity = sky.starOpacity;
		cloudLayerOpacity = sky.cloudOpacity;
	}
</script>

<div class="weather-widget" class:loaded={hasLocationData} class:side-by-side={sideBySide} bind:this={containerElement}>
	{#if hasLocationData}
	<!-- Temperature Unit Toggle Switch -->
	<!-- Celestial System Container (centers everything together) -->
	<div class="celestial-container" class:loaded={hasLocationData} style="--earth-size: {earthSize}px; --padding: {padding}px;">
		<!-- Sun (Behind Earth) -->
		<div
			class="sun"
			style="left: {sunPosition.x}px; top: {sunPosition.y}px"
		></div>

		<!-- Moon (Behind Earth) -->
		<div
			class="moon"
			style="
				left: {moonPosition.x}px;
				top: {moonPosition.y}px;
				transform: translate(-50%, -50%) scale({moonScale});
			"
		>
			<svg class="moon-svg" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
				<defs>
					<!-- Subtle radial gradient for the lit surface -->
					<radialGradient id="moonSurface-{widget.id}" cx="45%" cy="40%" r="55%">
						<stop offset="0%"  stop-color="#e8e4df" />
						<stop offset="60%" stop-color="#d5d0c8" />
						<stop offset="100%" stop-color="#c2bbb0" />
					</radialGradient>
					<!-- Soft outer glow -->
					<radialGradient id="moonGlow-{widget.id}" cx="50%" cy="50%" r="50%">
						<stop offset="80%" stop-color="transparent" />
						<stop offset="100%" stop-color="rgba(210, 205, 195, 0.12)" />
					</radialGradient>
					<!-- Hint of mare shading -->
					<radialGradient id="mare1-{widget.id}" cx="38%" cy="35%" r="18%">
						<stop offset="0%" stop-color="rgba(160,152,140,0.25)" />
						<stop offset="100%" stop-color="transparent" />
					</radialGradient>
					<radialGradient id="mare2-{widget.id}" cx="55%" cy="58%" r="14%">
						<stop offset="0%" stop-color="rgba(155,148,138,0.2)" />
						<stop offset="100%" stop-color="transparent" />
					</radialGradient>
					<radialGradient id="mare3-{widget.id}" cx="60%" cy="32%" r="10%">
						<stop offset="0%" stop-color="rgba(150,143,133,0.18)" />
						<stop offset="100%" stop-color="transparent" />
					</radialGradient>
					<clipPath id="moonClip-{widget.id}">
						<circle cx="50" cy="50" r="50" />
					</clipPath>
				</defs>

				<!-- Surface -->
				<circle cx="50" cy="50" r="50" fill="url(#moonSurface-{widget.id})" />
				<!-- Mare hints -->
				<circle cx="50" cy="50" r="50" fill="url(#mare1-{widget.id})" />
				<circle cx="50" cy="50" r="50" fill="url(#mare2-{widget.id})" />
				<circle cx="50" cy="50" r="50" fill="url(#mare3-{widget.id})" />

				<!-- Phase shadow -->
				{#if moonShadowPath}
					<path d={moonShadowPath} fill="rgba(15, 12, 22, 0.92)" clip-path="url(#moonClip-{widget.id})" />
				{/if}

				<!-- Soft glow halo -->
				<circle cx="50" cy="50" r="50" fill="url(#moonGlow-{widget.id})" />
			</svg>
		</div>

		<!-- Time and Date Section (above earth) -->
		<div class="time-date-section" style="--time-size: {timeSize}; --date-size: {dateSize}; --date-margin: {dateMargin}">
			<div class="time">{currentTime}</div>
			<div class="date">{currentDate}</div>
		</div>

		<div
			class="earth weather-{weatherCondition}"
			style="background: {earthGradient}; --rim-color: {rimColor}; --text-color: {textColor}; --time-size: {timeSize}; --date-size: {dateSize}; --location-size: {locationSize}; --top-spacing: {topSpacing}; --date-margin: {dateMargin}; --location-margin: {locationMargin}; --base-scale: {textScale}"
		>
		<!-- Living sky: stars fade in after dusk, clouds drift with the wind -->
		<div class="sky-stars" style="opacity: {starOpacity}" aria-hidden="true">
			{#each SKY_STARS as s}
				<span
					class="star"
					style="left: {s.x}%; top: {s.y}%; width: {s.size}px; height: {s.size}px; animation-duration: {s.dur}s; animation-delay: {s.delay}s"
				></span>
			{/each}
		</div>
		{#if cloudLayerOpacity > 0.01}
			<div class="sky-clouds" style="opacity: {cloudLayerOpacity}; --cloud-dir: {windBlowsX >= 0 ? 1 : -1}" aria-hidden="true">
				{#each SKY_CLOUDS as c}
					<div
						class="drift-cloud"
						style="top: {c.top}%; width: {c.w}%; height: {c.h}%; animation-duration: {(c.dur / cloudSpeedFactor).toFixed(0)}s; animation-delay: {c.delay}s; --cloud-alpha: {c.a}"
					></div>
				{/each}
			</div>
		{/if}
		{#if weatherCondition === 'thunderstorm'}
			<div class="globe-flash" aria-hidden="true"></div>
		{/if}
		<!-- Weather Animation Overlay -->
		<div class="weather-animation-container" style="
			--wind-travel-x: {windTravelX}px;
			--wind-start-offset: {windStartOffset}%;
			--wind-blows-x: {windBlowsX};
			--wind-intensity-base: {windIntensityBase};
			--wind-intensity-gust: {windIntensityGust};
			--rain-angle-base: {rainAngleBase}deg;
			--rain-angle-gust: {rainAngleGust}deg;
			--snow-drift-base: {snowDriftBase}px;
			--snow-drift-gust: {snowDriftGust}px;
			--gust-cycle: {gustCycleDuration}s;
		">
			<!-- Rain Animation -->
			{#if weatherCondition === 'rain' || weatherCondition === 'drizzle'}
				<div class="rain-container">
					{#each rainParticles as p (p.id)}
						<div 
							class="raindrop" 
							style="
								left: calc({p.left}% + var(--wind-start-offset, 0%));
								animation-delay: {p.delay}s;
								--base-duration: {p.duration}s;
								opacity: {p.opacity};
								height: {p.size}px;
							"
						></div>
					{/each}
				</div>
			{/if}

			<!-- Snow Animation -->
			{#if weatherCondition === 'snow'}
				<div class="snow-container">
					{#each snowParticles as p (p.id)}
						<div 
							class="snowflake" 
							style="
								left: calc({p.left}% + var(--wind-start-offset, 0%));
								animation-delay: {p.delay}s;
								--base-duration: {p.duration}s;
								opacity: {p.opacity};
								font-size: {p.size}px;
							"
						>❄</div>
					{/each}
				</div>
			{/if}

			<!-- Clouds Animation -->
			<!-- Clouds Animation -->
			{#if weatherCondition === 'clouds'}
				<div class="clouds-container" style="
					--wind-x: {windBlowsX};
					--wind-y: {windBlowsY};
				">
					<div class="cloud cloud-1"></div>
					<div class="cloud cloud-2"></div>
					<div class="cloud cloud-3"></div>
				</div>
			{/if}

			<!-- Fog Animation -->
			{#if weatherCondition === 'fog'}
				<div class="fog-container" style="
					--wind-x: {windBlowsX};
					--wind-y: {windBlowsY};
				">
					<div class="fog-layer fog-1"></div>
					<div class="fog-layer fog-2"></div>
					<div class="fog-layer fog-3"></div>
				</div>
			{/if}

			<!-- Thunderstorm Animation -->
			{#if weatherCondition === 'thunderstorm'}
				<div class="thunderstorm-container">
					<div class="rain-container storm-rain">
						{#each stormParticles as p (p.id)}
							<div 
								class="raindrop heavy" 
								style="
									left: calc({p.left}% + var(--wind-start-offset, 0%));
									animation-delay: {p.delay}s;
									--base-duration: {p.duration}s;
									opacity: {p.opacity};
									height: {p.size}px;
								"
							></div>
						{/each}
					</div>
					<div class="lightning"></div>
					<div class="lightning lightning-2"></div>
				</div>
			{/if}

			<!-- Clear/Sunny Animation -->
			{#if weatherCondition === 'clear'}
				<div class="clear-container">
					<div class="sun-rays"></div>
				</div>
			{/if}
		</div>

		<!-- Location inside earth -->
		<div class="location-section">
			<div class="location">{location}</div>
			<div class="condition-text">{description}</div>
		</div>

		<!-- 24-Hour Temperature Graph (layered behind temperature) -->
		{#if next24HoursData.length > 0}
			<svg class="temp-graph-svg" bind:this={graphSvg} width="{earthSize}" height="100" viewBox="0 0 {earthSize} 100">
				<!-- Define gradient and glow filter for temperature colors -->
				<defs>
					<linearGradient id="tempGradient-{widget.id}" x1="0%" y1="0%" x2="100%" y2="0%">
						{#each next24HoursData as hour, index}
							{@const offset = (index / Math.max(next24HoursData.length - 1, 1)) * 100}
							{@const color = getTemperatureColor(hour.temperature)}
							<stop offset="{offset}%" stop-color={color} />
						{/each}
					</linearGradient>
					<!-- Glow filter for dramatic effect -->
					<filter id="tempGlow-{widget.id}" x="-50%" y="-50%" width="200%" height="200%">
						<feGaussianBlur stdDeviation="4" result="blur"/>
						<feMerge>
							<feMergeNode in="blur"/>
							<feMergeNode in="blur"/>
							<feMergeNode in="SourceGraphic"/>
						</feMerge>
					</filter>
				</defs>

				<!-- Shadow/glow layer -->
				<path
					d={temperaturePath}
					fill="none"
					stroke="url(#tempGradient-{widget.id})"
					stroke-width="16"
					stroke-linecap="round"
					stroke-linejoin="round"
					opacity="0.3"
					filter="url(#tempGlow-{widget.id})"
					transform="translate(0, 10)"
				/>

				<!-- Main temperature line with gradient -->
				<path
					d={temperaturePath}
					fill="none"
					stroke="url(#tempGradient-{widget.id})"
					stroke-width="10"
					stroke-linecap="round"
					stroke-linejoin="round"
					filter="url(#tempGlow-{widget.id})"
					transform="translate(0, 10)"
				/>

				<!-- High and low, each on a free spot beside its point -->
				{#if graphExtremes}
					<text class="graph-extreme high" x={extremeLabels.high?.x ?? graphExtremes.high.x} y={extremeLabels.high?.y ?? graphExtremes.high.y} text-anchor="middle" dominant-baseline="central" opacity={extremeLabels.high ? 1 : 0}>{graphExtremes.high.text}</text>
					{#if !graphExtremes.flat}
						<text class="graph-extreme low" x={extremeLabels.low?.x ?? graphExtremes.low.x} y={extremeLabels.low?.y ?? graphExtremes.low.y} text-anchor="middle" dominant-baseline="central" opacity={extremeLabels.low ? 1 : 0}>{graphExtremes.low.text}</text>
					{/if}
				{/if}
			</svg>
		{/if}

		<!-- Temperature - Dead Center -->
		<div class="temperature">
			<span class="temp-number">{displayTemp}</span><span class="degree-symbol">°{isCelsius ? 'C' : 'F'}</span>
		</div>

		<!-- Bottom Info Row - Enhanced wind, pressure, humidity -->
		<div class="bottom-info-row">
			<!-- Wind with direction -->
			<div class="info-item wind-info" style="--importance: {windImportance};">
				<div class="info-icon-row">
					<svg viewBox="0 0 24 24" class="wind-arrow" style="transform: rotate({windDirection}deg);">
						<path d="M12 2L8 10h3v10h2V10h3L12 2z" fill="currentColor"/>
					</svg>
					<span class="wind-direction">{windDirectionText}</span>
				</div>
				<div class="info-value-row">
					<span class="info-value">{Math.round(windGust > windSpeed ? windGust : windSpeed)}</span>
					<span class="info-unit">mph</span>
				</div>
				{#if windGust > windSpeed + 5}
					<span class="gust-label">gusts</span>
				{/if}
			</div>

			<!-- Pressure with trend -->
			<div class="info-item pressure-info" style="--importance: {pressureImportance};">
				<div class="info-value-row">
					<span class="info-value">{pressure.toFixed(0)}</span>
					<span class="info-unit">hPa</span>
				</div>
				{#if pressureForecast.segments.length > 0}
					<svg class="pressure-graph" viewBox="0 0 60 20">
						{#each pressureForecast.segments as segment, i}
							{@const totalSegs = pressureForecast.segments.length}
							{@const x1 = 2 + (i / totalSegs) * 56}
							{@const x2 = 2 + ((i + 1) / totalSegs) * 56}
							{@const pt1 = pressureForecast.points[i]}
							{@const pt2 = pressureForecast.points[i + 1]}
							{@const graphH = pressureGraphHeight || 36}
							{@const y1Norm = pt1 ? (pt1.y - 2) / (graphH - 4) : 0.5}
							{@const y2Norm = pt2 ? (pt2.y - 2) / (graphH - 4) : 0.5}
							<line
								x1="{x1}"
								y1="{2 + y1Norm * 16}"
								x2="{x2}"
								y2="{2 + y2Norm * 16}"
								stroke="{segment.color}"
								stroke-width="2"
								stroke-linecap="round"
							/>
						{/each}
						{#if pressureForecast.points[0]}
							{@const firstPt = pressureForecast.points[0]}
							{@const graphH = pressureGraphHeight || 36}
							{@const y1Norm = (firstPt.y - 2) / (graphH - 4)}
							<circle cx="3" cy="{2 + y1Norm * 16}" r="2.5" fill="{pressureForecast.severityColor}"/>
						{/if}
					</svg>
				{/if}
				<span class="trend-label" style="color: {pressureForecast.severityColor}">
					{pressureTrend.direction === 'rising' ? '↑ Rising' : pressureTrend.direction === 'falling' ? '↓ Falling' : '→ Steady'}
				</span>
			</div>

			<!-- Humidity with visual fill -->
			<div class="info-item humidity-info" style="--importance: {humidityImportance};">
				<svg viewBox="0 0 28 36" class="humidity-droplet">
					<defs>
						<linearGradient id="droplet-fill-{widget.id}" x1="0%" y1="100%" x2="0%" y2="0%">
							<stop offset="0%" stop-color="#60a5fa" stop-opacity="0.9"/>
							<stop offset="{displayHumidity}%" stop-color="#60a5fa" stop-opacity="0.9"/>
							<stop offset="{displayHumidity}%" stop-color="#60a5fa" stop-opacity="0.2"/>
							<stop offset="100%" stop-color="#60a5fa" stop-opacity="0.2"/>
						</linearGradient>
					</defs>
					<path d="M14 2C14 2 4 14 4 21c0 5.5 4.5 10 10 10s10-4.5 10-10c0-7-10-19-10-19z"
						fill="url(#droplet-fill-{widget.id})"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-opacity="0.4"
					/>
				</svg>
				<div class="info-value-row">
					<span class="info-value">{displayHumidity}</span>
					<span class="info-unit">%</span>
				</div>
			</div>
		</div>
	</div>
	</div>

	<!-- 9-Day Forecast Graph -->
	{#if visibleForecast.length > 0}
		<div class="forecast-container">
			<!-- Forecast icons row -->
			<div class="forecast-icons-row">
				{#each visibleForecast as day}
					{@const hasSignificantPrecip = day.precipitationProbability > 20 || day.precipitationSum > 0.5}
					{@const isSnow = day.condition === 'snow'}
					{@const isThunderstorm = day.condition === 'thunderstorm'}
					{@const highWind = day.gustMax >= 30}
					<div class="forecast-icon-cell">
						{#if day.condition === 'clear'}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg sun-icon"><circle cx="12" cy="12" r="5" fill="#f59e0b"/><g stroke="#f59e0b" stroke-width="2"><line x1="12" y1="1" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.78" y2="4.22"/></g></svg>
						{:else if day.condition === 'clouds'}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg cloud-icon"><path d="M19.35 10.04A7.49 7.49 0 0012 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 000 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" fill="currentColor" opacity="0.5"/></svg>
						{:else if day.condition === 'rain' || day.condition === 'drizzle'}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg rain-icon"><path d="M19.35 10.04A7.49 7.49 0 0012 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 000 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" fill="currentColor" opacity="0.4"/><line x1="7" y1="21" x2="7" y2="24" stroke="#60a5fa" stroke-width="1.5" stroke-linecap="round"/><line x1="12" y1="21" x2="12" y2="24" stroke="#60a5fa" stroke-width="1.5" stroke-linecap="round"/><line x1="17" y1="21" x2="17" y2="24" stroke="#60a5fa" stroke-width="1.5" stroke-linecap="round"/></svg>
						{:else if day.condition === 'snow'}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg snow-icon"><path d="M19.35 10.04A7.49 7.49 0 0012 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 000 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" fill="currentColor" opacity="0.4"/><circle cx="7" cy="22" r="1.5" fill="#e0e7ff"/><circle cx="12" cy="22" r="1.5" fill="#e0e7ff"/><circle cx="17" cy="22" r="1.5" fill="#e0e7ff"/></svg>
						{:else if day.condition === 'thunderstorm'}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg storm-icon"><path d="M19.35 10.04A7.49 7.49 0 0012 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 000 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" fill="currentColor" opacity="0.4"/><polygon points="13,16 9,22 12,22 11,26 15,20 12,20" fill="#fbbf24"/></svg>
						{:else if day.condition === 'fog'}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg fog-icon"><line x1="3" y1="10" x2="21" y2="10" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.4"/><line x1="5" y1="14" x2="19" y2="14" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.3"/><line x1="7" y1="18" x2="17" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.2"/></svg>
						{:else}
							<svg viewBox="0 0 24 24" class="forecast-icon-lg cloud-icon"><path d="M19.35 10.04A7.49 7.49 0 0012 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 000 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" fill="currentColor" opacity="0.5"/></svg>
						{/if}
						{#if hasSignificantPrecip}
							<span class="forecast-precip">
								{day.precipitationProbability}%
								{#if isSnow}❄{:else if isThunderstorm}⚡{:else}💧{/if}
							</span>
						{:else if highWind}
							<span class="forecast-precip wind">{day.gustMax}💨</span>
						{:else}
							<span class="forecast-precip empty">&nbsp;</span>
						{/if}
					</div>
				{/each}
			</div>
			<!-- Temperature line graph -->
			<div class="forecast-graph-wrapper">
				<div class="forecast-y-labels">
					{#each forecastGraph.ticks as tick}
						<span class="forecast-y-label" style="top: {tick.pct}%">{tick.temp}°</span>
					{/each}
				</div>
				<div class="forecast-graph" bind:this={forecastGraphEl}>
				<svg viewBox="0 0 {forecastGraph.svgW} {forecastGraph.svgH}" preserveAspectRatio="none" class="forecast-svg">
					<defs>
						<!-- Temperature-based gradient for high line -->
						<linearGradient id="forecastHighGrad-{widget.id}" x1="0%" y1="0%" x2="100%" y2="0%">
							{#each forecastGraph.highPoints as pt, index}
								{@const offset = (index / Math.max(forecastGraph.highPoints.length - 1, 1)) * 100}
								<stop offset="{offset}%" stop-color={getTemperatureColor(pt.tempF)} />
							{/each}
						</linearGradient>
						<!-- Temperature-based gradient for low line -->
						<linearGradient id="forecastLowGrad-{widget.id}" x1="0%" y1="0%" x2="100%" y2="0%">
							{#each forecastGraph.lowPoints as pt, index}
								{@const offset = (index / Math.max(forecastGraph.lowPoints.length - 1, 1)) * 100}
								<stop offset="{offset}%" stop-color={getTemperatureColor(pt.tempF)} />
							{/each}
						</linearGradient>
						<!-- Area fill gradient (top = high color, bottom = low color) -->
						<linearGradient id="forecastAreaGrad-{widget.id}" x1="0" y1="0" x2="0" y2="1">
							<stop offset="0%" stop-color={getTemperatureColor(forecastGraph.maxF)} stop-opacity="0.15"/>
							<stop offset="100%" stop-color={getTemperatureColor(forecastGraph.minF)} stop-opacity="0.05"/>
						</linearGradient>
						<!-- Glow filter -->
						<filter id="forecastGlow-{widget.id}" x="-20%" y="-50%" width="140%" height="200%">
							<feGaussianBlur stdDeviation="3" result="blur"/>
							<feMerge>
								<feMergeNode in="blur"/>
								<feMergeNode in="SourceGraphic"/>
							</feMerge>
						</filter>
					</defs>
					<!-- Day/night background: daytime portions are lighter -->
					{#each forecastGraph.dayRects as dr}
						<rect x={dr.xDay} y="0" width={dr.wDay} height={forecastGraph.svgH} fill="var(--text-primary)" opacity="0.07" />
					{/each}
					<!-- Y-axis tick lines (dotted) -->
					{#each forecastGraph.ticks as tick}
						<line x1="0" y1={tick.y} x2={forecastGraph.svgW} y2={tick.y} stroke="var(--text-secondary)" stroke-width="1" stroke-dasharray="4 4" opacity="0.3" />
					{/each}
					<!-- Day divider lines -->
					{#each forecastGraph.dayRects as dr, i}
						{#if i > 0}
							<line x1={dr.x} y1="0" x2={dr.x} y2={forecastGraph.svgH} stroke="var(--border)" stroke-width="1" opacity="0.5" />
						{/if}
					{/each}
					<!-- Shaded area between high and low -->
					{#if forecastGraph.areaPath}
						<path d={forecastGraph.areaPath} fill="url(#forecastAreaGrad-{widget.id})" />
					{/if}
					<!-- High temp glow -->
					{#if forecastGraph.highPath}
						<path d={forecastGraph.highPath} fill="none" stroke="url(#forecastHighGrad-{widget.id})" stroke-width="6" stroke-linecap="round" opacity="0.3" filter="url(#forecastGlow-{widget.id})" />
					{/if}
					<!-- Low temp glow -->
					{#if forecastGraph.lowPath}
						<path d={forecastGraph.lowPath} fill="none" stroke="url(#forecastLowGrad-{widget.id})" stroke-width="6" stroke-linecap="round" opacity="0.3" filter="url(#forecastGlow-{widget.id})" />
					{/if}
					<!-- High temp line -->
					{#if forecastGraph.highPath}
						<path d={forecastGraph.highPath} fill="none" stroke="url(#forecastHighGrad-{widget.id})" stroke-width="2.5" stroke-linecap="round" />
					{/if}
					<!-- Low temp line -->
					{#if forecastGraph.lowPath}
						<path d={forecastGraph.lowPath} fill="none" stroke="url(#forecastLowGrad-{widget.id})" stroke-width="2.5" stroke-linecap="round" />
					{/if}
					<!-- High temp dots -->
					{#each forecastGraph.highPoints as pt}
						<circle cx={pt.x} cy={pt.y} r="4" fill={getTemperatureColor(pt.tempF)} />
					{/each}
					<!-- Low temp dots -->
					{#each forecastGraph.lowPoints as pt}
						<circle cx={pt.x} cy={pt.y} r="4" fill={getTemperatureColor(pt.tempF)} />
					{/each}
				</svg>
			</div>
			</div>
			<!-- Day columns -->
			<div class="forecast-days-row">
				{#each visibleForecast as day, i}
					{@const dayDate = new Date(day.date + 'T12:00:00')}
					{@const dayName = i === 0 ? 'Today' : dayDate.toLocaleDateString('en-US', { weekday: 'short' })}
					<div class="forecast-col" class:today={i === 0}>
						<span class="forecast-day-name">{dayName}</span>
					</div>
				{/each}
			</div>
		</div>
	{/if}

	{:else}
		<!-- Loading State - Animated Earth with orbiting Sun and Moon (Feb 22, 2042 at Giza, Egypt) -->
		<div class="celestial-container loading" style="--earth-size: {earthSize}px; --padding: {padding}px;">
			<!-- Sun (using calculated position) -->
			<div
				class="sun loading-fade-in"
				style="left: {loadingSunPosition.x}px; top: {loadingSunPosition.y}px"
			></div>
			
			<!-- Moon (using calculated position with waning crescent phase) -->
			<div
				class="moon loading-fade-in"
				style="
					left: {loadingMoonPosition.x}px;
					top: {loadingMoonPosition.y}px;
					transform: translate(-50%, -50%) scale({loadingMoonScale});
				"
			>
				<svg class="moon-svg" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
					<defs>
						<radialGradient id="loadMoonSurface-{widget.id}" cx="45%" cy="40%" r="55%">
							<stop offset="0%"  stop-color="#e8e4df" />
							<stop offset="60%" stop-color="#d5d0c8" />
							<stop offset="100%" stop-color="#c2bbb0" />
						</radialGradient>
						<clipPath id="loadMoonClip-{widget.id}"><circle cx="50" cy="50" r="50" /></clipPath>
					</defs>
					<circle cx="50" cy="50" r="50" fill="url(#loadMoonSurface-{widget.id})" />
					<path d="M 50,0 A 47,50 0 0,0 50,100 A 50,50 0 0,1 50,0 Z" fill="rgba(15, 12, 22, 0.92)" clip-path="url(#loadMoonClip-{widget.id})" />
				</svg>
			</div>
			
			<div class="earth loading-earth loading-fade-in" style="background: {loadingEarthGradient}; --text-color: {loadingIsNight ? 'var(--text-primary)' : 'var(--background)'}; --time-size: {timeSize}; --date-size: {dateSize}; --top-spacing: {topSpacing}; --date-margin: {dateMargin};">
				<!-- Time display while loading (centered) -->
				<div class="loading-time-section">
					<div class="time">{currentTime}</div>
					<div class="date">{currentDate}</div>
					<div class="loading-indicator">Loading weather...</div>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.weather-widget {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 1rem 0.75rem;
		position: relative;
		overflow: visible;
	}

	.weather-widget.side-by-side {
		flex-direction: row;
		align-items: center;
		justify-content: center;
		gap: 1.5rem;
	}

	.weather-widget.side-by-side .forecast-container {
		width: auto;
		flex: 1 1 0;
		min-width: 0;
	}

	.weather-widget.side-by-side .celestial-container {
		flex: none;
	}

	/* Debug Weather Condition Dropdown */
	.celestial-container {
		position: relative;
		width: var(--earth-size, 320px);
		height: var(--earth-size, 320px);
		flex-shrink: 0;
		padding: var(--padding, 90px);
		box-sizing: content-box;
		opacity: 0;
		transition: opacity 0.8s ease-in-out;
		overflow: visible;
		/* The orbit padding is only fully needed at the top and sides (sun/moon
		   arcs, horizon moon illusion). Below the globe the hidden orbit barely
		   extends past the edge, so reclaim most of that space. */
		margin-bottom: calc(var(--padding, 90px) * -0.6);
	}

	.celestial-container.loaded {
		opacity: 1;
	}

	.earth {
		position: relative;
		/* In-circle text scales with the globe, capped on large globes */
		--row-scale: min(var(--base-scale, 1), 1.15);
		width: var(--earth-size, 320px);
		height: var(--earth-size, 320px);
		border-radius: 50%;
		/* Atmosphere rim: glow color follows the sky (dawn amber, day blue, night indigo) */
		box-shadow:
			0 8px 32px var(--shadow),
			0 0 calc(var(--earth-size, 320px) * 0.1) var(--rim-color, transparent);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		transition: background 1s ease, color 1s ease, box-shadow 2s ease;
		overflow: hidden;
		flex-shrink: 0;
		aspect-ratio: 1 / 1;
		color: var(--text-color);
	}

	/* Glass-sphere depth: specular sheen up top, limb shading at the edge */
	.earth::before {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: 50%;
		background: radial-gradient(ellipse 60% 42% at 30% 16%, rgba(255, 255, 255, 0.13), transparent 70%);
		z-index: 1;
		pointer-events: none;
	}

	.earth::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: 50%;
		background: radial-gradient(circle at 50% 40%, transparent 55%, rgba(2, 4, 14, 0.18) 84%, rgba(2, 4, 16, 0.34) 100%);
		z-index: 1;
		pointer-events: none;
	}

	/* ─── Living sky layers ─── */
	.sky-stars {
		position: absolute;
		inset: 0;
		border-radius: 50%;
		overflow: hidden;
		z-index: 0;
		pointer-events: none;
		transition: opacity 2s ease;
	}

	.star {
		position: absolute;
		border-radius: 50%;
		background: #fff;
		box-shadow: 0 0 3px rgba(255, 255, 255, 0.6);
		animation: star-twinkle 3s ease-in-out infinite alternate;
	}

	@keyframes star-twinkle {
		from {
			opacity: 0.25;
			transform: scale(0.85);
		}
		to {
			opacity: 1;
			transform: scale(1.05);
		}
	}

	.sky-clouds {
		position: absolute;
		inset: 0;
		border-radius: 50%;
		overflow: hidden;
		z-index: 0;
		pointer-events: none;
		transition: opacity 2s ease;
	}

	.drift-cloud {
		position: absolute;
		left: 0;
		border-radius: 50%;
		background: rgba(236, 240, 250, calc(0.32 * var(--cloud-alpha, 1)));
		filter: blur(9px);
		animation: cloud-drift linear infinite;
	}

	@keyframes cloud-drift {
		from {
			transform: translateX(calc(var(--cloud-dir, 1) * -140%));
		}
		to {
			transform: translateX(calc(var(--cloud-dir, 1) * 240%));
		}
	}

	.globe-flash {
		position: absolute;
		inset: 0;
		border-radius: 50%;
		z-index: 2;
		pointer-events: none;
		opacity: 0;
		background: radial-gradient(circle at 60% 18%, rgba(255, 255, 255, 0.95) 0%, rgba(190, 205, 255, 0.4) 38%, transparent 72%);
		animation: globe-flash 7.3s linear infinite;
	}

	@keyframes globe-flash {
		0%, 84.6%, 100% {
			opacity: 0;
		}
		85% {
			opacity: 0.38;
		}
		86% {
			opacity: 0.06;
		}
		87.2% {
			opacity: 0.26;
		}
		88.6% {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.star,
		.drift-cloud,
		.globe-flash {
			animation: none;
		}

		.globe-flash {
			opacity: 0;
		}
	}

	.sun,
	.moon {
		position: absolute;
		width: calc(var(--earth-size, 320px) * 0.1875); /* 60px / 320px = 0.1875 */
		height: calc(var(--earth-size, 320px) * 0.1875);
		border-radius: 50%;
		transition: all 0.3s ease;
		z-index: 0;
	}

	.sun {
		transform: translate(-50%, -50%); /* Center the celestial body on its position */
		background: radial-gradient(circle, #ff9d5c 0%, #e8754a 100%);
		box-shadow: 0 0 30px rgba(255, 157, 92, 0.6);
	}

	.moon {
		overflow: visible;
		filter: drop-shadow(0 0 4px rgba(210, 205, 195, 0.25));
	}

	.moon-svg {
		width: 100%;
		height: 100%;
		overflow: visible;
	}

	.time {
		position: relative;
		z-index: 3;
		font-size: calc(var(--time-size, 1.75) * 1rem);
		font-weight: 300;
		color: var(--text-color, var(--text-primary));
		letter-spacing: 0.5px;
		text-shadow: 0 2px 4px var(--shadow);
		font-variant-numeric: tabular-nums;
	}

	.date {
		position: relative;
		z-index: 3;
		font-size: calc(var(--date-size, 0.75) * 1rem);
		color: var(--text-color, var(--text-secondary));
		opacity: 0.7;
		margin-top: calc(var(--date-margin, 0.25) * 1rem);
		text-shadow: 0 1px 2px var(--shadow);
	}

	.location {
		position: relative;
		z-index: 3;
		font-size: calc(var(--location-size, 1) * 1rem);
		font-weight: 500;
		color: var(--text-color, var(--text-primary));
		opacity: 0.95;
		margin-top: 0;
		text-shadow:
			0 1px 2px var(--shadow),
			0 2px 4px var(--shadow);
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 0 0.75rem;
		box-sizing: border-box;
		letter-spacing: 0.01em;
	}

	.condition-text {
		position: relative;
		z-index: 3;
		font-size: calc(var(--location-size, 1) * 0.8rem);
		color: var(--text-color, var(--text-primary));
		opacity: 0.75;
		margin-top: 0.2rem;
		text-shadow: 0 1px 3px var(--shadow);
		font-weight: 400;
		letter-spacing: 0.02em;
	}

	.time-date-section {
		position: absolute;
		bottom: calc(100% - var(--padding, 90px) + 1rem);
		left: 50%;
		transform: translateX(-50%);
		z-index: 3;
		text-align: center;
		width: 100%;
	}

	.time-date-section .time {
		color: var(--text-primary);
	}

	.time-date-section .date {
		color: var(--text-primary);
		opacity: 0.7;
	}

	.location-section {
		position: absolute;
		top: 18%;
		left: 50%;
		transform: translateX(-50%);
		z-index: 3;
		text-align: center;
		/* At 18% from top, chord width ≈ 77% of diameter */
		width: 70%;
		max-width: 70%;
	}

	.temperature {
		position: absolute;
		top: 50%;
		left: 46%;
		transform: translate(-50%, -50%);
		z-index: 2;
		/* Scale with the globe (~20% of its diameter) so the reading never
		   collides with the condition text above or the H/L row below */
		font-size: clamp(2.2rem, calc(var(--earth-size, 320px) * 0.2), 5.25rem);
		font-weight: 600;
		color: var(--text-color, var(--text-primary));
		line-height: 1;
		text-shadow:
			0 2px 4px var(--shadow),
			0 4px 8px var(--shadow),
			0 0 20px var(--shadow);
		display: flex;
		align-items: flex-start;
		justify-content: center;
	}

	.degree-symbol {
		font-size: 0.5em;
		margin-left: 0.25rem;
		margin-top: 0.5rem;
	}

	/* ======== FEELS LIKE & HIGH/LOW ======== */
	/* 24h high/low labels, drawn in the graph at the line's peak and trough */
	.graph-extreme {
		font-size: calc(0.85rem * var(--row-scale, 1));
		font-weight: 600;
		pointer-events: none;
		paint-order: stroke;
		stroke: var(--shadow, rgba(0, 0, 0, 0.6));
		stroke-width: 3px;
		stroke-linejoin: round;
	}

	.graph-extreme.high {
		fill: #f97316;
	}

	.graph-extreme.low {
		fill: #bfdbfe;
	}

	/* ======== BOTTOM INFO ROW - ENHANCED ======== */
	.bottom-info-row {
		position: absolute;
		bottom: 10%;
		left: 50%;
		transform: translateX(-50%);
		display: flex;
		justify-content: center;
		align-items: flex-end;
		gap: calc(1.25rem * var(--row-scale, 1));
		z-index: 10;
		max-width: 90%;
	}

	/* Shared info item styles */
	.info-item {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.15rem;
		color: var(--text-color, var(--text-primary));
		text-shadow: 0 1px 3px var(--shadow);
		/* NOTE: no transform: scale() here — importance/size scaling happens
		   via font/icon sizes so the layout box stays honest. A transform
		   grows the box past its layout bounds and overlaps the H/L row. */
	}

	.info-icon-row {
		display: flex;
		align-items: center;
		gap: 0.2rem;
	}

	.info-value-row {
		display: flex;
		align-items: baseline;
		gap: 0.1rem;
	}

	.info-value {
		font-weight: 500;
		font-size: calc(1rem * var(--row-scale, 1) * var(--importance, 1));
		line-height: 1;
	}

	.info-unit {
		font-size: calc(0.55rem * var(--row-scale, 1) * var(--importance, 1));
		opacity: 0.7;
		font-weight: 400;
	}

	/* Wind Info */
	.wind-info {
		min-width: 2.5rem;
	}

	.wind-arrow {
		width: calc(16px * var(--row-scale, 1) * var(--importance, 1));
		height: calc(16px * var(--row-scale, 1) * var(--importance, 1));
		transition: transform 0.5s ease-out;
		opacity: 0.9;
	}

	.wind-direction {
		font-size: calc(0.65rem * var(--row-scale, 1) * var(--importance, 1));
		font-weight: 600;
		opacity: 0.85;
	}

	.gust-label {
		font-size: calc(0.5rem * var(--row-scale, 1));
		opacity: 0.6;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	/* Pressure Info */
	.pressure-info {
		min-width: 3rem;
	}

	.pressure-graph {
		width: calc(48px * var(--row-scale, 1) * var(--importance, 1));
		height: calc(16px * var(--row-scale, 1) * var(--importance, 1));
		opacity: 0.9;
		overflow: visible;
	}

	.trend-label {
		font-size: calc(0.5rem * var(--row-scale, 1));
		font-weight: 500;
		opacity: 0.8;
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}

	/* Humidity Info */
	.humidity-info {
		min-width: 2.5rem;
	}

	.humidity-droplet {
		width: calc(20px * var(--row-scale, 1) * var(--importance, 1));
		height: calc(26px * var(--row-scale, 1) * var(--importance, 1));
		transition: width 0.3s ease, height 0.3s ease;
	}

	.temp-graph-svg {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 1;
		opacity: 0.85;
		overflow: visible;
	}

	.graph-high-label {
		font-size: 0.7rem;
		font-weight: 500;
		pointer-events: none;
	}

	.humidity {
		position: absolute;
		bottom: 0;
		left: 0;
		width: 100%;
		height: 60px;
		z-index: 0;
	}

	/* Loading State Styles */
	.celestial-container.loading {
		opacity: 1;
	}

	.loading-fade-in {
		opacity: 0;
		animation: fadeIn 0.3s ease-out forwards;
	}

	@keyframes fadeIn {
		0% {
			opacity: 0;
		}
		100% {
			opacity: 1;
		}
	}

	.loading-earth {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
	}

	.loading-time-section {
		text-align: center;
	}

	.loading-indicator {
		font-size: 0.875rem;
		opacity: 0.6;
		margin-top: 1rem;
		color: var(--text-color, var(--text-secondary));
		text-shadow: 0 1px 2px var(--shadow);
	}

	/* ========================================
	   Weather Condition Animations
	   Visual effects overlay on the earth sphere
	   ======================================== */

	/* Weather Animation Container */
	.weather-animation-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		border-radius: 50%;
		overflow: visible; /* Allow particles to start outside */
		pointer-events: none;
		z-index: 50; /* High z-index to appear above other content */
	}

	/* ======== RAIN & DRIZZLE ======== */
	.rain-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		z-index: 100;
	}

	.raindrop {
		position: absolute;
		top: 0;
		width: 2px;
		background: linear-gradient(to bottom, transparent, rgba(174, 194, 224, 0.8));
		border-radius: 0 0 2px 2px;
		animation: rainFall var(--base-duration, 0.5s) linear infinite, rainGust var(--gust-cycle, 3s) ease-in-out infinite;
		z-index: 100;
	}

	.raindrop.heavy {
		width: 3px;
		background: linear-gradient(to bottom, transparent, rgba(150, 180, 220, 0.9));
	}

	@keyframes rainFall {
		0% {
			transform: translateY(0) translateX(0);
			opacity: 1;
		}
		100% {
			transform: translateY(350px) translateX(var(--wind-travel-x, 0px));
			opacity: 0;
		}
	}

	/* Gust animation oscillates the rain angle */
	@keyframes rainGust {
		0%, 100% {
			/* Base wind */
		}
		50% {
			/* Gust peak - extra travel during gusts */
		}
	}

	/* Apply rotation via a wrapper approach - rain container tilts with wind */
	.rain-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		z-index: 100;
		animation: rainContainerGust var(--gust-cycle, 3s) ease-in-out infinite;
	}

	@keyframes rainContainerGust {
		0%, 100% {
			transform: rotate(var(--rain-angle-base, 0deg));
		}
		50% {
			transform: rotate(var(--rain-angle-gust, 0deg));
		}
	}

	/* ======== SNOW ======== */
	.snow-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		z-index: 100;
		animation: snowContainerGust var(--gust-cycle, 3s) ease-in-out infinite;
	}

	@keyframes snowContainerGust {
		0%, 100% {
			transform: translateX(var(--snow-drift-base, 0px));
		}
		50% {
			transform: translateX(var(--snow-drift-gust, 0px));
		}
	}

	.snowflake {
		position: absolute;
		top: 0;
		color: #fff;
		text-shadow: 
			0 0 4px rgba(255, 255, 255, 0.9),
			0 0 8px rgba(200, 220, 255, 0.6),
			1px 1px 2px rgba(100, 150, 200, 0.4);
		animation: snowFall var(--base-duration, 1.5s) linear infinite;
		filter: drop-shadow(0 0 3px rgba(180, 200, 255, 0.7));
		z-index: 100;
	}

	@keyframes snowFall {
		0% {
			transform: translateY(0) rotate(0deg) translateX(0);
			opacity: 1;
		}
		10% {
			opacity: 1;
		}
		50% {
			transform: translateY(160px) rotate(180deg) translateX(calc(var(--wind-travel-x, 0px) * 0.4));
		}
		90% {
			opacity: 0.8;
		}
		100% {
			transform: translateY(350px) rotate(360deg) translateX(calc(var(--wind-travel-x, 0px) * 0.8));
			opacity: 0;
		}
	}

	/* ======== CLOUDS ======== */
	.clouds-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		z-index: 100;
	}

	.cloud {
		position: absolute;
		background: radial-gradient(ellipse at center, rgba(180, 180, 200, 0.7) 0%, rgba(150, 150, 170, 0.3) 50%, transparent 70%);
		border-radius: 50%;
		filter: blur(8px);
		z-index: 100;
	}

	.cloud-1 {
		width: 120px;
		height: 60px;
		/* Start from center, animation moves it from windward edge */
		top: calc(50% - 30px);
		left: calc(50% - 60px);
		animation: cloudFloat 8s linear infinite;
	}

	.cloud-2 {
		width: 100px;
		height: 50px;
		top: calc(50% - 25px);
		left: calc(50% - 50px);
		animation: cloudFloat 10s linear infinite;
		animation-delay: -3s;
	}

	.cloud-3 {
		width: 80px;
		height: 40px;
		top: calc(50% - 20px);
		left: calc(50% - 40px);
		animation: cloudFloat 7s linear infinite;
		animation-delay: -5s;
	}

	/* Clouds move in full 360° wind direction */
	/* --wind-x: -1 to 1 (positive = blows right/east) */
	/* --wind-y: -1 to 1 (positive = blows up/north, negative = down/south) */
	@keyframes cloudFloat {
		0% {
			/* Start from windward edge (opposite of wind direction) */
			transform: translate(
				calc(var(--wind-x, 0.5) * 200px),
				calc(var(--wind-y, 0) * -100px)
			);
			opacity: 0;
		}
		10% {
			opacity: 0.6;
		}
		90% {
			opacity: 0.6;
		}
		100% {
			/* End at leeward edge (in wind direction) */
			transform: translate(
				calc(var(--wind-x, 0.5) * -200px),
				calc(var(--wind-y, 0) * 100px)
			);
			opacity: 0;
		}
	}

	/* ======== FOG ======== */
	.fog-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		z-index: 100;
	}

	.fog-layer {
		position: absolute;
		width: 200%;
		height: 40%;
		left: -50%;
		background: linear-gradient(
			90deg,
			transparent 0%,
			rgba(180, 180, 195, 0.5) 20%,
			rgba(200, 200, 215, 0.6) 50%,
			rgba(180, 180, 195, 0.5) 80%,
			transparent 100%
		);
		filter: blur(12px);
		z-index: 100;
	}

	.fog-1 {
		top: 15%;
		animation: fogDrift 4s ease-in-out infinite;
	}

	.fog-2 {
		top: 40%;
		animation: fogDrift 5s ease-in-out infinite;
		animation-delay: -2s;
	}

	.fog-3 {
		top: 65%;
		animation: fogDrift 6s ease-in-out infinite;
		animation-delay: -3s;
	}

	/* Fog drifts in 360° wind direction */
	@keyframes fogDrift {
		0%, 100% {
			transform: translate(
				calc(var(--wind-x, 0.3) * 60px),
				calc(var(--wind-y, 0) * -30px)
			);
			opacity: 0.5;
		}
		50% {
			transform: translate(
				calc(var(--wind-x, 0.3) * -60px),
				calc(var(--wind-y, 0) * 30px)
			);
			opacity: 0.7;
		}
	}

	/* ======== THUNDERSTORM ======== */
	.thunderstorm-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		z-index: 100;
		/* Apply gust effect to storm container for rain angle oscillation */
		animation: rainContainerGust var(--gust-cycle, 3s) ease-in-out infinite;
	}

	.storm-rain .raindrop {
		animation: rainFall var(--base-duration, 0.3s) linear infinite;
	}

	.lightning {
		position: absolute;
		top: 10%;
		left: 30%;
		width: 4px;
		height: 80px;
		background: linear-gradient(
			to bottom,
			rgba(255, 255, 200, 0.9),
			rgba(200, 200, 255, 0.7),
			transparent
		);
		opacity: 0;
		animation: lightningFlash 2s ease-in-out infinite;
		z-index: 100;
		clip-path: polygon(
			50% 0%,
			60% 30%,
			80% 30%,
			45% 55%,
			65% 55%,
			30% 100%,
			40% 60%,
			20% 60%,
			55% 35%,
			35% 35%
		);
		transform: scaleX(2) scaleY(1.5);
		filter: blur(1px);
	}

	.lightning-2 {
		left: 60%;
		top: 15%;
		animation-delay: 3s;
		transform: scaleX(-2) scaleY(1.3);
	}

	@keyframes lightningFlash {
		0%, 100% {
			opacity: 0;
		}
		2% {
			opacity: 1;
		}
		4% {
			opacity: 0.3;
		}
		6% {
			opacity: 0.9;
		}
		8% {
			opacity: 0;
		}
		50% {
			opacity: 0;
		}
		52% {
			opacity: 0.8;
		}
		54% {
			opacity: 0;
		}
	}

	/* ======== CLEAR/SUNNY ======== */
	.clear-container {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		overflow: visible;
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 100;
	}

	.sun-rays {
		position: absolute;
		width: 100%;
		height: 100%;
		background: radial-gradient(
			circle at center,
			rgba(255, 220, 150, 0.15) 0%,
			rgba(255, 200, 100, 0.08) 30%,
			transparent 60%
		);
		z-index: 100;
	}

	.earth.weather-clouds {
		animation: cloudDrift 12s ease-in-out infinite;
	}

	@keyframes cloudDrift {
		0%, 100% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 20px -10px 60px rgba(100, 100, 120, 0.06);
		}
		33% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset -15px 5px 70px rgba(90, 90, 110, 0.08);
		}
		66% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 10px 15px 50px rgba(110, 110, 130, 0.06);
		}
	}

	.earth.weather-fog {
		animation: fogHaze 10s ease-in-out infinite;
	}

	@keyframes fogHaze {
		0%, 100% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 0 80px rgba(180, 180, 190, 0.08);
		}
		50% {
			box-shadow: 
				0 8px 40px var(--shadow),
				inset 0 0 100px rgba(200, 200, 210, 0.12);
		}
	}

	.earth.weather-drizzle {
		animation: drizzleShimmer 6s ease-in-out infinite;
	}

	@keyframes drizzleShimmer {
		0%, 100% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 -20px 40px rgba(130, 170, 200, 0.06);
		}
		50% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 -30px 50px rgba(140, 180, 210, 0.10);
		}
	}

	.earth.weather-rain {
		animation: rainRipple 4s ease-in-out infinite;
	}

	@keyframes rainRipple {
		0%, 100% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 -30px 50px rgba(100, 150, 200, 0.08);
		}
		50% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 -40px 60px rgba(110, 160, 210, 0.12);
		}
	}

	.earth.weather-snow {
		animation: snowGlow 7s ease-in-out infinite;
	}

	@keyframes snowGlow {
		0%, 100% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 0 50px rgba(220, 230, 250, 0.06);
		}
		50% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 0 70px rgba(235, 245, 255, 0.10);
		}
	}

	.earth.weather-thunderstorm {
		animation: thunderFlash 8s ease-in-out infinite;
	}

	@keyframes thunderFlash {
		0%, 100% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 -30px 50px rgba(80, 100, 140, 0.08);
		}
		11%, 13% {
			box-shadow: 
				0 8px 40px var(--shadow),
				inset 0 0 100px rgba(200, 210, 255, 0.25);
		}
		12%, 14% {
			box-shadow: 
				0 8px 32px var(--shadow),
				inset 0 -30px 50px rgba(80, 100, 140, 0.08);
		}
		51%, 53% {
			box-shadow: 
				0 8px 36px var(--shadow),
				inset 0 0 80px rgba(180, 190, 240, 0.20);
		}
	}

	/* Reduce motion for users who prefer it - temporarily disabled for testing */
	/*
	@media (prefers-reduced-motion: reduce) {
		.earth.weather-clear,
		.earth.weather-clouds,
		.earth.weather-fog,
		.earth.weather-drizzle,
		.earth.weather-rain,
		.earth.weather-snow,
		.earth.weather-thunderstorm {
			animation: none;
		}
		
		.raindrop,
		.snowflake,
		.cloud,
		.fog-layer,
		.lightning,
		.sun-rays {
			animation: none !important;
			opacity: 0.3;
		}
	}
	*/

	/* 9-Day Forecast Graph */
	.forecast-container {
		display: flex;
		flex-direction: column;
		width: 100%;
		gap: 0;
		padding: 0;
	}

	.forecast-graph-wrapper {
		display: flex;
		align-items: stretch;
		width: 100%;
	}

	.forecast-y-labels {
		position: relative;
		width: 2.5rem;
		min-width: 2.5rem;
		height: 120px;
	}

	.forecast-y-label {
		position: absolute;
		right: 0.35rem;
		transform: translateY(-50%);
		font-size: 0.7rem;
		font-weight: 600;
		color: var(--text-primary);
		font-family: system-ui, -apple-system, sans-serif;
		white-space: nowrap;
	}

	.forecast-graph {
		flex: 1;
		min-width: 0;
		height: 120px;
		padding: 0;
		box-sizing: border-box;
	}

	.forecast-svg {
		width: 100%;
		height: 100%;
		overflow: visible;
	}

	.graph-temp-label {
		font-size: 13px;
		font-weight: 700;
		font-family: system-ui, -apple-system, sans-serif;
	}

	.graph-axis-label {
		font-size: 42px;
		font-weight: 700;
		font-family: system-ui, -apple-system, sans-serif;
		display: none;
	}

	.forecast-days-row {
		display: flex;
		justify-content: space-between;
		width: 100%;
		padding: 0 0 0 2.5rem;
		box-sizing: border-box;
	}

	.forecast-col {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.15rem;
		flex: 1;
		min-width: 0;
		padding: 0.35rem 0 0.25rem;
		transition: background 0.15s ease;
		border-left: 1px solid var(--border);
	}

	.forecast-col:first-child {
		border-left: none;
	}

	.forecast-col:hover {
		background: var(--surface-variant);
	}

	.forecast-col.today .forecast-day-name {
		color: var(--primary-color);
		font-weight: 600;
	}

	.forecast-day-name {
		font-size: 0.8rem;
		font-weight: 500;
		color: var(--text-primary);
		white-space: nowrap;
	}

	.forecast-icons-row {
		display: flex;
		width: 100%;
		padding: 0 0 0 2.5rem;
		box-sizing: border-box;
	}

	.forecast-icon-cell {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		flex: 1;
		min-width: 0;
		gap: 0.1rem;
	}

	.forecast-icon-lg {
		width: 28px;
		height: 28px;
		color: var(--text-secondary);
	}

	.forecast-icon-lg.sun-icon {
		color: #f59e0b;
	}

	.forecast-precip {
		font-size: 0.9rem;
		color: var(--text-secondary);
		text-align: center;
		white-space: nowrap;
		min-height: 0.9rem;
	}

	.forecast-precip.empty {
		visibility: hidden;
	}

	/* Responsive adjustments */
	@media (max-width: 768px) {
		.weather-widget {
			padding: 0.25rem 0.375rem 0.5rem;
			gap: 0.5rem;
		}

		.time {
			font-size: 1.5rem;
		}

		/* NOTE: no .temperature override here — it scales with the globe
		   (clamp on --earth-size); a fixed size reintroduces text overlap.
		   Likewise .forecast-graph keeps its 120px height so the SVG's
		   pixel-space viewBox stays 1:1 with the rendered box. */

		.forecast-day-name {
			font-size: 0.6rem;
		}

		.forecast-icon-lg {
			width: 22px;
			height: 22px;
		}
	}
</style>
