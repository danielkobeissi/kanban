import { useCallback, useState } from "react";

import { LocalStorageKey, readLocalStorageItem, writeLocalStorageItem } from "@/storage/local-storage-store";

function loadCollapsedGroupIds(): string[] {
	try {
		const stored: unknown = JSON.parse(readLocalStorageItem(LocalStorageKey.CollapsedChatGroups) ?? "[]");
		return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

/** The chat groups collapsed in this browser, of every project: group ids are unique. */
export function useCollapsedChatGroups(): {
	collapsedGroupIds: string[];
	setGroupCollapsed: (groupId: string, isCollapsed: boolean) => void;
} {
	const [collapsedGroupIds, setCollapsedGroupIds] = useState(loadCollapsedGroupIds);

	const setGroupCollapsed = useCallback((groupId: string, isCollapsed: boolean) => {
		// Read again: another tab may have changed it.
		const others = loadCollapsedGroupIds().filter((id) => id !== groupId);
		const next = isCollapsed ? [...others, groupId] : others;
		writeLocalStorageItem(LocalStorageKey.CollapsedChatGroups, JSON.stringify(next));
		setCollapsedGroupIds(next);
	}, []);

	return { collapsedGroupIds, setGroupCollapsed };
}
