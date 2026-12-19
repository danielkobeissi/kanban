import { z } from "zod";
import { resolveTaskTitle } from "./task-title.js";

export const runtimeWorkspaceFileStatusSchema = z.enum([
	"modified",
	"added",
	"deleted",
	"renamed",
	"copied",
	"untracked",
	"unknown",
]);
export type RuntimeWorkspaceFileStatus = z.infer<typeof runtimeWorkspaceFileStatusSchema>;

export const runtimeWorkspaceFileChangeSchema = z.object({
	path: z.string(),
	previousPath: z.string().optional(),
	status: runtimeWorkspaceFileStatusSchema,
	additions: z.number(),
	deletions: z.number(),
	oldText: z.string().nullable(),
	newText: z.string().nullable(),
});
export type RuntimeWorkspaceFileChange = z.infer<typeof runtimeWorkspaceFileChangeSchema>;

export const runtimeWorkspaceChangesRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
	mode: z.enum(["working_copy", "last_turn"]).optional(),
});
export type RuntimeWorkspaceChangesRequest = z.infer<typeof runtimeWorkspaceChangesRequestSchema>;

export const runtimeWorkspaceChangesModeSchema = z.enum(["working_copy", "last_turn"]);
export type RuntimeWorkspaceChangesMode = z.infer<typeof runtimeWorkspaceChangesModeSchema>;

export const runtimeWorkspaceChangesResponseSchema = z.object({
	repoRoot: z.string(),
	generatedAt: z.number(),
	files: z.array(runtimeWorkspaceFileChangeSchema),
});
export type RuntimeWorkspaceChangesResponse = z.infer<typeof runtimeWorkspaceChangesResponseSchema>;

export const runtimeWorkspaceFileSearchRequestSchema = z.object({
	query: z.string(),
	limit: z.number().int().positive().optional(),
});
export type RuntimeWorkspaceFileSearchRequest = z.infer<typeof runtimeWorkspaceFileSearchRequestSchema>;

export const runtimeWorkspaceFileSearchMatchSchema = z.object({
	path: z.string(),
	name: z.string(),
	changed: z.boolean(),
});
export type RuntimeWorkspaceFileSearchMatch = z.infer<typeof runtimeWorkspaceFileSearchMatchSchema>;

export const runtimeWorkspaceFileSearchResponseSchema = z.object({
	query: z.string(),
	files: z.array(runtimeWorkspaceFileSearchMatchSchema),
});
export type RuntimeWorkspaceFileSearchResponse = z.infer<typeof runtimeWorkspaceFileSearchResponseSchema>;

export const runtimeSlashCommandSchema = z.object({
	name: z.string(),
	instructions: z.string(),
	description: z.string().optional(),
});
export type RuntimeSlashCommand = z.infer<typeof runtimeSlashCommandSchema>;

export const runtimeSlashCommandsResponseSchema = z.object({
	commands: z.array(runtimeSlashCommandSchema),
});
export type RuntimeSlashCommandsResponse = z.infer<typeof runtimeSlashCommandsResponseSchema>;

export const runtimeAgentIdSchema = z.enum(["claude", "codex", "gemini", "opencode", "droid", "kiro", "cline"]);
export type RuntimeAgentId = z.infer<typeof runtimeAgentIdSchema>;

const runtimeBoardColumnIdEnum = z.enum(["backlog", "in_progress", "review", "trash"]);
export const runtimeBoardColumnIdSchema = z.preprocess(
	(val) => (val === "done" ? "trash" : val),
	runtimeBoardColumnIdEnum,
);
export type RuntimeBoardColumnId = z.infer<typeof runtimeBoardColumnIdEnum>;

const runtimeTaskAutoReviewModeEnum = z.enum(["commit", "pr"]);
export const runtimeTaskAutoReviewModeSchema = z.preprocess(
	(val) => (val === "move_to_trash" || val === "move_to_done" ? "commit" : val),
	runtimeTaskAutoReviewModeEnum,
);
export type RuntimeTaskAutoReviewMode = z.infer<typeof runtimeTaskAutoReviewModeEnum>;

export const runtimeClineReasoningEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);
export type RuntimeClineReasoningEffort = z.infer<typeof runtimeClineReasoningEffortSchema>;
export const runtimeTaskClineSettingsSchema = z.object({
	providerId: z.string().optional(),
	modelId: z.string().optional(),
	reasoningEffort: runtimeClineReasoningEffortSchema.optional(),
});
export type RuntimeTaskClineSettings = z.infer<typeof runtimeTaskClineSettingsSchema>;
export const runtimeTaskImageSchema = z.object({
	id: z.string(),
	data: z.string(),
	mimeType: z.string(),
	name: z.string().optional(),
});
export type RuntimeTaskImage = z.infer<typeof runtimeTaskImageSchema>;

const runtimeLegacyTaskClineReasoningEffortSchema = z.enum(["default", "low", "medium", "high", "xhigh"]);

function normalizeRuntimeTaskClineSettings(input: {
	clineSettings?: RuntimeTaskClineSettings;
	clineProviderId?: string;
	clineModelId?: string;
	clineReasoningEffort?: z.infer<typeof runtimeLegacyTaskClineReasoningEffortSchema>;
}): RuntimeTaskClineSettings | undefined {
	if (input.clineSettings !== undefined) {
		return input.clineSettings;
	}
	const providerId = input.clineProviderId?.trim();
	const modelId = input.clineModelId?.trim();
	if (!providerId && !modelId && input.clineReasoningEffort === undefined) {
		return undefined;
	}
	return {
		...(providerId ? { providerId } : {}),
		...(modelId ? { modelId } : {}),
		...(input.clineReasoningEffort && input.clineReasoningEffort !== "default"
			? { reasoningEffort: input.clineReasoningEffort }
			: {}),
	};
}

/** Tasks created together share one of these; each task carries its own copy. */
export const runtimeTaskGroupSchema = z.object({ id: z.string(), name: z.string() });
export type RuntimeTaskGroup = z.infer<typeof runtimeTaskGroupSchema>;

export const runtimeBoardCardSchema = z
	.object({
		id: z.string(),
		title: z.string().optional(),
		prompt: z.string(),
		startInPlanMode: z.boolean(),
		/** The prompt already says where to look, so the planner stage is not run. */
		skipPlanner: z.boolean().optional(),
		autoReviewEnabled: z.boolean().optional(),
		autoReviewMode: runtimeTaskAutoReviewModeSchema.optional(),
		images: z.array(runtimeTaskImageSchema).optional(),
		agentId: runtimeAgentIdSchema.optional(),
		clineSettings: runtimeTaskClineSettingsSchema.optional(),
		clineProviderId: z.string().optional(),
		clineModelId: z.string().optional(),
		clineReasoningEffort: runtimeLegacyTaskClineReasoningEffortSchema.optional(),
		baseRef: z.string(),
		/** The Kanban Agent chat this task was created in; set by the server. */
		chatId: z.string().optional(),
		group: runtimeTaskGroupSchema.optional(),
		createdAt: z.number(),
		updatedAt: z.number(),
	})
	.transform(
		({
			clineProviderId: _legacyProviderId,
			clineModelId: _legacyModelId,
			clineReasoningEffort: _legacyReasoningEffort,
			...card
		}) => {
			const clineSettings = normalizeRuntimeTaskClineSettings({
				clineSettings: card.clineSettings,
				clineProviderId: _legacyProviderId,
				clineModelId: _legacyModelId,
				clineReasoningEffort: _legacyReasoningEffort,
			});
			return {
				...card,
				...(clineSettings !== undefined ? { clineSettings } : {}),
				title: resolveTaskTitle(card.title, card.prompt),
			};
		},
	);
export type RuntimeBoardCard = z.infer<typeof runtimeBoardCardSchema>;

export const runtimeBoardColumnSchema = z.object({
	id: runtimeBoardColumnIdSchema,
	title: z.string(),
	cards: z.array(runtimeBoardCardSchema),
});
export type RuntimeBoardColumn = z.infer<typeof runtimeBoardColumnSchema>;

export const runtimeBoardDependencySchema = z.object({
	id: z.string(),
	fromTaskId: z.string(),
	toTaskId: z.string(),
	createdAt: z.number(),
});
export type RuntimeBoardDependency = z.infer<typeof runtimeBoardDependencySchema>;

export const runtimeBoardDataSchema = z.object({
	columns: z.array(runtimeBoardColumnSchema),
	dependencies: z.array(runtimeBoardDependencySchema).default([]),
});
export type RuntimeBoardData = z.infer<typeof runtimeBoardDataSchema>;

export const runtimeGitRepositoryInfoSchema = z.object({
	currentBranch: z.string().nullable(),
	defaultBranch: z.string().nullable(),
	branches: z.array(z.string()),
});
export type RuntimeGitRepositoryInfo = z.infer<typeof runtimeGitRepositoryInfoSchema>;

export const runtimeGitSyncActionSchema = z.enum(["fetch", "pull", "push"]);
export type RuntimeGitSyncAction = z.infer<typeof runtimeGitSyncActionSchema>;

export const runtimeGitSyncSummarySchema = z.object({
	currentBranch: z.string().nullable(),
	upstreamBranch: z.string().nullable(),
	changedFiles: z.number(),
	additions: z.number(),
	deletions: z.number(),
	aheadCount: z.number(),
	behindCount: z.number(),
});
export type RuntimeGitSyncSummary = z.infer<typeof runtimeGitSyncSummarySchema>;

export const runtimeGitSummaryResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeGitSyncSummarySchema,
	error: z.string().optional(),
});
export type RuntimeGitSummaryResponse = z.infer<typeof runtimeGitSummaryResponseSchema>;

export const runtimeGitSyncResponseSchema = z.object({
	ok: z.boolean(),
	action: runtimeGitSyncActionSchema,
	summary: runtimeGitSyncSummarySchema,
	output: z.string(),
	error: z.string().optional(),
});
export type RuntimeGitSyncResponse = z.infer<typeof runtimeGitSyncResponseSchema>;

export const runtimeGitCheckoutRequestSchema = z.object({
	branch: z.string(),
});
export type RuntimeGitCheckoutRequest = z.infer<typeof runtimeGitCheckoutRequestSchema>;

