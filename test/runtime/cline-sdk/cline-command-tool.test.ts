import { describe, expect, it } from "vitest";

import { createKanbanCommandTool } from "../../../src/cline-sdk/cline-command-tool";

const context = { agentId: "test", conversationId: "test", iteration: 1 };

describe("createKanbanCommandTool", () => {
	it("replaces the built-in command tool and applies the given time limit", async () => {
		const tool = createKanbanCommandTool(process.cwd(), 500);

		const result = await tool.execute({ commands: ['node -e "setTimeout(() => {}, 5000)"'] }, context);

		expect(tool.name).toBe("run_commands");
		expect(JSON.stringify(result).toLowerCase()).toContain("timed out");
	}, 30_000);

	it("shows what a failed command printed", async () => {
		const tool = createKanbanCommandTool(process.cwd());

		const result = JSON.stringify(
			await tool.execute(
				{
					commands: [
						{
							command: "node",
							args: ["-e", "console.log('VERIFY: FAIL'); console.error('on stderr'); process.exit(3)"],
						},
					],
				},
				context,
			),
		);

		expect(result).toContain("exited with code 3");
		expect(result).toContain("VERIFY: FAIL");
		expect(result).toContain("on stderr");
		expect(result).toContain('"success":false');
	}, 30_000);

	it("returns the output of a command that succeeds", async () => {
		const tool = createKanbanCommandTool(process.cwd());

		const result = JSON.stringify(await tool.execute({ commands: ['node -e "console.log(6 * 7)"'] }, context));

		expect(result).toContain("42");
		expect(result).toContain('"success":true');
	}, 30_000);
});
