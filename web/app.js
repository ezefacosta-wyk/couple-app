/* Couple Memory — frontend sin dependencias
 *  - Render incremental con claves (morph): solo cambia lo que cambió, con animaciones de entrada/salida/reordenamiento.
 *  - Novedades: al entrar muestra lo que cambió desde tu última visita (incluido lo cargado por Telegram) y avisa en vivo.
 */
"use strict";
import { configured, onSession, login, logout, resetPassword } from "./firebase.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
  "septiembre", "octubre", "noviembre", "diciembre"];
const ALERTS = [["", "Sin aviso"], ["0", "A la hora"], ["15", "15 min antes"], ["30", "30 min antes"],
  ["60", "1 h antes"], ["120", "2 h antes"], ["1440", "1 día antes"], ["2880", "2 días antes"]];
const KIND_LABEL = { inamovible: "Feriado", trasladable: "Feriado (trasladable)", puente: "No laborable (puente)", "no laborable": "No laborable" };
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
const POLL_MS = 2000;                 // la consulta es local (caché en vivo): no cuesta lecturas

const S = {
  me: null, members: [], bot: false,
  view: sessionStorage.getItem("view") || "home", rendered: null,
  calMonth: null, selDay: null, shopTab: "next", taskFilter: "all", showDone: false,
  loginMember: null,
  hidden: new Set(),            // claves con borrado pendiente (deshacer)
  pendingDel: new Map(),
  flash: new Set(),             // claves a resaltar en el próximo render
  pulseDay: null,
  lastAct: 0, unread: 0,
  progress: null, pendingTasks: null, pendingDue: null,
};

/* ================================================================ íconos */
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>',
  check: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m8 12.5 3 3 5-6"/>',
  cart: '<path d="M3 4h2.5l2.2 11h10.6L20.5 7H7"/><circle cx="9.5" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  more: '<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  send: '<path d="M21 3 10 14"/><path d="M21 3 14.5 21l-4.5-7-7-4.5z"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  repeat: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
  box: '<path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>',
  sparkles: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  party: '<path d="M4 20 8.5 8.5l7 7z"/><path d="M14 4v2M19 9h2M17.5 5.5 16 7M13 11c2-2 4-2 6-1"/>',
};
const icon = (n, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ""}</svg>`;
function paintIcons(root = document) { $$("[data-icon]", root).forEach((el) => { el.innerHTML = icon(el.dataset.icon); el.removeAttribute("data-icon"); }); }

/* ================================================================ utilidades */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const todayISO = () => S.me?.today || iso(new Date());
const monthName = (ym) => MONTHS[Number(ym.split("-")[1]) - 1];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const addMonths = (ym, n) => { const [y, m] = ym.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const sleep = (ms) => new Promise((r) => setTimeout(r, REDUCED.matches ? 0 : ms));
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const buzz = (ms = 12) => navigator.vibrate?.(ms);

function dateLabel(s) {
  const diff = Math.round((parseISO(s) - parseISO(todayISO())) / 864e5);
  if (diff === 0) return "hoy";
  if (diff === 1) return "mañana";
  if (diff === -1) return "ayer";
  const d = parseISO(s);
  return `${DAYS[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}
function relTime(ts) {
  const t = new Date(ts.replace(" ", "T"));
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return "recién";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "ayer" : `hace ${d} días`;
}
function member(key) { return S.members.find((m) => m.key === key); }
function partner() { return member(S.me.partner); }
function who(key) {
  if (!key || key === "ambos") return `<span class="who ambos">👫 Ambos</span>`;
  const m = member(key);
  return `<span class="who ${key}">${esc(m?.emoji || "")} ${esc(m?.name || key)}</span>`;
}
function avatar(key) {
  const m = member(key);
  return `<span class="avatar ${key || "sys"}">${m ? esc(m.emoji) : icon("sparkles")}</span>`;
}

// Antes era una API REST en la PC; ahora data.js resuelve las mismas rutas contra Firestore.
async function api(path, { method = "GET", body } = {}) {
  if (!SESSION?.api) { showLogin(); throw new Error("401"); }
  try {
    return await SESSION.api.call(path, { method, body });
  } catch (e) {
    if (e.status === 401 || e.status === 403) { showLogin(e.message); throw new Error("401"); }
    throw e;
  }
}
async function safe(fn) { try { return await fn(); } catch (e) { if (e.message !== "401") toast("⚠️ " + e.message); } }

/* ================================================================ toast con acción */
let toastTimer;
function toast(msg, { action, onAction, ms = 2600 } = {}) {
  const t = $("#toast");
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="toast-btn">${icon("undo")} ${esc(action)}</button>` : ""}`;
  t.classList.remove("show"); void t.offsetWidth; t.classList.add("show");
  if (action) $(".toast-btn", t).onclick = () => { t.classList.remove("show"); onAction?.(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), action ? 5000 : ms);
}

/* ================================================================ animaciones */
const Confetti = (() => {
  let cv, ctx, parts = [], raf = null;
  const COLORS = ["#c8553d", "#2f6f6a", "#b4527a", "#e6b04a", "#7aa874", "#5b8bd6"];
  function ensure() {
    if (cv) return;
    cv = document.createElement("canvas"); cv.className = "confetti";
    document.body.appendChild(cv); ctx = cv.getContext("2d"); resize();
    addEventListener("resize", resize);
  }
  function resize() { const d = devicePixelRatio || 1; cv.width = innerWidth * d; cv.height = innerHeight * d; ctx.setTransform(d, 0, 0, d, 0, 0); }
  function frame() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += 0.22; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life--;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.globalAlpha = Math.min(1, p.life / 25);
      ctx.fillStyle = p.color;
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.size / 2, 0, 7); ctx.fill(); } else ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    }
    parts = parts.filter((p) => p.life > 0 && p.y < innerHeight + 30);
    raf = parts.length ? requestAnimationFrame(frame) : (ctx.clearRect(0, 0, innerWidth, innerHeight), null);
  }
  function add(p) { parts.push({ rot: Math.random() * 6, vr: (Math.random() - .5) * .3, size: 5 + Math.random() * 5,
    color: COLORS[(Math.random() * COLORS.length) | 0], round: Math.random() < .3, life: 70 + Math.random() * 40, ...p }); }
  return {
    burst(x, y, n = 22, power = 1) {
      if (REDUCED.matches) return; ensure();
      for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, v = (2 + Math.random() * 5) * power;
        add({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 3 * power }); }
      if (!raf) raf = requestAnimationFrame(frame);
    },
    rain(n = 140) {
      if (REDUCED.matches) return; ensure();
      for (let i = 0; i < n; i++) add({ x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * .4,
        vx: (Math.random() - .5) * 3, vy: 2 + Math.random() * 3, life: 160 + Math.random() * 60 });
      if (!raf) raf = requestAnimationFrame(frame);
    },
  };
})();
function burstAt(el, n = 22, power = 1) { if (!el) return; const r = el.getBoundingClientRect(); Confetti.burst(r.left + r.width / 2, r.top + r.height / 2, n, power); }
function celebrate(msg) { Confetti.rain(); buzz([15, 40, 15]); toast(msg, { ms: 3500 }); }

function flyPlane(fromEl) {
  if (REDUCED.matches || !fromEl) return;
  const a = fromEl.getBoundingClientRect();
  const x0 = a.left + a.width / 2 - 14, y0 = a.top + a.height / 2 - 14, x1 = innerWidth - 50, y1 = -40;
  const p = document.createElement("div"); p.className = "plane"; p.innerHTML = icon("send");
  document.body.appendChild(p);
  p.animate([
    { transform: `translate(${x0}px,${y0}px) rotate(0deg) scale(.6)`, opacity: 0 },
    { transform: `translate(${x0 - 20}px,${y0 + 10}px) rotate(-15deg) scale(1.1)`, opacity: 1, offset: .15 },
    { transform: `translate(${(x0 + x1) / 2}px,${Math.min(y0, 200) - 60}px) rotate(-25deg) scale(1)`, opacity: 1, offset: .6 },
    { transform: `translate(${x1}px,${y1}px) rotate(-35deg) scale(.5)`, opacity: 0 },
  ], { duration: 1100, easing: "cubic-bezier(.35,.1,.3,1)" }).onfinish = () => p.remove();
}

function countTo(el, from, to) {
  if (REDUCED.matches || from === to) { el.textContent = to; return; }
  const t0 = performance.now(), dur = 500;
  el.classList.add("bump");
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step); else setTimeout(() => el.classList.remove("bump"), 200);
  };
  requestAnimationFrame(step);
}

