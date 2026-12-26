# dsh 运行与连接

## 职责

- `HarnessManager` 从当前应用包解析 dsh CLI，启动本地服务、探测就绪，并在正常退出时清理本次引擎进程树。引擎仅监听 `127.0.0.1`，默认让系统分配端口。主进程等待本次子进程报告带鉴权参数的实际地址，校验主机与端口后再探测就绪，向窗口与通信桥传递同一地址。
- `DshBridge` 代表界面访问 dsh：封装 HTTP RPC、建立一条 WebSocket 并复用多个逻辑流，断线后重连和重开登记的流。preload 暴露受限 IPC，渲染层只经该入口访问引擎。
- dsh 自行保存项目、会话、权限等业务数据。数据根通常在用户目录下的 `.dsh`，但可被 `DSH_HOME` 或引擎配置改变；排障前应核对实际位置，不清空用户数据。

## 主要代码入口

- 引擎进程：`src/main/harness.ts`、`console.ts`、`config.ts`、`app-lifecycle.ts`、`scripts/fetch-node-runtime.cjs`、`before-pack.cjs`。
- 通信与契约：`src/main/dsh-bridge.ts`、`src/shared/dsh-remote.ts`、`dsh-wire.ts`、`types.ts`、`src/preload/index.ts`、`src/renderer/src/native/rpc.ts`、`protocol.ts`。
- 调用和流的消费方：`src/renderer/src/native/useEngineStreams.ts`、`PendingInteraction.tsx`、`NativeApp.tsx`。

[客户端复用边界](客户端复用边界.md)记录各层使用的公开入口、不能等价替换的行为与升级时的判断依据。

## 全局订阅与重连

- 主窗口的 `$events` 和 `workspace/follow` 各保留一条。切换语言只更新取词函数，通知、报错使用新语言，当前会话也不重开。仅移除 IPC 监听会留下主进程登记的流，重连时会全部重开。
- `useEngineStreams` 先监听再打开，按端点和流号接收。打开回执前暂存首帧，断线清空暂存。卸载时取消已打开的流，迟到的打开回执补取消。整页重载可能跳过卸载清理，`DshBridge` 再次打开同一全局端点时先取消旧流。文件等有参数的订阅允许并存。
- 重连沿用逻辑流号，主进程忽略旧 WebSocket 的迟到消息和关闭事件。每次 `$events` 就绪都可能得到新的 `clientId`，断线或事件流结束时清空。审批、回答和放弃提问提交时读取当前标识，卡片不保存旧标识。引擎重发待处理请求时，按 `eventId` 在发通知前去重，保留原卡片。提交成功或收到取消帧后移除待处理项及对应去重记录。

使用随包 dsh 网关、实际订阅代码和通信桥，模拟界面调度、IPC 与 WebSocket。中英文切换四次后，修复前两类流各有五条，每条审批或问答触发五次后台通知请求，修复后各有一条，每个请求只提醒一次。重连重发不再提醒，审批和回答均能提交。通知次数统计到界面调用边界，未测 Windows 实际弹窗。

## 不可忽略的技术约束