export const runtimeGitCheckoutResponseSchema = z.object({
	ok: z.boolean(),
	branch: z.string(),
	summary: runtimeGitSyncSummarySchema,
	output: z.string(),
	error: z.string().optional(),
});
export type RuntimeGitCheckoutResponse = z.infer<typeof runtimeGitCheckoutResponseSchema>;

export const runtimeGitDiscardResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeGitSyncSummarySchema,
	output: z.string(),
	error: z.string().optional(),
});
export type RuntimeGitDiscardResponse = z.infer<typeof runtimeGitDiscardResponseSchema>;

export const runtimeTaskSessionStateSchema = z.enum(["idle", "running", "awaiting_review", "failed", "interrupted"]);
export type RuntimeTaskSessionState = z.infer<typeof runtimeTaskSessionStateSchema>;

export const runtimeTaskSessionModeSchema = z.enum(["act", "plan"]);
export type RuntimeTaskSessionMode = z.infer<typeof runtimeTaskSessionModeSchema>;

export const runtimeTaskSessionReviewReasonSchema = z
	.enum(["attention", "exit", "error", "interrupted", "hook"])
	.nullable();
export type RuntimeTaskSessionReviewReason = z.infer<typeof runtimeTaskSessionReviewReasonSchema>;

export const runtimeTaskHookActivitySchema = z.object({
	activityText: z.string().nullable().default(null),
	toolName: z.string().nullable().default(null),
	toolInputSummary: z.string().nullable().default(null),
	finalMessage: z.string().nullable().default(null),
	hookEventName: z.string().nullable().default(null),
	notificationType: z.string().nullable().default(null),
	source: z.string().nullable().default(null),
});
export type RuntimeTaskHookActivity = z.infer<typeof runtimeTaskHookActivitySchema>;

export const runtimeTaskTurnCheckpointSchema = z.object({
	turn: z.number().int().positive(),
	ref: z.string(),
	commit: z.string(),
	createdAt: z.number(),
});
export type RuntimeTaskTurnCheckpoint = z.infer<typeof runtimeTaskTurnCheckpointSchema>;

export const runtimeTaskSessionSummarySchema = z.object({
	taskId: z.string(),
	state: runtimeTaskSessionStateSchema,
	mode: runtimeTaskSessionModeSchema.nullable().optional(),
	agentId: runtimeAgentIdSchema.nullable(),
	workspacePath: z.string().nullable(),
	pid: z.number().nullable(),
	startedAt: z.number().nullable(),
	updatedAt: z.number(),
	lastOutputAt: z.number().nullable(),
	reviewReason: runtimeTaskSessionReviewReasonSchema,
	exitCode: z.number().nullable(),
	lastHookAt: z.number().nullable().default(null),
	latestHookActivity: runtimeTaskHookActivitySchema.nullable().default(null),
	warningMessage: z.string().nullable().optional(),
	latestTurnCheckpoint: runtimeTaskTurnCheckpointSchema.nullable().optional(),
	previousTurnCheckpoint: runtimeTaskTurnCheckpointSchema.nullable().optional(),
});
export type RuntimeTaskSessionSummary = z.infer<typeof runtimeTaskSessionSummarySchema>;

/** Why a started card is not moving. */
export const runtimeTaskBlockReasonSchema = z.enum([
	"approval",
	"credit_limit",
	"needs_user",
	"no_agent",
	"silent",
	"error",
	"checks_failed",
	"gave_up",
	"not_landed",
]);
export type RuntimeTaskBlockReason = z.infer<typeof runtimeTaskBlockReasonSchema>;

export const runtimeOrchestratorActionKindSchema = z.enum(["push", "restart", "kanban_agent"]);
export type RuntimeOrchestratorActionKind = z.infer<typeof runtimeOrchestratorActionKindSchema>;

export const runtimeOrchestratorActionSchema = z.object({
	kind: runtimeOrchestratorActionKindSchema,
	at: z.number(),
	/** Null while the action is still being carried out. */
	ok: z.boolean().nullable(),
	error: z.string().optional(),
});
export type RuntimeOrchestratorAction = z.infer<typeof runtimeOrchestratorActionSchema>;

/** What the orchestrator knows and has done about one card. */
export const runtimeOrchestratorTaskSchema = z.object({
	/** "waiting" gives the agent or the page time first; "needs_user" means it has stopped trying. */
	status: z.enum(["clear", "waiting", "acting", "needs_user"]),
	reason: runtimeTaskBlockReasonSchema.nullable(),
	description: z.string().nullable(),
	since: z.number(),
	actions: z.array(runtimeOrchestratorActionSchema),
});
export type RuntimeOrchestratorTask = z.infer<typeof runtimeOrchestratorTaskSchema>;

export const runtimeOrchestratorStateSchema = z.object({
	enabled: z.boolean(),
	tasks: z.record(z.string(), runtimeOrchestratorTaskSchema),
});
export type RuntimeOrchestratorState = z.infer<typeof runtimeOrchestratorStateSchema>;

export const runtimeOrchestratorConfigureRequestSchema = z.object({
	enabled: z.boolean().optional(),
	/** Gives this card its automatic attempts back. */
	retryTaskId: z.string().optional(),
});
export type RuntimeOrchestratorConfigureRequest = z.infer<typeof runtimeOrchestratorConfigureRequestSchema>;

export const runtimeWorkspaceStateResponseSchema = z.object({
	repoPath: z.string(),
	statePath: z.string(),
	git: runtimeGitRepositoryInfoSchema,
	board: runtimeBoardDataSchema,
	sessions: z.record(z.string(), runtimeTaskSessionSummarySchema),
	revision: z.number(),
	/** Left out while the project's orchestrator is turned off. */
	orchestrator: runtimeOrchestratorStateSchema.optional(),
});
export type RuntimeWorkspaceStateResponse = z.infer<typeof runtimeWorkspaceStateResponseSchema>;

export const runtimeWorkspaceStateSaveRequestSchema = z.object({
	board: runtimeBoardDataSchema,
	sessions: z.record(z.string(), runtimeTaskSessionSummarySchema),
	expectedRevision: z.number().int().nonnegative().optional(),
});
export type RuntimeWorkspaceStateSaveRequest = z.infer<typeof runtimeWorkspaceStateSaveRequestSchema>;

export const runtimeWorkspaceStateConflictResponseSchema = z.object({
	error: z.string(),
	currentRevision: z.number(),
});
export type RuntimeWorkspaceStateConflictResponse = z.infer<typeof runtimeWorkspaceStateConflictResponseSchema>;

export const runtimeWorkspaceStateNotifyResponseSchema = z.object({
	ok: z.boolean(),
});
export type RuntimeWorkspaceStateNotifyResponse = z.infer<typeof runtimeWorkspaceStateNotifyResponseSchema>;

export const runtimeProjectTaskCountsSchema = z.object({
	backlog: z.number(),
	in_progress: z.number(),
	review: z.number(),
	trash: z.number(),
});
export type RuntimeProjectTaskCounts = z.infer<typeof runtimeProjectTaskCountsSchema>;

export const runtimeProjectSummarySchema = z.object({
	id: z.string(),
	path: z.string(),
	name: z.string(),
	taskCounts: runtimeProjectTaskCountsSchema,
});
export type RuntimeProjectSummary = z.infer<typeof runtimeProjectSummarySchema>;

export const runtimeTaskWorkspaceMetadataSchema = z.object({
	taskId: z.string(),
	path: z.string(),
	exists: z.boolean(),
	baseRef: z.string(),
	branch: z.string().nullable(),
	isDetached: z.boolean(),
	headCommit: z.string().nullable(),
	changedFiles: z.number().nullable(),
	additions: z.number().nullable(),
	deletions: z.number().nullable(),
	stateVersion: z.number().int().nonnegative(),
});
export type RuntimeTaskWorkspaceMetadata = z.infer<typeof runtimeTaskWorkspaceMetadataSchema>;

export const runtimeWorkspaceMetadataSchema = z.object({
	homeGitSummary: runtimeGitSyncSummarySchema.nullable(),
	homeGitStateVersion: z.number().int().nonnegative(),
	taskWorkspaces: z.array(runtimeTaskWorkspaceMetadataSchema),
});
export type RuntimeWorkspaceMetadata = z.infer<typeof runtimeWorkspaceMetadataSchema>;

export const runtimeClineMcpServerAuthStatusSchema = z.object({
	serverName: z.string(),
	oauthSupported: z.boolean(),
	oauthConfigured: z.boolean(),
	lastError: z.string().nullable(),
	lastAuthenticatedAt: z.number().nullable(),
});
export type RuntimeClineMcpServerAuthStatus = z.infer<typeof runtimeClineMcpServerAuthStatusSchema>;

export const runtimeStateStreamSnapshotMessageSchema = z.object({
	type: z.literal("snapshot"),
	currentProjectId: z.string().nullable(),
	projects: z.array(runtimeProjectSummarySchema),
	workspaceState: runtimeWorkspaceStateResponseSchema.nullable(),
	workspaceMetadata: runtimeWorkspaceMetadataSchema.nullable(),
	clineSessionContextVersion: z.number().int().nonnegative(),
});
export type RuntimeStateStreamSnapshotMessage = z.infer<typeof runtimeStateStreamSnapshotMessageSchema>;

export const runtimeStateStreamWorkspaceStateMessageSchema = z.object({
	type: z.literal("workspace_state_updated"),
	workspaceId: z.string(),
	workspaceState: runtimeWorkspaceStateResponseSchema,
});
export type RuntimeStateStreamWorkspaceStateMessage = z.infer<typeof runtimeStateStreamWorkspaceStateMessageSchema>;

export const runtimeStateStreamTaskSessionsMessageSchema = z.object({
	type: z.literal("task_sessions_updated"),
	workspaceId: z.string(),
	summaries: z.array(runtimeTaskSessionSummarySchema),
});
export type RuntimeStateStreamTaskSessionsMessage = z.infer<typeof runtimeStateStreamTaskSessionsMessageSchema>;

