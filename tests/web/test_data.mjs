// Pruebas de web/data.js con base en memoria:  node tests/web/test_data.mjs [salida.json]
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { createApi, MemoryStore, parseItems, calcRemindAt, addMonths } from "../../web/data.js";
import { LiveStore, defaultSpecs } from "../../web/live-store.js";
import { fakeBackend } from "./fake-backend.mjs";

// LIVE=1: corre todo sobre la caché en vivo (live-store.js) en vez de la base en memoria directa
const LIVE = process.env.LIVE === "1";

const members = [{ key: "a", name: "Ezequiel", emoji: "🧉", email: "a@x.com" }, { key: "b", name: "Sofi", emoji: "🌻", email: "b@x.com" }];
const tz = "America/Argentina/Buenos_Aires";
const backing = new MemoryStore();
const todayStr = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const fb = LIVE ? fakeBackend(backing, { rtt: 5 }) : null;
const writeErrors = [];
const store = LIVE ? new LiveStore(fb, defaultSpecs(todayStr), { onWriteError: (e) => writeErrors.push(e) }).start() : backing;
const settle = async () => { if (LIVE) { while (store.pending) await new Promise((r) => setTimeout(r, 5)); await new Promise((r) => setTimeout(r, 30)); } };
const A = createApi({ store, members, meKey: "a", tz });
const B = createApi({ store, members, meKey: "b", tz });
const a = (p, o) => A.call(p, o), b = (p, o) => B.call(p, o);
const today = A.clock.today(), ym = A.clock.ym();
let n = 0; const ok = (msg) => { n++; console.log("✓", msg); };

// utilidades
assert.deepEqual(parseItems("leche x2, pan; 3 yogures\n- yerba x1kg"), [["Leche", "2"], ["Pan", ""], ["3 yogures", ""], ["Yerba", "1kg"]]);
assert.equal(calcRemindAt("2026-12-01", "00:30", 60), "2026-11-30 23:30");
assert.equal(calcRemindAt("2026-12-01", null, 0), "2026-12-01 09:00");
assert.equal(addMonths("2026-12", 1), "2027-01"); assert.equal(addMonths("2027-01", -1), "2026-12");
ok("utilidades");

const me = await a("/me");
assert.equal(me.key, "a"); assert.equal(me.partner, "b"); assert.equal(me.next_ym, addMonths(ym, 1));
ok("/me");

// primera visita: arranca sin historial
assert.deepEqual((await a("/activity/unseen")).items, []);

// eventos
const ev = await b("/events", { method: "POST", body: { title: "Cena", date: today, time: "23:59", owner: "ambos", remind_minutes: 60 } });
assert.equal(ev.remind_at.slice(11), "22:59"); assert.equal(ev.reminded, false); assert.equal(ev.created_by, "b");
await assert.rejects(b("/events", { method: "POST", body: { title: "", date: today } }), /título/);
await assert.rejects(b("/events", { method: "POST", body: { title: "x", date: "2026-13-45" } }), /fecha/);
const sinAviso = await a("/events", { method: "POST", body: { title: "Sin aviso", date: today } });
assert.equal(sinAviso.reminded, true);
const evs = (await a(`/events?month=${ym}`)).events;
assert.ok(evs.some((e) => e.title === "Cena"));
const upd = await a(`/events/${ev.id}`, { method: "PUT", body: { title: "Cena con Juli", date: today, time: "23:59", owner: "b", remind_minutes: null } });
assert.equal(upd.title, "Cena con Juli"); assert.equal(upd.remind_at, null); assert.equal(upd.reminded, true);
ok("eventos");

// fijos (el mes todavía no fue generado por la PC → aparecen como virtuales)
await a("/events", { method: "POST", body: { title: "Alquiler", date: `${ym}-10`, repeat_monthly: true, remind_minutes: 1440 } });
const nym = addMonths(ym, 1);
const virt = (await a(`/events?month=${nym}`)).events.filter((e) => e.virtual);
assert.equal(virt.length, 1); assert.equal(virt[0].date, `${nym}-10`);
assert.equal((await a("/templates")).templates.length, 1);
ok("fijos mensuales");

// tareas
const t1 = await a("/tasks", { method: "POST", body: { title: "Plomero", assignee: "b", due_date: today, due_time: "23:58" } });
assert.equal(t1.done, false); assert.equal(t1.reminded, false);
const t2 = await b("/tasks", { method: "POST", body: { title: "Mía", assignee: "b" } });
assert.equal(t2.reminded, true);
let tl = (await a("/tasks?status=pending")).tasks; assert.equal(tl[0].title, "Plomero");
const done = await b(`/tasks/${t1.id}/toggle`, { method: "POST" });
assert.equal(done.done, true); assert.equal(done.done_by, "b");
assert.equal((await a("/tasks?status=done")).tasks.length, 1);
assert.equal((await a("/tasks?status=pending&assignee=a")).tasks.length, 0);
ok("tareas");

// recordatorios
await a("/reminders", { method: "POST", body: { text: "Apagar horno", date: today, time: "00:00", target: "a" } });
assert.equal((await a("/reminders")).reminders.length, 1);
ok("recordatorios");

