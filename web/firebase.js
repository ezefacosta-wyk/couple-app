/* Conexión con Firebase: login (email + contraseña) y Firestore como "store" para data.js. */
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail }
  from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, addDoc, getDoc, setDoc, updateDoc,
  deleteDoc, getDocs, query, where, orderBy, limit as qLimit, onSnapshot }
  from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { createApi, HttpError } from "./data.js";
import { LiveStore, defaultSpecs } from "./live-store.js";

export const configured = !String(firebaseConfig.projectId || "").includes("COMPLETAR");
const app = configured ? initializeApp(firebaseConfig) : null;
const auth = app ? getAuth(app) : null;
// caché local: la app abre al instante y aguanta cortes de conexión
const fs = app ? initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }) : null;

function wrap(e) {
  if (e instanceof HttpError) return e;
  if (e?.code === "permission-denied") return new HttpError(403, "Sin permiso: tu cuenta no está habilitada en Couple Memory");
  if (e?.code === "unavailable") return new HttpError(503, "Sin conexión con Firebase");
  if (e?.code === "not-found") return new HttpError(404, "No existe");
  return e;
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw wrap(e); } };

export const store = {
  add: guard(async (c, d) => (await addDoc(collection(fs, c), d)).id),
  get: guard(async (c, id) => { const s = await getDoc(doc(fs, c, String(id))); return s.exists() ? { ...s.data(), id: s.id } : null; }),
  set: guard(async (c, id, d, merge = false) => { await setDoc(doc(fs, c, String(id)), d, { merge }); }),
  update: guard(async (c, id, d) => { await updateDoc(doc(fs, c, String(id)), d); return true; }),
  delete: guard(async (c, id) => { const r = doc(fs, c, String(id)); const s = await getDoc(r); if (!s.exists()) return false; await deleteDoc(r); return true; }),
  query: guard(async (c, filters = [], order = null, desc = false, limit = null) => {
    const parts = filters.map(([f, op, v]) => where(f, op, v));
    if (order) parts.push(orderBy(order, desc ? "desc" : "asc"));
    if (limit) parts.push(qLimit(limit));
    return (await getDocs(query(collection(fs, c), ...parts))).docs.map((s) => ({ ...s.data(), id: s.id }));
  }),
};

/* Backend para la caché en vivo (live-store.js): escuchas + escrituras directas */
function buildQuery(c, { filters = [], order = null, desc = false, limit = null } = {}) {
  const parts = filters.map(([f, op, v]) => where(f, op, v));
  if (order) parts.push(orderBy(order, desc ? "desc" : "asc"));
  if (limit) parts.push(qLimit(limit));
  return query(collection(fs, c), ...parts);
}
const backend = {
  subscribe: (c, spec, onDocs, onError) => onSnapshot(buildQuery(c, spec),
    (snap) => onDocs(snap.docs.map((s) => ({ ...s.data(), id: s.id }))), (e) => onError(wrap(e))),
  newId: (c) => doc(collection(fs, c)).id,
  set: (c, id, d, merge) => setDoc(doc(fs, c, String(id)), d, { merge }).catch((e) => { throw wrap(e); }),
  update: (c, id, d) => store.update(c, id, d),
  delete: (c, id) => store.delete(c, id),
  get: (c, id) => store.get(c, id),
  query: (c, f, o, d, l) => store.query(c, f, o, d, l),
};
const todayIn = (tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Argentina/Buenos_Aires" }).format(new Date());
let live = null;
const writeError = (e) => window.dispatchEvent(new CustomEvent("cm-write-error", { detail: wrap(e) }));

/* Estado de la sesión: { user, members, bot, api, error } */
let current = null;
const listeners = new Set();
export function onSession(fn) { listeners.add(fn); if (current) fn(current); return () => listeners.delete(fn); }
function emit(s) { current = s; listeners.forEach((fn) => fn(s)); }

async function buildSession(user) {
  live?.stop(); live = null;
  if (!user) return { user: null, members: [], bot: false, api: null, error: null };
  try {
    // primero solo la config (si la cuenta no está habilitada, las reglas lo rechazan acá)
    live = new LiveStore(backend, defaultSpecs(todayIn()), { onWriteError: writeError,
      onChange: (col) => window.dispatchEvent(new CustomEvent("cm-change", { detail: col })) });
    const cfg = await live.get("config", "members");
    if (!cfg) return { user, members: [], bot: false, api: null,
      error: "Falta la configuración: arrancá el bot en la PC una vez para que la publique." };
    const email = (user.email || "").toLowerCase();
    const m = cfg.members.find((x) => (x.email || "").toLowerCase() === email);
    if (!m) { live.stop(); return { user, members: cfg.members, bot: !!cfg.bot, api: null, error: `${email} no está habilitado` }; }
    if (cfg.timezone) live.specs = defaultSpecs(todayIn(cfg.timezone));
    live.start();                       // el resto de las colecciones, todas en paralelo
    const api = createApi({ store: live, members: cfg.members, meKey: m.key, tz: cfg.timezone,
      notifyPartnerOnEvent: cfg.notify_partner_on_event !== false });
    return { user, members: cfg.members, bot: !!cfg.bot, api, error: null };
  } catch (e) {
    live?.stop(); live = null;
    const err = wrap(e);
    return { user, members: [], bot: false, api: null,
      error: err.status === 403
        ? `${(user.email || "").toLowerCase()} no está habilitado (o el bot de la PC todavía no publicó la configuración)`
        : err.message };
  }
}

if (auth) onAuthStateChanged(auth, async (user) => emit(await buildSession(user)));
else emit({ user: null, members: [], bot: false, api: null, error: "Falta completar web/firebase-config.js con los datos de tu proyecto de Firebase." });

export async function login(email, password) {
  if (!auth) throw new Error("Firebase no está configurado (web/firebase-config.js)");
  try { await signInWithEmailAndPassword(auth, email.trim(), password); }
  catch (e) {
    const code = e?.code || "";
    if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(code)) throw new Error("Email o contraseña incorrectos");
    if (code.includes("too-many-requests")) throw new Error("Demasiados intentos: esperá un rato");
    if (code.includes("network")) throw new Error("Sin conexión");
    throw new Error(e.message || "No se pudo entrar");
  }
}
export async function logout() { if (auth) await signOut(auth); }
export async function resetPassword(email) {
  if (!auth) throw new Error("Firebase no está configurado");
  await sendPasswordResetEmail(auth, email.trim());
}
