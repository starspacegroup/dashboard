import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { get } from 'svelte/store';
import { dialog, enqueue, advance, dismissedValue, type ActiveDialog, type DialogState } from './dialog';

const fake = (id: number, kind: ActiveDialog['kind'] = 'confirm'): ActiveDialog => ({
	id,
	kind,
	resolve: () => {}
});

describe('dialog store', () => {
	beforeEach(() => {
		vi.stubGlobal('document', {});
		dialog.dismissAll();
	});

	it('confirm resolves true when accepted, false when dismissed', async () => {
		const yes = dialog.confirm({ title: 'a' });
		dialog.settle(get(dialog).current!.id, true);
		expect(await yes).toBe(true);

		const no = dialog.confirm({ title: 'b' });
		dialog.dismiss(get(dialog).current!.id);
		expect(await no).toBe(false);
	});

	it('alert resolves undefined and prompt resolves a string or null', async () => {
		const a = dialog.alert({ message: 'hi' });
		dialog.settle(get(dialog).current!.id, undefined);
		expect(await a).toBeUndefined();

		const p = dialog.prompt({ title: 'name' });
		dialog.settle(get(dialog).current!.id, 'Ada');
		expect(await p).toBe('Ada');

		const c = dialog.prompt({ title: 'name' });
		dialog.dismiss(get(dialog).current!.id);
		expect(await c).toBeNull();
	});

	it('shows one at a time, in the order asked', async () => {
		const order: string[] = [];
		const first = dialog.confirm({ title: 'first' }).then(() => order.push('first'));
		const second = dialog.confirm({ title: 'second' }).then(() => order.push('second'));
		expect(get(dialog).current?.title).toBe('first');
		expect(get(dialog).queue).toHaveLength(1);
		dialog.settle(get(dialog).current!.id, true);
		expect(get(dialog).current?.title).toBe('second');
		dialog.settle(get(dialog).current!.id, true);
		await Promise.all([first, second]);
		expect(order).toEqual(['first', 'second']);
		expect(get(dialog).current).toBeNull();
	});

	it('ignores a stale id and a double settle', async () => {
		const p = dialog.confirm({});
		const id = get(dialog).current!.id;
		dialog.settle(id, true);
		dialog.settle(id, false); // already settled
		dialog.dismiss(id + 99);
		expect(await p).toBe(true);
	});

	it('dismissAll settles current and queued with their "no" values', async () => {
		const a = dialog.confirm({});
		const b = dialog.alert({});
		const c = dialog.prompt({});
		dialog.dismissAll();
		expect(await a).toBe(false);
		expect(await b).toBeUndefined();
		expect(await c).toBeNull();
		expect(get(dialog)).toEqual({ current: null, queue: [] });
	});

	it('answers "no" at once when there is no document (SSR)', async () => {
		vi.stubGlobal('document', undefined);
		expect(await dialog.confirm({})).toBe(false);
		expect(await dialog.prompt({})).toBeNull();
		expect(get(dialog).current).toBeNull();
	});

	it('caps a runaway queue instead of stacking forever', async () => {
		for (let i = 0; i < 60; i++) void dialog.alert({});
		expect(get(dialog).queue.length).toBeLessThanOrEqual(20);
		dialog.dismissAll();
	});
});

describe('queue steps (properties)', () => {
	const kinds = fc.constantFrom<ActiveDialog['kind']>('alert', 'confirm', 'prompt');

	it('draining a queue yields every dialog exactly once, in order', () => {
		fc.assert(
			fc.property(fc.array(kinds, { maxLength: 30 }), (ks) => {
				let state: DialogState = { current: null, queue: [] };
				ks.forEach((k, i) => (state = enqueue(state, fake(i, k))));
				const seen: number[] = [];
				while (state.current) {
					seen.push(state.current.id);
					state = advance(state);
				}
				expect(seen).toEqual(ks.map((_, i) => i));
				expect(state.queue).toEqual([]);
			})
		);
	});

	it('enqueue never replaces the dialog on show', () => {
		fc.assert(
			fc.property(fc.array(kinds, { minLength: 1, maxLength: 20 }), (ks) => {
				let state: DialogState = { current: null, queue: [] };
				ks.forEach((k, i) => (state = enqueue(state, fake(i, k))));
				expect(state.current?.id).toBe(0);
			})
		);
	});

	it('dismissed values are the "no" answers', () => {
		expect(dismissedValue('alert')).toBeUndefined();
		expect(dismissedValue('confirm')).toBe(false);
		expect(dismissedValue('prompt')).toBeNull();
	});
});
