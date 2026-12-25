/**
 * 会话页内查找：纯文本索引匹配（可脱离 DOM 单测）、DOM Range 收集、
 * CSS Custom Highlight API 高亮与滚动定位。
 */

export interface TextSegmentInput<TNode> {
  node: TNode;
  text: string;
  /** 与上一段之间是否存在块级边界或换行（插入 '\n' 避免跨段误连）。 */
  blockBreakBefore?: boolean;
}

export interface TextSegment<TNode> {
  node: TNode;
  text: string;
  start: number;
  end: number;
}

export interface TextIndex<TNode> {
  fullText: string;
  lowerText: string;
  segments: TextSegment<TNode>[];
}

export interface TextMatch<TNode> {
  startNode: TNode;
  startOffset: number;
  endNode: TNode;
  endOffset: number;
}

/** 转为与原文 UTF-16 长度完全一致的小写串，避免极少数 Unicode 字符引起偏移漂移。 */
function toSameLengthLower(text: string): string {
  const lowered = text.toLowerCase();
  if (lowered.length === text.length) return lowered;
  let result = "";
  for (const ch of text) {
    const lc = ch.toLowerCase();
    result += lc.length === ch.length ? lc : ch;
  }
  return result;
}

export function buildTextIndex<TNode>(
  items: TextSegmentInput<TNode>[],
): TextIndex<TNode> {
  const segments: TextSegment<TNode>[] = [];
  let fullText = "";
  let lowerText = "";
  let hasContent = false;

  for (const item of items) {
    if (!item.text) continue;
    if (hasContent && item.blockBreakBefore) {
      fullText += "\n";
      lowerText += "\n";
    }
    const start = fullText.length;
    fullText += item.text;
    lowerText += toSameLengthLower(item.text);
    const end = fullText.length;
    segments.push({ node: item.node, text: item.text, start, end });
    hasContent = true;
  }

  return { fullText, lowerText, segments };
}

function findSegmentIndexByOffset<TNode>(
  segments: TextSegment<TNode>[],
  offset: number,
  isEnd: boolean,
): number {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (isEnd) {
      if (offset <= seg.start) {
        hi = mid - 1;
      } else if (offset > seg.end) {
        lo = mid + 1;
      } else {
        return mid;
      }
    } else if (offset < seg.start) {
      hi = mid - 1;
    } else if (offset >= seg.end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(segments.length - 1, lo));
}

function clampOffset(offset: number, length: number): number {
  return Math.max(0, Math.min(length, offset));
}

export function findMatchesInIndex<TNode>(
  index: TextIndex<TNode>,
  query: string,
): TextMatch<TNode>[] {
  if (!query || index.segments.length === 0) return [];
  const needle = toSameLengthLower(query);
  if (!needle) return [];

  const matches: TextMatch<TNode>[] = [];
  let pos = 0;
  while (pos <= index.lowerText.length - needle.length) {
    const found = index.lowerText.indexOf(needle, pos);
    if (found === -1) break;
    const matchEnd = found + needle.length;
    const startIdx = findSegmentIndexByOffset(index.segments, found, false);
    const endIdx = findSegmentIndexByOffset(index.segments, matchEnd, true);
    const startSeg = index.segments[startIdx];
    const endSeg = index.segments[endIdx];
    if (startSeg && endSeg) {
      matches.push({
        startNode: startSeg.node,
        startOffset: clampOffset(found - startSeg.start, startSeg.text.length),
        endNode: endSeg.node,
        endOffset: clampOffset(matchEnd - endSeg.start, endSeg.text.length),
      });
    }
    pos = matchEnd;
  }
  return matches;
}

export function stepMatchIndex(
  current: number,
  total: number,
  delta: 1 | -1,
): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) {
    return delta === 1 ? 0 : total - 1;
  }
  return (current + delta + total) % total;
}

export interface RangeAnchor<TNode = Node> {
  startContainer: TNode;
  startOffset: number;
  endContainer: TNode;
  endOffset: number;
}

/** 刷新结果时优先按节点引用与偏移保留当前高亮项，仅在该处已消失时回落到裁剪索引。 */
export function resolveActiveMatchIndex<TNode>(
  matches: readonly RangeAnchor<TNode>[],
  previous: RangeAnchor<TNode> | null,
  fallbackIndex: number,
): number {
  if (matches.length === 0) return -1;
  if (previous) {
    const preserved = matches.findIndex(
      (m) =>
        m.startContainer === previous.startContainer &&
        m.startOffset === previous.startOffset &&
        m.endContainer === previous.endContainer &&
        m.endOffset === previous.endOffset,
    );
    if (preserved !== -1) return preserved;
  }
  return fallbackIndex < 0 ? 0 : Math.min(fallbackIndex, matches.length - 1);
}

