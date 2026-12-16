import { fileURLToPath } from "node:url";
import { clipboard } from "electron";

const uriList = "text/uri-list";
const fileNameW = 'electron application/osclipboard;format="FileNameW"';

/** Electron 44+ 将资源管理器的 CF_HDROP 映射成 URI 列表，无须自行解包 DROPFILES。 */
export async function readClipboardPaths(): Promise<string[]> {
  const items = await clipboard.read();
  const paths: string[] = [];
  for (const item of items) {
    if (item.types.includes(uriList)) {
      const blob = await item.getType(uriList).catch(() => null);
      if (blob) {
        const text = await blob.text();
        const start = paths.length;
        for (const line of text.split(/[\r\n]+/)) {
          const uri = line.trim();
          if (!/^file:\/\//i.test(uri)) continue;
          try {
            paths.push(fileURLToPath(uri, { windows: true }));
          } catch {
            // 跳过单条损坏的引用，不影响其余文件。
          }
        }
        if (paths.length > start) continue;
      }
    }
    // 旧式 Windows 应用可能只提供 UTF-16 的 FileNameW。
    if (item.types.includes(fileNameW)) {
      const blob = await item.getType(fileNameW).catch(() => null);
      if (!blob) continue;
      const names = Buffer.from(await blob.arrayBuffer()).toString("utf16le");
      paths.push(...names.split("\0").filter(Boolean));
    }
  }
  return paths;
}
