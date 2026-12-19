/* Couple Memory — caché en vivo sobre Firestore.
 *
 * Misma interfaz que el store de data.js (add/get/set/update/delete/query), pero:
 *  - Mantiene en memoria las colecciones de la casa con escuchas (onSnapshot). Al reabrir la app, Firestore
 *    entrega primero lo que tiene en la caché del teléfono, así que la pantalla aparece al instante y se
 *    actualiza sola cuando llega lo del servidor.
 *  - Las lecturas se resuelven en memoria (sin viajes al servidor).
 *  - Las escrituras se aplican en memoria al momento y se mandan a Firestore en segundo plano
 *    (Firestore las encola si no hay conexión). Si el servidor las rechaza, se avisa con onWriteError
 *    y la próxima actualización de la escucha deja los datos como estaban.
 *  - Para no leer el historial completo cada vez, algunas colecciones se escuchan por "ventana"
 *    (eventos desde el mes anterior, tareas pendientes, últimas 120 novedades…). Lo que queda afuera
 *    (meses viejos, tareas hechas) se consulta al servidor como antes.
 *
 * No depende de Firebase: recibe un "backend" (ver firebase.js), así se puede probar en Node.
 *   backend.subscribe(col, {filters, order, desc, limit}, onDocs(docs), onError(err)) -> unsubscribe()
 *   backend.newId(col) -> id     backend.set/update/delete(...) -> Promise     backend.get/query(...) -> Promise
 */

const OPS = {
  "==": (a, b) => a === b || (a === undefined && b === null),
  ">=": (a, b) => a != null && a >= b, "<=": (a, b) => a != null && a <= b,
  ">": (a, b) => a != null && a > b, "<": (a, b) => a != null && a < b,
  in: (a, b) => b.includes(a),
};
const matches = (d, filters = []) => filters.every(([f, op, v]) => OPS[op](d[f], v));
const has = (filters, field, op, pred) => filters.some(([f, o, v]) => f === field && o === op && pred(v));
const clone = (d) => (d == null ? d : structuredClone(d));

// Novedades que se mantienen en vivo. Cada apertura de la app las lee (cuenta como lecturas de Firestore).
export const ACTIVITY_WINDOW = 120;

/** Ventanas por colección. `today` = "AAAA-MM-DD" en la zona de la casa. */
export function defaultSpecs(today) {
  const [y, m] = today.split("-").map(Number);
  const pm = m === 1 ? [y - 1, 12] : [y, m - 1];
  const from = `${pm[0]}-${String(pm[1]).padStart(2, "0")}-01`;      // eventos desde el mes anterior
  return {
    config: {}, meta: {}, seen: {}, items: {}, holidays: {},
    events: {
      filters: [["date", ">=", from]],
      covers: (f) => has(f, "date", ">=", (v) => v >= from) || has(f, "template_id", "==", () => true),
    },
    tasks: { filters: [["done", "==", false]], covers: (f) => has(f, "done", "==", (v) => v === false) },
    reminders: { filters: [["sent", "==", false]], covers: (f) => has(f, "sent", "==", (v) => v === false) },
    templates: { filters: [["active", "==", true]], covers: (f) => has(f, "active", "==", (v) => v === true) },
    activity: {
      order: "seq", desc: true, limit: ACTIVITY_WINDOW,
      // si la ventana está llena y piden algo anterior a lo que tenemos, va al servidor
      covers: (f, info) => {
        const after = f.find(([k, o]) => k === "seq" && (o === ">" || o === ">="));
        return !after || info.size < ACTIVITY_WINDOW || after[2] >= info.min("seq");
      },
    },
  };
}

export class LiveStore {
  constructor(backend, specs, { onWriteError = (e) => console.error(e), onChange = () => {} } = {}) {
    this.b = backend;
    this.specs = specs;
    this.onWriteError = onWriteError;
    this.onChange = onChange;
    this.live = new Map();          // col -> { docs: Map, ready: Promise, unsub }
    this.pending = 0;               // escrituras sin confirmar
  }

