import test from 'node:test';
import assert from 'node:assert/strict';
import { query } from '../experiments/forge-lite.mjs';

test('notification audit distinguishes omitted defaults, aliases and unknown inputs', () => {
  const files = new Map([
    ['mail.js', 'export function send({recipient:to,retries=3}){}'],
    ['app.js', `import {send as post} from './mail.js';
export function ok(x){return post({recipient:x})}
export function wrong(x){return post({to:x})}
export function spread(x){return post({...x})}
export function variable(x){return post(x)}
export function shadow(post){return post({})}`]
  ]);
  const [r] = query(files, undefined, 'send', 'missing').summaries;
  assert.deepEqual(r.definition.defaults, ['retries']);
  assert.deepEqual(r.candidates, [{file:'app.js',line:3,missing:['recipient'],supplied:['to']}]);
  assert.deepEqual(r.unknown.map(x => x.line), [4,5]);
  assert.equal(r.skipped, 1);
});
