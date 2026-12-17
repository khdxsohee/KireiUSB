"use strict";
const $ = (s) => document.querySelector(s);
const GB = 1 << 30, MB = 1 << 20;
const EV = { devices: "kirei:devices", log: "kirei:log", progress: "kirei:progress", done: "kirei:done" };
const PHASES = ["Preparing", "Partitioning", "Writing", "Finalizing"];
const FS_MAX_LABEL = { FAT32: 11, NTFS: 32, exFAT: 15 };
const CLUSTERS = {
  FAT32: ["default", "4096", "8192", "16384", "32768"],
  NTFS:  ["default", "4096", "8192", "16384", "32768", "65536"],
  exFAT: ["default", "16384", "32768", "65536", "131072"],
};

const state = {
  live: false, os: "", admin: true,
  devices: [], selectedId: null, prevIds: null,
  running: false, lastPct: 0,
  iso: null,
  opts: { fs: "FAT32", scheme: "MBR", label: "KIREI_USB", cluster: "default", quick: true, eject: false,
          imageOption: "standard", wimIndex: 1, extLabel: true, badBlocks: 0 },
  sound: true, logBuf: [], logOpen: false, runStartWall: 0, elapsedTimer: null, devSig: "",
};
let backend = null;

/* ---------- backend ---------- */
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
    list: () => A.ListDevices(), start: (o) => A.StartFormat(o), cancel: () => A.CancelFormat(),
    eject: (id) => A.EjectDevice(id), info: () => A.BackendInfo(), admin: () => A.IsAdmin(),
    selectISO: () => A.SelectISO(), analyze: (p) => A.AnalyzeISO(p),
    on: (ev, cb) => window.runtime.EventsOn(ev, cb),
  };
}
function demoBackend() {
  const handlers = {};
  const emit = (ev, p) => (handlers[ev] || []).forEach((h) => setTimeout(() => h(p), 0));
  const log = (level, text) => emit(EV.log, { level, text, ts: Date.now() });
  let devices = [
    { id: "usb-1", number: 1, model: "Kingston DataTraveler 3.0", sizeBytes: 31000000000, bus: "USB 3.2", letter: "E", fileSystem: "FAT32", partitionStyle: "MBR", usedBytes: 9400000000, volumeBytes: 30980000000, volumeLabel: "KINGSTON", removable: true, ejected: false },
    { id: "usb-2", number: 2, model: "SanDisk Ultra Flair", sizeBytes: 62500000000, bus: "USB 3.2", letter: "F", fileSystem: "exFAT", partitionStyle: "GPT", usedBytes: 21700000000, volumeBytes: 62480000000, volumeLabel: "SANDISK64", removable: true, ejected: false },
    { id: "usb-3", number: 3, model: "Samsung FIT Plus", sizeBytes: 125000000000, bus: "USB 3.2", letter: "G", fileSystem: "NTFS", partitionStyle: "MBR", usedBytes: 3100000000, volumeBytes: 124900000000, volumeLabel: "SAMSUNG128", removable: true, ejected: false },
  ];
  let timer = null, running = false;
  const clone = () => JSON.parse(JSON.stringify(devices));
  const DEMO_ISO = {
    path: "C:\\ISOs\\Win11_23H2_English_x64.iso", name: "Win11_23H2_English_x64.iso",
    type: "windows", label: "CCCOMA_X64FRE_EN-GB_DV9", sizeBytes: 6200000000,
    wimPath: "sources\\install.wim", wimSize: 4800000000,
    editions: [{ index: 1, name: "Windows 11 Home" }, { index: 2, name: "Windows 11 Pro" }, { index: 3, name: "Windows 11 Education" }],
  };
  function start(o) {
    if (running) return Promise.reject("An operation is already running");
    const dev = devices.find((d) => d.id === o.deviceId);
    if (!dev) return Promise.reject("Target device not found");
    if (dev.ejected) return Promise.reject("Device is ejected — reconnect it first");
    running = true;
    const bootable = !!o.isoPath;
    const totalWall = bootable ? 14000 : (o.quick ? 5200 : 15000);
    const simSpeed = 47 * MB, t0 = Date.now();
    let prevPct = 0, phase = -1; const fired = {};
    const once = (k, fn) => { if (!fired[k]) { fired[k] = true; fn(); } };
    const copyFiles = ["bootmgr", "boot/bcd", "efi/boot/bootx64.efi", "sources/boot.wim", "sources/install.wim", "support/autorun.dll"];
    log("info", bootable
      ? `Bootable target: ${dev.model} · ISO ${o.isoPath.split("\\").pop()} · ${o.scheme} · ${o.fileSystem}`
      : `Target: ${dev.model} (${fmtBytes(dev.sizeBytes)}) · ${o.scheme} · ${o.fileSystem}`);
    const finish = (ok, cancelled, msg, elapsed) => {
      clearInterval(timer); timer = null; running = false;
      emit(EV.done, { ok, cancelled, message: msg, elapsedMs: elapsed });
    };
    timer = setInterval(() => {
      const wall = Date.now() - t0, t = Math.min(1, wall / totalWall);
      let pct = 100 * (t * t * (3 - 2 * t));
      pct = Math.max(prevPct, Math.min(99.6, pct)); if (t >= 1) pct = 100; prevPct = pct;
      const pi = pct < 8 ? 0 : pct < 25 ? 1 : pct < 92 ? 2 : 3;
      const speed = Math.round(simSpeed * (0.92 + 0.16 * Math.abs(Math.sin(t * 9))));
      const processed = (bootable ? 6200000000 : dev.sizeBytes) * pct / 100;
      const elapsed = o.quick && !bootable ? wall : (processed / simSpeed) * 1000;
      const eta = (6200000000 - processed) / simSpeed;
      let file = "";
      if (pi !== phase) {
        phase = pi;
        if (pi === 1) once("dp", () => {
          log("cmd", "diskpart /s kirei-script.txt");
          ["select disk " + dev.number, "clean", "convert " + o.scheme.toLowerCase(), "create partition primary", "assign"].forEach((l, i) => setTimeout(() => log("cmd", l), i * 120));
        });
        if (pi === 2) once("wr", () => log("cmd", bootable ? "copying ISO files…" : `format ${dev.letter}: /FS:${o.fileSystem}${o.quick ? " /Q" : ""}`));
      }
      if (bootable && pi === 2) file = copyFiles[Math.min(copyFiles.length - 1, Math.floor((pct - 25) / 12))];
      emit(EV.progress, { phase: PHASES[pi], phaseIndex: pi, percent: pct, speedBps: speed, etaSeconds: eta, elapsedMs: Math.round(elapsed), note: "", file });
      if (t >= 1) {
        const summary = bootable
          ? `Bootable drive ready · ${dev.model} · ${o.scheme} in ${fmtClock(elapsed)}`
          : `Formatted ${dev.model} · ${o.scheme} · ${o.fileSystem} in ${fmtClock(elapsed)}`;
        log("ok", summary);
        if (!bootable) { dev.fileSystem = o.fileSystem; dev.partitionStyle = o.scheme; dev.volumeLabel = o.label; }
        dev.usedBytes = bootable ? 5200000000 : 0; dev.volumeBytes = dev.sizeBytes;
        if (o.eject) { dev.ejected = true; log("ok", "Drive safely ejected."); }
        finish(true, false, summary, Math.round(elapsed));
        setTimeout(() => emit(EV.devices, clone()), 350);
      }
    }, 80);
    api._cancel = () => {
      if (!running) return;
      log("warn", "Cancelled — device may be partially written.");
      finish(false, true, "Operation cancelled", Date.now() - t0);
    };
    return Promise.resolve();
  }
  const api = {
    demo: true, _cancel: null,
    list: () => new Promise((res) => setTimeout(() => res(clone()), 250)),
    start, cancel: () => { if (api._cancel) api._cancel(); return Promise.resolve(); },
    eject: (id) => {
      const d = devices.find((x) => x.id === id);
      if (!d) return Promise.reject("Device not found");
      d.ejected = true; log("ok", `Ejected ${d.model}`); emit(EV.devices, clone());
      return Promise.resolve();
    },
    reconnect: (id) => {
      const d = devices.find((x) => x.id === id);
      if (d) { d.ejected = false; emit(EV.devices, clone()); }
      return Promise.resolve();
    },
    selectISO: () => Promise.resolve(DEMO_ISO.path),
    analyze: () => new Promise((res) => setTimeout(() => res(JSON.parse(JSON.stringify(DEMO_ISO))), 400)),
    info: () => Promise.resolve({ mode: "demo", os: "browser", engine: "simulation", version: "0.2.0" }),
    admin: () => Promise.resolve(true),
    on: (ev, cb) => { (handlers[ev] = handlers[ev] || []).push(cb); },
  };
  return api;
}

