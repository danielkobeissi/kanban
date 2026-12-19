import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";

import {
	type RuntimeBoardColumnId,
	type RuntimeBoardData,
	type RuntimeGitRepositoryInfo,
	type RuntimeKanbanChatGroupCreateRequest,
	type RuntimeKanbanChatGroupUpdateRequest,
	type RuntimeKanbanChatMessage,
	type RuntimeKanbanChatsResponse,
	type RuntimeTaskSessionSummary,
	type RuntimeWorkspaceStateResponse,
	type RuntimeWorkspaceStateSaveRequest,
	runtimeBoardDataSchema,
	runtimeKanbanChatMessageSchema,
	runtimeTaskSessionSummarySchema,
	runtimeWorkspaceStateSaveRequestSchema,
} from "../core/api-contract";
import { updateTaskDependencies } from "../core/task-board-mutations";
import { type LockRequest, lockedFileSystem } from "../fs/locked-file-system";
import { runGit } from "../workspace/git-utils";
import { recordTaskHandoffs } from "./agent-coordination-store";
import {
	activateChat,
	adoptSharedSession,
	assignTasksToChat,
	createChatGroup,
	deleteChat,
	deleteChatGroup,
	EMPTY_KANBAN_CHATS,
	ensureActiveChat,
	findTaskSessionChatId,
	type KanbanChatsFile,
	kanbanChatsFileSchema,
	listKanbanChatGroups,
	listKanbanChats,
	moveChatToGroup,
	noteChatMessage,
	renameChat,
	startNextChat,
	updateChatGroup,
} from "./kanban-chats";

const RUNTIME_HOME_PARENT_DIR = ".cline";
const RUNTIME_HOME_DIR = "kanban";
const RUNTIME_WORKTREES_DIR = "worktrees";
const WORKSPACES_DIR = "workspaces";
const INDEX_FILENAME = "index.json";
const BOARD_FILENAME = "board.json";
const SESSIONS_FILENAME = "sessions.json";
const META_FILENAME = "meta.json";
const CHATS_FILENAME = "chats.json";
const INDEX_VERSION = 1;
const WORKSPACE_ID_COLLISION_SUFFIX_LENGTH = 4;

const BOARD_COLUMNS: Array<{ id: RuntimeBoardColumnId; title: string }> = [
	{ id: "backlog", title: "Backlog" },
	{ id: "in_progress", title: "In Progress" },
	{ id: "review", title: "Review" },
	{ id: "trash", title: "Done" },
];

interface WorkspaceIndexEntry {
	workspaceId: string;
	repoPath: string;
}

export interface RuntimeWorkspaceIndexEntry {
	workspaceId: string;
	repoPath: string;
}

interface WorkspaceIndexFile {
	version: number;
	entries: Record<string, WorkspaceIndexEntry>;
	repoPathToId: Record<string, string>;
}

interface WorkspaceStateMeta {
	revision: number;
	updatedAt: number;
}

const workspaceStateMetaSchema = z.object({
	revision: z.number().int().nonnegative(),
	updatedAt: z.number(),
});

const workspaceIndexEntrySchema = z.object({
	workspaceId: z.string().min(1, "Workspace ID cannot be empty."),
	repoPath: z.string().min(1, "Workspace repository path cannot be empty."),
});

const workspaceIndexFileSchema = z
	.object({
		version: z.literal(INDEX_VERSION),
		entries: z.record(z.string(), workspaceIndexEntrySchema),
		repoPathToId: z.record(z.string(), z.string().min(1, "Workspace ID cannot be empty.")),
	})
	.superRefine((index, context) => {
		for (const [workspaceId, entry] of Object.entries(index.entries)) {
			if (entry.workspaceId !== workspaceId) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["entries", workspaceId, "workspaceId"],
					message: `Workspace ID must match entry key "${workspaceId}".`,
				});
			}
			const mappedWorkspaceId = index.repoPathToId[entry.repoPath];
			if (mappedWorkspaceId !== workspaceId) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["entries", workspaceId, "repoPath"],
					message: `Missing repoPathToId mapping for "${entry.repoPath}" to "${workspaceId}".`,
				});
			}
		}

		for (const [repoPath, workspaceId] of Object.entries(index.repoPathToId)) {
			const entry = index.entries[workspaceId];
			if (!entry) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["repoPathToId", repoPath],
					message: `Mapped workspace "${workspaceId}" does not exist in entries.`,
				});
				continue;
			}
			if (entry.repoPath !== repoPath) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["repoPathToId", repoPath],
					message: `Mapped repoPath does not match workspace entry path "${entry.repoPath}".`,
				});
			}
		}
	});

