/** 界面编排：组合引擎流、草稿、滚动、模型选择与侧栏操作 hooks，负责任务发送与决策回执。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TRANSCRIPT_VIEW_MODES, type ChatWidth, type TranscriptViewMode } from "../../../shared/types";
import { useT } from "../i18n";
import { Markdown } from "./markdown";
import "./native.css";
import type { QueuedItem } from "./events";
import {
  Endpoints,
  type PromptContentPart,
  type QueueAction,
  type SessionSummary,
  type UserQuestionAnswer,
} from "./protocol";
import {
  BASELINE_HOST_COMMANDS,
  CLIENT_COMMANDS,
  mergeCommands,
  parseSlashLine,
} from "./slash-commands";
import { type FileReferenceCandidate } from "./file-mentions";
import { ReasoningRow } from "./ReasoningRow";
import { RightPanel } from "./RightPanel";
import type { RightPanelHandle } from "./RightPanel";
import { PanelRightIcon } from "./panel/glyphs";
import { loadPanelLayout } from "./panel/layout";
import { ChevronDownIcon } from "./native-icons";
import { TodoPanel } from "./TodoPanel";
import { usePanelWidth } from "./usePanelWidth";
import { ChatComposer } from "./ChatComposer";
import { ChatFindBar } from "./ChatFindBar";
import {
  applyFindHighlights,
  captureFindReturnFocus,
  clearFindHighlights,
  collectMatchesInDom,
  extractSeedSelection,
  resolveActiveMatchIndex,
  restoreFindReturnFocus,
  scrollMatchIntoView,
  stepMatchIndex,
} from "./chat-find";
import { ChatTitle } from "./ChatTitle";
import { ConnectionBanner } from "./ConnectionBanner";
import { fileToBase64, LightboxModal, MessageImageView } from "./images";
import {
  groupPendingEntries,
  PendingInteraction,
  type PendingApproval,
  type PendingKind,
  type PendingQuestion,
} from "./PendingInteraction";
import { QueueStrip } from "./QueueStrip";
import { rpc, toErrMsg } from "./rpc";
import { RunningStrip } from "./RunningStrip";
import { SessionSidebar, useSessionSidebar } from "./SessionSidebar";
import { sessionTitle } from "./sidebar-data";
import { TurnItems, UserMessageBody } from "./TurnItems";
import { WorkspaceChip } from "./WorkspaceChip";
import { SettingsPage } from "./SettingsPage";
import { ScheduleTasksPage } from "./ScheduleTasksPage";
import { useChatScroll, useChatScrollFollow } from "./useChatScroll";
import { useComposerDrafts } from "./useComposerDrafts";
import { JobListPopover } from "./JobListPopover";
import { useEngineConnection } from "./useEngineConnection";
import { useEngineStreams } from "./useEngineStreams";
import { useModelSelection } from "./useModelSelection";
import { useSessionActions } from "./useSessionActions";

const qingwu = window.qingwu;

/** 聊天区宽度档位 → 聊天主列上的 CSS 类（紧凑档即默认令牌，无类）。 */
function chatWidthClass(width: ChatWidth | undefined): string {
  if (width === "medium") return " chat-w-medium";
  if (width === "wide") return " chat-w-wide";
  return "";
}

