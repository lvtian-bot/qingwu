'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs } = require('./helpers/load-ts.cjs');

const { getMenuItems } = loadTs('src/shared/menu-data.ts');

test('菜单数据：各菜单项分类与结构完备性（对齐 ChatGPT）', () => {
  const fileItems = getMenuItems('file');
  assert.ok(fileItems.some((item) => item.id === 'reload' && item.accelerator === 'Ctrl+R'));
  assert.ok(fileItems.some((item) => item.id === 'openTerminal'));
  assert.ok(fileItems.some((item) => item.id === 'quit'));
  assert.equal(fileItems.some((item) => item.id === 'toggleCloseToTray'), false);

  const editItems = getMenuItems('edit');
  assert.ok(editItems.some((item) => item.id === 'undo' && item.accelerator === 'Ctrl+Z'));
  assert.ok(editItems.some((item) => item.id === 'redo' && item.accelerator === 'Ctrl+Y'));
  assert.ok(editItems.some((item) => item.id === 'cut' && item.accelerator === 'Ctrl+X'));
  assert.ok(editItems.some((item) => item.id === 'copy' && item.accelerator === 'Ctrl+C'));
  assert.ok(editItems.some((item) => item.id === 'paste' && item.accelerator === 'Ctrl+V'));
  assert.ok(editItems.some((item) => item.id === 'selectAll' && item.accelerator === 'Ctrl+A'));
  assert.ok(editItems.some((item) => item.id === 'find' && item.accelerator === 'Ctrl+F'));
  assert.ok(editItems.some((item) => item.id === 'settings' && item.accelerator === 'Ctrl+,'));

  const viewItems = getMenuItems('view');
  assert.ok(viewItems.some((item) => item.id === 'toggleFullScreen' && item.accelerator === 'F11'));
  assert.ok(viewItems.some((item) => item.id === 'toggleDevTools' && item.accelerator === 'F12'));
  assert.equal(viewItems.some((item) => item.id === 'switchUiMode'), false);

  const helpItems = getMenuItems('help');
  assert.ok(helpItems.some((item) => item.id === 'checkForUpdates'));
  assert.ok(helpItems.some((item) => item.id === 'about'));
});