const workspaceSessionsSchema = z
	.record(z.string(), runtimeTaskSessionSummarySchema)
	.superRefine((sessions, context) => {
		for (const [taskId, session] of Object.entries(sessions)) {
			if (session.taskId !== taskId) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					path: [taskId, "taskId"],
					message: `Session taskId must match record key "${taskId}".`,
				});
			}
		}
	});

export interface RuntimeWorkspaceContext {
	repoPath: string;
	workspaceId: string;
	statePath: string;
	git: RuntimeGitRepositoryInfo;
}

export interface LoadWorkspaceContextOptions {
	autoCreateIfMissing?: boolean;
}

function createEmptyBoard(): RuntimeBoardData {
	return {
		columns: BOARD_COLUMNS.map((column) => ({
			id: column.id,
			title: column.title,
			cards: [],
		})),
		dependencies: [],
	};
}

function createEmptyWorkspaceIndex(): WorkspaceIndexFile {
	return {
		version: INDEX_VERSION,
		entries: {},
		repoPathToId: {},
	};
}

export function getRuntimeHomePath(): string {
	return join(homedir(), RUNTIME_HOME_PARENT_DIR, RUNTIME_HOME_DIR);
}

export function getTaskWorktreesHomePath(): string {
	return join(homedir(), RUNTIME_HOME_PARENT_DIR, RUNTIME_WORKTREES_DIR);
}

export function getWorkspacesRootPath(): string {
	return join(getRuntimeHomePath(), WORKSPACES_DIR);
}

function getWorkspaceIndexPath(): string {
	return join(getWorkspacesRootPath(), INDEX_FILENAME);
}

export function getWorkspaceDirectoryPath(workspaceId: string): string {
	return join(getWorkspacesRootPath(), workspaceId);
}

function getWorkspaceBoardPath(workspaceId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), BOARD_FILENAME);
}

function getWorkspaceSessionsPath(workspaceId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), SESSIONS_FILENAME);
}

function getWorkspaceMetaPath(workspaceId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), META_FILENAME);
}

function getWorkspaceIndexLockRequest(): LockRequest {
	return {
		path: getWorkspaceIndexPath(),
		type: "file",
	};
}

function getWorkspaceDirectoryLockRequest(workspaceId: string): LockRequest {
	return {
		path: getWorkspaceDirectoryPath(workspaceId),
		type: "directory",
		lockfilePath: join(getWorkspacesRootPath(), `${workspaceId}.lock`),
	};
}

function getWorkspacesRootLockRequest(): LockRequest {
	return {
		path: getWorkspacesRootPath(),
		type: "directory",
		lockfileName: ".workspaces.lock",
	};
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === code;
}

async function readJsonFile(path: string): Promise<unknown | null> {
	try {
		const raw = await readFile(path, "utf8");
		try {
			return JSON.parse(raw) as unknown;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Malformed JSON in ${path}. ${message}`);
		}
	} catch (error) {
		if (isNodeErrorWithCode(error, "ENOENT")) {
			return null;
		}
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Could not read JSON file at ${path}. ${message}`);
	}
}

function formatSchemaIssuePath(pathSegments: PropertyKey[]): string {
	if (pathSegments.length === 0) {
		return "root";
	}
	return pathSegments
		.map((segment) => {
			if (typeof segment === "number") {
				return `[${segment}]`;
			}
			return String(segment);
		})
		.join(".");
}

function formatSchemaIssues(error: z.ZodError): string {
	return error.issues.map((issue) => `${formatSchemaIssuePath(issue.path)}: ${issue.message}`).join("; ");
}

function parsePersistedStateFile<T>(
	filePath: string,
	fileLabel: string,
	raw: unknown | null,
	schema: z.ZodType<T>,
	defaultValue: T,
): T {
	if (raw === null) {
		return defaultValue;
	}
	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		throw new Error(
			`Invalid ${fileLabel} file at ${filePath}. ` +
				`Fix or remove the file. Validation errors: ${formatSchemaIssues(parsed.error)}`,
		);
	}
	return parsed.data;
}

