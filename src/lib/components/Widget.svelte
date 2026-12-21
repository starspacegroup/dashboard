<script lang="ts">
	import type { Widget } from '$lib/types/widget';
	import { widgets, isDraggingAny } from '$lib/stores/widgets';
	import { liveTitles } from '$lib/stores/liveTitles';
	import type { LiveTitle } from '$lib/stores/liveTitles';
	import { dialog } from '$lib/stores/dialog';
	import { widgetAlerts, alertColorFor } from '$lib/stores/widgetAlerts';
	import { createEventDispatcher, onDestroy } from 'svelte';
	import AlertIcon from './AlertIcon.svelte';

	export let widget: Widget;
	export let onSettingsClick: (() => void) | undefined = undefined;

	// An active alert in the widget's content tints the frame. This is the only
	// alert signal that survives collapsing, since the body is display:none.
	$: alerts = $widgetAlerts[widget.id] ?? [];
	$: topAlert = alerts[0];
	$: alertColor = topAlert ? alertColorFor(topAlert.severity) : '';

	// A live title may be segmented so a widget can tint part of it (weather
	// colours the temperature by how hot it is). Normalise to segments here so
	// the template has one shape to render.
	$: displayTitle = ($liveTitles[widget.id] ?? widget.title) as LiveTitle;
	$: titleSegments = Array.isArray(displayTitle) ? displayTitle : [{ text: displayTitle }];
	// An alert repaints the whole header title; its signal outranks the tint.
	$: tintTitle = !topAlert;

	// The header badge opens a modal with every active alert in full: the
	// header text truncates on a phone and alerts 2..N have no other surface.
	let detailOpen = false;

	function openDetail() {
		detailOpen = true;
	}

	// Move the modal to <body>: inside the grid it sits in the widget's stacking
	// context, so neighbouring widgets paint over it.
	function portal(node: HTMLElement) {
		document.body.appendChild(node);
		return { destroy: () => node.remove() };
	}

	// NWS text is hard-wrapped at ~66 columns. Keep blank-line paragraph breaks
	// and bullets, join the wrapped lines so it reflows to the modal width.
	function reflow(text: string): string {
		return text
			.split(/\n{2,}/)
			.map((para) => para.replace(/\s*\n\s*/g, ' ').trim())
			.filter(Boolean)
			.join('\n\n');
	}

	function closeDetail() {
		detailOpen = false;
	}

	// Capture phase on window, so it runs before the layout's global Esc handler
	// (which opens the command palette) and can swallow the key: the first Esc
	// closes the modal, only a second one reaches the palette.
	function handleDetailKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !detailOpen) return;
		event.preventDefault();
		event.stopPropagation();
		closeDetail();
	}

	$: if (typeof window !== 'undefined') {
		if (detailOpen) window.addEventListener('keydown', handleDetailKeydown, true);
		else window.removeEventListener('keydown', handleDetailKeydown, true);
	}

	// The alert can expire while its modal is open.
	$: if (detailOpen && !alerts.length) detailOpen = false;

	onDestroy(() => {
		if (typeof window !== 'undefined') window.removeEventListener('keydown', handleDetailKeydown, true);
	});

	const dispatch = createEventDispatcher();
	
	let isDragging = false;
	let dragOffset = { x: 0, y: 0 };
	let dragElement: HTMLDivElement;
	let dropIndicator: HTMLDivElement | null = null;
	let currentDropPosition: { section: number; order: number } | null = null;
	let dragGhost: HTMLDivElement | null = null;
	let lastMouseX = 0;
	
	// Auto-scroll configuration
	const SCROLL_ZONE_SIZE = 80; // pixels from edge to trigger scroll
	const SCROLL_SPEED_MAX = 20; // max pixels per frame
	let autoScrollAnimationFrame: number | null = null;
	let lastMouseY = 0;
	
	function startAutoScroll() {
		if (autoScrollAnimationFrame !== null) return;
		
		function autoScrollStep() {
			if (!isDragging) {
				stopAutoScroll();
				return;
			}
			
			const viewportHeight = window.innerHeight;
			
			// Calculate distance from edges
			const distanceFromTop = lastMouseY;
			const distanceFromBottom = viewportHeight - lastMouseY;
			
			let scrollAmount = 0;
			
			if (distanceFromTop < SCROLL_ZONE_SIZE) {
				// Near top edge - scroll up
				const intensity = 1 - (distanceFromTop / SCROLL_ZONE_SIZE);
				scrollAmount = -SCROLL_SPEED_MAX * intensity * intensity; // Quadratic for smoother feel
			} else if (distanceFromBottom < SCROLL_ZONE_SIZE) {
				// Near bottom edge - scroll down
				const intensity = 1 - (distanceFromBottom / SCROLL_ZONE_SIZE);
				scrollAmount = SCROLL_SPEED_MAX * intensity * intensity;
			}
			
			if (scrollAmount !== 0) {
				// Temporarily disable smooth scrolling for instant response
				const html = document.documentElement;
				const originalScrollBehavior = html.style.scrollBehavior;
				html.style.scrollBehavior = 'auto';
				
				window.scrollBy(0, scrollAmount);
				
				// Restore original scroll behavior
				html.style.scrollBehavior = originalScrollBehavior;
			}
			
			autoScrollAnimationFrame = requestAnimationFrame(autoScrollStep);
		}
		
		autoScrollAnimationFrame = requestAnimationFrame(autoScrollStep);
	}
	
	function stopAutoScroll() {
		if (autoScrollAnimationFrame !== null) {
			cancelAnimationFrame(autoScrollAnimationFrame);
			autoScrollAnimationFrame = null;
		}
	}
	
	function createDragGhost() {
		if (dragGhost) return;
		
		const rect = dragElement.getBoundingClientRect();
		dragGhost = dragElement.cloneNode(true) as HTMLDivElement;
		
		// Style the ghost to follow the cursor
		dragGhost.style.cssText = `
			position: fixed;
			top: ${rect.top}px;
			left: ${rect.left}px;
			width: ${rect.width}px;
			height: ${rect.height}px;
			z-index: 10001;
			pointer-events: none;
			opacity: 0.9;
			cursor: grabbing;
			box-shadow: 8px 8px 0 var(--primary-color);
			transform: rotate(2deg) scale(1.02);
			transition: none;
			background-color: var(--surface);
			border: 3px solid var(--primary-color);
		`;
		
		document.body.appendChild(dragGhost);
	}
	
	function updateDragGhostPosition() {
		if (dragGhost) {
			dragGhost.style.left = `${lastMouseX - dragOffset.x}px`;
			dragGhost.style.top = `${lastMouseY - dragOffset.y}px`;
		}
	}
	
	function removeDragGhost() {
		if (dragGhost && dragGhost.parentNode) {
			dragGhost.parentNode.removeChild(dragGhost);
			dragGhost = null;
		}
	}
	
	// Touch hold configuration
	const TOUCH_HOLD_DURATION = 300; // ms to hold before drag starts
	let touchHoldTimer: ReturnType<typeof setTimeout> | null = null;
	let touchStartPos = { x: 0, y: 0 };
	let _isTouchDragging = false;
	
	onDestroy(() => {
		stopAutoScroll();
		removeDragGhost();
		if (touchHoldTimer) clearTimeout(touchHoldTimer);
	});
	
	function startDrag(clientX: number, clientY: number) {
		isDragging = true;
		isDraggingAny.set(true);
		
		const rect = dragElement.getBoundingClientRect();
		dragOffset = {
			x: clientX - rect.left,
			y: clientY - rect.top
		};
		
		lastMouseX = clientX;
		lastMouseY = clientY;
		
		// Create the drag ghost
		createDragGhost();
		startAutoScroll();
	}
	
	function handleDragMove(clientX: number, clientY: number) {
		if (!isDragging) return;
		
		// Update position for auto-scroll and ghost position
		lastMouseX = clientX;
		lastMouseY = clientY;
		
		// Update the ghost position
		updateDragGhostPosition();
		
		// Remove existing drop indicator
		if (dropIndicator && dropIndicator.parentNode) {
			dropIndicator.parentNode.removeChild(dropIndicator);
			dropIndicator = null;
		}
		
		// Find the target section and position
		const sections = document.querySelectorAll('.section-content');

		sections.forEach((section) => {
			const rect = section.getBoundingClientRect();
			if (clientX >= rect.left && clientX <= rect.right &&
				clientY >= rect.top && clientY <= rect.bottom) {
				// Use the real section id (not the DOM index) so drops land in the
				// visually-targeted column even after sections are moved / in custom
				// layouts where id !== DOM order.
				const sectionEl = section.closest('.section') as HTMLElement | null;
				const sectionId = Number(sectionEl?.dataset.sectionId);
				if (Number.isNaN(sectionId)) return;

				// Insertion index within the section's widgets *with the dragged
				// widget removed* — this is exactly the index reorderWidgets splices
				// into, so the widget lands at the indicator (no off-by-one).
				const others = Array.from(section.querySelectorAll('.widget-container'))
					.filter((w) => (w as HTMLElement).dataset.widgetId !== widget.id);
				let insertIndex = others.length;
				for (let i = 0; i < others.length; i++) {
					const wRect = others[i].getBoundingClientRect();
					if (clientY < wRect.top + wRect.height / 2) {
						insertIndex = i;
						break;
					}
				}

				// Create and insert drop indicator
				dropIndicator = document.createElement('div');
				dropIndicator.className = 'drop-indicator';
				dropIndicator.style.cssText = 'height: 3px; background: var(--primary-color); border-radius: 2px; margin: 0.5rem 0; transition: all 0.2s; box-shadow: 0 0 8px var(--primary-color);';

				const insertBeforeElement = others[insertIndex] ?? null;
				if (insertBeforeElement) {
					section.insertBefore(dropIndicator, insertBeforeElement);
				} else {
					section.appendChild(dropIndicator);
				}

				currentDropPosition = { section: sectionId, order: insertIndex };
			}
		});
	}
	
	function endDrag(clientX: number, clientY: number) {
		if (!isDragging) return;
		
		// Stop auto-scroll and remove ghost
		stopAutoScroll();
		removeDragGhost();
		
		// Remove drop indicator
		if (dropIndicator && dropIndicator.parentNode) {
			dropIndicator.parentNode.removeChild(dropIndicator);
			dropIndicator = null;
		}
		
		// Use the tracked drop position if available
		let targetSection = widget.section;
		let targetOrder = widget.order;
		
		if (currentDropPosition) {
			targetSection = currentDropPosition.section;
			targetOrder = currentDropPosition.order;
		} else {
			// Fallback to finding the target section (drop landed outside any
			// section-content, e.g. in a gap).
			const sections = document.querySelectorAll('.section');
			let closestSectionEl: HTMLElement | null = null;
			let closestDistance = Infinity;

			sections.forEach((sectionEl) => {
				const rect = sectionEl.getBoundingClientRect();
				const inside = clientX >= rect.left && clientX <= rect.right &&
					clientY >= rect.top && clientY <= rect.bottom;
				const centerX = rect.left + rect.width / 2;
				const centerY = rect.top + rect.height / 2;
				const distance = Math.sqrt(
					Math.pow(clientX - centerX, 2) +
					Math.pow(clientY - centerY, 2)
				);

				if (inside) {
					closestSectionEl = sectionEl as HTMLElement;
					closestDistance = -Infinity;
				} else if (distance < closestDistance) {
					closestDistance = distance;
					closestSectionEl = sectionEl as HTMLElement;
				}
			});

			if (closestSectionEl) {
				const sid = Number((closestSectionEl as HTMLElement).dataset.sectionId);
				if (!Number.isNaN(sid)) targetSection = sid;

				// Insertion point within the section's widgets, dragged widget excluded.
				const sectionContent = (closestSectionEl as HTMLElement).querySelector('.section-content');
				if (sectionContent) {
					const others = Array.from(sectionContent.querySelectorAll('.widget-container'))
						.filter((w) => (w as HTMLElement).dataset.widgetId !== widget.id);
					let insertIndex = others.length;
					for (let i = 0; i < others.length; i++) {
						const wRect = others[i].getBoundingClientRect();
						if (clientY < wRect.top + wRect.height / 2) {
							insertIndex = i;
							break;
						}
					}
					targetOrder = insertIndex;
				}
			}
		}
		
		// Only move if position actually changed
		if (targetSection !== widget.section || targetOrder !== widget.order) {
			dispatch('widgetDrop', {
				widgetId: widget.id,
				targetSection,
				targetOrder
			});
		}
		
		isDragging = false;
		isDraggingAny.set(false);
		currentDropPosition = null;
		_isTouchDragging = false;
	}

	function handleMouseDown(e: MouseEvent) {
		// Only start dragging if clicking on the drag handle
		if ((e.target as HTMLElement).closest('.drag-handle')) {
			startDrag(e.clientX, e.clientY);
			e.preventDefault();
		}
	}

	function handleMouseMove(e: MouseEvent) {
		handleDragMove(e.clientX, e.clientY);
	}

	function handleMouseUp(e: MouseEvent) {
		endDrag(e.clientX, e.clientY);
	}
	
	// Touch event handlers
	function handleTouchStart(e: TouchEvent) {
		if (!(e.target as HTMLElement).closest('.drag-handle')) return;
		
		const touch = e.touches[0];
		touchStartPos = { x: touch.clientX, y: touch.clientY };
		
		// Start a timer for tap-hold
		touchHoldTimer = setTimeout(() => {
			_isTouchDragging = true;
			startDrag(touch.clientX, touch.clientY);
			
			// Provide haptic feedback if available
			if (navigator.vibrate) {
				navigator.vibrate(50);
			}
		}, TOUCH_HOLD_DURATION);
	}
	
	function handleTouchMove(e: TouchEvent) {
		const touch = e.touches[0];
		
		// If we haven't started dragging yet, check if we moved too much (cancel the hold)
		if (!isDragging && touchHoldTimer) {
			const dx = Math.abs(touch.clientX - touchStartPos.x);
			const dy = Math.abs(touch.clientY - touchStartPos.y);
			
			// If moved more than 10px, cancel the hold timer
			if (dx > 10 || dy > 10) {
				clearTimeout(touchHoldTimer);
				touchHoldTimer = null;
			}
			return;
		}
		
		if (isDragging) {
			e.preventDefault(); // Prevent scrolling while dragging
			handleDragMove(touch.clientX, touch.clientY);
		}
	}
	
	function handleTouchEnd(e: TouchEvent) {
		// Clear the hold timer
		if (touchHoldTimer) {
			clearTimeout(touchHoldTimer);
			touchHoldTimer = null;
		}
		
		if (isDragging) {
			e.preventDefault();
			endDrag(lastMouseX, lastMouseY);
		}
	}

	function toggleCollapse() {
		widgets.toggleCollapse(widget.id);
	}

	async function deleteWidget() {
		const ok = await dialog.confirm({
			title: `Delete ${widget.title}?`,
			message: 'This removes the widget and its settings from your dashboard.',
			confirmLabel: 'Delete',
			tone: 'danger'
		});
		if (ok) widgets.removeWidget(widget.id);
	}

	$: if (typeof window !== 'undefined') {
		if (isDragging) {
			document.addEventListener('mousemove', handleMouseMove);
			document.addEventListener('mouseup', handleMouseUp);
			document.addEventListener('touchmove', handleTouchMove, { passive: false });
			document.addEventListener('touchend', handleTouchEnd);
			document.addEventListener('touchcancel', handleTouchEnd);
		} else {
			document.removeEventListener('mousemove', handleMouseMove);
			document.removeEventListener('mouseup', handleMouseUp);
			document.removeEventListener('touchmove', handleTouchMove);
			document.removeEventListener('touchend', handleTouchEnd);
			document.removeEventListener('touchcancel', handleTouchEnd);
		}
	}
