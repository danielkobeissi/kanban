import { describe, expect, it } from "vitest";

import { buildStageAgentInvocation } from "../../../src/workflow/stage-agent-command";

const paths = { promptFilePath: "/tmp/prompt.md", outputFilePath: "/tmp/output.md" };

describe("buildStageAgentInvocation", () => {
	it("runs Claude Code in print mode, read-only, with the model and the prompt on stdin", () => {
		const invocation = buildStageAgentInvocation({ agentId: "claude", model: "opus", effort: "low", ...paths });
		// Started without the user's setup, but keeping project instructions and their effort level.
		expect(invocation.args.join(" ")).toContain("--setting-sources project,local --strict-mcp-config");
		expect(invocation.args.join(" ")).toContain("--effort low");
		expect(invocation.binary).toBe("claude");
		expect(invocation.args).toContain("--print");
		expect(invocation.args[invocation.args.indexOf("--permission-mode") + 1]).toBe("default");
		expect(invocation.args).toContain("Edit");
		expect(invocation.args.slice(-2)).toEqual(["--model", "opus"]);
		expect(invocation.promptViaStdin).toBe(true);
		expect(invocation.outputSource).toBe("stdout");
	});

	it("omits the model flag when no model is set", () => {
		const invocation = buildStageAgentInvocation({ agentId: "claude", model: "  ", ...paths });
		expect(invocation.args).not.toContain("--model");
	});

	it("runs Codex exec in a read-only sandbox and reads the final message from a file", () => {
		const invocation = buildStageAgentInvocation({ agentId: "codex", model: "gpt-5.5", ...paths });
		expect(invocation.args[0]).toBe("exec");
		expect(invocation.args).toEqual(expect.arrayContaining(["--sandbox", "read-only"]));
		expect(invocation.args).toEqual(expect.arrayContaining(["--output-last-message", paths.outputFilePath]));
		expect(invocation.args.at(-1)).toBe("-");
		expect(invocation.outputSource).toBe("file");
	});

	it("runs Droid exec with the prompt file", () => {
		const invocation = buildStageAgentInvocation({ agentId: "droid", model: "", ...paths });
		expect(invocation.args).toEqual(["exec", "--file", paths.promptFilePath]);
		expect(invocation.promptViaStdin).toBe(false);
	});
});
