import assert from 'node:assert/strict';
import { openDemo } from './forge-lite.mjs';

// Scripted plans, known targets. Measures reader payloads, not model turns or tokens.
async function measure(plan) {
  const demo = openDemo('compare', true);
  const rows = [];
  let bytes = 0;
  try {
    for (const [name, args] of plan) {
      const raw = await demo.readers.find(r => r.name === name).read(args, AbortSignal.timeout(2000));
      bytes += Buffer.byteLength(raw);
      rows.push(JSON.parse(raw));
      assert.equal(rows.at(-1).status, 'OK');
    }
    console.log(`${plan.length} calls, ${bytes} UTF-8 bytes (including first hint)`);
    return rows;
  } finally { demo.revoke(); }
}
const terms = ['price', 'quantity'];
const link = path => ['forge_links', { path, name: 'total' }];
console.log('Separate search and links:');
const [a,b,...matches] = await measure([...terms.map(text => ['forge_search',{text}]), link('total.js'), link('other.js')]);
console.log('Joined query:');
const [joined] = await measure([['forge_query',{terms,symbol:'total'}]]);
const canonical = hits => [...new Set(hits.map(h => JSON.stringify(h)))].sort();
assert.deepEqual(canonical(joined.hits), canonical([...a.hits,...b.hits]));
assert.equal(joined.hits.length, canonical(joined.hits).length);
assert.deepEqual(joined.matches, matches);
console.log('Known target only (narrower task):');
const [direct] = await measure([link('total.js')]);
delete direct.hints;
assert.deepEqual(direct, matches[0]);
assert.equal(direct.calls.length, 13);
assert.equal(matches[1].calls.length, 0);
assert.deepEqual(direct.calls.filter(c => !c.supplied.includes('count')).map(c => `${c.file}:${c.line}`).sort(), ['cart.js:3','channel4.js:2','channel9.js:2']);
console.log('Verified equivalent evidence, 13 callers, 3 mismatches, distractor excluded.');
console.log('Missing-key audit across both definitions:');
const [audit] = await measure([['forge_query',{symbol:'total',view:'missing'}]]);
assert.deepEqual(audit.summaries, matches.map(({definition,calls,skipped}) => ({
  definition, total:calls.length, skipped, unknown:[],
  candidates:calls.filter(c=>!c.supplied.includes('count')).map(({file,line,supplied})=>({file,line,supplied,missing:['count']}))
})));
console.log('Verified identical audit targets and supplied keys.');