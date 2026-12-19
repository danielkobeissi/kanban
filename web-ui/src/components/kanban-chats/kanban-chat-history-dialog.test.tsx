import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KanbanChatHistoryDialog } from "@/components/kanban-chats/kanban-chat-history-dialog";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { RuntimeKanbanChat } from "@/runtime/types";

vi.mock("@/runtime/trpc-client", () => ({ getRuntimeTrpcClient: () => ({}) }));

function createChat(overrides: Partial<RuntimeKanbanChat>): RuntimeKanbanChat {
	return {
		id: "chat-1",
		title: "Login page",
		createdAt: 1,
		isActive: false,
		hasMessages: false,
		sessionChatId: "chat-1",
		hasConversation: true,
		tasks: [],
		...overrides,
	};
}

const CHATS = [
	createChat({ id: "chat-2", title: "Dark mode", isActive: true }),
	createChat({ tasks: [{ id: "a", title: "A", columnId: "backlog" }] }),
	createChat({ id: "earlier", title: "Earlier tasks", sessionChatId: null }),
];

describe("KanbanChatHistoryDialog", () => {
	let container: HTMLDivElement;
	let root: Root;
	const renameChat = vi.fn();
	const deleteChat = vi.fn();
	const onOpenChange = vi.fn();

	beforeEach(async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		renameChat.mockReset().mockResolvedValue(true);
		deleteChat.mockReset().mockResolvedValue(true);
		onOpenChange.mockReset();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		const chatBoard = {
			chats: CHATS,
			viewedChat: CHATS[0] ?? null,
			selectChat: vi.fn(),
			refreshChats: vi.fn(),
			renameChat,
			deleteChat,
		} as unknown as KanbanChatBoard;
		await act(async () =>
			root.render(
				<KanbanChatHistoryDialog
					open
					onOpenChange={onOpenChange}
					workspaceId="project"
					chatBoard={chatBoard}
					chatStates={{ "chat-1": "running" }}
				/>,
			),
		);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
	});

	function button(name: string): HTMLButtonElement {
		const match = [...document.querySelectorAll("button")].find(
			(element) => (element.getAttribute("aria-label") ?? element.textContent) === name,
		);
		if (!match) {
			throw new Error(`No button "${name}"`);
		}
		return match;
	}

	async function click(name: string): Promise<void> {
		await act(async () => button(name).click());
	}

	function nameInput(): HTMLInputElement | null {
		return document.querySelector('input[aria-label="Chat name"]');
	}

	async function typeName(value: string): Promise<void> {
		await act(async () => {
			const input = nameInput();
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
	}

	it("renames a chat in its row", async () => {
		await click('Rename "Login page"');
		expect(nameInput()?.value).toBe("Login page");

		await typeName("Sign-in flow");
		await click("Save");

		expect(renameChat).toHaveBeenCalledWith("chat-1", "Sign-in flow");
		expect(nameInput()).toBeNull();
	});

	it("keeps what was typed when the name could not be saved", async () => {
		renameChat.mockResolvedValue(false);
		await click('Rename "Login page"');
		await typeName("Sign-in flow");
		await click("Save");
		expect(nameInput()?.value).toBe("Sign-in flow");
	});

	it("does not save a blank name", async () => {
		await click('Rename "Login page"');
		await typeName("   ");
		expect(button("Save").disabled).toBe(true);
	});

	it("leaves the edit on Escape without closing the history", async () => {
		await click('Rename "Login page"');
		await act(async () => {
			nameInput()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		expect(nameInput()).toBeNull();
		expect(renameChat).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("deletes a chat only after confirming, and says what happens to its agent and tasks", async () => {
		await click('Delete "Login page"');
		const confirmation = document.querySelector('[role="alertdialog"]')?.textContent ?? "";
		expect(confirmation).toContain("Login page");
		expect(confirmation).toContain("will be stopped");
		expect(confirmation).toContain("1 task stays on the board");
		expect(deleteChat).not.toHaveBeenCalled();

		await click("Cancel");
		expect(deleteChat).not.toHaveBeenCalled();

		await click('Delete "Login page"');
		await click("Delete chat");
		expect(deleteChat).toHaveBeenCalledWith("chat-1");
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	});

	it("says a new chat opens when the current one is deleted", async () => {
		await click('Delete "Dark mode"');
		expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("A new, empty chat opens");
	});

	it("offers neither for Earlier tasks, which is not a chat", () => {
		expect(() => button('Rename "Earlier tasks"')).toThrow();
		expect(() => button('Delete "Earlier tasks"')).toThrow();
	});
});