/* ================================================================ render incremental (morph) */
function syncAttrs(a, b) {
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
}
function adopt(n) {
  const c = n.cloneNode(true);
  if (c.nodeType === 1 && !REDUCED.matches) c.classList.add("fade-in");
  return c;
}
function morphEl(a, b) {
  const tag = a.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    const val = a.value;
    syncAttrs(a, b);
    if (a.type === "checkbox") a.checked = b.hasAttribute("checked");
    else a.value = val;                      // no pisar lo que se está escribiendo
    return;
  }
  if (b.hasAttribute("data-count") && a.getAttribute("data-count") !== b.getAttribute("data-count")) {
    const from = Number(a.getAttribute("data-count")) || 0, to = Number(b.getAttribute("data-count")) || 0;
    syncAttrs(a, b); countTo(a, from, to); return;
  }
  syncAttrs(a, b);
  morphChildren(a, b);
}
function morphChildren(a, b) {
  if (a.nodeType === 1 && a.hasAttribute("data-keyed")) return morphKeyed(a, b);
  const oldK = [...a.childNodes], newK = [...b.childNodes];
  let i = 0;
  for (; i < newK.length; i++) {
    const n = newK[i], o = oldK[i];
    if (!o) { a.appendChild(adopt(n)); continue; }
    if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName ||
      (o.nodeType === 1 && o.getAttribute("data-key") !== n.getAttribute("data-key"))) { a.replaceChild(adopt(n), o); continue; }
    if (o.nodeType === 1) morphEl(o, n);
    else if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
  }
  for (let j = oldK.length - 1; j >= i; j--) oldK[j].remove();
}
function morphKeyed(a, b) {
  const animate = !REDUCED.matches;
  const old = new Map();
  [...a.children].forEach((c) => { if (!c.classList.contains("leaving")) old.set(c.dataset.key, c); else c.remove(); });
  const first = new Map();
  if (animate) old.forEach((el, k) => first.set(k, el.getBoundingClientRect().top));
  const result = [];
  for (const n of [...b.children]) {
    const k = n.dataset.key, o = old.get(k);
    if (o) { morphEl(o, n); old.delete(k); result.push(o); }
    else {
      const c = n.cloneNode(true);
      if (animate) { c.classList.add("entering"); if (c.dataset.actor && c.dataset.actor === S.me?.partner) c.classList.add("flash"); }
      result.push(c);
    }
  }
  const leaving = [...old.values()];
  const prevKept = new Map();
  leaving.forEach((el) => { let p = el.previousElementSibling; while (p && old.has(p.dataset.key)) p = p.previousElementSibling; prevKept.set(el, p); });
  result.forEach((el) => a.appendChild(el));
  leaving.forEach((el) => {
    if (!animate) return el.remove();
    const p = prevKept.get(el);
    if (p && p.parentNode === a) p.after(el); else a.prepend(el);
    leave(el);
  });
  if (animate) result.forEach((el) => {
    if (!first.has(el.dataset.key)) return;
    const dy = first.get(el.dataset.key) - el.getBoundingClientRect().top;
    if (Math.abs(dy) > 2) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
  });
  $$(".entering", a).forEach((el) => el.addEventListener("animationend", () => el.classList.remove("entering"), { once: true }));
}
function leave(el) {
  el.classList.add("leaving");
  const h = el.offsetHeight;
  el.style.overflow = "hidden";
  el.animate([
    { opacity: 1, height: h + "px", transform: "none" },
    { opacity: 0, height: h + "px", transform: "translateX(40px)", offset: .55 },
    { opacity: 0, height: "0px", paddingTop: 0, paddingBottom: 0, borderWidth: 0, transform: "translateX(40px)" },
  ], { duration: 420, easing: "ease-in-out" }).onfinish = () => el.remove();
}

function render(html) {
  const view = $("#view");
  if (S.rendered !== S.view) {
    view.innerHTML = html;
    S.rendered = S.view;
    if (!REDUCED.matches) {
      $$(".card, .seg-tabs, .add-bar, .stat-row, .cal, .hol-sync", view).forEach((c, i) => c.style.setProperty("--i", Math.min(i, 8)));
      view.classList.remove("view-enter"); void view.offsetWidth; view.classList.add("view-enter");
    }
  } else {
    const tpl = document.createElement("div");
    tpl.innerHTML = html;
    morphChildren(view, tpl);
  }
  // los resaltados se consumen una vez
  setTimeout(() => S.flash.clear(), 50);
}

function skeleton() {
  return `<div class="skel-head"></div>${'<div class="card skel"><i></i><i></i><i></i></div>'.repeat(3)}`;
}

/* ================================================================ login */
let SESSION = null;
function boot() {
  paintIcons();
  return new Promise((resolve) => {
    onSession(async (sess) => {
      SESSION = sess;
      S.members = sess.members; S.bot = sess.bot;
      if (sess.api) {
        try { S.me = await api("/me"); showApp(); } catch { /* login */ }
      } else {
        S.me = null; S.rendered = null;
        showLogin(sess.error && sess.user ? sess.error : (!configured ? sess.error : ""));
      }
      resolve();
    });
  });
}
function showLogin(msg = "") {
  $("#app").classList.add("hidden"); $("#login").classList.remove("hidden");
  const last = localStorage.getItem("lastEmail");
  if (last && !$("#login-email").value) $("#login-email").value = last;
  $("#login-error").textContent = msg || "";
  $("#login-out").classList.toggle("hidden", !SESSION?.user);
}
function shake() {
  $(".login-card").animate([{ transform: "translateX(0)" }, { transform: "translateX(-8px)" }, { transform: "translateX(8px)" }, { transform: "translateX(0)" }], { duration: 260 });
}
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#login-error").textContent = "";
  const btn = $("#login-form button[type=submit]");
  btn.disabled = true;
  try {
    await login($("#login-email").value, $("#login-pass").value);
    localStorage.setItem("lastEmail", $("#login-email").value.trim());
    $("#login-pass").value = "";
  } catch (err) {
    $("#login-error").textContent = err.message; shake();
  } finally { btn.disabled = false; }
});
$("#login-reset").addEventListener("click", async () => {
  const email = $("#login-email").value.trim();
  if (!email) { $("#login-error").textContent = "Escribí tu email y tocá de nuevo"; return; }
  try { await resetPassword(email); $("#login-error").textContent = `Te mandamos un mail a ${email} para elegir una contraseña nueva`; }
  catch (err) { $("#login-error").textContent = err.message; }
});
$("#login-out").addEventListener("click", () => logout());
$("#logout").addEventListener("click", async () => { await logout(); S.me = null; S.rendered = null; });

function showApp() {
  $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  const m = member(S.me.key);
  $("#me-chip").innerHTML = `${avatar(m.key)} ${esc(m.name)}`;
  S.calMonth = S.calMonth || S.me.current_ym;
  S.selDay = S.selDay || S.me.today;
  const shortcut = new URLSearchParams(location.search).get("go");
  if (shortcut) { history.replaceState(null, "", location.pathname); const [v, t] = shortcut.split(":"); S.view = v; if (t) S.shopTab = t; }
  go(S.view);
  checkUnseen();
}

