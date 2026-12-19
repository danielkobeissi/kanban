import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type KanbanChatBoard, useKanbanChatBoard } from "@/hooks/use-kanban-chat-board";
import type { RuntimeKanbanChat } from "@/runtime/types";
import type { BoardData } from "@/types";

const getKanbanChatsMock = vi.hoisted(() => vi.fn());
const activateKanbanChatMock = vi.hoisted(() => vi.fn());
const renameKanbanChatMock = vi.hoisted(() => vi.fn());
const deleteKanbanChatMock = vi.hoisted(() => vi.fn());
const moveKanbanChatMock = vi.hoisted(() => vi.fn());
const createKanbanChatGroupMock = vi.hoisted(() => vi.fn());
const showAppToastMock = vi.hoisted(() => vi.fn());

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		workspace: {
			getKanbanChats: { query: getKanbanChatsMock },
			activateKanbanChat: { mutate: activateKanbanChatMock },
			renameKanbanChat: { mutate: renameKanbanChatMock },
			deleteKanbanChat: { mutate: deleteKanbanChatMock },
			moveKanbanChat: { mutate: moveKanbanChatMock },
			createKanbanChatGroup: { mutate: createKanbanChatGroupMock },
		},
	}),
}));

vi.mock("@/components/app-toaster", () => ({ showAppToast: showAppToastMock }));

const BOARD: BoardData = { columns: [], dependencies: [] };

function createChat(id: string, isActive: boolean): RuntimeKanbanChat {
	return {
		id,
		title: id,
		createdAt: 1,
		isActive,
		hasMessages: true,
		sessionChatId: id,
		hasConversation: true,
		groupId: null,
		tasks: [],
	};
}