export const runtimeStateStreamProjectsMessageSchema = z.object({
	type: z.literal("projects_updated"),
	currentProjectId: z.string().nullable(),
	projects: z.array(runtimeProjectSummarySchema),
});
export type RuntimeStateStreamProjectsMessage = z.infer<typeof runtimeStateStreamProjectsMessageSchema>;

export const runtimeStateStreamWorkspaceMetadataMessageSchema = z.object({
	type: z.literal("workspace_metadata_updated"),
	workspaceId: z.string(),
	workspaceMetadata: runtimeWorkspaceMetadataSchema,
});
export type RuntimeStateStreamWorkspaceMetadataMessage = z.infer<
	typeof runtimeStateStreamWorkspaceMetadataMessageSchema
>;

export const runtimeStateStreamTaskReadyForReviewMessageSchema = z.object({
	type: z.literal("task_ready_for_review"),
	workspaceId: z.string(),
	taskId: z.string(),
	triggeredAt: z.number(),
});
export type RuntimeStateStreamTaskReadyForReviewMessage = z.infer<
	typeof runtimeStateStreamTaskReadyForReviewMessageSchema
>;

export const runtimeStateStreamTaskChatMessageSchema = z.object({
	type: z.literal("task_chat_message"),
	workspaceId: z.string(),
	taskId: z.string(),
	message: z.lazy(() => runtimeTaskChatMessageSchema),
});
export type RuntimeStateStreamTaskChatMessage = z.infer<typeof runtimeStateStreamTaskChatMessageSchema>;

export const runtimeStateStreamTaskChatClearedMessageSchema = z.object({
	type: z.literal("task_chat_cleared"),
	workspaceId: z.string(),
	taskId: z.string(),
});
export type RuntimeStateStreamTaskChatClearedMessage = z.infer<typeof runtimeStateStreamTaskChatClearedMessageSchema>;

export const runtimeStateStreamMcpAuthUpdatedMessageSchema = z.object({
	type: z.literal("mcp_auth_updated"),
	statuses: z.array(runtimeClineMcpServerAuthStatusSchema),
});
export type RuntimeStateStreamMcpAuthUpdatedMessage = z.infer<typeof runtimeStateStreamMcpAuthUpdatedMessageSchema>;

export const runtimeStateStreamClineSessionContextUpdatedMessageSchema = z.object({
	type: z.literal("cline_session_context_updated"),
	version: z.number().int().nonnegative(),
});
export type RuntimeStateStreamClineSessionContextUpdatedMessage = z.infer<
	typeof runtimeStateStreamClineSessionContextUpdatedMessageSchema
>;

export const runtimeStateStreamAutomationLeaderMessageSchema = z.object({
	type: z.literal("automation_leader_updated"),
	workspaceId: z.string(),
	isLeader: z.boolean(),
});
export type RuntimeStateStreamAutomationLeaderMessage = z.infer<typeof runtimeStateStreamAutomationLeaderMessageSchema>;

/** A command waiting for the user to allow it to use an indication's secrets. */
export const runtimeIndicationApprovalSchema = z.object({
	id: z.string(),
	workspaceId: z.string(),
	indicationId: z.string(),
	indicationTitle: z.string(),
	taskId: z.string().nullable(),
	/** The command as the agent wrote it. Secret values are never part of it: they arrive as environment variables. */
	command: z.string(),
	secretNames: z.array(z.string()),
	requestedAt: z.number(),
	expiresAt: z.number(),
});
export type RuntimeIndicationApproval = z.infer<typeof runtimeIndicationApprovalSchema>;

export const runtimeStateStreamIndicationApprovalsMessageSchema = z.object({
	type: z.literal("indication_approvals_updated"),
	workspaceId: z.string(),
	approvals: z.array(runtimeIndicationApprovalSchema),
});
export type RuntimeStateStreamIndicationApprovalsMessage = z.infer<
	typeof runtimeStateStreamIndicationApprovalsMessageSchema
>;

export const runtimeStateStreamErrorMessageSchema = z.object({
	type: z.literal("error"),
	message: z.string(),
});
export type RuntimeStateStreamErrorMessage = z.infer<typeof runtimeStateStreamErrorMessageSchema>;

export const runtimeStateStreamMessageSchema = z.discriminatedUnion("type", [
	runtimeStateStreamSnapshotMessageSchema,
	runtimeStateStreamWorkspaceStateMessageSchema,
	runtimeStateStreamTaskSessionsMessageSchema,
	runtimeStateStreamProjectsMessageSchema,
	runtimeStateStreamWorkspaceMetadataMessageSchema,
	runtimeStateStreamTaskReadyForReviewMessageSchema,
	runtimeStateStreamTaskChatMessageSchema,
	runtimeStateStreamTaskChatClearedMessageSchema,
	runtimeStateStreamMcpAuthUpdatedMessageSchema,
	runtimeStateStreamClineSessionContextUpdatedMessageSchema,
	runtimeStateStreamAutomationLeaderMessageSchema,
	runtimeStateStreamIndicationApprovalsMessageSchema,
	runtimeStateStreamErrorMessageSchema,
]);
export type RuntimeStateStreamMessage = z.infer<typeof runtimeStateStreamMessageSchema>;

export const runtimeProjectsResponseSchema = z.object({
	currentProjectId: z.string().nullable(),
	projects: z.array(runtimeProjectSummarySchema),
});
export type RuntimeProjectsResponse = z.infer<typeof runtimeProjectsResponseSchema>;

export const runtimeProjectAddRequestSchema = z
	.object({
		path: z.string().optional(),
		gitUrl: z.string().optional(),
		initializeGit: z.boolean().optional(),
	})
	.refine((data) => data.path || data.gitUrl, { message: "Either path or gitUrl is required" });
export type RuntimeProjectAddRequest = z.infer<typeof runtimeProjectAddRequestSchema>;

export const runtimeProjectAddResponseSchema = z.object({
	ok: z.boolean(),
	project: runtimeProjectSummarySchema.nullable(),
	requiresGitInitialization: z.boolean().optional(),
	error: z.string().optional(),
});
export type RuntimeProjectAddResponse = z.infer<typeof runtimeProjectAddResponseSchema>;

export const runtimeProjectDirectoryPickerResponseSchema = z.object({
	ok: z.boolean(),
	path: z.string().nullable(),
	error: z.string().optional(),
});
export type RuntimeProjectDirectoryPickerResponse = z.infer<typeof runtimeProjectDirectoryPickerResponseSchema>;

export const runtimeDirectoryListEntrySchema = z.object({
	name: z.string(),
	path: z.string(),
	isGitRepository: z.boolean(),
});
export type RuntimeDirectoryListEntry = z.infer<typeof runtimeDirectoryListEntrySchema>;

export const runtimeDirectoryListRequestSchema = z.object({
	path: z.string().optional(),
});
export type RuntimeDirectoryListRequest = z.infer<typeof runtimeDirectoryListRequestSchema>;

export const runtimeDirectoryListResponseSchema = z.object({
	ok: z.boolean(),
	currentPath: z.string(),
	parentPath: z.string().nullable(),
	rootPath: z.string(),
	entries: z.array(runtimeDirectoryListEntrySchema),
	error: z.string().optional(),
});
export type RuntimeDirectoryListResponse = z.infer<typeof runtimeDirectoryListResponseSchema>;

export const runtimeProjectRemoveRequestSchema = z.object({
	projectId: z.string(),
});
export type RuntimeProjectRemoveRequest = z.infer<typeof runtimeProjectRemoveRequestSchema>;

export const runtimeProjectRemoveResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeProjectRemoveResponse = z.infer<typeof runtimeProjectRemoveResponseSchema>;

export const runtimeWorktreeEnsureRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
});
export type RuntimeWorktreeEnsureRequest = z.infer<typeof runtimeWorktreeEnsureRequestSchema>;

export const runtimeWorktreeEnsureResponseSchema = z.union([
	z.object({
		ok: z.literal(true),
		path: z.string(),
		baseRef: z.string(),
		baseCommit: z.string(),
		warning: z.string().optional(),
		error: z.string().optional(),
	}),
	z.object({
		ok: z.literal(false),
		path: z.null(),
		baseRef: z.string(),
		baseCommit: z.null(),
		error: z.string().optional(),
	}),
]);
export type RuntimeWorktreeEnsureResponse = z.infer<typeof runtimeWorktreeEnsureResponseSchema>;

export const runtimeWorktreeDeleteRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeWorktreeDeleteRequest = z.infer<typeof runtimeWorktreeDeleteRequestSchema>;

export const runtimeWorktreeDeleteResponseSchema = z.object({
	ok: z.boolean(),
	removed: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeWorktreeDeleteResponse = z.infer<typeof runtimeWorktreeDeleteResponseSchema>;

export const runtimeTaskCommitRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
	message: z.string().min(1),
});
export type RuntimeTaskCommitRequest = z.infer<typeof runtimeTaskCommitRequestSchema>;

export const runtimeTaskCommitResponseSchema = z.object({
	committed: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeTaskCommitResponse = z.infer<typeof runtimeTaskCommitResponseSchema>;

export const runtimeTaskCommitLandedRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
	startCommit: z.string().nullable().optional(),
});
export type RuntimeTaskCommitLandedRequest = z.infer<typeof runtimeTaskCommitLandedRequestSchema>;

export const runtimeTaskCommitLandedResponseSchema = z.object({
	ok: z.boolean(),
	landed: z.boolean(),
	reason: z.enum(["landed", "uncommitted_changes", "no_new_commit", "commits_not_on_base", "git_error"]),
	cherryPicked: z.boolean().optional(),
	error: z.string().optional(),
});
export type RuntimeTaskCommitLandedResponse = z.infer<typeof runtimeTaskCommitLandedResponseSchema>;

export const runtimeTaskWorkspaceInfoRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
});
export type RuntimeTaskWorkspaceInfoRequest = z.infer<typeof runtimeTaskWorkspaceInfoRequestSchema>;

export const runtimeTaskWorkspaceInfoResponseSchema = z.object({
	taskId: z.string(),
	path: z.string(),
	exists: z.boolean(),
	baseRef: z.string(),
	branch: z.string().nullable(),
	isDetached: z.boolean(),
	headCommit: z.string().nullable(),
});
export type RuntimeTaskWorkspaceInfoResponse = z.infer<typeof runtimeTaskWorkspaceInfoResponseSchema>;

