/**
 * 协议类型直接来自随包 dsh 的公开入口。只在这里描述青梧组合的展示视图、
 * 兼容旧日志的动态载荷，以及从桌面 IPC 传入的普通字符串 ID。
 */
import type {
  SessionSummary as EngineSessionSummary,
  SessionWireEvent,
} from '@deepseek-ai/dsh-api-session-controller/types';
import type { SessionProjectionViewValues } from '@deepseek-ai/dsh-session-projection/types';
import type {} from '@deepseek-ai/dsh-plan-mode/client';
import type {} from '@deepseek-ai/dsh-session-title/client';
import type { PermissionSelection, PresetOption } from '@deepseek-ai/dsh-permission-presets/types';
import type { SchedulePatch as EngineSchedulePatch } from '@deepseek-ai/dsh-schedule/client';
import type { ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types';
import type { AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types';
import type { SessionEventMap } from '@deepseek-ai/dsh-session/types';
import type {} from '@deepseek-ai/dsh-compaction';
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo/client';

/** 界面使用的请求和订阅端点，参数和回执类型见 shared/dsh-remote.ts。 */
export const Endpoints = {
  sessionList: 'session/list',
  sessionCreate: 'session/create',
  sessionPrompt: 'session/prompt',
  sessionAttachment: 'session/attachment',
  sessionCancel: 'session/cancel',
  sessionUpdateQueue: 'session/updateQueue',
  sessionPage: 'session/page',
  sessionFollow: 'session/follow',
  sessionProjections: 'session/projections',
  modelsCatalog: 'models/catalog',
  sessionSelectModel: 'session/selectModel',
  sessionRename: 'session/rename',
  sessionFork: 'session/fork',
  commandsList: 'commands/list',
  commandsExecute: 'commands/execute',
  skillsList: 'skills/list',
  credentialsDescribe: 'credentials/describe',
  credentialsSet: 'credentials/set',
  credentialsUnset: 'credentials/unset',
  llmListProviders: 'llm/listProviders',
  llmListConfigurableProviders: 'llm/listConfigurableProviders',
  settingsDescribe: 'settings/describe',
  settingsMutate: 'settings/mutate',
  settingsOpenSettingsDocument: 'settings/openSettingsDocument',
  settingsUpdate: 'settings/update',
  permissionPresetsCatalog: 'permissionPresets/catalog',
  workspaceFollow: 'workspace/follow',
  workspaceCreate: 'workspace/create',
  workspaceRename: 'workspace/rename',
  workspaceDelete: 'workspace/delete',
  workspaceInsertBefore: 'workspace/insertBefore',
  workspacePinSession: 'workspace/pinSession',
  workspaceUnpinSession: 'workspace/unpinSession',
  workspaceArchiveSession: 'workspace/archiveSession',
  workspaceUnarchiveSession: 'workspace/unarchiveSession',
  directoryPickerPick: 'directoryPicker/pick',
  fileReferencesList: 'fileReferences/list',
  workspaceFilesList: 'workspaceFiles/list',
  workspaceFilesStat: 'workspaceFiles/stat',
  workspaceFilesRead: 'workspaceFiles/read',
  /** 流模式 Remote：按目标路径监听文件/直接子项变化（经 remote.mux 逻辑流）。 */
  workspaceFilesChanges: 'workspaceFiles/changes',
  scheduleCatalog: 'schedule/catalog',
  /** 修改与删除合一的闭环接口，以 action 区分（引擎 0.2.2 起）。 */
  scheduleEdit: 'schedule/edit',
  /** 清除全部已结束任务（宿主级，不指定 id）。 */
  scheduleDeleteInactive: 'schedule/deleteInactive',
  scheduleHistory: 'schedule/history',
  jobList: 'job/list',
  jobFollow: 'job/follow',
  jobKill: 'job/kill',
} as const;

// 只引用客户端公开类型，无需加载宿主模块。
export type {
  JobView as JobRow, JobListFrame, JobFollowFrame,
} from '@deepseek-ai/dsh-api-job-controller/types';
export type {
  WorkspaceDirectoryEntry, WorkspaceDirectoryListing, WorkspaceFileStat,
  WorkspaceFileText as WorkspaceFileTextPage, WorkspaceFileWatchFrame as WorkspaceWatchFrame,
} from '@deepseek-ai/dsh-api-workspace-files/types';
export type { InboxState } from '@deepseek-ai/dsh-agent/types';
export type { WorkspaceView, WorkspaceFollowFrame } from '@deepseek-ai/dsh-api-workspace-controller/types';
export type { TodoItem as TodoEntry };

export type {
  ModelCatalog, ModelCatalogModel,
} from '@deepseek-ai/dsh-api-settings-controller/types';
export type {
  ModelSelection, PromptContentPart, QueueAction, SessionFollowFrame, SkillEntry as SkillDescriptor,
  SessionProjectionsValue as SessionProjectionsSnapshot,
} from '@deepseek-ai/dsh-api-session-controller/types';
export type {
  ContextPressureProjection, ContextBreakdownProjection,
} from '@deepseek-ai/dsh-token-meter/client';
export type { PermissionCatalog, PresetOption } from '@deepseek-ai/dsh-permission-presets/types';
export type { CommandDescriptor } from '@deepseek-ai/dsh-commands/types';
export type {
  LlmProviderInfo as RegisteredProvider, LlmConfigurableProvider as ConfigurableProviderEntry,
} from '@deepseek-ai/dsh-llm/types';
export type { AssistantStreamRecord } from '@deepseek-ai/dsh-llm/assistant-stream';
export type {
  SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView as SettingsPathOp,
} from '@deepseek-ai/dsh-settings/types';
export type { CredentialInfo } from '@deepseek-ai/dsh-credentials/types';
export type { ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment/types';
export type { RemoteEventDownlinkFrame as RemoteEventFrame } from '@deepseek-ai/dsh-api-gateway/stream-protocol';
export type { AskUserQuestionAnswerItem as UserQuestionAnswer } from '@deepseek-ai/dsh-user-questions/types';
export type {
  ScheduleCatalogEntry, ScheduleDeliveryHistoryResult, ScheduleDeliveryRecord,
  ScheduleId, ScheduleEditRequest, ScheduleEditResult, ScheduleRecord, ScheduleTiming as ScheduleTimingChange,
} from '@deepseek-ai/dsh-schedule/client';

// 编辑表单逐项构造补丁，发送后由引擎按 expectedUpdatedAt 校验。
export type SchedulePatch = { -readonly [K in keyof EngineSchedulePatch]: EngineSchedulePatch[K] };

// 选项来自权限目录，会话投影只提供当前值。
export interface PermissionSelect extends PermissionSelection {
  options: PresetOption[];
}

export type ApprovalRequestPayload = Partial<Pick<ApprovalRequestEvent, 'toolName' | 'callId' | 'reason'>>;
export type UserQuestionsRequestPayload = Partial<Pick<AskUserQuestionRequestEvent, 'questions'>>;

// ---------- 会话事件（动态内容及旧日志保留消费处的运行时检查） ----------

export type SessionEvent = Omit<SessionWireEvent, 'data'> & { data: unknown };
export type CommandRunEventData = SessionEventMap['command/run'];
export type CommandDoneEventData = SessionEventMap['command/done'];
export type CompactionLifecycleEventData = SessionEventMap['compaction/end'];
export type CompactionSummaryEventData = SessionEventMap['compaction/summary'];
export type AssistantMessageData = SessionEventMap['assistant/message'];
export type ToolCallEventData = SessionEventMap['tool/call'];

// 早期工具结果也会把调用 ID 放在顶层或首个内容块中。
export interface ToolResultEventData {
  turn?: number;
  step?: number;
  message?: {
    role?: string;
    toolCallId?: string;
    source?: { kind?: string; callId?: string };
    content?: unknown[];
    isError?: boolean;
  };
  error?: { name?: string; code?: string };
  meta?: unknown;
}

export type InboxMessage = SessionEventMap['user/message'];
export type InboxSplicedEventData = SessionEventMap['agent/inbox/spliced'];

// ---------- 工具调用参数（wire 实测结构，未知工具回退通用展示） ----------

export interface PwshArgs {
  command: string;
  description?: string;
}

export interface ReadArgs {
  file_path: string;
  offset?: number;
  limit?: number;
}

export interface PatternArgs {
  pattern: string;
  path?: string;
}

export interface EditArgs {
  file_path: string;
  old_string: string;
  new_string: string;
}

export interface WriteArgs {
  file_path: string;
  content?: string;
}

export interface TodoWriteArgs {
  todos: TodoItem[];
}

export interface PresentFileItem {
  path: string;
  description?: string;
}

export interface PresentArgs {
  files: PresentFileItem[];
}

/** 会话列表摘要补入当前会话单读的上下文投影，合并结果不作为引擎快照回写。 */
export type SessionSummary = Omit<EngineSessionSummary, 'projections'> & {
  projections?: {
    asOfSeq: number;
    values?: Partial<SessionProjectionViewValues>;
  };
};
