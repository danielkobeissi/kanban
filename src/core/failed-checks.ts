// An agent that stops with failing checks ends its reply with this marker, as the project rules
// block asks. Kanban then does not commit the work for it. Only the end of the reply counts, so
// mentioning the marker earlier in the text holds nothing.
import type { RuntimeTaskSessionSummary } from "./api-contract";
import { getNeedsUserRequest } from "./needs-user";

const FAILED_CHECKS_AT_END = /\bCHECKS FAILED[\s*_`'".!]*$/u;

export function reportsFailedChecks(summary: RuntimeTaskSessionSummary | null | undefined): boolean {
	const activity = summary?.latestHookActivity;
	return FAILED_CHECKS_AT_END.test(activity?.finalMessage ?? activity?.activityText ?? "");
}

/** Work the agent itself says is not finished is never committed for it. */
export function holdsAutoCommit(summary: RuntimeTaskSessionSummary | null | undefined): boolean {
	return reportsFailedChecks(summary) || getNeedsUserRequest(summary) !== null;
}
