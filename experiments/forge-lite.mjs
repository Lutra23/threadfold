import { links } from './forge-links.mjs';
import { bindReaders } from '../runtime/run-tools.mjs';
import { pathToFileURL } from 'node:url';

// Synthetic snapshot only. Never evaluate source or resolve host paths.
const base = new Map([
  ['total.js', 'export function total({ price, count }) {\n  return price * count;\n}'],
  ['cart.js', "import { total as compute } from './total.js';\nexport function checkout(item) {\n  return compute({ price: item.price, quantity: item.count });\n}"],
  ['other.js', 'export function total(n) { return n; }'],
  ['example.js', "import { checkout } from './cart.js';\nconsole.log(checkout({ price: 12, count: 2 })); // expected 24"]
]);
const manual = 'For a compact caller audit use forge_query({symbol,view:"missing"}) without terms. Unknown or skipped sites need inspection; defaults may make missing keys optional. Optionally add symbol to forge_query to compare all same-name exports with direct callers. Use forge_query with 1–4 literal terms to compare matching lines across files. Shared matches appear once. Check caller keys against destructured parameters. Text matches are not proven call sites. Use forge_links(path, name) on the defining module to compare destructured keys and direct imported call arguments.';
const string = { type: 'string', minLength: 1, maxLength: 64 };
const valid = t => typeof t === 'string' && t.trim() && t.length <= 64;
const schema = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export function query(files, terms, symbol, view = 'full') {
  if (!['full','missing'].includes(view)) throw Error('INVALID');
  if (view === 'missing') {
    if (!valid(symbol) || terms !== undefined) throw Error('INVALID');
    const rows = [...files.keys()].map(path => links(files,path,symbol)).filter(r => r.status === 'OK');
    const summaries = rows.map(({definition, calls, skipped}) => {
      const candidates = [], unknown = [];
      for (const {file,line,supplied} of calls) {
        if (!definition.destructured || !supplied) { unknown.push({file,line}); continue; }
        const missing = definition.destructured.filter(k => !supplied.includes(k) && !definition.defaults?.includes(k));
        if (missing.length) candidates.push({file,line,missing,supplied});
      }
      return {definition, total: calls.length, skipped, candidates, unknown};
    });
    return {status: rows.length ? 'OK' : 'NO_SYMBOL', scope: rows[0]?.scope, summaries};
  }
  if (symbol !== undefined && !valid(symbol)) throw Error('INVALID');
  if (!Array.isArray(terms) || !terms.length || terms.length > 4 || !terms.every(valid)) throw Error('INVALID');
  const hits = [];
  for (const [path, source] of files) {
    source.split('\n').forEach((text, i) => {
      if (terms.some(t => text.includes(t))) hits.push({ path, line: i + 1, text });
    });
  }
  const matches = symbol === undefined ? [] : [...files.keys()]
    .map(path => links(files, path, symbol)).filter(row => row.status === 'OK');
  return { hits, ...(symbol === undefined ? {} : { matches }), status: hits.length || matches.length ? 'OK' : 'NO_MATCH' };
}

// One instance per turn. Host binds topic; the model cannot supply one.
export function openDemo(topic, multi = false) {
  const files = new Map(base);
  if (multi) for (let i = 1; i <= 12; i++) {
    const key = [4, 9].includes(i) ? 'units' : 'count';
    files.set(`channel${i}.js`, `import { total as cost${i} } from './total.js';\nexport function quote(item) { return cost${i}({ price: item.price, ${key}: item.count }); }`);
  }
  if (!valid(topic)) throw Error('INVALID_TOPIC');
  const shown = new Set();
  const events = [];
  let active = true, learned = false;
  function record(tool, result) {
    const hints = [];
    function once(id, text) {
      if (!shown.has(id)) { shown.add(id); hints.push(text); }
    }
    if (tool === 'ability_read') learned = true;
    if (!learned) once('discover', 'For combined queries see ability_read(name=forge).');
    if (result.status === 'NO_MATCH') once('miss', 'Try a shorter literal identifier, not a regex.');
    if (events.length === 13) once('budget', '14 calls used. Summarize the available evidence soon.');
    events.push({ tool, status: result.status, hints });
    return JSON.stringify(hints.length ? { ...result, hints } : result);
  }
  function reader(name, description, fields, run, required = Object.keys(fields)) {
    return { name, description, parameters: { ...schema(fields), required }, async read(args, signal) {
      signal.throwIfAborted();
      if (!active) throw Error('REVOKED');
      if (events.length >= 16) throw Error('BUDGET');
      if (!args || Array.isArray(args) || typeof args !== 'object' || Object.keys(args).some(k => !Object.hasOwn(fields,k)) || !required.every(k => Object.hasOwn(args, k))) throw Error('INVALID');
      return record(name, run(args));
    } };
  }
  const readers = [
    reader('forge_files', 'List synthetic project files.', {}, () => ({ status: 'OK', files: [...files.keys()] })),
    reader('forge_read', 'Read one snapshot file.', { path: string }, ({path}) => files.has(path) ? { status: 'OK', source: files.get(path) } : { status: 'NOT_AVAILABLE' }),
    reader('forge_search', 'Find literal text.', { text: string }, ({text}) => query(files, [text])),
    reader('forge_links', 'Compare an exported function and direct named import callers, including aliases.', { path: string, name: string }, ({path,name}) => links(files,path,name)),
    reader('forge_query', 'Default full: supply terms, optionally symbol to join definitions and callers. For missing destructured keys across callers use view=missing with symbol only. Candidates, not proven bugs.', { terms: { type: 'array', minItems: 1, maxItems: 4, items: string }, symbol: string, view: {type:'string', enum:['full','missing']} }, ({terms,symbol,view}) => query(files,terms,symbol,view), []),
    reader('ability_read', 'Read the Forge investigation guide.', { name: { type: 'string', enum: ['forge'] } }, ({name}) => {
      if (name !== 'forge') throw Error('INVALID');
      return { status: 'OK', manual };
    })
  ];
  return { readers, revoke() { active = false; }, state: () => ({ topic, project: 'cart-demo', goal: 'Investigate checkout totals', remaining: active ? 16 - events.length : 0, lastTool: events.at(-1)?.tool ?? null, active, events: structuredClone(events) }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const demo = openDemo('demo');
  const tools = bindReaders(demo.readers, { config: {baseUrl:'http://127.0.0.1'}, authorize() {} });
  for (const [name,args] of [['forge_search',{text:'total('}],['ability_read',{name:'forge'}],['forge_query',{terms:['total','price','count']}],['forge_links',{path:'total.js',name:'total'}]]) {
    const result = await tools.find(t => t.name === name).execute(name,args,new AbortController().signal);
    console.log(name, result.content[0].text);
  }
  demo.revoke();
  console.log(demo.state());
}
