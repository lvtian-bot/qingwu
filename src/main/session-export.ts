import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';
import { parseSessionFormatLogFilename } from '@deepseek-ai/dsh-session-format';
import { zip } from 'fflate';

const zstdDecompressAsync = promisify(zstdDecompress);

/** 导出结果：成功带回落地路径与统计，失败带回可直接展示的原因。 */
export type SessionExportResult =
  | {
      ok: true;
      filePath: string;
      sessionCount: number;
      mediaCount: number;
      /**
       * 有日志超过解压上限或含损坏帧，按原始压缩格式原样打包。
       * 打包本身成功，但内容不是纯文本 JSONL，界面要如实说明。
       */
      oversized?: true;
    }
  | { ok: false; message: string };

/** Zstandard 帧的起始魔数（小端 0xFD2FB528）。 */
const ZSTD_MAGIC = 0xfd2fb528;

/** 解压后的日志上限，防止异常文件把进程内存撑爆。 */
const MAX_LOG_BYTES = 256 * 1024 * 1024;

interface FoundLog {
  sessionId: string;
  logPath: string;
  compressed: boolean;
}

interface LogFile {
  version: number;
  compressed: boolean;
  name: string;
}

/** 引擎将无后缀日志视为第 0 代。按代次取最新，同代次优先压缩文件。 */
function pickLatestLog(names: string[]): LogFile | null {
  let best: LogFile | null = null;
  for (const name of names) {
    const version = parseSessionFormatLogFilename(name.replace(/\.zstd$/, ''));
    if (version === undefined) continue;
    const compressed = name.endsWith('.zstd');
    if (
      !best ||
      version > best.version ||
      (version === best.version && compressed && !best.compressed)
    ) {
      best = { name, version, compressed };
    }
  }
  return best;
}

function safeReaddir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * 遍历 `~/.dsh/sessions/<workspace>/<sessionId>/` 下的全部会话目录。
 *
 * 工作区目录名是会话 cwd 的转义结果，调用方给不出，只能整棵扫描。
 */
function listSessionDirs(sessionsRoot: string): Map<string, string> {
  const dirs = new Map<string, string>();
  let workspaces: string[];
  try {
    workspaces = fs.readdirSync(sessionsRoot);
  } catch {
    return dirs;
  }
  for (const workspace of workspaces) {
    const workspaceDir = path.join(sessionsRoot, workspace);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        dirs.set(entry.name, path.join(workspaceDir, entry.name));
      }
    }
  }
  return dirs;
}

/** 在缓冲区里向后找下一个 Zstandard 魔数；找不到返回 -1。 */
function findMagic(raw: Buffer, from: number): number {
  for (let i = from; i + 4 <= raw.length; i += 1) {
    if (raw.readUInt32LE(i) === ZSTD_MAGIC) return i;
  }
  return -1;
}

/**
 * 从帧起点计算一帧的结束偏移（含可选的 4 字节校验和）。
 *
 * 帧头布局见 RFC 8878：魔数 4 字节 → 描述符 1 字节 → 可选窗口描述符 →
 * 可选字典 id → 帧内容尺寸 → 若干块。任一步越界或遇到保留位时返回 -1，
 * 由调用方按损坏处理。
 */
function frameEndOffset(raw: Buffer, start: number): number {
  let pos = start + 4;
  if (pos >= raw.length) return -1;
  const descriptor = raw[pos];
  pos += 1;

  const fcsFlag = descriptor >> 6;
  const singleSegment = (descriptor >> 5) & 1;
  const hasChecksum = (descriptor >> 2) & 1;
  const dictFlag = descriptor & 3;
  if ((descriptor & 0x08) !== 0) return -1; // 保留位必须为 0

  if (!singleSegment) pos += 1; // Window_Descriptor
  pos += dictFlag === 3 ? 4 : dictFlag;
  pos += [singleSegment ? 1 : 0, 2, 4, 8][fcsFlag];
  if (pos > raw.length) return -1;

  // 逐块跳过：块头 3 字节，末块标志在最低位
  for (;;) {
    if (pos + 3 > raw.length) return -1;
    const blockHeader = raw[pos] | (raw[pos + 1] << 8) | (raw[pos + 2] << 16);
    pos += 3;
    const lastBlock = blockHeader & 1;
    const blockType = (blockHeader >> 1) & 3;
    const blockSize = blockHeader >>> 3;
    if (blockType === 3) return -1; // 保留块类型
    pos += blockType === 1 ? 1 : blockSize; // RLE 块只占 1 字节
    if (pos > raw.length) return -1;
    if (lastBlock) break;
  }

  if (hasChecksum) pos += 4;
  return pos > raw.length ? -1 : pos;
}

