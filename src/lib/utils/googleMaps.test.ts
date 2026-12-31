import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface FakeScript {
	src: string;
	onload?: () => void;
	onerror?: () => void;
	remove: () => void;
}

/** A page that only knows how to hold script tags. */
async function freshPage() {
	vi.resetModules();
	const scripts: FakeScript[] = [];
	let added = 0;
	vi.stubGlobal('document', {
		createElement: () => {
			const script: FakeScript = {
				src: '',
				remove: () => void scripts.splice(scripts.indexOf(script), 1)
			};
			return script;
		},
		head: {
			appendChild: (s: FakeScript) => {
				added++;
				scripts.push(s);
			}
		}
	});
	const { loadGoogleMaps } = await import('./googleMaps');
	return { loadGoogleMaps, scripts, added: () => added };
}

afterEach(() => vi.unstubAllGlobals());

describe('loadGoogleMaps', () => {
	it('shares one script between any number of callers, and retries only after a failure', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 4 }),
				async (rounds) => {
					const page = await freshPage();
					for (const [i, callers] of rounds.entries()) {
						const calls = Array.from({ length: callers }, () => page.loadGoogleMaps('k'));
						const settled = Promise.allSettled(calls);
						expect(page.scripts).toHaveLength(1);
						expect(page.added()).toBe(i + 1);
						page.scripts[0].onerror?.();
						expect((await settled).every((r) => r.status === 'rejected')).toBe(true);
						expect(page.scripts).toHaveLength(0);
					}
				}
			)
		);
	});

	it('adds no second script once loaded', async () => {
		const page = await freshPage();
		const first = page.loadGoogleMaps('k');
		page.scripts[0].onload?.();
		await first;
		await page.loadGoogleMaps('k');
		expect(page.added()).toBe(1);
	});

	it('adds nothing when Google Maps is already on the page', async () => {
		const page = await freshPage();
		vi.stubGlobal('google', { maps: {} });
		await page.loadGoogleMaps('k');
		expect(page.added()).toBe(0);
	});
});
