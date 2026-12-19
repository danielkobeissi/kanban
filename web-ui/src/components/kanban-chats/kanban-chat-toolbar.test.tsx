import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KanbanChatToolbar } from "@/components/kanban-chats/kanban-chat-toolbar";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { RuntimeKanbanChat } from "@/runtime/types";

vi.mock("@/runtime/trpc-client", () => ({ getRuntimeTrpcClient: () => ({}) }));

function createChat(id: string, title: string | null): RuntimeKanbanChat {
	return {
		id,
		title,
		createdAt: 1,
		isActive: true,
		hasMessages: false,
		sessionChatId: id,
		hasConversation: true,
		groupId: null,
		tasks: [],
	};
}

describe("KanbanChatToolbar", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
	});

	async function render(activeChat: RuntimeKanbanChat | null, viewedChat = activeChat): Promise<void> {
		const chatBoard = {
			chats: activeChat ? [activeChat] : [],
			groups: [],
			activeChat,
			viewedChat,
			selectChat: vi.fn(),
			refreshChats: vi.fn(),
		} as unknown as KanbanChatBoard;
		await act(async () =>
			root.render(
				<KanbanChatToolbar workspaceId="project" onNewChat={null} chatBoard={chatBoard} chatStates={{}} />,
			),
		);
	}

	const heading = () => container.querySelector("h2");

	it("shows the open chat's title, with the full text on hover", async () => {
		await render(createChat("a", "Login page"));

		expect(heading()?.textContent).toBe("Login page");
		expect(heading()?.title).toBe("Login page");
	});

	it("follows a rename and a switch to another chat", async () => {
		await render(createChat("a", "Login page"));
		await render(createChat("a", "Sign-in work"));
		expect(heading()?.textContent).toBe("Sign-in work");

		await render(createChat("b", "Dark mode"));
		expect(heading()?.textContent).toBe("Dark mode");
	});

	it("calls a chat without a title a new chat", async () => {
		await render(createChat("a", null));

		expect(heading()?.textContent).toBe("New chat");
	});

	it("names the chat the agent is in while the board shows another", async () => {
		await render(createChat("a", "Login page"), createChat("earlier", "Earlier tasks"));

		expect(heading()?.textContent).toBe("Login page");
	});

	it("shows no title until the chats are loaded", async () => {
		await render(null);

		expect(heading()).toBeNull();
	});
});
