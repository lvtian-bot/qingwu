import type { RemoteEventResult } from "@deepseek-ai/dsh-api-gateway/stream-protocol";
import type { RemoteArgs, RpcEndpoint, RpcValue, StreamEndpoint } from "./dsh-remote";
import type { UiLanguage } from "./i18n-core";
import type { MenuName, MenuStateContext } from "./menu-data";

export type UpdateStatus =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'latest'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  message?: string;
}

/** 聊天区内容列宽档位：narrow 紧凑（默认）、medium 适中、wide 宽敞。 */
export type ChatWidth = 'narrow' | 'medium' | 'wide';

/** 工作步骤展示档位：standard 标准（默认）、compact 简洁、detailed 详细、verbose 完全展开。对齐 DSH 官方 ui-chat.transcriptView 规范。 */
export type TranscriptViewMode = 'standard' | 'compact' | 'detailed' | 'verbose';

export const TRANSCRIPT_VIEW_MODES: readonly TranscriptViewMode[] = [
  'standard',
  'compact',
  'detailed',
  'verbose',
];

export const CHAT_WIDTHS: readonly ChatWidth[] = ['narrow', 'medium', 'wide'];

/** 主题模式：auto 跟随系统、light 浅色模式、dark 深色模式。 */
export type ThemeMode = 'auto' | 'light' | 'dark';
export const THEME_MODES: readonly ThemeMode[] = ['auto', 'light', 'dark'];

/** 青梧应用级配置（存储于 dsh profile 目录 app-settings.json，与引擎配置同住 ~/.dsh）。 */
export interface AppSettings {
  /** 窗口关闭行为：true 为最小化到托盘，false 为直接退出。 */
  closeToTray: boolean;
  /**
   * 工作步骤展示模式（对齐 DSH 官方 ui-chat.transcriptView 规范，默认 standard 标准模式）。
   * standard：收起过程摘要（推荐）；compact：简洁模式；detailed：详细模式；verbose：完全展开。
   */
  transcriptView?: TranscriptViewMode;
  /** @deprecated 历史布尔字段，已被 transcriptView 替代，保留用于旧配置读取兼容 */
  collapseProcess?: boolean;
  /** 聊天区内容列宽档位（默认 narrow 紧凑）。 */
  chatWidth?: ChatWidth;
  /** 任务执行结束时是否发送桌面通知（默认 true：开启）。 */
  notifyOnTaskFinished?: boolean;
  /** 智能体等待确认/审批/提问时是否发送桌面通知（默认 true：开启）。 */
  notifyOnPending?: boolean;
  /** 通知时是否播放系统提示音（默认 true：开启）。 */
  notifySound?: boolean;
  /** 界面语言（默认 auto：跟随系统，zh 开头为简体中文，其余英文）。 */
  uiLanguage?: UiLanguage;
  /** 外观主题（默认 auto：跟随系统）。 */
  theme?: ThemeMode;
}

/** dsh RPC 业务错误（对齐 typert RemoteError 的线上形态）。 */
export interface DshRpcError {
  code: string;
  message: string;
  details?: unknown;
}

/** dsh RPC 结果（对齐 typert RemoteResult）。 */
export type DshRpcResult<T> = { ok: true; value: T } | { ok: false; error: DshRpcError };

/** 引擎逻辑流下行项：remote.mux 复用流的 item 值，按 endpoint 判别帧协议。 */
export interface DshStreamItem {
  streamId: string;
  endpoint: string;
  value: unknown;
}

/** 渲染层未捕获错误的原始结构；主进程负责裁剪和脱敏后落盘。 */
export interface RendererErrorReport {
  kind: "react-render" | "window-error" | "unhandled-rejection";
  message: string;
  stack?: string;
  componentStack?: string;
  source?: string;
  line?: number;
  column?: number;
}

/** 技能列表条目：与技能文件 frontmatter 的 name/description/whenToUse 对齐。 */
export interface SkillDisplayInfo {
  /** kebab-case 技能标识（会话内以 /name 引用）。 */
  name: string;
  description: string;
  whenToUse?: string;
}

/** 一个技能文件夹（引擎的一个扫描根）的列表：分别按文件夹展示，不做跨文件夹去重。 */
export interface SkillFolderGroup {
  /** 文件夹绝对路径（悬停提示用）。 */
  path: string;
  /** 显示标签：用户级为主目录缩写形式（如 ~/.agents/skills），项目级为项目内相对目录。 */
  label: string;
  skills: SkillDisplayInfo[];
}

/** 一个项目（工作区）的项目级技能文件夹组。 */
export interface ProjectSkillGroup {
  workspaceId: string;
  title: string;
  path: string;
  /** 该项目的 .dsh/skills 与 .agents/skills，固定返回（无技能时 skills 为空数组）。 */
  folders: SkillFolderGroup[];
}

