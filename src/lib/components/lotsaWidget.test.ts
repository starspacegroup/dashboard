import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import LotsaWidget from './LotsaWidget.svelte';
import DataTableWidget from './DataTableWidget.svelte';

// SvelteKit sets the page per request; there is no request here.
vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://localhost/') }) };
});

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

type Ssr = { render: () => { html: string } };
const draw = (component: unknown) => (component as Ssr).render().html;

describe('Lotsa widget', () => {
	it('can be added from the picker and is drawn on the dashboard', () => {
		expect(read('./WidgetPicker.svelte')).toContain("type: 'lotsa'");
		expect(read('./ColumnLayout.svelte')).toContain("widget.type === 'lotsa'");
		expect(read('./ColumnLayout.svelte')).toContain('widgetComponents.LotsaWidget');
		expect(read('../../routes/+page.svelte')).toMatch(/const widgetComponents = \{[^}]*\bLotsaWidget\b/);
	});

	it('shows the data table', () => {
		const html = draw(LotsaWidget);
		for (const text of ['Time Information', 'Celestial Information', 'Moon Phase', 'System Information']) {
			expect(html).toContain(text);
		}
		// No weather cache: it asks for a Weather widget and shows no readings.
		expect(html).toContain('Add a Weather widget');
		expect(html).not.toContain('Humidity');
	});

	it('keeps the table on saved data-table widgets, which the picker no longer offers', () => {
		expect(draw(DataTableWidget)).toContain('Time Information');
		expect(read('./WidgetPicker.svelte')).not.toContain("type: 'data-table'");
	});
});
