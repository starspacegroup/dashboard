import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Spotify widget', () => {
	it('can be added from the picker and is drawn on the dashboard', () => {
		expect(read('./WidgetPicker.svelte')).toContain("type: 'spotify'");
		expect(read('./ColumnLayout.svelte')).toContain("widget.type === 'spotify'");
		expect(read('./ColumnLayout.svelte')).toContain('widgetComponents.SpotifyWidget');
		expect(read('../../routes/+page.svelte')).toMatch(/const widgetComponents = \{[^}]*\bSpotifyWidget\b/);
	});

	it('asks an unconnected user to connect, without naming server settings', () => {
		const unconnected = read('./SpotifyWidget.svelte').match(/\{:else if connected === false\}([\s\S]*?)\{:else/)?.[1];
		expect(unconnected).toContain('href="/api/spotify/login"');
		expect(unconnected).toContain('Connect your Spotify account');
		expect(unconnected).not.toContain('SPOTIFY_');
	});

	it('offers sign-in under the shared player', () => {
		const offer = read('./SpotifyWidget.svelte').match(/\{#if !loading && canConnect\}([\s\S]*?)\{\/if\}/)?.[1];
		expect(offer).toContain('href="/api/spotify/login"');
		expect(offer).toContain('Connect your own Spotify account');
	});
});
