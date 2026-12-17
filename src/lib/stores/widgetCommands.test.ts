import { describe, it, expect, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

import type { Widget } from '$lib/types/widget';

const w = (id: string, type: Widget['type'], title: string, section: number, order: number): Widget => ({
	id, type, title, section, order, size: { width: 1, height: 1 }
});

describe('widget commands', () => {
	it('makes one command per widget, in page order, and each runs go() with that widget id', async () => {
		const { widgetCommands, widgetCommandId } = await import('./widgetCommands');
		const go = vi.fn();
		const list = [w('c', 'crypto', 'Bitcoin', 1, 0), w('a', 'weather', 'Phoenix', 0, 1), w('b', 'calendar', 'Calendar', 0, 0)];
		const cmds = widgetCommands(list, go);
		expect(cmds.map((c) => c.id)).toEqual(['b', 'a', 'c'].map(widgetCommandId));
		expect(cmds.every((c) => c.category === 'navigation')).toBe(true);
		cmds[1].execute();
		expect(go).toHaveBeenCalledWith('a');
	});

	it('finds a widget by its kind as well as its title', async () => {
		const { widgetCommands } = await import('./widgetCommands');
		const [c] = widgetCommands([w('a', 'github-pull-requests', 'Acme', 0, 0)], () => {});
		expect(`${c.name} ${c.description}`.toLowerCase()).toContain('pull requests');
		expect(c.name).toContain('Acme');
	});

	it('a widget is found by the title it shows on screen, not only the saved one', async () => {
		const { widgetCommands, liveTitleText } = await import('./widgetCommands');
		const live = (id: string) => liveTitleText(id === 'a' ? [{ text: 'LAS VEGAS - 38°F' }, { text: ' · 4:25 AM' }] : undefined);
		const [c] = widgetCommands([w('a', 'weather', 'Weather', 0, 0)], () => {}, live);
		expect(c.resolve!().name).toBe('Go to widget: LAS VEGAS - 38°F · 4:25 AM');
		expect(c.resolve!().name!.toLowerCase()).toContain('las vegas');
		const [d] = widgetCommands([w('b', 'weather', 'Weather', 0, 0)], () => {}, live);
		expect(d.resolve!().name).toBe('Go to widget: Weather');
	});

	it('ids are unique even when two widgets share a title', async () => {
		const { widgetCommands } = await import('./widgetCommands');
		const cmds = widgetCommands([w('a', 'weather', 'Weather', 0, 0), w('b', 'weather', 'Weather', 0, 1)], () => {});
		expect(new Set(cmds.map((c) => c.id)).size).toBe(2);
	});

	it('every widget type has kind words', async () => {
		const src = (await import('node:fs')).readFileSync(new URL('../types/widget.ts', import.meta.url), 'utf8');
		const types = [...(src.match(/type: ([^;]+);/)![1].matchAll(/'([^']+)'/g))].map((m) => m[1]);
		const { widgetCommands } = await import('./widgetCommands');
		for (const t of types) {
			const [c] = widgetCommands([w('x', t as Widget['type'], 'T', 0, 0)], () => {});
			expect(c.description.startsWith('undefined')).toBe(false);
			expect(c.description).not.toBe(` · section 1`);
		}
	});
});
