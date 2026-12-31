const { createHash } = require('node:crypto');

// Existing covers, reader links and IndexedDB records all use the published ID.
// Only inherit an unambiguous mapping from the published catalog, never from
// the local preview (which can contain unpublished files).
function bookIds(filenames, published = []) {
  const counts = new Map();
  const known = new Map();
  for (const { filename, id } of published) {
    counts.set(id, (counts.get(id) || 0) + 1);
    known.set(filename, id);
  }
  const result = new Map();
  const used = new Set();
  for (const name of filenames) {
    const old = known.get(name);
    const stable = old && counts.get(old) === 1 && /^[a-z0-9\u4e00-\u9fff_.-]+$/i.test(old)
      && old !== '.' && old !== '..' && !Object.hasOwn(Object.prototype, old);
    // The full, case-sensitive filename, including its extension, is the R2 key.
    const id = stable ? old : 'b-' + createHash('sha256').update(name).digest('hex').slice(0, 32);
    if (used.has(id) || (!stable && counts.has(id))) {
      throw new Error('Book ID collision. No covers or index were written.');
    }
    used.add(id);
    result.set(name, id);
  }
  return result;
}

module.exports = { bookIds };
