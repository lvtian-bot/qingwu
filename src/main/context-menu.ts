import { clipboard, Menu, shell } from "electron";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import { tr } from "./i18n";

export interface ContextMenuEditFlags {
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canDelete: boolean;
  canSelectAll: boolean;
}

export interface ContextMenuInput {
  isEditable: boolean;
  selectionText: string;
  linkURL: string;
  editFlags: ContextMenuEditFlags;
}

export interface ContextMenuActions {
  undo: () => void;
  redo: () => void;
  cut: () => void;
  copy: () => void;
  paste: () => void;
  delete: () => void;
  selectAll: () => void;
  copyLink: (url: string) => void;
  openExternal: (url: string) => void;
}

function parseProtocol(rawUrl: string): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    return new URL(rawUrl).protocol.toLowerCase();
  } catch {
    return null;
  }
}

export function isOpenableLink(rawUrl: string): boolean {
  const protocol = parseProtocol(rawUrl);
  return protocol === "http:" || protocol === "https:";
}

export function isCopyableLink(rawUrl: string): boolean {
  const protocol = parseProtocol(rawUrl);
  return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
}

/** 根据右键目标类型与编辑状态构造原生菜单模板；无可操作项时返回空数组。 */
export function buildContextMenuTemplate(
  params: ContextMenuInput,
  actions: ContextMenuActions,
  translate: (key: string) => string = tr,
): MenuItemConstructorOptions[] {
  if (params.isEditable) {
    const flags = params.editFlags;
    return [
      {
        label: translate("contextMenu.undo"),
        enabled: flags.canUndo,
        click: () => actions.undo(),
      },
      {
        label: translate("contextMenu.redo"),
        enabled: flags.canRedo,
        click: () => actions.redo(),
      },
      { type: "separator" },
      {
        label: translate("contextMenu.cut"),
        enabled: flags.canCut,
        click: () => actions.cut(),
      },
      {
        label: translate("contextMenu.copy"),
        enabled: flags.canCopy,
        click: () => actions.copy(),
      },
      {
        label: translate("contextMenu.paste"),
        enabled: flags.canPaste,
        click: () => actions.paste(),
      },
      {
        label: translate("contextMenu.delete"),
        enabled: flags.canDelete,
        click: () => actions.delete(),
      },
      { type: "separator" },
      {
        label: translate("contextMenu.selectAll"),
        enabled: flags.canSelectAll,
        click: () => actions.selectAll(),
      },
    ];
  }

  const items: MenuItemConstructorOptions[] = [];
  const hasSelection = params.selectionText.length > 0 && params.editFlags.canCopy;
  if (hasSelection) {
    items.push({
      label: translate("contextMenu.copy"),
      enabled: true,
      click: () => actions.copy(),
    });
  }

  if (isCopyableLink(params.linkURL)) {
    const linkUrl = params.linkURL;
    if (items.length > 0) {
      items.push({ type: "separator" });
    }
    if (isOpenableLink(linkUrl)) {
      items.push({
        label: translate("contextMenu.openLink"),
        click: () => actions.openExternal(linkUrl),
      });
    }
    items.push({
      label: translate("contextMenu.copyLink"),
      click: () => actions.copyLink(linkUrl),
    });
  }

  return items;
}

/** 为主窗口绑定原生右键菜单（可编辑区编辑项、只读区选区复制与外链操作）。 */
export function attachContextMenu(win: BrowserWindow): void {
  const wc = win.webContents;
  if (typeof wc?.on !== "function") return;

  wc.on("context-menu", (_event, params) => {
    if (win.isDestroyed() || wc.isDestroyed()) return;
    const template = buildContextMenuTemplate(
      {
        isEditable: params.isEditable,
        selectionText: params.selectionText,
        linkURL: params.linkURL,
        editFlags: params.editFlags,
      },
      {
        undo: () => wc.undo(),
        redo: () => wc.redo(),
        cut: () => wc.cut(),
        copy: () => wc.copy(),
        paste: () => wc.paste(),
        delete: () => wc.delete(),
        selectAll: () => wc.selectAll(),
        copyLink: (url) => clipboard.writeText(url),
        openExternal: (url) => {
          void shell.openExternal(url);
        },
      },
    );
    if (template.length === 0) return;
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}
