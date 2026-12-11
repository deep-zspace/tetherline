'use strict';
// Images from Claude sessions (attached photos, screenshots Claude reads, MCP results).
// Entries sent to phones carry a short reference instead of megabytes of base64; the phone
// fetches the bytes once with its device key and caches them. Bounded in-memory LRU.
const crypto = require('crypto');

const MAX_BYTES = 256 * 1024 * 1024;
const MAX_ITEMS = 2000;
const TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

class MediaStore {
  constructor() { this.items = new Map(); this.bytes = 0; }

  put(mediaType, base64) {
    const type = TYPES.has(mediaType) ? mediaType : 'image/png';
    const id = crypto.createHash('sha256').update(base64).digest('hex').slice(0, 32);
    const hit = this.items.get(id);
    if (hit) { this.items.delete(id); this.items.set(id, hit); return id; }   // refresh LRU position
    let buf;
    try { buf = Buffer.from(base64, 'base64'); } catch { return null; }
    if (!buf.length) return null;
    this.items.set(id, { type, buf });
    this.bytes += buf.length;
    while ((this.bytes > MAX_BYTES || this.items.size > MAX_ITEMS) && this.items.size) {
      const [k, v] = this.items.entries().next().value;
      this.items.delete(k); this.bytes -= v.buf.length;
    }
    return id;
  }

  get(id) { return this.items.get(id) || null; }

  /** Replace inline image data in normalized entries with references (returns new objects). */
  externalize(entries) {
    return entries.map(e => {
      if (!e.blocks.some(b => b.t === 'image' || (b.images && b.images.length))) return e;
      return {
        ...e,
        blocks: e.blocks.map(b => {
          if (b.t === 'image' && b.data) { const ref = this.put(b.media_type, b.data); return ref ? { t: 'image', ref, media_type: b.media_type } : { t: 'text', text: '[image]' }; }
          if (b.images && b.images.length) return { ...b, images: b.images.map(i => ({ ref: this.put(i.media_type, i.data), media_type: i.media_type })).filter(i => i.ref) };
          return b;
        }),
      };
    });
  }
}

module.exports = { MediaStore };