function parseWorkspaceIndex(rawIndex: unknown | null): WorkspaceIndexFile {
	const indexPath = getWorkspaceIndexPath();
	return parsePersistedStateFile(
		indexPath,
		INDEX_FILENAME,
		rawIndex,
		workspaceIndexFileSchema,
		createEmptyWorkspaceIndex(),
	);
}

function parseWorkspaceStateSavePayload(payload: RuntimeWorkspaceStateSaveRequest): RuntimeWorkspaceStateSaveRequest {
	const parsed = runtimeWorkspaceStateSaveRequestSchema.safeParse(payload);
	if (!parsed.success) {
		throw new Error(`Invalid workspace state save payload. ${formatSchemaIssues(parsed.error)}`);
	}
	return parsed.data;
}

async function readWorkspaceBoard(workspaceId: string): Promise<RuntimeBoardData> {
	const boardPath = getWorkspaceBoardPath(workspaceId);
	const rawBoard = await readJsonFile(boardPath);
	return updateTaskDependencies(
		parsePersistedStateFile(boardPath, BOARD_FILENAME, rawBoard, runtimeBoardDataSchema, createEmptyBoard()),
	);
}

export async function loadWorkspaceBoardById(workspaceId: string): Promise<RuntimeBoardData> {
	return await readWorkspaceBoard(workspaceId);
}

async function readWorkspaceSessions(workspaceId: string): Promise<Record<string, RuntimeTaskSessionSummary>> {
	const sessionsPath = getWorkspaceSessionsPath(workspaceId);
	const rawSessions = await readJsonFile(sessionsPath);
	return parsePersistedStateFile(sessionsPath, SESSIONS_FILENAME, rawSessions, workspaceSessionsSchema, {});
}

export async function loadWorkspaceSessionsById(
	workspaceId: string,
): Promise<Record<string, RuntimeTaskSessionSummary>> {
	return await readWorkspaceSessions(workspaceId);
}

// Chat grouping is a convenience: an unreadable file starts a new one rather than blocking saves.
async function readKanbanChats(workspaceId: string): Promise<KanbanChatsFile> {
	try {
		const raw = await readJsonFile(join(getWorkspaceDirectoryPath(workspaceId), CHATS_FILENAME));
		const parsed = kanbanChatsFileSchema.safeParse(raw);
		return parsed.success ? parsed.data : EMPTY_KANBAN_CHATS;
	} catch {
		return EMPTY_KANBAN_CHATS;
	}
}

async function writeKanbanChats(workspaceId: string, file: KanbanChatsFile): Promise<void> {
	await lockedFileSystem.writeJsonFileAtomic(join(getWorkspaceDirectoryPath(workspaceId), CHATS_FILENAME), file, {
		lock: null,
	});
}

/** Puts the board's new tasks in the current chat. Call with the workspace directory lock held. */
async function assignBoardToChats(
	workspaceId: string,
	previous: RuntimeBoardData,
	next: RuntimeBoardData,
): Promise<RuntimeBoardData> {
	const chats = await readKanbanChats(workspaceId);
	const assigned = assignTasksToChat(previous, next, chats);
	if (assigned.file !== chats) {
		await writeKanbanChats(workspaceId, assigned.file);
	}
	return assigned.board;
}

export async function loadKanbanChats(cwd: string): Promise<RuntimeKanbanChatsResponse> {
	const workspaceId = await resolveWorkspaceId(cwd);
	const chats = await lockedFileSystem.withLock(getWorkspaceDirectoryLockRequest(workspaceId), async () => {
		const stored = await readKanbanChats(workspaceId);
		const current = adoptSharedSession(ensureActiveChat(stored));
		if (current !== stored) {
			await writeKanbanChats(workspaceId, current);
		}
		return current;
	});
	return {
		chats: listKanbanChats(await readWorkspaceBoard(workspaceId), chats),
		groups: listKanbanChatGroups(chats),
	};
}

/** See `findTaskSessionChatId`. */
export async function loadTaskSessionChatId(workspaceId: string, taskId: string): Promise<string | null | undefined> {
	const [board, chats] = await Promise.all([readWorkspaceBoard(workspaceId), readKanbanChats(workspaceId)]);
	return findTaskSessionChatId(board, chats, taskId);
}

