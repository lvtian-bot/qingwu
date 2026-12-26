"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTs } = require("./helpers/load-ts.cjs");

const {
  buildTextIndex,
  findMatchesInIndex,
  stepMatchIndex,
  extractSeedSelection,
  resolveActiveMatchIndex,
  scrollMatchIntoView,
  applyFindHighlights,
  captureFindReturnFocus,
  restoreFindReturnFocus,
  FIND_IGNORE_SELECTOR,
} = loadTs("src/renderer/src/native/chat-find.ts");

function extractMatchText(index, match) {
  const segments = index.segments;
  const startSeg = segments.findIndex((s) => s.node === match.startNode);
  const endSeg = segments.findIndex((s) => s.node === match.endNode);
  if (startSeg === endSeg) {
    return segments[startSeg].text.slice(match.startOffset, match.endOffset);
  }
  let out = segments[startSeg].text.slice(match.startOffset);
  for (let i = startSeg + 1; i < endSeg; i++) {
    out += segments[i].text;
  }
  out += segments[endSeg].text.slice(0, match.endOffset);
  return out;
}

test("跨 inline 节点匹配并准确还原起止偏移，块级边界不误连", () => {
  const n1 = { id: 1 };
  const n2 = { id: 2 };
  const n3 = { id: 3 };
  const n4 = { id: 4 };
  const index = buildTextIndex([
    { node: n1, text: "Hello " },
    { node: n2, text: "World!" },
    { node: n3, text: "Foo", blockBreakBefore: true },
    { node: n4, text: "Bar", blockBreakBefore: true },
  ]);

  const matches = findMatchesInIndex(index, "hello world");
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0], {
    startNode: n1,
    startOffset: 0,
    endNode: n2,
    endOffset: 5,
  });
  assert.equal(extractMatchText(index, matches[0]), "Hello World");

  // 块级边界插入换行，Foo 与 Bar 不会被拼接成 FooBar
  assert.deepEqual(findMatchesInIndex(index, "foobar"), []);
});

test("大小写不敏感、非重叠推进、空查询返回空列表", () => {
  const n1 = { id: "a" };
  const index = buildTextIndex([{ node: n1, text: "aaaa AaA" }]);

  assert.deepEqual(findMatchesInIndex(index, ""), []);
  const matches = findMatchesInIndex(index, "aa");
  assert.equal(matches.length, 3);
  assert.deepEqual(
    matches.map((m) => [m.startOffset, m.endOffset]),
    [
      [0, 2],
      [2, 4],
      [5, 7],
    ],
  );
});

test("包含大小写转换长度变化的 Unicode 字符时偏移不越界且不漂移", () => {
  const n1 = { id: "u1" };
  const n2 = { id: "u2" };
  const text1 = "İstanbul ";
  const text2 = "QingWu report";
  const index = buildTextIndex([
    { node: n1, text: text1 },
    { node: n2, text: text2 },
  ]);

  assert.equal(index.fullText.length, index.lowerText.length);
  const matches = findMatchesInIndex(index, "qingwu");
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0], {
    startNode: n2,
    startOffset: 0,
    endNode: n2,
    endOffset: 6,
  });
  assert.equal(extractMatchText(index, matches[0]), "QingWu");
});

test("stepMatchIndex 在空结果和首尾边界正确循环步进", () => {
  assert.equal(stepMatchIndex(0, 0, 1), -1);
  assert.equal(stepMatchIndex(-1, 0, -1), -1);
  assert.equal(stepMatchIndex(-1, 3, 1), 0);
  assert.equal(stepMatchIndex(-1, 3, -1), 2);
  assert.equal(stepMatchIndex(0, 3, 1), 1);
  assert.equal(stepMatchIndex(2, 3, 1), 0);
  assert.equal(stepMatchIndex(0, 3, -1), 2);
  assert.equal(stepMatchIndex(1, 3, -1), 0);
});