/* ================================================================ navegación */
$$(".nav-btn[data-view]").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
async function go(view) {
  S.view = view; sessionStorage.setItem("view", view);
  $$(".nav-btn[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  const fab = $("#fab");
  fab.classList.toggle("hidden", view === "shopping");
  $("#fab-label").textContent = view === "tasks" ? "Tarea" : "Evento";
  S.rendered = null;
  const sk = setTimeout(() => { if (S.rendered === null) { $("#view").innerHTML = skeleton(); } }, 150);
  window.scrollTo(0, 0);
  await safe(async () => { S.me = await api("/me"); });
  await refresh();
  clearTimeout(sk);
}
async function refresh() {
  if (!S.me) return;
  await safe(async () => {
    const fn = { home: renderHome, calendar: renderCalendar, tasks: renderTasks, shopping: renderShopping }[S.view] || renderHome;
    await fn();
  });
}
$("#fab").addEventListener("click", () => (S.view === "tasks" ? taskForm() : eventForm({ date: S.view === "calendar" ? S.selDay : todayISO() })));

function setShopBadge(n) { const b = $("#shop-badge"); b.textContent = n; b.classList.toggle("hidden", !n); }
function setUnread(n) {
  S.unread = n;
  $$(".bell-badge").forEach((b) => { b.textContent = n; b.classList.toggle("hidden", !n); });
  if (n && !REDUCED.matches) $$(".bell .ic, .nav-activity .ic").forEach((i) => { i.classList.remove("ring"); void i.offsetWidth; i.classList.add("ring"); });
}

/* ================================================================ piezas de UI */
function row({ key, actor = "", inner, cls = "", swipeL, swipeR, labelL, labelR }) {
  const sw = swipeL || swipeR;
  const fl = S.flash.has(key) ? " flash" : "";
  return `<li class="row ${cls}${fl}" data-key="${key}" data-actor="${actor || ""}" ${sw ? "data-swipe" : ""}
      ${swipeL ? `data-swipe-left="${swipeL}"` : ""} ${swipeR ? `data-swipe-right="${swipeR}"` : ""}>
    ${sw ? `<div class="swipe-bg"><span class="sr">${labelR || ""}</span><span class="sl">${labelL || ""}</span></div>` : ""}
    <div class="row-inner">${inner}</div></li>`;
}
const DEL_LABEL = `${icon("trash")} Borrar`;
function empty(ic, text, cta, act) {
  return `<div class="empty-state">${icon(ic, "big")}<p>${text}</p>${cta ? `<button class="btn sm" data-act="${act}">${icon("plus")} ${cta}</button>` : ""}</div>`;
}
function cardHead(ic, title, right = "") {
  return `<h3><span class="h-ic">${icon(ic)}</span>${title}<span class="count">${right}</span></h3>`;
}

function eventRow(e, withDate = false) {
  const key = e.virtual ? `vt-${e.template_id}-${e.date}` : `ev-${e.id}`;
  const inner = `
    <span class="time ${e.time ? "" : "allday"}">${e.time || "Todo<br>el día"}</span>
    <div class="main ${e.virtual ? "" : "clickable"}" ${e.virtual ? `data-virtual="1"` : `data-event="${e.id}"`}>
      <div class="title">${esc(e.title)}${e.template_id ? ` <span class="rep" title="Se repite cada mes">${icon("repeat")}</span>` : ""}</div>
      <div class="meta">${withDate ? `<span>${dateLabel(e.date)}</span>` : ""}${who(e.owner)}${e.notes ? `<span>📝 ${esc(e.notes)}</span>` : ""}</div></div>
    ${e.virtual ? "" : `<button class="icon-btn" data-menu="event" data-id="${e.id}" aria-label="Opciones">${icon("more")}</button>`}`;
  return row({ key, actor: e.created_by || e.owner, inner, cls: e.virtual ? "virtual" : "", swipeL: e.virtual ? null : "delete", labelL: DEL_LABEL });
}
function taskRow(t) {
  const overdue = t.due_date && t.due_date < todayISO() && !t.done;
  const inner = `
    <label class="check-wrap"><input type="checkbox" class="check" data-toggle-task="${t.id}" ${t.done ? "checked" : ""} aria-label="Completar"><span class="check-ui"></span></label>
    <div class="main clickable" data-task="${t.id}"><div class="title"><span class="strike">${esc(t.title)}</span></div>
      <div class="meta">${who(t.assignee)}${t.due_date ? `<span class="${overdue ? "overdue" : ""}">${icon("clock", "xs")} ${dateLabel(t.due_date)}${t.due_time ? " " + t.due_time : ""}</span>` : ""}
      ${t.done && t.done_by ? `<span>✓ ${esc(member(t.done_by)?.name || "")}</span>` : ""}</div></div>
    <button class="icon-btn" data-menu="task" data-id="${t.id}" aria-label="Opciones">${icon("more")}</button>`;
  return row({ key: `task-${t.id}`, actor: t.created_by, inner, cls: t.done ? "done" : "",
    swipeL: "delete", labelL: DEL_LABEL, swipeR: t.done ? null : "done", labelR: `${icon("check")} Hecha` });
}
function reminderRow(r) {
  const [d, h] = r.remind_at.split(" ");
  const inner = `<span class="time">${h}</span>
    <div class="main"><div class="title">${esc(r.text)}</div><div class="meta"><span>${dateLabel(d)}</span>${who(r.target)}</div></div>
    <button class="icon-btn" data-menu="reminder" data-id="${r.id}" aria-label="Opciones">${icon("more")}</button>`;
  return row({ key: `rem-${r.id}`, actor: r.created_by, inner, swipeL: "delete", labelL: DEL_LABEL });
}
function itemRow(i, list) {
  const old = list === "urgente" && i.period && i.period !== todayISO() ? `<span class="overdue">desde ${dateLabel(i.period)}</span>` : "";
  const by = member(i.added_by);
  const inner = `
    <label class="check-wrap"><input type="checkbox" class="check" data-toggle-item="${i.id}" ${i.checked ? "checked" : ""} aria-label="Marcar"><span class="check-ui"></span></label>
    <div class="main clickable" data-edit-item="${i.id}" data-name="${esc(i.name)}" data-qty="${esc(i.qty)}">
      <div class="title"><span class="strike">${esc(i.name)}</span>${i.qty ? ` <span class="qty">×${esc(i.qty)}</span>` : ""}</div>
      <div class="meta">${by ? `<span>${esc(by.emoji)} ${esc(by.name)}</span>` : ""}${old}</div></div>
    ${list === "faltante" ? `<button class="btn sm ghost" data-move="${i.id}" data-to="mensual">${icon("arrow", "xs")} ${cap(monthName(S.me.next_ym)).slice(0, 3)}</button>` : ""}
    <button class="icon-btn" data-menu="item" data-id="${i.id}" data-list="${list}" aria-label="Opciones">${icon("more")}</button>`;
  const right = list === "mensual" ? ["urgent", `${icon("zap")} Urgente`] : list === "faltante" ? ["month", `${icon("cart")} A la lista`] : [null, ""];
  return row({ key: `item-${i.id}`, actor: i.added_by, inner, cls: i.checked ? "done" : "",
    swipeL: "delete", labelL: DEL_LABEL, swipeR: right[0], labelR: right[1] });
}
function holidayRow(h) {
  const d = parseISO(h.date);
  return row({ key: `hol-${h.date}`, inner: `<span class="time hol-date">${pad(d.getDate())}/${pad(d.getMonth() + 1)}</span>
    <div class="main"><div class="title">${esc(h.name)}</div>
    <div class="meta"><span class="hol-tag ${h.kind === "puente" ? "nolab" : ""}">${esc(h.label || KIND_LABEL[h.kind] || "Feriado")}</span><span>${dateLabel(h.date)}</span></div></div>` });
}
function activityRow(e) {
  const inner = `${avatar(e.actor)}
    <div class="main clickable" data-goto="${e.view || "home"}"><div class="title">${esc(e.text)}</div>
    <div class="meta"><span>${relTime(e.ts)}</span>${e.source === "bot" ? `<span class="via">vía Telegram</span>` : ""}</div></div>`;
  return row({ key: `act-${e.id}`, actor: e.actor, inner, cls: "act" });
}
const vis = (arr, prefix) => arr.filter((x) => !S.hidden.has(prefix + x.id));
const list = (rows) => `<ul class="list" data-keyed>${rows}</ul>`;

/* ================================================================ INICIO */
async function renderHome() {
  const [s, act] = await Promise.all([api("/summary"), api("/activity/recent?limit=6")]);
  setShopBadge(s.shopping.urgent);
  const m = member(S.me.key), now = new Date(), t = parseISO(s.today);
  const hello = now.getHours() < 12 ? "Buen día" : now.getHours() < 20 ? "Buenas tardes" : "Buenas noches";
  const evToday = vis(s.events_today, "ev-"), due = vis(s.tasks_due, "task-"), urgent = vis(s.urgent, "item-");
  const remToday = vis(s.reminders, "rem-").filter((r) => r.remind_at.startsWith(s.today));
  S.pendingDue = due.length;
  const hol = s.holiday_today;
  render(`
    <div class="head"><div><h2>${hello}, ${esc(m.name)}</h2>
      <div class="sub">${cap(DAYS[t.getDay()])} ${t.getDate()} de ${MONTHS[t.getMonth()]}</div></div></div>
    ${installCard()}
    ${hol ? `<div class="hol-banner big">🇦🇷 Hoy es <b>${esc((KIND_LABEL[hol.kind] || "feriado").toLowerCase())}</b>: ${esc(hol.name)}</div>` : ""}
    <div class="stat-row">
      <button class="stat" data-go="calendar"><b data-count="${evToday.length}">${evToday.length}</b><small>${evToday.length === 1 ? "evento hoy" : "eventos hoy"}</small></button>
      <button class="stat ${due.length ? "warn" : ""}" data-go="tasks"><b data-count="${due.length}">${due.length}</b><small>tareas para hoy</small></button>
      <button class="stat ${urgent.length ? "warn" : ""}" data-go="shopping" data-tab="urgent"><b data-count="${urgent.length}">${urgent.length}</b><small>urgentes</small></button>
      <button class="stat" data-go="shopping" data-tab="next"><b data-count="${s.shopping.next}">${s.shopping.next}</b><small>lista de ${monthName(s.next_ym).slice(0, 3)}</small></button>
    </div>
    <div class="masonry">
      <div class="card hero">${cardHead("sun", "Hoy")}
        ${evToday.length || due.length || remToday.length ? `
          ${evToday.length ? list(evToday.map((e) => eventRow(e)).join("")) : ""}
          ${due.length ? `<div class="mini-title">Tareas para hoy y atrasadas</div>${list(due.map(taskRow).join(""))}` : ""}
          ${remToday.length ? `<div class="mini-title">Recordatorios</div>${list(remToday.map(reminderRow).join(""))}` : ""}`
          : empty("sun", "Día libre: nada agendado ni pendiente para hoy.", "Agendar algo", "new-event")}
      </div>

      <div class="card">${cardHead("zap", "Compra urgente", urgent.length ? plural(urgent.length, "pendiente", "pendientes") : "")}
        <form class="add-bar" data-quick="urgente"><input placeholder="¿Qué hace falta hoy?" aria-label="Agregar urgente" autocomplete="off">
          <button class="btn primary">${icon("send")} Pedir</button></form>
        ${urgent.length ? list(urgent.map((i) => itemRow(i, "urgente")).join("")) : empty("zap", "Nada urgente por ahora.")}
        <div class="hint">${S.bot && partner()?.telegram ? `Al pedir, le avisamos a ${esc(partner().name)} por Telegram.` : "Se suma a la lista de urgentes de hoy."}</div>
      </div>

      <div class="card">${cardHead("calendar", "Próximos 7 días")}
        ${vis(s.events_week, "ev-").length ? list(vis(s.events_week, "ev-").map((e) => eventRow(e, true)).join("")) : empty("calendar", "Semana tranquila.")}
      </div>

      <div class="card">${cardHead("sparkles", "Lo último", `<button class="link" data-act="activity">Ver todo</button>`)}
        ${act.items.length ? list(act.items.map(activityRow).join("")) : empty("sparkles", "Todavía no hay movimiento.")}
      </div>

      <div class="card">${cardHead("bell", "Recordatorios", `<button class="icon-btn" data-act="new-reminder" aria-label="Nuevo recordatorio">${icon("plus")}</button>`)}
        ${vis(s.reminders, "rem-").length ? list(vis(s.reminders, "rem-").map(reminderRow).join("")) : empty("bell", "Sin recordatorios pendientes.", "Crear uno", "new-reminder")}
      </div>

      <div class="card">${cardHead("flag", "Próximos feriados")}
        ${s.holidays_next.length ? list(s.holidays_next.slice(0, 4).map(holidayRow).join("")) : empty("flag", "No hay feriados en las próximas semanas.")}
      </div>
    </div>`);
}

/* ---------- instalar como app ---------- */
let installEvt = null;
const IS_STANDALONE = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; if (S.view === "home") refresh(); });
addEventListener("appinstalled", () => { installEvt = null; localStorage.setItem("installDone", "1"); celebrate("📲 ¡App instalada!"); refresh(); });
function installCard() {
  if (IS_STANDALONE() || localStorage.getItem("installDismissed") || localStorage.getItem("installDone")) return "";
  const mobile = matchMedia("(hover: none)").matches;
  if (!installEvt && !IS_IOS && !mobile) return "";
  return `<div class="install-card" data-key="install">
    <img src="icons/icon-192.png" alt=""><div class="main"><b>Instalala como app</b>
    <span>Ícono en la pantalla de inicio, pantalla completa y abre al toque.</span></div>
    <button class="btn sm primary" data-act="install">Instalar</button>
    <button class="icon-btn" data-act="install-dismiss" aria-label="No mostrar más">${icon("x")}</button></div>`;
}
async function doInstall() {
  if (installEvt) {
    installEvt.prompt();
    const { outcome } = await installEvt.userChoice;
    installEvt = null;
    if (outcome === "accepted") localStorage.setItem("installDone", "1");
    return refresh();
  }
  const secure = location.protocol === "https:" || location.hostname === "localhost";
  const steps = IS_IOS
    ? [["1", "Abrí esta página en <b>Safari</b>."], ["2", "Tocá <b>Compartir</b> (el cuadrado con la flecha hacia arriba)."],
       ["3", "Elegí <b>Agregar a inicio</b> y después <b>Agregar</b>."]]
    : [["1", "Abrí el menú <b>⋮</b> de Chrome."], ["2", "Tocá <b>Instalar app</b> (o <b>Agregar a la pantalla principal</b>)."],
       ["3", "Confirmá con <b>Instalar</b>."]];
  openModal(`<h3>Instalar Couple Memory</h3>
    <ol class="install-steps">${steps.map(([n, t]) => `<li><span>${n}</span><p>${t}</p></li>`).join("")}</ol>
    ${!secure && !IS_IOS ? `<div class="hol-banner nolab">⚠️ Estás entrando por <b>http</b>: Android solo la instala como app de verdad si la abrís por <b>https</b> (por ejemplo con Tailscale, ver README).</div>` : ""}
    <div class="actions"><span class="spacer"></span><button class="btn primary" data-close>Listo</button></div>`, null, "sheet-modal");
}

