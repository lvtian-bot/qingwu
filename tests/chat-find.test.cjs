"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTs } = require("./helpers/load-ts.cjs");

const {
  buildTextIndex,
  findMatchesInIndex,
  stepMatchIndex,
  extractSeedSelection,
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