/* ---------- helpers ---------- */
function fmtBytes(b) {
  if (!b || b <= 0) return "0 GB";
  if (b >= 1 << 40) return (b / 2 ** 40).toFixed(2) + " TB";
  return (b / GB).toFixed(1) + " GB";
}
function fmtSpeed(bps) { return bps > 0 ? (bps / MB).toFixed(1) + " MB/s" : ""; }
function fmtETA(s) { if (!s || s <= 0 || !isFinite(s)) return ""; s = Math.ceil(s); return s < 60 ? s + "s left" : fmtClock(s * 1000) + " left"; }
function fmtClock(ms) {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
function fmtCluster(v) { if (v === "default") return "Default"; const n = parseInt(v, 10); return n >= 1024 ? (n / 1024) + " KB" : n + " B"; }
function sanitizeLabel(v, fs) { let s = v.replace(/[^A-Za-z0-9 _-]/g, ""); if (fs === "FAT32") s = s.toUpperCase(); return s.slice(0, FS_MAX_LABEL[fs]); }
function selected() { return state.devices.find((d) => d.id === state.selectedId) || null; }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

/* ---------- sound ---------- */
let actx = null;
function ensureAudio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  if (actx && actx.state === "suspended") actx.resume();
}
function tone(f, dur, type, g, when = 0, glide = null) {
  if (!state.sound || !actx) return;
  const t = actx.currentTime + when, o = actx.createOscillator(), gn = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  if (glide) o.frequency.exponentialRampToValueAtTime(glide, t + dur);
  gn.gain.setValueAtTime(0.0001, t);
  gn.gain.exponentialRampToValueAtTime(g, t + 0.012);
  gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(gn).connect(actx.destination); o.start(t); o.stop(t + dur + 0.05);
}
const sfx = {
  tick: () => tone(1700, 0.025, "square", 0.018),
  start: () => tone(220, 0.22, "sine", 0.04, 0, 520),
  success: () => { tone(523, 0.25, "triangle", 0.06); tone(784, 0.4, "triangle", 0.07, 0.12); },
  error: () => tone(150, 0.3, "sawtooth", 0.05),
  cancel: () => tone(420, 0.2, "sine", 0.045, 0, 230),
};