export const runtimeProjectShortcutSchema = z.object({
	label: z.string(),
	command: z.string(),
	icon: z.string().optional(),
});
export type RuntimeProjectShortcut = z.infer<typeof runtimeProjectShortcutSchema>;

export const runtimeClineOauthProviderSchema = z.enum(["cline", "oca", "openai-codex"]);
export type RuntimeClineOauthProvider = z.infer<typeof runtimeClineOauthProviderSchema>;

export const runtimeClineProviderSettingsSchema = z.object({
	providerId: z.string().nullable(),
	modelId: z.string().nullable(),
	baseUrl: z.string().nullable(),
	reasoningEffort: runtimeClineReasoningEffortSchema.nullable().optional(),
	apiKeyConfigured: z.boolean(),
	oauthProvider: runtimeClineOauthProviderSchema.nullable(),
	oauthAccessTokenConfigured: z.boolean(),
	oauthRefreshTokenConfigured: z.boolean(),
	oauthAccountId: z.string().nullable(),
	oauthExpiresAt: z.number().int().positive().nullable(),
});
export type RuntimeClineProviderSettings = z.infer<typeof runtimeClineProviderSettingsSchema>;

export const runtimeClineAccountProfileSchema = z.object({
	accountId: z.string().nullable(),
	email: z.string().nullable(),
	displayName: z.string().nullable(),
});
export type RuntimeClineAccountProfile = z.infer<typeof runtimeClineAccountProfileSchema>;