export function NativeApp({
  sidebarCollapsed,
}: {
  /** 侧栏折叠态（开关在标题栏菜单栏，状态由入口层持有，与 TitleBar 共用）。 */
  sidebarCollapsed: boolean;
}) {
  const t = useT();
  /** 设置面板显隐状态 */
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 定时任务页显隐状态（与设置页互斥：同一时间只打开一个全页面板） */
  const [scheduleOpen, setScheduleOpen] = useState(false);
  /** 工作步骤展示模式（应用设置项，对齐 DSH 官方 ui-chat.transcriptView 规范，默认 standard 标准模式） */
  const [transcriptView, setTranscriptView] = useState<TranscriptViewMode>("standard");
  /** 聊天区内容列宽档位（应用设置项，默认紧凑） */
  const [chatWidth, setChatWidth] = useState<ChatWidth>("narrow");
  /** 最近活跃工作区（对齐官方 New Session 语义：新会话落在这里）。 */
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(
    null,
  );
  const [currentId, setCurrentId] = useState<string | null>(null);
  /** 当前会话 id 的最新值（异步回调与列表对账用）。 */
  const currentIdRef = useRef<string | null>(currentId);
  currentIdRef.current = currentId;
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const handlePreviewImage = useCallback((url: string) => {
    setLightboxUrl(url);
  }, []);
  const handleCloseLightbox = useCallback(() => {
    setLightboxUrl(null);
  }, []);
  /**
   * 右侧面板展开态（默认收起）。展开态按会话记忆：切会话时恢复该会话
   * 上次的展开状态（存储由面板模块管理，这里只读初值、变更由面板回写）。
   */
  const [panelOpen, setPanelOpen] = useState(false);
  const panelRef = useRef<RightPanelHandle>(null);
  /** 会话流里的交付卡片、文件链接等入口：在面板中打开（预览）文件，
   * 链接带行号锚点时一并传出，预览页定位到该行。 */
  const openFileInPanel = useCallback((path: string, line?: number) => {
    panelRef.current?.openFile(path, line);
  }, []);
  const [error, setError] = useState<string | null>(null);
  /** 正在处理的队列操作条目 id（按钮禁用态）。 */
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (window.qingwu?.getAppSettings) {
      window.qingwu
        .getAppSettings()
        .then((s) => {
          if (s) {
            const mode = s.transcriptView && TRANSCRIPT_VIEW_MODES.includes(s.transcriptView)
              ? s.transcriptView
              : s.collapseProcess
              ? "standard"
              : "standard";
            setTranscriptView(mode);
            setChatWidth(s.chatWidth ?? "narrow");
          }
        })
        .catch(() => {});
    }
    if (window.qingwu?.onAppSettingsChanged) {
      return window.qingwu.onAppSettingsChanged((s) => {
        const mode = s.transcriptView && TRANSCRIPT_VIEW_MODES.includes(s.transcriptView)
          ? s.transcriptView
          : s.collapseProcess
          ? "standard"
          : "standard";
        setTranscriptView(mode);
        setChatWidth(s.chatWidth ?? "narrow");
      });
    }
    return undefined;
  }, []);

  /** 侧栏宽度控制器：主侧栏与设置页侧栏共用同一实例，任一边拖拽两边同步。 */
  const sidebarPanel = usePanelWidth({
    storageKey: "qingwu.native.sidebarWidth",
    defaultWidth: 232,
    min: 180,
    max: 400,
  });

  const { dshConnected, reconnecting, handleManualReconnect } =
    useEngineConnection();

  const currentCwdRef = useRef<string | null | undefined>(undefined);

  const drafts = useComposerDrafts({ currentIdRef, currentCwdRef, setError });
  const {
    input,
    draftImages,
    textareaRef,
    handleInputChange,
    handleAddImages,
    handleAddFiles,
    handleRemoveDraftImage,
    handleComposerPaste,
    handleChatDragOver,
    handleChatDrop,
    clearForSubmit,
    captureForSubmit,
    clearTextDraft,
    restoreAfterFailure,
    loadForSession,
    prefillForSession,
    discardFor,
  } = drafts;

  const scroll = useChatScroll();
  const {
    resetForSessionSwitch,
    detachFromBottom,
    syncStickBottom,
    capturePrependAnchor,
    scrollToBottom,
  } = scroll;

  /** 会话切换复位（给引擎流 hook 的稳定回调：滚动复位 + 载入该会话草稿）。 */
  const handleSessionSwitched = useCallback(
    (sessionId: string | null) => {
      resetForSessionSwitch();
      loadForSession(sessionId);
    },
    [resetForSessionSwitch, loadForSession],
  );
  /** 会话在外部被删除时的草稿清理（给引擎流 hook 的稳定回调）。 */
  const handleSessionRemoved = useCallback(
    (sessionId: string) => discardFor(sessionId),
    [discardFor],
  );

  const streams = useEngineStreams({
    currentId,
    currentIdRef,
    setCurrentId,
    setError,
    onSessionSwitched: handleSessionSwitched,
    onSessionRemoved: handleSessionRemoved,
    capturePrependAnchor,
  });
  const {
    sessions,
    setSessions,
    workspaces,
    setWorkspaces,
    archivedSessionIds,
    setArchivedSessionIds,
    pinnedSessionIds,
    toggleSessionPin,
    todos,
    unreadFinishedSessionIds,
    setUnreadFinishedSessionIds,
    refreshSessions,
    running,
    items,
    queue,
    echoes,
    turnStartedAt,
    eventsRef,
    loadOlderHistory,
    loadingHistory,
    historyHasMore,
    loadingOlderHistory,
    draft,
    liveReasoning,
    reasoningActive,
    approvals,
    setApprovals,
    questions,
    setQuestions,
    currentEventsClientId,
    hostCommands,
    skills,
    pushEcho,
    removeEchoByRpcId,
    beginLocalCommand,
    settleLocalCommand,
  } = streams;

  useChatScrollFollow(scroll, {
    items,
    echoes,
    queue,
    draft,
    liveReasoning,
    approvals,
    questions,
    loadingHistory,
  });

  // 乐观回显分流：空闲发送入对话流（避免排队卡片闪烁与高度抖动），忙碌排队入输入框上方的排队栏
  const queueEchoes = useMemo(
    () => echoes.filter((e) => e.target === "queue" || (!e.target && running)),
    [echoes, running],
  );
  const transcriptEchoes = useMemo(
    () => echoes.filter((e) => e.target === "transcript"),
    [echoes],
  );

  const archivedSet = useMemo(
    () => new Set(archivedSessionIds),
    [archivedSessionIds],
  );

  /** 会话 → 所属工作区映射（点击会话时更新活跃工作区）。 */
  const workspaceOfSession = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      for (const id of ws.sessionIds) map.set(id, ws.workspaceId);
    }
    return map;
  }, [workspaces]);

  const sidebar = useSessionSidebar(
    sessions,
    workspaces,
    archivedSet,
    currentId ? workspaceOfSession.get(currentId) ?? null : null,
    pinnedSessionIds,
  );

  const actions = useSessionActions({
    sessions,
    workspaces,
    archivedSet,
    currentId,
    activeWorkspaceId,
    workspaceOfSession,
    refreshSessions,
    setError,
    setSessions,
    setWorkspaces,
    setArchivedSessionIds,
    setUnreadFinishedSessionIds,
    setCurrentId,
    setActiveWorkspaceId,
    setSettingsOpen,
    onWorkspaceSessionCreated: sidebar.expandWorkspace,
    onWorkspaceDeleted: sidebar.forgetCollapsedWorkspace,
  });
  const {
    openSession,
    createSessionIn,
    handleNewSession,
    handleAddWorkspace,
    handleWorkspaceRename,
    handleWorkspaceDelete,
    handleWorkspaceReorder,
    handleSessionRename,
    handleSessionArchive,
    handleSessionFork,
    handleSessionUnarchive,
    handleRestoreAndOpenSession,
    handleWorkspaceChipPick,
  } = actions;

  /** 当前会话和待处理项归属共用同一份会话索引。 */
  const sessionById = useMemo(
    () => new Map<string, SessionSummary>(sessions.map((s) => [s.sessionId, s])),
    [sessions],
  );
  const currentSession = currentId ? sessionById.get(currentId) ?? null : null;

  const {
    modelCatalog,
    refreshModelCatalog,
    emptySelection,
    setEmptySelection,
    currentModelSelection,
    currentPermission,
    handleModelPick,
    handleEffortPick,
    handlePermissionPick,
  } = useModelSelection({ currentSession, currentId, refreshSessions, setError });

  // 初始化：刷新会话列表；无活跃工作区时默认取第一个
  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  // 给 body 添加标记类（控制标题栏样式对齐等）
  useEffect(() => {
    document.body.classList.add("native-ui-active");
    return () => {
      document.body.classList.remove("native-ui-active");
    };
  }, []);

  const hasInitializedWorkspaceRef = useRef(false);
  useEffect(() => {
    if (hasInitializedWorkspaceRef.current) return;
    if (workspaces.length > 0) {
      hasInitializedWorkspaceRef.current = true;
      setActiveWorkspaceId(workspaces[0].workspaceId);
    }
  }, [workspaces]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.workspaceId === activeWorkspaceId),
    [workspaces, activeWorkspaceId],
  );

  useEffect(() => {
    qingwu.setActiveWorkspacePath?.(activeWorkspace?.path ?? null);
  }, [activeWorkspace, qingwu]);

  // 切会话恢复该会话的面板展开态（每会话独立，存储由面板模块管理）
  useEffect(() => {
    setPanelOpen(loadPanelLayout(currentId).expanded);
  }, [currentId]);

  // 若当前打开的会话在外部被归档，清空选中态回退引导页
  useEffect(() => {
    if (currentId && archivedSet.has(currentId)) {
      setCurrentId(null);
    }
  }, [currentId, archivedSet, setCurrentId]);

  /**
   * 待处理项按归属会话归拢：审批/问答只属于发起它的那个会话，
   * 无归属项兜底显示在当前会话（见 PendingInteraction.groupPendingEntries）。
   */
  const { pendingBySession, orphanPending } = useMemo(
    () => groupPendingEntries(approvals, questions, sessionById),
    [approvals, questions, sessionById],
  );

  /** 侧栏会话行的等待提示：该会话在等什么。 */
  const pendingKindBySession = useMemo(() => {
    const map = new Map<string, PendingKind>();
    for (const [sessionId, list] of pendingBySession) {
      const first = list[0];
      if (first) map.set(sessionId, first.kind);
    }
    return map;
  }, [pendingBySession]);

  /**
   * 当前展示的待处理项：本会话优先级最高的一条；本会话没有时退回兜底项。
   * 同一批还有别的条目时用 `morePending` 提示条数（引擎按顺序等待，处理完接着出现）。
   */
  const currentPending =
    (currentId ? pendingBySession.get(currentId) : undefined) ?? [];
  const shownList = currentPending.length > 0 ? currentPending : orphanPending;
  const shownPending = shownList[0] ?? null;
  const morePending = shownList.length - 1;

  /** 当前会话工作目录（工具卡片相对路径基准）。 */
  const currentCwd = currentSession?.cwd;
  currentCwdRef.current = currentCwd ?? activeWorkspace?.path ?? null;

  /** 会话列表中的投影已由 useEngineStreams 补入当前会话的上下文用量。 */
  const currentProjections = currentSession?.projections?.values;

  /**
   * 当前会话是否处于计划模式（Plan Mode）：
   * 优先使用 DSH 宿主计算的 plan 投影作为权威源（支持 pending 意图计算与即时退出生效）；
   * 仅在投影不可用时才回退至 eventsRef 历史窗口中的 plan/mode 事件兜底。
   */
  const isPlanMode = useMemo(() => {
    if (!currentId) return false;
    const plan = currentProjections?.plan;
    if (plan) {
      return Boolean(plan.pending ? !plan.active : plan.active);
    }
    for (let i = eventsRef.current.length - 1; i >= 0; i--) {
      const ev = eventsRef.current[i];
      if (ev.type === "plan/mode") {
        const active = (ev.data as { active?: boolean } | null)?.active;
        if (typeof active === "boolean") return active;
      }
    }
    return false;
  }, [currentId, currentProjections, items, eventsRef]);

  const handleExitPlanMode = useCallback(async () => {
    if (!currentId) return;
    try {
      const res = await rpc(Endpoints.commandsExecute, {
        agentId: currentId,
        line: "/plan off",
        submittedAttachments: [],
      });
      if (res?.result?.kind === "error") {
        setError(res.result.text);
      }
      await refreshSessions();
    } catch (err) {
      setError(toErrMsg(err));
    }
  }, [currentId, refreshSessions, setError]);

  /** 当前会话标题（聊天标题栏展示）。 */
  const currentTitle = useMemo(
    () => currentSession ? sessionTitle(currentSession, t("sidebar.untitled")) : "",
    [currentSession, t],
  );

  /** 当前会话所属项目（标题面包屑的项目段，也是项目段点击新建会话的目标）。 */
  const currentWorkspace = useMemo(() => {
    const workspaceId = currentId
      ? workspaceOfSession.get(currentId) ?? null
      : null;
    return workspaceId
      ? workspaces.find((w) => w.workspaceId === workspaceId) ?? null
      : null;
  }, [currentId, workspaceOfSession, workspaces]);

  /**
   * 是否渲染新会话引导页（居中问候 + 居中输入框）：
   * - 尚未选中任何会话（应用启动时）；或
   * - 选中的是刚建出的空白会话，且尚无任何消息、未在运行。
   * 「新会话」立即在宿主建出空白会话，若只按 !currentId 判定，用户会看到一个
   * 没有问候语、正文全空的会话页；其他产品在发出第一条消息前都停留在引导页。
   */
  const showGreeting = useMemo(
    () =>
      !currentId ||
      (currentSession?.blank === true && items.length === 0 && !running),
    [currentId, currentSession, items, running],
  );

  // 会话页内查找（Ctrl+F）：仅在已展示的会话消息区内查找与高亮
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const findRangesRef = useRef<Range[]>([]);
  const findReturnFocusRef = useRef<HTMLElement | null>(null);
  const findFocusRafRef = useRef<number | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatchesCount, setFindMatchesCount] = useState(0);
  const [findActiveIndex, setFindActiveIndex] = useState(-1);
  const findOpenRef = useRef(findOpen);
  findOpenRef.current = findOpen;
  const findActiveIndexRef = useRef(findActiveIndex);
  findActiveIndexRef.current = findActiveIndex;

  const canFindInChat = !scheduleOpen && !settingsOpen && !showGreeting;
  const canFindInChatRef = useRef(canFindInChat);
  canFindInChatRef.current = canFindInChat;

  const closeFind = useCallback(
    (options?: { restoreFocus?: boolean }) => {
      if (findFocusRafRef.current !== null) {
        cancelAnimationFrame(findFocusRafRef.current);
        findFocusRafRef.current = null;
      }
      const savedFocus = findReturnFocusRef.current;
      findReturnFocusRef.current = null;
      findRangesRef.current = [];
      findActiveIndexRef.current = -1;
      setFindMatchesCount(0);
      setFindActiveIndex(-1);
      clearFindHighlights();
      setFindOpen(false);
      syncStickBottom();
      if (options?.restoreFocus) {
        const active =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        restoreFindReturnFocus(savedFocus, active);
      }
    },
    [syncStickBottom],
  );

  const handleCloseFindExplicit = useCallback(() => {
    closeFind({ restoreFocus: true });
  }, [closeFind]);

  const openFind = useCallback(() => {
    if (!canFindInChatRef.current) return;
    const active =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    findReturnFocusRef.current = captureFindReturnFocus(
      active,
      findReturnFocusRef.current,
    );
    const inputEl = findInputRef.current;
    if (!findOpenRef.current || document.activeElement !== inputEl) {
      const sel = window.getSelection();
      const root = messagesContentRef.current;
      if (
        sel &&
        root &&
        sel.anchorNode &&
        sel.focusNode &&
        root.contains(sel.anchorNode) &&
        root.contains(sel.focusNode)
      ) {
        const seed = extractSeedSelection(sel.toString());
        if (seed) {
          setFindQuery(seed);
        }
      }
    }
    setFindOpen(true);
    if (findFocusRafRef.current !== null) {
      cancelAnimationFrame(findFocusRafRef.current);
    }
    findFocusRafRef.current = requestAnimationFrame(() => {
      findFocusRafRef.current = null;
      if (!findOpenRef.current) return;
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const jumpToFindMatch = useCallback(
    (delta: 1 | -1) => {
      const ranges = findRangesRef.current;
      if (ranges.length === 0) return;
      const nextIdx = stepMatchIndex(
        findActiveIndexRef.current,
        ranges.length,
        delta,
      );
      findActiveIndexRef.current = nextIdx;
      setFindActiveIndex(nextIdx);
      applyFindHighlights(ranges, nextIdx);
      const container = scroll.scrollRef.current;
      const target = ranges[nextIdx];
      if (container && target) {
        detachFromBottom();
        scrollMatchIntoView(container, target);
        syncStickBottom();
      }
    },
    [detachFromBottom, syncStickBottom, scroll.scrollRef],
  );

  const handleFindNext = useCallback(() => jumpToFindMatch(1), [jumpToFindMatch]);
  const handleFindPrev = useCallback(() => jumpToFindMatch(-1), [jumpToFindMatch]);

  // 切换会话时关闭并清空查询词；离开会话视图时关闭查找条并清除高亮
  useEffect(() => {
    closeFind();
    setFindQuery("");
  }, [currentId, closeFind]);

  useEffect(() => {
    if (!canFindInChat) {
      closeFind();
    }
  }, [canFindInChat, closeFind]);

  // 查询词变化或打开查找条时执行匹配、高亮并定位首条结果
  useEffect(() => {
    if (!findOpen || !findQuery) {
      findRangesRef.current = [];
      findActiveIndexRef.current = -1;
      setFindMatchesCount(0);
      setFindActiveIndex(-1);
      clearFindHighlights();
      return;
    }
    const root = messagesContentRef.current;
    if (!root) return;
    const ranges = collectMatchesInDom(root, findQuery);
    findRangesRef.current = ranges;
    setFindMatchesCount(ranges.length);
    const nextIdx = ranges.length > 0 ? 0 : -1;
    findActiveIndexRef.current = nextIdx;
    setFindActiveIndex(nextIdx);
    applyFindHighlights(ranges, nextIdx);
    if (nextIdx >= 0 && scroll.scrollRef.current) {
      detachFromBottom();
      scrollMatchIntoView(scroll.scrollRef.current, ranges[nextIdx]);
      syncStickBottom();
    }
  }, [findOpen, findQuery, detachFromBottom, syncStickBottom, scroll.scrollRef]);

  // 流式输出、展开折叠过程或加载更早历史时节流刷新计数与高亮（最多 120ms），不强行滚动视口
  useEffect(() => {
    if (!findOpen || !findQuery) return;
    const root = messagesContentRef.current;
    if (!root) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const curRoot = messagesContentRef.current;
        if (!curRoot || !findOpenRef.current) return;
        const prevIdx = findActiveIndexRef.current;
        const prevRange =
          prevIdx >= 0 ? (findRangesRef.current[prevIdx] ?? null) : null;
        const ranges = collectMatchesInDom(curRoot, findQuery);
        findRangesRef.current = ranges;
        setFindMatchesCount(ranges.length);
        const nextIdx = resolveActiveMatchIndex(ranges, prevRange, prevIdx);
        findActiveIndexRef.current = nextIdx;
        setFindActiveIndex(nextIdx);
        applyFindHighlights(ranges, nextIdx);
      }, 120);
    });
    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      if (timer !== null) clearTimeout(timer);
    };
  }, [findOpen, findQuery]);

  useEffect(
    () => () => {
      if (findFocusRafRef.current !== null) {
        cancelAnimationFrame(findFocusRafRef.current);
        findFocusRafRef.current = null;
      }
      clearFindHighlights();
    },
    [],
  );

  const availableCommands = useMemo(() => {
    return mergeCommands(hostCommands, CLIENT_COMMANDS, skills);
  }, [hostCommands, skills]);

  const handleExecuteCommand = async (
    line: string,
    options?: { preserveInput?: boolean },
  ) => {
    const text = line.trim();
    const parsed = parseSlashLine(text);
    if (!parsed) return;
    const submittedDraft = captureForSubmit(currentId);

    // /export 只读本地会话文件，不需要引擎连接，必须在断线检查之前分流，
    // 否则引擎断线时会话明明能导也会被拦下。
    if (parsed.name === "export") {
      if (!options?.preserveInput) {
        clearForSubmit(currentId, submittedDraft);
      }
      if (parsed.args) {
        setError(t("chat.commands.exportNoArgs"));
        return;
      }
      const sessionId = currentId;
      if (!sessionId) {
        setError(t("chat.commands.exportNoSession"));
        return;
      }
      const commandId = crypto.randomUUID();
      beginLocalCommand(commandId, "export");
      try {
        const result = await window.qingwu.exportSessionArchive(sessionId);
        if (!result.ok) {
          settleLocalCommand(commandId, { kind: "error", text: result.message });
          return;
        }
        // 导出读的是已经落盘的日志；会话可能还有刚产生、尚未写盘的事件。
        // 引擎没有对外暴露落盘屏障，界面无法保证包含最新消息，因此如实标注
        // 「生成时间」与可能滞后的事实，而不是让用户以为拿到的是完整对话。
        const stamp = new Date().toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        });
        const text = result.oversized
          ? t("chat.commands.exportedOversized", { path: result.filePath })
          : t("chat.commands.exported", {
              path: result.filePath,
              time: stamp,
            });
        settleLocalCommand(commandId, { kind: "success", text });
      } catch (err) {
        settleLocalCommand(commandId, {
          kind: "error",
          text: toErrMsg(err),
        });
      }
      return;
    }

    if (!dshConnected) {
      setError(t("chat.errors.executeDisconnected"));
      return;
    }

    if (parsed.name === "model") {
      if (!options?.preserveInput) {
        clearTextDraft(currentId);
      }
      return;
    }

    let targetSessionId = currentId;
    if (!targetSessionId) {
      try {
        targetSessionId = await createSessionIn(activeWorkspaceId);
      } catch (err) {
        setError(toErrMsg(err));
        return;
      }
    }


    const cmdDesc = hostCommands.find(
      (c) => c.name.toLowerCase() === parsed.name,
    );
    if (draftImages.length > 0 && !cmdDesc?.input?.attachments) {
      setError(t("chat.errors.commandNoAttachments", { name: parsed.name }));
      return;
    }

    try {
      if (!options?.preserveInput) {
        clearForSubmit(currentId, submittedDraft);
      }
      scrollToBottom("auto");
      const canonicalLine = `/${parsed.name}${parsed.args ? ` ${parsed.args}` : ""}`;
      const res = await rpc(Endpoints.commandsExecute, {
        agentId: targetSessionId,
        line: canonicalLine,
        submittedAttachments: [],
      });
      if (res?.result?.kind === "error") {
        setError(res.result.text);
      }
      await refreshSessions();
    } catch (err) {
      setError(toErrMsg(err));
    }
  };

  const handleSend = async (options?: { mode?: "queue" | "steer" }) => {
    const text = input.trim();
    const images = [...draftImages];
    const submittedDraft = captureForSubmit(currentId);
    if (!text && images.length === 0) return;

    // 斜杠命令拦截：仅拦截真正的宿主系统命令与客户端自处理命令，交由宿主执行，绕过模型 Prompt 循环。
    // 技能（Skill）发出的文本以 /<skill-name> 形式作为普通 prompt 提交给模型，触发底层技能调用。
    // 客户端命令（/model、/export）不走引擎，包含 /export 在内的判断必须放在连接检查之前。
    const parsedSlash = parseSlashLine(text);
    const isClientCommand =
      parsedSlash !== null &&
      CLIENT_COMMANDS.some((c) => c.name === parsedSlash.name);
    const isHostOrClientCommand =
      parsedSlash !== null &&
      (isClientCommand ||
        hostCommands.some((c) => c.name.toLowerCase() === parsedSlash.name) ||
        BASELINE_HOST_COMMANDS.some(
          (c) => c.name.toLowerCase() === parsedSlash.name,
        ));

    if (isHostOrClientCommand) {
      void handleExecuteCommand(text);
      return;
    }

    if (!dshConnected) {
      setError(t("chat.errors.sendDisconnected"));
      return;
    }

    let sessionId = currentId;
    if (!sessionId) {
      try {
        sessionId = await createSessionIn(activeWorkspaceId);
      } catch (err) {
        setError(toErrMsg(err));
        return;
      }
      // 空态选定的模型随会话创建写入；失败不阻断发送，回落默认模型
      if (emptySelection) {
        try {
          await rpc(Endpoints.sessionSelectModel, {
            request: { sessionId, ...emptySelection },
          });
        } catch {
          // 保持发送流程继续
        }
        setEmptySelection(null);
      }
    }
    // 发出即清空输入与该会话的草稿桶；失败时再写回（输入框高度由 Composer 按 value 重算）
    const clearedDraft = clearForSubmit(sessionId, submittedDraft);
    // 发送新提示词：强制沉底并重置贴底锁定，无论发送前是否处于历史翻看位置
    scrollToBottom("auto");
    // 乐观更新会话 updatedAt：会话立即浮顶，无需等待引擎事件轮询
    setSessions((prev) =>
      prev.map((s) =>
        s.sessionId === sessionId ? { ...s, updatedAt: Date.now() } : s,
      ),
    );
    const submitMode = options?.mode ?? "queue";
    // 乐观回显：空闲发送入对话流（避免排队卡片闪烁与高度抖动），忙碌发送入排队栏
    const echoTarget = running ? "queue" : "transcript";
    const requestId = crypto.randomUUID();
    pushEcho({
      id: `echo-${requestId}`,
      rpcId: requestId,
      placement: submitMode === "steer" ? "next-step" : "next-turn",
      text,
      images: images.map((img) => ({
        id: img.id,
        url: img.previewUrl,
      })),
      pending: true,
      target: echoTarget,
    });
    try {
      const content: PromptContentPart[] = [];
      for (const img of images) {
        const base64 =
          img.base64 ||
          (await fileToBase64(img.file).catch(() => {
            throw new Error(t("composer.imageReadFailed"));
          }));
        content.push({
          type: "image",
          mediaType: img.mediaType,
          data: base64,
          ...(img.name ? { name: img.name } : {}),
        });
      }
      if (text) {
        content.push({ type: "text", text });
      }

      await rpc(Endpoints.sessionPrompt, {
        request: {
          requestId,
          sessionId,
          mode: submitMode,
          content,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      });
    } catch (err) {
      setError(toErrMsg(err));
      restoreAfterFailure(clearedDraft, text, images);
      removeEchoByRpcId(requestId);
    }
  };

  /** 批量插话发送全部排队消息（对齐官方 Cmd/Ctrl+Enter 在空草稿时的快捷手势）。 */
  const handleSteerQueue = async () => {
    if (!currentId || !running || queue.length === 0) return;
    scrollToBottom("auto");
    for (const item of queue) {
      if (item.pending) continue;
      try {
        await rpc(Endpoints.sessionUpdateQueue, {
          request: {
            sessionId: currentId,
            itemId: item.id,
            action: { kind: "steer" },
          },
        });
      } catch (err) {
        const msg = toErrMsg(err);
        if (
          msg.includes("steer-unavailable") ||
          msg.includes("queue-item-not-found")
        ) {
          break;
        }
        setError(msg);
        break;
      }
    }
  };

  /** 队列条目变更（编辑／删除／插话）：成功后由 agent/inbox/spliced 回推队列。 */
  const handleQueueAction = async (item: QueuedItem, action: QueueAction) => {
    if (!currentId || item.pending) return;
    setQueueBusyId(item.id);
    try {
      await rpc(Endpoints.sessionUpdateQueue, {
        request: { sessionId: currentId, itemId: item.id, action },
      });
    } catch (err) {
      setError(toErrMsg(err));
    } finally {
      setQueueBusyId(null);
    }
  };

  const handleApproval = async (
    approval: PendingApproval,
    outcome: "allowed-once" | "rejected",
  ) => {
    scrollToBottom("auto");
    const clientId = approval.clientId || currentEventsClientId() || "";
    if (!clientId) {
      setError(t("chat.errors.eventStreamNotReady"));
      return;
    }
    const result = await qingwu.dshEventResult(clientId, approval.eventId, {
      kind: "result",
      value: outcome,
    });
    if (!result.ok) {
      setError(t("chat.errors.approvalSubmitFailed", { message: result.error.message }));
      return;
    }
    setApprovals((prev) => prev.filter((a) => a.eventId !== approval.eventId));
  };

  /**
   * 回答一个提问请求：一次提交该请求下所有题目的答案（引擎按题回填，缺题会变成不完整回答）。
   * 回执用的 clientId 优先取请求携带值，为空时回落到当前事件流（重连竞态下可能尚未写入）。
   */
  const handleQuestionAnswer = async (
    question: PendingQuestion,
    answers: UserQuestionAnswer[],
  ): Promise<boolean> => {
    scrollToBottom("auto");
    const clientId = question.clientId || currentEventsClientId() || "";
    if (!clientId) {
      setError(t("chat.errors.eventStreamNotReady"));
      return false;
    }
    try {
      const result = await qingwu.dshEventResult(clientId, question.eventId, {
        kind: "result",
        value: { answers },
      });
      if (!result.ok) {
        setError(t("chat.errors.answerSubmitFailed", { message: result.error.message }));
        return false;
      }
      setQuestions((prev) =>
        prev.filter((q) => q.eventId !== question.eventId),
      );
      return true;
    } catch (err) {
      setError(toErrMsg(err));
      return false;
    }
  };

  /**
   * 放弃整个提问等待（ASK_CANCELLED）：宿主按「用户要求自己说」处理，
   * 让编辑器归位，用户可以直接输入想法（plan-review 时模型会留在计划模式等消息）。
   */
  const handleQuestionDismiss = async (
    question: PendingQuestion,
  ): Promise<boolean> => {
    const clientId = question.clientId || currentEventsClientId() || "";
    if (!clientId) {
      setError(t("chat.errors.eventStreamNotReady"));
      return false;
    }
    try {
      const result = await qingwu.dshEventResult(clientId, question.eventId, {
        kind: "rejected",
        error: {
          name: "UserQuestionError",
          message: "the user dismissed the question to speak instead",
          code: "ASK_CANCELLED",
        },
      });
      if (!result.ok) {
        setError(t("chat.errors.dismissFailed", { message: result.error.message }));
        return false;
      }
      setQuestions((prev) =>
        prev.filter((q) => q.eventId !== question.eventId),
      );
      return true;
    } catch (err) {
      setError(toErrMsg(err));
      return false;
    }
  };

  const handleStop = async () => {
    if (!currentId) return;
    try {
      await rpc(Endpoints.sessionCancel, { request: { sessionId: currentId } });
    } catch (err) {
      setError(toErrMsg(err));
    }
  };

  /** 记录上次按下 Escape 的时间戳（连按两次 Esc 中断会话）。 */
  const lastEscTimeRef = useRef(0);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // 呼出/关闭设置面板：Ctrl+, 或 Meta+,（与定时任务页互斥，后渲染页会盖住前者）
      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        setScheduleOpen(false);
        setSettingsOpen((prev) => !prev);
        return;
      }

      // 打开工作区文件页：Ctrl+P（对齐官方 workspace.files 默认键）
      if ((e.ctrlKey || e.metaKey) && (e.key === "p" || e.key === "P")) {
        e.preventDefault();
        panelRef.current?.openFiles();
        return;
      }

      // 在系统终端打开会话工作区：Ctrl+`
      if ((e.ctrlKey || e.metaKey) && e.key === "`") {
        e.preventDefault();
        void qingwu.openTerminal?.(currentCwd ?? activeWorkspace?.path ?? undefined);
        return;
      }

      // 页内查找：Ctrl+F / Cmd+F（仅在会话正文视图生效）
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "f" || e.key === "F")
      ) {
        if (canFindInChat) {
          e.preventDefault();
          openFind();
        }
        return;
      }

      // 连按两次 Esc 中断当前会话（对齐 Codex 等工具的快捷叫停与防误触机制）
      if (e.key === "Escape") {
        // 查找条打开时优先关闭查找条，不误触双按 Esc 停止生成
        if (findOpen) {
          e.preventDefault();
          closeFind({ restoreFocus: true });
          lastEscTimeRef.current = 0;
          return;
        }
        // 若事件已被内层浮层或弹层消费（如 @ 补全下拉、/ 命令菜单、大图预览或设置页/任务页），重置计数并忽略
        if (e.defaultPrevented || settingsOpen || scheduleOpen || lightboxUrl) {
          lastEscTimeRef.current = 0;
          return;
        }
        // 仅在会话处于运行态时生效
        if (!running || !currentId) {
          lastEscTimeRef.current = 0;
          return;
        }
        const now = Date.now();
        if (now - lastEscTimeRef.current <= 600) {
          // 600ms 内连按第二次 Esc：立即中断会话并重置计时
          lastEscTimeRef.current = 0;
          e.preventDefault();
          void handleStop();
        } else {
          // 第一次按下 Esc：记录当前时间戳
          lastEscTimeRef.current = now;
        }
      }
    };
    // 主进程菜单动作「查找」经 IPC 通知打开页内查找条
    const unsubOpenFind = window.qingwu?.onOpenFind?.(() => {
      openFind();
    });
    // 主进程菜单动作「设置」经 IPC 通知打开设置页
    const unsubOpenSettings = window.qingwu?.onOpenSettings?.(() => {
      setSettingsOpen(true);
      setScheduleOpen(false);
    });
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => {
      unsubOpenFind?.();
      unsubOpenSettings?.();
      window.removeEventListener("keydown", handleGlobalKeyDown);
    };
  }, [settingsOpen, scheduleOpen, lightboxUrl, running, currentId, currentCwd, activeWorkspace, canFindInChat, findOpen, openFind, closeFind]);

  // 主进程点击系统桌面通知经 IPC 调度进入对应会话（退出任务/设置等全屏视图）
  useEffect(() => {
    const unsub = window.qingwu?.onNotificationNavigate?.((targetSessionId) => {
      if (targetSessionId) {
        setScheduleOpen(false);
        setSettingsOpen(false);
        openSession(targetSessionId);
      }
    });
    return () => {
      unsub?.();
    };
  }, [openSession]);

  /** 定时任务视图：侧栏入口切换（再点一次切回会话视图；与设置页互斥）。 */
  const handleOpenScheduleTasks = useCallback(() => {
    setScheduleOpen((prev) => {
      setSettingsOpen(false);
      return !prev;
    });
  }, []);
  /** 任务视图跳回所属会话：已归档会话先恢复再打开，保证能看到投递结果。 */
  const handleScheduleOpenSession = useCallback(
    (sessionId: string) => {
      setScheduleOpen(false);
      if (archivedSet.has(sessionId)) {
        void handleRestoreAndOpenSession(sessionId);
      } else {
        openSession(sessionId);
      }
    },
    [archivedSet, openSession, handleRestoreAndOpenSession],
  );
  /** 侧栏会话选择类动作统一退出任务视图（主内容区切回会话）。 */
  const openSessionExitTasks = useCallback(
    (sessionId: string) => {
      setScheduleOpen(false);
      openSession(sessionId);
    },
    [openSession],
  );
  const createSessionExitTasks = useCallback(
    async (workspaceId: string) => {
      setScheduleOpen(false);
      return createSessionIn(workspaceId);
    },
    [createSessionIn],
  );
  /** 标题面包屑的项目段：在该项目下新建会话并切过去，失败照常上报。 */
  const openNewSessionInProject = useCallback(() => {
    if (!currentWorkspace) return;
    void createSessionExitTasks(currentWorkspace.workspaceId).catch((err) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  }, [currentWorkspace, createSessionExitTasks, setError]);
  const newSessionExitTasks = useCallback(async () => {
    setScheduleOpen(false);
    return handleNewSession();
  }, [handleNewSession]);
  // 任务视图卸载了消息容器：切回时按会话切换同款机制沉底到最新消息，
  // 避免 DOM 重建后停留在历史顶部且「回到底部」按钮不出现
  useEffect(() => {
    if (!scheduleOpen) resetForSessionSwitch();
  }, [scheduleOpen, resetForSessionSwitch]);
  /** 空态引导：新开会话并预填示例指令（定时任务由 AI 在会话内创建）。 */
  const handleScheduleCreateInChat = useCallback(async () => {
    setScheduleOpen(false);
    const sessionId = await handleNewSession();
    if (sessionId) {
      prefillForSession(sessionId, t("schedule.empty.examplePrompt"));
      textareaRef.current?.focus();
    }
  }, [handleNewSession, prefillForSession, t]);

  /** 查询当前会话或活跃工作区关联的文件/目录引用候选。 */
  const handleQueryFileReferences = useCallback(
    async (
      query: string,
      signal: AbortSignal,
    ): Promise<FileReferenceCandidate[]> => {
      let agentSessionId = currentId;
      if (!agentSessionId) {
        // 空白页：如果已有会话列表，借用一个有效会话查候选；若无会话，先建一个轻量会话
        const allSessions = sessions;
        if (allSessions.length > 0) {
          agentSessionId = allSessions[0].sessionId;
        } else {
          return [];
        }
      }

      try {
        const result = await rpc(
          Endpoints.fileReferencesList,
          { agentId: agentSessionId, query },
        );
        if (signal.aborted) return [];
        return Array.isArray(result) ? result : [];
      } catch (err) {
        console.warn("拉取文件引用失败:", err);
        return [];
      }
    },
    [currentId, sessions],
  );

  const chipWorkspaceId = currentId
    ? (workspaceOfSession.get(currentId) ?? null)
    : activeWorkspaceId;

  // 面板收起时按钮常驻（含会话引导页；面板展开后由面板右上角的收起控件接管）
  const panelToggleButton = !panelOpen ? (
    <button
      className="native-icon-btn"
      onClick={() => setPanelOpen(true)}
      title={t("chat.panel.open")}
      aria-label={t("chat.panel.open")}
    >
      <PanelRightIcon />
    </button>
  ) : null;

  return (
    <div className={`native-app${!sidebarCollapsed ? " has-sidebar" : ""}`}>
      <SessionSidebar
        state={sidebar}
        sidebarPanel={sidebarPanel}
        collapsed={sidebarCollapsed}
        currentId={currentId}
        pendingKindBySession={pendingKindBySession}
        unreadFinishedSessionIds={unreadFinishedSessionIds}
        openSession={openSessionExitTasks}
        createSessionIn={createSessionExitTasks}
        handleNewSession={newSessionExitTasks}
        handleAddWorkspace={handleAddWorkspace}
        handleWorkspaceRename={handleWorkspaceRename}
        handleWorkspaceDelete={handleWorkspaceDelete}
        handleWorkspaceReorder={handleWorkspaceReorder}
        handleSessionRename={handleSessionRename}
        handleSessionArchive={handleSessionArchive}
        toggleSessionPin={toggleSessionPin}
        setError={setError}
        onOpenSettings={() => {
          setSettingsOpen(true);
          setScheduleOpen(false);
        }}
        onOpenScheduleTasks={handleOpenScheduleTasks}
        scheduleTasksOpen={scheduleOpen}
      />

      <main
        className={`native-chat${chatWidthClass(chatWidth)}`}
        onDragOver={handleChatDragOver}
        onDrop={handleChatDrop}
      >
        {!dshConnected && (
          <ConnectionBanner
            reconnecting={reconnecting}
            onReconnect={() => void handleManualReconnect()}
          />
        )}
        {scheduleOpen ? (
          <ScheduleTasksPage
            onExit={() => setScheduleOpen(false)}
            dshConnected={dshConnected}
            sessions={sessions}
            onOpenSession={handleScheduleOpenSession}
            onCreateInChat={() => void handleScheduleCreateInChat()}
          />
        ) : showGreeting ? (
          <>
            <div className="native-chat-header">
              {/* 侧栏开关已上移标题栏菜单栏；左端留空占位，右端面板按钮才有落点 */}
              <div className="native-chat-header-left" />
              <div className="native-chat-header-right">
                <JobListPopover sessionId={currentId} />
                {panelToggleButton}
              </div>
            </div>
            <div className="native-empty">
              <div className="native-empty-title">{t("chat.composer.placeholder")}</div>
              <div className="native-composer-stack">
                <ChatComposer
                  menuPlacement="bottom"
                  input={input}
                  onInputChange={handleInputChange}
                  onSend={(opts) => void handleSend(opts)}
                  running={false}
                  onStop={() => void handleStop()}
                  textareaRef={textareaRef}
                  draftImages={draftImages}
                  onRemoveDraftImage={handleRemoveDraftImage}
                  onAddImages={handleAddImages}
                  onAddFiles={handleAddFiles}
                  onPaste={handleComposerPaste}
                  onPreviewImage={handlePreviewImage}
                  commands={availableCommands}
                  onExecuteCommand={(line) => void handleExecuteCommand(line)}
                  onClientCommand={(name, options) =>
                    void handleExecuteCommand(`/${name}`, options)
                  }
                  onQueryFileReferences={handleQueryFileReferences}
                  contextPressure={currentProjections?.contextPressure}
                  contextBreakdown={currentProjections?.contextBreakdown}
                  catalog={modelCatalog}
                  selection={currentModelSelection}
                  permission={currentPermission}
                  permissionHint={currentId ? undefined : t("chat.composer.newSessionPermissionHint")}
                  isPlanMode={isPlanMode}
                  onExitPlanMode={() => void handleExitPlanMode()}
                  onModelPick={handleModelPick}
                  onEffortPick={handleEffortPick}
                  onPermissionPick={handlePermissionPick}
                />
                <WorkspaceChip
                  workspaces={workspaces}
                  currentId={chipWorkspaceId}
                  fallbackLabel={t("chat.workspace.select")}
                  onPick={handleWorkspaceChipPick}
                  onAdd={() => void handleAddWorkspace()}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="native-chat-header">
              <div className="native-chat-header-left">
                {currentId && (
                  <ChatTitle
                    key={currentId}
                    projectTitle={currentWorkspace?.title ?? null}
                    title={currentTitle}
                    onNewSessionInProject={
                      currentWorkspace ? openNewSessionInProject : undefined
                    }
                    onRename={(title) =>
                      void handleSessionRename(currentId, title)
                    }
                  />
                )}
              </div>
              <div className="native-chat-header-right">
                <JobListPopover sessionId={currentId} />
                {panelToggleButton}
              </div>
            </div>
            <div className="native-messages-wrap">
              <ChatFindBar
                open={findOpen}
                query={findQuery}
                totalMatches={findMatchesCount}
                activeIndex={findActiveIndex}
                inputRef={findInputRef}
                onQueryChange={setFindQuery}
                onNext={handleFindNext}
                onPrev={handleFindPrev}
                onClose={handleCloseFindExplicit}
              />
              <div
                className="native-messages"
                ref={scroll.scrollRef}
                onScroll={scroll.handleScroll}
                onWheel={scroll.handleWheel}
              >
                <div className="native-messages-inner" ref={messagesContentRef}>
                  {loadingHistory && (
                    <div className="native-hint">{t("chat.history.loading")}</div>
                  )}
                  {historyHasMore && !loadingHistory && (
                    <button
                      type="button"
                      className="native-load-older"
                      disabled={loadingOlderHistory}
                      onClick={() => void loadOlderHistory()}
                    >
                      {loadingOlderHistory
                        ? t("chat.history.loadingMore")
                        : t("chat.history.loadEarlier")}
                    </button>
                  )}
                  {items.map((view, index) => (
                    <TurnItems
                      key={view.turn}
                      view={view}
                      cwd={currentCwd}
                      sessionId={currentId}
                      transcriptView={transcriptView}
                      alwaysShowActions={index === items.length - 1}
                      onPreviewImage={handlePreviewImage}
                      onFork={
                        currentId && !running
                          ? (atSeq) => handleSessionFork(currentId, atSeq)
                          : undefined
                      }
                      deliverables={view.deliverables}
                      onOpenFile={openFileInPanel}
                    />
                  ))}
                  {transcriptEchoes.map((echo) => (
                    <div key={echo.id} className="native-msg user">
                      <div className="native-msg-user-wrap">
                        {echo.images && echo.images.length > 0 && (
                          <div className="native-msg-images">
                            {echo.images.map((img, idx) => (
                              <MessageImageView
                                key={img.id || img.attachment?.attachmentId || idx}
                                image={img}
                                sessionId={currentId}
                                onPreview={handlePreviewImage}
                              />
                            ))}
                          </div>
                        )}
                        {echo.text && (
                          <UserMessageBody
                            text={echo.text}
                            onOpenFile={openFileInPanel}
                          />
                        )}
                      </div>
                    </div>
                  ))}
                  {liveReasoning && !draft && (
                    // 仅有思考未出正文的流式过程：直接渲染独立思考行，不包裹助手答复气泡外壳，
                    // 与 TurnItems 落库后的独立思考行保持完全一致的 DOM 结构与尺寸，避免收束时高度跳变
                    <ReasoningRow
                      text={liveReasoning}
                      running={reasoningActive}
                      initialOpen={transcriptView === "verbose" || transcriptView === "detailed"}
                      hidePreview={transcriptView === "compact"}
                    />
                  )}
                  {draft && (
                    // 已有正文时合成助手消息：思考折叠行在上、正文在下，与回合结束后的落库布局一致
                    <div className="native-msg assistant">
                      {liveReasoning && (
                        <ReasoningRow
                          text={liveReasoning}
                          running={reasoningActive}
                          initialOpen={transcriptView === "verbose" || transcriptView === "detailed"}
                          hidePreview={transcriptView === "compact"}
                        />
                      )}
                      <div className="native-msg-body">
                        <Markdown
                          text={draft}
                          cwd={currentCwd}
                          onPreviewImage={handlePreviewImage}
                          onOpenFile={openFileInPanel}
                        />
                      </div>
                    </div>
                  )}
                  {running && (
                    // 运行状态行跟在在飞内容之后、属消息流的一部分，
                    // 随内容一起滚动（对齐官方 webui：不钉在输入框上方）
                    <RunningStrip startedAt={turnStartedAt} />
                  )}
                </div>
              </div>

              {scroll.showScrollToBottom && (
                <button
                  type="button"
                  className={`native-scroll-to-bottom${
                    running || liveReasoning || draft
                      ? " is-generating"
                      : ""
                  }`}
                  onClick={() => scrollToBottom("smooth")}
                  title={
                    running || liveReasoning || draft
                      ? t("chat.scroll.toBottomGenerating")
                      : t("chat.scroll.toBottom")
                  }
                  aria-label={t("chat.scroll.toBottom")}
                >
                  <ChevronDownIcon />
                  {(running || liveReasoning || draft) && (
                    <span className="native-scroll-to-bottom-dot" />
                  )}
                </button>
              )}
            </div>

            {/* 授权/问答等待期间顶替输入框（对齐各 harness 客户端：决策弹层占输入框的槽位） */}
            <div className="native-composer">
              <div className="native-composer-stack">
                <TodoPanel todos={todos} />
                <QueueStrip
                  items={[...queue, ...queueEchoes]}
                  running={running}
                  busyId={queueBusyId}
                  sessionId={currentId}
                  onAction={(item, action) =>
                    void handleQueueAction(item, action)
                  }
                />
                {shownPending ? (
                  <PendingInteraction
                    entry={shownPending}
                    morePending={morePending}
                    onApproval={handleApproval}
                    onQuestionAnswer={handleQuestionAnswer}
                    onQuestionDismiss={handleQuestionDismiss}
                  />
                ) : (
                  <ChatComposer
                    menuPlacement="top"
                    input={input}
                    onInputChange={handleInputChange}
                    onSend={(opts) => void handleSend(opts)}
                    canSteerQueue={running && queue.length > 0}
                    onSteerQueue={() => void handleSteerQueue()}
                    running={running}
                    onStop={() => void handleStop()}
                    textareaRef={textareaRef}
                    draftImages={draftImages}
                    onRemoveDraftImage={handleRemoveDraftImage}
                    onAddImages={handleAddImages}
                    onAddFiles={handleAddFiles}
                    onPaste={handleComposerPaste}
                    onPreviewImage={handlePreviewImage}
                    commands={availableCommands}
                    onExecuteCommand={(line) => void handleExecuteCommand(line)}
                    onClientCommand={(name, options) =>
                      void handleExecuteCommand(`/${name}`, options)
                    }
                    onQueryFileReferences={handleQueryFileReferences}
                    contextPressure={currentProjections?.contextPressure}
                    contextBreakdown={currentProjections?.contextBreakdown}
                    catalog={modelCatalog}
                    selection={currentModelSelection}
                    permission={currentPermission}
                    isPlanMode={isPlanMode}
                    onExitPlanMode={() => void handleExitPlanMode()}
                    onModelPick={handleModelPick}
                    onEffortPick={handleEffortPick}
                    onPermissionPick={handlePermissionPick}
                  />
                )}
              </div>
            </div>
          </>
        )}
        {error && (
          <div className="native-error" onClick={() => setError(null)}>
            {error}
            {t("chat.errors.clickToClose")}
          </div>
        )}
      </main>

      {lightboxUrl && (
        <LightboxModal src={lightboxUrl} onClose={handleCloseLightbox} />
      )}

      <RightPanel
        ref={panelRef}
        sessionId={currentId}
        cwd={currentCwd ?? activeWorkspace?.path ?? null}
        open={panelOpen}
        onOpenChange={setPanelOpen}
        onPreviewImage={handlePreviewImage}
      />

      {settingsOpen && (
        <SettingsPage
          onBack={() => setSettingsOpen(false)}
          sidebarPanel={sidebarPanel}
          modelCatalog={modelCatalog}
          onRefreshCatalog={() => void refreshModelCatalog()}
          dshConnected={dshConnected}
          reconnecting={reconnecting}
          onReconnect={() => void handleManualReconnect()}
          sessions={sessions}
          workspaces={workspaces}
          archivedSessionIds={archivedSessionIds}
          onUnarchiveSession={handleSessionUnarchive}
          onOpenSession={handleRestoreAndOpenSession}
        />
      )}
    </div>
  );
}