/* ================================================================ CALENDARIO */
let calCache = { events: [] };
async function renderCalendar() {
  const ym = S.calMonth;
  const [{ events: allEvents }, hol, { templates }] = await Promise.all([
    api(`/events?month=${ym}`), api(`/holidays?month=${ym}`), api("/templates")]);
  const events = allEvents.filter((e) => e.virtual || !S.hidden.has(`ev-${e.id}`));
  calCache = { events };
  const byDay = {};
  events.forEach((e) => (byDay[e.date] ||= []).push(e));
  const holByDay = Object.fromEntries(hol.holidays.map((h) => [h.date, h]));
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    if (i >= 35 && d.getMonth() !== m - 1) break;
    const k = iso(d), evs = byDay[k] || [], h = holByDay[k];
    const cls = ["day", d.getMonth() !== m - 1 && "out", k === todayISO() && "today", k === S.selDay && "sel",
      h && "holiday", h && (h.kind === "puente" || h.kind.includes("no laborable")) && "nolab",
      (d.getDay() === 0 || d.getDay() === 6) && "weekend", S.pulseDay === k && "pulse"].filter(Boolean).join(" ");
    cells.push(`<button class="${cls}" data-day="${k}" data-key="d-${k}" ${h ? `title="${esc(h.name)}"` : ""}>
      <span class="num">${d.getDate()}</span>${h ? `<span class="hol-name">${esc(h.name)}</span>` : ""}
      <span class="dots">${evs.slice(0, 4).map((e) => `<i class="dot ${e.owner}"></i>`).join("")}</span>
      <span class="pills">${evs.slice(0, 3).map((e) => `<span class="pill ${e.owner} ${e.virtual ? "virtual" : ""}">${e.time ? e.time + " " : ""}${esc(e.title)}</span>`).join("")}${evs.length > 3 ? `<span class="pill ambos">+${evs.length - 3}</span>` : ""}</span>
    </button>`);
  }
  if (S.pulseDay) setTimeout(() => { S.pulseDay = null; }, 100);
  const sel = S.selDay, selEvents = byDay[sel] || [], selHol = holByDay[sel], selD = parseISO(sel);
  const sync = hol.last_sync ? `actualizado ${hol.last_sync.slice(8, 10)}/${hol.last_sync.slice(5, 7)} ${hol.last_sync.slice(11)}` : "sin sincronizar";
  const legend = [...S.members.map((x) => `<span><i class="dot ${x.key}"></i>${esc(x.name)}</span>`), `<span><i class="dot ambos"></i>Ambos</span>`, `<span><i class="sq hol"></i>Feriado</span>`, `<span><i class="sq nolab"></i>No laborable</span>`].join("");
  render(`
    <div class="head">
      <div><h2>${cap(monthName(ym))} <span class="muted-h">${y}</span></h2><div class="sub">${plural(events.length, "evento", "eventos")} · ${plural(hol.holidays.length, "feriado", "feriados")}</div></div>
      <div class="tools"><button class="icon-btn" data-cal="-1" aria-label="Mes anterior">${icon("left")}</button>
        <button class="btn sm" data-cal="0">Hoy</button>
        <button class="icon-btn" data-cal="1" aria-label="Mes siguiente">${icon("right")}</button></div>
    </div>
    <div class="cal" data-key="cal-${ym}">
      <div class="cal-head">${["lun", "mar", "mié", "jue", "vie", "sáb", "dom"].map((d) => `<span>${d}</span>`).join("")}</div>
      <div class="cal-grid">${cells.join("")}</div>
      <div class="legend">${legend}</div>
    </div>
    <div class="card day-card">
      ${cardHead("calendar", `${cap(DAYS[selD.getDay()])} ${selD.getDate()} de ${MONTHS[selD.getMonth()]}`, `<button class="btn sm primary" data-act="new-event">${icon("plus")} Evento</button>`)}
      ${selHol ? `<div class="hol-banner ${selHol.kind === "puente" ? "nolab" : ""}">🇦🇷 <b>${esc(selHol.label)}</b> · ${esc(selHol.name)}</div>` : ""}
      ${selEvents.length ? list(selEvents.map((e) => eventRow(e)).join("")) : empty("calendar", "Nada agendado este día.", "Agregar evento", "new-event")}
      ${selEvents.some((e) => e.virtual) ? `<div class="hint">Los que están en cursiva son fijos mensuales: se crean solos al arrancar el mes.</div>` : ""}
    </div>
    ${hol.holidays.length ? `<div class="section-title">Feriados y no laborables de ${monthName(ym)}</div>
    <div class="card">${list(hol.holidays.map(holidayRow).join(""))}</div>` : ""}
    <div class="hol-sync"><span>🇦🇷 Feriados de Argentina · ${sync}</span><button class="btn sm" data-act="sync-holidays">${icon("refresh", "xs")} Sincronizar</button></div>
    <div class="section-title">Eventos fijos mensuales</div>
    <div class="card">${templates.length ? list(templates.map((t) => row({ key: `tpl-${t.id}`, actor: t.created_by, inner: `
        <span class="time">día ${t.day}</span>
        <div class="main"><div class="title">${esc(t.title)}</div><div class="meta">${t.time ? `<span>${t.time}</span>` : ""}${who(t.owner)}</div></div>
        <button class="icon-btn" data-menu="template" data-id="${t.id}" aria-label="Opciones">${icon("more")}</button>` })).join(""))
      : empty("repeat", "Ninguno todavía. Al crear un evento marcá “Repetir todos los meses” (ej: pagar el alquiler el 10).")}</div>`);
}