export const runtimeClineAccountProfileResponseSchema = z.object({
	profile: runtimeClineAccountProfileSchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeClineAccountProfileResponse = z.infer<typeof runtimeClineAccountProfileResponseSchema>;

export const runtimeClineKanbanAccessResponseSchema = z.object({
	enabled: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeClineKanbanAccessResponse = z.infer<typeof runtimeClineKanbanAccessResponseSchema>;

export const runtimeClineAccountOrganizationSchema = z.object({
	organizationId: z.string(),
	name: z.string(),
	active: z.boolean(),
	roles: z.array(z.string()),
});
export type RuntimeClineAccountOrganization = z.infer<typeof runtimeClineAccountOrganizationSchema>;

export const runtimeClineAccountOrganizationsResponseSchema = z.object({
	organizations: z.array(runtimeClineAccountOrganizationSchema),
	error: z.string().optional(),
});
export type RuntimeClineAccountOrganizationsResponse = z.infer<typeof runtimeClineAccountOrganizationsResponseSchema>;

export const runtimeClineAccountBalanceResponseSchema = z.object({
	balance: z.number().nullable(),
	activeAccountLabel: z.string().nullable(),
	activeOrganizationId: z.string().nullable(),
	error: z.string().optional(),
});
export type RuntimeClineAccountBalanceResponse = z.infer<typeof runtimeClineAccountBalanceResponseSchema>;

export const runtimeClineAccountSwitchRequestSchema = z.object({
	organizationId: z.string().nullable(),
});
export type RuntimeClineAccountSwitchRequest = z.infer<typeof runtimeClineAccountSwitchRequestSchema>;

export const runtimeClineAccountSwitchResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeClineAccountSwitchResponse = z.infer<typeof runtimeClineAccountSwitchResponseSchema>;

export const runtimeFeaturebaseTokenResponseSchema = z.object({
	featurebaseJwt: z.string(),
});
export type RuntimeFeaturebaseTokenResponse = z.infer<typeof runtimeFeaturebaseTokenResponseSchema>;

export const runtimeClineProviderCatalogItemSchema = z.object({
	id: z.string(),
	name: z.string(),
	oauthSupported: z.boolean(),
	enabled: z.boolean(),
	defaultModelId: z.string().nullable(),
	baseUrl: z.string().nullable(),
	supportsBaseUrl: z.boolean(),
	env: z.array(z.string()).optional(),
});
export type RuntimeClineProviderCatalogItem = z.infer<typeof runtimeClineProviderCatalogItemSchema>;

export const runtimeClineProviderCatalogResponseSchema = z.object({
	providers: z.array(runtimeClineProviderCatalogItemSchema),
});
export type RuntimeClineProviderCatalogResponse = z.infer<typeof runtimeClineProviderCatalogResponseSchema>;

export const runtimeClineProviderModelsRequestSchema = z.object({
	providerId: z.string(),
});
export type RuntimeClineProviderModelsRequest = z.infer<typeof runtimeClineProviderModelsRequestSchema>;

export const runtimeClineProviderModelSchema = z.object({
	id: z.string(),
	name: z.string(),
	supportsVision: z.boolean().optional(),
	supportsAttachments: z.boolean().optional(),
	supportsReasoningEffort: z.boolean().optional(),
});
export type RuntimeClineProviderModel = z.infer<typeof runtimeClineProviderModelSchema>;

export const runtimeClineProviderModelsResponseSchema = z.object({
	providerId: z.string(),
	models: z.array(runtimeClineProviderModelSchema),
});
export type RuntimeClineProviderModelsResponse = z.infer<typeof runtimeClineProviderModelsResponseSchema>;

export const runtimeClineProviderCapabilitySchema = z.enum([
	"streaming",
	"tools",
	"reasoning",
	"vision",
	"prompt-cache",
]);
export type RuntimeClineProviderCapability = z.infer<typeof runtimeClineProviderCapabilitySchema>;

export const runtimeClineAddProviderRequestSchema = z.object({
	providerId: z.string(),
	name: z.string(),
	baseUrl: z.string(),
	apiKey: z.string().nullable().optional(),
	headers: z.record(z.string(), z.string()).optional(),
	timeoutMs: z.number().int().positive().optional(),
	models: z.array(z.string()),
	defaultModelId: z.string().nullable().optional(),
	modelsSourceUrl: z.string().nullable().optional(),
	capabilities: z.array(runtimeClineProviderCapabilitySchema).optional(),
});
export type RuntimeClineAddProviderRequest = z.infer<typeof runtimeClineAddProviderRequestSchema>;

export const runtimeClineAddProviderResponseSchema = runtimeClineProviderSettingsSchema;
export type RuntimeClineAddProviderResponse = z.infer<typeof runtimeClineAddProviderResponseSchema>;

export const runtimeClineUpdateProviderRequestSchema = z.object({
	providerId: z.string(),
	name: z.string().optional(),
	baseUrl: z.string().optional(),
	apiKey: z.string().nullable().optional(),
	headers: z.record(z.string(), z.string()).nullable().optional(),
	timeoutMs: z.number().int().positive().nullable().optional(),
	models: z.array(z.string()).optional(),
	defaultModelId: z.string().nullable().optional(),
	modelsSourceUrl: z.string().nullable().optional(),
	capabilities: z.array(runtimeClineProviderCapabilitySchema).optional(),
});
export type RuntimeClineUpdateProviderRequest = z.infer<typeof runtimeClineUpdateProviderRequestSchema>;

export const runtimeClineUpdateProviderResponseSchema = runtimeClineProviderSettingsSchema;
export type RuntimeClineUpdateProviderResponse = z.infer<typeof runtimeClineUpdateProviderResponseSchema>;

export const runtimeClineOauthLoginRequestSchema = z.object({
	provider: runtimeClineOauthProviderSchema,
	baseUrl: z.string().nullable().optional(),
});
export type RuntimeClineOauthLoginRequest = z.infer<typeof runtimeClineOauthLoginRequestSchema>;

export const runtimeClineOauthLoginResponseSchema = z.object({
	ok: z.boolean(),
	provider: runtimeClineOauthProviderSchema,
	settings: runtimeClineProviderSettingsSchema.optional(),
	error: z.string().optional(),
});
export type RuntimeClineOauthLoginResponse = z.infer<typeof runtimeClineOauthLoginResponseSchema>;

export const runtimeClineDeviceAuthStartResponseSchema = z.object({
	deviceCode: z.string(),
	userCode: z.string(),
	verificationUrl: z.string(),
	expiresInSeconds: z.number(),
	pollIntervalSeconds: z.number(),
});
export type RuntimeClineDeviceAuthStartResponse = z.infer<typeof runtimeClineDeviceAuthStartResponseSchema>;

export const runtimeClineDeviceAuthCompleteRequestSchema = z.object({
	deviceCode: z.string(),
	expiresInSeconds: z.number(),
	pollIntervalSeconds: z.number(),
	baseUrl: z.string().nullable().optional(),
});
export type RuntimeClineDeviceAuthCompleteRequest = z.infer<typeof runtimeClineDeviceAuthCompleteRequestSchema>;

export const runtimeClineDeviceAuthCompleteResponseSchema = runtimeClineOauthLoginResponseSchema;
export type RuntimeClineDeviceAuthCompleteResponse = z.infer<typeof runtimeClineDeviceAuthCompleteResponseSchema>;

export const runtimeClineProviderSettingsSaveRequestSchema = z.object({
	providerId: z.string(),
	modelId: z.string().nullable().optional(),
	apiKey: z.string().nullable().optional(),
	baseUrl: z.string().nullable().optional(),
	reasoningEffort: runtimeClineReasoningEffortSchema.nullable().optional(),
	region: z.string().nullable().optional(),
	aws: z
		.object({
			accessKey: z.string().nullable().optional(),
			secretKey: z.string().nullable().optional(),
			sessionToken: z.string().nullable().optional(),
			region: z.string().nullable().optional(),
			profile: z.string().nullable().optional(),
			authentication: z.enum(["iam", "api-key", "profile"]).nullable().optional(),
			endpoint: z.string().nullable().optional(),
		})
		.optional(),
	gcp: z
		.object({
			projectId: z.string().nullable().optional(),
			region: z.string().nullable().optional(),
		})
		.optional(),
});
export type RuntimeClineProviderSettingsSaveRequest = z.infer<typeof runtimeClineProviderSettingsSaveRequestSchema>;

export const runtimeClineProviderSettingsSaveResponseSchema = runtimeClineProviderSettingsSchema;
export type RuntimeClineProviderSettingsSaveResponse = z.infer<typeof runtimeClineProviderSettingsSaveResponseSchema>;

const runtimeClineMcpServerBaseSchema = z.object({
	name: z.string(),
	disabled: z.boolean(),
});

export const runtimeClineMcpServerSchema = z.discriminatedUnion("type", [
	runtimeClineMcpServerBaseSchema.extend({
		type: z.literal("stdio"),
		command: z.string(),
		args: z.array(z.string()).optional(),
		cwd: z.string().optional(),
		env: z.record(z.string(), z.string()).optional(),
	}),
	runtimeClineMcpServerBaseSchema.extend({
		type: z.literal("sse"),
		url: z.string().url(),
		headers: z.record(z.string(), z.string()).optional(),
	}),
	runtimeClineMcpServerBaseSchema.extend({
		type: z.literal("streamableHttp"),
		url: z.string().url(),
		headers: z.record(z.string(), z.string()).optional(),
	}),
]);
export type RuntimeClineMcpServer = z.infer<typeof runtimeClineMcpServerSchema>;

export const runtimeClineMcpSettingsResponseSchema = z.object({
	path: z.string(),
	servers: z.array(runtimeClineMcpServerSchema),
});
export type RuntimeClineMcpSettingsResponse = z.infer<typeof runtimeClineMcpSettingsResponseSchema>;

export const runtimeClineMcpSettingsSaveRequestSchema = z.object({
	servers: z.array(runtimeClineMcpServerSchema),
});
export type RuntimeClineMcpSettingsSaveRequest = z.infer<typeof runtimeClineMcpSettingsSaveRequestSchema>;

export const runtimeClineMcpSettingsSaveResponseSchema = runtimeClineMcpSettingsResponseSchema;
export type RuntimeClineMcpSettingsSaveResponse = z.infer<typeof runtimeClineMcpSettingsSaveResponseSchema>;

export const runtimeClineMcpAuthStatusResponseSchema = z.object({
	statuses: z.array(runtimeClineMcpServerAuthStatusSchema),
});
export type RuntimeClineMcpAuthStatusResponse = z.infer<typeof runtimeClineMcpAuthStatusResponseSchema>;

export const runtimeClineMcpOAuthRequestSchema = z.object({
	serverName: z.string(),
});
export type RuntimeClineMcpOAuthRequest = z.infer<typeof runtimeClineMcpOAuthRequestSchema>;

export const runtimeClineMcpOAuthResponseSchema = z.object({
	serverName: z.string(),
	authorized: z.literal(true),
	message: z.string(),
});
export type RuntimeClineMcpOAuthResponse = z.infer<typeof runtimeClineMcpOAuthResponseSchema>;

export const runtimeCommandRunRequestSchema = z.object({
	command: z.string(),
});
export type RuntimeCommandRunRequest = z.infer<typeof runtimeCommandRunRequestSchema>;

export const runtimeCommandRunResponseSchema = z.object({
	exitCode: z.number(),
	stdout: z.string(),
	stderr: z.string(),
	combinedOutput: z.string(),
	durationMs: z.number(),
});
export type RuntimeCommandRunResponse = z.infer<typeof runtimeCommandRunResponseSchema>;

export const runtimeOpenFileRequestSchema = z.object({
	filePath: z.string(),
});
export type RuntimeOpenFileRequest = z.infer<typeof runtimeOpenFileRequestSchema>;

export const runtimeOpenFileResponseSchema = z.object({
	ok: z.boolean(),
});
export type RuntimeOpenFileResponse = z.infer<typeof runtimeOpenFileResponseSchema>;

export const runtimeDebugResetAllStateResponseSchema = z.object({
	ok: z.boolean(),
	clearedPaths: z.array(z.string()),
});
export type RuntimeDebugResetAllStateResponse = z.infer<typeof runtimeDebugResetAllStateResponseSchema>;

export const runtimeUpdateStatusResponseSchema = z.object({
	currentVersion: z.string(),
	latestVersion: z.string().nullable(),
	updateAvailable: z.boolean(),
	updateTiming: z.enum(["startup", "shutdown"]).nullable(),
	installCommand: z.string().nullable(),
});
export type RuntimeUpdateStatusResponse = z.infer<typeof runtimeUpdateStatusResponseSchema>;

export const runtimeRunUpdateResponseSchema = z.object({
	status: z.enum([
		"updated",
		"already_up_to_date",
		"cache_refreshed",
		"unsupported_installation",
		"check_failed",
		"update_failed",
	]),
	currentVersion: z.string(),
	latestVersion: z.string().nullable(),
	message: z.string(),
});
export type RuntimeRunUpdateResponse = z.infer<typeof runtimeRunUpdateResponseSchema>;

export const runtimeAgentDefinitionSchema = z.object({
	id: runtimeAgentIdSchema,
	label: z.string(),
	binary: z.string(),
	command: z.string(),
	defaultArgs: z.array(z.string()),
	installed: z.boolean(),
	configured: z.boolean(),
});
export type RuntimeAgentDefinition = z.infer<typeof runtimeAgentDefinitionSchema>;

// Planner/reviewer stages run a headless, one-shot CLI agent alongside the task's executor agent.
// Only agents with a reliable non-interactive mode and a model flag are supported here.
export const runtimeWorkflowStageAgentIdSchema = z.enum(["claude", "codex", "droid"]);
export type RuntimeWorkflowStageAgentId = z.infer<typeof runtimeWorkflowStageAgentIdSchema>;

export const runtimeWorkflowStageSettingsSchema = z.object({
	enabled: z.boolean(),
	agentId: runtimeWorkflowStageAgentIdSchema,
	/** Model passed to the agent CLI's model flag. Empty means the CLI's own default. */
	model: z.string(),
});
export type RuntimeWorkflowStageSettings = z.infer<typeof runtimeWorkflowStageSettingsSchema>;

export const runtimeWorkflowReviewerSettingsSchema = runtimeWorkflowStageSettingsSchema.extend({
	/** How many times the reviewer may send the executor back for changes before auto commit/PR pauses. */
	maxRounds: z.number().int().min(1).max(10),
});
export type RuntimeWorkflowReviewerSettings = z.infer<typeof runtimeWorkflowReviewerSettingsSchema>;

// Defaults applied to every new task, whether created in the UI or by an agent through the CLI,
// unless the task sets its own value.
export const runtimeTaskDefaultsSettingsSchema = z.object({
	autoReviewEnabled: z.boolean(),
	autoReviewMode: runtimeTaskAutoReviewModeEnum,
});
export type RuntimeTaskDefaultsSettings = z.infer<typeof runtimeTaskDefaultsSettingsSchema>;

// A shell command run when a task enters a state. "before" hooks run before the move and can stop it
// (only where a move can still be stopped: starting a task, and moving it to Done); "after" hooks
// run once the move is saved and only warn when they fail.
export const runtimeTaskStateSchema = z.enum(["backlog", "in_progress", "review", "done"]);
export type RuntimeTaskState = z.infer<typeof runtimeTaskStateSchema>;
export const runtimeTaskStateHookPhaseSchema = z.enum(["before", "after"]);
export type RuntimeTaskStateHookPhase = z.infer<typeof runtimeTaskStateHookPhaseSchema>;
/** A hook either runs a shell command or sends an instruction to an agent. */
export const runtimeTaskStateHookTypeSchema = z.enum(["command", "instruction"]);
export type RuntimeTaskStateHookType = z.infer<typeof runtimeTaskStateHookTypeSchema>;

export const runtimeTaskStateHookTargetSchema = z.enum(["task_agent", "kanban_agent"]);
export type RuntimeTaskStateHookTarget = z.infer<typeof runtimeTaskStateHookTargetSchema>;

export const runtimeTaskStateHookSchema = z.object({
	id: z.string(),
	/** Absent means "command". */
	type: runtimeTaskStateHookTypeSchema.optional(),
	/** For instruction hooks: the text, and the agent that gets it. */
	instruction: z.string().optional(),
	target: runtimeTaskStateHookTargetSchema.optional(),
	state: runtimeTaskStateSchema,
	phase: runtimeTaskStateHookPhaseSchema,
	command: z.string(),
	enabled: z.boolean(),
	timeoutSeconds: z.number().int().positive(),
});
export type RuntimeTaskStateHook = z.infer<typeof runtimeTaskStateHookSchema>;

export const runtimeTaskStateBeforeHooksRequestSchema = z.object({
	taskId: z.string(),
	toState: runtimeTaskStateSchema,
});
export type RuntimeTaskStateBeforeHooksRequest = z.infer<typeof runtimeTaskStateBeforeHooksRequestSchema>;
export const runtimeTaskStateBeforeHooksResponseSchema = z.object({
	ok: z.boolean(),
	blocked: z.boolean(),
	message: z.string().optional(),
	/** The move waits for an instruction sent to the task's agent; nothing failed. */
	waitingForAgent: z.boolean().optional(),
});
export type RuntimeTaskStateBeforeHooksResponse = z.infer<typeof runtimeTaskStateBeforeHooksResponseSchema>;

export const runtimeWorkflowAgentsSettingsSchema = z.object({
	planner: runtimeWorkflowStageSettingsSchema,
	reviewer: runtimeWorkflowReviewerSettingsSchema,
	taskDefaults: runtimeTaskDefaultsSettingsSchema.optional(),
	stateHooks: z.array(runtimeTaskStateHookSchema).optional(),
});
export type RuntimeWorkflowAgentsSettings = z.infer<typeof runtimeWorkflowAgentsSettingsSchema>;

export const runtimeConfigResponseSchema = z.object({
	selectedAgentId: runtimeAgentIdSchema,
	selectedShortcutLabel: z.string().nullable(),
	agentAutonomousModeEnabled: z.boolean(),
	debugModeEnabled: z.boolean().optional(),
	effectiveCommand: z.string().nullable(),
	globalConfigPath: z.string(),
	projectConfigPath: z.string().nullable(),
	readyForReviewNotificationsEnabled: z.boolean(),
	clinePassForOpenWeightModelsEnabled: z.boolean(),
	detectedCommands: z.array(z.string()),
	agents: z.array(runtimeAgentDefinitionSchema),
	shortcuts: z.array(runtimeProjectShortcutSchema),
	clineProviderSettings: runtimeClineProviderSettingsSchema,
	commitPromptTemplate: z.string(),
	openPrPromptTemplate: z.string(),
	commitPromptTemplateDefault: z.string(),
	openPrPromptTemplateDefault: z.string(),
	workflowAgents: runtimeWorkflowAgentsSettingsSchema,
	/** The selected project's rules, which every agent on the project follows. Absent without a project. */
	projectRules: z.string().optional(),
});
export type RuntimeConfigResponse = z.infer<typeof runtimeConfigResponseSchema>;

export const runtimeConfigSaveRequestSchema = z.object({
	selectedAgentId: runtimeAgentIdSchema.optional(),
	selectedShortcutLabel: z.string().nullable().optional(),
	agentAutonomousModeEnabled: z.boolean().optional(),
	shortcuts: z.array(runtimeProjectShortcutSchema).optional(),
	readyForReviewNotificationsEnabled: z.boolean().optional(),
	clinePassForOpenWeightModelsEnabled: z.boolean().optional(),
	commitPromptTemplate: z.string().optional(),
	openPrPromptTemplate: z.string().optional(),
	workflowAgents: runtimeWorkflowAgentsSettingsSchema.optional(),
	projectRules: z.string().optional(),
});
export type RuntimeConfigSaveRequest = z.infer<typeof runtimeConfigSaveRequestSchema>;

// Project indications: per-project instructions for agents, with optional secrets.
// Secret values are write-only: responses carry only whether a value is set.
export const runtimeIndicationAudienceSchema = z.object({
	taskAgent: z.boolean(),
	kanbanAgent: z.boolean(),
	planner: z.boolean(),
	reviewer: z.boolean(),
});
export type RuntimeIndicationAudience = z.infer<typeof runtimeIndicationAudienceSchema>;

export const runtimeIndicationSecretKindSchema = z.enum(["text", "file"]);
export type RuntimeIndicationSecretKind = z.infer<typeof runtimeIndicationSecretKindSchema>;

export const runtimeIndicationSecretSummarySchema = z.object({
	name: z.string(),
	description: z.string(),
	kind: runtimeIndicationSecretKindSchema,
	/** "local": encrypted by Kanban. "vault": read from an external vault each time it is used. */
	source: z.enum(["local", "vault"]),
	/** The vault reference, for example azure-keyvault://my-vault/prod-ssh-password. Not secret. */
	ref: z.string().nullable(),
	updatedAt: z.number(),
});
export type RuntimeIndicationSecretSummary = z.infer<typeof runtimeIndicationSecretSummarySchema>;

/** When a scheduled indication runs. Times are the computer's local time. */
export const runtimeIndicationCadenceSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("interval"),
		everyMinutes: z
			.number()
			.int()
			.min(5)
			.max(60 * 24 * 31),
	}),
	z.object({
		kind: z.literal("daily"),
		time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, "Use HH:MM."),
		/** 0 is Sunday. Empty means every day. */
		weekdays: z.array(z.number().int().min(0).max(6)).default([]),
	}),
]);
export type RuntimeIndicationCadence = z.infer<typeof runtimeIndicationCadenceSchema>;

