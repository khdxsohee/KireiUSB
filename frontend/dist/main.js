/* ═══════════ KireiUSB · Stage 1 frontend ═══════════
   Talks to the Go backend through window.go / window.runtime when running
   inside Wails; falls back to a faithful in-browser simulation otherwise. */
"use strict";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const GB = 1 << 30, MB = 1 << 20;

const EV = { devices: "kirei:devices", log: "kirei:log", progress: "kirei:progress", done: "kirei:done" };
const PHASES = ["Preparing", "Partitioning", "Formatting", "Finalizing"];
const FS_MAX_LABEL = { FAT32: 11, NTFS: 32, exFAT: 15 };
const CLUSTERS = {
  FAT32: ["default", "4096", "8192", "16384", "32768"],
  NTFS:  ["default", "4096", "8192", "16384", "32768", "65536"],
  exFAT: ["default", "16384", "32768", "65536", "131072"],
};

const state = {
  live: false, os: "", admin: true,
  devices: [], selectedId: null, prevIds: null,
  running: false, lastPhase: -1, lastPct: 0,
  opts: { fs: "FAT32", scheme: "MBR", label: "KIREI_USB", cluster: "default", quick: true, eject: false },
  sound: true, filter: "all", autoscroll: true,
  logBuf: [], runStartWall: 0, elapsedTimer: null, devSig: "",
};

/* ───────────────────────── backend adapter ───────────────────────── */
let backend = null;

function waitForWails(ms) {
  return new Promise((res) => {
    const t0 = Date.now();
    (function check() {
      if (window.go && window.go.main && window.go.main.App) return res(true);
      if (Date.now() - t0 > ms) return res(false);
      setTimeout(check, 90);
    })();
  });
}

function liveBackend() {
  const A = window.go.main.App;
  return {
    demo: false,
    list: () => A.ListDevices(),
    start: (o) => A.StartFormat(o),
    cancel: () => A.CancelFormat(),
    eject: (id) => A.EjectDevice(id),
    info: () => A.BackendInfo(),
    admin: () => A.IsAdmin(),
    on: (ev, cb) => window.runtime.EventsOn(ev, cb),
  };
}

