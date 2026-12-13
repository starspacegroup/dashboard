declare module 'tz-lookup' {
	/** IANA timezone name for a latitude and longitude. */
	export default function tzlookup(lat: number, lon: number): string;
}