/* ================================================================ TAREAS */
async function renderTasks() {
  const assignee = S.taskFilter === "all" ? "" : S.taskFilter;
  const [{ tasks: all }, { reminders }, done] = await Promise.all([
    api(`/tasks?status=pending${assignee ? "&assignee=" + assignee : ""}`), api("/reminders"),
    S.showDone ? api("/tasks?status=done") : Promise.resolve(null)]);
  const tasks = vis(all, "task-");
  S.pendingTasks = tasks.length;
  const p = partner();
  render(`
    <div class="head"><div><h2>Tareas</h2><div class="sub"><b data-count="${tasks.length}">${tasks.length}</b> pendientes</div></div></div>
    <div class="seg-tabs three">
      <button class="${S.taskFilter === "all" ? "on" : ""}" data-filter="all">Todas</button>
      <button class="${S.taskFilter === S.me.key ? "on" : ""}" data-filter="${S.me.key}">Mías</button>
      <button class="${S.taskFilter === p.key ? "on" : ""}" data-filter="${p.key}">De ${esc(p.name)}</button>
    </div>
    <form class="add-bar" id="quick-task">
      <input id="qt-title" placeholder="Nueva tarea…" required autocomplete="off">
      <select id="qt-who" aria-label="Para quién">
        <option value="ambos">👫 Ambos</option>
        ${S.members.map((m) => `<option value="${m.key}">${esc(m.emoji)} ${esc(m.name)}</option>`).join("")}
      </select>
      <button class="btn primary" aria-label="Agregar tarea">${icon("plus")}</button>
    </form>
    <div class="card">${tasks.length ? list(tasks.map(taskRow).join("")) : empty("party", "Nada pendiente. ¡Están al día!")}</div>
    <button class="link" data-act="toggle-done">${S.showDone ? "Ocultar" : "Ver"} completadas</button>
    ${done ? `<div class="card">${done.tasks.length ? list(vis(done.tasks, "task-").map(taskRow).join("")) : empty("check", "Ninguna todavía.")}</div>` : ""}
    <div class="section-title">Recordatorios</div>
    <div class="card">${cardHead("bell", "Pendientes", `<button class="btn sm" data-act="new-reminder">${icon("plus")} Recordatorio</button>`)}
      ${vis(reminders, "rem-").length ? list(vis(reminders, "rem-").map(reminderRow).join("")) : empty("bell", "Sin recordatorios.")}
    </div>
    <div class="hint swipe-hint">Tip: en el celular deslizá una tarea → para completarla o ← para borrarla.</div>`);
}
document.addEventListener("submit", (e) => {
  if (e.target.id !== "quick-task") return;
  e.preventDefault();
  const input = $("#qt-title"), btn = $("button", e.target);
  if (!input.value.trim()) return;
  safe(async () => {
    const t = await api("/tasks", { method: "POST", body: { title: input.value, assignee: $("#qt-who").value } });
    input.value = ""; S.flash.add(`task-${t.id}`); burstAt(btn, 12, .6); buzz();
    toast(t.assignee === S.me.partner ? `📌 Tarea asignada a ${partner().name}` : "📌 Tarea creada");
    await refresh();
  });
});

/* ================================================================ COMPRAS */
const SHOP_TABS = {
  next: () => ({ list: "mensual", period: S.me.next_ym, tab: "Próximo", top: "Próximo mes", bottom: cap(monthName(S.me.next_ym)) }),
  current: () => ({ list: "mensual", period: S.me.current_ym, tab: "Este mes", top: "Este mes", bottom: cap(monthName(S.me.current_ym)) }),
  urgent: () => ({ list: "urgente", period: null, tab: "Urgente", top: "Urgente", bottom: "Hoy" }),
  low: () => ({ list: "faltante", period: null, tab: "Se acaba", top: "Se está terminando", bottom: "En casa" }),
};
async function renderShopping() {
  const tab = SHOP_TABS[S.shopTab]();
  const { items: all, counts } = await api(`/shopping?list=${tab.list}${tab.period ? "&period=" + tab.period : ""}`);
  const items = vis(all, "item-");
  setShopBadge(counts.urgent);
  const n = { next: counts.next, current: counts.current, urgent: counts.urgent, low: counts.low };
  const doneN = items.filter((i) => i.checked).length, total = items.length;
  S.progress = { list: tab.list, done: doneN, total };
  const hints = {
    next: `Lo que van anotando para la compra grande de ${monthName(S.me.next_ym)}. Por Telegram: /compra`,
    current: "La lista del mes en curso: tilden lo que van comprando.",
    urgent: `Lo que hay que comprar hoy. ${S.bot && partner()?.telegram ? `Le avisamos a ${esc(partner().name)} por Telegram. ` : ""}Por Telegram: /urgente`,
    low: `Cosas que se están por terminar. Deslizá → para pasarlas a la lista de ${monthName(S.me.next_ym)}. Por Telegram: /falta`,
  };
  const placeholder = { next: "Ej: yerba x2, aceite, detergente", current: "Agregar a este mes…", urgent: "¿Qué hace falta hoy?", low: "¿Qué se está terminando?" }[S.shopTab];
  render(`
    <div class="head"><div><h2>Compras</h2><div class="sub">${esc(tab.top)} · ${esc(tab.bottom)}</div></div></div>
    <div class="seg-tabs four">${Object.entries(SHOP_TABS).map(([k, f]) => {
      const t = f();
      return `<button class="${S.shopTab === k ? "on" : ""} ${k === "urgent" && n[k] ? "alert" : ""}" data-shop="${k}">
        <span class="t1">${esc(t.tab)}</span><span class="t2">${esc(t.bottom)}${n[k] ? ` <b class="badge-sm" data-count="${n[k]}">${n[k]}</b>` : ""}</span></button>`;
    }).join("")}</div>
    <form class="add-bar" data-quick="${tab.list}" data-period="${tab.period || ""}">
      <input id="add-items" placeholder="${placeholder}" autocomplete="off" aria-label="Agregar ítems">
      <button class="btn primary">${S.shopTab === "urgent" ? `${icon("send")} Pedir` : `${icon("plus")} Agregar`}</button>
    </form>
    ${tab.list === "mensual" && total ? `<div class="progress" aria-label="Progreso"><div class="bar" style="width:${Math.round((doneN / total) * 100)}%"></div>
      <span><b data-count="${doneN}">${doneN}</b> de ${total} comprados</span></div>` : ""}
    <div class="card">${items.length ? list(items.map((i) => itemRow(i, tab.list)).join(""))
      : empty(tab.list === "faltante" ? "box" : "cart", tab.list === "faltante" ? "No falta nada en casa 🙌" : "Lista vacía. Agregá lo primero arriba.")}</div>
    <div class="foot-row"><div class="hint">${hints[S.shopTab]}</div>
      ${doneN ? `<button class="btn sm" data-act="clear-checked">${icon("trash", "xs")} Borrar comprados</button>` : ""}</div>`);
}

/* ================================================================ acciones */
async function toggleTask(cb) {
  const id = cb.dataset.toggleTask, rowEl = cb.closest(".row"), toDone = cb.checked;
  if (toDone) { rowEl.classList.add("completing"); burstAt(cb, 18, .8); buzz(); }
  const t = await safe(() => api(`/tasks/${id}/toggle`, { method: "POST" }));
  if (!t) { cb.checked = !toDone; rowEl.classList.remove("completing"); return; }
  if (t.done) toast(`✅ ${t.title}`, { action: "Deshacer", onAction: () => safe(async () => { await api(`/tasks/${id}/toggle`, { method: "POST" }); S.flash.add(`task-${id}`); refresh(); }) });
  await sleep(toDone ? 650 : 0);
  await refresh();
  if (toDone && ((S.view === "tasks" && S.pendingTasks === 0 && S.taskFilter === "all") || (S.view === "home" && S.pendingDue === 0)))
    celebrate("🎉 ¡Todo al día!");
}
async function toggleItem(cb) {
  const rowEl = cb.closest(".row");
  rowEl.classList.toggle("done", cb.checked);
  if (cb.checked) { burstAt(cb, 10, .5); buzz(8); }
  const it = await safe(() => api(`/shopping/${cb.dataset.toggleItem}/toggle`, { method: "POST" }));
  if (!it) { cb.checked = !cb.checked; rowEl.classList.toggle("done", cb.checked); return; }
  await sleep(350);
  await refresh();
  if (it.checked && S.view === "shopping" && S.progress?.list === "mensual" && S.progress.total && S.progress.done === S.progress.total)
    celebrate("🛒 ¡Lista completa!");
  else if (it.checked && S.view === "shopping" && S.progress?.list === "urgente" && S.progress.total && S.progress.done === S.progress.total)
    celebrate("⚡ ¡Urgentes resueltos!");
}
function deferDelete(key, url, label) {
  S.hidden.add(key);
  buzz(10);
  refresh();
  const timer = setTimeout(async () => {
    S.pendingDel.delete(key);
    try { await api(url, { method: "DELETE" }); } catch { /* ya no existía */ }
    S.hidden.delete(key);
  }, 5000);
  S.pendingDel.set(key, { url, timer });
  toast(`${label} borrado`, { action: "Deshacer", onAction: () => {
    clearTimeout(timer); S.pendingDel.delete(key); S.hidden.delete(key); S.flash.add(key); refresh();
  } });
}
addEventListener("pagehide", () => {
  S.pendingDel.forEach(({ url, timer }) => { clearTimeout(timer); api(url, { method: "DELETE" }).catch(() => {}); });   // Firestore lo encola si la página se cierra
  S.pendingDel.clear();
});
async function moveItem(id, to, srcEl) {
  const it = await safe(() => api(`/shopping/${id}/move`, { method: "POST", body: { list: to, period: to === "mensual" ? S.me.next_ym : null } }));
  if (!it) return;
  if (to === "urgente") { flyPlane(srcEl); toast(S.bot && partner()?.telegram ? `⚡ Pasado a urgente · le avisamos a ${partner().name}` : "⚡ Pasado a urgente"); }
  else toast(`🛒 Pasado a la lista de ${monthName(S.me.next_ym)}`);
  refresh();
}
function swipeAction(rowEl, action) {
  const key = rowEl.dataset.key, [kind, id] = [key.split("-")[0], key.split("-").slice(1).join("-")];
  if (action === "delete") {
    const urls = { ev: `/events/${id}`, task: `/tasks/${id}`, rem: `/reminders/${id}`, item: `/shopping/${id}` };
    const names = { ev: "Evento", task: "Tarea", rem: "Recordatorio", item: "Ítem" };
    return deferDelete(key, urls[kind], names[kind]);
  }
  if (action === "done") { const cb = $(".check", rowEl); cb.checked = true; return toggleTask(cb); }
  if (action === "urgent") return moveItem(id, "urgente", rowEl);
  if (action === "month") return moveItem(id, "mensual", rowEl);
}