</script>

<div
	bind:this={dragElement}
	id="widget-{widget.id}"
	tabindex="-1"
	class="widget"
	class:dragging={isDragging}
	class:collapsed={widget.collapsed}
	class:has-alert={!!topAlert}
	style={topAlert ? `--alert-color: ${alertColor}` : ''}
>
	<div class="widget-header">
		<button class="drag-handle" on:mousedown={handleMouseDown} on:touchstart={handleTouchStart} aria-label="Drag widget" type="button">⋮⋮</button>
		<h3>{#each titleSegments as seg}<span
				style={tintTitle && seg.color ? `color: ${seg.color}` : ''}>{seg.text}</span>{/each}</h3>
		{#if topAlert}
			<button
				class="header-alert"
				data-alert-scope={widget.id}
				on:click|stopPropagation={openDetail}
				aria-haspopup="dialog"
				aria-label="{alerts.length} active weather {alerts.length === 1
					? 'alert'
					: 'alerts'}: {topAlert.event}. Show details."
				type="button"
			>
				<AlertIcon event={topAlert.event} />
				<span class="header-alert-event">{topAlert.event}</span>
				{#if alerts.length > 1}<span class="header-alert-more">+{alerts.length - 1}</span>{/if}
				<!-- Narrow screens: the event name truncates to noise ("Air…"), so
				     show a plain count instead and let the panel carry the detail. -->
				{#if alerts.length > 1}<span class="header-alert-count">{alerts.length}</span>{/if}
			</button>
		{/if}
		<div class="header-buttons">
			{#if onSettingsClick}
				<button
					class="settings-button"
					on:click={onSettingsClick}
					aria-label="Widget settings"
					type="button"
				>
					⚙
				</button>
			{/if}
			<button 
				class="delete-button" 
				on:click={deleteWidget}
				aria-label="Delete widget"
				type="button"
			>
				✕
			</button>
			<button 
				class="collapse-button"
				class:collapsed={widget.collapsed}
				on:click={toggleCollapse}
				aria-label={widget.collapsed ? 'Expand widget' : 'Collapse widget'}
				type="button"
			>
				▼
			</button>
		</div>
	</div>
	<div class="widget-content" class:collapsed={widget.collapsed}>
		<slot />
	</div>
</div>

{#if detailOpen}
	<div
		class="alert-modal-backdrop"
		use:portal
		role="presentation"
		on:click|self={closeDetail}
	>
		<div
			class="alert-modal"
			role="dialog"
			aria-modal="true"
			aria-label="Active weather alerts"
			style="--row-color: {alertColorFor(alerts[0].severity)}; --alert-color: {alertColorFor(alerts[0].severity)}"
		>
			<div class="alert-modal-scroll">
			{#each alerts as detailAlert (detailAlert.event + detailAlert.headline)}
			<section class="alert-modal-item" style="--row-color: {alertColorFor(detailAlert.severity)}">
			<div class="alert-modal-header">
				<h2>{detailAlert.event}</h2>
				<button class="alert-modal-x" type="button" on:click={closeDetail} aria-label="Close">✕</button>
			</div>
			<div class="alert-modal-body">
				{#if detailAlert.headline}<p class="alert-modal-headline">{detailAlert.headline}</p>{/if}
				<dl class="alert-modal-facts">
					{#if detailAlert.severity && detailAlert.severity !== 'Unknown'}
						<dt>Severity</dt><dd>{detailAlert.severity}</dd>
					{/if}
					{#if detailAlert.urgency && detailAlert.urgency !== 'Unknown'}
						<dt>Urgency</dt><dd>{detailAlert.urgency}</dd>
					{/if}
					{#if detailAlert.certainty && detailAlert.certainty !== 'Unknown'}
						<dt>Certainty</dt><dd>{detailAlert.certainty}</dd>
					{/if}
					{#if detailAlert.onsetText}<dt>Starts</dt><dd>{detailAlert.onsetText}</dd>{/if}
					{#if detailAlert.endsFullText}<dt>Ends</dt><dd>{detailAlert.endsFullText}</dd>{/if}
					{#if detailAlert.senderName}<dt>Issued by</dt><dd>{detailAlert.senderName}</dd>{/if}
					{#if detailAlert.areaDesc}<dt>Areas</dt><dd>{detailAlert.areaDesc}</dd>{/if}
				</dl>
				{#if detailAlert.description}
					<h3>Details</h3>
					<p class="alert-modal-text">{reflow(detailAlert.description)}</p>
				{/if}
				{#if detailAlert.instruction}
					<h3>What to do</h3>
					<p class="alert-modal-text">{reflow(detailAlert.instruction)}</p>
				{/if}
			</div>
			</section>
			{/each}
			</div>
			<button class="alert-panel-close" type="button" on:click={closeDetail}>Close</button>
		</div>
	</div>
{/if}

<style>
	/* "Go to widget" in the command palette: a quiet ring that fades, so the eye finds the widget */
	.widget:focus { outline: none; }
	.widget:global(.widget-flash) { animation: widget-flash 1.8s ease-out; }
	@keyframes widget-flash {
		0%, 35% { box-shadow: 0 0 0 3px var(--primary-color), 0 6px 20px var(--shadow); }
		100% { box-shadow: 0 1px 2px var(--shadow), 0 6px 20px var(--shadow); }
	}
	@media (prefers-reduced-motion: reduce) {
		.widget:global(.widget-flash) { animation: none; box-shadow: 0 0 0 3px var(--primary-color), 0 6px 20px var(--shadow); }
	}

	.widget {
		width: 100%;
		max-width: 100%;
		min-width: 0;
		background-color: var(--surface);
		border: 0;
		border-radius: 0.875rem;
		box-shadow: 0 1px 2px var(--shadow), 0 6px 20px var(--shadow);
		overflow: visible;
		transition: box-shadow var(--transition-fast) var(--ease-out),
					transform var(--transition-fast) var(--ease-out);
		margin-bottom: 1.5rem;
		position: relative;
		box-sizing: border-box;
	}

	.widget::before {
		content: '';
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: 6px;
		background: var(--primary-color);
		opacity: 0;
		transition: opacity var(--transition-fast) var(--ease-out);
		z-index: 1;
	}

	.widget.collapsed {
		margin-bottom: 1rem;
	}

	/* Collapsed, the header is the whole card: round every corner so a tinted
	   (alert) header doesn't show square bottom corners inside the rounded frame. */
	.widget.collapsed .widget-header {
		border-radius: 0.875rem;
	}

	/* Active weather alert: the frame carries the severity colour so it reads
	   from across the room and survives collapsing. */
	.widget.has-alert {
		box-shadow: 0 0 0 2px var(--alert-color), 0 6px 20px var(--shadow);
	}

	.widget.has-alert .widget-header {
		background: color-mix(in srgb, var(--alert-color) 14%, var(--surface));
	}

	.widget.has-alert .widget-header h3 {
		color: var(--alert-color);
	}

	/* Dragging owns the border (dashed + primary); don't fight it. */
	.widget.has-alert.dragging {
		box-shadow: none;
		outline-color: var(--primary-color);
	}

	.header-alert {
		display: inline-flex;
		align-items: center;
		gap: 0.3em;
		min-width: 0;
		font-size: 0.75rem;
		font-weight: 700;
		letter-spacing: 0.02em;
		color: var(--alert-color);
		/* button reset */
		background: none;
		border: 1px solid transparent;
		border-radius: 999px;
		font-family: inherit;
		cursor: pointer;
		/* Comfortable touch target without changing the header's height. */
		padding: 0.3rem 0.5rem;
		margin: -0.3rem 0;
		min-height: 32px;
	}

	.header-alert:hover,
	.header-alert:focus-visible {
		background: color-mix(in srgb, var(--alert-color) 18%, transparent);
		border-color: color-mix(in srgb, var(--alert-color) 50%, transparent);
	}











	.alert-modal-backdrop {
		position: fixed;
		inset: 0;
		z-index: 10000;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
		background: var(--overlay);
		backdrop-filter: blur(4px);
	}

	.alert-modal {
		display: flex;
		flex-direction: column;
		width: 100%;
		max-width: 820px;
		max-height: 90vh;
		background: var(--surface);
		border: 3px solid var(--row-color);
		box-shadow: 0 12px 28px var(--shadow, rgba(0, 0, 0, 0.35));
		padding: 1.5rem 1.75rem 1rem;
		text-align: left;
	}

	.alert-modal-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.alert-modal-header h2 {
		margin: 0;
		font-size: 1.5rem;
		color: var(--row-color);
	}

	.alert-modal-x {
		background: none;
		border: 0;
		color: var(--text-secondary);
		font-size: 1.25rem;
		min-width: 44px;
		min-height: 44px;
		cursor: pointer;
	}

	.alert-modal-scroll {
		overflow-y: auto;
		min-height: 0;
	}

	.alert-modal-item + .alert-modal-item {
		margin-top: 1rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--border);
	}

	.alert-modal-item {
		border-left: 3px solid var(--row-color);
		padding-left: 0.75rem;
	}

	.alert-modal-body {
		font-size: 1.0625rem;
		line-height: 1.6;
		color: var(--text-secondary);
	}

	.alert-modal-body h3 {
		margin: 1.25rem 0 0.35rem;
		font-size: 0.9rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--text-primary);
	}

	.alert-modal-headline {
		margin: 0 0 0.75rem;
		color: var(--text-primary);
	}

	.alert-modal-facts {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.1rem;
		margin: 0;
	}

	.alert-modal-facts dt {
		font-weight: 600;
		color: var(--text-primary);
	}

	.alert-modal-facts dd {
		margin: 0;
	}

	.alert-modal-text {
		margin: 0;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}

	@media (max-width: 640px) {
		.alert-modal-backdrop {
			padding: 0;
			align-items: flex-end;
		}

		.alert-modal {
			max-width: 100%;
			max-height: 92vh;
		}
	}

	.alert-panel-close {
		display: block;
		width: 100%;
		margin-top: 0.5rem;
		padding: 0.6rem;
		min-height: 48px;
		background: none;
		border: 1px solid var(--border);
		color: var(--text-secondary);
		font-family: inherit;
		font-size: 0.9rem;
		font-weight: 600;
		letter-spacing: 0.03em;
		cursor: pointer;
	}

	.alert-panel-close:hover {
		color: var(--text-primary);
		border-color: var(--alert-color);
	}

	.header-alert-event {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.header-alert-more {
		font-weight: 400;
		opacity: 0.85;
		white-space: nowrap;
	}

	.header-alert-count {
		display: none;
		font-weight: 700;
	}

	@media (max-width: 640px) {
		.header-alert-event,
		.header-alert-more {
			display: none;
		}

		.header-alert-count {
			display: inline;
		}
	}

	/* The title can shrink; the alert should be the last thing to give up room. */
	.widget.has-alert .widget-header h3 {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* An alerting widget used to pulse its glow on a 2.4s loop, forever. Weather
	   alerts are not momentary — an Extreme Heat Warning stands for days — so on
	   a dashboard that stays open the pulse never stops, and a collapsed alert
	   widget becomes a full-width bar strobing red in the corner of your eye all
	   day. Motion is for something that just changed; this hasn't.

	   The steady signals do the job on their own and survive collapsing, which
	   was the point: the severity-coloured border and title, the tinted header,
	   and the ⚠ badge. A static glow gives it depth without moving. */

	.widget.dragging {
		opacity: 0.3;
		cursor: grabbing;
		box-shadow: none;
		z-index: 1;
		transform: none;
		transition: opacity var(--transition-fast) var(--ease-out);
		pointer-events: none;
		position: relative;
		overflow: visible;
		outline: 2px dashed var(--primary-color);
		outline-offset: -2px;
	}

	/* A column can be as narrow as ~230px, and the drag handle plus up to three
	   icon buttons already claim half of that — so the header keeps its chrome
	   tight and is allowed to wrap. When the title's longest word no longer fits
	   beside the controls, the button cluster drops to a second row instead of
	   being pushed out of the card. Widgets with room stay on one row. */
	.widget-header {
		background: transparent;
		border-radius: 0.875rem 0.875rem 0 0;
		position: relative; /* anchors the alert panel directly beneath the header */
		padding: 0.875rem 0.875rem 0.5rem;
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		user-select: none;
		gap: 0.5rem;
	}

	.widget-header h3 {
		font-size: 0.875rem;
		font-weight: 700;
		margin: 0;
		/* Three declarations, each load-bearing:
		   - `flex-basis: min-content` makes the widest word the wrap threshold,
		     so the buttons move to their own row exactly when keeping them on
		     this one would break the title mid-word.
		   - `min-width: 0` removes the `auto` minimum that let the title's
		     longest word shove the button cluster past the widget border — and
		     the widget paints its overflow, so the collapse arrow hung outside
		     the frame.
		   - `overflow-wrap: break-word` is then the backstop for a word too long
		     even for a full row. Not `anywhere`: that would also shrink the
		     min-content contribution and defeat the flex-basis above. */
		flex: 1 1 min-content;
		min-width: 0;
		overflow-wrap: break-word;
		letter-spacing: 0.025em;
		color: var(--text-primary);
		text-transform: uppercase;
	}

	.header-buttons {
		display: flex;
		align-items: center;
		gap: 0.125rem;
		flex: 0 0 auto;
		margin-left: auto; /* stays right-aligned on its own wrapped row */
	}

	.settings-button {
		background: none;
		border: 2px solid transparent;
		color: var(--text-secondary);
		cursor: pointer;
		font-size: 1rem;
		padding: 0.25rem;
		line-height: 1;
		border-radius: 0;
		transition: all var(--transition-fast) var(--ease-out);
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 24px;
		min-height: 24px;
	}

	.settings-button:hover {
		color: var(--primary-color);
		border-color: var(--primary-color);
		background-color: transparent;
	}

	.delete-button {
		background: none;
		border: 2px solid transparent;
		color: var(--text-secondary);
		cursor: pointer;
		font-size: 1rem;
		padding: 0.25rem;
		line-height: 1;
		border-radius: 0;
		transition: all var(--transition-fast) var(--ease-out);
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 24px;
		min-height: 24px;
	}

	.delete-button:hover {
		color: var(--error);
		border-color: var(--error);
		background-color: transparent;
	}

	.collapse-button {
		background: none;
		border: 2px solid transparent;
		color: var(--text-secondary);
		cursor: pointer;
		font-size: 0.875rem;
		padding: 0.25rem;
		line-height: 1;
		border-radius: 0;
		transition: all var(--transition-fast) var(--ease-out);
		transform: rotate(0deg);
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 24px;
		min-height: 24px;
	}

	.collapse-button.collapsed {
		transform: rotate(-90deg);
	}

	.collapse-button:hover {
		color: var(--primary-color);
		border-color: var(--primary-color);
		background-color: transparent;
	}

	.collapse-button.collapsed:hover {
		transform: rotate(-90deg);
	}

	.drag-handle {
		background: none;
		border: 2px solid transparent;
		color: var(--text-secondary);
		cursor: grab;
		flex: 0 0 auto;
		font-size: 1.25rem;
		padding: 0.25rem;
		line-height: 1;
		border-radius: 0;
		transition: all var(--transition-fast) var(--ease-out);
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 24px;
		min-height: 24px;
		user-select: none;
	}

	.drag-handle:hover {
		color: var(--primary-color);
		border-color: var(--primary-color);
		background-color: transparent;
	}

	.drag-handle:active {
		cursor: grabbing;
	}

	.widget-content {
		padding: 0.5rem 1.125rem 1.125rem;
		overflow-x: auto;
		overflow-y: visible;
	}

	.widget-content.collapsed {
		display: none;
	}

	/* Mobile optimizations */
	@media (max-width: 768px) {
		.widget {
			/* Section gap already separates widgets — no extra margin */
			margin-bottom: 0;
		}

		.widget-header {
			padding: 0.625rem 0.875rem;
		}

		.widget-header h3 {
			font-size: 0.8rem;
		}

		.widget-content {
			padding: 0.875rem;
		}

		.settings-button,
		.delete-button,
		.collapse-button,
		.drag-handle {
			min-width: 44px;
			min-height: 44px;
			padding: 0.5rem;
		}

		.drag-handle {
			font-size: 1.1rem;
		}
	}

	@media (max-width: 480px) {
		.widget-header {
			padding: 0.5rem 0.625rem;
		}

		.widget-content {
			padding: 0.625rem;
		}
	}
</style>
