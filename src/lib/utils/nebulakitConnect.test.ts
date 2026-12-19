import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import {
	cleanName,
	clearPending,
	loadPending,
	MAX_FRAGMENT_LENGTH,
	MAX_NAME_LENGTH,
	parseConnectFragment,
	PENDING_KEY,
	PENDING_TTL_MS,
	savePending,
	takeFragment,
	validateConnection
} from './nebulakitConnect';
import { safeNext } from './safeNext';

const prod = { dev: false };
const TOKEN = 'nkst_abcdef0123456789';

function frag(site: string, token = TOKEN, name = 'My Site'): string {
	return `#site=${encodeURIComponent(site)}&token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
}

class MemStorage implements Storage {
	map = new Map<string, string>();
	get length() {
		return this.map.size;
	}
	clear() {
		this.map.clear();
	}
	getItem(k: string) {
		return this.map.get(k) ?? null;
	}
	key(i: number) {
		return [...this.map.keys()][i] ?? null;
	}
	removeItem(k: string) {
		this.map.delete(k);
	}
	setItem(k: string, v: string) {
		this.map.set(k, String(v));
	}
}

describe('parseConnectFragment', () => {
	it('accepts a well-formed link and reduces the site to its origin', () => {
		const r = parseConnectFragment(frag('https://example.com/admin/analytics'), prod);
		expect(r).toEqual({ ok: true, value: { site: 'https://example.com', token: TOKEN, name: 'My Site' } });
	});

	it('returns null for no fragment or an unrelated one', () => {
		expect(parseConnectFragment('', prod)).toBeNull();
		expect(parseConnectFragment('#', prod)).toBeNull();
		expect(parseConnectFragment('#section-2', prod)).toBeNull();
	});

	it.each([
		['javascript:', 'javascript:alert(1)'],
		['data:', 'data:text/html,<script>alert(1)</script>'],
		['plain http', 'http://example.com'],
		['ftp', 'ftp://example.com'],
		['loopback', 'https://127.0.0.1'],
		['localhost', 'https://localhost:5173'],
		['private 10/8', 'https://10.0.0.5'],
		['private 192.168', 'https://192.168.1.1'],
		['private 172.16', 'https://172.16.0.1'],
		['metadata ip', 'https://169.254.169.254'],
		['metadata name', 'https://metadata.google.internal'],
		['decimal loopback', 'https://2130706433'],
		['hex loopback', 'https://0x7f.0.0.1'],
		['ipv6 loopback', 'https://[::1]'],
		['ipv4-mapped ipv6', 'https://[::ffff:127.0.0.1]'],
		['ipv6 unique local', 'https://[fd00::1]'],
		['credentials', 'https://example.com@evil.test'],
		['not a url', 'definitely not a url']
	])('refuses a %s origin', (_label, site) => {
		const r = parseConnectFragment(frag(site), prod);
		expect(r?.ok).toBe(false);
	});

	it('allows a localhost site only in dev, and only loopback', () => {
		expect(parseConnectFragment(frag('http://localhost:5173'), { dev: true })?.ok).toBe(true);
		expect(parseConnectFragment(frag('http://192.168.1.4'), { dev: true })?.ok).toBe(false);
		expect(parseConnectFragment(frag('http://example.com'), { dev: true })?.ok).toBe(false);
	});

	it('shows IDN hosts as punycode so look-alike letters are visible', () => {
		const r = parseConnectFragment(frag('https://аpple.com'), prod); // Cyrillic а
		expect(r?.ok).toBe(true);
		if (r?.ok) expect(r.value.site).toBe('https://xn--pple-43d.com');
	});

	it('refuses duplicate keys rather than picking one', () => {
		for (const key of ['site', 'token', 'name']) {
			const r = parseConnectFragment(`${frag('https://example.com')}&${key}=x`, prod);
			expect(r?.ok).toBe(false);
		}
	});

	it('refuses an oversized fragment', () => {
		const r = parseConnectFragment(frag('https://example.com', TOKEN, 'x'.repeat(MAX_FRAGMENT_LENGTH)), prod);
		expect(r?.ok).toBe(false);
	});

	it('refuses missing or malformed tokens', () => {
		expect(parseConnectFragment('#site=https%3A%2F%2Fexample.com', prod)?.ok).toBe(false);
		expect(parseConnectFragment(frag('https://example.com', 'short'), prod)?.ok).toBe(false);
		expect(parseConnectFragment(frag('https://example.com', 'has space in it'), prod)?.ok).toBe(false);
		expect(parseConnectFragment(frag('https://example.com', 'tökén-with-unicode'), prod)?.ok).toBe(false);
	});

	it('falls back to the host when the name is empty or only hidden characters', () => {
		const r = parseConnectFragment(frag('https://example.com', TOKEN, '\u202e\u200b\u0000'), prod);
		expect(r?.ok && r.value.name).toBe('example.com');
	});

	it('never puts the token in an error message', () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 300 }), fc.string({ maxLength: 300 }), (site, tok) => {
				const token = 'SECRET' + tok.replace(/[^\x21-\x7e]/g, '');
				const r = parseConnectFragment(frag(site, token), prod);
				return !r || r.ok || !r.error.includes('SECRET');
			})
		);
	});

	it('never throws, and an accepted site is always a public https origin (property)', () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 5000 }), (hash) => {
				const r = parseConnectFragment('#' + hash, prod);
				if (!r || !r.ok) return true;
				const u = new URL(r.value.site);
				return u.protocol === 'https:' && u.origin === r.value.site && !u.username && r.value.name.length > 0;
			}),
			{ numRuns: 500 }
		);
	});

	it('accepted sites from arbitrary web URLs are https origins and never private (property)', () => {
		fc.assert(
			fc.property(fc.webUrl({ withQueryParameters: true, withFragments: true }), (url) => {
				const r = parseConnectFragment(frag(url), prod);
				if (!r?.ok) return true;
				return r.value.site.startsWith('https://') && !/localhost|127\.|\[::1\]/.test(r.value.site);
			})
		);
	});
});

describe('cleanName', () => {
	it('strips control, bidi and zero-width characters and caps length (property)', () => {
		fc.assert(
			fc.property(fc.string({ unit: 'binary', maxLength: 400 }), (raw) => {
				const out = cleanName(raw);
				return (
					!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(out) &&
					Array.from(out).length <= MAX_NAME_LENGTH &&
					out === out.trim() &&
					!/\s{2}/.test(out)
				);
			})
		);
	});

	it('keeps ordinary unicode names', () => {
		expect(cleanName('Café 🌌 Site')).toBe('Café 🌌 Site');
		expect(cleanName('evil\u202Emoc.elgoog')).toBe('evilmoc.elgoog');
	});
});

describe('pending connection storage', () => {
	const value = { site: 'https://example.com', token: TOKEN, name: 'My Site' };

	it('round-trips within the time limit', () => {
		const s = new MemStorage();
		savePending(s, value, 1000);
		expect(loadPending(s, prod, 1000 + PENDING_TTL_MS)).toEqual(value);
	});

	it('expires after ten minutes and clears itself', () => {
		const s = new MemStorage();
		savePending(s, value, 1000);
		expect(loadPending(s, prod, 1001 + PENDING_TTL_MS)).toBeNull();
		expect(s.getItem(PENDING_KEY)).toBeNull();
	});

	it('refuses a timestamp from the future', () => {
		const s = new MemStorage();
		savePending(s, value, 5000);
		expect(loadPending(s, prod, 1000)).toBeNull();
	});

	it('re-validates what it reads back (storage is not trusted)', () => {
		const s = new MemStorage();
		s.setItem(PENDING_KEY, JSON.stringify({ ...value, site: 'https://10.0.0.1', savedAt: 1000 }));
		expect(loadPending(s, prod, 1000)).toBeNull();
		s.setItem(PENDING_KEY, '{not json');
		expect(loadPending(s, prod, 1000)).toBeNull();
		expect(s.getItem(PENDING_KEY)).toBeNull();
	});

	it('cancel clears storage', () => {
		const s = new MemStorage();
		savePending(s, value);
		clearPending(s);
		expect(s.length).toBe(0);
	});
});

describe('takeFragment', () => {
	function setup(hash: string) {
		const loc = { hash, pathname: '/connect/nebulakit', search: '' };
		const hist = { state: { sk: 1 }, replaceState: vi.fn() };
		return { loc, hist, storage: new MemStorage() };
	}

	it('strips the fragment from history before using it, and stores it for the sign-in trip', () => {
		const { loc, hist, storage } = setup(frag('https://example.com'));
		const r = takeFragment(loc, hist, storage, prod);
		expect(hist.replaceState).toHaveBeenCalledWith({ sk: 1 }, '', '/connect/nebulakit');
		expect(r?.ok).toBe(true);
		expect(storage.getItem(PENDING_KEY)).toContain('https://example.com');
	});

	it('strips even a rejected fragment, and stores nothing', () => {
		const { loc, hist, storage } = setup(frag('javascript:alert(1)'));
		savePending(storage, { site: 'https://old.example', token: TOKEN, name: 'old' });
		const r = takeFragment(loc, hist, storage, prod);
		expect(hist.replaceState).toHaveBeenCalledOnce();
		expect(r?.ok).toBe(false);
		expect(storage.getItem(PENDING_KEY)).toBeNull();
	});

	it('leaves history alone on a plain visit', () => {
		const { loc, hist, storage } = setup('');
		expect(takeFragment(loc, hist, storage, prod)).toBeNull();
		expect(hist.replaceState).not.toHaveBeenCalled();
	});
});

describe('validateConnection (manual form)', () => {
	it('uses the same origin rules as the link', () => {
		expect(validateConnection('https://example.com', TOKEN, '', prod).ok).toBe(true);
		expect(validateConnection('https://192.168.0.1', TOKEN, '', prod).ok).toBe(false);
	});
});

describe('safeNext', () => {
	it.each(['//evil.test', '/\\evil.test', 'https://evil.test', '/connect/nebulakit/../x', '/connect/nebulakit?x=1', null])(
		'falls back to / for %s',
		(raw) => expect(safeNext(raw)).toBe('/')
	);
	it('allows the connect page', () => expect(safeNext('/connect/nebulakit')).toBe('/'.concat('connect/nebulakit')));
});