describe("useKanbanChatBoard", () => {
	let container: HTMLDivElement;
	let root: Root;
	let latest: KanbanChatBoard | null;
	let savedChatId: string;
	let pendingActivations: Array<{ chatId: string; finish: (error?: Error) => void }>;

	function Harness({ board = BOARD }: { board?: BoardData }): null {
		const chatBoard = useKanbanChatBoard({ workspaceId: "project", board, chatClearedVersion: 0 });
		useEffect(() => {
			latest = chatBoard;
		});
		return null;
	}

	async function pickChat(chatId: string): Promise<void> {
		await act(async () => latest?.selectChat(chatId));
	}

	async function finishActivation(index: number, error?: Error): Promise<void> {
		await act(async () => {
			pendingActivations[index]?.finish(error);
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}

	beforeEach(async () => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		latest = null;
		savedChatId = "a";
		pendingActivations = [];
		showAppToastMock.mockReset();
		getKanbanChatsMock.mockReset().mockImplementation(async () => ({
			chats: ["a", "b", "c"].map((id) => createChat(id, id === savedChatId)),
		}));
		activateKanbanChatMock.mockReset().mockImplementation(
			({ chatId }: { chatId: string }) =>
				new Promise<void>((resolve, reject) => {
					pendingActivations.push({
						chatId,
						finish: (error) => {
							if (error) {
								reject(error);
								return;
							}
							savedChatId = chatId;
							resolve();
						},
					});
				}),
		);
		container = document.createElement("div");
		root = createRoot(container);
		await act(async () => root.render(<Harness />));
	});

	afterEach(async () => {
		await act(async () => root.unmount());
	});

	it("shows the picked chat at once, before the runtime has saved it", async () => {
		expect(latest?.activeChat?.id).toBe("a");

		await pickChat("b");

		expect(latest?.activeChat?.id).toBe("b");
		expect(latest?.viewedChat?.id).toBe("b");
		expect(latest?.isViewingPastChat).toBe(false);

		await finishActivation(0);
		expect(latest?.activeChat?.id).toBe("b");
	});

	it("goes back to the saved chat when the switch fails", async () => {
		await pickChat("b");
		await finishActivation(0, new Error("offline"));

		expect(latest?.activeChat?.id).toBe("a");
		expect(showAppToastMock).toHaveBeenCalledWith({
			intent: "danger",
			message: "Could not open the chat: offline",
		});
	});

	it("ends on the chat picked last", async () => {
		await pickChat("b");
		await pickChat("c");
		await pickChat("a");
		await pickChat("c");
		expect(latest?.activeChat?.id).toBe("c");

		await finishActivation(0);
		expect(latest?.activeChat?.id).toBe("c");
		await finishActivation(1);

		expect(pendingActivations.map((activation) => activation.chatId)).toEqual(["b", "c"]);
		expect(savedChatId).toBe("c");
		expect(latest?.activeChat?.id).toBe("c");
	});

	it("shows a chat's new name once it is saved", async () => {
		renameKanbanChatMock.mockReset().mockImplementation(async ({ title }: { title: string }) => {
			getKanbanChatsMock.mockResolvedValue({ chats: [{ ...createChat("a", true), title }] });
		});

		let isRenamed: boolean | undefined;
		await act(async () => {
			isRenamed = await latest?.renameChat("a", "Login work");
		});

		expect(isRenamed).toBe(true);
		expect(renameKanbanChatMock).toHaveBeenCalledWith({ chatId: "a", title: "Login work" });
		expect(latest?.activeChat?.title).toBe("Login work");
	});

	it("names an untitled chat after its first task as soon as the board has it", async () => {
		getKanbanChatsMock.mockResolvedValue({ chats: [{ ...createChat("a", true), title: null }] });
		await act(async () => latest?.refreshChats());
		expect(latest?.activeChat?.title).toBeNull();

		const createCard = (id: string, title: string, createdAt: number, chatId: string) => ({
			id,
			title,
			prompt: title,
			startInPlanMode: false,
			baseRef: "main",
			chatId,
			createdAt,
			updatedAt: createdAt,
		});
		const cards = [
			createCard("2", "Second task", 2, "a"),
			createCard("1", "First task\nwith details", 1, "a"),
			createCard("0", "Another chat's task", 0, "b"),
		];
		const board: BoardData = { columns: [{ id: "backlog", title: "Backlog", cards }], dependencies: [] };
		await act(async () => root.render(<Harness board={board} />));

		expect(latest?.activeChat?.title).toBe("First task");
	});

	it("shows the chat that replaces the current one when that is deleted", async () => {
		deleteKanbanChatMock.mockReset().mockImplementation(async () => {
			getKanbanChatsMock.mockResolvedValue({ chats: [createChat("new", true), createChat("b", false)] });
		});

		await act(async () => {
			await latest?.deleteChat("a");
		});

		expect(deleteKanbanChatMock).toHaveBeenCalledWith({ chatId: "a" });
		expect(latest?.viewedChat?.id).toBe("new");
		expect(latest?.chats.map((chat) => chat.id)).toEqual(["new", "b"]);
	});

	it("says when a chat could not be renamed or deleted", async () => {
		renameKanbanChatMock.mockReset().mockRejectedValue(new Error("offline"));
		deleteKanbanChatMock.mockReset().mockRejectedValue(new Error("file in use"));

		let results: Array<boolean | undefined> = [];
		await act(async () => {
			results = [await latest?.renameChat("a", "x"), await latest?.deleteChat("a")];
		});

		expect(results).toEqual([false, false]);
		expect(showAppToastMock.mock.calls.map(([toast]) => toast.message)).toEqual([
			"Could not rename the chat: offline",
			"Could not delete the chat: file in use",
		]);
		expect(latest?.activeChat?.id).toBe("a");
	});

	it("shows a new group with its chat once they are saved", async () => {
		const group = { id: "g", name: "Design", color: "blue" as const };
		createKanbanChatGroupMock.mockReset().mockImplementation(async () => {
			getKanbanChatsMock.mockResolvedValue({ chats: [{ ...createChat("a", true), groupId: "g" }], groups: [group] });
		});

		await act(async () => {
			await latest?.createGroup("Design", "blue", "a");
		});

		expect(createKanbanChatGroupMock).toHaveBeenCalledWith({ name: "Design", color: "blue", chatId: "a" });
		expect(latest?.groups).toEqual([group]);
		expect(latest?.activeChat?.groupId).toBe("g");
	});

	it("says when a chat could not be moved", async () => {
		moveKanbanChatMock.mockReset().mockRejectedValue(new Error("offline"));

		let isMoved: boolean | undefined;
		await act(async () => {
			isMoved = await latest?.moveChat("a", null);
		});

		expect(isMoved).toBe(false);
		expect(showAppToastMock).toHaveBeenCalledWith({
			intent: "danger",
			message: "Could not move the chat: offline",
		});
	});
});