/* ---------- toasts ---------- */
function toast(type, text) {
  const box = $("#toasts");
  while (box.children.length >= 3) box.firstChild.remove();
  const el = document.createElement("div");
  el.className = "toast " + type;
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 220); }, 3600);
}

/* ---------- log ---------- */
function addLog(l) {
  state.logBuf.push(l);
  if (state.logBuf.length > 500) state.logBuf.shift();
  const box = $("#logLines");
  const empty = box.querySelector(".log-empty"); if (empty) empty.remove();
  const d = new Date(l.ts || Date.now());
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  const tags = { info: "INFO", ok: "OK", warn: "WARN", error: "ERR", cmd: "CMD" };
  const el = document.createElement("div");
  el.className = "line " + l.level;
  el.innerHTML = `<span class="lt">${time}</span><span class="lv">${tags[l.level] || "INFO"}</span><span class="lm">${esc(l.text)}</span>`;
  box.appendChild(el);
  while (box.children.length > 500) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
}

/* ---------- ISO ---------- */
async function pickISO() {
  try {
    const path = await backend.selectISO();
    if (!path) return;
    $("#isoInfo").textContent = "Analyzing image…";
    const info = await backend.analyze(path);
    state.iso = info;
    if (info.type === "windows" && info.label) {
      state.opts.label = sanitizeLabel(info.label, state.opts.fs);
    }
    if (info.type !== "windows") {
      toast("info", "Non-Windows image — it will be written in DD mode (raw).");
    } else if (info.wimSize > 4 * GB && state.opts.fs === "FAT32") {
      toast("info", "install.wim is over 4 GB — it will be split for FAT32.");
    }
    syncUI();
  } catch (err) {
    state.iso = null;
    toast("error", "ISO analysis failed: " + err);
    syncUI();
  }
}
function clearISO() { state.iso = null; syncUI(); }