test("extractSeedSelection 过滤空白、多行与超长选区", () => {
  assert.equal(extractSeedSelection(""), null);
  assert.equal(extractSeedSelection("   \t  "), null);
  assert.equal(extractSeedSelection("  关键词  "), "关键词");
  assert.equal(extractSeedSelection("第一行\n第二行"), null);
  assert.equal(extractSeedSelection("第一行\r第二行"), null);
  assert.equal(extractSeedSelection("a".repeat(100)), "a".repeat(100));
  assert.equal(extractSeedSelection("a".repeat(101)), null);
});

test("FIND_IGNORE_SELECTOR 排除实际渲染的操作按钮类名", () => {
  const tokens = FIND_IGNORE_SELECTOR.split(",").map((s) => s.trim());
  assert.ok(tokens.includes(".native-msg-action"));
  assert.ok(tokens.includes(".native-codeblock-copy"));
  assert.ok(tokens.includes(".native-md-image-fallback-btn"));
  assert.equal(tokens.includes(".native-msg-actions"), false);
  assert.equal(tokens.includes(".native-code-copy"), false);
});

test("resolveActiveMatchIndex 在前插历史时保留原高亮项，消失时回落裁剪索引", () => {
  const nodeA = { id: "a" };
  const nodeB = { id: "b" };
  const old1 = { startContainer: nodeA, startOffset: 0, endContainer: nodeA, endOffset: 3 };
  const old2 = { startContainer: nodeB, startOffset: 2, endContainer: nodeB, endOffset: 5 };
  const prepended = [
    { startContainer: { id: "h1" }, startOffset: 0, endContainer: { id: "h1" }, endOffset: 3 },
    { startContainer: { id: "h2" }, startOffset: 0, endContainer: { id: "h2" }, endOffset: 3 },
    { startContainer: { id: "h3" }, startOffset: 0, endContainer: { id: "h3" }, endOffset: 3 },
  ];
  const rebuilt = [...prepended, old1, old2];

  // 原先定位在 old1（索引 0），前插 3 条后应更新为索引 3，而非跳到新历史第一条
  assert.equal(resolveActiveMatchIndex(rebuilt, old1, 0), 3);
  // 原先命中已消失时回落裁剪后的数字索引
  const missing = { startContainer: { id: "gone" }, startOffset: 0, endContainer: { id: "gone" }, endOffset: 3 };
  assert.equal(resolveActiveMatchIndex([old1, old2], missing, 5), 1);
  assert.equal(resolveActiveMatchIndex([old1, old2], missing, -1), 0);
  assert.equal(resolveActiveMatchIndex([], old1, 0), -1);
});

test("scrollMatchIntoView 先滚动内层可滚动容器再定位外层消息容器", () => {
  const prevWindow = global.window;
  let rangeTop = 900;
  const inner = {
    scrollTop: 0,
    scrollHeight: 800,
    clientHeight: 200,
    scrollLeft: 0,
    scrollWidth: 200,
    clientWidth: 200,
    parentElement: null,
    getBoundingClientRect: () => ({ top: 400, left: 0 }),
  };
  const outer = {
    scrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 500,
    scrollLeft: 0,
    scrollWidth: 600,
    clientWidth: 600,
    parentElement: null,
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
  };
  inner.parentElement = outer;
  const styles = new Map([
    [inner, { overflowY: "auto", overflowX: "hidden" }],
    [outer, { overflowY: "auto", overflowX: "hidden" }],
  ]);
  global.window = {
    getComputedStyle: (el) => styles.get(el) ?? { overflowY: "visible", overflowX: "visible" },
  };
  // 模拟内层 scrollTop 赋值后 range 屏幕位置上移
  const originalInnerScrollDescriptor = {
    get: () => inner._scrollTop,
    set: (v) => {
      const delta = v - inner._scrollTop;
      inner._scrollTop = v;
      rangeTop -= delta;
    },
  };
  inner._scrollTop = 0;
  Object.defineProperty(inner, "scrollTop", originalInnerScrollDescriptor);
  const range = {
    startContainer: { nodeType: 3, parentElement: inner },
    getBoundingClientRect: () => ({ top: rangeTop, left: 0, width: 40, height: 20 }),
  };
  try {
    scrollMatchIntoView(outer, range);
    assert.equal(inner.scrollTop, 410);
    assert.equal(outer.scrollTop, 250);
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
  }
});

