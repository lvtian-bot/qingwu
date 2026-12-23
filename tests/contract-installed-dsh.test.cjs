const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const virtualPath = path.join(__dirname, "contract-installed-dsh.virtual.ts");

// 生产调用直接由 dsh /remote 检查。这里用独立样例锁住 IPC 适配的边界，
// 尤其防止泛型退化为 unknown、错误调用也能通过编译。
const contract = `
import type { RpcEndpoint, StreamEndpoint, RpcValue } from '../src/shared/dsh-remote';
import type { QingwuApi } from '../src/shared/types';
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval/types';
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions/types';
import type * as UI from '../src/renderer/src/native/protocol';
import { Endpoints } from '../src/renderer/src/native/protocol';

type Assert<T extends true> = T;
type Fits<From, To> = [From] extends [To] ? true : false;
type Used = (typeof Endpoints)[keyof typeof Endpoints];
export type EndpointsExist = Assert<Fits<Used, RpcEndpoint | StreamEndpoint>>;
export type ApprovalAnswer = Assert<Fits<'allowed-once' | 'rejected', ApprovalOutcome>>;
export type QuestionAnswer = Assert<Fits<{answers: UI.UserQuestionAnswer[]}, AskUserQuestionAnswer>>;
export type SessionList = Assert<Fits<RpcValue<'session/list'>['items'][number], UI.SessionSummary>>;
export type FollowKinds = Assert<Fits<UI.SessionFollowFrame['type'], 'snapshot' | 'event' | 'assistant-stream'>>;
export type AssistantKinds = Assert<Fits<Extract<UI.SessionFollowFrame, {type:'assistant-stream'}>['frame']['type'], 'start' | 'chunk' | 'end'>>;
export type EventKinds = Assert<Fits<UI.RemoteEventFrame['type'], 'ready' | 'emit' | 'waterfall' | 'cancel'>>;

declare const call: QingwuApi['dshCall'];
declare const open: QingwuApi['dshStreamOpen'];
declare const attachment: UI.ImageAttachmentRef;
const result = call(Endpoints.sessionAttachment, { request: { sessionId: 's', attachment } });
result.then(reply => {
  if (!reply.ok) return;
  const value = reply.value;
  const data: string = value.data;
  // @ts-expect-error 图片回读不返回文件路径
  value.path;
});
// @ts-expect-error 只发附件 ID 不能回读图片
call(Endpoints.sessionAttachment, {request: {sessionId: 's', attachmentId: 'a'}});
// @ts-expect-error 附件引用必须包含字节数和尺寸
call(Endpoints.sessionAttachment, {request: {sessionId: 's', attachment: {attachmentId: 'a'}}});
// @ts-expect-error 会话列表具名参数为 _request
call(Endpoints.sessionList, {request: {}});
// @ts-expect-error 无参数端点不接收额外字段
call(Endpoints.modelsCatalog, {request: {}});
// @ts-expect-error 队列动作不能是任意字符串
call(Endpoints.sessionUpdateQueue, {request: {sessionId: 's', itemId: 'm', action: {kind: 'unknown'}}});
// @ts-expect-error 会话流不能作为一元 RPC 调用
call(Endpoints.sessionFollow, {request: {address: {kind: 'session', sessionId: 's'}}});
// @ts-expect-error 创建会话不能作为流调用
open(Endpoints.sessionCreate, {request: {}});
// @ts-expect-error 文件监听要求 workspaceFileScopeId
open(Endpoints.workspaceFilesChanges, {sessionId: 's', path: '.'});
`;

function createContractProgram(source = contract) {
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = (file) =>
    path.resolve(file) === virtualPath ? source : read(file);
  const program = ts.createProgram([virtualPath], options, host);
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(
    errors.length,
    0,
    ts.formatDiagnosticsWithColorAndContext(errors, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (file) => file,
      getNewLine: () => "\n",
    }),
  );
}

test("已安装引擎的公开契约约束桌面请求、流和返回值", () => {
  createContractProgram();
});
