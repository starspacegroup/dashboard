let loading: Promise<void> | null = null;

/**
 * Add the Google Maps script to the page once. Every caller, from every traffic
 * widget, shares the same load: a second script tag makes Google complain and
 * misbehave. A failed load is forgotten so that a later call can try again.
 */
export function loadGoogleMaps(apiKey: string): Promise<void> {
	if (typeof google !== 'undefined' && google.maps) return Promise.resolve();

	loading ??= new Promise((resolve, reject) => {
		const script = document.createElement('script');
		script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&v=weekly`;
		script.async = true;
		script.defer = true;
		script.onload = () => resolve();
		script.onerror = () => {
			loading = null;
			script.remove();
			reject(new Error('Failed to load Google Maps API'));
		};
		document.head.appendChild(script);
	});
	return loading;
}
