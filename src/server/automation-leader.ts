// Every open board window receives the same events, so only one of them may review, commit and
// move cards on its own: the longest-connected one.
import type { RuntimeStateStreamAutomationLeaderMessage } from "../core/api-contract";

export function announceAutomationLeader<Client>(
	workspaceId: string,
	clients: ReadonlySet<Client>,
	send: (client: Client, message: RuntimeStateStreamAutomationLeaderMessage) => void,
): void {
	let isLeader = true;
	for (const client of clients) {
		send(client, { type: "automation_leader_updated", workspaceId, isLeader });
		isLeader = false;
	}
}
