import { describe, expect, it } from "vitest";

import { computeNextRunAt, describeCadence } from "../../../src/indications/indication-cadence";

describe("computeNextRunAt", () => {
	it("adds the interval", () => {
		const from = new Date(2026, 11, 18, 10, 0);
		expect(computeNextRunAt({ kind: "interval", everyMinutes: 90 }, from)).toEqual(new Date(2026, 11, 18, 11, 30));
	});

	it("runs today when the time has not passed yet, tomorrow otherwise", () => {
		const cadence = { kind: "daily" as const, time: "03:00", weekdays: [] };
		expect(computeNextRunAt(cadence, new Date(2026, 11, 18, 2, 0))).toEqual(new Date(2026, 11, 18, 3, 0));
		expect(computeNextRunAt(cadence, new Date(2026, 11, 18, 3, 0))).toEqual(new Date(2026, 11, 19, 3, 0));
	});

	it("waits for the next allowed weekday", () => {
		// 18 Dec 2026 is a Friday; Monday is day 1.
		const cadence = { kind: "daily" as const, time: "09:30", weekdays: [1] };
		expect(computeNextRunAt(cadence, new Date(2026, 11, 18, 12, 0))).toEqual(new Date(2026, 11, 21, 9, 30));
	});

	it("describes a cadence", () => {
		expect(describeCadence({ kind: "interval", everyMinutes: 120 })).toBe("every 2 hours");
		expect(describeCadence({ kind: "daily", time: "03:00", weekdays: [1, 5] })).toBe("Mon, Fri at 03:00");
	});
});
