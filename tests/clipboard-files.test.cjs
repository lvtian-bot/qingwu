const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTs } = require("./helpers/load-ts.cjs");

const uriList = "text/uri-list";
const fileNameW = 'electron application/osclipboard;format="FileNameW"';

function read(...items) {
  const clipboard = { async read() {
    return items.map((data) => ({
      types: Object.keys(data),
      async getType(type) {
        if (data[type] === null) throw new Error("格式已失效");
        return new Blob([data[type]]);
      },
    }));
  } };
  return loadTs("src/main/clipboard-files.ts", { electron: { clipboard } }).readClipboardPaths();
}

test("粘贴资源管理器多选文件：保留顺序、中文、空格和 UNC，忽略非文件和损坏项", async () => {
  const list = ["# comment", "file:///C:/%E8%A1%A8%201.xlsx", "https://example.org/",
    "file:///D:/bad%ZZ", "file://server/share/folder/"].join("\r\n");
  assert.deepEqual(await read({ [uriList]: list, [fileNameW]: Buffer.from("重复", "utf16le") }),
    ["C:\\表 1.xlsx", "\\\\server\\share\\folder\\"]);
});

test("旧式 FileNameW 可单独读取或在 URI 失效时回退；不从普通文本提取路径", async () => {
  const item = { [fileNameW]: Buffer.from("D:\\图.png\0\0", "utf16le") };
  assert.deepEqual(await read(item), ["D:\\图.png"]);
  assert.deepEqual(await read({ [uriList]: null, ...item }), ["D:\\图.png"]);
  assert.deepEqual(await read({ "text/plain": "file:///D:/private.txt" }), []);
  assert.deepEqual(await read(), []);
});