/** Everything a scheduled run is started with, fixed when the schedule is saved, so every run is the same. */
export const runtimeIndicationRunDefinitionSchema = z.object({
	prompt: z.string(),
	agentId: runtimeAgentIdSchema.nullable().default(null),
	clineSettings: runtimeTaskClineSettingsSchema.optional(),
	/** Empty means the project's current branch at run time. */
	baseRef: z.string().default(""),
	autoReviewEnabled: z.boolean().default(false),
	autoReviewMode: z.enum(["commit", "pr"]).default("commit"),
});
export type RuntimeIndicationRunDefinition = z.infer<typeof runtimeIndicationRunDefinitionSchema>;

export const runtimeIndicationScheduleSchema = z.object({
	enabled: z.boolean(),
	cadence: runtimeIndicationCadenceSchema,
	run: runtimeIndicationRunDefinitionSchema,
});
export type RuntimeIndicationSchedule = z.infer<typeof runtimeIndicationScheduleSchema>;

export const runtimeIndicationRunRecordSchema = z.object({
	at: z.string(),
	indicationId: z.string(),
	trigger: z.enum(["schedule", "manual"]),
	outcome: z.enum(["started", "skipped", "failed"]),
	taskId: z.string().nullable(),
	message: z.string().nullable(),
});
export type RuntimeIndicationRunRecord = z.infer<typeof runtimeIndicationRunRecordSchema>;

export const runtimeProjectIndicationSchema = z.object({
	id: z.string(),
	title: z.string(),
	whenToUse: z.string(),
	instructions: z.string(),
	audience: runtimeIndicationAudienceSchema,
	/** Ask the user before each command that uses this indication's secrets. */
	requireApproval: z.boolean(),
	secrets: z.array(runtimeIndicationSecretSummarySchema),
	schedule: runtimeIndicationScheduleSchema.nullable(),
	/** When the schedule was last saved; the first scheduled run is counted from here. */
	scheduleUpdatedAt: z.number().nullable(),
	updatedAt: z.number(),
});
export type RuntimeProjectIndication = z.infer<typeof runtimeProjectIndicationSchema>;

export const runtimeProjectIndicationsResponseSchema = z.object({
	indications: z.array(runtimeProjectIndicationSchema),
	/** The latest runs, newest first. */
	runs: z.array(runtimeIndicationRunRecordSchema).default([]),
	/** Where the secrets key is kept, for example "Windows DPAPI". Null until a secret is first saved. */
	keyStore: z.string().nullable(),
});
export type RuntimeProjectIndicationsResponse = z.infer<typeof runtimeProjectIndicationsResponseSchema>;

export const runtimeIndicationSecretInputSchema = z.object({
	name: z.string(),
	description: z.string().default(""),
	kind: runtimeIndicationSecretKindSchema.default("text"),
	/** A new value. Leave it out to keep the value already saved under this name. */
	value: z.string().optional(),
	/** A vault reference instead of a value; Kanban then stores no value at all. */
	ref: z.string().optional(),
});
export type RuntimeIndicationSecretInput = z.infer<typeof runtimeIndicationSecretInputSchema>;

export const runtimeProjectIndicationInputSchema = z.object({
	/** Leave it out for a new indication. */
	id: z.string().optional(),
	title: z.string(),
	whenToUse: z.string().default(""),
	instructions: z.string().default(""),
	audience: runtimeIndicationAudienceSchema,
	requireApproval: z.boolean().default(false),
	secrets: z.array(runtimeIndicationSecretInputSchema).default([]),
	schedule: runtimeIndicationScheduleSchema.nullable().default(null),
});
export type RuntimeProjectIndicationInput = z.infer<typeof runtimeProjectIndicationInputSchema>;

/** Replaces the project's whole list: indications and secrets left out are deleted. */
export const runtimeProjectIndicationsSaveRequestSchema = z.object({
	indications: z.array(runtimeProjectIndicationInputSchema),
});
export type RuntimeProjectIndicationsSaveRequest = z.infer<typeof runtimeProjectIndicationsSaveRequestSchema>;

export const runtimeProjectIndicationsSaveResponseSchema = z.object({
	ok: z.boolean(),
	indications: z.array(runtimeProjectIndicationSchema),
	keyStore: z.string().nullable(),
	/** Instructions that look like they hold a password or token, which belongs in a secret. */
	warnings: z.array(z.string()),
	error: z.string().optional(),
});
export type RuntimeProjectIndicationsSaveResponse = z.infer<typeof runtimeProjectIndicationsSaveResponseSchema>;

export const runtimeIndicationApprovalRequestSchema = z.object({
	indicationId: z.string().min(1),
	taskId: z.string().nullable(),
	command: z.string().max(8_000),
});
export type RuntimeIndicationApprovalRequest = z.infer<typeof runtimeIndicationApprovalRequestSchema>;
export const runtimeIndicationApprovalResultSchema = z.object({
	approved: z.boolean(),
	reason: z.string().nullable(),
});
export type RuntimeIndicationApprovalResult = z.infer<typeof runtimeIndicationApprovalResultSchema>;
export const runtimeIndicationApprovalDecisionSchema = z.object({
	approvalId: z.string().min(1),
	approved: z.boolean(),
});
export type RuntimeIndicationApprovalDecision = z.infer<typeof runtimeIndicationApprovalDecisionSchema>;
export const runtimeIndicationApprovalsResponseSchema = z.object({
	approvals: z.array(runtimeIndicationApprovalSchema),
});

/** Fingerprints of secret values an indication command used, so the runtime can hide leaks of them. */
export const runtimeSecretFingerprintSchema = z.object({
	name: z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/u),
	length: z.number().int().min(4).max(64_000),
	rolling: z.number().int().min(0),
	salt: z.string().min(1).max(64),
	digest: z.string().min(1).max(128),
});
export const runtimeRegisterSecretFingerprintsRequestSchema = z.object({
	fingerprints: z.array(runtimeSecretFingerprintSchema).max(200),
});
export type RuntimeRegisterSecretFingerprintsRequest = z.infer<typeof runtimeRegisterSecretFingerprintsRequestSchema>;
export const runtimeRegisterSecretFingerprintsResponseSchema = z.object({ ok: z.boolean() });

export const runtimeIndicationSecretCheckRequestSchema = z.object({ indicationId: z.string(), name: z.string() });
export type RuntimeIndicationSecretCheckRequest = z.infer<typeof runtimeIndicationSecretCheckRequestSchema>;
/** Whether a saved secret can be read. The value itself is never returned. */
export const runtimeIndicationSecretCheckResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeIndicationSecretCheckResponse = z.infer<typeof runtimeIndicationSecretCheckResponseSchema>;