function getKanbanChatTranscriptPath(workspaceId: string, chatId: string): string {
	return join(getWorkspaceDirectoryPath(workspaceId), "chats", `${chatId}.json`);
}

export async function loadKanbanChatMessages(cwd: string, chatId: string): Promise<RuntimeKanbanChatMessage[]> {
	const workspaceId = await resolveWorkspaceId(cwd);
	// Only a listed chat names a file, so a made-up id cannot reach other paths.
	const chats = await readKanbanChats(workspaceId);
	if (!chats.chats.some((chat) => chat.id === chatId && chat.hasMessages)) {
		return [];
	}
	const raw = await readJsonFile(getKanbanChatTranscriptPath(workspaceId, chatId));
	const parsed = runtimeKanbanChatMessageSchema.array().safeParse(raw);
	return parsed.success ? parsed.data : [];
}

async function updateKanbanChats(workspaceId: string, update: (file: KanbanChatsFile) => KanbanChatsFile) {
	await lockedFileSystem.withLock(getWorkspaceDirectoryLockRequest(workspaceId), async () => {
		const stored = await readKanbanChats(workspaceId);
		const next = update(stored);
		if (next !== stored) {
			await writeKanbanChats(workspaceId, next);
		}
	});
}

export async function activateKanbanChat(cwd: string, chatId: string): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => activateChat(file, chatId));
}

export async function renameKanbanChat(cwd: string, chatId: string, title: string): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => renameChat(file, chatId, title));
}

export async function moveKanbanChat(cwd: string, chatId: string, groupId: string | null): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => moveChatToGroup(file, chatId, groupId));
}

export async function createKanbanChatGroup(cwd: string, input: RuntimeKanbanChatGroupCreateRequest): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => createChatGroup(file, input));
}

export async function updateKanbanChatGroup(cwd: string, input: RuntimeKanbanChatGroupUpdateRequest): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => updateChatGroup(file, input.groupId, input));
}

export async function deleteKanbanChatGroup(cwd: string, groupId: string): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => deleteChatGroup(file, groupId));
}

/** Deletes the chat and the conversation saved when it was left. Its agent session is the caller's. */
export async function deleteKanbanChat(cwd: string, chatId: string): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await lockedFileSystem.withLock(getWorkspaceDirectoryLockRequest(workspaceId), async () => {
		const stored = await readKanbanChats(workspaceId);
		const next = deleteChat(stored, chatId);
		// Only a listed chat names a file, so a made-up id cannot reach other paths.
		if (next !== stored) {
			await rm(getKanbanChatTranscriptPath(workspaceId, chatId), { force: true });
			await writeKanbanChats(workspaceId, next);
		}
	});
}

/** `chatId` is the one in the agent's session id; null for the shared session. */
export async function noteKanbanChatMessage(cwd: string, chatId: string | null, text: string): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await updateKanbanChats(workspaceId, (file) => noteChatMessage(file, chatId, text));
}

/** The chat that uses the shared session, for that session's system prompt. */
export function readSharedKanbanChatIdSync(workspaceId: string): string | null {
	try {
		const path = join(getWorkspaceDirectoryPath(workspaceId), CHATS_FILENAME);
		const parsed = kanbanChatsFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
		return parsed.success ? (parsed.data.chats.find((chat) => chat.sharedSession)?.id ?? null) : null;
	} catch {
		return null;
	}
}

/** Starts a new chat, saving `messages`, the conversation being left, so History can show it. */
export async function startKanbanChat(
	cwd: string,
	messages: RuntimeKanbanChatMessage[],
	options: { keepCurrent?: boolean } = {},
): Promise<void> {
	const workspaceId = await resolveWorkspaceId(cwd);
	await lockedFileSystem.withLock(getWorkspaceDirectoryLockRequest(workspaceId), async () => {
		const board = await readWorkspaceBoard(workspaceId);
		const chats = await readKanbanChats(workspaceId);
		const next = startNextChat(board, chats, messages, Date.now(), options.keepCurrent === true);
		if (next.transcriptChatId) {
			await lockedFileSystem.writeJsonFileAtomic(
				getKanbanChatTranscriptPath(workspaceId, next.transcriptChatId),
				messages,
				{ lock: null },
			);
		}
		await writeKanbanChats(workspaceId, next.file);
	});
}

