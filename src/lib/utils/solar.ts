/**
 * Sunrise, sunset and solar noon for a place and day, after the algorithm in
 * Vladimir Agafonkin's SunCalc (BSD-2-Clause), which is itself based on the
 * formulas in Astronomical Algorithms. Pure functions, no dependencies.
 *
 * Accuracy is about a minute, plenty for a clock face. Where the sun never
 * rises or never sets (polar night / midnight sun) `sunrise` and `sunset` are
 * invalid Dates — test with `Number.isNaN(d.getTime())`.
 */

const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const OBLIQUITY = RAD * 23.4397;
/** Sun's centre this far below the horizon counts as the upper limb touching it. */
const HORIZON = -0.833 * RAD;

const toJulian = (date: Date) => date.valueOf() / DAY_MS - 0.5 + J1970;
const fromJulian = (j: number) => new Date((j + 0.5 - J1970) * DAY_MS);
const toDays = (date: Date) => toJulian(date) - J2000;

const declination = (l: number, b: number) =>
	Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l));

const solarMeanAnomaly = (d: number) => RAD * (357.5291 + 0.98560028 * d);

function eclipticLongitude(m: number) {
	const c = RAD * (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m));
	const perihelion = RAD * 102.9372;
	return m + c + perihelion + Math.PI;
}

const J0 = 0.0009;
const julianCycle = (d: number, lw: number) => Math.round(d - J0 - lw / (2 * Math.PI));
const approxTransit = (ht: number, lw: number, n: number) => J0 + (ht + lw) / (2 * Math.PI) + n;
const solarTransitJ = (ds: number, m: number, l: number) =>
	J2000 + ds + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * l);
const hourAngle = (h: number, phi: number, d: number) =>
	Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(d)) / (Math.cos(phi) * Math.cos(d)));

export interface SunTimes {
	solarNoon: Date;
	sunrise: Date;
	sunset: Date;
	/** Set when the sun never sets ('day') or never rises ('night') that day. */
	polar: 'day' | 'night' | null;
}

/** Sun times for the solar day that contains `date` at (`lat`, `lon`) — degrees, east positive. */
export function sunTimes(date: Date, lat: number, lon: number): SunTimes {
	const lw = RAD * -lon;
	const phi = RAD * lat;
	const d = toDays(date);
	const n = julianCycle(d, lw);
	const ds = approxTransit(0, lw, n);
	const m = solarMeanAnomaly(ds);
	const l = eclipticLongitude(m);
	const dec = declination(l, 0);
	const noon = solarTransitJ(ds, m, l);

	const cosW = (Math.sin(HORIZON) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
	const polar = cosW < -1 ? 'day' : cosW > 1 ? 'night' : null;
	const w = hourAngle(HORIZON, phi, dec);
	const set = solarTransitJ(approxTransit(w, lw, n), m, l);
	const rise = noon - (set - noon);
	return { solarNoon: fromJulian(noon), sunrise: fromJulian(rise), sunset: fromJulian(set), polar };
}