/* ---------- UI sync ---------- */
function rebuildCluster() {
  const sel = $("#clusterSel"), allowed = CLUSTERS[state.opts.fs];
  if (!allowed.includes(state.opts.cluster)) state.opts.cluster = "default";
  sel.innerHTML = allowed.map((v) => `<option value="${v}"${v === state.opts.cluster ? " selected" : ""}>${fmtCluster(v)}</option>`).join("");
}
function updateLabelMeta() {
  const max = FS_MAX_LABEL[state.opts.fs];
  $("#volLabel").maxLength = max;
  $("#labelCount").textContent = `${$("#volLabel").value.length}/${max}`;
}
function syncUI() {
  const d = selected(), o = state.opts, iso = state.iso;
  const dd = iso && iso.type !== "windows";
  const sig = JSON.stringify(state.devices) + "|" + state.selectedId;
  if (sig !== state.devSig) {
    state.devSig = sig;
    const sel = $("#devSel");
    sel.innerHTML = state.devices.length
      ? state.devices.map((x) => `<option value="${x.id}"${x.id === state.selectedId ? " selected" : ""}>${esc(x.model)} (${fmtBytes(x.sizeBytes)})${x.ejected ? " — ejected" : ""}</option>`).join("")
      : `<option>No devices found</option>`;
    sel.disabled = !state.devices.length || state.running;
  }
  if (d) {
    const parts = [d.bus || "USB", d.fileSystem || "RAW", d.partitionStyle, d.letter ? (d.letter.length === 1 ? d.letter + ":" : d.letter) : "", d.volumeBytes > 0 && !d.ejected ? fmtBytes(d.usedBytes) + " used" : ""].filter(Boolean);
    let info = parts.join(" · ");
    if (d.ejected) info = backend && backend.demo ? `Ejected · <a id="reconnectLink">reconnect</a>` : "Ejected — re-insert to format";
    $("#devInfo").innerHTML = info;
    const rl = $("#reconnectLink");
    if (rl) rl.addEventListener("click", () => backend.reconnect(d.id));
  } else {
    $("#devInfo").textContent = state.live ? "Plug in a USB drive — auto-detect is on" : "Simulation · 3 virtual drives";
  }

  // boot selection
  const bootSel = $("#bootSel");
  bootSel.innerHTML = `<option value="none">Non bootable</option>` + (iso ? `<option value="iso" selected>${esc(iso.name)}</option>` : "");
  bootSel.value = iso ? "iso" : "none";
  $("#btnClearISO").classList.toggle("hide", !iso);
  const ii = $("#isoInfo");
  ii.classList.remove("warn");
  if (!iso) ii.textContent = "";
  else if (dd) ii.textContent = `DD image mode · ${fmtBytes(iso.sizeBytes)} — written raw, format options ignored`;
  else {
    let t = `Windows image · ${fmtBytes(iso.sizeBytes)}`;
    if (iso.wimSize > 4 * GB && o.fs === "FAT32" && o.imageOption !== "wtg") { t += " · install.wim >4 GB will be split"; ii.classList.add("warn"); }
    ii.textContent = t;
  }

  // image option + editions
  $("#imgOptRow").classList.toggle("hide", !iso || iso.type !== "windows");
  $("#imgOpt").value = o.imageOption;
  const wtg = o.imageOption === "wtg";
  $("#editionField").classList.toggle("hide", !wtg);
  if (wtg && iso && iso.editions && iso.editions.length) {
    $("#wimIndex").innerHTML = iso.editions.map((e) => `<option value="${e.index}"${e.index === o.wimIndex ? " selected" : ""}>${esc(e.name)}</option>`).join("");
  }
  if (wtg) o.fs = "NTFS";

  // filesystem constraints
  const fatTooBig = d && d.sizeBytes > 32 * GB && !iso;
  $("#fsSel").querySelector('option[value="FAT32"]').disabled = !!fatTooBig || wtg;
  $("#fsSel").querySelector('option[value="exFAT"]').disabled = wtg;
  if (fatTooBig && o.fs === "FAT32") { o.fs = "exFAT"; toast("info", "FAT32 is limited to 32 GB — switched to exFAT"); rebuildCluster(); }
  $("#fsSel").value = o.fs;
  $("#schemeSel").value = o.scheme;
  $("#targetSys").textContent = o.scheme === "GPT" ? "Target: UEFI (non CSM)" : "Target: BIOS (or UEFI-CSM)";
  $("#volLabel").value = o.label;
  updateLabelMeta();

  $("#tglQuick").checked = o.quick;
  $("#tglEject").checked = o.eject;
  $("#tglExt").checked = o.extLabel;
  $("#tglBad").checked = o.badBlocks > 0;
  $("#bbPasses").disabled = o.badBlocks === 0;
  $("#bbPasses").value = String(o.badBlocks || 1);
  $("#adminNote").classList.toggle("hide", !(state.live && !state.admin && state.os === "windows"));

  const btn = $("#btnStart");
  if (state.running) {
    btn.disabled = false; btn.classList.add("cancel"); btn.textContent = "CANCEL";
  } else {
    btn.classList.remove("cancel"); btn.textContent = "START";
    btn.disabled = !d || d.ejected;
  }
  $("#btnEject").disabled = !d || d.ejected || state.running || !(backend && backend.demo || (d && d.letter));
  $("#btnRefresh").disabled = state.running;
  $("#btnSelectISO").disabled = state.running;
  $("#bootSel").disabled = state.running;
  ["#fsSel", "#schemeSel", "#clusterSel", "#volLabel", "#tglQuick", "#tglEject", "#tglExt", "#tglBad", "#bbPasses", "#imgOpt", "#wimIndex"].forEach((s) => {
    const el = $(s);
    el.disabled = state.running || (dd && ["#fsSel", "#schemeSel", "#clusterSel", "#volLabel", "#imgOpt"].includes(s));
  });
}