export const runtimeIndicationRunNowRequestSchema = z.object({ indicationId: z.string() });
export type RuntimeIndicationRunNowRequest = z.infer<typeof runtimeIndicationRunNowRequestSchema>;
export const runtimeIndicationRunNowResponseSchema = z.object({
	ok: z.boolean(),
	run: runtimeIndicationRunRecordSchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeIndicationRunNowResponse = z.infer<typeof runtimeIndicationRunNowResponseSchema>;

export const runtimeTaskSessionStartRequestSchema = z.object({
	taskId: z.string(),
	prompt: z.string(),
	/** Display title from the Kanban task card. Propagated to SDK session metadata as a convenience copy. */
	taskTitle: z.string().optional(),
	images: z.array(runtimeTaskImageSchema).optional(),
	startInPlanMode: z.boolean().optional(),
	skipPlanner: z.boolean().optional(),
	mode: runtimeTaskSessionModeSchema.optional(),
	resumeFromTrash: z.boolean().optional(),
	/** Replace the task's current agent session (stuck or stopped) with a fresh one in the same worktree. */
	restart: z.boolean().optional(),
	baseRef: z.string(),
	cols: z.number().int().positive().optional(),
	rows: z.number().int().positive().optional(),
	agentId: runtimeAgentIdSchema.optional(),
	clineSettings: runtimeTaskClineSettingsSchema.optional(),
	/** Sent by Kanban's own automation, not the user, so it does not count as the user stepping in. */
	automated: z.boolean().optional(),
});
export type RuntimeTaskSessionStartRequest = z.infer<typeof runtimeTaskSessionStartRequestSchema>;

export const runtimeTaskSessionStartResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionStartResponse = z.infer<typeof runtimeTaskSessionStartResponseSchema>;

export const runtimeTaskReviewRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
	/** The task card prompt, so the reviewer can judge the change against what was asked. */
	taskPrompt: z.string(),
});
export type RuntimeTaskReviewRequest = z.infer<typeof runtimeTaskReviewRequestSchema>;

export const runtimeTaskReviewVerdictSchema = z.enum(["approve", "changes_requested"]);
export type RuntimeTaskReviewVerdict = z.infer<typeof runtimeTaskReviewVerdictSchema>;

export const runtimeKanbanChatSchema = z.object({
	id: z.string(),
	title: z.string().nullable(),
	createdAt: z.number(),
	isActive: z.boolean(),
	/** A saved conversation can be read. */
	hasMessages: z.boolean(),
	/** Names this chat's agent session; null for the one that keeps the old shared session. */
	sessionChatId: z.string().nullable(),
	hasConversation: z.boolean(),
	/** The group the user put it in; null when it is in none. */
	groupId: z.string().nullable(),
	tasks: z.array(z.object({ id: z.string(), title: z.string(), columnId: runtimeBoardColumnIdSchema })),
});
export type RuntimeKanbanChat = z.infer<typeof runtimeKanbanChatSchema>;

export const runtimeKanbanChatGroupColorSchema = z.enum(["blue", "green", "orange", "red", "purple"]);
export type RuntimeKanbanChatGroupColor = z.infer<typeof runtimeKanbanChatGroupColorSchema>;

export const runtimeKanbanChatGroupSchema = z.object({
	id: z.string(),
	name: z.string(),
	color: runtimeKanbanChatGroupColorSchema.nullable(),
});
export type RuntimeKanbanChatGroup = z.infer<typeof runtimeKanbanChatGroupSchema>;

export const runtimeKanbanChatActivateRequestSchema = z.object({ chatId: z.string() });
export type RuntimeKanbanChatActivateRequest = z.infer<typeof runtimeKanbanChatActivateRequestSchema>;

export const runtimeKanbanChatRenameRequestSchema = z.object({ chatId: z.string(), title: z.string().trim().min(1) });
export type RuntimeKanbanChatRenameRequest = z.infer<typeof runtimeKanbanChatRenameRequestSchema>;

export const runtimeKanbanChatDeleteRequestSchema = z.object({ chatId: z.string() });
export type RuntimeKanbanChatDeleteRequest = z.infer<typeof runtimeKanbanChatDeleteRequestSchema>;

/** A null group takes the chat out of the one it is in. */
export const runtimeKanbanChatMoveRequestSchema = z.object({ chatId: z.string(), groupId: z.string().nullable() });
export type RuntimeKanbanChatMoveRequest = z.infer<typeof runtimeKanbanChatMoveRequestSchema>;

export const runtimeKanbanChatGroupCreateRequestSchema = z.object({
	name: z.string().trim().min(1),
	color: runtimeKanbanChatGroupColorSchema.nullable(),
	/** The chat to put in the new group. */
	chatId: z.string().optional(),
});
export type RuntimeKanbanChatGroupCreateRequest = z.infer<typeof runtimeKanbanChatGroupCreateRequestSchema>;

export const runtimeKanbanChatGroupUpdateRequestSchema = z.object({
	groupId: z.string(),
	name: z.string().trim().min(1),
	color: runtimeKanbanChatGroupColorSchema.nullable(),
});
export type RuntimeKanbanChatGroupUpdateRequest = z.infer<typeof runtimeKanbanChatGroupUpdateRequestSchema>;

export const runtimeKanbanChatGroupDeleteRequestSchema = z.object({ groupId: z.string() });
export type RuntimeKanbanChatGroupDeleteRequest = z.infer<typeof runtimeKanbanChatGroupDeleteRequestSchema>;

export const runtimeKanbanChatStartRequestSchema = z
	.object({
		/** The agent's conversation cannot be read (a terminal), so never reuse the current chat. */
		keepCurrent: z.boolean().optional(),
	})
	.optional();
export type RuntimeKanbanChatStartRequest = z.infer<typeof runtimeKanbanChatStartRequestSchema>;

export const runtimeKanbanChatMessageSchema = z.object({
	role: z.enum(["user", "assistant"]),
	content: z.string(),
	createdAt: z.number(),
});
export type RuntimeKanbanChatMessage = z.infer<typeof runtimeKanbanChatMessageSchema>;

export const runtimeKanbanChatMessagesRequestSchema = z.object({ chatId: z.string() });
export type RuntimeKanbanChatMessagesRequest = z.infer<typeof runtimeKanbanChatMessagesRequestSchema>;

export const runtimeKanbanChatMessagesResponseSchema = z.object({
	messages: z.array(runtimeKanbanChatMessageSchema),
});
export type RuntimeKanbanChatMessagesResponse = z.infer<typeof runtimeKanbanChatMessagesResponseSchema>;

export const runtimeKanbanChatsResponseSchema = z.object({
	chats: z.array(runtimeKanbanChatSchema),
	groups: z.array(runtimeKanbanChatGroupSchema),
});
export type RuntimeKanbanChatsResponse = z.infer<typeof runtimeKanbanChatsResponseSchema>;

export const runtimeTaskReviewResponseSchema = z.object({
	ok: z.boolean(),
	verdict: runtimeTaskReviewVerdictSchema.nullable(),
	feedback: z.string(),
	error: z.string().optional(),
	/** Another caller shares this review and is the one to act on it. */
	superseded: z.boolean().optional(),
	/** Approved without a reviewer run: the change only adds new test files. */
	skipped: z.boolean().optional(),
});
export type RuntimeTaskReviewResponse = z.infer<typeof runtimeTaskReviewResponseSchema>;

export const runtimeTaskSessionStopRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskSessionStopRequest = z.infer<typeof runtimeTaskSessionStopRequestSchema>;

export const runtimeTaskSessionStopResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionStopResponse = z.infer<typeof runtimeTaskSessionStopResponseSchema>;

export const runtimeTaskSessionInputRequestSchema = z.object({
	taskId: z.string(),
	text: z.string(),
	appendNewline: z.boolean().optional(),
	/** Sent by Kanban's own automation, not the user, so it does not count as the user stepping in. */
	automated: z.boolean().optional(),
});
export type RuntimeTaskSessionInputRequest = z.infer<typeof runtimeTaskSessionInputRequestSchema>;

export const runtimeTaskSessionInputResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionInputResponse = z.infer<typeof runtimeTaskSessionInputResponseSchema>;

export const runtimeTaskChatMessageSchema = z.object({
	id: z.string(),
	role: z.enum(["user", "assistant", "system", "tool", "reasoning", "status"]),
	content: z.string(),
	images: z.array(runtimeTaskImageSchema).optional(),
	createdAt: z.number(),
	meta: z
		.object({
			toolName: z.string().nullable().optional(),
			hookEventName: z.string().nullable().optional(),
			toolCallId: z.string().nullable().optional(),
			streamType: z.string().nullable().optional(),
			messageKind: z.string().nullable().optional(),
			displayRole: z.string().nullable().optional(),
			reason: z.string().nullable().optional(),
		})
		.nullable()
		.optional(),
});
export type RuntimeTaskChatMessage = z.infer<typeof runtimeTaskChatMessageSchema>;

export const runtimeTaskChatMessagesRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatMessagesRequest = z.infer<typeof runtimeTaskChatMessagesRequestSchema>;

export const runtimeTaskChatMessagesResponseSchema = z.object({
	ok: z.boolean(),
	messages: z.array(runtimeTaskChatMessageSchema),
	error: z.string().optional(),
});
export type RuntimeTaskChatMessagesResponse = z.infer<typeof runtimeTaskChatMessagesResponseSchema>;

/** What a card's agent is doing, for the Kanban Agent: its recent chat or terminal output. */
export const runtimeTaskActivityRequestSchema = z.object({
	taskId: z.string(),
	/** How many recent chat messages or terminal lines to return. */
	limit: z.number().int().min(1).max(500).optional(),
});
export type RuntimeTaskActivityRequest = z.infer<typeof runtimeTaskActivityRequestSchema>;

export const runtimeTaskActivityResponseSchema = z.object({
	ok: z.boolean(),
	kind: z.enum(["chat", "terminal", "none"]),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	lines: z.array(z.string()),
	error: z.string().optional(),
});
export type RuntimeTaskActivityResponse = z.infer<typeof runtimeTaskActivityResponseSchema>;

export const runtimeAgentInboxPolicySchema = z.enum(["accept", "hold", "refuse"]);
export type RuntimeAgentInboxPolicy = z.infer<typeof runtimeAgentInboxPolicySchema>;

/** A message from one agent to another: a card, or the Kanban Agent (`kanban-agent`). */
export const runtimeAgentMessageSendRequestSchema = z.object({
	toTaskId: z.string(),
	/** The sending card; null or absent for the Kanban Agent. */
	fromTaskId: z.string().nullable().optional(),
	text: z.string(),
});
export type RuntimeAgentMessageSendRequest = z.infer<typeof runtimeAgentMessageSendRequestSchema>;

