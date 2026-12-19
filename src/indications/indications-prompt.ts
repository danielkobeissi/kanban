// Builds the <project_indications> block added to each agent's prompt. It holds instructions and
// secret names only: secret values reach a command through `kanban indications exec`, never a prompt.
import type { RuntimeProjectIndication } from "../core/api-contract";

export type IndicationAgentRole = "taskAgent" | "kanbanAgent" | "planner" | "reviewer";

export interface BuildIndicationsPromptOptions {
	role: IndicationAgentRole;
	workspaceId: string;
	/** The command that runs the Kanban CLI, for example "kanban". */
	kanbanCommand: string;
	/** The task the agent works on; recorded in the audit log of each secret use. */
	taskId?: string;
}

function quoteArgument(value: string): string {
	return /^[A-Za-z0-9_./:-]+$/u.test(value) ? value : `"${value.replace(/"/gu, '\\"')}"`;
}

function canUseSecrets(role: IndicationAgentRole): boolean {
	return role === "taskAgent" || role === "kanbanAgent";
}

function renderIndication(indication: RuntimeProjectIndication, options: BuildIndicationsPromptOptions): string {
	const lines = [`## ${indication.title} (id: ${indication.id})`];
	if (indication.whenToUse) {
		lines.push(`When to use: ${indication.whenToUse}`);
	}
	if (indication.instructions) {
		lines.push("", indication.instructions);
	}
	if (indication.secrets.length > 0) {
		lines.push("", "Secrets:");
		for (const secret of indication.secrets) {
			const detail = secret.kind === "file" ? "path of a file holding the value" : "the value";
			lines.push(`- ${secret.name} (${detail})${secret.description ? `: ${secret.description}` : ""}`);
		}
		if (canUseSecrets(options.role)) {
			const taskOption = options.taskId ? ` --task-id ${quoteArgument(options.taskId)}` : "";
			lines.push(
				"",
				`Run a command with them: \`${options.kanbanCommand} indications exec --project ${quoteArgument(options.workspaceId)}${taskOption} ${quoteArgument(indication.id)} -- <program> <args...>\``,
				"Inside that command each secret is an environment variable of the same name, for example $" +
					`${indication.secrets[0]?.name ?? "NAME"}. Kanban hides their values in the command's output.`,
			);
			if (indication.requireApproval) {
				lines.push(
					"The user approves each such command in Kanban, so it may wait a few minutes. Run one complete command per use, and if it is denied, do not retry it: say what you needed instead.",
				);
			}
		} else {
			lines.push("", "You cannot use these secrets. Mention them in your output if a step needs them.");
		}
	}
	return lines.join("\n");
}

export function buildProjectIndicationsPromptSection(
	indications: RuntimeProjectIndication[],
	options: BuildIndicationsPromptOptions,
): string {
	const visible = indications.filter((indication) => indication.audience[options.role]);
	if (visible.length === 0) {
		return "";
	}
	const secretRules = canUseSecrets(options.role)
		? `
Secrets are only available through the exec command below. Never print, echo, write to a file, commit, or put in a task or message the value of a secret, and never try to read it some other way. Use secrets only for the scenario their indication describes.`
		: "";
	return `<project_indications>
The project owner wrote these indications for specific scenarios. Use the ones whose "When to use" matches what you are doing, and ignore the rest.${secretRules}

${visible.map((indication) => renderIndication(indication, options)).join("\n\n")}
</project_indications>`;
}
