import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('../components/', import.meta.url);

describe('live titles', () => {
	// A literal id titles one particular widget: a second widget of that type
	// gets nothing, and the calendar once wrote every date to `calendar-1`.
	it('are keyed by the widget instance, never a literal id', () => {
		const offenders = readdirSync(dir)
			.filter((name) => name.endsWith('.svelte'))
			.filter((name) =>
				/(set|clear)LiveTitle\(\s*['"`]/.test(readFileSync(new URL(name, dir), 'utf8'))
			);

		expect(offenders).toEqual([]);
	});
});
