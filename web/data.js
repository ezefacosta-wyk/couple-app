/* Couple Memory — capa de datos de la web.
 *
 * Reemplaza a la vieja API REST de la PC: resuelve las mismas rutas ("/events?month=…", "/shopping", …)
 * leyendo y escribiendo directo en Firestore. Es un port de app/repo.py, app/activity.py y la vieja app/api.py,
 * así la web y el bot (que corre en la PC) guardan los datos con el mismo formato.
 *
 * No depende de Firebase: recibe un "store" con la misma interfaz que app/store.py
 * (add/get/set/update/delete/query), así se puede probar con una base en memoria.
 */

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
  "septiembre", "octubre", "noviembre", "diciembre"];
const DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const LISTS = ["mensual", "urgente", "faltante"];
const OWNERS = ["a", "b", "ambos"];
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const RE_YM = /^\d{4}-\d{2}$/;
const pad = (n) => String(n).padStart(2, "0");

/* ---------------------------------------------------------------- fechas (en la zona de la casa) */
export function clock(tz, nowFn = () => new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const parts = () => Object.fromEntries(fmt.formatToParts(nowFn()).map((p) => [p.type, p.value]));
  return {
    ts() { const p = parts(); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`; },
    nowS() { return this.ts().slice(0, 16); },
    today() { return this.ts().slice(0, 10); },
    ym() { return this.ts().slice(0, 7); },
  };
}
const toUTC = (d, t = "00:00") => { const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return Date.UTC(y, m - 1, dd, h, mi); };
const fromUTC = (ms) => { const x = new Date(ms); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())} ${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}`; };
export const addDays = (iso, n) => fromUTC(toUTC(iso) + n * 864e5).slice(0, 10);
export const addMonths = (ym, n) => { let [y, m] = ym.split("-").map(Number); m += n; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1; return `${y}-${pad(m)}`; };
const daysInMonth = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const monthBounds = (ym) => [`${ym}-01`, `${ym}-${pad(daysInMonth(ym))}`];
export function calcRemindAt(d, t, minutes) {
  if (!d || minutes === null || minutes === undefined) return null;
  return fromUTC(toUTC(d, t || "09:00") - minutes * 60000);
}

/* ---------------------------------------------------------------- "leche x2, pan" -> ítems */
export function parseItems(text) {
  const out = [];
  for (const raw of String(text).split(/[,\n;]+/)) {
    let s = raw.replace(/^[ \-•*\t]+|[ \-•*\t]+$/g, "");
    if (!s) continue;
    let qty = "";
    const m = s.match(/\s+x\s?(\d+[\w.,]*)$/i);
    if (m) { qty = m[1]; s = s.slice(0, m.index).trim(); }
    if (s) out.push([s.charAt(0).toUpperCase() + s.slice(1), qty]);
  }
  return out;
}

/* ---------------------------------------------------------------- textos de actividad (igual que app/activity.py) */
const VERBS = {
  "event:created": ["agregó el evento", "📅"], "event:updated": ["modificó el evento", "✏️"], "event:deleted": ["borró el evento", "🗑️"],
  "template:created": ["creó el evento fijo", "🔁"], "template:deleted": ["dejó de repetir", "🔁"],
  "template:generated": ["Se generaron los eventos fijos de", "🔁"],
  "task:created": ["creó la tarea", "📌"], "task:updated": ["modificó la tarea", "✏️"], "task:done": ["completó", "✅"],
  "task:undone": ["reabrió la tarea", "↩️"], "task:deleted": ["borró la tarea", "🗑️"],
  "reminder:created": ["creó el recordatorio", "🔔"], "reminder:deleted": ["borró el recordatorio", "🗑️"],
  "item:created": ["agregó", "🛒"], "item:updated": ["editó", "✏️"], "item:checked": ["compró", "☑️"],
  "item:unchecked": ["desmarcó", "▫️"], "item:moved": ["pasó", "➡️"], "item:deleted": ["sacó", "🗑️"],
  "item:cleared": ["limpió los comprados de", "🧹"],
};

export function createApi({ store, members, meKey, tz = "America/Argentina/Buenos_Aires",
  notifyPartnerOnEvent = true, now } = {}) {
  const C = clock(tz, now);
  const member = (k) => members.find((m) => m.key === k);
  const partnerOf = (k) => (k === "a" ? "b" : "a");
  const nameOf = (k) => member(k)?.name || "Alguien";
  const me = member(meKey);
  if (!me) throw new HttpError(403, "Tu cuenta no está habilitada");
  const today = () => C.today();
  const currentYm = () => C.ym();
  const nextYm = () => addMonths(currentYm(), 1);

  function dateLabel(d) {
    const diff = Math.round((toUTC(d) - toUTC(today())) / 864e5);
    if (diff === 0) return "hoy";
    if (diff === 1) return "mañana";
    if (diff === -1) return "ayer";
    const x = new Date(toUTC(d));
    return `${DAYS[x.getUTCDay()]} ${pad(x.getUTCDate())}/${pad(x.getUTCMonth() + 1)}`;
  }
  const when = (d, t) => `${dateLabel(d)}${t ? " " + t : ""}`;
  function initialReminded(d, t, ra) {
    if (!ra) return true;                         // sin aviso: nada pendiente
    return `${d} ${t || "23:59"}` < C.nowS();      // no avisa cosas que ya pasaron
  }

  /* ---------------- meta (la escribe la PC) */
  const metaCache = new Map();
  async function metaGet(key) {
    if (!metaCache.has(key)) { const r = await store.get("meta", key); if (r) metaCache.set(key, r.value); else return null; }
    return metaCache.get(key);
  }
  const monthMaterialized = async (ym) => (await metaGet(`month:${ym}`)) !== null;

  /* ---------------- actividad */
  let lastSeq = 0;
  // número creciente: milisegundos × 1000 + azar, para que dos celulares en el mismo ms no choquen
  const nextSeq = () => (lastSeq = Math.max(Date.now() * 1000 + Math.floor(Math.random() * 1000), lastSeq + 1));
  const listLabel = (list, period) => {
    if (list === "mensual" && period) return `la lista de ${MONTHS[Number(period.slice(5, 7)) - 1]}`;
    if (list === "urgente") return "compras urgentes";
    if (list === "faltante") return "lo que se está terminando";
    return "compras";
  };
  const shopView = (list, period) => (list === "urgente" ? "shopping:urgent" : list === "faltante" ? "shopping:low"
    : period === currentYm() ? "shopping:current" : "shopping:next");

  async function log(kind, action, title, detail = "", refId = null, view = null, notify = null) {
    const seq = nextSeq();
    await store.add("activity", { seq, ts: C.ts(), actor: me.key, source: "web", kind, action,
      title: String(title || "").trim().slice(0, 200), detail: detail || "", ref_id: refId ? String(refId) : null,
      view, notify, notified: notify === null });
    return seq;
  }
  function describe(e) {
    const [verb, emoji] = VERBS[`${e.kind}:${e.action}`] || [e.action, "•"];
    const who = member(e.actor)?.name || "";
    const t = e.title, d = e.detail, k = e.kind, a = e.action;
    if (!e.actor) return [`${verb} ${t}`.trim(), emoji];
    let text;
    if (k === "item" && a === "created") text = `${who} agregó ${t} a ${d}`;
    else if (k === "item" && a === "deleted") text = `${who} sacó ${t} de ${d}`;
    else if (k === "item" && a === "moved") text = `${who} pasó ${t} a ${d}`;
    else if (k === "item" && a === "cleared") text = `${who} ${verb} ${d}`;
    else if (k === "item") text = `${who} ${verb} ${t}` + (d ? ` (${d})` : "");
    else text = `${who} ${verb} «${t}»` + (d ? ` · ${d}` : "");
    return [text, emoji];
  }
  const actRow = (d) => {
    const { notify, notified, seq, ...rest } = d;
    const e = { ...rest, id: seq };
    const [text, emoji] = describe(e);
    return { ...e, text, emoji, mine: e.actor === me.key };
  };
  const rawActivity = async (filters = [], desc = false, limit = null) =>
    (await store.query("activity", filters, "seq", desc, limit)).map(actRow);
  const lastActId = async () => { const r = await rawActivity([], true, 1); return r[0]?.id || 0; };
  const visible = (e) => !(e.actor === me.key && e.source === "web");
  async function activityAfter(after, limit = 100) {
    return (await rawActivity([["seq", ">", Number(after) || 0]])).filter(visible).slice(0, limit);
  }
  async function setSeen(upto) {
    upto = Math.min(Number(upto) || 0, await lastActId());
    const cur = (await store.get("seen", `${me.key}_web`))?.last_id || 0;
    const val = Math.max(cur, upto);
    await store.set("seen", `${me.key}_web`, { last_id: val, ts: C.ts() });
    return val;
  }

  /* ---------------- eventos y fijos */
  const evSort = (a, b) => (a.date + (a.time || "00:00") + (a.created_at || "")).localeCompare(b.date + (b.time || "00:00") + (b.created_at || ""));
  const eventsBetween = async (s, e) => (await store.query("events", [["date", ">=", s], ["date", "<=", e]])).sort(evSort);
  const listTemplates = async () => (await store.query("templates", [["active", "==", true]]))
    .sort((a, b) => a.day - b.day || (a.time || "").localeCompare(b.time || ""));
  const templateDate = (t, ym) => `${ym}-${pad(Math.min(Number(t.day), daysInMonth(ym)))}`;

  async function createEvent(f, createdBy, templateId = null) {
    const ra = calcRemindAt(f.date, f.time, f.remind_minutes);
    return store.add("events", { title: f.title.trim(), notes: f.notes || "", date: f.date, time: f.time || null,
      owner: f.owner || "ambos", remind_minutes: f.remind_minutes ?? null, remind_at: ra,
      reminded: initialReminded(f.date, f.time, ra), template_id: templateId ? String(templateId) : null,
      created_by: createdBy, created_at: C.ts() });
  }
  async function eventsForMonth(ym) {
    const [s, e] = monthBounds(ym);
    const evs = await eventsBetween(s, e);
    if (!(await monthMaterialized(ym)) && ym >= currentYm()) {
      for (const t of await listTemplates()) {
        evs.push({ id: null, virtual: true, template_id: t.id, title: t.title, notes: t.notes,
          date: templateDate(t, ym), time: t.time, owner: t.owner, remind_minutes: t.remind_minutes });
      }
      evs.sort((a, b) => (a.date + (a.time || "00:00")).localeCompare(b.date + (b.time || "00:00")));
    }
    return evs;
  }
  async function createTemplate(f, day) {
    const tid = await store.add("templates", { title: f.title.trim(), day, time: f.time || null, owner: f.owner || "ambos",
      remind_minutes: f.remind_minutes ?? null, notes: f.notes || "", active: true, created_by: me.key, created_at: C.ts() });
    const ym = currentYm();
    if (await monthMaterialized(ym)) {
      const d = templateDate({ day }, ym);
      if (d >= today()) await createEvent({ ...f, date: d }, me.key, tid);
    }
    return tid;
  }

  /* ---------------- tareas */
  async function listTasks(status = "pending", assignee = null) {
    let ts = status === "pending" ? await store.query("tasks", [["done", "==", false]])
      : status === "done" ? await store.query("tasks", [["done", "==", true]]) : await store.query("tasks");
    if (assignee) ts = ts.filter((t) => t.assignee === assignee || t.assignee === "ambos");
    if (status === "done") return ts.sort((a, b) => (b.done_at || "").localeCompare(a.done_at || "")).slice(0, 50);
    const k = (t) => `${t.due_date ? "0" + t.due_date : "1"}|${t.due_time || "23:59"}|${t.created_at || ""}`;
    return ts.sort((a, b) => k(a).localeCompare(k(b)));
  }
  const taskDetail = (assignee, d, t) => [assignee !== "ambos" ? `para ${nameOf(assignee)}` : "para los dos", d ? when(d, t) : ""].filter(Boolean).join(" · ");

  /* ---------------- compras */
  const openItems = (list, period) => store.query("items", [["list", "==", list], ["period", "==", period], ["checked", "==", false]]);
  async function listItems(list, period) {
    let items = await store.query("items", [["list", "==", list]]);
    const byC = (i) => i.created_at || "";
    if (list === "urgente") {
      const p = period || today();
      items = items.filter((i) => i.period === p || !i.checked);
      return items.sort((a, b) => (a.checked - b.checked) || (a.period || "").localeCompare(b.period || "") || byC(a).localeCompare(byC(b)));
    }
    if (list === "faltante") return items.sort((a, b) => (a.checked - b.checked) || byC(a).localeCompare(byC(b)));
    return items.filter((i) => i.period === period).sort((a, b) => (a.checked - b.checked) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }
  async function shoppingCounts() {
    const open = await store.query("items", [["checked", "==", false]]);
    const c = (l, p) => open.filter((i) => i.list === l && (p === undefined || i.period === p)).length;
    return { next: c("mensual", nextYm()), current: c("mensual", currentYm()), urgent: c("urgente"), low: c("faltante") };
  }
  function periodFor(list, period) {
    if (list === "faltante") return null;
    if (list === "urgente") return today();
    return period && RE_YM.test(period) ? period : nextYm();
  }

  /* ---------------- feriados */
  const holidaysBetween = (s, e) => store.query("holidays", [["date", ">=", s], ["date", "<=", e]], "date");
  const KIND = { inamovible: "Feriado", trasladable: "Feriado (trasladable)", puente: "Día no laborable (puente)",
    "no laborable": "Día no laborable", nolaborable: "Día no laborable" };

  /* ---------------- validación */
  function vdate(v, what = "fecha", required = false) {
    if (v === null || v === undefined || v === "") { if (required) throw new HttpError(422, `${what} requerida`); return null; }
    if (!RE_DATE.test(v) || fromUTC(toUTC(v)).slice(0, 10) !== v) throw new HttpError(422, "fecha inválida (YYYY-MM-DD)");
    return v;
  }
  function vtime(v, required = false) {
    if (v === null || v === undefined || v === "") { if (required) throw new HttpError(422, "hora requerida"); return null; }
    if (!RE_TIME.test(v)) throw new HttpError(422, "hora inválida (HH:MM)");
    return v;
  }
  function vtitle(v, max = 200) {
    const s = String(v ?? "").trim();
    if (!s) throw new HttpError(422, "Falta el título");
    if (s.length > max) throw new HttpError(422, `Máximo ${max} caracteres`);
    return s;
  }
  const vowner = (v) => (OWNERS.includes(v) ? v : "ambos");
  const need = async (col, id) => { const r = await store.get(col, id); if (!r) throw new HttpError(404, "No existe"); return r; };
  function eventBody(b) {
    const rm = b.remind_minutes;
    if (rm !== null && rm !== undefined && (!Number.isInteger(rm) || rm < 0 || rm > 43200)) throw new HttpError(422, "aviso inválido");
    return { title: vtitle(b.title), date: vdate(b.date, "fecha", true), time: vtime(b.time), owner: vowner(b.owner),
      remind_minutes: rm ?? null, notes: String(b.notes || ""), repeat_monthly: !!b.repeat_monthly };
  }
  function taskBody(b) {
    return { title: vtitle(b.title), assignee: vowner(b.assignee), due_date: vdate(b.due_date), due_time: vtime(b.due_time), notes: String(b.notes || "") };
  }

  /* ================================================================ rutas */
  const R = [];
  const route = (method, pattern, fn) => R.push([method, new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn]);

  route("GET", "/me", async () => ({ key: me.key, name: me.name, emoji: me.emoji, partner: partnerOf(me.key),
    today: today(), current_ym: currentYm(), next_ym: nextYm() }));

  route("GET", "/summary", async () => {
    const t = today();
    const tasks = await listTasks("pending");
    const hols = await holidaysBetween(t, addDays(t, 45));
    return { today: t, current_ym: currentYm(), next_ym: nextYm(),
      events_today: await eventsBetween(t, t),
      events_week: await eventsBetween(addDays(t, 1), addDays(t, 7)),
      tasks_due: tasks.filter((x) => x.due_date && x.due_date <= t), tasks_pending: tasks.length,
      urgent: (await listItems("urgente")).filter((i) => !i.checked),
      reminders: (await store.query("reminders", [["sent", "==", false]])).sort((a, b) => a.remind_at.localeCompare(b.remind_at)).slice(0, 10),
      shopping: await shoppingCounts(),
      holiday_today: hols.find((h) => h.date === t) || null, holidays_next: hols };
  });

  /* eventos */
  route("GET", "/events", async (q) => {
    const ym = q.month || currentYm();
    if (!RE_YM.test(ym)) throw new HttpError(400, "mes inválido");
    return { month: ym, events: await eventsForMonth(ym) };
  });
  route("POST", "/events", async (_q, body) => {
    const f = eventBody(body);
    const notify = (fixed) => notifyPartnerOnEvent
      ? { type: "event", target: partnerOf(me.key), title: f.title, date: f.date, time: f.time, owner: f.owner, fixed } : null;
    if (f.repeat_monthly) {
      const day = Number(f.date.slice(-2));
      const tid = await createTemplate(f, day);
      await log("template", "created", f.title, `todos los meses el día ${day}`, tid, "calendar", notify(true));
      return { template_id: tid };
    }
    const eid = await createEvent(f, me.key);
    await log("event", "created", f.title, when(f.date, f.time), eid, "calendar", notify(false));
    return store.get("events", eid);
  });
  route("GET", "/events/:id", async (_q, _b, p) => need("events", p.id));
  route("PUT", "/events/:id", async (_q, body, p) => {
    const cur = await need("events", p.id);
    const f = eventBody(body);
    const ra = calcRemindAt(f.date, f.time, f.remind_minutes);
    await store.update("events", p.id, { title: f.title, notes: f.notes, date: f.date, time: f.time, owner: f.owner,
      remind_minutes: f.remind_minutes, remind_at: ra, reminded: initialReminded(f.date, f.time, ra) });
    await log("event", "updated", f.title, when(f.date, f.time), p.id, "calendar");
    return { ...cur, ...(await store.get("events", p.id)) };
  });
  route("DELETE", "/events/:id", async (_q, _b, p) => {
    const ev = await need("events", p.id);
    await store.delete("events", p.id);
    await log("event", "deleted", ev.title, when(ev.date, ev.time), p.id, "calendar");
    return { ok: true };
  });

  /* feriados */
  route("GET", "/holidays", async (q) => {
    const ym = q.month || currentYm();
    if (!RE_YM.test(ym)) throw new HttpError(400, "mes inválido");
    const [s, e] = monthBounds(ym);
    const items = (await holidaysBetween(s, e)).map((h) => ({ ...h, label: KIND[(h.kind || "").toLowerCase()] || "Feriado" }));
    return { month: ym, holidays: items, last_sync: (await store.get("meta", "holidays_sync"))?.value || null };
  });
  route("POST", "/holidays/sync", async () => {
    // la descarga la hace la PC: se le deja un pedido y se espera la respuesta
    const reqTs = `${C.ts()}#${Math.random().toString(36).slice(2, 7)}`;
    await store.set("requests", "holsync", { ts: reqTs, by: me.key });
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const res = await store.get("meta", "holsync_result");
      if (res && res.request_ts === reqTs) {
        if (!res.ok) throw new HttpError(502, "No se pudo consultar la fuente de feriados (¿la PC sin internet?)");
        return { synced: res.synced, last_sync: res.at };
      }
    }
    throw new HttpError(504, "La PC no respondió: ¿está apagada o el bot detenido?");
  });

  /* fijos */
  route("GET", "/templates", async () => ({ templates: await listTemplates() }));
  route("DELETE", "/templates/:id", async (_q, _b, p) => {
    const t = await need("templates", p.id);
    await store.update("templates", p.id, { active: false });
    const t0 = today();
    for (const e of await store.query("events", [["template_id", "==", p.id]])) if (e.date >= t0) await store.delete("events", e.id);
    await log("template", "deleted", t.title, "", p.id, "calendar");
    return { ok: true };
  });

  /* tareas */
  route("GET", "/tasks", async (q) => ({ tasks: await listTasks(q.status || "pending", q.assignee || null) }));
  route("POST", "/tasks", async (_q, body) => {
    const f = taskBody(body);
    const ra = calcRemindAt(f.due_date, f.due_time, 0);
    const tid = await store.add("tasks", { ...f, remind_at: ra, reminded: initialReminded(f.due_date, f.due_time, ra),
      done: false, done_at: null, done_by: null, created_by: me.key, created_at: C.ts() });
    const notify = f.assignee !== me.key
      ? { type: "task_assigned", target: partnerOf(me.key), title: f.title, due_date: f.due_date, due_time: f.due_time } : null;
    await log("task", "created", f.title, taskDetail(f.assignee, f.due_date, f.due_time), tid, "tasks", notify);
    return store.get("tasks", tid);
  });
  route("PUT", "/tasks/:id", async (_q, body, p) => {
    await need("tasks", p.id);
    const f = taskBody(body);
    const ra = calcRemindAt(f.due_date, f.due_time, 0);
    await store.update("tasks", p.id, { ...f, remind_at: ra, reminded: initialReminded(f.due_date, f.due_time, ra) });
    await log("task", "updated", f.title, taskDetail(f.assignee, f.due_date, f.due_time), p.id, "tasks");
    return store.get("tasks", p.id);
  });
  route("POST", "/tasks/:id/toggle", async (_q, _b, p) => {
    const t = await need("tasks", p.id);
    const done = !t.done;
    await store.update("tasks", p.id, { done, done_at: done ? C.ts() : null, done_by: done ? me.key : null });
    const notify = done && t.created_by && t.created_by !== me.key && OWNERS.includes(t.created_by)
      ? { type: "task_done", target: t.created_by, title: t.title } : null;
    await log("task", done ? "done" : "undone", t.title, "", p.id, "tasks", notify);
    return store.get("tasks", p.id);
  });
  route("DELETE", "/tasks/:id", async (_q, _b, p) => {
    const t = await need("tasks", p.id);
    await store.delete("tasks", p.id);
    await log("task", "deleted", t.title, "", p.id, "tasks");
    return { ok: true };
  });

  /* recordatorios */
  route("GET", "/reminders", async () => ({ reminders: (await store.query("reminders", [["sent", "==", false]])).sort((a, b) => a.remind_at.localeCompare(b.remind_at)) }));
  route("POST", "/reminders", async (_q, b) => {
    const text = vtitle(b.text, 300), d = vdate(b.date, "fecha", true), t = vtime(b.time, true);
    const rid = await store.add("reminders", { text, remind_at: `${d} ${t}`, target: vowner(b.target), sent: false, created_by: me.key, created_at: C.ts() });
    await log("reminder", "created", text, when(d, t), rid, "tasks");
    return { id: rid };
  });
  route("DELETE", "/reminders/:id", async (_q, _b, p) => {
    const r = await need("reminders", p.id);
    await store.delete("reminders", p.id);
    await log("reminder", "deleted", r.text, "", p.id, "tasks");
    return { ok: true };
  });

  /* compras */
  const itemLabel = (it) => it.name + (it.qty ? ` ×${it.qty}` : "");
  route("GET", "/shopping", async (q) => {
    const list = LISTS.includes(q.list) ? q.list : "mensual";
    const p = periodFor(list, q.period);
    return { list, period: p, items: await listItems(list, p), counts: await shoppingCounts() };
  });
  route("POST", "/shopping", async (_q, b) => {
    if (!LISTS.includes(b.list)) throw new HttpError(422, "lista inválida");
    const items = parseItems(String(b.text || "").slice(0, 2000));
    if (!items.length) throw new HttpError(400, "Nada para agregar");
    const p = periodFor(b.list, b.period);
    const open = await openItems(b.list, p);
    const added = [];
    for (const [name, qty] of items) {
      const ex = open.find((i) => i.name.toLowerCase() === name.trim().toLowerCase());
      if (ex) {
        if (qty && ex.qty !== qty) { await store.update("items", ex.id, { qty }); ex.qty = qty; }
        added.push(ex); continue;
      }
      const id = await store.add("items", { name: name.trim(), qty: qty || "", list: b.list, period: p, checked: false,
        checked_by: null, added_by: me.key, created_at: C.ts() });
      const it = await store.get("items", id);
      open.push(it); added.push(it);
    }
    const names = added.map(itemLabel).join(", ");
    const notify = b.list === "urgente" ? { type: "urgent", target: partnerOf(me.key), names }
      : b.list === "faltante" ? { type: "low", target: partnerOf(me.key), names } : null;
    await log("item", "created", names, listLabel(b.list, p), null, shopView(b.list, p), notify);
    return { items: added };
  });
  route("PUT", "/shopping/:id", async (_q, b, p) => {
    const cur = await need("items", p.id);
    const name = b.name !== null && b.name !== undefined ? String(b.name).trim() || cur.name : cur.name;
    const qty = b.qty !== null && b.qty !== undefined ? String(b.qty).trim() : cur.qty;
    await store.update("items", p.id, { name, qty });
    const it = await store.get("items", p.id);
    await log("item", "updated", itemLabel(it), listLabel(it.list, it.period), p.id, shopView(it.list, it.period));
    return it;
  });
  route("POST", "/shopping/:id/toggle", async (_q, _b, p) => {
    const cur = await need("items", p.id);
    const checked = !cur.checked;
    await store.update("items", p.id, { checked, checked_by: checked ? me.key : null });
    const it = await store.get("items", p.id);
    // compras urgentes: avisarle a la pareja que ya se compró (o que se desmarcó y sigue pendiente)
    const notify = it.list === "urgente" ? { type: checked ? "bought" : "unbought", target: partnerOf(me.key), name: it.name } : null;
    await log("item", checked ? "checked" : "unchecked", it.name, listLabel(it.list, it.period), p.id, shopView(it.list, it.period), notify);
    return it;
  });
  route("POST", "/shopping/:id/move", async (_q, b, p) => {
    if (!LISTS.includes(b.list)) throw new HttpError(422, "lista inválida");
    const cur = await need("items", p.id);
    const per = periodFor(b.list, b.period);
    const dup = (await openItems(b.list, per)).find((i) => i.name.toLowerCase() === cur.name.toLowerCase() && i.id !== cur.id);
    let it;
    if (dup) { await store.delete("items", p.id); it = await store.get("items", dup.id); }
    else { await store.update("items", p.id, { list: b.list, period: per, checked: false, checked_by: null }); it = await store.get("items", p.id); }
    const notify = b.list === "urgente" ? { type: "moved_urgent", target: partnerOf(me.key), name: it.name } : null;
    await log("item", "moved", it.name, listLabel(it.list, it.period), it.id, shopView(it.list, it.period), notify);
    return it;
  });
  route("DELETE", "/shopping/:id", async (_q, _b, p) => {
    const it = await need("items", p.id);
    await store.delete("items", p.id);
    await log("item", "deleted", it.name, listLabel(it.list, it.period), p.id, shopView(it.list, it.period));
    return { ok: true };
  });
  route("POST", "/shopping/clear", async (_q, b) => {
    if (!LISTS.includes(b.list)) throw new HttpError(422, "lista inválida");
    const per = periodFor(b.list, b.period);
    const f = [["list", "==", b.list], ["checked", "==", true]];
    if (b.list === "mensual") f.push(["period", "==", per]);
    const items = await store.query("items", f);
    for (const i of items) await store.delete("items", i.id);
    if (items.length) await log("item", "cleared", `${items.length} ítems`, listLabel(b.list, per), null, shopView(b.list, per));
    return { deleted: items.length };
  });

  /* actividad */
  route("GET", "/activity/unseen", async () => {
    const seen = await store.get("seen", `${me.key}_web`);
    if (!seen) { const last = await setSeen(await lastActId()); return { items: [], last_id: last, since: null }; }
    return { items: await activityAfter(seen.last_id), last_id: await lastActId(), since: seen.ts || null };
  });
  route("GET", "/activity", async (q) => ({ items: await activityAfter(q.after || 0), last_id: await lastActId() }));
  route("GET", "/activity/recent", async (q) => {
    const limit = Math.min(Math.max(Number(q.limit) || 60, 1), 200);
    return { items: await rawActivity([], true, limit), last_id: await lastActId() };
  });
  route("POST", "/activity/seen", async (_q, b) => ({ last_id: await setSeen(b.last_id) }));

  /* ---------------------------------------------------------------- despacho */
  async function call(path, { method = "GET", body } = {}) {
    const [p, qs] = path.split("?");
    const q = Object.fromEntries(new URLSearchParams(qs || ""));
    for (const [m, re, fn] of R) {
      if (m !== method) continue;
      const hit = p.match(re);
      if (hit) return fn(q, body || {}, Object.fromEntries(Object.entries(hit.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)])));
    }
    throw new HttpError(404, `Ruta desconocida: ${method} ${p}`);
  }
  return { call, me, clock: C, parseItems };
}

