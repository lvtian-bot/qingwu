'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { loadTs } = require('./helpers/load-ts.cjs');

const { exportSessionArchive } = loadTs('src/main/session-export.ts');

/**
 * 造一个会话目录：日志按引擎格式写成「头部一帧 + 每条事件一帧」。
 * 这个多帧布局正是当初一次性解压只还原第一行的原因。
 */
function writeSession(root, workspace, sessionId, header, events) {
  const dir = path.join(root, workspace, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const frames = [header, ...events].map((line) =>
    zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(line)}\n`)),
  );
  const name = header.version ? `session.v${header.version}.jsonl.zstd` : 'session.jsonl.zstd';
  fs.writeFileSync(path.join(dir, name), Buffer.concat(frames));
  return dir;
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qw-export-'));
}

test('多帧日志完整解压，不只剩头部', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  writeSession(root, 'ws', 'root-1', { type: 'session', version: 0, id: 'root-1' }, [
    { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, time: 2, data: { turn: 1 } },
  ]);
  const result = await exportSessionArchive(root, 'root-1', out);
  assert.equal(result.ok, true);
  const files = readZip(result.filePath);
  const names = Object.keys(files);
  assert.equal(names.length, 1);
  assert.equal(names[0], 'sessions/root-1/session.jsonl');
  const lines = Buffer.from(files[names[0]]).toString('utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 3);
  assert.ok(lines[2].includes('assistant/message'));
});

test('只递归导出明确标记的子代理，兼容两种父会话字段', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  const add = (id, fields = {}) =>
    writeSession(root, 'ws', id, { type: 'session', version: 4, id, ...fields }, []);
  add('root');
  add('child', { origin: 'subagent', parentSession: 'root' });
  add('nested', { origin: 'subagent', parentSession: 'child' });
  add('legacy', { version: 0, origin: 'subagent', parentSessionId: 'root' });
  add('unknown', { version: 0, parentSessionId: 'root' });
  add('fork', { parentSession: 'root' });
  add('side', { origin: 'side', parentSession: 'root' });
  add('rewind', { origin: 'rewind', parentSession: 'root' });
  add('side-agent', { origin: 'subagent', parentSession: 'side' });
  add('conflict', { origin: 'subagent', parentSession: 'side', parentSessionId: 'root' });
  add('mismatch', { id: 'other', origin: 'subagent', parentSession: 'root' });
  add('changed', { version: 0, origin: 'subagent', parentSessionId: 'root' });
  add('changed', { origin: 'side', parentSession: 'root' });

  const result = await exportSessionArchive(root, 'root', out);
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(readZip(result.filePath)).sort(), [
    'sessions/child/session.v4.jsonl',
    'sessions/legacy/session.jsonl',
    'sessions/nested/session.v4.jsonl',
    'sessions/root/session.v4.jsonl',
  ]);
  assert.equal(result.sessionCount, 4);
  assert.equal(result.mediaCount, 0);

  // 侧对话本身仍可单独导出，不能沿父关系向上或带出其他分支。
  const side = await exportSessionArchive(root, 'side', out);
  assert.equal(side.ok, true);
  assert.deepEqual(Object.keys(readZip(side.filePath)).sort(), [
    'sessions/side-agent/session.v4.jsonl',
    'sessions/side/session.v4.jsonl',
  ]);
});

test('按版本号数值选出最高代次，v10 不会输给 v9', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  const dir = path.join(root, 'ws', 's1');
  fs.mkdirSync(dir, { recursive: true });
  // 只有带后缀的代次：字符串排序会把 v9 排到 v10 前面
  for (const version of [9, 10]) {
    fs.writeFileSync(
      path.join(dir, `session.v${version}.jsonl`),
      `{"type":"session","id":"gen-${version}"}\n`,
    );
  }
  const result = await exportSessionArchive(root, 's1', out);
  assert.equal(result.ok, true);
  const files = readZip(result.filePath);
  const names = Object.keys(files);
  assert.equal(names.length, 1);
  // 选中哪一代，归档里就只有那一份
  assert.equal(names[0], 'sessions/s1/session.v10.jsonl');
  assert.ok(Buffer.from(files[names[0]]).toString('utf8').includes('gen-10'));
});

test('无后缀是第 0 代，新旧日志并存时只导出最高有效代次', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  const dir = writeSession(root, 'ws', 's1', { type: 'session', version: 0, id: 's1' }, []);
  const latest = '{"type":"session","version":4,"id":"s1"}\n';
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), latest);
  for (const name of ['session.v05.jsonl', 'session.v6.jsonl.tmp', 'session.v9007199254740992.jsonl']) {
    fs.writeFileSync(path.join(dir, name), 'invalid');
  }
  const result = await exportSessionArchive(root, 's1', out);
  assert.equal(result.ok, true);
  const files = readZip(result.filePath);
  assert.deepEqual(Object.keys(files), ['sessions/s1/session.v4.jsonl']);
  assert.equal(Buffer.from(files['sessions/s1/session.v4.jsonl']).toString('utf8'), latest);
});

test('同代次优先导出压缩日志，保留所有已写入的帧', async () => {
  const root = tempRoot();
  const dir = writeSession(root, 'ws', 's1', { type: 'session', version: 4, id: 's1' }, [
    { type: 'user/message', seq: 1, time: 1, data: { content: [] } },
  ]);
  fs.writeFileSync(path.join(dir, 'session.jsonl'), 'old');
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), 'plain');
  const result = await exportSessionArchive(root, 's1', path.join(root, 'out'));
  assert.equal(result.ok, true);
  const files = readZip(result.filePath);
  assert.deepEqual(Object.keys(files), ['sessions/s1/session.v4.jsonl']);
  assert.match(Buffer.from(files['sessions/s1/session.v4.jsonl']).toString('utf8'), /user\/message/);
});

test('同名导出已存在时不覆盖，改用带序号的名称', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  writeSession(root, 'ws', 's2', { type: 'session', version: 0, id: 's2' }, []);
  const first = await exportSessionArchive(root, 's2', out);
  const second = await exportSessionArchive(root, 's2', out);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.filePath, second.filePath);
  assert.ok(fs.existsSync(first.filePath));
  assert.ok(fs.existsSync(second.filePath));
});

test('同一会话并发导出两次，各自拿到独立文件且都完整', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  writeSession(root, 'ws', 's4', { type: 'session', version: 0, id: 's4' }, [
    { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' } } },
  ]);
  const [first, second] = await Promise.all([
    exportSessionArchive(root, 's4', out),
    exportSessionArchive(root, 's4', out),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.filePath, second.filePath);
  // 两份归档都能解开且内容一致，证明谁也没有覆盖谁
  const linesOf = (result) =>
    Buffer.from(readZip(result.filePath)['sessions/s4/session.jsonl'])
      .toString('utf8')
      .split('\n')
      .filter(Boolean);
  assert.deepEqual(linesOf(first), linesOf(second));
});

test('会话尚未落盘时返回明确失败而不是空压缩包', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  const result = await exportSessionArchive(root, 'missing', out);
  assert.equal(result.ok, false);
  assert.ok(result.message.includes('未找到'));
});

test('最新日志中间帧损坏时原样打包，不退回旧代次或丢弃后续内容', async () => {
  const root = tempRoot();
  const out = path.join(root, 'out');
  const header = zlib.zstdCompressSync(
    Buffer.from('{"type":"session","version":4,"id":"s5","origin":"subagent","parentSession":"parent"}\n'),
  );
  // 高冗余内容保证是真压缩块；翻转帧头的内容尺寸字节——边界结构仍可
  // 解析，但解压器校验内容尺寸与实际不符会报数据损坏
  const middle = zlib.zstdCompressSync(
    Buffer.from(`${JSON.stringify({ type: 'user/message', pad: 'A'.repeat(2000) })}\n`),
  );
  const corrupted = Buffer.from(middle);
  corrupted[6] ^= 0xff;
  // 前置断言：坏帧必须真的解压失败，否则测试构造失效需调整
  assert.throws(() => zlib.zstdDecompressSync(corrupted));
  const tail = zlib.zstdCompressSync(
    Buffer.from('{"type":"assistant/message"}\n'),
  );
  const dir = path.join(root, 'ws', 's5');
  fs.mkdirSync(dir, { recursive: true });
  const onDisk = Buffer.concat([header, corrupted, tail]);
  fs.writeFileSync(path.join(dir, 'session.jsonl'), '{"type":"session","version":0,"id":"s5"}\n');
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), onDisk);

  const result = await exportSessionArchive(root, 's5', out);
  assert.equal(result.ok, true);
  assert.equal(result.oversized, true);
  const names = Object.keys(readZip(result.filePath));
  assert.equal(names.length, 1);
  assert.equal(names[0], 'sessions/s5/session.v4.jsonl.zstd');
  // 归档里是磁盘上的原始字节，头部之后的完好尾帧一点不丢
  assert.deepEqual(Buffer.from(readZip(result.filePath)[names[0]]), onDisk);

  // 从父会话导出时，只要首帧能确认子代理归属，也要保留完整损坏日志。
  writeSession(root, 'ws', 'parent', { type: 'session', version: 4, id: 'parent' }, []);
  const parent = await exportSessionArchive(root, 'parent', out);
  assert.equal(parent.ok, true);
  assert.equal(parent.sessionCount, 2);
  assert.equal(parent.oversized, true);
  assert.deepEqual(Buffer.from(readZip(parent.filePath)[names[0]]), onDisk);
});

/** 读出 ZIP 内的全部文件（用 fflate 解包，不依赖 cwd，测试并行时也稳定）。 */
function readZip(filePath) {
  const { unzipSync } = require('fflate');
  return unzipSync(new Uint8Array(fs.readFileSync(filePath)));
}
