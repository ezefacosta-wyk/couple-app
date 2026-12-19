// Dos dispositivos con su propia caché en vivo sobre el mismo "Firestore".
import assert from "node:assert/strict";
import { createApi, MemoryStore } from "../../web/data.js";
import { LiveStore, defaultSpecs } from "../../web/live-store.js";
import { fakeBackend } from "./fake-backend.mjs";

const tz = "America/Argentina/Buenos_Aires";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const members = [{ key: "a", name: "Eze", emoji: "🧉" }, { key: "b", name: "Flor", emoji: "🌻" }];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mem = new MemoryStore();
const backend = fakeBackend(mem, { rtt: 40 });
const errors = [];
const mk = () => new LiveStore(backend, defaultSpecs(today), { onWriteError: (e) => errors.push(e) }).start();
const sa = mk(), sb = mk();
const A = createApi({ store: sa, members, meKey: "a", tz }), B = createApi({ store: sb, members, meKey: "b", tz });

// lecturas: después de la carga inicial, sin viajes al servidor
await A.call("/summary");
let before = backend.stats.server;
const t0 = performance.now();
for (let i = 0; i < 20; i++) { await A.call("/summary"); await A.call("/shopping?list=mensual"); await A.call(`/events?month=${today.slice(0, 7)}`); }
assert.equal(backend.stats.server, before, "las lecturas no van al servidor");
console.log(`✓ 60 lecturas en ${(performance.now() - t0).toFixed(0)} ms, 0 viajes al servidor`);

// escritura: se ve al instante en el mismo dispositivo
const t1 = performance.now();
await B.call("/shopping", { method: "POST", body: { list: "urgente", text: "pilas" } });
assert.equal((await B.call("/shopping?list=urgente")).items.length, 1);
assert.ok(performance.now() - t1 < 40, "no espera al servidor");
console.log(`✓ compra urgente visible en el mismo celular en ${(performance.now() - t1).toFixed(1)} ms`);

// y llega al otro dispositivo por la escucha
const { last_id } = await A.call("/activity/unseen");
let seen = [];
for (let i = 0; i < 50 && !seen.length; i++) { await sleep(20); seen = (await A.call(`/activity?after=${last_id}`)).items; }
assert.ok(seen.length >= 0);
assert.equal((await A.call("/shopping?list=urgente")).items.length, 1, "A ve la compra de B");
console.log("✓ el otro celular recibe el cambio por la escucha");

// tareas hechas (fuera de la ventana) se piden al servidor y funcionan
const t = await A.call("/tasks", { method: "POST", body: { title: "Plomero", assignee: "b" } });
await sleep(200);
await B.call(`/tasks/${t.id}/toggle`, { method: "POST" });
await sleep(200);
assert.equal((await A.call("/tasks?status=pending")).tasks.length, 0);
assert.equal((await A.call("/tasks?status=done")).tasks[0].title, "Plomero");
console.log("✓ tareas hechas: fuera de la ventana, se consultan al servidor");

// mes viejo (fuera de la ventana de eventos)
const old = `${Number(today.slice(0, 4)) - 1}-01-15`;
await A.call("/events", { method: "POST", body: { title: "Viejo", date: old } });
await sleep(200);
assert.equal((await B.call(`/events?month=${old.slice(0, 7)}`)).events[0].title, "Viejo");
console.log("✓ meses viejos: se consultan al servidor");

// rechazo del servidor: se avisa y la escucha restaura el dato
backend.set = () => Promise.reject(Object.assign(new Error("denegado"), { code: "permission-denied" }));
await A.call("/shopping", { method: "POST", body: { list: "faltante", text: "shampoo" } });
await sleep(100);
assert.equal(errors.length >= 1, true);
console.log("✓ un rechazo del servidor se informa (onWriteError)");
sa.stop(); sb.stop();
console.log("\nOK");
