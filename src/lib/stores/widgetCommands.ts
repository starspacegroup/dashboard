import { get } from 'svelte/store';
import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { commands, type Command } from './commands';
import { widgets } from './widgets';
import type { Widget } from '$lib/types/widget';

/** Every widget on the page gets one palette command, so any widget can be reached from the keyboard. */
export const widgetCommandId = (widgetId: string) => `widget:${widgetId}`;

/** Words for a widget kind, so "weather" or "github" finds every widget of that kind even when its title is a place or a repo. */
const kindWords: Record<Widget['type'], string> = {
	weather: 'weather',
	traffic: 'traffic',
	calendar: 'calendar',
	github: 'github',
	'organization-projects': 'organization projects github',
	'github-projects': 'github projects',
	'github-pull-requests': 'github pull requests',
	'data-table': 'data table',
	'copilot-usage': 'copilot usage',
	crypto: 'crypto price',
	'google-analytics': 'google analytics',
	cloudflare: 'cloudflare',
	nebulakit: 'nebulakit sites',
	spotify: 'spotify music',
	'internet-health': 'internet health',
	'spacetime-clock': 'clock time'
};

/** The command list for a set of widgets, in the order they sit on the page. Pure: no DOM. */
export function widgetCommands(list: Widget[], go: (id: string) => void): Command[] {
	return [...list]
		.sort((a, b) => a.section - b.section || a.order - b.order)
		.map((w) => ({
			id: widgetCommandId(w.id),
			name: `Go to widget: ${w.title}`,
			description: `${kindWords[w.type] ?? w.type} · section ${w.section + 1}`,
			category: 'navigation' as const,
			execute: () => go(w.id)
		}));
}

/** Scroll a widget into view, focus it, and flash it so the eye finds it. Sends you to the dashboard first when you are on another page. */
export async function goToWidget(widgetId: string): Promise<boolean> {
	if (!browser) return false;
	const find = () => document.getElementById(`widget-${widgetId}`);
	let el = find();
	if (!el) {
		await goto('/');
		for (let i = 0; i < 20 && !el; i++) {
			await new Promise((r) => setTimeout(r, 50));
			el = find();
		}
	}
	if (!el) return false;
	const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
	el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
	el.focus({ preventScroll: true });
	el.classList.remove('widget-flash');
	void el.offsetWidth; // restart the animation when the same widget is picked twice
	el.classList.add('widget-flash');
	setTimeout(() => el?.classList.remove('widget-flash'), 1800);
	return true;
}

/** Keep the palette in step with the widget store: add, rename and remove commands as widgets come and go. Returns the stop function. */
export function syncWidgetCommands(): () => void {
	let known = new Map<string, string>(); // command id -> name it was added with
	const apply = (list: Widget[]) => {
		const want = widgetCommands(list, (id) => void goToWidget(id));
		const wantIds = new Set(want.map((c) => c.id));
		for (const id of known.keys()) if (!wantIds.has(id)) commands.removeCommand(id);
		for (const c of want) {
			if (known.get(c.id) !== c.name) {
				if (known.has(c.id)) commands.removeCommand(c.id);
				commands.addCommand(c);
			}
		}
		known = new Map(want.map((c) => [c.id, c.name]));
	};
	apply(get(widgets));
	const stop = widgets.subscribe(apply);
	return () => {
		stop();
		for (const id of known.keys()) commands.removeCommand(id);
		known = new Map();
	};
}