/**
 * 把 Zstandard 多帧数据完整解压。
 *
 * 引擎按「头部一帧 + 每次追加一批一帧」写日志，一次性解压只还原第一帧
 * （实测 380KB 的会话只剩 255 字节的头部，对话全部丢失），因此必须逐帧
 * 推进：解出一帧后按帧结构算出结束位置，从那里继续下一帧。
 * 尾部被截断（写入中断）时保留已解出的部分，不让整份导出失败；帧结构
 * 完整却解压失败属于数据损坏，抛错交由调用方保留原始压缩日志。
 */
async function decompressAllFrames(raw: Buffer): Promise<Buffer> {
  const parts: Buffer[] = [];
  let offset = 0;
  let produced = 0;

  while (offset + 4 <= raw.length) {
    if (raw.readUInt32LE(offset) !== ZSTD_MAGIC) {
      const next = findMagic(raw, offset + 1);
      if (next < 0) break;
      offset = next;
      continue;
    }
    const end = frameEndOffset(raw, offset);
    if (end < 0) break;
    let chunk: Buffer;
    try {
      chunk = await zstdDecompressAsync(raw.subarray(offset, end));
    } catch {
      // 完整帧解不开是数据损坏，不是写入中断的截断：静默丢掉这帧和它
      // 之后的完好内容，导出会「成功」却缺一大截。抛错让上层把整份日志
      // 按原始压缩格式原样打包，一点不丢。
      throw new Error('CORRUPT_FRAME');
    }
    parts.push(chunk);
    produced += chunk.length;
    // 超限绝不能当作正常结束：调用方会把只解了一半的内容当成完整日志打包，
    // 用户拿到一份「导出成功」但对话残缺的压缩包。抛给上层按失败处理。
    if (produced > MAX_LOG_BYTES) {
      throw new Error('OVERSIZED_LOG');
    }
    offset = end;
  }

  return Buffer.concat(parts);
}

/** 读一份日志的正文；压缩日志逐帧解压，失败时退回原始字节，避免整个导出失败。 */
async function readLogBody(
  log: FoundLog,
): Promise<{ name: string; body: Uint8Array; oversized?: boolean }> {
  const raw = await fs.promises.readFile(log.logPath);
  const base = path.basename(log.logPath).replace(/\.zstd$/, '');
  const target = `sessions/${log.sessionId}/${base}`;
  if (!log.compressed) return { name: target, body: raw };
  try {
    return { name: target, body: await decompressAllFrames(raw) };
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message === 'OVERSIZED_LOG' || err.message === 'CORRUPT_FRAME')
    ) {
      // 解压后超上限或含损坏帧：保留原始压缩日志，导出照常完成，但内容
      // 未转成纯文本，界面要如实说明，不谎报完整
      return { name: `${target}.zstd`, body: raw, oversized: true };
    }
    return { name: `${target}.zstd`, body: raw };
  }
}

/** 分叉和侧对话也可能保留父编号，只有明确标记的子代理才随父会话导出。 */
async function readSubagentParent(log: FoundLog): Promise<string | null> {
  try {
    const raw = await fs.promises.readFile(log.logPath);
    // 只解头部帧，后续帧损坏时仍能识别归属并原样保留压缩日志。
    let head = raw;
    if (log.compressed) {
      if (raw.readUInt32LE(0) !== ZSTD_MAGIC) return null;
      const end = frameEndOffset(raw, 0);
      if (end < 0) return null;
      head = await zstdDecompressAsync(raw.subarray(0, end));
    }
    const newline = head.indexOf(0x0a);
    const record = JSON.parse(head.toString('utf8', 0, newline < 0 ? head.length : newline)) as {
      type?: string;
      id?: unknown;
      origin?: unknown;
      parentSession?: unknown;
      parentSessionId?: unknown;
    };
    if (record?.type !== 'session' || record.id !== log.sessionId || record.origin !== 'subagent') {
      return null;
    }
    const { parentSession, parentSessionId } = record;
    if (parentSession !== undefined && parentSessionId !== undefined && parentSession !== parentSessionId) {
      return null;
    }
    const parent = parentSession ?? parentSessionId;
    return typeof parent === 'string' && parent.length > 0 ? parent : null;
  } catch {
    return null;
  }
}

