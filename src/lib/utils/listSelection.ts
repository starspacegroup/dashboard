/**
 * Move the highlighted row of a keyboard-driven list, wrapping at both ends.
 * An empty list stays at 0: `% 0` is NaN, and a NaN highlight never recovers.
 */
export function moveSelection(index: number, step: 1 | -1, length: number): number {
	if (length <= 0) return 0;
	return (index + step + length) % length;
}
