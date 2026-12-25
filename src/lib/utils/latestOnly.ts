/**
 * For a request the user can replace while it is in flight. Call the returned
 * function when a request starts; what it gives back says, once the answer is
 * in, whether that request is still the newest one.
 */
export function latestOnly(): () => () => boolean {
	let newest = 0;
	return () => {
		const mine = ++newest;
		return () => mine === newest;
	};
}
