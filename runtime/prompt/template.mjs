const start = '<---VCP记忆思维区Start--->';
const end = '<---VCP记忆思维区End--->';
const token = /<---VCP记忆思维区(?:Start|End)--->|\{\{([\p{L}\p{N}_-]{1,64})\}\}|\{\{/gu;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const clock = new Set(['Date', 'Today', 'Time']);
const maxBytes = 128 * 1024;
const fail = code => { throw new Error(code); };

export function isBindingName(name) {
  return typeof name === 'string' && /^[\p{L}\p{N}_-]{1,64}$/u.test(name) && !reserved.has(name) && !clock.has(name);
}

function checked(text) {
  if (typeof text !== 'string' || !text.isWellFormed()) fail('INVALID_PROMPT');
  if (Buffer.byteLength(text) > maxBytes) fail('PROMPT_LIMIT');
  return text;
}

// Only trusted main-process registrations. Providers are capabilities, not templates.
export function createPrompt({ system, variables = {}, data = {}, resources,
  timeZone = 'Asia/Shanghai', now = () => new Date() }) {
  checked(system);
  if (!system.trim() || typeof now !== 'function' || typeof timeZone !== 'string') fail('INVALID_PROMPT');
  const bindings = new Map();
  for (const [source, type] of [[variables, 'string'], [data, 'function']]) {
    for (const [name, value] of Object.entries(source)) {
      if (!isBindingName(name) || bindings.has(name) || typeof value !== type) fail('INVALID_PROMPT');
      bindings.set(name, type === 'string' ? checked(value) : value);
    }
  }
  const lifetime = resources?.signal;
  if (resources !== undefined && (!(lifetime instanceof AbortSignal) || typeof resources.read !== 'function')) {
    fail('INVALID_PROMPT');
  }

  async function expand(signal) {
    const values = new Map();
    const stack = new Set();
    const head = [], tail = [];
    let instant, references = 0, scanned = 0, written = 0;
    function append(target, text) {
      written += Buffer.byteLength(text);
      if (written > maxBytes) fail('PROMPT_LIMIT');
      target.push(text);
    }
    function time(name) {
      if (!instant) {
        try { instant = new Date(now().getTime()); } catch { fail('INVALID_PROMPT'); }
        if (!Number.isFinite(instant.getTime())) fail('INVALID_PROMPT');
      }
      try {
        if (name === 'Time') return instant.toLocaleTimeString('zh-CN', { timeZone });
        if (name === 'Today') return instant.toLocaleDateString('zh-CN', { timeZone, weekday: 'long' });
        return instant.toLocaleDateString('zh-CN', { timeZone });
      } catch { fail('INVALID_PROMPT'); }
    }
    async function resolve(name, target) {
      if (++references > 256 || stack.size >= 8) fail('PROMPT_LIMIT');
      if (stack.has(name)) fail('PROMPT_CYCLE');
      const binding = bindings.get(name);
      const external = typeof binding === 'function';
      if (external && target !== tail) fail('INVALID_PROMPT');
      if (!values.has(name)) {
        let value;
        if (clock.has(name)) value = time(name);
        else if (typeof binding === 'string') value = binding;
        else {
          if (!external && !resources) fail('PROMPT_UNAVAILABLE');
          try {
            value = external ? await binding({ signal }) : await resources.read(name, { signal });
          } catch { fail('PROMPT_UNAVAILABLE'); }
          signal.throwIfAborted();
        }
        values.set(name, checked(value));
      }
      const value = values.get(name);
      if (external || clock.has(name)) return append(target, value);
      // Cache the raw source, never rescan assembled text or provider output.
      stack.add(name);
      await visit(value, target);
      stack.delete(name);
    }
    async function visit(text, base) {
      scanned += Buffer.byteLength(text);
      if (scanned > 2 * maxBytes) fail('PROMPT_LIMIT');
      let target = base, cursor = 0;
      for (const match of text.matchAll(token)) {
        signal.throwIfAborted();
        append(target, text.slice(cursor, match.index));
        cursor = match.index + match[0].length;
        if (match[0] === start && target === head) {
          if (tail.length) append(tail, '\n');
          target = tail;
        } else if (match[0] === end && base === head && target === tail) {
          target = head;
        } else if (match[1] && !reserved.has(match[1])) {
          await resolve(match[1], target);
        } else fail('INVALID_PROMPT');
      }
      if (target !== base) fail('INVALID_PROMPT');
      append(target, text.slice(cursor));
    }
    await visit(system, head);
    const stable = head.join('');
    if (!stable.trim()) fail('INVALID_PROMPT');
    return Object.freeze({ system: stable, tail: tail.join('') });
  }

  async function snapshot(caller) {
    const deadline = new AbortController();
    const signal = AbortSignal.any([caller, deadline.signal, ...(lifetime ? [lifetime] : [])]);
    const reason = () => lifetime?.aborted ? 'FORBIDDEN' : caller.aborted ? 'ABORTED' : 'PROMPT_TIMEOUT';
    if (signal.aborted) fail(reason());
    const cancel = Promise.withResolvers();
    const abort = () => cancel.reject(new Error(reason()));
    const timer = setTimeout(() => deadline.abort(), 3000);
    signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await Promise.race([cancel.promise, expand(signal)]);
      if (signal.aborted) fail(reason());
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  return Object.freeze({ snapshot, signal: lifetime });
}
