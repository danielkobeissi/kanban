// Prompts and output parsing for the planner and reviewer stages.
// Kept free of I/O so the contract between stages is easy to read and to test.
import { buildProjectRulesPromptSection } from "../config/project-rules";
import type { RuntimeTaskReviewVerdict } from "../core/api-contract";

export const REVIEW_VERDICT_APPROVE_TOKEN = "VERDICT: APPROVE";
export const REVIEW_VERDICT_CHANGES_TOKEN = "VERDICT: CHANGES_REQUESTED";

// Without this, stages spend steps on commands their permissions refuse.
const READ_ONLY_NOTE =
	"You can only read: open and search files, and inspect changes with git diff, log, status and show. Do not try to run tests, builds or scripts.";

function withRulesSection(section: string): string {
	return section ? `\n${section}\n` : "";
}

/**
 * @param indicationsSection the project's indications for the planner, already rendered; it names
 * secrets but never holds their values.
 */
export function buildPlannerPrompt(taskPrompt: string, projectRules = "", indicationsSection = ""): string {
	const rulesSection = withRulesSection(
		buildProjectRulesPromptSection(
			projectRules,
			"Your plan must follow them, and must call out in Risks any step where a rule applies.",
		),
	);
	const indications = withRulesSection(indicationsSection);
	return `You are the PLANNER for a coding task. Another agent (the executor) will implement the task in this repository after you. You must not edit any files. ${READ_ONLY_NOTE}

Read the codebase as much as you need, then write an implementation plan the executor can follow without re-doing your research.

The plan must include:
1. Goal: one or two sentences restating what done looks like.
2. Relevant code: the files, functions and patterns the change touches, with paths.
3. Steps: an ordered list of concrete changes. Name the files to create or edit.
4. Tests: what to add or update, and the commands to run to verify.
5. Risks: edge cases, conventions to follow, and anything the executor must not break.

Reply with the plan only, in Markdown. No preamble.
${rulesSection}${indications}
<task>
${taskPrompt.trim()}
</task>`;
}

/** Adds the project's rules to the prompt the task agent starts with. */
export function buildExecutorPromptWithRules(executorPrompt: string, projectRules: string): string {
	const rulesSection = buildProjectRulesPromptSection(
		projectRules,
		"Follow them in everything you do for this task; they take precedence over the plan. A reviewer checks your change against them.",
	);
	if (!rulesSection || !executorPrompt.trim()) {
		return executorPrompt;
	}
	return `${executorPrompt.trimEnd()}

---
${rulesSection}`;
}

export function buildExecutorPromptWithPlan(taskPrompt: string, plan: string): string {
	return `${taskPrompt.trim()}

---
A planner agent has already researched this task and written the implementation plan below. Follow it, and use your own judgment where the code shows the plan is wrong or incomplete.

<implementation_plan>
${plan.trim()}
</implementation_plan>`;
}

export interface BuildReviewerPromptInput {
	taskPrompt: string;
	baseRef: string;
	diff: string;
	plan: string | null;
	projectRules?: string;
	/** The project's indications for the reviewer, already rendered. */
	indicationsSection?: string;
}

export function buildReviewerPrompt(input: BuildReviewerPromptInput): string {
	const planSection = input.plan
		? `
<implementation_plan>
${input.plan.trim()}
</implementation_plan>
`
		: "";
	const rulesSection = withRulesSection(
		buildProjectRulesPromptSection(
			input.projectRules ?? "",
			"Any part of the change that breaks one of them is a required change: name the rule it breaks.",
		),
	);
	const hasRules = rulesSection.length > 0;
	const indications = withRulesSection(input.indicationsSection ?? "");
	return `You are the REVIEWER for a coding task. An executor agent implemented the task below in this worktree. You must not edit any files. ${READ_ONLY_NOTE}

Review the change against the task${input.plan ? " and the implementation plan" : ""}. You may read files in the worktree to check context. Focus on:
- correctness bugs and missed requirements
- broken or missing tests for the changed behavior
- security problems
- clear violations of the repository's conventions${hasRules ? "\n- violations of the project rules below, each one quoting the rule" : ""}

Do not request changes for style preferences or optional polish.

<task>
${input.taskPrompt.trim()}
</task>
${planSection}${rulesSection}${indications}
<diff base="${input.baseRef}">
${input.diff}
</diff>

Reply in Markdown. If changes are needed, list each one as a numbered item with the file, the problem, and the fix.
The very last line of your reply must be exactly one of:
${REVIEW_VERDICT_APPROVE_TOKEN}
${REVIEW_VERDICT_CHANGES_TOKEN}`;
}

export interface ParsedReview {
	verdict: RuntimeTaskReviewVerdict;
	feedback: string;
}

/**
 * Reads the verdict from the last verdict line the reviewer wrote.
 * A reply without a verdict line is treated as requesting changes, so an
 * unclear review never lets a change through on its own.
 */
export function parseReviewerOutput(output: string): ParsedReview {
	const lines = output.split(/\r?\n/u);
	let verdict: RuntimeTaskReviewVerdict | null = null;
	let verdictLineIndex = -1;
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		// Tolerate markdown emphasis around the line; underscores inside the token are kept.
		const line = (lines[index] ?? "")
			.trim()
			.replace(/^[*`_#>\s]+|[*`_\s]+$/gu, "")
			.toUpperCase();
		if (line === REVIEW_VERDICT_APPROVE_TOKEN) {
			verdict = "approve";
		} else if (line === REVIEW_VERDICT_CHANGES_TOKEN) {
			verdict = "changes_requested";
		}
		if (verdict) {
			verdictLineIndex = index;
			break;
		}
	}
	const feedbackLines = verdictLineIndex >= 0 ? lines.filter((_, index) => index !== verdictLineIndex) : lines;
	return {
		verdict: verdict ?? "changes_requested",
		feedback: feedbackLines.join("\n").trim(),
	};
}
