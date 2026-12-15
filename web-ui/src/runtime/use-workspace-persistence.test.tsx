import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type UseWorkspacePersistenceParams, useWorkspacePersistence } from "@/runtime/use-workspace-persistence";
import type { BoardData } from "@/types";

function Harness(props: UseWorkspacePersistenceParams): null {
	useWorkspacePersistence(props);
	return null;
}

describe("useWorkspacePersistence while the page is hidden", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
	});

	const renderHidden = async (isAutomationLeader: boolean) => {
		const persistWorkspaceState = vi.fn<UseWorkspacePersistenceParams["persistWorkspaceState"]>(
			async () => ({ revision: 2 }) as Awaited<ReturnType<UseWorkspacePersistenceParams["persistWorkspaceState"]>>,
		);
		await act(async () => {
			root.render(
				<Harness
					board={{ columns: [], dependencies: [] } as BoardData}
					sessions={{}}
					currentProjectId="w"
					workspaceRevision={1}
					hydrationNonce={0}
					canPersistWorkspaceState
					isDocumentVisible={false}
					isAutomationLeader={isAutomationLeader}
					isWorkspaceStateRefreshing={false}
					persistWorkspaceState={persistWorkspaceState}
					refetchWorkspaceState={async () => null}
					onWorkspaceRevisionChange={() => {}}
				/>,
			);
		});
		return persistWorkspaceState;
	};

	it("saves at once when this page runs the tasks", async () => {
		expect(await renderHidden(true)).toHaveBeenCalledTimes(1);
	});

	it("does not save from any other hidden page", async () => {
		expect(await renderHidden(false)).not.toHaveBeenCalled();
	});
});
