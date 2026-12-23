/** 仅在编译时读取 dsh 生成的具名参数和返回值，不加载插件、编解码器或宿主服务。 */
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import type { Branded, BrandedNumber } from "@deepseek-ai/dsh-brand";
import type sessionController from "@deepseek-ai/dsh-api-session-controller/remote";
import type workspaceController from "@deepseek-ai/dsh-api-workspace-controller/remote";
import type workspaceFiles from "@deepseek-ai/dsh-api-workspace-files/remote";
import type jobController from "@deepseek-ai/dsh-api-job-controller/remote";
import type settingsController from "@deepseek-ai/dsh-api-settings-controller/remote";
import type commands from "@deepseek-ai/dsh-commands/remote";
import type fileReference from "@deepseek-ai/dsh-file-reference/remote";
import type llm from "@deepseek-ai/dsh-llm/remote";
import type permissionPresets from "@deepseek-ai/dsh-permission-presets/remote";
import type schedule from "@deepseek-ai/dsh-schedule/remote";

type Methods =
    typeof sessionController.methods
  & typeof workspaceController.methods
  & typeof workspaceFiles.methods
  & typeof jobController.methods
  & typeof settingsController.methods
  & typeof commands.methods
  & typeof fileReference.methods
  & typeof llm.methods
  & typeof permissionPresets.methods
  & typeof schedule.methods;

// 桌面端的 ID 经过 IPC 以普通字符串、数值传递。保留字面量联合和字段必填性。
type WireInput<T> =
  JsonValue extends T ? T : // 设置值是递归 JSON，内部没有需要转换的 ID。
  T extends Branded<string> ? string :
  T extends BrandedNumber<string> ? number :
  T extends object ? { [K in keyof T]: WireInput<T[K]> } : T;

type Args<K extends keyof Methods> = Parameters<Methods[K]["invoke"]>[1];
type StreamMethod = {
  [K in keyof Methods]: Methods[K]["mode"] extends "stream" ? K : never;
}[keyof Methods];

export type RpcEndpoint = Exclude<keyof Methods, StreamMethod>;
export type StreamEndpoint = StreamMethod | "$events";
export type RemoteArgs<K extends RpcEndpoint | StreamEndpoint> =
  K extends keyof Methods
    ? keyof Args<K> extends never ? Record<string, never> : WireInput<Args<K>>
    : Record<string, never>;
export type RpcValue<K extends RpcEndpoint> = Extract<
  Awaited<ReturnType<Methods[K]["invoke"]>>, { ok: true }
>["value"];