- **应用默认配置层**：`@qingwu/dsh-profile` 是随包的原生配置 bundle，在 `@deepseek-ai/dsh-base` 之后、后续 bundle 和用户补丁之前组合。启动前以 `dsh-atomic-write` 的锁和原子替换补充 profile 清单中的 bundle；用户 `cordis.patch.yml` 不读取、不改写，模型或权限补丁不会阻止搜索默认值升级，明确的搜索配置仍按 dsh 层级覆盖。清单初始化失败则终止本次启动；异步初始化期间收到退出请求不得再启动子进程。本地配置包通过 npm `install-links=true` 安装为普通依赖目录，以便随安装包保留。
- **RPC 信封**：一元调用是 `POST /api/<endpoint>`，`client-request` 包含 `rpcId`、`method` 和 `payload: { args: ... }`。`$events` 的审批、问答回执也必须向 `/api/$events/result` 发送 `{ args: { clientId, eventId, outcome } }`。这层 `args` 曾遗漏，造成宿主仍等待回答而界面误以为提交成功；失败时必须显示错误并保留待处理项。
- **鉴权和流**：桥从引擎给出的鉴权地址换取 cookie，WebSocket 握手携带 cookie；查询参数 token 不能代替流握手 cookie。`/api/remote.mux` 使用 `open/cancel` 与 `item/error/end` 管理逻辑流。日志及异常不得输出 token、cookie 或密钥。
- **进程与控制台**：Windows 安装版用随包控制台子系统 `node.exe` 跑 dsh CLI，使引擎及逐层派生的命令进程继承主进程隐藏控制台。若改用 GUI 子系统的 `electron.exe` 作为 Node 运行时，或主进程未取得控制台，Agent 执行命令可能反复闪出黑窗。随包 Node 由脚本校验后准备，使用 24.24.0，与 Electron 45.8.2 内置的 24.24.0 同属 Node 24 LTS，且满足 dsh 的 ^24.22.3 要求；缺失时开发运行可退回其他 Node/Electron，表现不能代表安装版。
- **专属 Profile 隔离与依赖实路径**：青梧启动引擎时采用专属的 `qingwu` Profile（位于 `~/.dsh/profiles/qingwu`），与官方终端 Web 版（`profiles/web`）及官方桌面版（`profiles/desktop`）配置和插件完全物理隔离，首次启动自动初始化；界面里修改的模型供应商、默认模型、权限预设等设置落在该 profile 的 `cordis.patch.yml`，青梧应用设置（`app-settings.json`）也存于该 profile 目录、由主进程直写；凭证（`.credentials.yaml`）、会话、附件与 storages 位于 `~/.dsh` 根级、跨 profile 共享；dsh profile 中的插件 junction 需要真实的 `node_modules` 路径，不能把整棵依赖重新塞进 `app.asar`；当前 `asarUnpack: ["node_modules/**"]` 是运行约束。打包前钩子必须保证随包 Node 就绪。
- **引擎遥测禁用与依赖裁剪**：青梧不使用 dsh 遥测——产品统计插件在非 `desktop` profile 下本就禁用，会话反馈遥测会把反馈时的会话片段发往 dsh 官方收集服务器，青梧同样禁用。机制为双保险：引擎启动参数 `--patch` 注入随包分发的 `build/telemetry-off.patch.yml`（最高优先级补丁层，禁用 `otel` 与 `session-telemetry-otel` 插件，不触碰用户 profile 自定义补丁），环境变量 `DSH_TELEMETRY_DISABLED=1` 封住上报通道；据此安装包排除 `@opentelemetry` 全家与 `dsh-otel`、`dsh-session-telemetry-otel`、`dsh-host-product-telemetry-otel`、`dsh-client-product-analytics` 四个插件包（`build.files` 规则）。补丁、排除规则与主进程接线由 `tests/engine-telemetry.test.cjs` 契约锁定，任何一端单独变更都会错配；若未来要恢复遥测，须同时恢复禁用与裁剪两端。引擎对插件加载失败是告警容错而非致命错误，补丁文件缺失只会导致引擎日志出现「entries did not activate」。
- **退出边界**：Windows 正常退出用 `taskkill /T /F` 清理本次进程树；若根进程已先消失，只能确认根 PID 不存在，不能由此证明脱离进程树的后代全部结束。不要批量结束系统中其他 Node、PowerShell 或 conhost；终止引擎依赖的 conhost 会使后续命令失败。
- **Windows 工作区权限**：当前 `@deepseek-ai/dsh-sandbox-windows-acl` 在 `workspace-write` 写入授权时，为真实工作区添加路径派生的能力 SID、目录删除拒绝项和可继承的 Low 完整性标签；工作区授权会跨会话保留。若青梧源码目录同时是 dsh 工作区和开发运行目录，Low 标签可能令 Electron 在主进程 JS 执行前以 `0x80000003` 退出，或令随包开发运行时 `build/node-runtime/node.exe` 无法写入用户目录下的 `.dsh` 配置而报 `EPERM`。恢复时分别核对项目根、Electron 和随包 Node 的完整性标签；根目录为 Medium 不代表子文件都已恢复。不要把权限标签复发误判为代码回归，也不要通过授予个人账户完全控制来处理 dsh 的命令审批。
- **安装包启动验证**：DeepSeek 账号与模型插件运行时会导入 `dsh-deepseek-account` 和 `dsh-llm-deepseek`，0.2.2-rc.2 起引擎核心包还以 peer 依赖引入 `dsh-error`。这类包须显式列为生产依赖，避免仅在开发依赖树中由上游 peer 关系补齐——打包工具只沿普通依赖收集，peer 依赖不进安装包；0.3.5 即因漏发 `dsh-error` 使 60 个插件加载失败、引擎无法启动。发布流程在 Windows 打包后用隔离数据目录启动随包引擎，验证旧端口不可用时仍能启动、通信桥能连接，以及账号状态和模型设置能读取。该测试必须先把 `resources` 复制到仓库外再启动：引擎按模块文件位置向上解析依赖，打包目录留在仓库内时会从仓库 `node_modules` 补上安装包缺失的包而假通过，0.3.5 的漏包正是这样被放过的。
- **升级影响**：dsh API 未承诺稳定，改依赖时核对 controller 的端点参数、返回值、流帧及现有契约测试；还需运行会话、审批、流式输出和命令执行。青梧虽有桥接边界，消息和队列语义仍与 dsh 耦合。全家桶各包可能不同步发布，核对每个包是否都有目标版本。0.3.0-rc.3 将模型目录移至设置控制器 `models/catalog`，文件引用改由 `dsh-file-reference/remote` 声明。`dsh-session-data` 由会话、投影和代理等包作为 peer 引入，需显式打包。基础 bundle 仍声明 JSONL 持久化；不因引擎新增 SQLite 依赖就主动迁移或清理用户会话。
- **koffi 平台包**：应用固定 `3.5.1`，同时保留引擎依赖指定的 `3.1.1` 安装脚本授权。旧版 `3.3.7` 曾漏发 Linux x64 平台包，升级时须同时核对目标版本各平台可选依赖。
- **lock 的平台条目完整性**：在 Windows 执行 `npm install` 生成的 lock 会丢掉所有非当前平台的可选依赖条目（它们带 os/cpu 限制），而 `npm ci` 会逐条校验父节点声明的可选依赖是否存在，缺条目直接失败且 CI 跑在 Windows 上。改动依赖后须确认 `npm ci --dry-run` 无 `Missing` 输出；若缺失，按父节点声明的版本范围从 registry 补齐条目（包内容本身带 os/cpu 限制，非匹配平台不会安装），不要改用 `--omit=optional` 绕过。
