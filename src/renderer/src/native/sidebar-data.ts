import type { SessionSummary, WorkspaceView } from "./protocol";

/** 侧栏置顶数据持久化 Key。 */
const PINNED_STORAGE_KEY = "qingwu.native.pinned";
/** 侧栏大分区折叠状态持久化 Key。 */
const COLLAPSED_SECTIONS_STORAGE_KEY = "qingwu.native.collapsed-sections";
/** 侧栏项目分组折叠状态持久化 Key。 */
const COLLAPSED_WORKSPACES_STORAGE_KEY = "qingwu.native.collapsed-workspaces";

/** 项目内会话默认展示条数（对齐官方 dsh 的 SESSION_WATERMARK_BASE）。 */
export const WORKSPACE_SESSION_PREVIEW_LIMIT = 5;

/**
 * 需要自动展示的会话上限：运行中、等待用户回应、后台完成未读或当前会话的条目
 * 排得再靠后也应露出（对齐官方 dsh 的 SESSION_WATERMARK_AUTO_MAX）。
 */
export const WORKSPACE_SESSION_AUTO_MAX = 50;

/** 侧栏支持折叠的三大分区。 */
export type SidebarSectionKey = "pinned" | "projects" | "sessions";

/** 该会话是否需要无条件露出（不因排在默认条数之外而被藏住）。 */
export interface SessionAttention {
  running?: boolean;
  pending?: boolean;
  unread?: boolean;
  current?: boolean;
}

/**
 * 项目内会话至少要露出多少条：默认 WORKSPACE_SESSION_PREVIEW_LIMIT；
 * 需要关注的会话落在更靠后的位置时，抬到能覆盖它的条数，最高 WORKSPACE_SESSION_AUTO_MAX。
 * 口径对齐官方 dsh 的 requiredWatermark。
 */
export function requiredSessionCount(
  sessions: SessionSummary[],
  attentionOf: (session: SessionSummary) => SessionAttention,
): number {
  let required = 0;
  sessions.forEach((session, index) => {
    const count = index + 1;
    if (count > WORKSPACE_SESSION_AUTO_MAX) return;
    const attention = attentionOf(session);
    if (
      attention.running ||
      attention.pending ||
      attention.unread ||
      attention.current
    ) {
      required = count;
    }
  });
  return required;
}

/** 旧版本把项目与会话置顶放在同一个键中。迁移期间两者分别更新。 */
export function loadPinnedData(): { workspaces: string[]; sessions: string[] } {
  try {
    const data = JSON.parse(localStorage.getItem(PINNED_STORAGE_KEY) ?? "null");
    const ids = (value: unknown) => Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    return { workspaces: ids(data?.workspaces), sessions: ids(data?.sessions) };
  } catch {
    return { workspaces: [], sessions: [] };
  }
}

export function savePinnedWorkspaces(workspaces: string[]) {
  try {
    const { sessions } = loadPinnedData();
    localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify({ workspaces, sessions }));
  } catch {}
}

/** 引擎把新置顶放在最前面。逆序逐条迁移，断线重试时不重复提交已完成项。 */
export async function migrateSessionPins(
  pinned: readonly string[],
  archived: readonly string[],
  pin: (id: string) => Promise<unknown>,
) {
  const pending = [...new Set(loadPinnedData().sessions)];
  const skip = new Set([...pinned, ...archived]);
  while (pending.length) {
    const id = pending[pending.length - 1];
    if (!skip.has(id)) {
      try {
        await pin(id);
      } catch (error) {
        if ((error as { code?: string })?.code !== "session/not-found") throw error;
      }
    }
    pending.pop();
    const { workspaces } = loadPinnedData();
    localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify({ workspaces, sessions: pending }));
  }
}

export function loadCollapsedSections(): Set<SidebarSectionKey> {
  try {
    const raw = localStorage.getItem(COLLAPSED_SECTIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(
          parsed.filter(
            (item): item is SidebarSectionKey =>
              item === "pinned" || item === "projects" || item === "sessions",
          ),
        );
      }
    }
  } catch {}
  return new Set();
}

export function saveCollapsedSections(sections: Set<SidebarSectionKey>) {
  try {
    localStorage.setItem(
      COLLAPSED_SECTIONS_STORAGE_KEY,
      JSON.stringify(Array.from(sections)),
    );
  } catch {}
}

/**
 * 载入项目分组的折叠名单。只记录「已折叠」的项目：未登记的项目生成即展开，
 * 不会因为用户某次折叠过就永远藏起来；项目删除后由调用方清理对应条目。
 */
export function loadCollapsedWorkspaces(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_WORKSPACES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((id): id is string => typeof id === "string"));
      }
    }
  } catch {}
  return new Set();
}