  /** Arranca las escuchas (todas o las indicadas). */
  start(cols = Object.keys(this.specs)) { for (const c of cols) this._ensure(c); return this; }

  stop() {
    for (const l of this.live.values()) { try { l.unsub?.(); } catch { /* nada */ } }
    this.live.clear();
  }

  _ensure(col) {
    if (!(col in this.specs)) return null;
    let l = this.live.get(col);
    if (l) return l;
    l = { docs: new Map(), loaded: false };
    const spec = this.specs[col];
    l.ready = new Promise((resolve, reject) => {
      l.unsub = this.b.subscribe(col, spec, (docs) => {
        const next = new Map();
        for (const d of docs) { const { id, ...data } = d; next.set(id, data); }
        l.docs = next;
        if (!l.loaded) { l.loaded = true; resolve(); } else this.onChange(col);
      }, (err) => {
        if (!l.loaded) reject(err);
        else this.onWriteError(err);
        this.live.delete(col);       // se reintenta en el próximo uso
      });
    });
    l.ready.catch(() => {});
    this.live.set(col, l);
    return l;
  }

  _info(l) {
    return { size: l.docs.size, min: (f) => Math.min(...[...l.docs.values()].map((d) => d[f]).filter((v) => v != null)) };
  }

  /** ¿La colección está en vivo y la consulta cae dentro de su ventana? */
  _covers(col, l, filters) {
    const spec = this.specs[col];
    return !spec.covers || spec.covers(filters, this._info(l));
  }

  _complete(col) {   // la ventana trae la colección completa (sin filtros ni límite)
    const s = this.specs[col];
    return s && !s.filters && !s.limit;
  }

  async get(col, id) {
    const l = this._ensure(col);
    if (l) {
      await l.ready;
      const d = l.docs.get(String(id));
      if (d) return { ...clone(d), id: String(id) };
      if (this._complete(col)) return null;
    }
    return this.b.get(col, id);
  }

  async query(col, filters = [], order = null, desc = false, limit = null) {
    const l = this._ensure(col);
    if (!l) return this.b.query(col, filters, order, desc, limit);
    await l.ready;
    if (!this._covers(col, l, filters)) return this.b.query(col, filters, order, desc, limit);
    let out = [];
    for (const [id, d] of l.docs) if (matches(d, filters)) out.push({ ...clone(d), id });
    if (order) out.sort((a, b) => (a[order] > b[order] ? 1 : a[order] < b[order] ? -1 : 0) * (desc ? -1 : 1));
    return limit ? out.slice(0, limit) : out;
  }

  /* ---------------- escrituras: al instante en memoria, a Firestore en segundo plano */
  _bg(promise) {
    this.pending++;
    promise.catch((e) => this.onWriteError(e)).finally(() => { this.pending--; });
  }
  _local(col) { return this.live.get(col) || null; }

  async add(col, data) {
    const id = this.b.newId(col);
    this._local(col)?.docs.set(id, clone(data));
    this._bg(this.b.set(col, id, data, false));
    return id;
  }

  async set(col, id, data, merge = false) {
    const l = this._local(col);
    if (l) l.docs.set(String(id), merge && l.docs.has(String(id)) ? { ...l.docs.get(String(id)), ...clone(data) } : clone(data));
    this._bg(this.b.set(col, String(id), data, merge));
  }

  async update(col, id, data) {
    const l = this._local(col);
    if (l && l.docs.has(String(id))) {
      Object.assign(l.docs.get(String(id)), clone(data));
      this._bg(this.b.update(col, String(id), data));
      return true;
    }
    return this.b.update(col, String(id), data);      // fuera de la ventana: se espera al servidor
  }

  async delete(col, id) {
    const l = this._local(col);
    if (l && (l.docs.has(String(id)) || this._complete(col))) {
      const existed = l.docs.delete(String(id));
      if (existed) this._bg(this.b.delete(col, String(id)));
      return existed;
    }
    return this.b.delete(col, String(id));
  }
}
