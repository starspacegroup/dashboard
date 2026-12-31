import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
	calculateSectionRows,
	layoutForColumns,
	scaleSectionsToColumns,
	type OriginalLayout
} from './widgets';

const sec = (id: number, gridColumn: number, gridColumnSpan: number) => ({
	id,
	gridColumn,
	gridColumnSpan,
	gridRow: 1
});

describe('scaleSectionsToColumns', () => {
	it('keeps each section its share of the width', () => {
		const halves = [sec(0, 1, 2), sec(1, 3, 2)];
		expect(scaleSectionsToColumns(halves, 4, 6)).toMatchObject([
			{ gridColumn: 1, gridColumnSpan: 3 },
			{ gridColumn: 4, gridColumnSpan: 3 }
		]);
		expect(scaleSectionsToColumns(halves, 4, 2)).toMatchObject([
			{ gridColumn: 1, gridColumnSpan: 1 },
			{ gridColumn: 2, gridColumnSpan: 1 }
		]);
	});

	it('never shrinks a section to nothing or past the edge', () => {
		const quarters = [sec(0, 1, 1), sec(1, 2, 1), sec(2, 3, 1), sec(3, 4, 1)];
		for (const s of scaleSectionsToColumns(quarters, 4, 3)) {
			expect(s.gridColumnSpan).toBeGreaterThanOrEqual(1);
			expect(s.gridColumn + s.gridColumnSpan - 1).toBeLessThanOrEqual(3);
		}
		expect(scaleSectionsToColumns(quarters, 4, 1).every((s) => s.gridColumn === 1)).toBe(true);
	});
});

describe('calculateSectionRows with a column count', () => {
	it('places sections in columns 5 and 6 of a six-column grid', () => {
		const packed = calculateSectionRows([sec(0, 1, 4), sec(1, 5, 1), sec(2, 6, 1)], 6);
		expect(packed.map((s) => [s.gridColumn, s.gridRow])).toEqual([
			[1, 1],
			[5, 1],
			[6, 1]
		]);
	});

	it('stacks sections that share a column after narrowing', () => {
		const packed = calculateSectionRows(
			scaleSectionsToColumns([sec(0, 1, 1), sec(1, 2, 1), sec(2, 3, 1), sec(3, 4, 1)], 4, 2),
			2
		);
		const cells = packed.map((s) => `${s.gridColumn}:${s.gridRow}`);
		expect(new Set(cells).size).toBe(cells.length);
	});
});

describe('layoutForColumns', () => {
	it('restores the original layout when the count goes back', () => {
		const quarters = [sec(0, 1, 1), sec(1, 2, 1), sec(2, 3, 1), sec(3, 4, 1)];
		const narrow = layoutForColumns(quarters, 4, 2, null);
		expect(narrow.original).toEqual({ columns: 4, sections: quarters });
		const wider = layoutForColumns(narrow.sections, 2, 3, narrow.original);
		expect(layoutForColumns(wider.sections, 3, 4, wider.original).sections).toEqual(quarters);
	});

	it('ignores an original whose sections are not the current ones', () => {
		const stale = { columns: 4, sections: [sec(9, 1, 4)] };
		const current = [sec(0, 1, 2)];
		expect(layoutForColumns(current, 2, 4, stale).original).toEqual({ columns: 2, sections: current });
	});

	it('keeps a rearrangement that another device made to the same sections', () => {
		const quarters = [sec(0, 1, 1), sec(1, 2, 1), sec(2, 3, 1), sec(3, 4, 1)];
		const narrow = layoutForColumns(quarters, 4, 2, null);
		// Synced in from elsewhere: same ids, section 0 now spans both columns.
		const synced = calculateSectionRows(
			narrow.sections.map((s) => (s.id === 0 ? { ...s, gridColumnSpan: 2 } : s)),
			2
		);
		const back = layoutForColumns(synced, 2, 4, narrow.original);
		expect(back.original).toEqual({ columns: 2, sections: synced });
		expect(back.sections.find((s) => s.id === 0)?.gridColumnSpan).toBe(4);
	});

	it('restores any layout after any chain of column counts, as saved and reloaded', () => {
		const columns = fc.integer({ min: 1, max: 6 });
		const layout = fc
			.array(fc.record({ col: columns, span: columns }), { minLength: 1, maxLength: 8 })
			.map((list) => calculateSectionRows(list.map((s, i) => sec(i, s.col, s.span)), 6));
		fc.assert(
			fc.property(layout, fc.array(columns, { minLength: 1, maxLength: 5 }), (start, counts) => {
				let current = start;
				let saved: OriginalLayout | null = null;
				let from = 6;
				for (const to of [...counts, 6]) {
					const next = layoutForColumns(current, from, to, saved);
					// loadSections packs again on the way back in
					current = calculateSectionRows(next.sections, to);
					saved = next.original;
					from = to;
				}
				const cells = (list: typeof start) => [...list].sort((a, b) => a.id - b.id);
				expect(cells(current)).toEqual(cells(start));
			})
		);
	});
});
