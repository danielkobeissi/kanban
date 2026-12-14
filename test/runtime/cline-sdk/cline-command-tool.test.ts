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
});