test("useChatScroll.syncStickBottom 在短对话和未离底时恢复跟随，离底时显示回到底部按钮", () => {
  const slots = [];
  let cursor = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!slots[i]) {
        const slot = { value: initial };
        slot.set = (next) => {
          slot.value = typeof next === "function" ? next(slot.value) : next;
        };
        slots[i] = slot;
      }
      return [slots[i].value, slots[i].set];
    },
    useRef(initial) {
      const i = cursor++;
      return (slots[i] ??= { current: initial });
    },
    useCallback(fn) {
      return fn;
    },
    useEffect() {},
    useLayoutEffect() {},
  };
  const { useChatScroll } = loadTs("src/renderer/src/native/useChatScroll.ts", {
    react,
  });
  const render = () => {
    cursor = 0;
    return useChatScroll();
  };

  // 短对话（完全适配视口）：detach 后对账恢复 stickBottom=true 且不显示回到底部按钮
  const s = render();
  s.scrollRef.current = { scrollHeight: 300, scrollTop: 0, clientHeight: 500 };
  s.detachFromBottom();
  assert.equal(s.stickBottomRef.current, false);
  s.syncStickBottom();
  assert.equal(render().stickBottomRef.current, true);
  assert.equal(render().showScrollToBottom, false);

  // 长对话跳到顶部：保持脱离贴底并显示回到底部按钮
  s.scrollRef.current = { scrollHeight: 2000, scrollTop: 100, clientHeight: 500 };
  s.detachFromBottom();
  s.syncStickBottom();
  assert.equal(render().stickBottomRef.current, false);
  assert.equal(render().showScrollToBottom, true);

  // 切换会话初次沉底期间：不覆盖已重置的贴底标记
  s.resetForSessionSwitch();
  s.scrollRef.current = { scrollHeight: 2000, scrollTop: 0, clientHeight: 500 };
  s.syncStickBottom();
  assert.equal(render().stickBottomRef.current, true);
});

function extractRawMatchText(rawTexts, index, match) {
  const segments = index.segments;
  const startSeg = segments.findIndex((s) => s.node === match.startNode);
  const endSeg = segments.findIndex((s) => s.node === match.endNode);
  if (startSeg === endSeg) {
    return rawTexts.get(match.startNode).slice(match.startOffset, match.endOffset);
  }
  let out = rawTexts.get(match.startNode).slice(match.startOffset);
  for (let i = startSeg + 1; i < endSeg; i++) {
    out += rawTexts.get(segments[i].node);
  }
  out += rawTexts.get(match.endNode).slice(0, match.endOffset);
  return out;
}

