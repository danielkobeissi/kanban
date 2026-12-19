// An agent that cannot go on without the user ends its reply with "NEEDS USER:" and what it needs.
// Only the end of the reply counts, so mentioning the marker earlier in the text asks for nothing.
import type { RuntimeTaskSessionSummary } from "./api-contract";

const MAX_REQUEST_LENGTH = 600;
const NEEDS_USER_AT_END = /^.*\bNEEDS USER:[\s*_`]*(\S.*)$/su;

/** What the agent says only the user can provide, or null when it asks for nothing. */
export function getNeedsUserRequest(summary: RuntimeTaskSessionSummary | null | undefined): string | null {
	const activity = summary?.latestHookActivity;
	const text = (activity?.finalMessage ?? "").trimEnd();
	const request = NEEDS_USER_AT_END.exec(text)?.[1]?.replace(/[\s*_`]+$/u, "") ?? "";
	return request && request.length <= MAX_REQUEST_LENGTH ? request : null;
}
