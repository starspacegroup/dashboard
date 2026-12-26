<script lang="ts">
	import WeatherWidget from '$lib/components/WeatherWidget.svelte';
	import TrafficWidget from '$lib/components/TrafficWidget.svelte';
	import CalendarWidget from '$lib/components/CalendarWidget.svelte';
	import GithubWidget from '$lib/components/GithubWidget.svelte';
	import OrganizationProjectsWidget from '$lib/components/OrganizationProjectsWidget.svelte';
	import GithubProjectsWidget from '$lib/components/GithubProjectsWidget.svelte';
	import GithubPullRequestsWidget from '$lib/components/GithubPullRequestsWidget.svelte';
	import DataTableWidget from '$lib/components/DataTableWidget.svelte';
	import LotsaWidget from '$lib/components/LotsaWidget.svelte';
	import CopilotUsageWidget from '$lib/components/CopilotUsageWidget.svelte';
	import CryptoWidget from '$lib/components/CryptoWidget.svelte';
	import GoogleAnalyticsWidget from '$lib/components/GoogleAnalyticsWidget.svelte';
	import CloudflareWidget from '$lib/components/CloudflareWidget.svelte';
	import NebulaKitWidget from '$lib/components/NebulaKitWidget.svelte';
	import StatsSummaryWidget from '$lib/components/StatsSummaryWidget.svelte';
	import SpotifyWidget from '$lib/components/SpotifyWidget.svelte';
	import InternetHealthWidget from '$lib/components/InternetHealthWidget.svelte';
	import SpacetimeClockWidget from '$lib/components/SpacetimeClockWidget.svelte';
	import ColumnLayout from '$lib/components/ColumnLayout.svelte';
	import { widgets, sections } from '$lib/stores/widgets';
	import { startSync } from '$lib/stores/sync';
	import { commands } from '$lib/stores/commands';
	import { invalidateAll } from '$app/navigation';
	import { signOut } from '@auth/sveltekit/client';
	import { onMount, onDestroy } from 'svelte';

	export let data;

	// Component mapping for ColumnLayout
	const widgetComponents = {
		WeatherWidget,
		TrafficWidget,
		CalendarWidget,
		GithubWidget,
		OrganizationProjectsWidget,
		GithubProjectsWidget,
		GithubPullRequestsWidget,
		DataTableWidget,
		LotsaWidget,
		CopilotUsageWidget,
		CryptoWidget,
		GoogleAnalyticsWidget,
		CloudflareWidget,
		NebulaKitWidget,
		StatsSummaryWidget,
		SpotifyWidget,
		InternetHealthWidget,
		SpacetimeClockWidget
	};

	let isWidgetPickerOpen = false;

	let isLayoutPickerOpen = false;

	let refreshInterval: ReturnType<typeof setInterval>;
	let stopSync: (() => void) | null = null;

	// If the server detected an expired/invalid token, sign out so the user re-authenticates
	$: if (data.tokenError) {
		signOut({ callbackUrl: '/signin' });
	}

	// Load data on mount
	onMount(() => {
		widgets.load();
		sections.load();

		// Pull/push dashboard state to the server so all instances stay in
		// sync. Keyed to the signed-in user so accounts sharing a browser
		// never see or overwrite each other's state.
		const userId = data.user?.login ?? data.user?.email ?? '';
		stopSync = startSync(userId);

		// Refresh GitHub data every 5 minutes so widgets stay current. Only while
		// the tab is actually visible — a backgrounded tab refetching forever
		// spends GitHub rate limit on data nobody is looking at. (stores/sync.ts
		// guards its pulls the same way.)
		refreshInterval = setInterval(() => {
			if (document.visibilityState === 'visible') invalidateAll();
		}, 5 * 60 * 1000);

		// Add command to open widget picker
		commands.addCommand({
			id: 'add-widget',
			name: 'Add Widget',
			description: 'Add a new widget to your dashboard',
			category: 'custom',
			execute: () => {
				isWidgetPickerOpen = true;
			}
		});

		// Add command to open layout picker
		commands.addCommand({
			id: 'change-layout',
			name: 'Change Layout',
			description: 'Change the dashboard layout',
			category: 'custom',
			execute: () => {
				isLayoutPickerOpen = true;
			}
		});
	});

	onDestroy(() => {
		// Clean up commands and refresh interval when component unmounts
		commands.removeCommand('add-widget');
		commands.removeCommand('change-layout');
		if (refreshInterval) clearInterval(refreshInterval);
		if (stopSync) stopSync();
	});

	function closeWidgetPicker() {
		isWidgetPickerOpen = false;
	}

	function closeLayoutPicker() {
		isLayoutPickerOpen = false;
	}
</script>

<svelte:head>
	<title>Dashboard</title>
	<meta name="description" content="Personal dashboard with widgets" />
</svelte:head>

<div class="dashboard">
	<ColumnLayout 
		{widgetComponents} 
		{data} 
		{isWidgetPickerOpen}
		{isLayoutPickerOpen}
		onWidgetPickerClose={closeWidgetPicker}
		onLayoutPickerClose={closeLayoutPicker}
	/>
</div>

<style>
	.dashboard {
		width: 100%;
		max-width: 100vw;
		min-height: calc(100vh - 100px);
		position: relative;
		overflow-y: auto;
		overflow-x: hidden;
		box-sizing: border-box;
	}
</style>