/** 用每个会话选中的日志建立父会话到直属子代理的索引。 */
async function buildSessionTree(sessionsRoot: string): Promise<{
  logs: Map<string, FoundLog>;
  children: Map<string, string[]>;
}> {
  const logs = new Map<string, FoundLog>();
  const children = new Map<string, string[]>();

  for (const [sessionId, dir] of listSessionDirs(sessionsRoot)) {
    const picked = pickLatestLog(safeReaddir(dir));
    if (!picked) continue;
    const log: FoundLog = {
      sessionId,
      logPath: path.join(dir, picked.name),
      compressed: picked.compressed,
    };
    logs.set(sessionId, log);
    const parent = await readSubagentParent(log);
    if (parent) {
      const siblings = children.get(parent) ?? [];
      siblings.push(sessionId);
      children.set(parent, siblings);
    }
  }
  return { logs, children };
}

/** 离线导出所选会话和各级子代理的日志，不打包引用的图片或文件。 */
export async function exportSessionArchive(
  sessionsRoot: string,
  sessionId: string,
  downloadDir: string,
): Promise<SessionExportResult> {
  try {
    const { logs, children } = await buildSessionTree(sessionsRoot);
    if (!logs.has(sessionId)) {
      return { ok: false, message: '未找到当前会话的日志文件，可能尚未落盘' };
    }

    // 只沿子代理关系向下遍历，独立对话及其子代理留在各自的导出范围内。
    const ordered: FoundLog[] = [];
    const seen = new Set<string>();
    const queue = [sessionId];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const log = logs.get(id);
      if (log) ordered.push(log);
      for (const child of children.get(id) ?? []) queue.push(child);
    }

    const files: Record<string, Uint8Array> = {};
    let oversized = false;
    for (const log of ordered) {
      const body = await readLogBody(log);
      if (body.oversized) oversized = true;
      files[body.name] = body.body;
    }

    const archive = await compressAsync(files);
    await fs.promises.mkdir(downloadDir, { recursive: true });
    const safeId = sessionId.replace(/[^A-Za-z0-9_-]/g, '_');
    const filePath = await writeArchiveExclusively(
      downloadDir,
      `dsh-session-${safeId}.zip`,
      archive,
    );
    if (!filePath) {
      return {
        ok: false,
        message: '下载目录中同名文件过多，请先清理后再导出',
      };
    }

    return {
      ok: true,
      filePath,
      sessionCount: ordered.length,
      mediaCount: 0,
      ...(oversized ? { oversized: true as const } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 异步压缩：`zipSync` 会在主线程一次性跑完整份压缩，长会话会把窗口卡住；
 * fflate 的异步版本把压缩交给它自己的 worker，界面保持响应。
 */
function compressAsync(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, { level: 6 }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

/**
 * 以独占模式写入归档并返回实际路径，文件名被占用时换下一个序号。
 *
 * 先 `existsSync` 选名再写入存在竞态：并发导出同一会话时，后一次在先
 * 一次落盘之前看到的目录里还没有同名文件，两次选中同一个名字，先写完
 * 的被后写完的覆盖，甚至交错写坏 ZIP。`wx` 标志把「占名」和「写入」合
 * 成一步，谁先创建成功谁拿到这个名字，撞名方按 `(n)` 序号重试。
 * 候选名全部用尽时返回 null，由调用方报错——退回已存在的路径会把用户
 * 更早的导出覆盖掉，违背这个函数存在的意义。
 */
async function writeArchiveExclusively(
  dir: string,
  filename: string,
  archive: Uint8Array,
): Promise<string | null> {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  for (let i = 1; i < 1000; i += 1) {
    const candidate = path.join(dir, i === 1 ? filename : `${stem} (${i})${ext}`);
    try {
      await fs.promises.writeFile(candidate, archive, { flag: 'wx' });
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  return null;
}
