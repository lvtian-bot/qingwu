/**
 * 文件与目录引用（@ 菜单）数据契约与语法解析。
 * 对齐官方 @deepseek-ai/dsh-file-reference 与 dsh-client-ui-reference 规范。
 */

import { activeAtToken, formatFileMention as formatMention } from '@deepseek-ai/dsh-file-reference/grammar';
import type { FileReferenceCandidate } from '@deepseek-ai/dsh-file-reference/types';
import { pathPartsOf, relativePathUnder } from '@deepseek-ai/dsh-util-workspace-path';

export type { FileReferenceCandidate };

export interface AtTriggerResult {
  active: boolean;
  query: string;
  quoted: boolean;
  span: { start: number; end: number };
}

/**
 * 提取光标处的 @path 或 @"path with spaces 触发。
 * 规避诸如电子邮件地址等单词内部的 @（需位于开头或空白后）。
 */
export function detectAtTrigger(input: string, cursorPos?: number): AtTriggerResult {
  const closed: AtTriggerResult = {
    active: false,
    query: '',
    quoted: false,
    span: { start: 0, end: 0 },
  };

  if (!input) return closed;

  const caret =
    cursorPos !== undefined && cursorPos >= 0 && cursorPos <= input.length
      ? cursorPos
      : input.length;

  const token = activeAtToken(input, caret);
  if (token) {
    return {
      active: true,
      query: token.query,
      quoted: token.quoted,
      span: { start: caret - token.prefix.length, end: caret },
    };
  }
  return closed;
}

/**
 * 将绝对路径或相对路径转换为相对于 cwd 的标准展示路径（POSIX 风格分隔符）。
 * 跨盘符或无法相对化时回退原路径；同盘符或子路径则转为相对路径。
 */
export function relativizePathToCwd(rawPath: string, cwd?: string | null): string {
  if (!rawPath) return '';
  const trimmed = rawPath.trim();
  if (!cwd) return trimmed.replace(/\\/g, '/');

  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const np = norm(trimmed);
  const nc = norm(cwd);

  if (nc && np.toLowerCase() === nc.toLowerCase()) {
    return '.';
  }
  return nc ? relativePathUnder(nc, np) ?? np : np;
}

/**
 * 将选中的文件或目录格式化为 Prompt 文本规范。
 * 对齐官方 formatFileMention 逻辑：
 * 包含空格或显式要求引号时使用 @"path"；目录后追加 /；
 * 若目录包含引号或显式保留引号，其末尾引号在 closeQuote=false 时保持开放以便下钻继续输入。
 * 当 closeQuote=true（默认或拖拽/最终插入时），目录引号闭合。
 */
export function formatFileMention(
  candidate: FileReferenceCandidate,
  preserveQuote = false,
  closeQuote = false,
): string | undefined {
  // 青梧的消息分段会在标点处截断，拖放目录时也需要闭合引号。
  const quoted = preserveQuote || /[，。！？、；：“”‘’（）()]/u.test(candidate.path);
  const mention = formatMention(candidate, quoted);
  return closeQuote && candidate.kind === 'directory' && mention?.startsWith('@"')
    ? mention + '"'
    : mention;
}

/**
 * 将相对或绝对路径转换为适合发送的 @ 文件引用字符串。
 * 若指定了 cwd，优先转换为相对于 cwd 的相对路径。
 * 拖放或最终落地插入时 closeQuote 默认为 true，确保含空格目录闭合引号。
 */
export function formatFileMentionFromPath(
  rawPath: string,
  cwd?: string | null,
  isDirectory = false,
  closeQuote = true,
): string | undefined {
  if (!rawPath) return undefined;
  const rel = relativizePathToCwd(rawPath, cwd);
  if (!rel) return undefined;
  return formatFileMention(
    {
      path: rel,
      kind: isDirectory ? 'directory' : 'file',
    },
    false,
    closeQuote,
  );
}

export interface UserTextSegment {
  kind: 'text' | 'file' | 'directory';
  raw: string;
  path?: string;
  display?: string;
}

/**
 * 将用户消息中的文本解析为投射分段。
 * 匹配 @"path with spaces" 与 @path，对齐官方 projectUserText 行为。
 */
export function parseUserTextMentions(text: string): UserTextSegment[] {
  if (!text) return [];

  const segments: UserTextSegment[] = [];
  // 匹配 @"..." 或 @token（允许位于开头或任意字符后，但以 @ 或 @" 开头）
  const mentionRe = /(?:^|\s)(@"([^"\n]+)"|@([^\s，。！？、；：“”‘’（）()]+))/gu;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = mentionRe.exec(text)) !== null) {
    const fullMatch = match[0];
    const token = match[1]; // @"..." 或 @...
    const quotedInner = match[2]; // 引号内部路径
    const plainInner = match[3]; // 无引号路径

    const tokenStart = match.index + (fullMatch.length - token.length);

    if (tokenStart > lastIndex) {
      segments.push({
        kind: 'text',
        raw: text.slice(lastIndex, tokenStart),
      });
    }

    let rawPath = quotedInner !== undefined ? quotedInner : plainInner;
    // 规避纯邮箱地址（例如 test@example.com）
    if (tokenStart > 0 && text[tokenStart - 1] !== ' ' && text[tokenStart - 1] !== '\n') {
      segments.push({
        kind: 'text',
        raw: token,
      });
      lastIndex = tokenStart + token.length;
      continue;
    }

    const isDir = rawPath.endsWith('/') || rawPath.endsWith('\\');
    const cleanPath = isDir ? rawPath.slice(0, -1) : rawPath;
    const baseName = pathPartsOf(cleanPath).name;
    const display = isDir ? `${baseName}/` : baseName;

    segments.push({
      kind: isDir ? 'directory' : 'file',
      raw: token,
      path: rawPath,
      display,
    });

    lastIndex = tokenStart + token.length;
  }

  if (lastIndex < text.length) {
    segments.push({
      kind: 'text',
      raw: text.slice(lastIndex),
    });
  }

  return segments;
}
