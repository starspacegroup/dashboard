import { get } from 'svelte/store';
import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { commands, type Command } from './commands';
import { widgets } from './widgets';
import { liveTitles, type LiveTitle } from './liveTitles';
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
	lotsa: 'lotsa',
	'copilot-usage': 'copilot usage',
	crypto: 'crypto price',
	'google-analytics': 'google analytics',
	cloudflare: 'cloudflare',
	nebulakit: 'nebulakit sites',
	spotify: 'spotify music',
	'internet-health': 'internet health',
	'spacetime-clock': 'clock time',
	'stats-summary': 'stats summary analytics cloudflare nebulakit overview'
};

/** The words a live title shows (segments joined), or '' */
export function liveTitleText(t: LiveTitle | undefined): string {
	if (!t) return '';
	return (typeof t === 'string' ? t : t.map((seg) => seg.text).join('')).trim();
}

/**
 * The command list for a set of widgets, in the order they sit on the page. Pure: no DOM.
 * `live` gives a widget's display-only title (a place, a price, an account) as it is on screen now. Most widgets
 * store only a placeholder as their saved title, so the live one is what you would type to find them.
 */
export function widgetCommands(list: Widget[], go: (id: string) => void, live: (id: string) => string = () => ''): Command[] {
	return [...list]
		.sort((a, b) => a.section - b.section || a.order - b.order)
		.map((w) => {
			const wording = () => {
				const shown = live(w.id) || w.title;
				return { name: `Go to widget: ${shown}`, description: `${kindWords[w.type] ?? w.type} · ${w.title} · section ${w.section + 1}` };
			};
			return {
				id: widgetCommandId(w.id),
				...wording(),
				category: 'navigation' as const,
				execute: () => go(w.id),
				resolve: wording
			};
		});
}

/** Open a collapsed widget, scroll it into view, focus it, and flash it so the eye finds it. Sends you to the dashboard first when you are on another page. */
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
	// A collapsed widget opens first, so you land on the widget itself and not only on its title bar.
	if (get(widgets).find((w) => w.id === widgetId)?.collapsed) {
		widgets.toggleCollapse(widgetId);
		await new Promise((r) => setTimeout(r, 80)); // let it grow before it is scrolled to the middle
	}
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
		const want = widgetCommands(list, (id) => void goToWidget(id), (id) => liveTitleText(get(liveTitles)[id]));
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
