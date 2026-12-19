import type { PageServerLoad } from './$types';

/**
 * One-click connect for NebulaKit sites. The connection itself arrives in the
 * URL fragment, which never reaches this server — the page is client-side.
 * This load only sets headers: no Referer may leave this page (the fragment is
 * stripped at once anyway, but belt and braces), and nothing is cached.
 */
export const load: PageServerLoad = async ({ setHeaders }) => {
	setHeaders({
		'Referrer-Policy': 'no-referrer',
		'Cache-Control': 'no-store'
	});
	return {};
};
