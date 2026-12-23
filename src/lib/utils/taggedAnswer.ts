/**
 * An answer remembered together with what was asked for. A widget whose
 * selection can change while a request is in flight (coin, currency, timeframe)
 * must never draw one selection's numbers under another's name.
 */
export interface Tagged<T> {
	key: string;
	value: T;
}

/** Keep `answer` only if it is for what is selected now. A late one is dropped. */
export function accept<T>(held: Tagged<T> | null, selected: string, answer: Tagged<T>): Tagged<T> | null {
	return answer.key === selected ? answer : held;
}

/** The value to draw for the selection, or null when there is none for it. */
export function shown<T>(held: Tagged<T> | null, selected: string): T | null {
	return held && held.key === selected ? held.value : null;
}
