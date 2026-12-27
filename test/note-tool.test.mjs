import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { approveNote } from '../desktop/note-tool.mjs';

test('note: reject ambiguous picks, invalid files and stale confirmation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fold-note-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const id = new AbortController().signal;
  const grants = {identity:()=>id, endpoint:()=> 'fixture', hasSource:()=>false, setSource:()=>assert.fail('unexpected grant')};
  const file = join(root, 'note.txt');
  const other = join(root, 'other.js');
  await writeFile(other, 'example');
  let paths = [file];
  const dialog = {showOpenDialog:async()=>({filePaths:paths}), showMessageBox:()=>assert.fail('unexpected confirmation')};
  const run = signal => approveNote(null, dialog, 'fixture', grants, signal);
  for (const text of ['  ', 'x'.repeat(65537)]) {
    await writeFile(file, text);
    await assert.rejects(run(), /UNAVAILABLE/);
  }
  paths = [other];
  await assert.rejects(run(), /UNAVAILABLE/);
  paths = [file, other];
  await run();
  paths = [file];
  await writeFile(file, 'x'.repeat(65536));
  const pending = new AbortController();
  dialog.showMessageBox = async () => { pending.abort(); return {response:1}; };
  await run(pending.signal);
  assert.ok(pending.signal.aborted);
});
