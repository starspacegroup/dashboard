<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { fade } from 'svelte/transition';
	import { dialog, type ActiveDialog } from '$lib/stores/dialog';

	let panel: HTMLDivElement | undefined;
	let input: HTMLInputElement | undefined;
	let cancelButton: HTMLButtonElement | undefined;
	let confirmButton: HTMLButtonElement | undefined;

	let value = '';
	let error = '';
	let shownId = 0;
	let opener: HTMLElement | null = null;
	let lockedBody = false;
	let previousOverflow = '';

	$: current = $dialog.current;
	$: if (current && current.id !== shownId) begin(current);
	$: if (!current && shownId) end();

	function begin(d: ActiveDialog) {
		// Remember what had focus once, at the start of a run of dialogs.
		if (!shownId) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		shownId = d.id;
		value = d.defaultValue ?? '';
		error = '';
		if (!lockedBody) {
			previousOverflow = document.body.style.overflow;
			document.body.style.overflow = 'hidden';
			lockedBody = true;
		}
		void tick().then(() => {
			if (d.kind === 'prompt') {
				input?.focus();
				input?.select();
			} else if (d.tone === 'danger') {
				// A destructive question starts on the safe answer.
				cancelButton?.focus();
			} else {
				confirmButton?.focus();
			}
		});
	}

	function end() {
		shownId = 0;
		if (lockedBody) {
			document.body.style.overflow = previousOverflow;
			lockedBody = false;
		}
		const back = opener;
		opener = null;
		if (back && document.contains(back)) back.focus();
	}

	function accept() {
		if (!current) return;
		if (current.kind === 'prompt') {
			const problem = current.validate?.(value) ?? null;
			if (problem) {
				error = problem;
				input?.focus();
				return;
			}
			dialog.settle(current.id, value);
		} else {
			dialog.settle(current.id, current.kind === 'confirm' ? true : undefined);
		}
	}

	function cancel() {
		if (current) dialog.dismiss(current.id);
	}

	function onKeydown(event: KeyboardEvent) {
		if (!current) return;
		if (event.key === 'Escape') {
			// Only the dialog closes — not the palette or a settings panel underneath it.
			event.preventDefault();
			event.stopPropagation();
			cancel();
			return;
		}
		if (event.key === 'Tab' && panel) {
			const focusable = [
				...panel.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
			];
			if (focusable.length === 0) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			const active = document.activeElement;
			if (event.shiftKey && (active === first || !panel.contains(active))) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && (active === last || !panel.contains(active))) {
				event.preventDefault();
				first.focus();
			}
		}
	}

	function onBackdrop(event: MouseEvent) {
		if (event.target === event.currentTarget) cancel();
	}

	// Capture phase: runs before the page's own handlers.
	onMount(() => {
		window.addEventListener('keydown', onKeydown, true);
		return () => window.removeEventListener('keydown', onKeydown, true);
	});

	onDestroy(() => {
		if (lockedBody) document.body.style.overflow = previousOverflow;
		dialog.dismissAll();
	});

	$: tone = current?.tone ?? 'default';
	$: kind = current?.kind;
	$: titleText =
		current?.title ??
		(kind === 'confirm' ? 'Are you sure?' : kind === 'prompt' ? 'Enter a value' : 'Notice');
	$: confirmText = current?.confirmLabel ?? (kind === 'confirm' ? 'Confirm' : 'OK');
	$: cancelText = current?.cancelLabel ?? 'Cancel';
	$: glyph = tone === 'danger' ? '!' : kind === 'confirm' ? '?' : kind === 'prompt' ? '✎' : 'i';
</script>

