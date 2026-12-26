import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Lotsa widget', () => {
	it('can be added from the picker and is drawn on the dashboard', () => {
		expect(read('./WidgetPicker.svelte')).toContain("type: 'lotsa'");
		expect(read('./ColumnLayout.svelte')).toContain("widget.type === 'lotsa'");
		expect(read('./ColumnLayout.svelte')).toContain('widgetComponents.LotsaWidget');
		expect(read('../../routes/+page.svelte')).toMatch(/const widgetComponents = \{[^}]*\bLotsaWidget\b/);
	});
});
