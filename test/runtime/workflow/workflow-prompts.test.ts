import { describe, expect, it } from "vitest";

import {
	buildExecutorPromptWithPlan,
	buildExecutorPromptWithRules,
	buildPlannerPrompt,
	buildReviewerPrompt,
	parseReviewerOutput,
	REVIEW_VERDICT_APPROVE_TOKEN,
	REVIEW_VERDICT_CHANGES_TOKEN,
} from "../../../src/workflow/workflow-prompts";

describe("parseReviewerOutput", () => {
	it("reads an approve verdict from the last line and strips it from the feedback", () => {
		const parsed = parseReviewerOutput(`Looks good.\n\n${REVIEW_VERDICT_APPROVE_TOKEN}`);
		expect(parsed).toEqual({ verdict: "approve", feedback: "Looks good." });
	});

	it("reads a changes verdict wrapped in markdown emphasis", () => {
		const parsed = parseReviewerOutput(`1. Fix the null check.\n\n**${REVIEW_VERDICT_CHANGES_TOKEN}**\n`);
		expect(parsed.verdict).toBe("changes_requested");
		expect(parsed.feedback).toBe("1. Fix the null check.");
	});

	it("uses the last verdict line when the reviewer quotes both tokens", () => {
		const parsed = parseReviewerOutput(
			`The format is ${REVIEW_VERDICT_APPROVE_TOKEN} or not.\n${REVIEW_VERDICT_APPROVE_TOKEN}\nwait\n${REVIEW_VERDICT_CHANGES_TOKEN}`,
		);
		expect(parsed.verdict).toBe("changes_requested");
	});

	it("treats a reply without a verdict as requesting changes", () => {
		expect(parseReviewerOutput("I am not sure.")).toEqual({
			verdict: "changes_requested",
			feedback: "I am not sure.",
		});
	});
});

describe("stage prompts", () => {
	it("hands the plan to the executor after the original task", () => {
		const prompt = buildExecutorPromptWithPlan("Add a dark mode toggle", "1. Edit settings.tsx");
		expect(prompt.startsWith("Add a dark mode toggle")).toBe(true);
		expect(prompt).toContain("<implementation_plan>\n1. Edit settings.tsx\n</implementation_plan>");
	});

	it("includes the plan in the reviewer prompt only when one exists", () => {
		const withPlan = buildReviewerPrompt({ taskPrompt: "task", baseRef: "main", diff: "diff", plan: "the plan" });
		const withoutPlan = buildReviewerPrompt({ taskPrompt: "task", baseRef: "main", diff: "diff", plan: null });
		expect(withPlan).toContain("<implementation_plan>");
		expect(withoutPlan).not.toContain("<implementation_plan>");
		expect(withoutPlan).toContain('<diff base="main">');
		expect(withoutPlan.trimEnd().endsWith(REVIEW_VERDICT_CHANGES_TOKEN)).toBe(true);
	});
});

describe("project rules in stage prompts", () => {
	const rules = "- Never edit generated files.";

	it("gives the rules to the planner, the task agent and the reviewer", () => {
		expect(buildPlannerPrompt("Add a flag.", rules)).toContain(`<project_rules>`);
		expect(buildPlannerPrompt("Add a flag.", rules)).toContain(rules);

		const executorPrompt = buildExecutorPromptWithRules("Add a flag.", rules);
		expect(executorPrompt.startsWith("Add a flag.")).toBe(true);
		expect(executorPrompt).toContain(rules);

		const reviewerPrompt = buildReviewerPrompt({
			taskPrompt: "Add a flag.",
			baseRef: "main",
			diff: "diff --git a/x b/x",
			plan: null,
			projectRules: rules,
		});
		expect(reviewerPrompt).toContain("violations of the project rules below");
		expect(reviewerPrompt).toContain(rules);
		expect(reviewerPrompt.trimEnd().endsWith(REVIEW_VERDICT_CHANGES_TOKEN)).toBe(true);
	});

	it("leaves prompts unchanged when the project has no rules", () => {
		expect(buildPlannerPrompt("Add a flag.")).not.toContain("<project_rules>");
		expect(buildExecutorPromptWithRules("Add a flag.", "  ")).toBe("Add a flag.");
		// A resumed task with no prompt gets no rules-only message.
		expect(buildExecutorPromptWithRules("", rules)).toBe("");
		expect(buildReviewerPrompt({ taskPrompt: "Add a flag.", baseRef: "main", diff: "", plan: null })).not.toContain(
			"project rules",
		);
	});
});