async function readWorkspaceMeta(workspaceId: string): Promise<WorkspaceStateMeta> {
	const metaPath = getWorkspaceMetaPath(workspaceId);
	const rawMeta = await readJsonFile(metaPath);
	return parsePersistedStateFile(metaPath, META_FILENAME, rawMeta, workspaceStateMetaSchema, {
		revision: 0,
		updatedAt: 0,
	});
}

async function readWorkspaceIndex(): Promise<WorkspaceIndexFile> {
	const raw = await readJsonFile(getWorkspaceIndexPath());
	return parseWorkspaceIndex(raw);
}

async function writeWorkspaceIndex(index: WorkspaceIndexFile): Promise<void> {
	await lockedFileSystem.writeJsonFileAtomic(getWorkspaceIndexPath(), index, {
		lock: null,
	});
}

function toWorkspaceIdBase(repoPath: string): string {
	const trimmed = repoPath.trim().replace(/[\\/]+$/g, "");
	const folderName = basename(trimmed) || "project";
	const normalized = folderName
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return normalized || "project";
}

function createWorkspaceIdCollisionSuffix(length: number): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
	let suffix = "";
	while (suffix.length < length) {
		const bytes = randomBytes(length);
		for (const byte of bytes) {
			suffix += alphabet[byte % alphabet.length] ?? "";
			if (suffix.length === length) {
				break;
			}
		}
	}
	return suffix;
}

function createWorkspaceId(index: WorkspaceIndexFile, repoPath: string): string {
	const baseId = toWorkspaceIdBase(repoPath);
	if (!index.entries[baseId] || index.entries[baseId]?.repoPath === repoPath) {
		return baseId;
	}

	for (let attempt = 0; attempt < 256; attempt += 1) {
		const candidate = `${baseId}-${createWorkspaceIdCollisionSuffix(WORKSPACE_ID_COLLISION_SUFFIX_LENGTH)}`;
		if (!index.entries[candidate] || index.entries[candidate]?.repoPath === repoPath) {
			return candidate;
		}
	}

	throw new Error(`Could not generate a unique workspace ID for ${repoPath}.`);
}

function ensureWorkspaceEntry(
	index: WorkspaceIndexFile,
	repoPath: string,
): { index: WorkspaceIndexFile; entry: WorkspaceIndexEntry; changed: boolean } {
	const existingWorkspaceId = index.repoPathToId[repoPath];
	if (existingWorkspaceId) {
		const existingEntry = index.entries[existingWorkspaceId];
		if (existingEntry && existingEntry.repoPath === repoPath) {
			return {
				index,
				entry: existingEntry,
				changed: false,
			};
		}
	}

	const workspaceId = createWorkspaceId(index, repoPath);

	const entry: WorkspaceIndexEntry = {
		workspaceId,
		repoPath,
	};

	return {
		index: {
			version: INDEX_VERSION,
			entries: {
				...index.entries,
				[workspaceId]: entry,
			},
			repoPathToId: {
				...index.repoPathToId,
				[repoPath]: workspaceId,
			},
		},
		entry,
		changed: true,
	};
}

function findWorkspaceEntry(index: WorkspaceIndexFile, repoPath: string): WorkspaceIndexEntry | null {
	const workspaceId = index.repoPathToId[repoPath];
	if (!workspaceId) {
		return null;
	}
	const entry = index.entries[workspaceId];
	if (!entry || entry.repoPath !== repoPath) {
		return null;
	}
	return entry;
}

// Asynchronous on purpose: a synchronous git call stalls every request and terminal stream.
async function runGitCapture(cwd: string, args: string[]): Promise<string | null> {
	const result = await runGit(cwd, args);
	return result.ok && result.stdout.length > 0 ? result.stdout : null;
}

function detectGitRoot(cwd: string): Promise<string | null> {
	return runGitCapture(cwd, ["rev-parse", "--show-toplevel"]);
}

