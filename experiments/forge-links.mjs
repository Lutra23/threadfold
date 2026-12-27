import { parse } from 'acorn';

// Deliberately narrow fixture grammar, not a general JS resolver.
export function links(files, path, name) {
  if (!files.has(path)) return { status: 'NOT_AVAILABLE' };
  const body = p => parse(files.get(p), { ecmaVersion: 2022, sourceType: 'module', locations: true }).body;
  const functions = p => body(p).map(n => n.type === 'ExportNamedDeclaration' ? n.declaration : null).filter(n => n?.type === 'FunctionDeclaration');
  const def = functions(path).find(f => f.id.name === name);
  if (!def) return { status: 'NO_SYMBOL' };
  const keys = obj => obj?.properties?.every(p => p.type === 'Property' && !p.computed && p.key.type === 'Identifier') ? obj.properties.map(p => p.key.name) : null;
  const defaults = def.params[0]?.properties?.filter(p => p.value?.type === 'AssignmentPattern' && !p.computed && p.key.type === 'Identifier').map(p => p.key.name) ?? [];
  const calls = [];
  let skipped = 0;
  for (const file of files.keys()) {
    for (const imp of body(file).filter(n => n.type === 'ImportDeclaration' && n.source.value === './' + path)) {
      for (const spec of imp.specifiers.filter(s => s.imported?.name === name)) {
        const alias = spec.local.name;
        for (const fn of functions(file)) {
          const [stmt] = fn.body.body;
          if (fn.body.body.length !== 1 || fn.id.name === alias || fn.params.some(p => p.type !== 'Identifier' || p.name === alias)) { skipped++; continue; }
          const call = stmt?.argument;
          if (stmt?.type !== 'ReturnStatement' || call?.type !== 'CallExpression' || call.callee.name !== alias) { skipped++; continue; }
          calls.push({ file, line: call.loc.start.line, caller: fn.id.name, alias, supplied: keys(call.arguments[0]) });
        }
      }
    }
  }
  return { status: 'OK', definition: { path, line: def.loc.start.line, name, destructured: keys(def.params[0]), ...(defaults.length ? { defaults } : {}) }, calls, skipped, scope: 'Flat snapshot: direct named imports and single-return exported callers only' };
}
