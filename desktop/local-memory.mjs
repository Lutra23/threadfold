// Lexical matching only. Keep source metadata out of the model prompt.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
export function localMemory(name, text) {
  const rows = text.split(/\r?\n/);
  let lines = null;
  function recall(query, signal) {
    signal.throwIfAborted();
    const terms = new Set();
    for (const { segment, isWordLike } of words.segment(query.slice(0, 2048).toLowerCase())) {
      if (isWordLike && segment.length >= 2) terms.add(segment);
      if (terms.size === 24) break;
    }
    const hits = [];
    for (let i = 0; terms.size && i < rows.length && hits.length < 3; i++) {
      const row = rows[i];
      if (!row || Buffer.byteLength(row) > 1024) continue;
      const lower = row.toLowerCase();
      if (Array.from(terms).some(term => lower.includes(term))) hits.push(i + 1);
    }
    lines = hits;
    return hits.map(n => rows[n - 1]).join('\n');
  }
  recall.status = () => ({ name, lines: lines?.slice() ?? null });
  return recall;
}