export const runtimeAgentMessageSendResponseSchema = z.object({
	ok: z.boolean(),
	status: z.enum(["delivered", "held", "refused"]),
	reason: z.string().optional(),
});
export type RuntimeAgentMessageSendResponse = z.infer<typeof runtimeAgentMessageSendResponseSchema>;

export const runtimeAgentInboxConfigureRequestSchema = z.object({
	taskId: z.string(),
	policy: runtimeAgentInboxPolicySchema.optional(),
	release: z.boolean().optional(),
	discard: z.boolean().optional(),
});
export type RuntimeAgentInboxConfigureRequest = z.infer<typeof runtimeAgentInboxConfigureRequestSchema>;

export const runtimeAgentInboxConfigureResponseSchema = z.object({
	ok: z.boolean(),
	policy: runtimeAgentInboxPolicySchema,
	held: z.array(
		z.object({
			id: z.string(),
			from: z.string(),
			text: z.string(),
			reason: z.enum(["policy", "awaiting_approval", "not_running"]),
			createdAt: z.number(),
		}),
	),
	delivered: z.number(),
	discarded: z.number(),
	error: z.string().optional(),
});
export type RuntimeAgentInboxConfigureResponse = z.infer<typeof runtimeAgentInboxConfigureResponseSchema>;

export const runtimeTaskChatSendRequestSchema = z.object({
	taskId: z.string(),
	text: z.string(),
	images: z.array(runtimeTaskImageSchema).optional(),
	mode: runtimeTaskSessionModeSchema.optional(),
	/** Sent by Kanban's own automation, not the user, so it does not count as the user stepping in. */
	automated: z.boolean().optional(),
});
export type RuntimeTaskChatSendRequest = z.infer<typeof runtimeTaskChatSendRequestSchema>;

export const runtimeTaskChatSendResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	message: runtimeTaskChatMessageSchema.nullable().optional(),
	error: z.string().optional(),
});
export type RuntimeTaskChatSendResponse = z.infer<typeof runtimeTaskChatSendResponseSchema>;

export const runtimeTaskChatReloadRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatReloadRequest = z.infer<typeof runtimeTaskChatReloadRequestSchema>;

export const runtimeTaskChatReloadResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskChatReloadResponse = z.infer<typeof runtimeTaskChatReloadResponseSchema>;

export const runtimeTaskChatAbortRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatAbortRequest = z.infer<typeof runtimeTaskChatAbortRequestSchema>;

export const runtimeTaskChatAbortResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskChatAbortResponse = z.infer<typeof runtimeTaskChatAbortResponseSchema>;

export const runtimeTaskChatCancelRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatCancelRequest = z.infer<typeof runtimeTaskChatCancelRequestSchema>;

export const runtimeTaskChatCancelResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskChatCancelResponse = z.infer<typeof runtimeTaskChatCancelResponseSchema>;

export const runtimeShellSessionStartRequestSchema = z.object({
	taskId: z.string(),
	cols: z.number().int().positive().optional(),
	rows: z.number().int().positive().optional(),
	workspaceTaskId: z.string().optional(),
	baseRef: z.string(),
});
export type RuntimeShellSessionStartRequest = z.infer<typeof runtimeShellSessionStartRequestSchema>;

export const runtimeShellSessionStartResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	shellBinary: z.string().nullable().optional(),
	error: z.string().optional(),
});
export type RuntimeShellSessionStartResponse = z.infer<typeof runtimeShellSessionStartResponseSchema>;

export const runtimeTerminalWsResizeMessageSchema = z.object({
	type: z.literal("resize"),
	cols: z.number().int().positive(),
	rows: z.number().int().positive(),
	pixelWidth: z.number().int().positive().optional(),
	pixelHeight: z.number().int().positive().optional(),
});
export type RuntimeTerminalWsResizeMessage = z.infer<typeof runtimeTerminalWsResizeMessageSchema>;

export const runtimeTerminalWsStopMessageSchema = z.object({
	type: z.literal("stop"),
});
export type RuntimeTerminalWsStopMessage = z.infer<typeof runtimeTerminalWsStopMessageSchema>;

export const runtimeTerminalWsOutputAckMessageSchema = z.object({
	type: z.literal("output_ack"),
	bytes: z.number().int().nonnegative(),
});
export type RuntimeTerminalWsOutputAckMessage = z.infer<typeof runtimeTerminalWsOutputAckMessageSchema>;

export const runtimeTerminalWsRestoreCompleteMessageSchema = z.object({
	type: z.literal("restore_complete"),
});
export type RuntimeTerminalWsRestoreCompleteMessage = z.infer<typeof runtimeTerminalWsRestoreCompleteMessageSchema>;

export const runtimeTerminalWsClientMessageSchema = z.discriminatedUnion("type", [
	runtimeTerminalWsResizeMessageSchema,
	runtimeTerminalWsStopMessageSchema,
	runtimeTerminalWsOutputAckMessageSchema,
	runtimeTerminalWsRestoreCompleteMessageSchema,
]);
export type RuntimeTerminalWsClientMessage = z.infer<typeof runtimeTerminalWsClientMessageSchema>;

export const runtimeTerminalWsStateMessageSchema = z.object({
	type: z.literal("state"),
	summary: runtimeTaskSessionSummarySchema,
});
export type RuntimeTerminalWsStateMessage = z.infer<typeof runtimeTerminalWsStateMessageSchema>;

export const runtimeTerminalWsErrorMessageSchema = z.object({
	type: z.literal("error"),
	message: z.string(),
});
export type RuntimeTerminalWsErrorMessage = z.infer<typeof runtimeTerminalWsErrorMessageSchema>;

export const runtimeTerminalWsExitMessageSchema = z.object({
	type: z.literal("exit"),
	code: z.number().nullable(),
});
export type RuntimeTerminalWsExitMessage = z.infer<typeof runtimeTerminalWsExitMessageSchema>;

export const runtimeTerminalWsRestoreMessageSchema = z.object({
	type: z.literal("restore"),
	snapshot: z.string(),
	cols: z.number().int().positive().nullable().optional(),
	rows: z.number().int().positive().nullable().optional(),
});
export type RuntimeTerminalWsRestoreMessage = z.infer<typeof runtimeTerminalWsRestoreMessageSchema>;

export const runtimeTerminalWsServerMessageSchema = z.discriminatedUnion("type", [
	runtimeTerminalWsStateMessageSchema,
	runtimeTerminalWsErrorMessageSchema,
	runtimeTerminalWsExitMessageSchema,
	runtimeTerminalWsRestoreMessageSchema,
]);
export type RuntimeTerminalWsServerMessage = z.infer<typeof runtimeTerminalWsServerMessageSchema>;

export const runtimeGitCommitSchema = z.object({
	hash: z.string(),
	shortHash: z.string(),
	authorName: z.string(),
	authorEmail: z.string(),
	date: z.string(),
	message: z.string(),
	parentHashes: z.array(z.string()),
	relation: z.enum(["selected", "upstream", "shared"]).optional(),
});
export type RuntimeGitCommit = z.infer<typeof runtimeGitCommitSchema>;

export const runtimeGitRefSchema = z.object({
	name: z.string(),
	type: z.enum(["branch", "remote", "detached"]),
	hash: z.string(),
	isHead: z.boolean(),
	upstreamName: z.string().optional(),
	ahead: z.number().optional(),
	behind: z.number().optional(),
});
export type RuntimeGitRef = z.infer<typeof runtimeGitRefSchema>;

export const runtimeGitLogRequestSchema = z.object({
	ref: z.string().nullable().optional(),
	refs: z.array(z.string()).optional(),
	maxCount: z.number().int().positive().optional(),
	skip: z.number().int().nonnegative().optional(),
	taskScope: runtimeTaskWorkspaceInfoRequestSchema.nullable().optional(),
});
export type RuntimeGitLogRequest = z.infer<typeof runtimeGitLogRequestSchema>;

export const runtimeGitLogResponseSchema = z.object({
	ok: z.boolean(),
	commits: z.array(runtimeGitCommitSchema),
	totalCount: z.number(),
	error: z.string().optional(),
});
export type RuntimeGitLogResponse = z.infer<typeof runtimeGitLogResponseSchema>;

export const runtimeGitCommitDiffFileSchema = z.object({
	path: z.string(),
	previousPath: z.string().optional(),
	status: z.enum(["modified", "added", "deleted", "renamed"]),
	additions: z.number(),
	deletions: z.number(),
	patch: z.string(),
});
export type RuntimeGitCommitDiffFile = z.infer<typeof runtimeGitCommitDiffFileSchema>;

export const runtimeGitCommitDiffRequestSchema = z.object({
	commitHash: z.string(),
	taskScope: runtimeTaskWorkspaceInfoRequestSchema.nullable().optional(),
});
export type RuntimeGitCommitDiffRequest = z.infer<typeof runtimeGitCommitDiffRequestSchema>;

export const runtimeGitCommitDiffResponseSchema = z.object({
	ok: z.boolean(),
	commitHash: z.string(),
	files: z.array(runtimeGitCommitDiffFileSchema),
	error: z.string().optional(),
});
export type RuntimeGitCommitDiffResponse = z.infer<typeof runtimeGitCommitDiffResponseSchema>;

export const runtimeGitRefsResponseSchema = z.object({
	ok: z.boolean(),
	refs: z.array(runtimeGitRefSchema),
	error: z.string().optional(),
});
export type RuntimeGitRefsResponse = z.infer<typeof runtimeGitRefsResponseSchema>;

export const runtimeHookEventSchema = z.enum(["to_review", "to_in_progress", "activity"]);
export type RuntimeHookEvent = z.infer<typeof runtimeHookEventSchema>;

export const runtimeHookIngestRequestSchema = z.object({
	taskId: z.string(),
	workspaceId: z.string(),
	event: runtimeHookEventSchema,
	metadata: runtimeTaskHookActivitySchema.partial().optional(),
});
export type RuntimeHookIngestRequest = z.infer<typeof runtimeHookIngestRequestSchema>;

export const runtimeHookIngestResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeHookIngestResponse = z.infer<typeof runtimeHookIngestResponseSchema>;