/* ---------- deslizar filas (celular) ---------- */
let swipe = null, suppressClick = false;
document.addEventListener("pointerdown", (e) => {
  const inner = e.target.closest(".row[data-swipe] > .row-inner");
  if (!inner || e.target.closest("input, button, select, label") || e.pointerType === "mouse") return;
  swipe = { inner, row: inner.parentElement, x: e.clientX, y: e.clientY, dx: 0, active: false, id: e.pointerId };
});
document.addEventListener("pointermove", (e) => {
  if (!swipe || e.pointerId !== swipe.id) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
  if (!swipe.active) {
    if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) { swipe.active = true; swipe.row.classList.add("swiping"); }
    else if (Math.abs(dy) > 12) { swipe = null; return; } else return;
  }
  let d = dx;
  if (d < 0 && !swipe.row.dataset.swipeLeft) d = 0;
  if (d > 0 && !swipe.row.dataset.swipeRight) d = 0;
  d = Math.sign(d) * Math.min(Math.abs(d), 160);
  swipe.dx = d;
  swipe.inner.style.transform = `translateX(${d}px)`;
  const armL = d < -90, armR = d > 90;
  if (armL !== swipe.row.classList.contains("arm-left") || armR !== swipe.row.classList.contains("arm-right")) buzz(6);
  swipe.row.classList.toggle("arm-left", armL); swipe.row.classList.toggle("arm-right", armR);
  swipe.row.classList.toggle("dir-left", d < 0); swipe.row.classList.toggle("dir-right", d > 0);
}, { passive: true });
function endSwipe() {
  if (!swipe) return;
  const { row: r, inner, dx, active } = swipe; swipe = null;
  if (!active) return;
  suppressClick = true; setTimeout(() => (suppressClick = false), 80);
  r.classList.remove("swiping", "arm-left", "arm-right");
  if (dx < -90) { inner.style.transform = "translateX(-100%)"; swipeAction(r, r.dataset.swipeLeft); }
  else if (dx > 90) { inner.style.transform = ""; swipeAction(r, r.dataset.swipeRight); }
  else inner.style.transform = "";
  setTimeout(() => r.classList.remove("dir-left", "dir-right"), 250);
}
document.addEventListener("pointerup", endSwipe);
document.addEventListener("pointercancel", endSwipe);

/* ---------- menú ⋯ ---------- */
function menuFor(kind, id, btn) {
  const listName = btn.dataset.list;
  const rowEl = btn.closest(".row");
  const acts = [];
  if (kind === "event") {
    acts.push({ ic: "edit", label: "Editar", fn: () => openEvent(id) });
    acts.push({ ic: "trash", label: "Borrar evento", danger: true, fn: () => deferDelete(`ev-${id}`, `/events/${id}`, "Evento") });
  } else if (kind === "task") {
    acts.push({ ic: "edit", label: "Editar", fn: () => openTask(id) });
    const cb = $(".check", rowEl);
    acts.push({ ic: "check", label: cb.checked ? "Reabrir" : "Marcar como hecha", fn: () => { cb.checked = !cb.checked; toggleTask(cb); } });
    acts.push({ ic: "trash", label: "Borrar tarea", danger: true, fn: () => deferDelete(`task-${id}`, `/tasks/${id}`, "Tarea") });
  } else if (kind === "reminder") {
    acts.push({ ic: "trash", label: "Borrar recordatorio", danger: true, fn: () => deferDelete(`rem-${id}`, `/reminders/${id}`, "Recordatorio") });
  } else if (kind === "item") {
    const m = $("[data-edit-item]", rowEl);
    acts.push({ ic: "edit", label: "Editar nombre / cantidad", fn: () => itemForm(id, m.dataset.name, m.dataset.qty) });
    if (listName !== "urgente") acts.push({ ic: "zap", label: "Comprar hoy (urgente)", fn: () => moveItem(id, "urgente", rowEl) });
    if (listName !== "mensual" || S.shopTab === "current") acts.push({ ic: "cart", label: `Pasar a la lista de ${monthName(S.me.next_ym)}`, fn: () => moveItem(id, "mensual", rowEl) });
    acts.push({ ic: "trash", label: "Borrar", danger: true, fn: () => deferDelete(`item-${id}`, `/shopping/${id}`, "Ítem") });
  } else if (kind === "template") {
    acts.push({ ic: "trash", label: "Dejar de repetir", danger: true, fn: async () => {
      if (await confirmSheet({ title: "¿Dejar de repetir este evento?", text: "Se borran también sus próximas fechas. Las pasadas quedan.", ok: "Dejar de repetir", danger: true }))
        safe(async () => { await api(`/templates/${id}`, { method: "DELETE" }); toast("Evento fijo eliminado"); refresh(); });
    } });
  }
  sheet(acts);
}
function sheet(acts, title = "") {
  openModal(`${title ? `<h3>${esc(title)}</h3>` : ""}<div class="sheet">${acts.map((a, i) =>
    `<button class="sheet-btn ${a.danger ? "danger" : ""}" data-i="${i}">${icon(a.ic)} ${esc(a.label)}</button>`).join("")}
    <button class="sheet-btn cancel" data-close>Cancelar</button></div>`, (card) => {
    $$(".sheet-btn[data-i]", card).forEach((b) => b.addEventListener("click", () => { closeModal(); acts[Number(b.dataset.i)].fn(); }));
  }, "sheet-modal");
}
function confirmSheet({ title, text = "", ok = "Aceptar", danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    openModal(`<h3>${esc(title)}</h3>${text ? `<p class="muted">${esc(text)}</p>` : ""}
      <div class="actions"><span class="spacer"></span><button class="btn" data-no>Cancelar</button>
      <button class="btn ${danger ? "danger-solid" : "primary"}" data-yes>${esc(ok)}</button></div>`, (card) => {
      $("[data-yes]", card).onclick = () => { done = true; closeModal(); resolve(true); };
      $("[data-no]", card).onclick = () => { done = true; closeModal(); resolve(false); };
    }, "sheet-modal", () => { if (!done) resolve(false); });
  });
}

