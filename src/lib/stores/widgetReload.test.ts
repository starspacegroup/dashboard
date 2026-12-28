import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import * as fc from 'fast-check';
import { widgets, sections, gridColumns } from './widgets';

const saved = new Map<string, string>();
const storage = {
	getItem: (k: string) => saved.get(k) ?? null,
	setItem: (k: string, v: string) => void saved.set(k, v),
	removeItem: (k: string) => void saved.delete(k)
};

const ids = () =>
	get(widgets)
		.map((w) => w.id)
		.sort();

/** What a page reload does, in the order +page.svelte does it. */
function reload() {
	gridColumns.load();
	sections.load();
	widgets.load();
}

const add = (id: string) =>
	widgets.addWidget({
		id,
		type: 'calendar',
		title: id,
		section: 0,
		order: 0,
		size: { width: 0, height: 0 }
	});

describe('widgets after a reload', () => {
	beforeEach(() => {
		saved.clear();
		vi.stubGlobal('window', { dispatchEvent: () => true });
		vi.stubGlobal('localStorage', storage);
		sections.reset();
		widgets.reset();
	});

	it('keeps a removal made while the layout had another shape', () => {
		sections.resizeSection(3, 1);
		sections.resizeSection(0, 2);
		sections.resizeSection(0, 1);
		add('extra');
		sections.resizeSection(0, 2);
		widgets.removeWidget('extra');
		sections.resizeSection(0, 1);

		reload();

		expect(ids()).not.toContain('extra');
	});

	it('are the ones on screen before it, after any mix of edits', () => {
		const op = fc.oneof(
			fc.record({ kind: fc.constant('add' as const) }),
			fc.record({ kind: fc.constant('remove' as const), at: fc.nat(20) }),
			fc.record({
				kind: fc.constant('resize' as const),
				section: fc.integer({ min: 0, max: 3 }),
				span: fc.integer({ min: 1, max: 4 })
			}),
			fc.record({
				kind: fc.constant('move' as const),
				section: fc.integer({ min: 0, max: 3 }),
				column: fc.integer({ min: 1, max: 4 })
			})
		);

		fc.assert(
			fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
				saved.clear();
				sections.reset();
				widgets.reset();
				let n = 0;
				for (const o of ops) {
					if (o.kind === 'add') add(`new-${n++}`);
					else if (o.kind === 'remove') {
						const list = get(widgets);
						if (list.length) widgets.removeWidget(list[o.at % list.length].id);
					} else if (o.kind === 'resize') sections.resizeSection(o.section, o.span);
					else sections.moveSection(o.section, o.column);
				}
				const before = get(widgets);

				reload();

				expect(get(widgets)).toEqual(before);
			})
		);
	});
});
