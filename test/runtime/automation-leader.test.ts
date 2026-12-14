import { describe, expect, it } from "vitest";

import { announceAutomationLeader } from "../../src/server/automation-leader";

function announce(clients: Set<string>) {
	const sent: [string, boolean][] = [];
	announceAutomationLeader("project", clients, (client, message) => sent.push([client, message.isLeader]));
	return sent;
}

describe("announceAutomationLeader", () => {
	it("makes the longest-connected window the only leader", () => {
		expect(announce(new Set(["first", "second"]))).toEqual([
			["first", true],
			["second", false],
		]);
	});

	it("hands over to the next window when the leader disconnects", () => {
		const clients = new Set(["first", "second"]);
		clients.delete("first");
		expect(announce(clients)).toEqual([["second", true]]);
	});
});