/* ---------------------------------------------------------------- base en memoria (tests y modo demo) */
const OPS = { "==": (a, b) => a === b || (a === undefined && b === null), ">=": (a, b) => a != null && a >= b,
  "<=": (a, b) => a != null && a <= b, ">": (a, b) => a != null && a > b, "<": (a, b) => a != null && a < b,
  in: (a, b) => b.includes(a) };
export class MemoryStore {
  constructor() { this.data = {}; this.n = 0; }
  col(c) { return (this.data[c] ||= new Map()); }
  async add(c, d) { const id = `w${String(++this.n).padStart(6, "0")}`; this.col(c).set(id, structuredClone(d)); return id; }
  async get(c, id) { const d = this.col(c).get(String(id)); return d ? { ...structuredClone(d), id: String(id) } : null; }
  async set(c, id, d, merge = false) { const cur = this.col(c).get(String(id)); this.col(c).set(String(id), merge && cur ? { ...cur, ...structuredClone(d) } : structuredClone(d)); }
  async update(c, id, d) { const cur = this.col(c).get(String(id)); if (!cur) throw new HttpError(404, "No existe"); Object.assign(cur, structuredClone(d)); return true; }
  async delete(c, id) { return this.col(c).delete(String(id)); }
  async query(c, filters = [], order = null, desc = false, limit = null) {
    let out = [...this.col(c).entries()].filter(([, d]) => filters.every(([f, op, v]) => OPS[op](d[f], v)))
      .map(([id, d]) => ({ ...structuredClone(d), id }));
    if (order) out.sort((a, b) => (a[order] > b[order] ? 1 : a[order] < b[order] ? -1 : 0) * (desc ? -1 : 1));
    return limit ? out.slice(0, limit) : out;
  }
}