// compras
const add = await b("/shopping", { method: "POST", body: { list: "mensual", text: "yerba x2, aceite" } });
assert.equal(add.items.length, 2); assert.equal(add.items[0].period, nym);
await b("/shopping", { method: "POST", body: { list: "mensual", text: "Yerba x3" } });          // no duplica
let sh = await a("/shopping?list=mensual");
assert.equal(sh.items.length, 2); assert.equal(sh.items.find((i) => i.name === "Yerba").qty, "3");
assert.equal(sh.counts.next, 2);
const urg = await b("/shopping", { method: "POST", body: { list: "urgente", text: "pilas AA x4" } });
assert.equal(urg.items[0].period, today);
await a("/shopping", { method: "POST", body: { list: "faltante", text: "shampoo" } });
const low = (await a("/shopping?list=faltante")).items[0];
const moved = await a(`/shopping/${low.id}/move`, { method: "POST", body: { list: "urgente" } });
assert.equal(moved.list, "urgente"); assert.equal(moved.period, today);
const tog = await a(`/shopping/${urg.items[0].id}/toggle`, { method: "POST" });
assert.equal(tog.checked, true); assert.equal(tog.checked_by, "a");
assert.equal((await a("/shopping/clear", { method: "POST", body: { list: "urgente" } })).deleted, 1);
const ed = await a(`/shopping/${moved.id}`, { method: "PUT", body: { name: "Shampoo sin sal", qty: "2" } });
assert.equal(ed.name, "Shampoo sin sal");
const sum = await a("/summary");
assert.equal(sum.urgent.length, 1); assert.equal(sum.shopping.urgent, 1); assert.equal(sum.tasks_pending, 1);
ok("compras y resumen");

// avisos para el bot
const pend = await store.query("activity", [["notified", "==", false]]);
const types = pend.map((d) => d.notify.type).sort();
assert.deepEqual(types, ["event", "event", "event", "moved_urgent", "low", "task_assigned", "task_done", "urgent", "bought"].sort(), types.join());
assert.equal(pend.find((d) => d.notify.type === "bought").notify.target, "b");   // A compró lo urgente de B
assert.equal(pend.find((d) => d.notify.type === "urgent").notify.target, "a");
assert.equal(pend.find((d) => d.notify.type === "task_done").notify.target, "a");
ok("avisos pendientes para Telegram");

// novedades
const un = await a("/activity/unseen");
assert.ok(un.items.length > 0 && un.items.every((i) => i.actor === "b"), "A solo ve lo de B");
assert.ok(un.items.some((i) => i.text === "Sofi agregó Pilas AA ×4 a compras urgentes"), un.items.map((i) => i.text).join(" | "));
await a("/activity/seen", { method: "POST", body: { last_id: un.last_id } });
assert.deepEqual((await a("/activity/unseen")).items, []);
await b("/tasks", { method: "POST", body: { title: "Sacar turno", assignee: "a" } });
const live = await a(`/activity?after=${un.last_id}`);
assert.equal(live.items.length, 1); assert.match(live.items[0].text, /Sacar turno/);
assert.ok((await a("/activity/recent?limit=5")).items.length === 5);
ok("novedades");

// borrar
await a(`/events/${sinAviso.id}`, { method: "DELETE" });
await assert.rejects(a(`/events/${sinAviso.id}`), (e) => e.status === 404);
await a(`/tasks/${t2.id}`, { method: "DELETE" });
const tpl = (await a("/templates")).templates[0];
await a(`/templates/${tpl.id}`, { method: "DELETE" });
assert.equal((await a("/templates")).templates.length, 0);
await assert.rejects(a("/nada"), (e) => e.status === 404);
assert.throws(() => createApi({ store, members, meKey: "z", tz }), /habilitada/);
ok("borrados y errores");

// datos que dejó el bot (Python) se leen bien desde la web
const pyFile = process.argv[3];
if (pyFile && existsSync(pyFile)) {
  const py = JSON.parse(readFileSync(pyFile, "utf8"));
  const s2 = new MemoryStore();
  for (const [c, docs] of Object.entries(py)) for (const [id, d] of Object.entries(docs)) s2.col(c).set(id, d);
  const W = createApi({ store: s2, members, meKey: "a", tz });
  const s = await W.call("/summary");
  assert.ok(s.events_today.some((e) => e.title === "Cena del bot"), "evento del bot");
  assert.ok((await W.call("/shopping?list=mensual")).items.some((i) => i.name === "Fideos"), "compra del bot");
  assert.ok((await W.call("/tasks")).tasks.some((t) => t.title === "Tarea del bot"));
  const acts = (await W.call("/activity/recent?limit=20")).items;
  assert.ok(acts.some((x) => x.source === "bot" && /Fideos/.test(x.text)), acts.map((x) => x.text).join("|"));
  const ev2 = (await W.call("/events?month=" + ym)).events.find((e) => e.title === "Cena del bot");
  await W.call(`/events/${ev2.id}`, { method: "PUT", body: { title: "Cena del bot (editada)", date: ev2.date, time: ev2.time, owner: ev2.owner, remind_minutes: 30 } });
  ok("lee datos creados por el bot de Python");
}

if (LIVE) {
  await settle();
  assert.deepEqual(writeErrors, []);
  // lo que quedó en memoria coincide con lo que llegó al "servidor"
  for (const c of ["items", "tasks", "events", "templates"]) {
    const live = (await store.query(c, defaultSpecs(todayStr)[c].filters || [])).map((d) => d.id).sort();
    const srv = (await backing.query(c, defaultSpecs(todayStr)[c].filters || [])).map((d) => d.id).sort();
    assert.deepEqual(live, srv, c);
  }
  ok(`caché en vivo consistente con el servidor (${fb.stats.server} viajes al servidor)`);
}

// exporta lo cargado para que Python lo procese
if (process.argv[2]) {
  const out = {};
  for (const [c, m] of Object.entries(backing.data)) out[c] = Object.fromEntries(m);
  writeFileSync(process.argv[2], JSON.stringify(out));
}
console.log(`\n${n} grupos OK`);