/* ---------- devices ---------- */
function handleDevices(list) {
  const incoming = list || [];
  if (state.prevIds !== null && !state.running) {
    const now = new Set(incoming.map((d) => d.id));
    incoming.forEach((d) => { if (!state.prevIds.has(d.id)) toast("success", "Connected: " + d.model); });
    state.devices.forEach((d) => { if (!now.has(d.id)) toast("warn", "Disconnected: " + d.model); });
  }
  state.prevIds = new Set(incoming.map((d) => d.id));
  state.devices = incoming;
  if (state.selectedId && !incoming.some((d) => d.id === state.selectedId)) state.selectedId = null;
  if (!state.selectedId && incoming.length) {
    const first = incoming.find((d) => !d.ejected);
    if (first) state.selectedId = first.id;
  }
  syncUI();
}
let refreshing = false;
async function refreshDevices(quiet) {
  if (refreshing || state.running) return;
  refreshing = true;
  $("#refreshIco").classList.add("spinning");
  try {
    handleDevices(await backend.list());
    if (!quiet) toast("info", `${state.devices.length} device${state.devices.length === 1 ? "" : "s"} found`);
  } catch (err) { toast("error", "Scan failed: " + err); }
  finally { refreshing = false; $("#refreshIco").classList.remove("spinning"); }
}

