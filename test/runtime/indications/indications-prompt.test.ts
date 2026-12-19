import { describe, expect, it } from "vitest";

import type { RuntimeProjectIndication } from "../../../src/core/api-contract";
import { buildProjectIndicationsPromptSection } from "../../../src/indications/indications-prompt";

const prod: RuntimeProjectIndication = {
	id: "prod",
	title: "Production server",
	whenToUse: "Deploying",
	instructions: "Use ssh deploy@prod.example.test",
	audience: { taskAgent: true, kanbanAgent: false, planner: true, reviewer: false },
	requireApproval: false,
	secrets: [
		{ name: "PROD_SSH_PASSWORD", description: "deploy user", kind: "text", source: "local", ref: null, updatedAt: 1 },
	],
	schedule: null,
	scheduleUpdatedAt: null,
	updatedAt: 1,
};

describe("buildProjectIndicationsPromptSection", () => {
	it("tells the task agent how to run a command with the secrets", () => {
		const section = buildProjectIndicationsPromptSection([prod], {
			role: "taskAgent",
			workspaceId: "ws1",
			kanbanCommand: "kanban",
			taskId: "t1",
		});
		expect(section).toContain("<project_indications>");
		expect(section).toContain("kanban indications exec --project ws1 --task-id t1 prod -- <program> <args...>");
		expect(section).toContain("PROD_SSH_PASSWORD");
		expect(section).toContain("Never print");
	});

	it("tells the planner it cannot use the secrets", () => {
		const section = buildProjectIndicationsPromptSection([prod], {
			role: "planner",
			workspaceId: "ws1",
			kanbanCommand: "kanban",
		});
		expect(section).toContain("You cannot use these secrets");
		expect(section).not.toContain("indications exec");
	});

	it("leaves out indications the role is not in the audience of", () => {
		expect(
			buildProjectIndicationsPromptSection([prod], {
				role: "reviewer",
				workspaceId: "ws1",
				kanbanCommand: "kanban",
			}),
		).toBe("");
	});
});