/* ───────────────────────── simulation backend ───────────────────────── */
function demoBackend() {
  const handlers = {};
  const emit = (ev, p) => (handlers[ev] || []).forEach((h) => setTimeout(() => h(p), 0));
  const log = (level, text) => emit(EV.log, { level, text, ts: Date.now() });

  let devices = [
    { id: "usb-1", number: 1, model: "Kingston DataTraveler 3.0", sizeBytes: 31000000000, bus: "USB 3.2 Gen 1", letter: "E", fileSystem: "FAT32", partitionStyle: "MBR", usedBytes: 9400000000, volumeBytes: 30980000000, volumeLabel: "KINGSTON", removable: true, ejected: false },
    { id: "usb-2", number: 2, model: "SanDisk Ultra Flair", sizeBytes: 62500000000, bus: "USB 3.2 Gen 1", letter: "F", fileSystem: "exFAT", partitionStyle: "GPT", usedBytes: 21700000000, volumeBytes: 62480000000, volumeLabel: "SANDISK64", removable: true, ejected: false },
    { id: "usb-3", number: 3, model: "Samsung FIT Plus", sizeBytes: 125000000000, bus: "USB 3.2 Gen 2", letter: "G", fileSystem: "NTFS", partitionStyle: "MBR", usedBytes: 3100000000, volumeBytes: 124900000000, volumeLabel: "SAMSUNG128", removable: true, ejected: false },
  ];
  let timer = null, running = false;

  const clone = () => JSON.parse(JSON.stringify(devices));

  function start(o) {
    if (running) return Promise.reject("An operation is already running");
    const dev = devices.find((d) => d.id === o.deviceId);
    if (!dev) return Promise.reject("Target device not found — refresh the device list");
    if (dev.ejected) return Promise.reject("Device is ejected — reconnect it first");
    if (o.fileSystem === "FAT32" && dev.sizeBytes > 32 * GB)
      return Promise.reject("Windows cannot create FAT32 volumes larger than 32 GB — choose exFAT or NTFS");
    running = true;

    const totalWall = o.quick ? 5200 : 15000;
    const simSpeed = 47 * MB;
    const t0 = Date.now();
    let prevPct = 0, phase = -1;
    const fired = {};
    const once = (key, fn) => { if (!fired[key]) { fired[key] = true; fn(); } };
    const clusterTxt = o.clusterSize === "default" ? "default" : fmtCluster(o.clusterSize);
    const quickStr = o.quick ? "Quick format" : "Full format";

    log("info", `Target: ${dev.model} (${fmtBytes(dev.sizeBytes)}) · ${o.scheme} · ${o.fileSystem} · ${quickStr} · label "${o.label}"`);
    if (!o.quick) {
      log("warn", "Full format writes every sector — this can take a long time on large drives.");
      log("info", "Simulation clock compressed — speed & ETA reflect a real 47 MB/s USB write.");
    }

    const finish = (ok, cancelled, msg, elapsed) => {
      clearInterval(timer); timer = null; running = false;
      emit(EV.done, { ok, cancelled, message: msg, elapsedMs: elapsed });
    };

    timer = setInterval(() => {
      const wall = Date.now() - t0;
      const t = Math.min(1, wall / totalWall);
      let pct = 100 * (t * t * (3 - 2 * t));           // smoothstep
      pct = Math.max(prevPct, Math.min(99.6, pct));    // monotonic
      if (t >= 1) pct = 100;
      prevPct = pct;

      const pi = pct < 8 ? 0 : pct < 22 ? 1 : pct < 94 ? 2 : 3;
      const speed = o.quick ? 0 : Math.round(simSpeed * (0.92 + 0.16 * Math.abs(Math.sin(t * 9))));
      const processed = dev.sizeBytes * pct / 100;
      const elapsed = o.quick ? wall : (processed / simSpeed) * 1000;
      const eta = o.quick ? Math.max(0, (totalWall - wall) / 1000) : (dev.sizeBytes - processed) / simSpeed;
      const notes = ["Locking volume", "Cleaning partition table", "Writing file system", "Verifying volume"];

      if (pi !== phase) {
        phase = pi;
        if (pi === 1) {
          once("dp", () => {
            log("cmd", "diskpart /s kirei-script.txt");
            ["select disk " + dev.number, "clean", "convert " + o.scheme.toLowerCase(), "create partition primary", "select partition 1", ...(o.scheme === "MBR" ? ["active"] : []), "assign"].forEach((l, i) => setTimeout(() => log("cmd", l), i * 140));
          });
        }
        if (pi === 2) once("fmt", () => {
          log("ok", `Assigned drive letter ${dev.letter}:`);
          log("cmd", `format ${dev.letter}: /FS:${o.fileSystem} /V:${o.label} /X${o.quick ? " /Q" : ""}${o.clusterSize !== "default" ? " /A:" + o.clusterSize : ""}`);
        });
        if (pi === 3) once("fin", () => log("info", "Verifying volume metadata…"));
      }
      [25, 50, 75].forEach((m) => { if (pct >= m) once("p" + m, () => log("info", `  ${m} percent completed`)); });

      emit(EV.progress, { phase: PHASES[pi], phaseIndex: pi, percent: pct, speedBps: speed, etaSeconds: eta, elapsedMs: Math.round(elapsed), note: notes[pi] });

      if (t >= 1) {
        const summary = `Formatted ${dev.model} · ${o.scheme} · ${o.fileSystem} · ${clusterTxt} clusters in ${fmtClock(elapsed)}`;
        log("ok", `Volume ${dev.letter}: online · ${o.fileSystem} · ${fmtBytes(dev.sizeBytes)} · label "${o.label}"`);
        dev.fileSystem = o.fileSystem; dev.partitionStyle = o.scheme;
        dev.volumeLabel = o.label; dev.usedBytes = 0; dev.volumeBytes = dev.sizeBytes;
        if (o.eject) { dev.ejected = true; log("ok", "Drive safely ejected — you can unplug it now."); }
        log("ok", summary);
        finish(true, false, summary, Math.round(elapsed));
        setTimeout(() => emit(EV.devices, clone()), 350);
      }
    }, 80);

    api._cancel = () => {
      if (!running) return;
      const wall = Date.now() - t0;
      log("warn", "Cancelled — the device may be partially formatted. Re-run the format to restore it.");
      finish(false, true, "Operation cancelled", wall);
    };
    return Promise.resolve();
  }

  const api = {
    demo: true,
    _cancel: null,
    list: () => new Promise((res) => setTimeout(() => res(clone()), 280)),
    start,
    cancel: () => { if (api._cancel) api._cancel(); return Promise.resolve(); },
    eject: (id) => {
      const d = devices.find((x) => x.id === id);
      if (!d) return Promise.reject("Device not found");
      d.ejected = true;
      log("ok", `Ejected ${d.model} (${d.letter}:)`);
      emit(EV.devices, clone());
      return Promise.resolve();
    },
    reconnect: (id) => {
      const d = devices.find((x) => x.id === id);
      if (d) { d.ejected = false; log("info", `Reconnected ${d.model}`); emit(EV.devices, clone()); }
      return Promise.resolve();
    },
    info: () => Promise.resolve({ mode: "demo", os: "browser", engine: "simulation", version: "0.1.0" }),
    admin: () => Promise.resolve(true),
    on: (ev, cb) => { (handlers[ev] = handlers[ev] || []).push(cb); },
  };
  return api;
}

