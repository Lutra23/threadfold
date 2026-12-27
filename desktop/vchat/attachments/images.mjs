// VCPChat attachmentSortable.js (CC BY-NC-SA 4.0), see ../workspace/SOURCES.md.
export function reorderArrayByMove(list, fromIndex, toIndex) {
  if (!Array.isArray(list)) return [];
  const len = list.length;
  if (len < 2) return [...list];
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return [...list];
  if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) return [...list];
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function images(root) {
  let cards = [];
  function sync() {
    root.replaceChildren(...cards);
    cards.forEach((card, i) => {
      const [left, right] = card.querySelectorAll('button');
      left.disabled = i === 0;
      right.disabled = i === cards.length - 1;
    });
  }
  async function add({ name, bytes }, valid) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    try {
      if (!valid()) return;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 160 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const card = document.createElement('figure');
      const label = document.createElement('figcaption');
      label.textContent = label.title = name;
      card.append(canvas, label);
      for (const [step, title, glyph] of [[-1, '前移', '←'], [1, '后移', '→'], [0, '移除', '×']]) {
        const action = document.createElement('button');
        action.textContent = glyph;
        action.ariaLabel = action.title = title + ' ' + name;
        action.onclick = () => {
          const i = cards.indexOf(card);
          if (i < 0) return;
          if (step) cards = reorderArrayByMove(cards, i, i + step);
          else { cards.splice(i, 1); canvas.width = 0; }
          sync();
          if (step) card.querySelector('button:not(:disabled)')?.focus();
        };
        card.append(action);
      }
      cards.push(card);
      sync();
    } finally { bitmap.close(); }
  }
  return { add, full: () => cards.length >= 8, clear() {
    for (const card of cards) card.querySelector('canvas').width = 0;
    cards = [];
    sync();
  } };
}
