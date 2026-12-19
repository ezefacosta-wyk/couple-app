// Backend falso para LiveStore: guarda en un MemoryStore y "escucha" como Firestore,
// con una demora configurable para simular el viaje al servidor.
import { MemoryStore } from "../../web/data.js";
const OPS = { "==": (a, b) => a === b || (a === undefined && b === null), ">=": (a, b) => a != null && a >= b,
  "<=": (a, b) => a != null && a <= b, ">": (a, b) => a != null && a > b, "<": (a, b) => a != null && a < b };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function fakeBackend(mem = new MemoryStore(), { rtt = 0 } = {}) {
  const subs = new Set();
  let n = 0;
  const stats = { server: 0 };
  async function snapshot(sub) {
    let docs = (await mem.query(sub.col, sub.spec.filters || [], sub.spec.order || null, !!sub.spec.desc, sub.spec.limit || null));
    sub.onDocs(docs);
  }
  const notify = (col) => { for (const s of subs) if (s.col === col) snapshot(s); };
  const server = async (fn) => { stats.server++; await sleep(rtt); return fn(); };
  return {
    mem, stats,
    subscribe(col, spec, onDocs, onError) {
      const sub = { col, spec, onDocs, onError };
      subs.add(sub);
      sleep(rtt).then(() => snapshot(sub));
      return () => subs.delete(sub);
    },
    newId: () => `f${String(++n).padStart(6, "0")}`,
    set: (c, id, d, merge) => server(async () => { await mem.set(c, id, d, merge); notify(c); }),
    update: (c, id, d) => server(async () => { await mem.update(c, id, d); notify(c); return true; }),
    delete: (c, id) => server(async () => { const r = await mem.delete(c, id); notify(c); return r; }),
    get: (c, id) => server(() => mem.get(c, id)),
    query: (c, f, o, d, l) => server(() => mem.query(c, f, o, d, l)),
  };
}
