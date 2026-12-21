import { writable, type Readable } from 'svelte/store';

/**
 * The app's own replacement for the browser's alert(), confirm() and prompt().
 *
 *   await dialog.alert({ title, message })            // resolves when dismissed
 *   if (await dialog.confirm({ title, tone: 'danger' })) …   // true / false
 *   const name = await dialog.prompt({ title })        // string, or null if cancelled
 *
 * Every call returns a promise that ALWAYS settles: dismissing (Escape, backdrop,
 * Cancel) resolves to the "no" value (`undefined`, `false`, `null`), never rejects
 * and never hangs. Calls made while one dialog is up queue and show one at a time,
 * in order. `DialogHost` (mounted once in the root layout) renders the current one.
 */

export type DialogKind = 'alert' | 'confirm' | 'prompt';
export type DialogTone = 'default' | 'danger';

export interface DialogOptions {
	title?: string;
	/** Plain text. Newlines are kept; it is never parsed as HTML. */
	message?: string;
	/** Defaults: "OK" for alert/prompt, "Confirm" for confirm (or "Delete" is passed by the caller). */
	confirmLabel?: string;
	/** confirm/prompt only. Default "Cancel". */
	cancelLabel?: string;
	/** `danger` makes the confirm button red and focuses Cancel first. */
	tone?: DialogTone;
	/** prompt only */
	placeholder?: string;
	defaultValue?: string;
	/** prompt only: return an error message to block submitting, or null if fine. */
	validate?: (value: string) => string | null;
}

export interface ActiveDialog extends DialogOptions {
	id: number;
	kind: DialogKind;
	resolve: (value: unknown) => void;
}

export interface DialogState {
	current: ActiveDialog | null;
	queue: ActiveDialog[];
}

const MAX_QUEUE = 20;
const initial = (): DialogState => ({ current: null, queue: [] });

/** The value a dismissed dialog resolves to. */
export function dismissedValue(kind: DialogKind): undefined | false | null {
	return kind === 'alert' ? undefined : kind === 'confirm' ? false : null;
}

/** Pure state step: add a dialog; it becomes current when nothing is showing. */
export function enqueue(state: DialogState, d: ActiveDialog): DialogState {
	if (!state.current) return { current: d, queue: state.queue };
	return { current: state.current, queue: [...state.queue, d] };
}

/** Pure state step: drop the current dialog and promote the next one. */
export function advance(state: DialogState): DialogState {
	const [next, ...rest] = state.queue;
	return { current: next ?? null, queue: rest };
}

function createDialogStore() {
	const store = writable<DialogState>(initial());
	let state = initial();
	let nextId = 1;
	store.subscribe((s) => (state = s));

	function open<T>(kind: DialogKind, options: DialogOptions): Promise<T> {
		// No document (SSR, or a test without a DOM): nothing can be shown, so answer "no".
		if (typeof document === 'undefined') return Promise.resolve(dismissedValue(kind) as T);
		// A runaway loop must not stack hundreds of dialogs.
		if (state.queue.length >= MAX_QUEUE) return Promise.resolve(dismissedValue(kind) as T);
		return new Promise<T>((resolve) => {
			store.update((s) =>
				enqueue(s, { ...options, id: nextId++, kind, resolve: resolve as (v: unknown) => void })
			);
		});
	}

	/** Settle the dialog with this id (a stale id — already settled — is ignored). */
	function settle(id: number, value: unknown) {
		const cur = state.current;
		if (!cur || cur.id !== id) return;
		store.update(advance);
		cur.resolve(value);
	}

	/** Dismiss the current dialog the way Escape would. */
	function dismiss(id: number) {
		const cur = state.current;
		if (cur && cur.id === id) settle(id, dismissedValue(cur.kind));
	}

	/** Dismiss everything, current and queued (unmount, sign-out). */
	function dismissAll() {
		const all = [...(state.current ? [state.current] : []), ...state.queue];
		store.set(initial());
		for (const d of all) d.resolve(dismissedValue(d.kind));
	}

	return {
		subscribe: store.subscribe as Readable<DialogState>['subscribe'],
		alert: (options: DialogOptions) => open<void>('alert', options),
		confirm: (options: DialogOptions) => open<boolean>('confirm', options),
		prompt: (options: DialogOptions) => open<string | null>('prompt', options),
		settle,
		dismiss,
		dismissAll
	};
}

export const dialog = createDialogStore();
