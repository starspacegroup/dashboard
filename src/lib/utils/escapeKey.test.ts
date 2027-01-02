import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { paletteEscape } from './escapeKey';

/** One key press: the panel closes itself between the two global listeners. */
function press(key: string, layer: boolean, palette: boolean) {
	let layerOpen = layer;
	let opened = false;
	let prevented = false;
	const handler = paletteEscape({
		layerOpen: () => layerOpen,
		paletteOpen: () => palette,
		openPalette: () => (opened = true)
	});
	const event = { key, preventDefault: () => (prevented = true) };
	handler.capture(event);
	if (key === 'Escape') layerOpen = false;
	handler.bubble(event);
	return { opened, prevented };
}

describe('paletteEscape', () => {
	it('opens the palette only for Escape with nothing open', () => {
		fc.assert(
			fc.property(
				fc.oneof(fc.constant('Escape'), fc.string()),
				fc.boolean(),
				fc.boolean(),
				(key, layer, palette) => {
					const expected = key === 'Escape' && !layer && !palette;
					expect(press(key, layer, palette)).toEqual({ opened: expected, prevented: expected });
				}
			)
		);
	});

	// Every panel that closes on Escape must say it is there.
	it.each([
		'SettingsModal',
		'WeatherWidgetSettings',
		'CloudflareWidgetSettings',
		'NebulaKitWidgetSettings',
		'LayoutPicker',
		'WidgetPicker',
		'UserDropdown'
	])('%s is marked as an Escape layer', (name) => {
		const source = readFileSync(`src/lib/components/${name}.svelte`, 'utf8');
		expect(source).toContain('data-escape-layer');
	});
});