/** 设置页技能分区的目录视图快照（主进程枚举，不依赖引擎在线）。 */
export interface SkillsSnapshot {
  /** 用户级技能文件夹：~/.agents/skills 与 ~/.dsh/skills，固定返回。 */
  user: SkillFolderGroup[];
  /** 已打开工作区的项目级技能，按工作区列出。 */
  projects: ProjectSkillGroup[];
}

/** 用户级指令文件快照（$DSH_HOME/AGENTS.md 的当前内容与字节占用）。 */
export interface UserInstructionsSnapshot {
  content: string;
  sizeBytes: number;
  maxBytes: number;
}

/**
 * preload 暴露给渲染层的桥接 API。
 * 主进程、preload、渲染层共同以此为准，避免 IPC 契约漂移。
 */
export interface QingwuApi {
  /** 将界面的未捕获错误交给主进程脱敏落盘。 */
  reportRendererError: (report: RendererErrorReport) => void;
  onUpdateState: (listener: (state: UpdateState) => void) => () => void;
  getUpdateState: () => Promise<UpdateState | null>;
  checkForUpdates: () => Promise<UpdateState | null>;
  downloadUpdate: () => Promise<UpdateState | null>;
  installUpdate: () => Promise<boolean>;
  openReleases: () => Promise<void>;
  openUpdateWindow: () => Promise<void>;
  showAbout: () => Promise<void>;
  /** 在主进程透明子窗口中打开自绘菜单弹层（坐标为主窗口内容区相对位置）；viaSwitch 表示悬停/方向键穿梭，原位换内容不重放入场动画。 */
  openMenuPopup: (options: {
    menuName: string;
    x: number;
    y: number;
    viaSwitch?: boolean;
  }) => Promise<void>;
  /** 左右方向键在顶级菜单间穿梭，由标题栏重测目标按钮位置。 */
  switchMenuPopup: (direction: "left" | "right") => Promise<void>;
  closeMenuPopup: () => Promise<void>;
  executeMenuAction: (actionId: string) => Promise<void>;
  menuPopupReady: () => Promise<void>;
  /** 弹层渲染层实测菜单 DOM 宽高回报（带菜单名），主进程据此收紧弹窗并按菜单缓存尺寸供下次打开预置。 */
  resizeMenuPopup: (size: {
    width: number;
    height: number;
    menuName: MenuName;
    sessionId: number;
  }) => Promise<void>;
  onMenuPopupData: (
    listener: (data: {
      menuName: MenuName;
      /** 打开会话号：仅新打开递增，穿梭切换不变；渲染层以此重放入场动画。 */
      sessionId: number;
      context: MenuStateContext;
      maxWidth: number;
      maxHeight: number;
      /** null = 弹层已关闭：渲染层清空内容，保证隐藏窗口不留旧帧。 */
    } | null) => void
  ) => () => void;
  getTitle: () => Promise<string>;
  onTitleChanged: (listener: (title: string) => void) => () => void;
  /** 请求标题栏同步目标菜单高亮并回报其坐标。 */
  onMenuSwitch: (listener: (menuName: MenuName) => void) => () => void;
  /** 菜单关闭：失焦关闭不抢焦点，显式关闭恢复当前界面焦点。 */
  onMenuClosed: (listener: (reason: "blur" | "explicit") => void) => () => void;
  onFullscreenChanged: (listener: (isFullScreen: boolean) => void) => () => void;
  /** 菜单动作「查找」：主进程通知界面打开会话页内查找条。 */
  onOpenFind: (listener: () => void) => () => void;
  /** 菜单动作「设置」：主进程通知界面打开设置页。 */
  onOpenSettings: (listener: () => void) => () => void;

  /** 调用引擎一元 RPC（POST /api/<endpoint>，如 'session/list'），主进程铸造 rpcId 并包信封。 */
  dshCall: <K extends RpcEndpoint>(endpoint: K, payload: RemoteArgs<K>) => Promise<DshRpcResult<RpcValue<K>>>;
  /** 在 remote.mux 上打开一条逻辑流（如 '$events'、'session/follow'），返回 streamId。 */
  dshStreamOpen: <K extends StreamEndpoint>(endpoint: K, payload: RemoteArgs<K>) => Promise<string>;
  /** 取消一条逻辑流。 */
  dshStreamCancel: (streamId: string) => void;
  /** 订阅逻辑流下行项（item/error/end 统一投递），返回取消函数。 */
  onDshStreamItem: (listener: (item: DshStreamItem) => void) => () => void;
  /** 回应 $events 瀑布事件（审批/问答，POST /api/$events/result）；失败以 RemoteResult 形态回传，调用方必须处理。 */
  dshEventResult: (
    clientId: string,
    eventId: string,
    outcome: RemoteEventResult["outcome"]
  ) => Promise<DshRpcResult<unknown>>;