/* ───────────────────────── formatting helpers ───────────────────────── */
function fmtBytes(b) {
  if (!b || b <= 0) return "0 GB";
  if (b >= 1 << 40) return (b / 2 ** 40).toFixed(2) + " TB";
  return (b / GB).toFixed(1) + " GB";
}
function fmtSpeed(bps) { return bps > 0 ? (bps / MB).toFixed(1) + " MB/s" : "—"; }
function fmtETA(s) {
  if (!s || s <= 0 || !isFinite(s)) return "—";
  s = Math.ceil(s);
  if (s < 60) return s + "s";
  return fmtClock(s * 1000);
}
function fmtClock(ms) {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
function fmtCluster(v) {
  if (v === "default") return "Default";
  const n = parseInt(v, 10);
  return n >= 1024 ? (n / 1024) + " KB" : n + " B";
}
function sanitizeLabel(v, fs) {
  let s = v.replace(/[^A-Za-z0-9 _-]/g, "");
  if (fs === "FAT32") s = s.toUpperCase();
  return s.slice(0, FS_MAX_LABEL[fs]);
}
function selected() { return state.devices.find((d) => d.id === state.selectedId) || null; }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

/* ───────────────────────── sound design ───────────────────────── */
let actx = null;
function ensureAudio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* silent */ } }
  if (actx && actx.state === "suspended") actx.resume();
}
function tone(freq, dur, type, gain, when = 0, glideTo = null) {
  if (!state.sound || !actx) return;
  const t = actx.currentTime + when;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(actx.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
const sfx = {
  tick:    () => tone(1700, 0.03, "square", 0.025),
  phase:   () => { tone(660, 0.07, "sine", 0.05); tone(880, 0.09, "sine", 0.05, 0.07); },
  start:   () => tone(190, 0.3, "sawtooth", 0.05, 0, 560),
  success: () => { tone(523, 0.32, "triangle", 0.09); tone(659, 0.32, "triangle", 0.09, 0.1); tone(784, 0.5, "triangle", 0.1, 0.2); },
  error:   () => { tone(170, 0.32, "sawtooth", 0.07); tone(120, 0.4, "sawtooth", 0.07, 0.12); },
  cancel:  () => tone(420, 0.24, "sine", 0.06, 0, 230),
};

/* ───────────────────────── toasts ───────────────────────── */
const TOAST_ICONS = {
  success: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M8 12.5l2.6 2.6L16 9.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3L2 20h20L12 3z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 9.5v4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="17" r="1" fill="currentColor"/></svg>',
  error: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5M12 8h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};
function toast(type, text) {
  const box = $("#toasts");
  while (box.children.length >= 4) box.firstChild.remove();
  const el = document.createElement("div");
  el.className = "toast " + type;
  el.innerHTML = `${TOAST_ICONS[type]}<p>${esc(text)}</p><button class="tx" aria-label="Dismiss">×</button>`;
  const kill = () => { el.classList.add("out"); setTimeout(() => el.remove(), 260); };
  el.querySelector(".tx").addEventListener("click", kill);
  box.appendChild(el);
  setTimeout(kill, 4400);
}

/* ───────────────────────── activity log ───────────────────────── */
function passesFilter(l) {
  if (state.filter === "all") return true;
  if (state.filter === "info") return l.level === "info" || l.level === "ok" || l.level === "cmd";
  return l.level === "warn" || l.level === "error";
}
function lineEl(l) {
  const d = new Date(l.ts || Date.now());
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  const tags = { info: "INFO", ok: "OK", warn: "WARN", error: "ERR", cmd: "CMD" };
  const el = document.createElement("div");
  el.className = "line " + l.level;
  el.innerHTML = `<span class="lt">${time}</span><span class="tag">${tags[l.level] || "INFO"}</span><span class="lm">${esc(l.text)}</span>`;
  return el;
}
function addLog(l) {
  state.logBuf.push(l);
  if (state.logBuf.length > 600) state.logBuf.shift();
  const box = $("#logLines");
  const empty = box.querySelector(".log-empty"); if (empty) empty.remove();
  if (passesFilter(l)) {
    box.appendChild(lineEl(l));
    while (box.children.length > 600) box.firstChild.remove();
    if (state.autoscroll) box.scrollTop = box.scrollHeight;
  }
}
function rebuildLog() {
  const box = $("#logLines");
  box.innerHTML = "";
  const rows = state.logBuf.filter(passesFilter);
  if (!rows.length) { box.innerHTML = '<div class="log-empty">No entries for this filter yet.</div>'; return; }
  const frag = document.createDocumentFragment();
  rows.forEach((l) => frag.appendChild(lineEl(l)));
  box.appendChild(frag);
  if (state.autoscroll) box.scrollTop = box.scrollHeight;
}

/* ───────────────────────── device rendering ───────────────────────── */
const EJECT_SVG = '<svg viewBox="0 0 24 24" fill="none"><path d="M12 5l7 9H5l7-9z" fill="currentColor"/><rect x="5" y="17" width="14" height="2.4" rx="1" fill="currentColor"/></svg>';

function renderDevices() {
  const box = $("#deviceList");
  const sig = JSON.stringify(state.devices) + "|" + state.selectedId + "|" + state.running;
  if (sig === state.devSig) return;
  state.devSig = sig;
  $("#devCount").textContent = state.devices.length;

  if (!state.devices.length) {
    box.innerHTML = `
      <div class="empty">
        <svg viewBox="0 0 120 84" fill="none">
          <rect class="dash" x="14" y="26" width="72" height="32" rx="7" stroke="#5E6B82" stroke-width="2"/>
          <rect x="86" y="33" width="22" height="18" rx="3" stroke="url(#lg)" stroke-width="2"/>
          <path d="M91 38h4M91 46h4" stroke="url(#lg)" stroke-width="2" stroke-linecap="round"/>
          <circle cx="30" cy="42" r="4" stroke="#2BE4C6" stroke-width="2"/>
          <path d="M42 42h30" stroke="#5E6B82" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 5"/>
        </svg>
        <p>No removable drives detected</p>
        <small>Plug in a USB stick — auto-detect scans every 2 seconds,<br/>or press the rescan button above.</small>
      </div>`;
    return;
  }

  box.innerHTML = state.devices.map((d) => {
    const sel = d.id === state.selectedId;
    const usedPct = d.volumeBytes > 0 ? Math.min(100, (d.usedBytes / d.volumeBytes) * 100) : 0;
    const chips = [
      `<span class="chip bus">${esc(d.bus || "USB")}</span>`,
      `<span class="chip fs">${esc(d.fileSystem || "RAW")}</span>`,
      d.partitionStyle ? `<span class="chip pt">${esc(d.partitionStyle)}</span>` : "",
      d.letter ? `<span class="chip lt">${esc(d.letter)}${d.letter.length === 1 ? ":" : ""}</span>` : "",
      d.ejected ? `<span class="chip ej">EJECTED</span>` : "",
    ].join("");
    const used = d.volumeBytes > 0 && !d.ejected ? `
      <div class="used-wrap">
        <div class="used-bar"><div class="used-fill" style="width:${usedPct.toFixed(1)}%"></div></div>
        <div class="used-meta">${fmtBytes(d.usedBytes)} used of ${fmtBytes(d.volumeBytes)}${d.volumeLabel ? " · " + esc(d.volumeLabel) : ""}</div>
      </div>` : "";
    const actions = [];
    if (sel && !state.running && !d.ejected && (backend.demo || d.letter))
      actions.push(`<button class="mini-btn eject-btn" data-id="${d.id}" title="Safely eject">${EJECT_SVG}EJECT</button>`);
    if (d.ejected && backend.demo)
      actions.push(`<button class="mini-btn re reconnect-btn" data-id="${d.id}">↻ RECONNECT</button>`);
    return `
      <button class="device-card${sel ? " sel" : ""}${d.ejected ? " ejected" : ""}" data-id="${d.id}">
        <div class="dev-top">
          <span class="cap">${fmtBytes(d.sizeBytes).split(" ")[0]}<small>${fmtBytes(d.sizeBytes).split(" ")[1]}</small></span>
          <span class="dev-model">${esc(d.model)}</span>
        </div>
        <div class="chips">${chips}</div>
        ${used}
        ${actions.length ? `<div class="dev-actions">${actions.join("")}</div>` : ""}
      </button>`;
  }).join("");
}

function handleDevices(list) {
  const incoming = list || [];
  if (state.prevIds !== null && !state.running) {
    const now = new Set(incoming.map((d) => d.id));
    incoming.forEach((d) => { if (!state.prevIds.has(d.id)) toast("success", "Connected: " + d.model); });
    state.devices.forEach((d) => { if (!now.has(d.id)) toast("warn", "Disconnected: " + d.model); });
  }
  state.prevIds = new Set(incoming.map((d) => d.id));
  state.devices = incoming;
  if (state.selectedId && !incoming.some((d) => d.id === state.selectedId)) {
    state.selectedId = null;
    if (!$("#scrim").classList.contains("hidden")) closeModal();
  }
  if (!state.selectedId && incoming.length) {
    const first = incoming.find((d) => !d.ejected);
    if (first) selectDevice(first.id, true);
  }
  renderDevices();
  syncConfig();
}

function selectDevice(id, silent) {
  const d = state.devices.find((x) => x.id === id);
  if (!d || state.running) return;
  if (d.ejected) { toast("info", "This drive is ejected — reconnect it to format."); return; }
  state.selectedId = id;
  if (!silent) sfx.tick();
  if (state.opts.fs === "FAT32" && d.sizeBytes > 32 * GB) {
    state.opts.fs = "exFAT";
    toast("info", "FAT32 is limited to 32 GB on Windows — switched to exFAT.");
    rebuildCluster();
    relabel();
  }
  renderDevices();
  syncConfig();
}

/* ───────────────────────── config sync ───────────────────────── */
function rebuildCluster() {
  const sel = $("#clusterSel");
  const allowed = CLUSTERS[state.opts.fs];
  if (!allowed.includes(state.opts.cluster)) state.opts.cluster = "default";
  sel.innerHTML = allowed.map((v) => `<option value="${v}"${v === state.opts.cluster ? " selected" : ""}>${fmtCluster(v)}${v === "default" ? " (recommended)" : ""}</option>`).join("");
}
function relabel() {
  const inp = $("#volLabel");
  inp.maxLength = FS_MAX_LABEL[state.opts.fs];
  const clean = sanitizeLabel(inp.value, state.opts.fs);
  if (clean !== inp.value) inp.value = clean;
  state.opts.label = clean;
  updateLabelMeta();
}
function updateLabelMeta() {
  const max = FS_MAX_LABEL[state.opts.fs];
  const len = $("#volLabel").value.length;
  const c = $("#labelCount");
  c.textContent = `${len}/${max}`;
  c.classList.toggle("max", len >= max);
  $("#labelDot").classList.toggle("warn", len === 0);
}

function syncConfig() {
  const d = selected();
  const o = state.opts;

  $$("#fsCards .fs-card").forEach((c) => {
    const fs = c.dataset.fs;
    const locked = fs === "FAT32" && d && d.sizeBytes > 32 * GB;
    c.classList.toggle("sel", fs === o.fs);
    c.classList.toggle("locked", !!locked);
    c.querySelector(".fs-note").textContent = locked ? ">32 GB unsupported on Windows" : "";
  });

  $("#schemeSeg").dataset.active = o.scheme;
  $$("#schemeSeg .seg-btn").forEach((b) => b.classList.toggle("on", b.dataset.scheme === o.scheme));
  $("#schemeHint").textContent = o.scheme === "MBR"
    ? "Target: BIOS or UEFI-CSM · legacy compatible"
    : "Target: UEFI (non-CSM) · modern standard";

  $("#quickHint").textContent = o.quick
    ? "Skip the full surface scan (recommended)"
    : "Full format writes every sector — slow on large drives";
  $("#quickHint").classList.toggle("warn", !o.quick);

  const cl = o.cluster === "default" ? "default" : fmtCluster(o.cluster);
  const label = o.label || "KIREI_USB";
  $("#summaryLine").innerHTML = d
    ? `Will create → <b>${o.scheme}</b> · <b>${o.fs}</b> · ${cl} clusters · “${esc(label)}” · ${o.quick ? "quick" : "full"} format`
    : "Will create → select a target device first";

  const btn = $("#btnStart");
  if (state.running) {
    btn.disabled = false;
    btn.classList.add("is-running");
    $("#startLabel").innerHTML = '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/></svg>CANCEL OPERATION';
    $("#startSub").textContent = "Abort — the device may be left partially formatted";
  } else {
    btn.classList.remove("is-running");
    $("#startLabel").innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>START FORMAT';
    const ok = d && !d.ejected;
    btn.disabled = !ok;
    $("#startSub").textContent = !d ? "Select a device to begin"
      : d.ejected ? "Re-insert the drive to format"
      : `Erases everything on ${d.model}`;
  }
  $("#cfgFields").disabled = state.running;
  $("#btnRefresh").disabled = state.running;
  $(".rail").classList.toggle("locked", state.running);
}

function saveOpts() {
  try { localStorage.setItem("kirei.opts", JSON.stringify(state.opts)); } catch (e) { /* ignore */ }
}
function loadOpts() {
  try {
    const raw = localStorage.getItem("kirei.opts");
    if (!raw) return;
    const o = JSON.parse(raw);
    if (["FAT32", "NTFS", "exFAT"].includes(o.fs)) state.opts.fs = o.fs;
    if (["MBR", "GPT"].includes(o.scheme)) state.opts.scheme = o.scheme;
    if (typeof o.label === "string") state.opts.label = o.label;
    if (typeof o.cluster === "string") state.opts.cluster = o.cluster;
    state.opts.quick = o.quick !== false;
    state.opts.eject = !!o.eject;
  } catch (e) { /* ignore */ }
}

/* ───────────────────────── progress & run lifecycle ───────────────────────── */
function setStatus(kind, text) {
  $("#stateDot").className = "state-dot " + kind;
  $("#stateText").textContent = text;
}
function setStepper(phaseIndex, mode) {
  const steps = $$("#stepper .step"), links = $$("#stepper .link");
  steps.forEach((s, i) => {
    s.classList.remove("active", "done", "halt");
    if (mode === "ok" || i < phaseIndex) s.classList.add("done");
    else if (i === phaseIndex) s.classList.add(mode === "halt" ? "halt" : "active");
  });
  links.forEach((l, i) => l.classList.toggle("pass", mode === "ok" || i < phaseIndex));
}
function resetProgressUI() {
  state.lastPhase = -1; state.lastPct = 0;
  $("#bar").className = "bar running";
  $("#barFill").style.width = "0%";
  const p = $("#pctVal"); p.className = "pct"; p.innerHTML = '0<span>%</span>';
  $("#phaseName").textContent = "PREPARING";
  $("#statElapsed").textContent = "0:00";
  $("#statSpeed").textContent = "—";
  $("#statETA").textContent = "—";
  setStepper(0, "run");
}

function onProgress(p) {
  if (!state.running) return;
  const pct = Math.min(100, Math.max(state.lastPct, p.percent));
  state.lastPct = pct;
  $("#barFill").style.width = pct.toFixed(2) + "%";
  $("#pctVal").innerHTML = `${Math.floor(pct)}<span>%</span>`;
  $("#phaseName").textContent = (p.phase || "").toUpperCase();
  $("#statSpeed").textContent = fmtSpeed(p.speedBps);
  $("#statETA").textContent = fmtETA(p.etaSeconds);
  if (backend.demo) $("#statElapsed").textContent = fmtClock(p.elapsedMs);
  if (p.phaseIndex !== state.lastPhase) {
    if (state.lastPhase >= 0) sfx.phase();
    state.lastPhase = p.phaseIndex;
    setStepper(p.phaseIndex, "run");
  }
  setStatus("run", `${p.phase} · ${Math.floor(pct)}%${p.note ? " · " + p.note : ""}`);
}

function beginRun(opts) {
  state.running = true;
  state.runStartWall = Date.now();
  resetProgressUI();
  syncConfig();
  renderDevices();
  setStatus("run", "Preparing · 0%");
  sfx.start();
  addLog({ level: "info", text: "Operation started — target locked for writing.", ts: Date.now() });

  if (!backend.demo) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = setInterval(() => {
      if (state.running) $("#statElapsed").textContent = fmtClock(Date.now() - state.runStartWall);
    }, 500);
  }

  backend.start(opts).catch((err) => {
    const msg = typeof err === "string" ? err : (err && err.message) || String(err);
    addLog({ level: "error", text: msg, ts: Date.now() });
    finishRun({ ok: false, cancelled: false, message: msg, elapsedMs: Date.now() - state.runStartWall });
  });
}

function finishRun(res) {
  state.running = false;
  clearInterval(state.elapsedTimer);
  $("#statElapsed").textContent = fmtClock(res.elapsedMs || Date.now() - state.runStartWall);
  $("#statETA").textContent = "—";
  const bar = $("#bar"), pct = $("#pctVal");
  bar.classList.remove("running");

  if (res.ok) {
    bar.classList.add("ok"); pct.className = "pct ok";
    pct.innerHTML = '100<span>%</span>';
    $("#barFill").style.width = "100%";
    $("#phaseName").textContent = "COMPLETE";
    setStepper(4, "ok");
    setStatus("ok", `Completed in ${fmtClock(res.elapsedMs)} — drive is clean`);
    toast("success", res.message || "Format complete");
    sfx.success();
    if (!backend.demo) setTimeout(() => refreshDevices(true), 900);
  } else if (res.cancelled) {
    bar.classList.add("warn"); pct.className = "pct warn";
    $("#phaseName").textContent = "CANCELLED";
    setStepper(Math.max(0, state.lastPhase), "halt");
    setStatus("warn", "Cancelled — device may be partially formatted");
    toast("warn", "Operation cancelled. Re-run the format to restore the drive.");
    sfx.cancel();
    if (!backend.demo) setTimeout(() => refreshDevices(true), 900);
  } else {
    bar.classList.add("err"); pct.className = "pct err";
    $("#phaseName").textContent = "FAILED";
    setStepper(Math.max(0, state.lastPhase), "halt");
    setStatus("err", "Failed — " + (res.message || "see activity log"));
    toast("error", res.message || "Format failed — see activity log");
    sfx.error();
  }
  syncConfig();
  renderDevices();
}

/* ───────────────────────── modal ───────────────────────── */
function openModal() {
  const d = selected();
  if (!d || state.running) return;
  const o = state.opts;
  $("#mModel").textContent = d.model;
  $("#mSize").textContent = fmtBytes(d.sizeBytes);
  $("#mLetter").textContent = d.letter ? (d.letter.length === 1 ? d.letter + ":" : d.letter) : "not mounted";
  $("#mFrom").textContent = `${d.fileSystem || "RAW"} · ${d.partitionStyle || "no table"}`;
  $("#mTo").textContent = `${o.scheme} · ${o.fs} · ${o.cluster === "default" ? "default" : fmtCluster(o.cluster)} clusters · "${o.label || "KIREI_USB"}"`;
  $("#mQuick").textContent = o.quick ? "Quick format" : "Full format (slow)";
  $("#mAdminNote").classList.toggle("hide", !(state.live && !state.admin && state.os === "windows"));
  $("#mCheck").checked = false;
  $("#mConfirm").disabled = true;
  $("#scrim").classList.remove("hidden");
  setTimeout(() => $("#mCheck").focus(), 120);
}
function closeModal() {
  $("#scrim").classList.add("hidden");
  $("#btnStart").focus();
}

/* ───────────────────────── refresh ───────────────────────── */
let refreshing = false;
async function refreshDevices(quiet) {
  if (refreshing || state.running) return;
  refreshing = true;
  $("#refreshIco").classList.add("spinning");
  try {
    const list = await backend.list();
    handleDevices(list);
    if (!quiet) toast("info", `${state.devices.length} removable device${state.devices.length === 1 ? "" : "s"} found`);
  } catch (err) {
    toast("error", "Device scan failed: " + err);
  } finally {
    refreshing = false;
    $("#refreshIco").classList.remove("spinning");
  }
}

/* ───────────────────────── static UI wiring ───────────────────────── */
function wireUI() {
  // sound toggle
  const applySound = () => {
    $("#icoSoundOn").classList.toggle("hide", !state.sound);
    $("#icoSoundOff").classList.toggle("hide", state.sound);
    $("#btnSound").title = state.sound ? "Sound on — click to mute" : "Sound muted — click to unmute";
    $("#btnSound").classList.toggle("pressed", state.sound);
  };
  try { state.sound = localStorage.getItem("kirei.sound") !== "off"; } catch (e) { /* ignore */ }
  applySound();
  $("#btnSound").addEventListener("click", () => {
    ensureAudio();
    state.sound = !state.sound;
    try { localStorage.setItem("kirei.sound", state.sound ? "on" : "off"); } catch (e) { /* ignore */ }
    applySound();
    if (state.sound) sfx.tick();
  });
  document.addEventListener("pointerdown", ensureAudio, { once: true });

  // window controls
  $("#btnMin").addEventListener("click", () => window.runtime && window.runtime.WindowMinimise());
  $("#btnMax").addEventListener("click", () => window.runtime && window.runtime.WindowToggleMaximise());
  $("#btnClose").addEventListener("click", () => window.runtime && window.runtime.Quit());

  // refresh
  $("#btnRefresh").addEventListener("click", () => { sfx.tick(); refreshDevices(false); });

  // device list — single delegated listener survives re-renders
  $("#deviceList").addEventListener("click", (e) => {
    const ej = e.target.closest(".eject-btn");
    if (ej) {
      e.stopPropagation();
      backend.eject(ej.dataset.id)
        .then(() => { if (!backend.demo) toast("success", "Drive ejected safely"); })
        .catch((err) => toast("error", "Eject failed: " + err));
      return;
    }
    const re = e.target.closest(".reconnect-btn");
    if (re) { e.stopPropagation(); backend.reconnect && backend.reconnect(re.dataset.id); return; }
    const card = e.target.closest(".device-card");
    if (card) selectDevice(card.dataset.id);
  });

  // volume label
  $("#volLabel").addEventListener("input", () => {
    const inp = $("#volLabel");
    const clean = sanitizeLabel(inp.value, state.opts.fs);
    if (clean !== inp.value) inp.value = clean;
    state.opts.label = clean;
    updateLabelMeta(); syncConfig(); saveOpts();
  });

  // filesystem cards
  $("#fsCards").addEventListener("click", (e) => {
    const card = e.target.closest(".fs-card");
    if (!card || state.running) return;
    if (card.classList.contains("locked")) {
      toast("warn", "Windows cannot format volumes larger than 32 GB as FAT32 — use exFAT or NTFS.");
      return;
    }
    state.opts.fs = card.dataset.fs;
    sfx.tick(); rebuildCluster(); relabel(); syncConfig(); saveOpts();
  });

  // partition scheme
  $("#schemeSeg").addEventListener("click", (e) => {
    const b = e.target.closest(".seg-btn");
    if (!b || state.running) return;
    state.opts.scheme = b.dataset.scheme;
    sfx.tick(); syncConfig(); saveOpts();
  });

  // cluster size
  $("#clusterSel").addEventListener("change", (e) => {
    state.opts.cluster = e.target.value;
    sfx.tick(); syncConfig(); saveOpts();
  });

  // toggles
  $("#tglQuick").addEventListener("change", (e) => { state.opts.quick = e.target.checked; sfx.tick(); syncConfig(); saveOpts(); });
  $("#tglEject").addEventListener("change", (e) => { state.opts.eject = e.target.checked; sfx.tick(); saveOpts(); });

  // start / cancel
  $("#btnStart").addEventListener("click", () => {
    if (state.running) {
      $("#btnStart").disabled = true;
      addLog({ level: "info", text: "Cancel requested by user…", ts: Date.now() });
      backend.cancel().catch(() => {});
      return;
    }
    openModal();
  });

  // modal
  $("#mCheck").addEventListener("change", (e) => { $("#mConfirm").disabled = !e.target.checked; if (e.target.checked) sfx.tick(); });
  $("#mCancel").addEventListener("click", closeModal);
  $("#scrim").addEventListener("click", (e) => { if (e.target === $("#scrim") && !state.running) closeModal(); });
  $("#mConfirm").addEventListener("click", () => {
    const d = selected();
    if (!d || $("#mCheck").checked === false) return;
    closeModal();
    beginRun({
      deviceId: d.id, fileSystem: state.opts.fs, scheme: state.opts.scheme,
      label: state.opts.label || "KIREI_USB", clusterSize: state.opts.cluster,
      quick: state.opts.quick, eject: state.opts.eject,
    });
  });

  // log controls
  $("#fltGroup").addEventListener("click", (e) => {
    const b = e.target.closest(".flt");
    if (!b) return;
    state.filter = b.dataset.flt;
    $$("#fltGroup .flt").forEach((x) => x.classList.toggle("on", x === b));
    sfx.tick(); rebuildLog();
  });
  $("#btnAuto").addEventListener("click", () => {
    state.autoscroll = !state.autoscroll;
    $("#btnAuto").classList.toggle("pressed", state.autoscroll);
    $("#btnAuto").setAttribute("aria-pressed", String(state.autoscroll));
    if (state.autoscroll) $("#logLines").scrollTop = $("#logLines").scrollHeight;
  });
  $("#btnCopy").addEventListener("click", async () => {
    const text = state.logBuf.filter(passesFilter)
      .map((l) => `${new Date(l.ts).toLocaleTimeString()} [${l.level.toUpperCase()}] ${l.text}`).join("\n");
    try { await navigator.clipboard.writeText(text); toast("success", "Log copied to clipboard"); }
    catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast("success", "Log copied to clipboard"); }
      catch (e2) { toast("error", "Copy failed"); }
      ta.remove();
    }
  });
  $("#btnClear").addEventListener("click", () => { state.logBuf = []; rebuildLog(); });

  // keyboard
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#scrim").classList.contains("hidden") && !state.running) closeModal();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") { e.preventDefault(); refreshDevices(false); }
    if (e.key === "Enter" && !$("#scrim").classList.contains("hidden") && !$("#mConfirm").disabled) $("#mConfirm").click();
  });
}

