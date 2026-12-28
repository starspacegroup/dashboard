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
});
