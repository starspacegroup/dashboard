import type { Widget, WidgetConfig } from '$lib/types/widget';

/**
 * Build a widget the way the add-widget picker does. Shared by WidgetPicker and
 * /connect/nebulakit so a widget added from a connect link is the same shape
 * as one added by hand. Pass it to `widgets.addWidget`, which assigns `order`.
 */
export function newWidget(
	type: Widget['type'],
	title: string,
	section: number,
	config?: WidgetConfig,
	now = Date.now()
): Widget {
	return {
		id: `${type}-${now}`,
		type,
		title,
		section,
		order: 0, // Will be automatically calculated by the store
		size: { width: 300, height: 200 },
		...(config ? { config } : {})
	};
}
