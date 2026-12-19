import { describe, expect, it, vi } from 'vitest';
import { load } from './+page.server';

describe('/connect/nebulakit', () => {
	it('sends no Referer and is never cached', async () => {
		const setHeaders = vi.fn();
		await load({ setHeaders } as never);
		expect(setHeaders).toHaveBeenCalledWith({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
	});
});