/* ---------- run lifecycle ---------- */
function setBar(cls) { $("#bar").className = "bar" + (cls ? " " + cls : ""); }
function onProgress(p) {
  if (!state.running) return;
  const pct = Math.min(100, Math.max(state.lastPct, p.percent));
  state.lastPct = pct;
  $("#barFill").style.width = pct.toFixed(1) + "%";
  $("#pctVal").textContent = Math.floor(pct) + "%";
  $("#statusText").textContent = p.phase + "…";
  const bits = [];
  if (p.file) bits.push(p.file);
  const sp = fmtSpeed(p.speedBps); if (sp) bits.push(sp);
  const et = fmtETA(p.etaSeconds); if (et) bits.push(et);
  if (!bits.length) bits.push(fmtClock(p.elapsedMs));
  $("#subLine").textContent = bits.join(" · ");
}
function beginRun(opts) {
  state.running = true; state.lastPct = 0; state.runStartWall = Date.now();
  setBar(""); $("#barFill").style.width = "0%";
  $("#pctVal").textContent = "0%"; $("#statusText").textContent = "Preparing…"; $("#subLine").textContent = "";
  syncUI(); sfx.start();
  if (!backend.demo) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = setInterval(() => {
      if (state.running && !$("#subLine").textContent) $("#subLine").textContent = fmtClock(Date.now() - state.runStartWall);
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
  if (res.ok) {
    setBar("ok"); $("#barFill").style.width = "100%";
    $("#pctVal").textContent = "100%"; $("#statusText").textContent = "Complete";
    $("#subLine").textContent = "Done in " + fmtClock(res.elapsedMs);
    toast("success", res.message || "Complete"); sfx.success();
  } else if (res.cancelled) {
    setBar("warn"); $("#statusText").textContent = "Cancelled";
    $("#subLine").textContent = "Device may be partially written";
    toast("warn", "Cancelled"); sfx.cancel();
  } else {
    setBar("err"); $("#statusText").textContent = "Failed";
    $("#subLine").textContent = res.message || "See log";
    toast("error", res.message || "Failed"); sfx.error();
  }
  syncUI();
  if (!backend.demo) setTimeout(() => refreshDevices(true), 900);
}

/* ---------- modal ---------- */
function openModal() {
  const d = selected(); if (!d || state.running) return;
  const o = state.opts;
  $("#mDevice").textContent = `${d.model} · ${fmtBytes(d.sizeBytes)}`;
  $("#mISO").textContent = state.iso ? `Image: ${state.iso.name}` : "";
  $("#mTarget").textContent = state.iso && state.iso.type !== "windows"
    ? "DD mode · raw image write"
    : `${o.scheme} · ${o.fs} · "${o.label || "KIREI_USB"}"${o.imageOption === "wtg" ? " · Windows To Go" : ""}`;
  $("#scrim").classList.remove("hide");
  setTimeout(() => $("#mConfirm").focus(), 80);
}
function closeModal() { $("#scrim").classList.add("hide"); }

/* ---------- log panel ---------- */
function toggleLog() {
  state.logOpen = !state.logOpen;
  $("#logPanel").classList.toggle("hide", !state.logOpen);
  $("#btnLog").classList.toggle("on", state.logOpen);
  if (state.live && window.runtime) {
    try { window.runtime.WindowSetSize(480, state.logOpen ? 860 : 660); } catch (e) {}
  }
  if (state.logOpen) $("#logLines").scrollTop = $("#logLines").scrollHeight;
}

/* ---------- wiring ---------- */
function wireUI() {
  const applySound = () => {
    $("#icoSoundOn").classList.toggle("hide", !state.sound);
    $("#icoSoundOff").classList.toggle("hide", state.sound);
    $("#btnSound").classList.toggle("muted", !state.sound);
  };
  try { state.sound = localStorage.getItem("kirei.sound") !== "off"; } catch (e) {}
  applySound();
  $("#btnSound").addEventListener("click", () => {
    ensureAudio(); state.sound = !state.sound;
    try { localStorage.setItem("kirei.sound", state.sound ? "on" : "off"); } catch (e) {}
    applySound(); if (state.sound) sfx.tick();
  });
  document.addEventListener("pointerdown", ensureAudio, { once: true });

  $("#btnMin").addEventListener("click", () => window.runtime && window.runtime.WindowMinimise());
  $("#btnClose").addEventListener("click", () => window.runtime && window.runtime.Quit());
  $("#btnRefresh").addEventListener("click", () => { sfx.tick(); refreshDevices(false); });
  $("#btnEject").addEventListener("click", () => {
    const d = selected(); if (!d) return;
    backend.eject(d.id).catch((err) => toast("error", "Eject failed: " + err));
  });
  $("#devSel").addEventListener("change", (e) => { state.selectedId = e.target.value; sfx.tick(); syncUI(); });
  $("#btnSelectISO").addEventListener("click", pickISO);
  $("#btnClearISO").addEventListener("click", clearISO);
  $("#bootSel").addEventListener("change", (e) => { if (e.target.value === "none") clearISO(); });
  $("#imgOpt").addEventListener("change", (e) => { state.opts.imageOption = e.target.value; sfx.tick(); rebuildCluster(); syncUI(); saveOpts(); });
  $("#wimIndex").addEventListener("change", (e) => { state.opts.wimIndex = parseInt(e.target.value, 10) || 1; saveOpts(); });
  $("#fsSel").addEventListener("change", (e) => {
    state.opts.fs = e.target.value; sfx.tick();
    rebuildCluster();
    state.opts.label = sanitizeLabel($("#volLabel").value, state.opts.fs);
    syncUI(); saveOpts();
  });
  $("#schemeSel").addEventListener("change", (e) => { state.opts.scheme = e.target.value; sfx.tick(); syncUI(); saveOpts(); });
  $("#clusterSel").addEventListener("change", (e) => { state.opts.cluster = e.target.value; sfx.tick(); saveOpts(); });
  $("#volLabel").addEventListener("input", () => {
    const clean = sanitizeLabel($("#volLabel").value, state.opts.fs);
    if (clean !== $("#volLabel").value) $("#volLabel").value = clean;
    state.opts.label = clean; updateLabelMeta(); saveOpts();
  });
  $("#tglQuick").addEventListener("change", (e) => { state.opts.quick = e.target.checked; sfx.tick(); saveOpts(); });
  $("#tglEject").addEventListener("change", (e) => { state.opts.eject = e.target.checked; sfx.tick(); saveOpts(); });
  $("#tglExt").addEventListener("change", (e) => { state.opts.extLabel = e.target.checked; sfx.tick(); saveOpts(); });
  $("#tglBad").addEventListener("change", (e) => {
    state.opts.badBlocks = e.target.checked ? parseInt($("#bbPasses").value, 10) || 1 : 0;
    sfx.tick(); syncUI(); saveOpts();
  });
  $("#bbPasses").addEventListener("change", (e) => {
    if (state.opts.badBlocks > 0) state.opts.badBlocks = parseInt(e.target.value, 10) || 1;
    saveOpts();
  });

  $("#btnStart").addEventListener("click", () => {
    if (state.running) {
      $("#btnStart").disabled = true;
      backend.cancel().catch(() => {});
      return;
    }
    openModal();
  });
  $("#btnLog").addEventListener("click", toggleLog);
  $("#mCancel").addEventListener("click", closeModal);
  $("#scrim").addEventListener("click", (e) => { if (e.target === $("#scrim") && !state.running) closeModal(); });
  $("#mConfirm").addEventListener("click", () => {
    const d = selected(); if (!d) return;
    closeModal();
    beginRun({
      deviceId: d.id, fileSystem: state.opts.fs, scheme: state.opts.scheme,
      label: state.opts.label || "KIREI_USB", clusterSize: state.opts.cluster,
      quick: state.opts.quick, eject: state.opts.eject,
      isoPath: state.iso ? state.iso.path : "",
      imageOption: state.opts.imageOption, wimIndex: state.opts.wimIndex,
      extLabel: state.opts.extLabel, badBlocks: state.opts.badBlocks,
    });
  });
  $("#btnCopy").addEventListener("click", async () => {
    const text = state.logBuf.map((l) => `${new Date(l.ts).toLocaleTimeString()} [${l.level.toUpperCase()}] ${l.text}`).join("\n");
    try { await navigator.clipboard.writeText(text); toast("success", "Log copied"); }
    catch (e) {
      const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast("success", "Log copied"); } catch (e2) { toast("error", "Copy failed"); }
      ta.remove();
    }
  });
  $("#btnClear").addEventListener("click", () => {
    state.logBuf = []; $("#logLines").innerHTML = '<div class="log-empty">Log cleared.</div>';
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#scrim").classList.contains("hide") && !state.running) closeModal();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") { e.preventDefault(); refreshDevices(false); }
  });
}
function saveOpts() { try { localStorage.setItem("kirei.opts", JSON.stringify(state.opts)); } catch (e) {} }
function loadOpts() {
  try {
    const o = JSON.parse(localStorage.getItem("kirei.opts") || "null"); if (!o) return;
    if (["FAT32", "NTFS", "exFAT"].includes(o.fs)) state.opts.fs = o.fs;
    if (["MBR", "GPT"].includes(o.scheme)) state.opts.scheme = o.scheme;
    if (typeof o.label === "string") state.opts.label = o.label;
    if (typeof o.cluster === "string") state.opts.cluster = o.cluster;
    state.opts.quick = o.quick !== false; state.opts.eject = !!o.eject;
    if (["standard", "wtg"].includes(o.imageOption)) state.opts.imageOption = o.imageOption;
    if (o.wimIndex >= 1) state.opts.wimIndex = o.wimIndex;
    state.opts.extLabel = o.extLabel !== false;
    if (o.badBlocks >= 0 && o.badBlocks <= 4) state.opts.badBlocks = o.badBlocks;
  } catch (e) {}
}

/* ---------- boot ---------- */
async function init() {
  wireUI(); loadOpts(); rebuildCluster();
  state.live = await waitForWails(1500);
  backend = state.live ? liveBackend() : demoBackend();
  if (state.live) {
    const info = await backend.info().catch(() => ({}));
    state.os = info.os || "";
    state.admin = await backend.admin().catch(() => true);
    if (!state.admin && state.os === "windows")
      addLog({ level: "warn", text: "Not elevated — relaunch as Administrator to format drives.", ts: Date.now() });
  } else {
    $("#btnMin").classList.add("hide"); $("#btnClose").classList.add("hide");
    addLog({ level: "info", text: "Browser preview — simulation with 3 virtual drives + a fake Windows ISO.", ts: Date.now() });
  }
  backend.on(EV.devices, handleDevices);
  backend.on(EV.log, addLog);
  backend.on(EV.progress, onProgress);
  backend.on(EV.done, finishRun);
  await refreshDevices(true);
  syncUI();
}
document.addEventListener("DOMContentLoaded", init);