"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTs } = require("./helpers/load-ts.cjs");

function loadContextMenu() {
  return loadTs("src/main/context-menu.ts", {
    electron: {
      clipboard: { writeText() {} },
      Menu: { buildFromTemplate: (t) => ({ popup() {}, template: t }) },
      shell: { openExternal: async () => {} },
    },
    "./i18n": { tr: (key) => key },
  });
}

function createActionsSpy() {
  const calls = [];
  return {
    calls,
    actions: {
      undo: () => calls.push(["undo"]),
      redo: () => calls.push(["redo"]),
      cut: () => calls.push(["cut"]),
      copy: () => calls.push(["copy"]),
      paste: () => calls.push(["paste"]),
      delete: () => calls.push(["delete"]),
      selectAll: () => calls.push(["selectAll"]),
      copyLink: (url) => calls.push(["copyLink", url]),
      openExternal: (url) => calls.push(["openExternal", url]),
    },
  };
}

const fullFlags = {
  canUndo: true,
  canRedo: false,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canDelete: false,
  canSelectAll: true,
};

test("可编辑区右键菜单包含完整编辑项并准确映射启用状态与动作", () => {
  const { buildContextMenuTemplate } = loadContextMenu();
  const { calls, actions } = createActionsSpy();
  const template = buildContextMenuTemplate(
    {
      isEditable: true,
      selectionText: "hello",
      linkURL: "",
      editFlags: fullFlags,
    },
    actions,
    (k) => k,
  );
  const byLabel = new Map(
    template.filter((item) => item.type !== "separator").map((item) => [item.label, item]),
  );
  assert.deepEqual(
    template.map((item) => item.type ?? item.label),
    [
      "contextMenu.undo",
      "contextMenu.redo",
      "separator",
      "contextMenu.cut",
      "contextMenu.copy",
      "contextMenu.paste",
      "contextMenu.delete",
      "separator",
      "contextMenu.selectAll",
    ],
  );
  assert.equal(byLabel.get("contextMenu.undo").enabled, true);
  assert.equal(byLabel.get("contextMenu.redo").enabled, false);
  assert.equal(byLabel.get("contextMenu.cut").enabled, true);
  assert.equal(byLabel.get("contextMenu.copy").enabled, true);
  assert.equal(byLabel.get("contextMenu.paste").enabled, true);
  assert.equal(byLabel.get("contextMenu.delete").enabled, false);
  assert.equal(byLabel.get("contextMenu.selectAll").enabled, true);

  byLabel.get("contextMenu.paste").click();
  byLabel.get("contextMenu.selectAll").click();
  assert.deepEqual(calls, [["paste"], ["selectAll"]]);
});

test("只读区空白处不弹菜单，选中文字时仅显示复制", () => {
  const { buildContextMenuTemplate } = loadContextMenu();
  const { calls, actions } = createActionsSpy();

  assert.deepEqual(
    buildContextMenuTemplate(
      { isEditable: false, selectionText: "", linkURL: "", editFlags: fullFlags },
      actions,
      (k) => k,
    ),
    [],
  );

  assert.deepEqual(
    buildContextMenuTemplate(
      {
        isEditable: false,
        selectionText: "不可复制",
        linkURL: "",
        editFlags: { ...fullFlags, canCopy: false },
      },
      actions,
      (k) => k,
    ),
    [],
  );

  const selected = buildContextMenuTemplate(
    { isEditable: false, selectionText: "一段正文", linkURL: "", editFlags: fullFlags },
    actions,
    (k) => k,
  );
  assert.deepEqual(selected.map((item) => item.label), ["contextMenu.copy"]);
  selected[0].click();
  assert.deepEqual(calls, [["copy"]]);
});

test("只读链接按协议过滤：http/https 支持打开与复制，mailto 仅复制，拒绝危险协议", () => {
  const { buildContextMenuTemplate } = loadContextMenu();
  const { calls, actions } = createActionsSpy();

  const httpWithSelection = buildContextMenuTemplate(
    {
      isEditable: false,
      selectionText: "官网",
      linkURL: "https://example.com/docs",
      editFlags: fullFlags,
    },
    actions,
    (k) => k,
  );
  assert.deepEqual(
    httpWithSelection.map((item) => item.type ?? item.label),
    ["contextMenu.copy", "separator", "contextMenu.openLink", "contextMenu.copyLink"],
  );
  httpWithSelection[2].click();
  httpWithSelection[3].click();
  assert.deepEqual(calls, [
    ["openExternal", "https://example.com/docs"],
    ["copyLink", "https://example.com/docs"],
  ]);

  const mailtoMenu = buildContextMenuTemplate(
    {
      isEditable: false,
      selectionText: "",
      linkURL: "mailto:test@example.com",
      editFlags: fullFlags,
    },
    actions,
    (k) => k,
  );
  assert.deepEqual(mailtoMenu.map((item) => item.label), ["contextMenu.copyLink"]);

  for (const badUrl of ["javascript:alert(1)", "file:///etc/passwd", "not a url"]) {
    assert.deepEqual(
      buildContextMenuTemplate(
        { isEditable: false, selectionText: "", linkURL: badUrl, editFlags: fullFlags },
        actions,
        (k) => k,
      ),
      [],
    );
  }
});

test("主进程右键菜单中英文词条完整且无缺漏", () => {
  const keys = [
    "contextMenu.undo",
    "contextMenu.redo",
    "contextMenu.cut",
    "contextMenu.copy",
    "contextMenu.paste",
    "contextMenu.delete",
    "contextMenu.selectAll",
    "contextMenu.copyLink",
    "contextMenu.openLink",
  ];
  for (const locale of ["zh-CN", "en-US"]) {
    const { tr } = loadTs("src/main/i18n.ts", {
      electron: { app: { getLocale: () => locale } },
      "./settings": { settings: { get: () => locale } },
    });
    for (const key of keys) {
      const value = tr(key);
      assert.notEqual(value, key, `${locale} 缺少词条 ${key}`);
      assert.ok(value.trim().length > 0, `${locale} 词条 ${key} 为空`);
    }
  }
});
