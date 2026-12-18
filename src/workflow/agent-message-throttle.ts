// Keeps agents from flooding each other or looping: two agents that keep answering each other would
// otherwise run forever. Counts messages in a sliding window, in memory in the runtime.

export const AGENT_MESSAGE_WINDOW_MS = 10 * 60_000;

export interface AgentMessageThrottleLimits {
	windowMs: number;
	/** Messages one sender may send one recipient in the window. */
	perSenderToRecipient: number;
	/** Messages between two agents, both ways, in the window. More is treated as a loop. */
	perConversation: number;
	/** Messages one recipient may get from everyone in the window. */
	perRecipient: number;
}

export const DEFAULT_AGENT_MESSAGE_THROTTLE_LIMITS: AgentMessageThrottleLimits = {
	windowMs: AGENT_MESSAGE_WINDOW_MS,
	perSenderToRecipient: 4,
	perConversation: 6,
	perRecipient: 12,
};

interface SentMessage {
	from: string;
	to: string;
	at: number;
}

export type AgentMessageThrottleVerdict = { allowed: true } | { allowed: false; reason: string };

export class AgentMessageThrottle {
	private sent: SentMessage[] = [];

	constructor(private readonly limits: AgentMessageThrottleLimits = DEFAULT_AGENT_MESSAGE_THROTTLE_LIMITS) {}

	check(from: string, to: string, now: number = Date.now()): AgentMessageThrottleVerdict {
		this.prune(now);
		const minutes = Math.round(this.limits.windowMs / 60_000);
		const fromSender = this.sent.filter((message) => message.from === from && message.to === to).length;
		if (fromSender >= this.limits.perSenderToRecipient) {
			return {
				allowed: false,
				reason: `Sent ${fromSender} messages to this agent in the last ${minutes} minutes. Wait for it to work, or ask the user.`,
			};
		}
		const conversation = this.sent.filter(
			(message) => (message.from === from && message.to === to) || (message.from === to && message.to === from),
		).length;
		if (conversation >= this.limits.perConversation) {
			return {
				allowed: false,
				reason: `These two agents exchanged ${conversation} messages in the last ${minutes} minutes, which looks like a loop. Stop messaging and tell the user.`,
			};
		}
		const toRecipient = this.sent.filter((message) => message.to === to).length;
		if (toRecipient >= this.limits.perRecipient) {
			return {
				allowed: false,
				reason: `This agent got ${toRecipient} messages in the last ${minutes} minutes. Try again later.`,
			};
		}
		return { allowed: true };
	}

	record(from: string, to: string, now: number = Date.now()): void {
		this.prune(now);
		this.sent.push({ from, to, at: now });
	}

	private prune(now: number): void {
		const oldest = now - this.limits.windowMs;
		this.sent = this.sent.filter((message) => message.at > oldest);
	}
}