/* ---------- delegación ---------- */
document.addEventListener("click", (e) => {
  if (suppressClick) { e.preventDefault(); e.stopPropagation(); return; }
  const t = e.target, el = (sel) => t.closest(sel);
  let x;
  if ((x = el("[data-go]"))) { if (x.dataset.tab) S.shopTab = x.dataset.tab; return go(x.dataset.go); }
  if ((x = el("[data-goto]"))) { closeModal(); closeDrawer(); return gotoView(x.dataset.goto); }
  if ((x = el("[data-cal]"))) {
    const d = Number(x.dataset.cal);
    S.calMonth = d === 0 ? S.me.current_ym : addMonths(S.calMonth, d);
    S.selDay = d === 0 ? todayISO() : `${S.calMonth}-01`;
    S.rendered = null;                                    // mes nuevo: entrada completa
    return renderCalendar();
  }
  if ((x = el("[data-day]"))) {
    S.selDay = x.dataset.day;
    if (S.selDay.slice(0, 7) !== S.calMonth) { S.calMonth = S.selDay.slice(0, 7); S.rendered = null; }
    return renderCalendar();
  }
  if ((x = el("[data-menu]"))) return menuFor(x.dataset.menu, x.dataset.id, x);
  if ((x = el("[data-event]"))) return openEvent(x.dataset.event);
  if (el("[data-virtual]")) return toast("Evento fijo: se crea solo al arrancar el mes. Se borra desde “Eventos fijos”.");
  if ((x = el("[data-task]"))) return openTask(x.dataset.task);
  if ((x = el("[data-filter]"))) { S.taskFilter = x.dataset.filter; S.rendered = null; return renderTasks(); }
  if ((x = el("[data-shop]"))) { S.shopTab = x.dataset.shop; S.rendered = null; return renderShopping(); }
  if ((x = el("[data-move]"))) return moveItem(x.dataset.move, x.dataset.to, x.closest(".row"));
  if ((x = el("[data-edit-item]"))) return itemForm(x.dataset.editItem, x.dataset.name, x.dataset.qty);
  if ((x = el("[data-act]"))) {
    const a = x.dataset.act;
    if (a === "new-event") return eventForm({ date: S.view === "calendar" ? S.selDay : todayISO() });
    if (a === "new-reminder") return reminderForm();
    if (a === "activity") return openDrawer();
    if (a === "install") return doInstall();
    if (a === "install-dismiss") { localStorage.setItem("installDismissed", "1"); return refresh(); }
    if (a === "toggle-done") { S.showDone = !S.showDone; S.rendered = null; return renderTasks(); }
    if (a === "sync-holidays") return safe(async () => {
      x.disabled = true; x.classList.add("spinning");
      const r = await api("/holidays/sync", { method: "POST" });
      toast(`🇦🇷 Feriados actualizados (${Object.values(r.synced).reduce((s, v) => s + v, 0)})`); renderCalendar();
    }).finally(() => { x.disabled = false; x.classList.remove("spinning"); });
    if (a === "clear-checked") return safe(async () => {
      const tab = SHOP_TABS[S.shopTab]();
      const r = await api("/shopping/clear", { method: "POST", body: { list: tab.list, period: tab.period } });
      toast(`🧹 ${plural(r.deleted, "ítem borrado", "ítems borrados")}`); refresh();
    });
  }
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.toggleTask) return toggleTask(t);
  if (t.dataset.toggleItem) return toggleItem(t);
});
document.addEventListener("submit", (e) => {
  const f = e.target.closest("[data-quick]");
  if (!f) return;
  e.preventDefault();
  const input = $("input", f), btn = $("button", f);
  if (!input.value.trim()) return;
  safe(async () => {
    const lst = f.dataset.quick;
    const r = await api("/shopping", { method: "POST", body: { list: lst, period: f.dataset.period || null, text: input.value } });
    r.items.forEach((i) => S.flash.add(`item-${i.id}`));
    input.value = "";
    if (lst === "urgente") { flyPlane(btn); buzz([10, 30, 10]); toast(S.bot && partner()?.telegram ? `✈️ Enviado: le avisamos a ${partner().name}` : "⚡ Anotado como urgente"); }
    else { burstAt(btn, 10, .5); toast(r.items.length > 1 ? `${r.items.length} ítems agregados` : "Agregado"); }
    await refresh();
    $("#add-items")?.focus();
  });
});
function gotoView(v) {
  const [view, tab] = (v || "home").split(":");
  if (tab) S.shopTab = tab;
  go(view);
}

/* ================================================================ modales */
let onModalClose = null, modalToken = 0;
function openModal(html, onReady, cls = "", onClose = null) {
  modalToken++;
  const card = $("#modal-card");
  card.className = "modal-card " + cls;
  card.innerHTML = html;
  $("#modal").classList.remove("hidden", "closing");
  onModalClose = onClose;
  onReady?.(card);
  if (!cls.includes("sheet") && !cls.includes("away")) setTimeout(() => $("input:not([type=checkbox]):not([type=hidden])", card)?.focus(), 60);
}
function closeModal() {
  const m = $("#modal");
  if (m.classList.contains("hidden")) return;
  const cb = onModalClose; onModalClose = null;
  if (REDUCED.matches) { m.classList.add("hidden"); cb?.(); return; }
  m.classList.add("closing");
  const tok = modalToken;
  setTimeout(() => {
    if (tok === modalToken) { m.classList.add("hidden"); $("#modal-card").innerHTML = ""; }
    m.classList.remove("closing");
    cb?.();
  }, 180);
}
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal" || e.target.closest("[data-close]")) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeModal(); closeDrawer(); } });

function ownerSeg(name, value) {
  const opts = [["ambos", "👫 Ambos"], ...S.members.map((m) => [m.key, `${m.emoji} ${m.name}`])];
  return `<div class="seg" data-seg="${name}">${opts.map(([k, l]) =>
    `<button type="button" data-v="${k}" class="${k === (value || "ambos") ? "on" : ""}">${esc(l)}</button>`).join("")}</div>
    <input type="hidden" name="${name}" value="${value || "ambos"}">`;
}
function wireSeg(card) {
  $$("[data-seg]", card).forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    $$("button", seg).forEach((x) => x.classList.toggle("on", x === b));
    $(`input[name="${seg.dataset.seg}"]`, card).value = b.dataset.v;
  }));
}
async function openEvent(id) {
  const ev = calCache.events.find((v) => v.id === id) || await safe(() => api(`/events/${id}`));
  if (ev) eventForm(ev);
}
async function openTask(id) {
  const { tasks } = await api("/tasks?status=all");
  const t = tasks.find((v) => v.id === id);
  if (t) taskForm(t);
}

