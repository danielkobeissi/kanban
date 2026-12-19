import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KanbanChatHistoryDialog } from "@/components/kanban-chats/kanban-chat-history-dialog";
import type { KanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { RuntimeKanbanChat, RuntimeKanbanChatGroup } from "@/runtime/types";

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
		groupId: null,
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
	const moveChat = vi.fn();
	const createGroup = vi.fn();
	const updateGroup = vi.fn();
	const deleteGroup = vi.fn();
	const onOpenChange = vi.fn();

	beforeEach(async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		renameChat.mockReset().mockResolvedValue(true);
		deleteChat.mockReset().mockResolvedValue(true);
		for (const action of [moveChat, createGroup, updateGroup, deleteGroup]) {
			action.mockReset().mockResolvedValue(true);
		}
		window.localStorage.clear();
		onOpenChange.mockReset();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await render(CHATS, []);
	});

	async function render(chats: RuntimeKanbanChat[], groups: RuntimeKanbanChatGroup[]): Promise<void> {
		const chatBoard = {
			chats,
			groups,
			viewedChat: chats[0] ?? null,
			selectChat: vi.fn(),
			refreshChats: vi.fn(),
			renameChat,
			deleteChat,
			moveChat,
			createGroup,
			updateGroup,
			deleteGroup,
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
	}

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

	function nameInput(label = "Chat name"): HTMLInputElement | null {
		return document.querySelector(`input[aria-label="${label}"]`);
	}

	async function typeName(value: string, label?: string): Promise<void> {
		await act(async () => {
			const input = nameInput(label);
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

	describe("groups", () => {
		const GROUPS: RuntimeKanbanChatGroup[] = [
			{ id: "g-1", name: "Design", color: "purple" },
			{ id: "g-2", name: "Bugs", color: null },
		];
		const GROUPED_CHATS = CHATS.map((chat) => (chat.id === "chat-1" ? { ...chat, groupId: "g-1" } : chat));

		async function openGroupMenu(chatName: string): Promise<void> {
			await act(async () => {
				button(`Move "${chatName}" to a group`).dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
				);
			});
		}

		function menuItems(): HTMLElement[] {
			return [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')];
		}

		async function pickMenuItem(name: string): Promise<void> {
			const item = menuItems().find((element) => element.textContent === name);
			if (!item) {
				throw new Error(`No menu item "${name}"`);
			}
			await act(async () => item.click());
			// The menu hands back the focus a moment after it closes.
			await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
		}

		function groupHeader(name: string): HTMLButtonElement {
			const headers = [...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
			const match = headers.find((element) => element.textContent?.startsWith(name));
			if (!match) {
				throw new Error(`No group "${name}"`);
			}
			return match;
		}

		it("shows no group headings until there is a group", () => {
			expect(document.querySelector("h3")).toBeNull();
		});

		it("lists chats under their group, and the rest under Ungrouped", async () => {
			await render(GROUPED_CHATS, GROUPS);

			const ungrouped = document.querySelector('section[aria-label="Ungrouped"]')?.textContent ?? "";
			expect(ungrouped).toContain("Dark mode");
			expect(ungrouped).toContain("Earlier tasks");
			expect(ungrouped).not.toContain("Login page");
			expect(document.body.textContent).toContain("Login page");
			expect(document.body.textContent).toContain("No chats in this group yet.");
		});

		it("collapses a group, still showing that an agent works in it, and remembers it", async () => {
			await render(GROUPED_CHATS, GROUPS);
			await act(async () => groupHeader("Design").click());

			expect(document.body.textContent).not.toContain("Login page");
			expect(groupHeader("Design").textContent).toContain("Working");

			await act(async () => root.unmount());
			root = createRoot(container);
			await render(GROUPED_CHATS, GROUPS);
			expect(groupHeader("Design").getAttribute("aria-expanded")).toBe("false");
			expect(groupHeader("Bugs").getAttribute("aria-expanded")).toBe("true");
		});

		it("moves a chat to another group, or out of its group", async () => {
			await render(GROUPED_CHATS, GROUPS);

			await openGroupMenu("Login page");
			await pickMenuItem("Bugs");
			expect(moveChat).toHaveBeenLastCalledWith("chat-1", "g-2");

			await openGroupMenu("Login page");
			await pickMenuItem("Remove from group");
			expect(moveChat).toHaveBeenLastCalledWith("chat-1", null);

			await openGroupMenu("Dark mode");
			expect(menuItems().map((item) => item.textContent)).toEqual(["Design", "Bugs", "New group…"]);
		});

		it("creates an empty group with a color", async () => {
			await click("New group");
			expect(button("Create group").disabled).toBe(true);
			await typeName("  Design ", "Group name");
			await click("Purple");
			await click("Create group");

			expect(createGroup).toHaveBeenCalledWith("Design", "purple", undefined);
			expect(nameInput("Group name")).toBeNull();
		});

		it("creates a group for a chat from its menu", async () => {
			await openGroupMenu("Login page");
			await pickMenuItem("New group…");
			expect(document.body.textContent).toContain('New group for "Login page"');
			expect(document.activeElement).toBe(nameInput("Group name"));
			await typeName("Design", "Group name");
			await click("Create group");

			expect(createGroup).toHaveBeenCalledWith("Design", null, "chat-1");
		});

		it("renames a group and changes its color", async () => {
			await render(GROUPED_CHATS, GROUPS);
			await click('Edit group "Design"');
			expect(nameInput("Group name")?.value).toBe("Design");
			await typeName("Look and feel", "Group name");
			await click("No color");
			await click("Save");

			expect(updateGroup).toHaveBeenCalledWith("g-1", "Look and feel", null);
		});

		it("deletes a group only after confirming, and says its chats are kept", async () => {
			await render(GROUPED_CHATS, GROUPS);
			await click('Delete group "Design"');
			expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Its 1 chat is kept");
			expect(deleteGroup).not.toHaveBeenCalled();

			await click("Delete group");
			expect(deleteGroup).toHaveBeenCalledWith("g-1");
			expect(deleteChat).not.toHaveBeenCalled();
		});

		it("cannot move Earlier tasks, which is not a chat", () => {
			expect(() => button('Move "Earlier tasks" to a group')).toThrow();
		});
	});
});