export function saveCollapsedWorkspaces(workspaceIds: Set<string>) {
  try {
    localStorage.setItem(
      COLLAPSED_WORKSPACES_STORAGE_KEY,
      JSON.stringify(Array.from(workspaceIds)),
    );
  } catch {}
}

/**
 * 合并一条工作区 upsert，顺序保持不动：已在列表里的就地替换（会话归属、标题变化
 * 不改变它在侧栏的位置），新工作区插到最前——与宿主「新建工作区前插」的落点一致。
 */
export function upsertWorkspace(
  prev: WorkspaceView[],
  workspace: WorkspaceView,
): WorkspaceView[] {
  const index = prev.findIndex((w) => w.workspaceId === workspace.workspaceId);
  if (index < 0) return [workspace, ...prev];
  const next = [...prev];
  next[index] = workspace;
  return next;
}

/**
 * 应用宿主登记的权威顺序（order 帧）：按它重排已知工作区，未在名单内的保留在
 * 原位、名单里尚未下发到本端的 id 自然略过，避免因为一次不完整的名单丢条目。
 */
export function orderWorkspaces(
  prev: WorkspaceView[],
  workspaceIds: readonly string[],
): WorkspaceView[] {
  const rank = new Map(workspaceIds.map((id, index) => [id, index]));
  return [...prev].sort((a, b) => {
    const left = rank.get(a.workspaceId);
    const right = rank.get(b.workspaceId);
    if (left === undefined && right === undefined) return 0;
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    return left - right;
  });
}

/**
 * 在 ID 列表中重排单个条目（DOM-insertBefore 风格）：
 * 将 id 移至 beforeId 之前；beforeId 为 undefined 时追加到末尾。
 * 若目标位置与当前位置相同或 id 不存在，返回原数组不变。
 */
export function reorderIds(
  ids: string[],
  id: string,
  beforeId?: string,
): string[] {
  if (!ids.includes(id)) return ids;
  if (beforeId !== undefined && !ids.includes(beforeId)) return ids;
  if (id === beforeId) return ids;
  const without = ids.filter((item) => item !== id);
  const at =
    beforeId === undefined ? without.length : without.indexOf(beforeId);
  return [...without.slice(0, at), id, ...without.slice(at)];
}

/**
 * 计算将 sourceId 移动到 targetId 的指定方位（"before" 或 "after"）时，
 * 传给 insertBefore 的参考锚点 beforeId，以及该移动是否引起顺序变化。
 */
export function calculateMoveAnchor(
  ids: string[],
  sourceId: string,
  targetId: string,
  position: "before" | "after",
): { changed: boolean; beforeId?: string } {
  if (sourceId === targetId) return { changed: false };
  const sourceIndex = ids.indexOf(sourceId);
  const targetIndex = ids.indexOf(targetId);
  if (sourceIndex === -1 || targetIndex === -1) return { changed: false };

  let beforeId: string | undefined;
  if (position === "before") {
    beforeId = targetId;
    if (sourceIndex === targetIndex - 1) return { changed: false };
  } else {
    const withoutSource = ids.filter((id) => id !== sourceId);
    const targetIdxInWithout = withoutSource.indexOf(targetId);
    if (targetIdxInWithout === -1) return { changed: false };
    beforeId = withoutSource[targetIdxInWithout + 1];
    if (sourceIndex === targetIndex + 1) return { changed: false };
  }

  return { changed: true, beforeId };
}

/**
 * 根据 insertBefore 锚点原地重排 WorkspaceView 列表（用于乐观更新）。
 */
export function reorderWorkspaces(
  workspaces: WorkspaceView[],
  workspaceId: string,
  beforeWorkspaceId?: string,
): WorkspaceView[] {
  const ids = workspaces.map((w) => w.workspaceId);
  const nextIds = reorderIds(ids, workspaceId, beforeWorkspaceId);
  return orderWorkspaces(workspaces, nextIds);
}

/**
 * 会话标题：AI 生成/用户命名的 title 投影优先，回退工作目录名；
 * 两者皆缺时用调用方传入的无标题文案（界面处经 t() 取词）。
 */
export function sessionTitle(
  session: SessionSummary,
  untitledLabel = "未命名",
): string {
  const title = session.projections?.values?.title;
  if (typeof title === "string" && title.trim()) return title;
  if (session.cwd)
    return session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? untitledLabel;
  return untitledLabel;
}

/**
 * 会话按最近更新时间倒序排列：最新的在最上方。
 * 更新时间相同时，按 sessionId 降序作为确定性平局决胜（tie-break），避免列表随机跳动。
 */
export function sortSessionsByRecency(
  sessions: SessionSummary[],
): SessionSummary[] {
  return [...sessions].sort((a, b) => {
    const timeA = a.updatedAt ?? 0;
    const timeB = b.updatedAt ?? 0;
    if (timeB !== timeA) return timeB - timeA;
    return b.sessionId.localeCompare(a.sessionId);
  });
}

