import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, writeFile, rm, rename, link } from 'node:fs/promises';
import { createPreview } from '../runtime/preview.mjs';

const call = (p, op, fields) => p.command({ v: 1, op, ...fields });
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'fold-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('目录只发有限显示数据；拒绝路径、隐藏文件、硬链接、超限及无效 UTF-8', async t => {
  const root = await setup(t);
  for (const [name, body] of Object.entries({ 'file.md': '正文', '.private.txt': '私有', 'test.exe': 'x',
    'big.txt': Buffer.alloc(131073), 'binary.txt': Buffer.from([255]), 'link.md': 'x' })) {
    await writeFile(join(root, name), body);
  }
  await link(join(root, 'link.md'), join(root, 'other.md'));
  const p = createPreview(() => root);
  assert.equal((await call(p, 'workspace', { path: root })).error, 'INVALID');
  const list = await call(p, 'workspace');
  assert.deepEqual(list.files.map(f => f.name).sort(), ['binary.txt', 'file.md']);
  assert(!JSON.stringify(list).includes('正文'));
  const id = list.files.find(f => f.name === 'file.md').id;
  assert.equal((await call(p, 'open', { id })).text, '正文');
  assert.equal((await call(p, 'open', { id: '../file.md' })).error, 'REVOKED');
  assert.equal((await call(p, 'open', { id: list.files.find(f => f.id !== id).id })).error, 'UNAVAILABLE');
  await rename(join(root, 'file.md'), join(root, 'saved.md'));
  await writeFile(join(root, 'file.md'), 'replacement');
  assert.equal((await call(p, 'open', { id })).error, 'UNAVAILABLE');
});

test('换目录撤回旧键；撤权优先于未返回读取和选择；关闭后不可再用', async t => {
  const root = await setup(t);
  await writeFile(join(root, 'x.md'), 'secret');
  const pending = Promise.withResolvers();
  let selected = root;
  const p = createPreview(() => selected);
  const first = (await call(p, 'workspace')).files[0];
  const second = (await call(p, 'workspace')).files[0];
  assert.equal((await call(p, 'open', first)).error, 'INVALID');
  assert.equal((await call(p, 'open', { id: first.id })).error, 'REVOKED');
  const reading = call(p, 'open', { id: second.id });
  await call(p, 'clear');
  assert.equal((await reading).error, 'REVOKED');
  selected = pending.promise;
  const picking = call(p, 'workspace');
  assert.equal((await call(p, 'image')).error, 'BUSY');
  await call(p, 'clear');
  pending.resolve(root);
  assert.equal((await picking).error, 'REVOKED');
  p.close();
  assert.equal((await call(p, 'workspace')).error, 'REVOKED');
});

test('图片选择取消不读盘；拒绝伪 PNG、过大尺寸和超大文件', async t => {
  const root = await setup(t);
  let path;
  const p = createPreview(() => path);
  assert.deepEqual(await call(p, 'image'), { cancelled: true });
  path = join(root, 'a.png');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await writeFile(path, png);
  assert.deepEqual((await call(p, 'image')).bytes, png);
  png.writeUInt32BE(2049, 16);
  for (const content of [png, 'not png', Buffer.alloc(2 ** 21 + 1)]) {
    await writeFile(path, content);
    assert.equal((await call(p, 'image')).error, 'UNAVAILABLE');
  }
});