/** 选区预填：去首尾空白，排除空串、多行文本和超长内容。 */
export function extractSeedSelection(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 100 || /[\r\n]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export const FIND_IGNORE_SELECTOR =
  ".native-msg-action, .native-codeblock-copy, .native-md-image-fallback-btn, .native-load-older, .native-find-bar, [aria-hidden='true']";

const HIGHLIGHT_ALL = "qingwu-find";
const HIGHLIGHT_ACTIVE = "qingwu-find-active";

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

type HighlightCtorLike = new (...ranges: AbstractRange[]) => unknown;

function getHighlightApi(): {
  registry: HighlightRegistryLike;
  HighlightCtor: HighlightCtorLike;
} | null {
  const g = globalThis as {
    CSS?: { highlights?: HighlightRegistryLike };
    Highlight?: HighlightCtorLike;
  };
  if (!g.CSS?.highlights || typeof g.Highlight !== "function") {
    return null;
  }
  return { registry: g.CSS.highlights, HighlightCtor: g.Highlight };
}

function isElementVisible(
  el: Element,
  cache: Map<Element, boolean>,
): boolean {
  const cached = cache.get(el);
  if (cached !== undefined) return cached;
  if (el.hasAttribute("hidden")) {
    cache.set(el, false);
    return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") {
    cache.set(el, false);
    return false;
  }
  const parent = el.parentElement;
  const visible = parent ? isElementVisible(parent, cache) : true;
  cache.set(el, visible);
  return visible;
}

function getNearestBlockAncestor(el: Element, root: HTMLElement): Element {
  let cur: Element | null = el;
  while (cur && cur !== root) {
    if (BLOCK_TAGS.has(cur.tagName)) return cur;
    cur = cur.parentElement;
  }
  return root;
}

export function collectMatchesInDom(root: HTMLElement, query: string): Range[] {
  if (!query) return [];
  const items: TextSegmentInput<Text>[] = [];
  const visibilityCache = new Map<Element, boolean>();
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );

  let pendingBreak = false;
  let lastBlock: Element | null = null;
  let node: Node | null;

  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.tagName === "BR") {
        if (!el.closest(FIND_IGNORE_SELECTOR) && isElementVisible(el, visibilityCache)) {
          pendingBreak = true;
        }
      }
      continue;
    }

    const textNode = node as Text;
    const text = textNode.nodeValue;
    if (!text) continue;
    const parent = textNode.parentElement;
    if (!parent) continue;
    if (parent.closest(FIND_IGNORE_SELECTOR)) continue;
    if (!isElementVisible(parent, visibilityCache)) continue;

    const block = getNearestBlockAncestor(parent, root);
    const blockBreakBefore =
      pendingBreak || (lastBlock !== null && block !== lastBlock);
    items.push({ node: textNode, text, blockBreakBefore });
    pendingBreak = false;
    lastBlock = block;
  }

  const index = buildTextIndex(items);
  const matches = findMatchesInIndex(index, query);
  const ranges: Range[] = [];
  for (const m of matches) {
    const range = document.createRange();
    try {
      range.setStart(m.startNode, m.startOffset);
      range.setEnd(m.endNode, m.endOffset);
      ranges.push(range);
    } catch {
      // 忽略并发 DOM 变更造成的无效范围
    }
  }
  return ranges;
}

export function applyFindHighlights(ranges: Range[], activeIndex: number): void {
  const api = getHighlightApi();
  if (!api) return;
  if (ranges.length === 0) {
    api.registry.delete(HIGHLIGHT_ALL);
    api.registry.delete(HIGHLIGHT_ACTIVE);
    return;
  }
  api.registry.set(HIGHLIGHT_ALL, new api.HighlightCtor(...ranges));
  const active =
    activeIndex >= 0 && activeIndex < ranges.length
      ? ranges[activeIndex]
      : null;
  if (active) {
    api.registry.set(HIGHLIGHT_ACTIVE, new api.HighlightCtor(active));
  } else {
    api.registry.delete(HIGHLIGHT_ACTIVE);
  }
}

export function clearFindHighlights(): void {
  const api = getHighlightApi();
  if (!api) return;
  api.registry.delete(HIGHLIGHT_ALL);
  api.registry.delete(HIGHLIGHT_ACTIVE);
}

function isScrollableOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

function centerRangeInScrollBox(box: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const boxRect = box.getBoundingClientRect();

  if (box.scrollHeight > box.clientHeight) {
    const relativeTop = rect.top - boxRect.top + box.scrollTop;
    const targetTop = relativeTop - box.clientHeight / 2 + rect.height / 2;
    box.scrollTop = Math.max(0, targetTop);
  }
  if (box.scrollWidth > box.clientWidth) {
    const relativeLeft = rect.left - boxRect.left + box.scrollLeft;
    const targetLeft = relativeLeft - box.clientWidth / 2 + rect.width / 2;
    box.scrollLeft = Math.max(0, targetLeft);
  }
}

export function scrollMatchIntoView(container: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  // 先滚动命中的内层滚动容器（如思考折叠体、工具输出区），再定位外层会话视口
  const startNode = range.startContainer;
  let cur: Element | null =
    startNode.nodeType === 1
      ? (startNode as Element)
      : startNode.parentElement;
  while (cur && cur !== container) {
    const htmlEl = cur as HTMLElement;
    const style = window.getComputedStyle(htmlEl);
    if (
      (isScrollableOverflow(style.overflowY) &&
        htmlEl.scrollHeight > htmlEl.clientHeight) ||
      (isScrollableOverflow(style.overflowX) &&
        htmlEl.scrollWidth > htmlEl.clientWidth)
    ) {
      centerRangeInScrollBox(htmlEl, range);
    }
    cur = cur.parentElement;
  }

  centerRangeInScrollBox(container, range);
}