{#if current}
	<!-- svelte-ignore a11y-no-static-element-interactions -->
	<div class="dialog-backdrop" transition:fade={{ duration: 140 }} on:mousedown={onBackdrop}>
		{#key current.id}
			<div
				class="dialog"
				class:danger={tone === 'danger'}
				bind:this={panel}
				role={kind === 'alert' ? 'alertdialog' : 'dialog'}
				aria-modal="true"
				aria-labelledby="dialog-title-{current.id}"
				aria-describedby={current.message ? `dialog-message-${current.id}` : undefined}
			>
				<div class="dialog-head">
					<span class="dialog-glyph" aria-hidden="true">{glyph}</span>
					<h2 id="dialog-title-{current.id}">{titleText}</h2>
				</div>

				{#if current.message}
					<p class="dialog-message" id="dialog-message-{current.id}">{current.message}</p>
				{/if}

				<form on:submit|preventDefault={accept}>
					{#if kind === 'prompt'}
						<input
							class="dialog-input"
							class:invalid={!!error}
							bind:this={input}
							bind:value
							on:input={() => (error = '')}
							placeholder={current.placeholder ?? ''}
							autocomplete="off"
							spellcheck="false"
							aria-invalid={error ? 'true' : undefined}
							aria-describedby={error ? `dialog-error-${current.id}` : undefined}
						/>
						{#if error}
							<p class="dialog-error" id="dialog-error-{current.id}" role="alert">{error}</p>
						{/if}
					{/if}

					<div class="dialog-actions">
						{#if kind !== 'alert'}
							<button type="button" class="btn" bind:this={cancelButton} on:click={cancel}>
								{cancelText}
							</button>
						{/if}
						<button type="submit" class="btn primary" class:danger={tone === 'danger'} bind:this={confirmButton}>
							{confirmText}
						</button>
					</div>
				</form>
			</div>
		{/key}
	</div>
{/if}

<style>
	.dialog-backdrop {
		position: fixed;
		inset: 0;
		z-index: 10000; /* above the palette, settings panels and the alert modal */
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
		background: var(--surface-overlay-strong);
		-webkit-backdrop-filter: blur(6px);
		backdrop-filter: blur(6px);
		overscroll-behavior: contain;
	}

	.dialog {
		width: 100%;
		max-width: 26rem;
		max-height: calc(100vh - 2rem);
		overflow-y: auto;
		padding: 1.5rem;
		background: var(--surface);
		color: var(--text-primary);
		border: 1px solid var(--border);
		border-radius: var(--radius-modal);
		box-shadow: var(--shadow-modal);
		animation: dialog-in 170ms var(--ease-out);
	}

	@keyframes dialog-in {
		from {
			opacity: 0;
			transform: translateY(8px) scale(0.97);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}

	.dialog-head {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.dialog-glyph {
		flex: none;
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 50%;
		font-weight: 800;
		font-size: 1rem;
		color: var(--primary-color);
		background: var(--primary-color-light);
	}

	.dialog.danger .dialog-glyph {
		color: var(--error);
		background: var(--error-bg);
	}

	h2 {
		margin: 0;
		font-size: 1.125rem;
		font-weight: 700;
		line-height: 1.3;
		overflow-wrap: anywhere;
	}

	.dialog-message {
		margin: 0.875rem 0 0;
		color: var(--text-secondary);
		font-size: 0.95rem;
		line-height: 1.55;
		white-space: pre-line; /* keeps the caller's line breaks; never parsed as HTML */
		overflow-wrap: anywhere;
	}

	form {
		margin: 0;
	}

	.dialog-input {
		display: block;
		width: 100%;
		margin-top: 1rem;
		padding: 0.65rem 0.8rem;
		font: inherit;
		color: var(--text-primary);
		background: var(--background);
		border: 1px solid var(--border);
		border-radius: var(--radius-control);
		box-sizing: border-box;
	}

	.dialog-input:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 1px;
	}

	.dialog-input.invalid {
		border-color: var(--error);
	}

	.dialog-error {
		margin: 0.4rem 0 0;
		font-size: 0.85rem;
		color: var(--error);
	}

	.dialog-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.6rem;
		margin-top: 1.5rem;
	}

	.btn {
		min-width: 5.5rem;
		padding: 0.6rem 1.1rem;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
		color: var(--text-primary);
		background: var(--surface-variant);
		border: 1px solid var(--border);
		border-radius: var(--radius-control);
		text-transform: none;
		transition: background var(--transition-fast) var(--ease-out);
	}

	.btn:hover {
		background: var(--surface-container-high);
	}

	.btn.primary {
		color: var(--surface);
		background: var(--primary-color);
		border-color: transparent;
	}

	.btn.primary:hover {
		background: var(--primary-color-hover);
	}

	.btn.primary.danger {
		background: var(--error);
	}

	.btn.primary.danger:hover {
		background: var(--error);
		filter: brightness(0.9);
	}

	.btn:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 2px;
	}

	.btn.primary.danger:focus-visible {
		outline-color: var(--error);
	}

	/* Phones: a bottom sheet, buttons full width, thumb-reachable. */
	@media (max-width: 480px) {
		.dialog-backdrop {
			align-items: flex-end;
			padding: 0;
		}

		.dialog {
			max-width: none;
			border-radius: var(--radius-modal) var(--radius-modal) 0 0;
			padding-bottom: calc(1.5rem + env(safe-area-inset-bottom));
			animation-name: dialog-sheet-in;
		}

		.dialog-actions {
			flex-direction: column-reverse;
		}

		.btn {
			width: 100%;
			padding: 0.8rem 1rem;
		}
	}

	@keyframes dialog-sheet-in {
		from {
			transform: translateY(100%);
		}
		to {
			transform: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dialog {
			animation: none;
		}
	}
</style>