function detectGitCurrentBranch(repoPath: string): Promise<string | null> {
	return runGitCapture(repoPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
}

async function detectGitBranches(repoPath: string): Promise<string[]> {
	// TODO: support showing remote branches again once worktree creation can safely fetch/pull
	// and resolve missing local tracking branches automatically.
	const output = await runGitCapture(repoPath, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
	if (!output) {
		return [];
	}

	const unique = new Set<string>();
	for (const line of output.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed === "HEAD") {
			continue;
		}
		unique.add(trimmed);
	}
	return Array.from(unique).sort((left, right) => left.localeCompare(right));
}

function detectGitDefaultBranch(remoteHead: string | null, branches: string[]): string | null {
	if (remoteHead) {
		const normalized = remoteHead.startsWith("origin/") ? remoteHead.slice("origin/".length) : remoteHead;
		if (normalized) {
			return normalized;
		}
	}
	if (branches.includes("main")) {
		return "main";
	}
	if (branches.includes("master")) {
		return "master";
	}
	return branches[0] ?? null;
}

// Callers pass a path resolveWorkspacePath already confirmed to be a git repository.
async function detectGitRepositoryInfo(repoPath: string): Promise<RuntimeGitRepositoryInfo> {
	const [currentBranch, branches, remoteHead] = await Promise.all([
		detectGitCurrentBranch(repoPath),
		detectGitBranches(repoPath),
		runGitCapture(repoPath, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
	]);
	const orderedBranches = currentBranch && !branches.includes(currentBranch) ? [currentBranch, ...branches] : branches;
	const defaultBranch = detectGitDefaultBranch(remoteHead, orderedBranches);

	return {
		currentBranch,
		defaultBranch,
		branches: orderedBranches,
	};
}

async function resolveWorkspacePath(cwd: string): Promise<string> {
	const resolvedCwd = resolve(cwd);
	let canonicalCwd = resolvedCwd;
	try {
		canonicalCwd = await realpath(resolvedCwd);
	} catch {
		canonicalCwd = resolvedCwd;
	}

	const gitRoot = await detectGitRoot(canonicalCwd);
	if (!gitRoot) {
		throw new Error(`No git repository detected at ${canonicalCwd}`);
	}

	const resolvedGitRoot = resolve(gitRoot);
	try {
		return await realpath(resolvedGitRoot);
	} catch {
		return resolvedGitRoot;
	}
}

function toWorkspaceStateResponse(
	context: RuntimeWorkspaceContext,
	board: RuntimeBoardData,
	sessions: Record<string, RuntimeTaskSessionSummary>,
	revision: number,
): RuntimeWorkspaceStateResponse {
	return {
		repoPath: context.repoPath,
		statePath: context.statePath,
		git: context.git,
		board,
		sessions,
		revision,
	};
}

export class WorkspaceStateConflictError extends Error {
	readonly currentRevision: number;

	constructor(expectedRevision: number, currentRevision: number) {
		super(`Workspace state revision mismatch: expected ${expectedRevision}, current ${currentRevision}.`);
		this.name = "WorkspaceStateConflictError";
		this.currentRevision = currentRevision;
	}
}

/** Whether a path is the top of a git repository or worktree, without running git. */
export async function hasGitEntry(path: string): Promise<boolean> {
	try {
		await stat(join(path, ".git"));
		return true;
	} catch {
		return false;
	}
}

/** The project at exactly this path, if it is already in the index. Runs no git commands. */
async function findIndexedWorkspace(cwd: string): Promise<WorkspaceIndexEntry | null> {
	const entry = findWorkspaceEntry(await readWorkspaceIndex(), resolve(cwd));
	return entry && (await hasGitEntry(entry.repoPath)) ? entry : null;
}

/** For callers that only need the id: loadWorkspaceContext also reads the branches with git. */
async function resolveWorkspaceId(cwd: string): Promise<string> {
	return ((await findIndexedWorkspace(cwd)) ?? (await loadWorkspaceContext(cwd))).workspaceId;
}

export async function loadWorkspaceContext(
	cwd: string,
	options: LoadWorkspaceContextOptions = {},
): Promise<RuntimeWorkspaceContext> {
	const indexed = await findIndexedWorkspace(cwd);
	if (indexed) {
		return {
			repoPath: indexed.repoPath,
			workspaceId: indexed.workspaceId,
			statePath: getWorkspaceDirectoryPath(indexed.workspaceId),
			git: await detectGitRepositoryInfo(indexed.repoPath),
		};
	}

	const repoPath = await resolveWorkspacePath(cwd);
	const autoCreateIfMissing = options.autoCreateIfMissing ?? true;
	if (!autoCreateIfMissing) {
		const index = await readWorkspaceIndex();
		const existingEntry = findWorkspaceEntry(index, repoPath);
		if (!existingEntry) {
			throw new Error(`Project ${repoPath} is not added to Kanban yet.`);
		}
		return {
			repoPath,
			workspaceId: existingEntry.workspaceId,
			statePath: getWorkspaceDirectoryPath(existingEntry.workspaceId),
			git: await detectGitRepositoryInfo(repoPath),
		};
	}

	return await lockedFileSystem.withLock(getWorkspaceIndexLockRequest(), async () => {
		let index = await readWorkspaceIndex();
		const existingEntry = findWorkspaceEntry(index, repoPath);
		const ensured = existingEntry
			? { index, entry: existingEntry, changed: false }
			: ensureWorkspaceEntry(index, repoPath);
		index = ensured.index;
		if (ensured.changed) {
			await writeWorkspaceIndex(index);
		}

		return {
			repoPath,
			workspaceId: ensured.entry.workspaceId,
			statePath: getWorkspaceDirectoryPath(ensured.entry.workspaceId),
			git: await detectGitRepositoryInfo(repoPath),
		};
	});
}

/**
 * The id and path of a project, for scoping a request. Unlike loadWorkspaceContextById it runs no
 * git commands: it is on the path of every API call.
 */
export async function loadWorkspaceScopeById(
	workspaceId: string,
): Promise<{ workspaceId: string; repoPath: string } | null> {
	const index = await readWorkspaceIndex();
	const entry = index.entries[workspaceId];
	if (!entry || !(await hasGitEntry(entry.repoPath))) {
		return null;
	}
	return { workspaceId: entry.workspaceId, repoPath: entry.repoPath };
}

export async function loadWorkspaceContextById(workspaceId: string): Promise<RuntimeWorkspaceContext | null> {
	const index = await readWorkspaceIndex();
	const entry = index.entries[workspaceId];
	if (!entry) {
		return null;
	}
	try {
		return await loadWorkspaceContext(entry.repoPath);
	} catch {
		return null;
	}
}

export async function listWorkspaceIndexEntries(): Promise<RuntimeWorkspaceIndexEntry[]> {
	const index = await readWorkspaceIndex();
	return Object.values(index.entries)
		.map((entry) => ({
			workspaceId: entry.workspaceId,
			repoPath: entry.repoPath,
		}))
		.sort((left, right) => left.repoPath.localeCompare(right.repoPath));
}

export async function removeWorkspaceIndexEntry(workspaceId: string): Promise<boolean> {
	return await lockedFileSystem.withLock(getWorkspaceIndexLockRequest(), async () => {
		const index = await readWorkspaceIndex();
		const entry = index.entries[workspaceId];
		if (!entry) {
			return false;
		}
		delete index.entries[workspaceId];
		delete index.repoPathToId[entry.repoPath];
		await writeWorkspaceIndex(index);
		return true;
	});
}

export async function removeWorkspaceStateFiles(workspaceId: string): Promise<void> {
	await lockedFileSystem.withLocks(
		[getWorkspacesRootLockRequest(), getWorkspaceDirectoryLockRequest(workspaceId)],
		async () => {
			await rm(getWorkspaceDirectoryPath(workspaceId), {
				recursive: true,
				force: true,
			});
		},
	);
}

export async function loadWorkspaceState(cwd: string): Promise<RuntimeWorkspaceStateResponse> {
	const context = await loadWorkspaceContext(cwd);
	const board = await readWorkspaceBoard(context.workspaceId);
	const sessions = await readWorkspaceSessions(context.workspaceId);
	const meta = await readWorkspaceMeta(context.workspaceId);
	return toWorkspaceStateResponse(context, board, sessions, meta.revision);
}

export async function saveWorkspaceState(
	cwd: string,
	payload: RuntimeWorkspaceStateSaveRequest,
): Promise<RuntimeWorkspaceStateResponse> {
	const parsedPayload = parseWorkspaceStateSavePayload(payload);
	const context = await loadWorkspaceContext(cwd);
	return await lockedFileSystem.withLock(getWorkspaceDirectoryLockRequest(context.workspaceId), async () => {
		const metaPath = getWorkspaceMetaPath(context.workspaceId);
		const currentMeta = await readWorkspaceMeta(context.workspaceId);
		const expectedRevision = parsedPayload.expectedRevision;
		if (
			typeof expectedRevision === "number" &&
			Number.isInteger(expectedRevision) &&
			expectedRevision >= 0 &&
			expectedRevision !== currentMeta.revision
		) {
			throw new WorkspaceStateConflictError(expectedRevision, currentMeta.revision);
		}
		const previousBoard = await readWorkspaceBoard(context.workspaceId);
		const board = await assignBoardToChats(context.workspaceId, previousBoard, parsedPayload.board);
		const sessions = parsedPayload.sessions;
		await recordTaskHandoffs({
			workspaceDirectoryPath: getWorkspaceDirectoryPath(context.workspaceId),
			previousBoard,
			nextBoard: board,
			sessions: { ...(await readWorkspaceSessions(context.workspaceId)), ...sessions },
		});
		const nextRevision = currentMeta.revision + 1;
		const nextMeta: WorkspaceStateMeta = {
			revision: nextRevision,
			updatedAt: Date.now(),
		};

		await lockedFileSystem.writeJsonFileAtomic(getWorkspaceBoardPath(context.workspaceId), board, {
			lock: null,
		});
		await lockedFileSystem.writeJsonFileAtomic(getWorkspaceSessionsPath(context.workspaceId), sessions, {
			lock: null,
		});
		await lockedFileSystem.writeJsonFileAtomic(metaPath, nextMeta, {
			lock: null,
		});

		return toWorkspaceStateResponse(context, board, sessions, nextRevision);
	});
}

export interface RuntimeWorkspaceAtomicMutationResult<T> {
	board: RuntimeBoardData;
	sessions?: Record<string, RuntimeTaskSessionSummary>;
	value: T;
	save?: boolean;
}

export interface RuntimeWorkspaceAtomicMutationResponse<T> {
	value: T;
	state: RuntimeWorkspaceStateResponse;
	saved: boolean;
}

export async function mutateWorkspaceState<T>(
	cwd: string,
	mutate: (state: RuntimeWorkspaceStateResponse) => RuntimeWorkspaceAtomicMutationResult<T>,
): Promise<RuntimeWorkspaceAtomicMutationResponse<T>> {
	const context = await loadWorkspaceContext(cwd);
	return await lockedFileSystem.withLock(getWorkspaceDirectoryLockRequest(context.workspaceId), async () => {
		const currentBoard = await readWorkspaceBoard(context.workspaceId);
		const currentSessions = await readWorkspaceSessions(context.workspaceId);
		const currentMeta = await readWorkspaceMeta(context.workspaceId);
		const currentState = toWorkspaceStateResponse(context, currentBoard, currentSessions, currentMeta.revision);

		const mutation = mutate(currentState);
		if (mutation.save === false) {
			return {
				value: mutation.value,
				state: currentState,
				saved: false,
			};
		}

		const nextBoard = await assignBoardToChats(context.workspaceId, currentBoard, mutation.board);
		const nextSessions = mutation.sessions ?? currentSessions;
		await recordTaskHandoffs({
			workspaceDirectoryPath: getWorkspaceDirectoryPath(context.workspaceId),
			previousBoard: currentBoard,
			nextBoard,
			sessions: { ...currentSessions, ...nextSessions },
		});
		const nextRevision = currentMeta.revision + 1;
		const nextMeta: WorkspaceStateMeta = {
			revision: nextRevision,
			updatedAt: Date.now(),
		};

		await lockedFileSystem.writeJsonFileAtomic(getWorkspaceBoardPath(context.workspaceId), nextBoard, {
			lock: null,
		});
		await lockedFileSystem.writeJsonFileAtomic(getWorkspaceSessionsPath(context.workspaceId), nextSessions, {
			lock: null,
		});
		await lockedFileSystem.writeJsonFileAtomic(getWorkspaceMetaPath(context.workspaceId), nextMeta, {
			lock: null,
		});

		return {
			value: mutation.value,
			state: toWorkspaceStateResponse(context, nextBoard, nextSessions, nextRevision),
			saved: true,
		};
	});
}
