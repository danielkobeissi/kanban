import { describe, expect, it } from "vitest";

import type { RuntimeTaskSessionSummary } from "../../src/core/api-contract";
import { reportsFailedChecks } from "../../src/core/failed-checks";

const summary = (finalMessage: string) => ({ latestHookActivity: { finalMessage } }) as RuntimeTaskSessionSummary;

describe("reportsFailedChecks", () => {
	it("is true only when the reply ends with the marker", () => {
		expect(reportsFailedChecks(summary("Lint is red. CHECKS FAILED"))).toBe(true);
		expect(reportsFailedChecks(summary("Lint is red. **CHECKS FAILED**"))).toBe(true);
		expect(reportsFailedChecks(summary("I would write CHECKS FAILED, but everything passed."))).toBe(false);
		expect(reportsFailedChecks(summary("All checks pass."))).toBe(false);
		expect(reportsFailedChecks(null)).toBe(false);
	});
});