function eventForm(ev = {}) {
  const editing = !!ev.id;
  const remind = ev.remind_minutes ?? (editing ? "" : 60);
  openModal(`
    <h3>${editing ? "Editar evento" : "Nuevo evento"}</h3>
    <form class="form" id="ev-form">
      <label>Título<input name="title" required maxlength="200" value="${esc(ev.title || "")}" placeholder="Cena con amigos"></label>
      <div class="row2">
        <label>Fecha<input type="date" name="date" required value="${ev.date || todayISO()}"></label>
        <label>Hora (opcional)<input type="time" name="time" value="${ev.time || ""}"></label>
      </div>
      <label>¿De quién?${ownerSeg("owner", ev.owner)}</label>
      <label>Aviso por Telegram<select name="remind_minutes">${ALERTS.map(([v, l]) =>
        `<option value="${v}" ${String(remind) === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label>Notas<textarea name="notes" rows="2">${esc(ev.notes || "")}</textarea></label>
      ${editing ? "" : `<label class="switch"><input type="checkbox" name="repeat_monthly"> ${icon("repeat", "xs")} Repetir todos los meses este mismo día</label>`}
      <div class="actions">
        ${editing ? `<button type="button" class="btn danger" id="ev-del">${icon("trash", "xs")} Borrar</button>` : ""}
        <span class="spacer"></span>
        <button type="button" class="btn" data-close>Cancelar</button>
        <button class="btn primary" id="ev-save">${editing ? "Guardar" : "Crear"}</button>
      </div>
    </form>`, (card) => {
    wireSeg(card);
    $("#ev-form", card).addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        title: fd.get("title"), date: fd.get("date"), time: fd.get("time") || null, owner: fd.get("owner"),
        remind_minutes: fd.get("remind_minutes") === "" ? null : Number(fd.get("remind_minutes")),
        notes: fd.get("notes"), repeat_monthly: fd.get("repeat_monthly") === "on",
      };
      safe(async () => {
        const saved = editing ? await api(`/events/${ev.id}`, { method: "PUT", body }) : await api("/events", { method: "POST", body });
        burstAt($("#ev-save"), 26, .9); buzz();
        if (saved?.id) S.flash.add(`ev-${saved.id}`);
        S.pulseDay = body.date; S.selDay = body.date;
        if (S.calMonth !== body.date.slice(0, 7)) { S.calMonth = body.date.slice(0, 7); if (S.view === "calendar") S.rendered = null; }
        closeModal();
        toast(body.repeat_monthly ? "🔁 Evento fijo creado" : editing ? "Evento actualizado" : `📅 Agendado para ${dateLabel(body.date)}`,
          S.view !== "calendar" && !editing ? { action: "Ver", onAction: () => go("calendar") } : {});
        refresh();
      });
    });
    $("#ev-del", card)?.addEventListener("click", () => { closeModal(); deferDelete(`ev-${ev.id}`, `/events/${ev.id}`, "Evento"); });
  });
}

function taskForm(t = {}) {
  const editing = !!t.id;
  openModal(`
    <h3>${editing ? "Editar tarea" : "Nueva tarea"}</h3>
    <form class="form" id="t-form">
      <label>Tarea<input name="title" required maxlength="200" value="${esc(t.title || "")}" placeholder="Llamar al plomero"></label>
      <label>¿Para quién?${ownerSeg("assignee", t.assignee)}</label>
      <div class="row2">
        <label>Para el día (opcional)<input type="date" name="due_date" value="${t.due_date || ""}"></label>
        <label>Hora (opcional)<input type="time" name="due_time" value="${t.due_time || ""}"></label>
      </div>
      <label>Notas<textarea name="notes" rows="2">${esc(t.notes || "")}</textarea></label>
      <div class="hint">Si tiene fecha, llega un aviso por Telegram ese día (a la hora indicada o a las 9:00).</div>
      <div class="actions">
        ${editing ? `<button type="button" class="btn danger" id="t-del">${icon("trash", "xs")} Borrar</button>` : ""}
        <span class="spacer"></span>
        <button type="button" class="btn" data-close>Cancelar</button>
        <button class="btn primary" id="t-save">${editing ? "Guardar" : "Crear"}</button>
      </div>
    </form>`, (card) => {
    wireSeg(card);
    $("#t-form", card).addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = { title: fd.get("title"), assignee: fd.get("assignee"), due_date: fd.get("due_date") || null,
        due_time: fd.get("due_time") || null, notes: fd.get("notes") };
      safe(async () => {
        const saved = editing ? await api(`/tasks/${t.id}`, { method: "PUT", body }) : await api("/tasks", { method: "POST", body });
        burstAt($("#t-save"), 16, .7); buzz();
        if (saved?.id) S.flash.add(`task-${saved.id}`);
        closeModal();
        toast(body.assignee === S.me.partner && !editing ? `📌 Tarea asignada a ${partner().name}` : "📌 Tarea guardada");
        refresh();
      });
    });
    $("#t-del", card)?.addEventListener("click", () => { closeModal(); deferDelete(`task-${t.id}`, `/tasks/${t.id}`, "Tarea"); });
  });
}

function reminderForm() {
  const n = new Date(Date.now() + 60 * 60 * 1000);
  openModal(`
    <h3>Nuevo recordatorio</h3>
    <form class="form" id="r-form">
      <label>¿Qué te recuerdo?<input name="text" required maxlength="300" placeholder="Sacar la basura"></label>
      <div class="row2">
        <label>Día<input type="date" name="date" required value="${iso(n)}"></label>
        <label>Hora<input type="time" name="time" required value="${pad(n.getHours())}:00"></label>
      </div>
      <label>¿A quién le aviso?${ownerSeg("target", S.me.key)}</label>
      <div class="actions"><span class="spacer"></span>
        <button type="button" class="btn" data-close>Cancelar</button><button class="btn primary" id="r-save">Crear</button></div>
    </form>`, (card) => {
    wireSeg(card);
    $("#r-form", card).addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      safe(async () => {
        const r = await api("/reminders", { method: "POST", body: { text: fd.get("text"), date: fd.get("date"), time: fd.get("time"), target: fd.get("target") } });
        burstAt($("#r-save"), 14, .6);
        S.flash.add(`rem-${r.id}`);
        closeModal(); toast("🔔 Recordatorio creado"); refresh();
      });
    });
  });
}

function itemForm(id, name, qty) {
  openModal(`
    <h3>Editar ítem</h3>
    <form class="form" id="i-form">
      <div class="row2"><label>Nombre<input name="name" required value="${esc(name)}"></label>
      <label>Cantidad<input name="qty" value="${esc(qty)}" placeholder="2, 1kg…"></label></div>
      <div class="actions"><span class="spacer"></span><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div>
    </form>`, (card) => {
    $("#i-form", card).addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      safe(async () => { await api(`/shopping/${id}`, { method: "PUT", body: { name: fd.get("name"), qty: fd.get("qty") } }); S.flash.add(`item-${id}`); closeModal(); refresh(); });
    });
  });
}

/* ================================================================ NOVEDADES */
function flashFromActivity(items) {
  const pref = { event: "ev-", task: "task-", reminder: "rem-", item: "item-" };
  items.forEach((e) => { if (e.ref_id && pref[e.kind]) S.flash.add(pref[e.kind] + e.ref_id); });
}
async function checkUnseen() {
  const r = await safe(() => api("/activity/unseen"));
  if (!r) return;
  S.lastAct = Math.max(S.lastAct, r.last_id);
  if (r.items.length) showWhileAway(r.items, r.since, r.last_id);
}
function groupLabel(ts) {
  const d = ts.slice(0, 10);
  return d === todayISO() ? "Hoy" : dateLabel(d) === "ayer" ? "Ayer" : cap(dateLabel(d));
}
function activityList(items, { stagger = false } = {}) {
  let last = "", out = "";
  items.forEach((e, i) => {
    const g = groupLabel(e.ts);
    if (g !== last) { out += `<li class="act-group">${g}</li>`; last = g; }
    out += `<li class="act-item ${stagger ? "stagger" : ""}" style="--d:${Math.min(i, 14)}" data-goto="${e.view || "home"}">
      ${avatar(e.actor)}<div class="main"><div class="title">${esc(e.text)}</div>
      <div class="meta"><span>${e.ts.slice(11, 16)}</span>${e.source === "bot" ? `<span class="via">vía Telegram</span>` : ""}${e.source === "sistema" ? `<span class="via">automático</span>` : ""}</div></div>
      <span class="act-emoji">${e.emoji}</span></li>`;
  });
  return `<ul class="act-list">${out}</ul>`;
}
function showWhileAway(items, since, lastId) {
  const shown = items.slice(-40).reverse();
  const byActor = {};
  items.forEach((e) => { byActor[e.actor || "sys"] = (byActor[e.actor || "sys"] || 0) + 1; });
  const summary = Object.entries(byActor).map(([k, n]) => `${avatar(k === "sys" ? null : k)} <b>${n}</b>`).join(" ");
  openModal(`
    <div class="away-head">
      <div class="away-burst">${icon("sparkles")}</div>
      <div><h3>Mientras no estabas</h3>
      <div class="sub">${plural(items.length, "cambio", "cambios")} desde tu última visita${since && relTime(since) !== "recién" ? ` (${relTime(since)})` : ""} · ${summary}</div></div>
    </div>
    ${activityList(shown, { stagger: true })}
    ${items.length > 40 ? `<div class="hint">…y ${items.length - 40} más en Novedades.</div>` : ""}
    <div class="actions"><span class="spacer"></span><button class="btn primary" data-close>Entendido</button></div>`,
  (card) => { if (!REDUCED.matches) setTimeout(() => burstAt($(".away-burst", card), 30, .8), 250); }, "away-modal",
  () => {
    api("/activity/seen", { method: "POST", body: { last_id: lastId } }).catch(() => {});
    flashFromActivity(items);
    refresh();
  });
}
function liveNotify(e) {
  const box = $("#live");
  const el = document.createElement("div");
  el.className = `live-card ${e.actor || "sys"}`;
  el.innerHTML = `${avatar(e.actor)}<div class="main"><div class="title">${esc(e.text)}</div>
    <div class="meta">${e.source === "bot" ? "vía Telegram · " : ""}recién</div></div><span class="act-emoji">${e.emoji}</span>`;
  el.onclick = () => { el.remove(); gotoView(e.view); };
  box.prepend(el);
  while (box.children.length > 3) box.lastElementChild.remove();
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 350); }, 5500);
}
async function poll() {
  if (!S.me || document.hidden) return;
  const r = await api(`/activity?after=${S.lastAct}`).catch(() => null);
  if (!r) return;
  S.lastAct = Math.max(S.lastAct, r.last_id);
  if (!r.items.length) return;
  r.items.slice(-3).forEach(liveNotify);
  buzz([8, 40, 8]);
  setUnread(S.unread + r.items.length);
  flashFromActivity(r.items);
  api("/activity/seen", { method: "POST", body: { last_id: r.last_id } }).catch(() => {});
  const busy = !$("#modal").classList.contains("hidden") || swipe;
  if (!busy) refresh();
}
async function openDrawer() {
  setUnread(0);
  const d = $("#drawer");
  $("#drawer-card").innerHTML = `<div class="drawer-head"><h3>${icon("bell")} Novedades</h3><button class="icon-btn" data-close-drawer aria-label="Cerrar">${icon("x")}</button></div><div class="skel-lines"><i></i><i></i><i></i></div>`;
  d.classList.remove("hidden", "closing");
  const r = await safe(() => api("/activity/recent?limit=80"));
  if (!r) return;
  $("#drawer-card").innerHTML = `<div class="drawer-head"><h3>${icon("bell")} Novedades</h3><button class="icon-btn" data-close-drawer aria-label="Cerrar">${icon("x")}</button></div>
    ${r.items.length ? activityList(r.items, { stagger: true }) : empty("sparkles", "Todavía no hay movimiento.")}`;
}
function closeDrawer() {
  const d = $("#drawer");
  if (d.classList.contains("hidden")) return;
  d.classList.add("closing");
  setTimeout(() => d.classList.add("hidden"), REDUCED.matches ? 0 : 220);
}
$("#drawer").addEventListener("click", (e) => { if (e.target.id === "drawer" || e.target.closest("[data-close-drawer]")) closeDrawer(); });

/* ---------- FAB que se achica al hacer scroll ---------- */
let lastY = 0;
addEventListener("scroll", () => {
  const y = scrollY, fab = $("#fab");
  if (innerWidth >= 860) { fab.classList.remove("mini", "away"); return; }
  fab.classList.toggle("mini", y > 40);
  fab.classList.toggle("away", y > lastY + 4 && y > 200);
  if (y < lastY - 4) fab.classList.remove("away");
  lastY = y;
}, { passive: true });

/* ================================================================ ciclo de vida */
setInterval(poll, POLL_MS);
// una escritura que Firestore rechazó (sin permiso, etc.): avisar y volver a mostrar los datos reales
window.addEventListener("cm-write-error", (e) => { toast(`⚠️ No se pudo guardar: ${e.detail?.message || "error"}`, { ms: 4000 }); setTimeout(refresh, 400); });
setInterval(() => {                    // refresco de fondo (cambios de fecha, avisos ya enviados, etc.)
  if (!S.me || document.hidden || !$("#modal").classList.contains("hidden")) return;
  const a = document.activeElement;
  if (a && ["INPUT", "TEXTAREA", "SELECT"].includes(a.tagName) && a.value) return;
  refresh();
}, 60000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !S.me) return;
  checkUnseen();                       // lo que cambió mientras la pestaña estaba cerrada/en segundo plano
  refresh();
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
boot().then(() => { if (!S.me) showLogin(); });
