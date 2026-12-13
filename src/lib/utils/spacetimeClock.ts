/**
 * The numbers behind the Spacetime Clock widget (https://clock.starspace.group).
 *
 * Two rings, both read clockwise from the top:
 *  - the date ring is the planet's trip round the sun, starting at the summer
 *    solstice of the viewer's hemisphere (June in the north, December in the south);
 *  - the time ring is one spin of the planet, starting at solar noon, with the
 *    daylight drawn as an arc centred on the top.
 * Angles are in degrees on a 0-359 scale, matching the website.
 */
import { sunTimes } from './solar';

const DAY_MS = 86400000;

export interface ClockRings {
	south: boolean;
	/** How far round the year, from the hemisphere's summer solstice. */
	dateAngle: number;
	/** How far round the day, from the last solar noon. */
	timeAngle: number;
	/** Daylight on the time ring, as angles clockwise from the top (from < to, may exceed 360). */
	day: { from: number; to: number } | 'all' | 'none';
	/** Today's sun for the place, as real moments (invalid Dates in polar day/night). */
	sunrise: Date;
	sunset: Date;
	solarNoon: Date;
}

function lastSummerSolstice(now: Date, south: boolean): Date {
	const month = south ? 11 : 5;
	let year = now.getUTCFullYear();
	if (Date.UTC(year, month, 21) > now.getTime()) year -= 1;
	return new Date(Date.UTC(year, month, 21));
}

export function clockRings(now: Date, lat: number, lon: number): ClockRings {
	const south = lat < 0;
	const days = Math.floor((now.getTime() - lastSummerSolstice(now, south).getTime()) / DAY_MS);
	const dateAngle = (days / 365.25) * 359;

	const today = sunTimes(now, lat, lon);
	const lastNoon =
		now.getTime() < today.solarNoon.getTime()
			? sunTimes(new Date(now.getTime() - DAY_MS), lat, lon).solarNoon
			: today.solarNoon;
	const timeAngle = ((now.getTime() - lastNoon.getTime()) / DAY_MS) * 359;

	// Daylight of the solar day the ring is currently showing.
	const shown = sunTimes(lastNoon, lat, lon);
	let day: ClockRings['day'];
	if (shown.polar === 'day') day = 'all';
	else if (shown.polar === 'night') day = 'none';
	else {
		const half = ((shown.sunset.getTime() - shown.sunrise.getTime()) / 2 / DAY_MS) * 360;
		day = { from: 360 - half, to: 360 + half };
	}
	return { south, dateAngle, timeAngle, day, sunrise: today.sunrise, sunset: today.sunset, solarNoon: today.solarNoon };
}
