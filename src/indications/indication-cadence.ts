// When a scheduled indication next runs. Daily times use the computer's local time zone.
import type { RuntimeIndicationCadence } from "../core/api-contract";

const MINUTE_MS = 60_000;

/** The first run time strictly after `after`. */
export function computeNextRunAt(cadence: RuntimeIndicationCadence, after: Date): Date {
	if (cadence.kind === "interval") {
		return new Date(after.getTime() + cadence.everyMinutes * MINUTE_MS);
	}
	const [hours, minutes] = cadence.time.split(":").map((part) => Number.parseInt(part, 10));
	const weekdays = new Set(cadence.weekdays);
	// Eight days covers a weekly schedule whose day is today but whose time has passed.
	for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
		const candidate = new Date(after.getFullYear(), after.getMonth(), after.getDate() + dayOffset, hours, minutes);
		if (candidate.getTime() <= after.getTime()) {
			continue;
		}
		if (weekdays.size === 0 || weekdays.has(candidate.getDay())) {
			return candidate;
		}
	}
	throw new Error("The schedule has no day to run on.");
}

export function describeCadence(cadence: RuntimeIndicationCadence): string {
	if (cadence.kind === "interval") {
		return cadence.everyMinutes % 60 === 0
			? `every ${cadence.everyMinutes / 60} hour${cadence.everyMinutes === 60 ? "" : "s"}`
			: `every ${cadence.everyMinutes} minutes`;
	}
	const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
	const on =
		cadence.weekdays.length === 0
			? "every day"
			: [...cadence.weekdays]
					.sort()
					.map((day) => days[day])
					.join(", ");
	return `${on} at ${cadence.time}`;
}
