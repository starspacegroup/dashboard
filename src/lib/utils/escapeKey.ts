/** Put this attribute on the root of anything that Escape should close. */
export const ESCAPE_LAYER_SELECTOR = '[data-escape-layer]';

/**
 * Escape opens the command palette only when there was nothing to close.
 *
 * A panel's own window listener cannot stop the global one (same target), so the
 * global side looks first: `capture` runs before any panel has closed itself and
 * remembers whether one was open, `bubble` then opens the palette or stays out.
 */
export function paletteEscape(options: {
	layerOpen: () => boolean;
	paletteOpen: () => boolean;
	openPalette: () => void;
}) {
	let hadLayer = false;
	return {
		capture(event: { key: string }) {
			if (event.key === 'Escape') hadLayer = options.layerOpen();
		},
		bubble(event: { key: string; preventDefault: () => void }) {
			if (event.key !== 'Escape' || hadLayer || options.paletteOpen()) return;
			event.preventDefault();
			options.openPalette();
		}
	};
}