  /** 查询当前引擎通信连接状态。 */
  getDshConnectionStatus: () => Promise<boolean>;
  /** 主动请求重新连接引擎。 */
  reconnectDsh: () => Promise<void>;
  /** 订阅引擎连接状态变化（connected: true 为已连通，false 为断连）。 */
  onDshConnectionChanged: (listener: (connected: boolean) => void) => () => void;

  /** 获取青梧本地应用设置。 */
  getAppSettings: () => Promise<AppSettings>;
  /** 更新青梧本地应用设置。 */
  setAppSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  /** 订阅青梧本地应用设置变更。 */
  onAppSettingsChanged: (listener: (settings: AppSettings) => void) => () => void;
  /** 在文件管理器中打开青梧专属 Profile 配置目录（~/.dsh/profiles/qingwu）。 */
  openProfileFolder: () => Promise<string>;
  /** 兼容别名：在文件管理器中打开青梧配置目录。 */
  openUserDataFolder: () => Promise<string>;

  /** 在外部终端中打开指定路径（若未传则打开当前活跃工作区）。 */
  openTerminal: (targetPath?: string) => Promise<{ success: boolean; error?: string }>;
  /** 在系统文件管理器中打开指定路径（若为文件则用系统默认程序打开）。 */
  openPath: (targetPath: string) => Promise<string>;
  /** 在文件管理器中高亮定位指定文件或目录。 */
  showItemInFolder: (targetPath: string) => Promise<void>;
  /**
   * `/export`：把当前会话（含子会话）的日志打包成 ZIP 存到系统下载目录。
   * 返回落地路径与打包的会话数，失败时带回可直接展示的原因。
   * `oversized` 表示有日志无法解压（超上限或数据损坏）、按原始压缩格式打包（内容未转成纯文本）。
   */
  exportSessionArchive: (sessionId: string) => Promise<
    | {
        ok: true;
        filePath: string;
        sessionCount: number;
        mediaCount: number;
        oversized?: true;
      }
    | { ok: false; message: string }
  >;
  /** 安全读取本地图片并返回 Data URL。限制常见图片扩展名与 20MB 大小。若不存在或超限返回 null。 */
  readLocalImage: (
    targetPath: string,
  ) => Promise<{ dataUrl: string; mimeType: string } | null>;
  /** 将 Office/PDF 渲染为预览页面（Data URL 图片数组与总页数）。 */
  renderDocumentPreview: (
    targetPath: string,
  ) => Promise<{
    success: boolean;
    error?: string;
    pageCount?: number;
    pages?: string[];
  }>;
  /** 通知主进程当前活跃的工作区路径，以便全局菜单与快捷键呼出。 */
  setActiveWorkspacePath: (targetPath: string | null) => void;
  /** 请求发送任务完成等系统桌面通知。 */
  showNotification: (options: {
    title?: string;
    body: string;
    sessionId?: string;
    type?: 'taskFinished' | 'pending';
  }) => Promise<void>;
  /** 监听用户点击桌面通知后跳转到指定会话的事件。 */
  onNotificationNavigate: (listener: (sessionId: string) => void) => () => void;
  /** 获取 Electron 中 File 对象的本地文件绝对路径（兼容 webUtils.getPathForFile）。 */
  getPathForFile: (file: File) => string;
  /** 从系统剪贴板读取复制的本地文件路径列表（例如从 Windows 资源管理器复制的文件或文件夹）。 */
  /** 剪贴板文件条目元数据 */
  readClipboardFilePaths: () => Promise<
    Array<{ path: string; isDirectory: boolean; isImage: boolean }>
  >;

  /** 枚举用户级与各项目技能目录（设置页技能分区视图；主进程直读，不依赖引擎在线）。 */
  listLocalSkills: (workspaces: {
    workspaceId: string;
    title: string;
    path: string;
  }[]) => Promise<SkillsSnapshot>;
  /** 打开用户级技能文件夹（$DSH_AGENTS_HOME/skills，默认 ~/.agents/skills），不存在时先创建。 */
  openSkillsFolder: () => Promise<string>;
  /** 读取用户级指令文件（$DSH_HOME/AGENTS.md）；文件不存在时返回空内容。 */
  getUserInstructions: () => Promise<UserInstructionsSnapshot>;
  /** 保存用户级指令文件并返回保存后的快照；超限或写入失败时抛错。 */
  saveUserInstructions: (content: string) => Promise<UserInstructionsSnapshot>;
}
