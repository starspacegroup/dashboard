/**
 * Where /signin may send the user after signing in. An exact allow-list, not a
 * "starts with /" check: anything else (//evil.test, /\evil.test, encoded
 * tricks) falls back to the dashboard, so `?next=` can never be an open redirect.
 */
const ALLOWED_NEXT = new Set(['/', '/connect/nebulakit']);

export function safeNext(raw: string | null | undefined): string {
	return raw && ALLOWED_NEXT.has(raw) ? raw : '/';
}