test("折叠空白与软换行标准化后短语可匹配且保留精确原始 DOM 偏移", () => {
  const n1 = { id: "soft" };
  const n2 = { id: "multi" };
  const n3 = { id: "cross1" };
  const n4 = { id: "cross2" };
  const nLead = { id: "lead" };
  const nBlock1 = { id: "b1" };
  const nWs = { id: "ws" };
  const nBlock2 = { id: "b2" };

  // 软换行与连续空白均折叠为单空格
  const softRaw = "hello\nworld";
  const softIdx = buildTextIndex([{ node: n1, text: softRaw }]);
  const softMatches = findMatchesInIndex(softIdx, "hello world");
  assert.equal(softMatches.length, 1);
  assert.deepEqual(softMatches[0], {
    startNode: n1,
    startOffset: 0,
    endNode: n1,
    endOffset: softRaw.length,
  });
  const worldMatch = findMatchesInIndex(softIdx, "world");
  assert.deepEqual(worldMatch[0], {
    startNode: n1,
    startOffset: 6,
    endNode: n1,
    endOffset: 11,
  });

  const multiRaw = "hello   \n\t  world";
  const multiIdx = buildTextIndex([{ node: n2, text: multiRaw }]);
  const multiMatches = findMatchesInIndex(multiIdx, "hello world");
  assert.equal(multiMatches.length, 1);
  assert.deepEqual(multiMatches[0], {
    startNode: n2,
    startOffset: 0,
    endNode: n2,
    endOffset: multiRaw.length,
  });

  // 跨 inline 节点折叠连续空白
  const rawTexts = new Map([
    [n3, "hello "],
    [n4, "   \n world"],
  ]);
  const crossIdx = buildTextIndex([
    { node: n3, text: rawTexts.get(n3) },
    { node: n4, text: rawTexts.get(n4) },
  ]);
  const crossMatches = findMatchesInIndex(crossIdx, "hello world");
  assert.equal(crossMatches.length, 1);
  assert.deepEqual(crossMatches[0], {
    startNode: n3,
    startOffset: 0,
    endNode: n4,
    endOffset: 10,
  });
  assert.equal(
    extractRawMatchText(rawTexts, crossIdx, crossMatches[0]),
    "hello    \n world",
  );

  // 块首纯缩进与块间空白节点不产生多余空格且不吞掉块级边界
  const blockIdx = buildTextIndex([
    { node: nLead, text: "   \n" },
    { node: nBlock1, text: "Foo" },
    { node: nWs, text: "   ", blockBreakBefore: true },
    { node: nBlock2, text: "Bar" },
  ]);
  assert.equal(blockIdx.fullText, "Foo\nBar");
  assert.deepEqual(findMatchesInIndex(blockIdx, "foobar"), []);
  assert.deepEqual(findMatchesInIndex(blockIdx, "foo bar"), []);
});

test("preserve 与 pre-line 模式正确处理字面空白与换行", () => {
  const nPre = { id: "pre" };
  const preRaw = "hello\n  world";
  const preIdx = buildTextIndex([
    { node: nPre, text: preRaw, whitespaceMode: "preserve" },
  ]);
  assert.deepEqual(findMatchesInIndex(preIdx, "hello world"), []);
  const indentMatch = findMatchesInIndex(preIdx, "  world");
  assert.equal(indentMatch.length, 1);
  assert.deepEqual(indentMatch[0], {
    startNode: nPre,
    startOffset: 6,
    endNode: nPre,
    endOffset: preRaw.length,
  });

  const nPreLine = { id: "pre-line" };
  const preLineRaw = "  alpha   beta\r\n  gamma\tdelta";
  const preLineIdx = buildTextIndex([
    { node: nPreLine, text: preLineRaw, whitespaceMode: "pre-line" },
  ]);
  assert.equal(preLineIdx.fullText, "alpha beta\ngamma delta");
  const m1 = findMatchesInIndex(preLineIdx, "alpha beta");
  assert.equal(m1.length, 1);
  assert.equal(preLineRaw.slice(m1[0].startOffset, m1[0].endOffset), "alpha   beta");
  const m2 = findMatchesInIndex(preLineIdx, "gamma delta");
  assert.equal(m2.length, 1);
  assert.equal(preLineRaw.slice(m2[0].startOffset, m2[0].endOffset), "gamma\tdelta");
});