/* ───────────────────────── boot ───────────────────────── */
async function init() {
  wireUI();
  loadOpts();
  $("#volLabel").value = state.opts.label;
  $("#tglQuick").checked = state.opts.quick;
  $("#tglEject").checked = state.opts.eject;
  rebuildCluster(); relabel(); syncConfig();

  state.live = await waitForWails(1500);
  backend = state.live ? liveBackend() : demoBackend();
  state.os = "";

  const badge = $("#modeBadge");
  if (state.live) {
    const info = await backend.info().catch(() => ({ os: "?", engine: "?" }));
    state.os = info.os || "";
    badge.classList.add("live");
    $("#modeText").textContent = "LIVE · " + (info.os || "").toUpperCase();
    $("#backendText").textContent = `${info.engine}`;
    $("#railHint").textContent = "Auto-detect on · scanning every 2 s";
    state.admin = await backend.admin().catch(() => true);
    if (!state.admin && state.os === "windows") {
      $("#adminChip").classList.remove("hide");
      addLog({ level: "warn", text: "Not elevated — diskpart needs Administrator rights. Relaunch KireiUSB as Administrator to format drives.", ts: Date.now() });
    }
  } else {
    badge.classList.add("demo");
    $("#modeText").textContent = "SIMULATION";
    $("#winCtrls").classList.add("hide");
    $("#backendText").textContent = "browser preview · simulated engine";
    $("#railHint").textContent = "Simulation dataset · 3 virtual drives · open inside Wails for real hardware";
    addLog({ level: "info", text: "Wails runtime not detected — running the built-in simulation with 3 virtual drives. Every control is live.", ts: Date.now() });
  }

  backend.on(EV.devices, (list) => handleDevices(list));
  backend.on(EV.log, (l) => addLog(l));
  backend.on(EV.progress, (p) => onProgress(p));
  backend.on(EV.done, (res) => finishRun(res));

  addLog({ level: "ok", text: "KireiUSB v0.1.0 — Stage 1 formatter (USB detect · MBR/GPT · FAT32/NTFS/exFAT · live progress)", ts: Date.now() });
  await refreshDevices(true);
  if (!state.devices.length) setStatus("idle", "Idle · awaiting device — plug in a USB drive");
  else setStatus("idle", `Idle · ${state.devices.length} device${state.devices.length === 1 ? "" : "s"} ready`);
}

document.addEventListener("DOMContentLoaded", init);