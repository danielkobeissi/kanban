// Sends a follow-up instruction to a task's running agent, on whichever path it uses:
// the native Cline chat, or a PTY-backed CLI where the text is pasted then submitted.
// Shared by git actions (commit/PR prompts) and reviewer feedback.
import type { SendTerminalInputOptions } from "@/terminal/terminal-input";

const PTY_SUBMIT_DELAY_MS = 200;

export interface TaskAgentPromptTransport {
	sendTaskSessionInput: (
		taskId: string,
		text: string,
		options?: SendTerminalInputOptions,
	) => Promise<{ ok: boolean; message?: string }>;
	sendTaskChatMessage: (
		taskId: string,
		text: string,
		options?: { mode?: "plan" | "act"; automated?: boolean },
	) => Promise<{ ok: boolean; message?: string }>;
}

export interface SendTaskAgentPromptResult {
	ok: boolean;
	message?: string;
}

export async function sendTaskAgentPrompt(
	transport: TaskAgentPromptTransport,
	input: { taskId: string; prompt: string; useClineChat: boolean },
): Promise<SendTaskAgentPromptResult> {
	if (input.useClineChat) {
		const sent = await transport.sendTaskChatMessage(input.taskId, input.prompt, { mode: "act", automated: true });
		return sent.ok
			? { ok: true }
			: { ok: false, message: sent.message ?? "Could not send instructions to the task chat session." };
	}
	const typed = await transport.sendTaskSessionInput(input.taskId, input.prompt, {
		appendNewline: false,
		mode: "paste",
		automated: true,
	});
	if (!typed.ok) {
		return { ok: false, message: typed.message ?? "Could not send instructions to the task session." };
	}
	await new Promise<void>((resolve) => {
		window.setTimeout(resolve, PTY_SUBMIT_DELAY_MS);
	});
	const submitted = await transport.sendTaskSessionInput(input.taskId, "\r", {
		appendNewline: false,
		automated: true,
	});
	return submitted.ok
		? { ok: true }
		: { ok: false, message: submitted.message ?? "Could not submit instructions to the task session." };
}