test("applyFindHighlights 逐条添加超大结果集不触发参数展开溢出", () => {
  const prevCss = globalThis.CSS;
  const prevHighlight = globalThis.Highlight;
  const registry = new Map();
  let ctorArgCount = 0;

  class MockHighlight {
    constructor(...args) {
      ctorArgCount += args.length;
      this.items = [];
    }
    add(range) {
      this.items.push(range);
    }
  }

  globalThis.CSS = { highlights: registry };
  globalThis.Highlight = MockHighlight;
  try {
    const total = 200_000;
    const ranges = new Array(total);
    for (let i = 0; i < total; i++) {
      ranges[i] = { id: i };
    }
    applyFindHighlights(ranges, 42);
    assert.equal(ctorArgCount, 0);
    assert.equal(registry.get("qingwu-find").items.length, total);
    assert.deepEqual(registry.get("qingwu-find-active").items, [ranges[42]]);
  } finally {
    if (prevCss === undefined) delete globalThis.CSS;
    else globalThis.CSS = prevCss;
    if (prevHighlight === undefined) delete globalThis.Highlight;
    else globalThis.Highlight = prevHighlight;
  }
});

test("captureFindReturnFocus 正确记录原焦点并在查找条内重复触发时保留原记录", () => {
  const composer = {
    tagName: "TEXTAREA",
    isConnected: true,
    disabled: false,
    closest: () => null,
    focus() {},
  };
  const findInput = {
    tagName: "INPUT",
    isConnected: true,
    disabled: false,
    closest: (sel) => (sel === ".native-find-bar" ? {} : null),
    focus() {},
  };
  const otherBtn = {
    tagName: "BUTTON",
    isConnected: true,
    disabled: false,
    closest: () => null,
    focus() {},
  };
  const body = {
    tagName: "BODY",
    isConnected: true,
    closest: () => null,
    focus() {},
  };
  const html = {
    tagName: "HTML",
    isConnected: true,
    closest: () => null,
    focus() {},
  };

  assert.equal(captureFindReturnFocus(composer, null), composer);
  assert.equal(captureFindReturnFocus(findInput, composer), composer);
  assert.equal(captureFindReturnFocus(body, composer), null);
  assert.equal(captureFindReturnFocus(html, composer), null);
  assert.equal(captureFindReturnFocus(null, composer), null);
  assert.equal(captureFindReturnFocus(otherBtn, composer), otherBtn);
});

test("restoreFindReturnFocus 显式关闭时免滚动恢复原焦点且不抢占其他控件焦点", () => {
  const makeEl = (overrides = {}) => {
    const calls = [];
    return {
      tagName: "TEXTAREA",
      isConnected: true,
      disabled: false,
      closest: () => null,
      calls,
      focus(options) {
        calls.push(options);
      },
      ...overrides,
    };
  };

  const composer = makeEl();
  const findInput = makeEl({
    tagName: "INPUT",
    closest: (sel) => (sel === ".native-find-bar" ? {} : null),
  });
  const body = makeEl({ tagName: "BODY" });
  const otherControl = makeEl({ tagName: "BUTTON" });

  // 焦点仍在查找条内时以 preventScroll: true 恢复原焦点
  assert.equal(restoreFindReturnFocus(composer, findInput), true);
  assert.deepEqual(composer.calls, [{ preventScroll: true }]);

  // 焦点落在 BODY 上时同样恢复原焦点
  const composer2 = makeEl();
  assert.equal(restoreFindReturnFocus(composer2, body), true);
  assert.deepEqual(composer2.calls, [{ preventScroll: true }]);

  // 原元素已脱离文档或被禁用时不聚焦
  const detached = makeEl({ isConnected: false });
  assert.equal(restoreFindReturnFocus(detached, findInput), false);
  assert.deepEqual(detached.calls, []);

  const disabled = makeEl({ disabled: true });
  assert.equal(restoreFindReturnFocus(disabled, findInput), false);
  assert.deepEqual(disabled.calls, []);

  // 无保存元素时不处理
  assert.equal(restoreFindReturnFocus(null, findInput), false);

  // 当前焦点已主动移至查找条外其他有效控件时不抢焦点
  const composer3 = makeEl();
  assert.equal(restoreFindReturnFocus(composer3, otherControl), false);
  assert.deepEqual(composer3.calls, []);
});
