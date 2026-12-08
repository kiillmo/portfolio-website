import { BLEND, BODY_PAINT, covToSplat, pngBytes, strokeCentre, FLOOR, FLOOR_KIND, FORWARD, Game, HIDER_ACTIONS, KIND_NAMES, LEFT, LOUD, mlpAct, NH, NONE, RIGHT, RULES,
  SHOOT, smallBody, TOP, UNDER, W, H, WALL_HIGH, WALL_LOW, World, SHAPES, SHAPE_NAMES, makeShapes, freeShotAll } from "./engine.js";
import { C as CC, ContWorld, ContGame, CSHAPES, loadNet, netAct, wrapC } from "./cont.js";

const $ = (id) => document.getElementById(id);
const KIND_COL = ["#d9d6e6", "#b6c5ff", "#ff8fa3", "#7fd0a8", "#ffb347"];
const EYE = FLOOR + 1.6;
const VIEW_YAW = -0.34;                     // from the entrance, the direction that looks across the living room

// ------------------------------------------------------------------ 3D (Spark), with a flat fallback
let THREE = null, Spark = null;
try {
  THREE = await import("three");
  Spark = await import("@sparkjsdev/spark");
} catch (e) {
  console.warn("3D view unavailable, using the flat view", e);
}

let renderer;
const state = { brain: "cont", contAgents: null, contWorlds: {}, cg: null, apt: "home", role: "seek", move: "free", nHiders: 3, shape: "figure", shapes: null, worlds: {}, scans: {}, agents: null,
  game: null, games: [], ready: false, queued: null, paused: false, showAI: true, log: [], caughtAt: [], focus: -1, rep: null, busy: false, plan: null, pendingMove: 0, speed: 380, tickMs: 350, timer: null, cam: "eyes",
  sheets: new Array(NH).fill(NONE), bodyDir: null, farStrokes: [], obs: null, movedDist: 0, lastShot: 0, lastPaint: 0 };
// the page shows and hides its panels from these (see "what shows when" in index.html)
for (const [k, v] of [["phase", "start"], ["role", "seek"]]) {
  let now = v;
  Object.defineProperty(state, k, { get: () => now, set: (x) => { now = x; document.body.dataset[k] = x; if (renderer) frameView(); } });
}
const live = () => state.phase === "play" || state.phase === "head";
const scouting = () => state.phase === "setup" && state.brain === "cont";      // v2 hiders walk around before the round to pick a place
const player = { x: 0, z: 0, yaw: 0, pitch: 0, run: false };     // a person in free roam (seeker), or the camera orbit (hider)
const keys = new Set();
const joy = { x: 0, y: 0 };

const stage = $("stage"), canvas = $("view");
let scene, camera, spark, bodyMesh = null, strokeMeshes = [], seekerMarker, beam = null;
const camPose = { x: 0, y: EYE, z: 0, yaw: 0, pitch: 0 }, camGoal = { ...camPose };

function setup3D() {
  if (!Spark || location.hash === "#flat") return false;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x11131f);
    camera = new THREE.PerspectiveCamera(70, 1, 0.05, 60);
    spark = new Spark.SparkRenderer({ renderer });
    scene.add(spark);
    seekerMarker = new THREE.Group();
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 14), new THREE.MeshBasicMaterial({ color: 0xb6c5ff }));
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.35, 16), new THREE.MeshBasicMaterial({ color: 0xb6c5ff }));
    cone.rotation.z = -Math.PI / 2; cone.position.x = 0.28;
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.32, 32), new THREE.MeshBasicMaterial({ color: 0xb6c5ff, side: THREE.DoubleSide, transparent: true, opacity: 0.6 }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = -1.58;
    seekerMarker.add(head, cone, ring);
    seekerMarker.visible = false;
    scene.add(seekerMarker);
    const ro = new ResizeObserver(resize);
    for (const el of [stage, $("setup"), $("over"), document.querySelector(".band")]) ro.observe(el);
    resize();
    return true;
  } catch (e) {
    console.warn("3D view failed", e);
    return false;
  }
}

function resize() {
  const r = stage.getBoundingClientRect();
  if (!renderer) return;
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height;
  // the same 90 degree wide view the agents have
  // (narrower on an upright phone, where that would stretch the room)
  camera.fov = Math.min(95, (2 * Math.atan(Math.tan(Math.PI / 4) / camera.aspect) * 180) / Math.PI);
  frameView();
}
// keep the middle of the picture in the part of the screen that no panel covers
function frameView() {
  const r = stage.getBoundingClientRect(), p = state.phase;
  let dx = 0, dy = 0;
  if (p === "start") dy = document.querySelector(".band").offsetHeight / 2;
  else if (p === "setup") { dy = $("setup").offsetHeight / 2; stage.style.setProperty("--setup", `${2 * dy}px`); }
  else if (p === "over") { const o = $("over").getBoundingClientRect(); if (o.width < r.width - 10) dx = -o.width / 2; else dy = o.height / 2; }
  if (dx || dy) camera.setViewOffset(r.width, r.height, dx, Math.min(dy, r.height * 0.36), r.width, r.height); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}

let lastT = 0, lastMap = 0;
function loop(t) {
  const dt = Math.min(0.1, Math.max(0, (t - lastT) / 1000)); lastT = t;
  try {
    freeUpdate(dt);
    if (state.game && state.move === "free" && live() && t - lastMap > 120) { lastMap = t; drawMap(); aimRing(); if (!renderer) drawFallback(); }
    if (state.rep) replayFrame(dt);
    if (renderer) frame(dt);
  } catch (e) { console.warn(e); }
  requestAnimationFrame(loop);
}

function frame(dt) {
  const k = 1 - Math.exp(-dt * 12);
  if (state.game && state.phase !== "start") { updateBodies(); updateMarker(dt); }
  if (freeCamActive()) freeCamera(dt);
  else {
    if (state.phase === "start") camGoal.yaw = VIEW_YAW + 0.3 * Math.sin(performance.now() / 7000);   // the menu slowly looks across the room
    for (const key of ["x", "y", "z", "pitch"]) camPose[key] += (camGoal[key] - camPose[key]) * k;
    let dy = camGoal.yaw - camPose.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); camPose.yaw += dy * k;
  }
  camera.position.set(camPose.x, camPose.y, camPose.z);
  const cp = Math.cos(camPose.pitch);
  camera.lookAt(camPose.x + Math.cos(camPose.yaw) * cp, camPose.y + Math.sin(camPose.pitch), camPose.z + Math.sin(camPose.yaw) * cp);
  if (beam) { beam.material.opacity -= dt * 3; if (beam.material.opacity <= 0) { scene.remove(beam); beam = null; } }
  renderer.render(scene, camera);
  if (posterFrames && !--posterFrames) hidePoster();
  if (state.phase === "over") placeSpot();
}

function splatMesh(list) {           // list of {x,y,z, cov(9), r,g,b, a}
  const v = new THREE.Vector3(), s = new THREE.Vector3(), q = new THREE.Quaternion(), c = new THREE.Color();
  return new Spark.SplatMesh({
    constructSplats: (splats) => {
      for (const p of list) {
        const { scales, quat } = p.decomp || covToSplat(p.cov);
        v.set(p.x, p.y, p.z); s.set(scales[0], scales[1], scales[2]); q.set(quat[0], quat[1], quat[2], quat[3]);
        c.r = p.r; c.g = p.g; c.b = p.b;
        splats.pushSplat(v, s, q, p.a, c);
      }
    },
  });
}

// ------------------------------------------------------------------ loading
const loadbar = $("loadbar").firstElementChild;

async function loadApartment(key) {
  const meta = await (await fetch(`data/${key}/meta.json`)).json();
  const use3D = !!(Spark && renderer);
  const total = 1400000 + 1900000 + 1200000 + (use3D ? meta.scan.bytes * 0.75 : 0);
  let got = 0;
  const onBytes = (n) => { got += n; loadbar.style.width = `${Math.min(100, (100 * got) / total)}%`; };
  if (!state.worlds[key]) state.worlds[key] = await World.load(`data/${key}`, onBytes);
  if (use3D && !state.scans[key]) {
    try {
      const parts = await Promise.all(meta.scan.files.map((f) => pngBytes(`data/${key}/${f}`, onBytes)));
      const bytes = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
      const mesh = new Spark.SplatMesh({ fileBytes: bytes.buffer, fileType: "splat" });
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("3D scan took too long")), 90000));
      await Promise.race([mesh.initialized, timeout]);
      state.scans[key] = [mesh];
    } catch (e) {
      console.warn("3D scan failed, using the flat view", e);
      useFlat();
    }
  }
  await loadContWorld(key);
  if (scene) for (const [k, meshes] of Object.entries(state.scans)) for (const m of meshes) { if (k === key) scene.add(m); else scene.remove(m); }
  loadbar.style.width = "100%";
  state.ready = true;
  $("loading").hidden = true; $("about").hidden = false;
  if (state.phase === "start") menuCamera(true);
  posterFrames = 12;                         // the scan needs a few frames before it shows
  if (state.queued) { state.role = state.queued; state.queued = null; newRound(); }
}

let posterFrames = 0;
function hidePoster() {                      // the still picture that stands in while the scan loads
  $("poster").classList.add("off");
  setTimeout(() => { if ($("poster").classList.contains("off")) $("poster").hidden = true; }, 700);
}
function menuCamera(instant) {          // behind the menu: stand at the apartment's start and turn slowly
  const w = state.worlds[state.apt]; if (!w) return;
  Object.assign(camGoal, { x: w.cellX(w.start), y: EYE, z: w.cellZ(w.start), yaw: VIEW_YAW, pitch: -0.06 });
  if (instant) Object.assign(camPose, camGoal);
}

function useFlat() {
  if (renderer) { renderer.setAnimationLoop(null); renderer = null; scene = null; }
  canvas.hidden = true; fb.hidden = false;
}

async function loadAgents() {
  const doc = await (await fetch("agents/latest.json")).json();
  const dec = (b64) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
  const net = (n) => Object.fromEntries(Object.entries(n).map(([k, v]) => [k, dec(v.data)]));
  state.agents = { label: doc.label, iteration: doc.iteration, seeker: net(doc.nets.seeker), mover: net(doc.nets.mover), plans: doc.plans,
    figure: { xyz: dec(doc.figure.xyz), cov: dec(doc.figure.cov), rgb: dec(doc.figure.rgb) } };
}

// ------------------------------------------------------------------ flat fallback view
const fb = $("fallback"), fctx = fb.getContext("2d");
function drawFallback() {
  if (renderer) return;
  const g = state.game; fb.width = W; fb.height = H;
  fctx.putImageData(new ImageData(g.viewImage(), W, H), 0, 0);
}

// ------------------------------------------------------------------ the AI panel
const aiv = $("aiview"), actx = aiv.getContext("2d");
function drawAI(probs) {
  if (state.brain === "cont" && state.cg) { drawContAI(); return; }
  if (aiv.width !== W) { aiv.width = W; aiv.height = H; aiv.classList.remove("radar"); }
  const g = state.game;
  const img = new ImageData(g.viewImage(), W, H);
  actx.putImageData(img, 0, 0);
  if (state.role === "hide" || state.phase === "over") {
    for (let b = 0; b < 48; b++) {
      const v = g.maps[b];
      if (v <= 0.02) continue;
      actx.fillStyle = `rgba(255,90,45,${Math.min(0.55, v * 0.8)})`;
      actx.fillRect((b % 8) * 8, Math.floor(b / 8) * 8, 8, 8);
    }
  }
  actx.strokeStyle = "rgba(255,90,45,0.5)"; actx.lineWidth = 0.5;
  actx.strokeRect(W / 2 - RULES.shoot_half_width, 0, 2 * RULES.shoot_half_width, H);
  $("aicaption").textContent = state.role === "seek" ? "Your view at the size the first AI seeker gets it: 64 by 48 pixels." : "The first AI seeker's view, 64 by 48 pixels. Orange marks what looks different from the empty room.";
  const names = ["step", "left", "right", "shoot"];
  $("probs").innerHTML = probs ? names.map((n, i) => `<div>${n} ${(probs[i] * 100).toFixed(0)}%<span class="bar"><i style="width:${probs[i] * 100}%"></i></span></div>`).join("") : "";
}

// ------------------------------------------------------------------ drawing the game in 3D
const bodyMeshes = [], bodyKeys = [];
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const dir8 = (a) => ((Math.round(a / (Math.PI / 4)) % NH) + NH) % NH;
const floorY = (w) => w.meta.floorY ?? FLOOR;

function easeBody(g) {                      // new paint fades in over about half a second instead of snapping
  const T = g.splats.rgb, n = 3 * g.nBody;
  if (!g.showRgb || g.showRgb.length !== n) { g.showRgb = T.slice(0, n); return; }
  const now = performance.now();
  if (now - (g.easeAt || 0) < 80) return;
  g.easeAt = now;
  let big = 0;
  for (let k = 0; k < n; k++) big = Math.max(big, Math.abs(T[k] - g.showRgb[k]));
  if (big === 0) return;
  if (big < 0.03 || state.phase === "over") { g.showRgb.set(T.subarray(0, n)); return; }
  for (let k = 0; k < n; k++) g.showRgb[k] += (T[k] - g.showRgb[k]) * 0.4;
}
function ensureBodyMesh(i) {
  const g = state.games[i], p = g.hiderPos(), nb = g.nBody;
  easeBody(g);
  const rgb = g.showRgb;
  let sum = 0;
  for (let k = 0; k < 3 * nb; k++) sum += rgb[k] * ((k % 13) + 1);
  const key = `${g.fig.name}|${p.squash.toFixed(3)}|${sum.toFixed(3)}`;
  if (bodyMeshes[i] && key === bodyKeys[i]) return;
  if (bodyMeshes[i]) { scene.remove(bodyMeshes[i]); bodyMeshes[i].dispose?.(); }
  const { xyz, cov } = smallBody(g.fig, [0, 0, 0], 0, p.squash, [1, 0]);
  const list = [];
  for (let k = 0; k < nb; k++) list.push({ x: xyz[3 * k], y: xyz[3 * k + 1], z: xyz[3 * k + 2], cov: cov.subarray(9 * k, 9 * k + 9), r: rgb[3 * k], g: rgb[3 * k + 1], b: rgb[3 * k + 2], a: 0.99 });
  bodyMeshes[i] = splatMesh(list);
  scene.add(bodyMeshes[i]);
  bodyKeys[i] = key;
}
function clearBodies() {
  for (const m of bodyMeshes) if (m) { scene?.remove(m); m.dispose?.(); }
  bodyMeshes.length = 0; bodyKeys.length = 0;
}
function hiderNow(g) {                      // a hider's feet, part way along a move while it is moving
  const p = g.hiderPos().pos, a = g.anim;
  if (!a) return p;
  const f = Math.min(1, (performance.now() - a.t0) / a.dur);
  if (f >= 1) { g.anim = null; return p; }
  const e = f * f * (3 - 2 * f);
  return [0, 1, 2].map((j) => a.from[j] + (a.to[j] - a.from[j]) * e);
}
function animate(g, before, dur = state.tickMs * 0.9) {
  const after = g.hiderPos().pos;
  if (Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]) > 0.01) g.anim = { from: before, to: after.slice(), t0: performance.now(), dur };
}
function seekerXZ(g) {
  if (state.brain === "cont" && state.cg && state.role === "hide") return [state.cg.sx, state.cg.sz];
  if (state.move === "free" && state.role === "seek" && state.phase !== "setup") return [player.x, player.z];
  return [g.w.cellX(g.cell), g.w.cellZ(g.cell)];
}
function bodyYaw(g) {
  const p = g.hiderPos(), L = g.faceLock;
  // a painted body holds the angle it was painted at (it used to turn toward the seeker, which slid the paint around)
  if (L && (Math.hypot(p.pos[0] - L.at[0], p.pos[1] - L.at[1], p.pos[2] - L.at[2]) < 0.2 || (L.floor && Number.isNaN(p.face)))) return L.yaw;
  if (!Number.isNaN(p.face)) return p.face;
  const [sx, sz] = seekerXZ(g), at = hiderNow(g);
  return Math.atan2(sz - at[2], sx - at[0]);
}
function updateBodies() {
  if (!scene || !state.game) return;
  state.games.forEach((g, i) => {
    ensureBodyMesh(i);
    const m = bodyMeshes[i], at = hiderNow(g);
    m.position.set(at[0], at[1], at[2]);
    m.rotation.set(0, -bodyYaw(g), 0);
    m.visible = (!g.found || state.phase === "over") && !(state.role === "seek" && state.phase === "head")   // nothing to see while your eyes are closed
      && !(state.phase === "setup" && i > 0);
  });
  for (let i = state.games.length; i < bodyMeshes.length; i++) if (bodyMeshes[i]) bodyMeshes[i].visible = false;
}
const markerGoal = { x: 0, z: 0, yaw: 0 };
function updateMarker(dt) {
  if (!seekerMarker) return;
  const k = 1 - Math.exp(-dt * 10), m = seekerMarker;
  m.position.x += (markerGoal.x - m.position.x) * k; m.position.z += (markerGoal.z - m.position.z) * k; m.position.y = EYE;
  let dy = -markerGoal.yaw - m.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); m.rotation.y += dy * k;
}

function refreshStrokes() {
  if (!scene) return;
  const alpha = state.phase === "setup" ? 0.3 : 0.99;      // see-through while you are choosing
  for (const m of strokeMeshes) { scene.remove(m); m.dispose?.(); }
  strokeMeshes = [];
  for (const g of state.games) {
    const S = g.splats;
    g.strokes.forEach((st, k) => {
      const list = [], decomp = covToSplat(st.splats.cov);
      const per = st.splats.xyz.length / 3;
      for (let i = 0; i < per; i++) {
        const j = g.nBody + k * per + i;
        if (!S.alive[j]) continue;
        list.push({ x: S.xyz[3 * j], y: S.xyz[3 * j + 1], z: S.xyz[3 * j + 2], decomp, r: S.rgb[3 * j], g: S.rgb[3 * j + 1], b: S.rgb[3 * j + 2], a: alpha });
      }
      if (list.length) { const m = splatMesh(list); scene.add(m); strokeMeshes.push(m); }
    });
  }
}

function shotBeam(from) {
  if (!scene) return;
  const g = state.game, w = g.w, yaw = from ? from.yaw : w.yaw[g.heading];
  const ox = from ? from.x : w.cellX(g.cell), oz = from ? from.z : w.cellZ(g.cell);
  if (beam) { scene.remove(beam); beam = null; }
  const geo = new THREE.BoxGeometry(RULES.shoot_range, 0.025, 0.025);
  beam = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff5a2d, transparent: true, opacity: 0.9 }));
  beam.position.set(ox + Math.cos(yaw) * (RULES.shoot_range / 2 + 0.2), EYE - 0.18, oz + Math.sin(yaw) * (RULES.shoot_range / 2 + 0.2));
  beam.rotation.y = -yaw;
  scene.add(beam);
}

function placeCamera(instant = false) {
  const g = state.game, w = g.w;
  if (state.brain === "cont" && state.cg && state.role === "hide" && state.phase !== "setup") {
    const c = state.cg;
    if (!freeCamActive()) Object.assign(camGoal, { x: c.sx, y: EYE, z: c.sz, yaw: c.syaw, pitch: 0 });
    if (seekerMarker) {
      seekerMarker.visible = state.cam !== "eyes";
      Object.assign(markerGoal, { x: c.sx, z: c.sz, yaw: c.syaw });
      if (instant) { seekerMarker.position.set(c.sx, EYE, c.sz); seekerMarker.rotation.y = -c.syaw; }
    }
    if (instant) Object.assign(camPose, camGoal);
    return;
  }
  if (freeCamActive()) {
    // free roam: the camera follows the person every frame (freeCamera)
  } else if (state.role === "hide" && state.cam === "above" && (state.phase === "play" || state.phase === "head" || state.phase === "over")) {
    const at = g.hiderPos().pos, x = at[0], z = at[2];
    const sx = w.cellX(g.cell), sz = w.cellZ(g.cell);
    const yaw = Math.atan2(sz - z, sx - x);
    Object.assign(camGoal, { x: x - Math.cos(yaw) * 2.2, y: FLOOR + 3.4, z: z - Math.sin(yaw) * 2.2, yaw, pitch: -0.62 });
  } else {
    Object.assign(camGoal, { x: w.cellX(g.cell), y: EYE, z: w.cellZ(g.cell), yaw: w.yaw[g.heading], pitch: 0 });
  }
  if (seekerMarker) {
    seekerMarker.visible = state.role === "hide" && state.cam !== "eyes" && state.phase !== "setup";
    Object.assign(markerGoal, { x: w.cellX(g.cell), z: w.cellZ(g.cell), yaw: w.yaw[g.heading] });
    if (instant) { seekerMarker.position.set(markerGoal.x, EYE, markerGoal.z); seekerMarker.rotation.y = -markerGoal.yaw; }
  }
  if (instant) Object.assign(camPose, camGoal);
}

function previewCamera(spot) {           // hide setup: look down at the chosen spot from about 2 m away
  const w = state.game.w, x = w.spot_pos[3 * spot], y = w.spot_pos[3 * spot + 1], z = w.spot_pos[3 * spot + 2];
  let best = w.start, bs = 1e9;
  for (let c = 0; c < w.N; c++) {
    if (!w.open[c]) continue;
    const d = w.spotDist[c * w.S + spot];
    let vis = 0; for (let k = 0; k < NH; k++) vis |= w.seen(c, k, spot);
    const sc = Math.abs(d - 2.0) + (vis ? 0 : 5);
    if (sc < bs) { bs = sc; best = c; }
  }
  const cx = w.cellX(best), cz = w.cellZ(best), cy = FLOOR + 2.05, look = y + 0.25;
  Object.assign(camGoal, { x: cx, y: cy, z: cz, yaw: Math.atan2(z - cz, x - cx), pitch: Math.atan2(look - cy, Math.hypot(x - cx, z - cz)) });
}

// ------------------------------------------------------------------ free roam: moving, the camera, collisions
function freeCamActive() {
  return state.move === "free" && !!state.game && (live() || scouting()) && !(state.role === "hide" && state.cam === "eyes");
}
function freeCamera(dt) {
  if (state.role === "seek") { Object.assign(camPose, { x: player.x, y: EYE, z: player.z, yaw: player.yaw, pitch: player.pitch }); Object.assign(camGoal, camPose); return; }
  const g = state.game, w = g.w, at = hiderNow(g), p = g.hiderPos();
  const h = (g.fig.height || 1.72) * RULES.scale * p.squash;
  const tx = at[0], ty = at[1] + Math.max(0.3, h * 0.75), tz = at[2];
  const cp = Math.cos(player.pitch), d3 = [Math.cos(player.yaw) * cp, Math.sin(player.pitch), Math.sin(player.yaw) * cp];
  let d = 1.8;
  for (let s = 0.25; s <= 1.8; s += 0.05) if (w.solidAt(tx - d3[0] * s, ty - d3[1] * s, tz - d3[2] * s)) { d = Math.max(0.3, s - 0.15); break; }
  const k = 1 - Math.exp(-dt * 14);
  camPose.x += (tx - d3[0] * d - camPose.x) * k; camPose.y += (ty - d3[1] * d - camPose.y) * k; camPose.z += (tz - d3[2] * d - camPose.z) * k;
  camPose.yaw = player.yaw; camPose.pitch = player.pitch;
  Object.assign(camGoal, camPose);
}

function sheetBlocks(x, z) {
  for (const g of state.games) for (const st of g.strokes) {
    if (st.alive !== undefined && st.alive <= RULES.solid_share * (st.splats.xyz.length / 3)) continue;
    const w = g.w, c = strokeCentre(w, st.cell, st.o), n = [Math.cos(w.yaw[st.o]), Math.sin(w.yaw[st.o])];
    const rx = x - c[0], rz = z - c[1], along = -rx * n[1] + rz * n[0], across = rx * n[0] + rz * n[1];
    if (Math.abs(along) < 0.43 && Math.abs(across) < 0.14) return true;
  }
  return false;
}
function canStand(x, z) { return state.game.w.walkable(x, z) && !sheetBlocks(x, z); }
function walk(p, dx, dz) {
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.03)), sx = dx / n, sz = dz / n;
  const stuck = !canStand(p.x, p.z);
  const ok = (x, z) => (stuck ? state.game.w.walkable(x, z) : canStand(x, z));
  for (let i = 0; i < n; i++) {
    if (ok(p.x + sx, p.z + sz)) { p.x += sx; p.z += sz; }
    else if (ok(p.x + sx, p.z)) p.x += sx;
    else if (ok(p.x, p.z + sz)) p.z += sz;
  }
}
function freeUpdate(dt) {
  if (state.move !== "free" || !state.game || state.paused || !(live() || scouting())) return;
  const turn = (keys.has("arrowright") ? 1 : 0) - (keys.has("arrowleft") ? 1 : 0);
  player.yaw += turn * 2.2 * dt;
  if (state.role === "seek" && state.phase === "head") return;               // eyes closed while they hide
  if (state.role === "hide" && attached()) return;                           // on a wall you crawl spot to spot
  let f = (keys.has("w") || keys.has("arrowup") ? 1 : 0) - (keys.has("s") || keys.has("arrowdown") ? 1 : 0) - joy.y;
  let s = (keys.has("d") ? 1 : 0) - (keys.has("a") ? 1 : 0) + joy.x;
  const mag = Math.hypot(f, s);
  if (mag < 0.08) return;
  if (mag > 1) { f /= mag; s /= mag; }
  const run = keys.has("shift") || player.run, cont = state.brain === "cont" && state.cg;
  const speed = cont ? (state.role === "seek" ? CC.SEEK_SPEED : CC.HIDE_SPEED) * (run ? 1.3 : 1) : (state.role === "seek" ? 1.5 : 1.3) * (run ? 2.0 : 1);
  const cy = Math.cos(player.yaw), sy = Math.sin(player.yaw);
  const dx = (f * cy - s * sy) * speed * dt, dz = (f * sy + s * cy) * speed * dt;
  if (state.role === "seek") { walk(player, dx, dz); return; }
  const g = state.game, fr = g.free, p = { x: fr.pos[0], z: fr.pos[2] };
  walk(p, dx, dz);
  state.movedDist += Math.hypot(p.x - fr.pos[0], p.z - fr.pos[2]) * (run ? 1.6 : 1);
  fr.pos[0] = p.x; fr.pos[2] = p.z;
  fr.anchor = g.w.nearestOpen(p.x, p.z);
}

// the person as a hider: on the floor, or stuck to a spot (wall, furniture, under a table)
function attached() { const f = state.game?.free; return !!f && f.kind !== FLOOR_KIND; }
function setFloor(g, x, z) { g.free = { pos: [x, floorY(g.w), z], face: NaN, squash: 1, kind: FLOOR_KIND, anchor: g.w.nearestOpen(x, z) }; }
function attachTo(g, s) {
  const w = g.w;
  g.spot = s;
  g.free = { pos: [w.spot_pos[3 * s], w.spot_pos[3 * s + 1], w.spot_pos[3 * s + 2]], face: w.spot_face[s], squash: w.spot_squash[s], kind: w.spot_kind[s], anchor: w.spot_anchor[s], spot: s };
}
function floorNear(x, z) {
  if (canStand(x, z)) return [x, z];
  for (let r = 0.1; r <= 1.0; r += 0.1) for (let k = 0; k < 16; k++) {
    const a = (k / 16) * 2 * Math.PI, px = x + r * Math.cos(a), pz = z + r * Math.sin(a);
    if (canStand(px, pz)) return [px, pz];
  }
  return null;
}
function placePerson(g, s) {             // start of the round: on the floor, or stuck to the chosen spot
  const w = g.w;
  if (w.spot_kind[s] === FLOOR_KIND) {
    const p = floorNear(w.spot_pos[3 * s], w.spot_pos[3 * s + 2]) || [w.cellX(w.spot_anchor[s]), w.cellZ(w.spot_anchor[s])];
    setFloor(g, p[0], p[1]); g.spot = s;
  } else attachTo(g, s);
  const f = g.free;
  player.yaw = Number.isNaN(f.face) ? Math.atan2(f.pos[2] - w.cellZ(w.start), f.pos[0] - w.cellX(w.start)) : f.face + Math.PI;
  player.pitch = -0.25;
}
function jump() {
  if (state.role !== "hide" || state.move !== "free" || state.paused || !(live() || scouting())) return;
  const g = state.game, w = g.w, f = g.free, before = hiderNow(g).slice();
  if (f.kind === FLOOR_KIND) {
    let best = -1, bd = 0.95;
    for (let s = 0; s < w.S; s++) {
      if (w.spot_kind[s] === FLOOR_KIND) continue;
      const dx = w.spot_pos[3 * s] - f.pos[0], dz = w.spot_pos[3 * s + 2] - f.pos[2];
      const d = Math.hypot(dx, dz) + 0.25 * Math.abs(wrap(Math.atan2(dz, dx) - player.yaw)) / Math.PI;   // nearest, a little toward where you look
      if (d < bd) { bd = d; best = s; }
    }
    if (best < 0) { banner("Nothing to climb here. Get closer to a wall or furniture."); return; }
    attachTo(g, best);
    const face = g.free.face;                          // keep the camera on the room side of the wall
    if (!Number.isNaN(face) && Math.abs(wrap(player.yaw - (face + Math.PI))) > Math.PI / 2) player.yaw = face + Math.PI;
  } else {
    const p = floorNear(f.pos[0], f.pos[2]);
    if (!p) { banner("No room to drop down here."); return; }
    setFloor(g, p[0], p[1]);
  }
  g.anim = { from: before, to: g.free.pos.slice(), t0: performance.now(), dur: 280 };
  state.movedDist += 0.6;
  banner(attached() ? `You are ${KIND_NAMES[g.free.kind]}.` : "You dropped to the floor.");
  keyHints();
}
function crawl(k) {
  const g = state.game, w = g.w, s = g.free.spot;
  g.spot = s;
  let move = 0;
  if (k === "r") move = 9;
  else if (k === "f") move = 10;
  else {
    const want = player.yaw + { w: 0, arrowup: 0, d: Math.PI / 2, s: Math.PI, arrowdown: Math.PI, a: -Math.PI / 2 }[k];
    let bd = 1.25;
    for (let m = 1; m <= NH; m++) {
      const d = w.spot_step[s * HIDER_ACTIONS + m];
      if (d === s) continue;
      const diff = Math.abs(wrap(Math.atan2(w.spot_pos[3 * d + 2] - w.spot_pos[3 * s + 2], w.spot_pos[3 * d] - w.spot_pos[3 * s]) - want));
      if (diff < bd) { bd = diff; move = m; }
    }
  }
  const dest = move ? g.moveTarget(move) : -1;
  if (dest < 0) { banner("You can't crawl that way from here."); return; }
  const before = hiderNow(g).slice();
  if (w.spot_kind[dest] === FLOOR_KIND) { const p = floorNear(w.spot_pos[3 * dest], w.spot_pos[3 * dest + 2]); if (p) setFloor(g, p[0], p[1]); else attachTo(g, dest); }
  else attachTo(g, dest);
  g.anim = { from: before, to: g.free.pos.slice(), t0: performance.now(), dur: 300 };
  state.movedDist += 0.5;
  keyHints();
}
function livePaint() {
  if (state.role !== "hide" || state.paused || !(live() || scouting())) return;
  const now = performance.now();
  if (now - state.lastPaint < 800) return;
  state.lastPaint = now;
  if (state.brain === "cont" && state.cg) { contPaintPerson(); return; }
  const g = state.game, fromCamera = state.move === "free" && state.cam !== "eyes";
  const o = fromCamera ? dir8(player.yaw + Math.PI) : g.towardSeeker();
  g.paintBody(o);
  state.bodyDir = o;
  updateBodies();
  banner(`Repainted to match the room, as seen from ${fromCamera ? "your camera" : "the AI seeker"}.`);
}

// ------------------------------------------------------------------ the map
const map = $("map"), mctx = map.getContext("2d");
let mapT = null;
function mapTransform(w, size = map.width) {
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (let c = 0; c < w.N; c++) { x0 = Math.min(x0, w.cellX(c)); x1 = Math.max(x1, w.cellX(c)); z0 = Math.min(z0, w.cellZ(c)); z1 = Math.max(z1, w.cellZ(c)); }
  const span = Math.max(x1 - x0, z1 - z0) + 1.2, sc = size / span;
  return { sc, ox: (size - (x1 - x0) * sc) / 2 - x0 * sc, oz: (size - (z1 - z0) * sc) / 2 - z0 * sc };
}
function seekerPose() {                     // where the seeker is and which way it faces, whoever plays it
  const g = state.game, w = g.w;
  if (state.brain === "cont" && state.cg && state.role === "hide") return [state.cg.sx, state.cg.sz, state.cg.syaw];
  if (state.move === "free" && state.role === "seek") return [player.x, player.z, player.yaw];
  return [w.cellX(g.cell), w.cellZ(g.cell), w.yaw[g.heading]];
}
function drawRooms(ctx, size, w, seen) {    // floor, furniture and walls
  mapT = mapTransform(w, size);
  const half = 0.25 * mapT.sc;
  ctx.clearRect(0, 0, size, size);
  for (let c = 0; c < w.N; c++) {
    ctx.fillStyle = w.open[c] ? (seen && seen[c] ? "#5560a8" : "#262a42") : "#3b2c35";
    ctx.fillRect(mx(w.cellX(c)) - half, mz(w.cellZ(c)) - half, 2 * half + 0.5, 2 * half + 0.5);
  }
  // walls: an open cell with no step toward its neighbour
  ctx.strokeStyle = "#dfd5ff"; ctx.lineWidth = size / 250;
  ctx.beginPath();
  for (let c = 0; c < w.N; c++) {
    if (!w.open[c]) continue;
    for (const k of [0, 2, 4, 6]) {
      const n = w.nb[c * NH + k];
      if (n >= 0 && (!w.open[n] || w.fwd[c * NH + k] === n)) continue;
      const dx = Math.round(Math.cos(w.yaw[k])), dz = Math.round(Math.sin(w.yaw[k]));
      const ex = w.cellX(c) + dx * 0.25, ez = w.cellZ(c) + dz * 0.25;
      ctx.moveTo(mx(ex - dz * 0.25), mz(ez - dx * 0.25)); ctx.lineTo(mx(ex + dz * 0.25), mz(ez + dx * 0.25));
    }
  }
  ctx.stroke();
}
function drawSeeker(ctx, [sx, sz, yaw], fill, cone, r) {
  const x = mx(sx), z = mz(sz);
  ctx.fillStyle = cone;
  ctx.beginPath(); ctx.moveTo(x, z); ctx.arc(x, z, 4 * mapT.sc, yaw - Math.PI / 4, yaw + Math.PI / 4); ctx.closePath(); ctx.fill();
  ctx.fillStyle = ctx.strokeStyle = fill; ctx.lineWidth = r * 0.45;
  ctx.beginPath(); ctx.arc(x, z, r, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.moveTo(x, z); ctx.lineTo(x + Math.cos(yaw) * r * 2.2, z + Math.sin(yaw) * r * 2.2); ctx.stroke();
}
const mx = (x) => x * mapT.sc + mapT.ox, mz = (z) => z * mapT.sc + mapT.oz;

function drawMap() {
  const g = state.game, w = g.w, hide = state.role === "hide", over = state.phase === "over";
  drawRooms(mctx, map.width, w, hide ? null : state.brain === "cont" && state.cg ? state.cg.seen : g.visited);
  // paint (you see the sheets when hiding, and everyone's at the end)
  if (hide || over) for (const h of state.games) h.strokes?.forEach((st) => {
    if (st.alive !== undefined && st.alive <= RULES.solid_share * st.splats.xyz.length / 3) return;
    const n = [Math.cos(w.yaw[st.o]), Math.sin(w.yaw[st.o])], c = strokeCentre(w, st.cell, st.o);
    mctx.strokeStyle = st.mode === LOUD ? "#ff5a2d" : "#7fd0a8"; mctx.lineWidth = 4;
    mctx.beginPath(); mctx.moveTo(mx(c[0] - n[1] * 0.31), mz(c[1] + n[0] * 0.31)); mctx.lineTo(mx(c[0] + n[1] * 0.31), mz(c[1] - n[0] * 0.31)); mctx.stroke();
  });
  // hiding spots during setup
  if (state.phase === "setup" && state.brain !== "cont") {
    for (let s = 0; s < w.S; s++) {
      mctx.fillStyle = KIND_COL[w.spot_kind[s]];
      const r = s === g.spot ? 7 : 3.2;
      mctx.beginPath(); mctx.arc(mx(w.spot_pos[3 * s]), mz(w.spot_pos[3 * s + 2]), r, 0, 7); mctx.fill();
    }
  }
  // the hiders: you and your teammates when hiding; caught ones, and everyone at the end, when seeking
  state.games.forEach((h, i) => {
    const you = hide && i === 0;
    if (!(hide || over || h.found)) return;
    const at = hiderNow(h), x = mx(at[0]), z = mz(at[2]);
    if (h.found && !over) {
      mctx.strokeStyle = "#ff744e"; mctx.lineWidth = 6; mctx.beginPath();
      mctx.moveTo(x - 10, z - 10); mctx.lineTo(x + 10, z + 10); mctx.moveTo(x + 10, z - 10); mctx.lineTo(x - 10, z + 10); mctx.stroke();
      return;
    }
    mctx.fillStyle = h.found ? "#6e6b82" : you ? "#ffffff" : "#ffd2a8"; mctx.strokeStyle = "#ff5a2d"; mctx.lineWidth = 3;
    mctx.beginPath(); mctx.arc(x, z, you ? 13 : 10, 0, 7); mctx.fill(); mctx.stroke();
  });
  // the seeker
  if (state.phase !== "setup") drawSeeker(mctx, seekerPose(), hide ? "#b6c5ff" : "#ffffff", hide ? "rgba(182,197,255,0.16)" : "rgba(255,255,255,0.12)", 12);
  // the entrance
  mctx.fillStyle = "#c1bed1"; mctx.font = "600 20px 'Spline Sans', sans-serif";
  if (state.phase === "setup") mctx.fillText("start", mx(w.cellX(w.start)) - 20, mz(w.cellZ(w.start)) + 26);
}

// ------------------------------------------------------------------ HUD and messages
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function clock() {                          // what is left of the round: seconds in v2, steps in v1
  if (state.brain === "cont" && state.cg) return Math.max(0, Math.ceil((CC.T_MAX - Math.max(state.cg.t, CC.HEAD)) * CC.DT));
  return RULES.max_steps - state.game.t;
}
const clockText = (v) => (state.brain === "cont" ? mmss(v) : String(v));
function hud() {
  const g = state.game;
  if (!g) return;
  const n = state.games.length, caught = state.games.filter((h) => h.found).length, cont = state.brain === "cont" && state.cg;
  const left = clock(), ammo = cont ? state.cg.ammo : RULES.ammo - g.shots, full = cont ? CC.AMMO : RULES.ammo, seek = state.role === "seek";
  state.games.forEach((h, i) => { if (h.found && state.caughtAt[i] === undefined) state.caughtAt[i] = clockText(left); });
  $("hud").innerHTML = `<div><b class="disp">${seek ? caught : n - caught} / ${n}</b>${seek ? "caught" : "still hidden"}</div>` +
    `<div class="clock${left <= (cont ? 10 : 20) ? " hot" : ""}"><b class="disp">${clockText(left)}</b>${cont ? "" : "steps left"}</div>` +
    `<div><span class="ticks">${Array.from({ length: full }, (_, i) => `<i${i < ammo ? ' class="on"' : ""}></i>`).join("")}</span>${ammo} pellet${ammo === 1 ? "" : "s"} left</div>`;
}
function keyHints() {
  if (state.move !== "free") return;
  const K = (k, t) => `<span><kbd>${k}</kbd> ${t}</span>`;
  $("keys").innerHTML = state.role === "seek" ? K("WASD", "move") + K("Shift", "run") + K("Click", "shoot")
    : state.cam === "eyes" ? K("C", "back to you")
    : (attached() ? K("WASD", "crawl") + K("R", "up") + K("F", "down") + K("Space", "drop") + K("P", "repaint")
      : K("WASD", "move") + K("Shift", "run") + K("Space", "climb") + K("P", "repaint")) + K("C", "see what it sees");
}
// how far away the thing under the crosshair is: the ring turns orange once it is close enough to hit
function aimDistance() {
  const w = state.game.w, cp = Math.cos(player.pitch), d = [Math.cos(player.yaw) * cp, Math.sin(player.pitch), Math.sin(player.yaw) * cp];
  for (let t = 0.2; t < 12; t += 0.05) { const y = EYE + d[1] * t; if (y <= FLOOR || w.solidAt(player.x + d[0] * t, y, player.z + d[2] * t)) return t * cp; }
  return 12;
}
function aimRing() { if (state.role === "seek" && state.move === "free") $("cross").classList.toggle("near", aimDistance() <= CC.TAG_RANGE); }
let aimTimer = null;
function aimHint() {
  const d = aimDistance(), el = $("cross").firstElementChild;
  el.textContent = d > CC.TAG_RANGE ? `${d.toFixed(1)} m away. Get within 3 m.` : "Missed.";
  clearTimeout(aimTimer); aimTimer = setTimeout(() => { el.textContent = ""; }, 2000);
}
let bannerTimer = null;
const banner = (t, ms = 4000) => { $("banner").textContent = t; clearTimeout(bannerTimer); if (t) bannerTimer = setTimeout(() => { $("banner").textContent = ""; }, ms); };
function countdown(text, sub) {
  const el = $("countdown");
  el.hidden = text === null;
  if (text !== null) { el.querySelector("b").textContent = text; el.querySelector("span").textContent = sub; el.classList.toggle("dark", state.role === "seek"); }
}

// ------------------------------------------------------------------ rounds
function stopTimers() { clearInterval(state.timer); state.timer = null; }
function pickShape(kind) {
  const opts = kind === WALL_LOW || kind === WALL_HIGH ? ["figure", "slab", "slab"] : kind === UNDER ? ["figure", "crate", "ball"] : ["figure", "crate", "ball", "pole"];
  return opts[Math.floor(Math.random() * opts.length)];
}
function pickPlans(n, avoid = []) {         // n AI hider plans at different places
  const bank = state.agents.plans[state.apt], w = state.worlds[state.apt], out = [], used = [...avoid];
  const far = (s) => used.every((u) => Math.hypot(w.spot_pos[3 * u] - w.spot_pos[3 * s], w.spot_pos[3 * u + 2] - w.spot_pos[3 * s + 2]) > 1.3);
  for (let tries = 0; out.length < n && tries < 400; tries++) {
    const [spot, strokes] = bank[Math.floor(Math.random() * bank.length)];
    if (!far(spot) && tries < 300) continue;
    used.push(spot);
    out.push({ spot, strokes, shape: pickShape(w.spot_kind[spot]) });
  }
  return out;
}
function aiHider(w, plan) { const g = new Game(w, state.shapes[plan.shape]); g.plan = plan; g.livePaint = true; return g; }

function newRound() {
  stopTimers();
  if (document.pointerLockElement) document.exitPointerLock?.();
  const w = state.worlds[state.apt];
  state.shapes ??= makeShapes(state.agents.figure);
  clearBodies();
  setPaused(false); closeReplay(); banner("");
  state.log = []; state.caughtAt = []; state.focus = -1; state.contSense = null;
  $("start").hidden = true; hidePoster();
  const free = state.move === "free", seek = state.role === "seek";
  $("seekpad").hidden = !seek; $("hidepad").hidden = seek;
  $("tshoot").hidden = !seek; $("tjump").hidden = seek; $("tpaint").hidden = seek;
  $("cross").classList.remove("near");
  state.cam = free && !seek ? "behind" : "eyes";
  toolLabels();
  $("camtoggle").textContent = "Camera: AI's eyes";
  $("maptitle").textContent = seek ? (free ? "Where you have looked" : "Where you have been") : "You and the seeker";
  if (state.brain === "cont" && state.contWorlds[state.apt]) { contSetup(); return; }
  if (state.role === "seek") {
    state.games = pickPlans(state.nHiders).map((p) => aiHider(w, p));
    state.game = state.games[0];
    state.game.others = state.games.slice(1);
    startPlay();
  } else {
    state.phase = "setup";
    $("setuphelp").textContent = "Match something already in the room, then paint if you like.";
    const g = new Game(w, state.shapes[state.shape]);
    state.games = [g]; state.game = g;
    state.sheets.fill(NONE); state.farStrokes = []; state.bodyDir = null;
    let spot = 0;
    for (let s = 0; s < w.S; s++) if (w.spot_kind[s] === WALL_HIGH && w.spotDist[w.start * w.S + s] > 4) { spot = s; break; }
    g.reset(spot, []);
    renderSetup();
  }
}

function setupStrokes() {
  const a = state.game.w.spot_anchor[state.game.spot];
  const out = state.sheets.map((m, o) => [a, o, m]).filter((s) => s[2] !== NONE).concat(state.farStrokes || []);
  if (state.bodyDir !== null) out.push([a, state.bodyDir, BODY_PAINT]);
  return out;
}

function renderSetup() {
  const g = state.game;
  g.fig = state.shapes[state.shape];
  g.reset(g.spot, setupStrokes());
  drawMap(); renderCompass(); renderBodyCompass(); renderShapes();
  if (scene) { updateBodies(); refreshStrokes(); previewCamera(g.spot); seekerMarker.visible = false; }
  drawFallback();
  const w = g.w, s = g.spot;
  $("maptitle").textContent = "Your spot";
  $("setuptip").textContent = `Pick a spot on the map. This one is ${KIND_NAMES[w.spot_kind[s]]}.`;
  drawAI(null);
}

function renderCompass() {
  const order = [5, 6, 7, 4, -1, 0, 3, 2, 1], arrows = { 0: "→", 1: "↘", 2: "↓", 3: "↙", 4: "←", 5: "↖", 6: "↑", 7: "↗" };
  $("compass").innerHTML = order.map((o) => o < 0 ? `<button type="button" disabled title="you">●</button>` :
    `<button type="button" data-o="${o}" class="${state.sheets[o] === BLEND ? "blend" : state.sheets[o] === LOUD ? "loud" : ""}">${arrows[o]}</button>`).join("");
}

function renderBodyCompass() {
  const order = [5, 6, 7, 4, -1, 0, 3, 2, 1], arrows = { 0: "→", 1: "↘", 2: "↓", 3: "↙", 4: "←", 5: "↖", 6: "↑", 7: "↗" };
  $("bodycompass").innerHTML = order.map((o) => o < 0
    ? `<button type="button" data-b="-1" class="${state.bodyDir === null ? "body" : ""}" title="no body paint">off</button>`
    : `<button type="button" data-b="${o}" class="${state.bodyDir === o ? "body" : ""}">${arrows[o]}</button>`).join("");
}
const ICONS = { figure: '<circle cx="32" cy="14" r="7"/><path d="M32 21v20M20 30h24M32 41l-9 15M32 41l9 15"/>', crate: '<path d="M12 22l20-9 20 9v22l-20 9-20-9zM12 22l20 9 20-9M32 31v22"/>',
  ball: '<circle cx="32" cy="32" r="20"/><path d="M12 32c9 8 31 8 40 0"/>', slab: '<path d="M16 12l26-4v44l-26 4zM42 8l5 3v43l-5-2"/>', pole: '<ellipse cx="32" cy="10" rx="6" ry="3"/><path d="M26 10v44c0 4 12 4 12 0V10"/>' };
const LABELS = { figure: "Figure", crate: "Crate", ball: "Ball", slab: "Panel", pole: "Pole" };
function renderShapes() {
  const at = document.activeElement?.dataset?.shape;
  $("shapes").innerHTML = SHAPES.map((s) => `<button type="button" data-shape="${s}" aria-pressed="${s === state.shape}"><svg viewBox="0 0 64 64" aria-hidden="true">${ICONS[s]}</svg>${LABELS[s]}</button>`).join("");
  if (at) $("shapes").querySelector(`[data-shape="${at}"]`).focus();
}

function startPlay() {
  const lead = state.game, w = lead.w;
  if (state.role === "hide") {
    $("maptitle").textContent = "You and the seeker";
    lead.plan = state.plan; lead.livePaint = false;
    const co = pickPlans(state.nHiders - 1, [state.plan.spot]).map((p) => aiHider(w, p));
    state.games = [lead, ...co];
    lead.others = co;
  }
  for (const g of state.games.slice(1)) g.reset(g.plan.spot, g.plan.strokes);
  lead.reset(lead.plan.spot, lead.plan.strokes);
  if (state.role === "hide" && state.move === "free") placePerson(lead, lead.plan.spot);
  for (const g of state.games) if (g.livePaint && g.bodyDir === null) g.paintBody(g.towardSeeker());   // AI hiders start painted for the entrance
  state.obs = lead.look();
  state.pendingMove = 0; state.movedDist = 0; state.lastShot = 0;
  if (state.move === "free" && state.role === "seek") Object.assign(player, { x: w.cellX(w.start), z: w.cellZ(w.start), yaw: 0, pitch: 0 });
  clearBodies();
  if (scene) { updateBodies(); refreshStrokes(); }
  hud(); drawMap(); drawFallback(); drawAI(null);
  placeCamera(true);
  if (freeCamActive()) freeCamera(1);
  startHead();
}

// the head start: hiders move while the seeker waits at the entrance with its eyes closed
function startHead() {
  const lead = state.game, w = lead.w, every = 500;
  state.phase = "head";
 
  let left = RULES.head_start;
  const tell = () => countdown(String(Math.ceil((left * every) / 1000)), state.role === "seek" ? "Eyes closed. They are hiding." : "Hide before it opens its eyes.");
  tell();
  state.timer = setInterval(() => {
    if (state.paused) return;
    for (const g of state.games) {
      if (!g.livePaint || g.found) continue;             // AI hiders only
      g.cell = w.start; g.heading = 0;
      const before = g.hiderPos().pos.slice();
      const m = mlpAct(state.agents.mover, g.moverObservation()).action;
      if (m && g.headMove(m)) animate(g, before, every * 0.9);
    }
    if (state.role === "hide" && state.move === "grid" && state.pendingMove) {
      const before = lead.hiderPos().pos.slice();
      lead.headMove(state.pendingMove); state.pendingMove = 0; animate(lead, before, every * 0.9);
    }
    left--;
    tell();
    drawMap(); record();
    if (scene) updateBodies();
    if (left <= 0) beginPlay();
  }, every);
}
function beginPlay() {
  stopTimers();
  const lead = state.game;
  state.phase = "play";
  countdown(null);
  state.obs = lead.look();
  if (scene) { updateBodies(); placeCamera(); }
  drawAI(null); hud(); drawMap(); drawFallback();
  if (state.move === "free") state.timer = setInterval(state.role === "seek" ? freeSeekTick : freeHideTick, state.tickMs);
  else if (state.role === "hide") state.timer = setInterval(aiSeekerStep, state.speed);
  banner(state.role === "seek" ? "Go! Get within 3 m to catch one." : "The seeker is coming.");
}

function afterStep(probs, instant = false) {
  const g = state.game;
  if (scene) { updateBodies(); if (g.lastShot?.burned || instant) refreshStrokes(); placeCamera(instant); if (g.lastShot && g.lastShot.hit !== "empty") shotBeam(); }
  drawFallback(); drawMap(); hud(); drawAI(probs); record();
  if (state.role === "seek") {

    if (g.lastShot) {
      const left = state.games.filter((h) => !h.found).length;
      banner(g.lastShot.hit === "hider" ? (left ? `Got one! ${left} still hiding.` : "Got them all!") : g.lastShot.hit === "paint" ? "You shot through some paint." : g.lastShot.hit === "empty" ? "Out of pellets." : "Missed.");
    }
  } else if (g.lastShot?.hit === "hider" && g.lastShot.game !== g) banner("The AI caught one of your teammates!");
}

function endRound() {
  stopTimers();
  hud(); record();
  setPaused(false);
  countdown(null);
  if (seekerMarker) seekerMarker.visible = false;
  const lead = state.game, seek = state.role === "seek", n = state.games.length, caught = state.games.filter((h) => h.found).length, cont = state.brain === "cont" && state.cg;
  const full = cont ? CC.AMMO : RULES.ammo, shots = cont ? CC.AMMO - state.cg.ammo : lead.shots, left = full - shots, away = n - caught;
  $("overtitle").textContent = seek ? (!away ? "You found them all" : away === n ? "They all got away" : `${["", "One", "Two"][away]} got away`) : lead.found ? "The AI found you" : "You stayed hidden";
  $("overmsg").textContent = seek ? `You found ${caught} of ${n} and ${left ? `had ${left} pellet${left > 1 ? "s" : ""} left` : "ran out of pellets"}.` : `The AI found ${caught} of ${n} hiders and fired ${shots} of ${full} pellets.`;
  $("overlist").innerHTML = state.games.map((g, i) => {
    const shape = LABELS[g.fig.name] || LABELS[SHAPES.find((s) => state.shapes[s] === g.fig)], at = state.caughtAt[i];
    const who = seek ? `<b>${shape}</b>` : `<b>${i ? "Teammate" : "You"}</b> (${shape.toLowerCase()})`;
    const how = g.found ? (cont ? `caught at ${at}` : `caught, ${at} steps left`) : seek ? "got away" : "stayed hidden";
    return `<li><button type="button" data-i="${i}"><span>${who}, ${KIND_NAMES[g.hiderPos().kind]}</span><span class="${g.found === seek ? "got" : "away"}">${how}</span></button></li>`;
  }).join("");
  $("swap").textContent = seek ? "Switch to hiding" : "Switch to seeking";
  $("over").scrollTop = 0;
  state.phase = "over";
  if (document.pointerLockElement) document.exitPointerLock?.();
  if (scene) { updateBodies(); refreshStrokes(); }
  showHider(seek && away ? state.games.findIndex((h) => !h.found) : 0, true);
}

// look at one hider from a couple of metres away, and put a box around it
function showHider(i, instant = false) {
  const g = state.games[i], w = g.w, p = g.hiderPos(), at = p.pos, mid = [at[0], at[1] + 0.3, at[2]];
  state.focus = i;
  document.querySelectorAll("#overlist button").forEach((b) => b.setAttribute("aria-pressed", +b.dataset.i === i));
  $("spot").firstElementChild.textContent = state.role === "hide" ? (i ? "Your teammate was here" : "You were here") : g.found ? "You caught it here" : "It was right here";
  let best = w.start, bs = 1e9;
  for (let c = 0; c < w.N; c++) {
    if (!w.open[c]) continue;
    const x = w.cellX(c), z = w.cellZ(c), d = Math.hypot(x - at[0], z - at[2]);
    if (d < 0.9 || d > 5) continue;
    const sc = Math.abs(d - 2.4) + (w.lineClear([x, EYE, z], mid) ? 0 : 5);
    if (sc < bs) { bs = sc; best = c; }
  }
  const cx = w.cellX(best), cz = w.cellZ(best);
  Object.assign(camGoal, { x: cx, y: EYE, z: cz, yaw: Math.atan2(at[2] - cz, at[0] - cx), pitch: Math.atan2(mid[1] - EYE, Math.hypot(at[0] - cx, at[2] - cz)) * 0.8 });
  if (instant) Object.assign(camPose, camGoal);
}
function placeSpot() {
  const el = $("spot"), g = state.games[state.focus];
  if (!g || !camera) { el.hidden = true; return; }
  const p = g.hiderPos(), h = (g.fig.height || 1.72) * RULES.scale * p.squash, r = stage.getBoundingClientRect(), v = new THREE.Vector3();
  camera.updateMatrixWorld();
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, ok = true;
  for (const dx of [-0.2, 0.2]) for (const dz of [-0.2, 0.2]) for (const y of [0, h]) {
    v.set(p.pos[0] + dx, p.pos[1] + y, p.pos[2] + dz).project(camera);
    if (v.z > 1) ok = false;
    const x = ((v.x + 1) / 2) * r.width, yy = ((1 - v.y) / 2) * r.height;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, yy); y1 = Math.max(y1, yy);
  }
  el.hidden = !ok;
  Object.assign(el.style, { transform: `translate(${x0}px, ${y0}px)`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
}
$("overlist").addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) { closeReplay(); showHider(+b.dataset.i); } });
$("again").addEventListener("click", () => newRound());
$("swap").addEventListener("click", () => { state.role = state.role === "seek" ? "hide" : "seek"; newRound(); });
$("tomenu").addEventListener("click", toMenu);

// ------------------------------------------------------------------ the replay: the whole round, drawn from above
const HCOL = ["#ffb347", "#7fd0a8", "#ff8fc0"];
function record() {
  if (!state.game || !live()) return;
  state.log.push({ c: state.phase === "head" ? null : clock(), s: seekerPose(), h: state.games.map((g) => { const p = g.hiderPos().pos; return [p[0], p[2], g.found]; }) });
}
function openReplay() {
  if (state.log.length < 2) return;
  const seek = state.role === "seek";
  state.rep = { at: 0, play: true };
  $("replaykey").innerHTML = [["#ffffff", seek ? "You" : "AI seeker"]].concat(state.games.map((g, i) => [HCOL[i], !seek && !i ? "You" : LABELS[SHAPES.find((s) => state.shapes[s] === g.fig)]]))
    .map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join("");
  $("replay").hidden = false;
}
function closeReplay() { state.rep = null; $("replay").hidden = true; }
function replayFrame(dt) {
  const R = state.rep, L = state.log, last = L.length - 1, cv = $("replaymap"), ctx = cv.getContext("2d");
  if (R.play) R.at = Math.min(last, R.at + dt * (state.brain === "cont" ? 20 : 10));        // v2: five times as fast as you played
  if (R.at >= last) R.play = false;
  const i = Math.min(last, Math.floor(R.at)), j = Math.min(last, i + 1), f = R.at - i, A = L[i], B = L[j], mix = (a, b) => a + (b - a) * f;
  drawRooms(ctx, cv.width, state.game.w, null);
  const trail = (get, col) => {
    ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.globalAlpha = 0.55; ctx.beginPath();
    for (let k = 0; k <= i; k++) { const p = get(L[k]); if (k) ctx.lineTo(mx(p[0]), mz(p[1])); else ctx.moveTo(mx(p[0]), mz(p[1])); }
    ctx.stroke(); ctx.globalAlpha = 1;
  };
  trail((l) => l.s, "#ffffff");
  A.h.forEach((_, k) => trail((l) => l.h[k], HCOL[k]));
  drawSeeker(ctx, [mix(A.s[0], B.s[0]), mix(A.s[1], B.s[1]), A.s[2] + wrap(B.s[2] - A.s[2]) * f], "#ffffff", "rgba(255,255,255,0.14)", 15);
  A.h.forEach((h, k) => {
    const x = mx(mix(h[0], B.h[k][0])), z = mz(mix(h[1], B.h[k][1]));
    ctx.fillStyle = ctx.strokeStyle = HCOL[k]; ctx.lineWidth = 7; ctx.beginPath();
    if (h[2]) { ctx.moveTo(x - 13, z - 13); ctx.lineTo(x + 13, z + 13); ctx.moveTo(x + 13, z - 13); ctx.lineTo(x - 13, z + 13); ctx.stroke(); }
    else { ctx.arc(x, z, 14, 0, 7); ctx.fill(); }
  });
  $("replayat").value = R.at / last;
  $("replayclock").textContent = A.c === null ? "Hiding" : clockText(A.c);
  $("replayplay").textContent = R.play ? "Pause" : R.at >= last ? "Again" : "Play";
}
$("watch").addEventListener("click", openReplay);
$("replayclose").addEventListener("click", closeReplay);
$("replayplay").addEventListener("click", () => { const R = state.rep; if (R.at >= state.log.length - 1) R.at = 0; R.play = !R.play; });
$("replayat").addEventListener("input", (e) => { state.rep.play = false; state.rep.at = +e.target.value * (state.log.length - 1); });

// ------------------------------------------------------------------ pausing, the menu and the extra views
function setPaused(on) {
  state.paused = on; keys.clear(); joy.x = joy.y = 0;
  $("pausebox").hidden = !on;
  if (on) { if (document.pointerLockElement) document.exitPointerLock?.(); $("resume").focus(); }
}
const pause = () => { if (live() && !state.paused) setPaused(true); };
const resume = () => { setPaused(false); lockMouse(); };
let noLock = false;
function lockMouse() {                      // if the browser refuses, drag to look and click to shoot instead
  if (state.move !== "free" || !matchMedia("(pointer: fine)").matches) return;
  try { stage.requestPointerLock?.()?.catch?.(() => { if (live() && !noLock) banner(state.role === "seek" ? "Drag to look, click to shoot." : "Drag to look around."); noLock = true; }); } catch (e) { /* drag to look */ }
}
document.addEventListener("pointerlockchange", () => { if (document.pointerLockElement) noLock = false; else pause(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
function toMenu() {
  stopTimers(); setPaused(false); closeReplay(); countdown(null); banner("");
  state.phase = "start";
  if (seekerMarker) seekerMarker.visible = false;
  clearBodies(); state.games = []; refreshStrokes(); state.game = null;
  if (!renderer) { $("poster").hidden = false; $("poster").classList.remove("off"); }
  $("start").hidden = false; menuCamera(true);
}
function toolLabels() {
  const ai = state.showAI ? "Hide AI view" : "Show AI view", cam = state.cam === "eyes" ? "Back to you" : "See what it sees", own = state.role === "hide" && state.move === "free";
  $("aibox").hidden = !state.showAI;
  $("aitoggle").lastElementChild.textContent = $("aitoggle2").textContent = ai;
  $("camtoggle3").textContent = cam;
  $("camtoggle3").hidden = !own;
  if (state.game) keyHints();
}
function toggleAI() { state.showAI = !state.showAI; toolLabels(); }
function toggleCam() {
  if (state.role !== "hide" || state.move !== "free" || !live()) return;
  state.cam = state.cam === "eyes" ? "behind" : "eyes"; toolLabels(); placeCamera(true);
}
const toggleMap = () => $("mapbox").classList.toggle("shut");
$("pause").addEventListener("click", pause); $("resume").addEventListener("click", resume);
$("restart").addEventListener("click", () => newRound()); $("quit").addEventListener("click", toMenu); $("setupback").addEventListener("click", toMenu);
$("aitoggle").addEventListener("click", toggleAI); $("aitoggle2").addEventListener("click", toggleAI);
$("camtoggle3").addEventListener("click", toggleCam);
$("maptoggle").addEventListener("click", toggleMap);

// ------------------------------------------------------------------ the AI's turns
function moverMove(g) { return !g.found && g.hiderTurn() ? mlpAct(state.agents.mover, g.moverObservation()).action : 0; }

function humanSeek(action) {               // grid steps: one key is one step for everyone
  if (state.phase !== "play" || state.role !== "seek" || state.busy || state.paused) return;
  const lead = state.game, before = state.games.map((h) => h.hiderPos().pos.slice());
  const moves = state.games.map(moverMove);
  const res = lead.step(action, moves[0], moves.slice(1));
  state.games.forEach((h, k) => animate(h, before[k], 300));
  state.obs = res.obs;
  afterStep(null);
  if (res.done || lead.shots >= RULES.ammo && !lead.allFound() && action === SHOOT) endRound();
}

function aiSeekerStep() {                  // grid steps, you hide
  const lead = state.game;
  if (state.phase !== "play" || state.paused) return;
  const { action, probs } = mlpAct(state.agents.seeker, state.obs);
  const own = lead.hiderTurn() ? state.pendingMove : 0;
  if (lead.hiderTurn()) state.pendingMove = 0;
  const before = state.games.map((h) => h.hiderPos().pos.slice());
  const res = lead.step(action, own, lead.others.map(moverMove));
  state.games.forEach((h, k) => animate(h, before[k], state.speed * 0.9));
  state.obs = res.obs;
  afterStep(probs);
  if (lead.found || res.done || lead.shots >= RULES.ammo) endRound();
}

function freeSeekTick() {                  // free roam, you seek: the AI hiders' turns
  if (state.phase !== "play" || state.paused) return;
  const lead = state.game, w = lead.w;
  let heard = null;
  for (const g of state.games) {
    g.cell = w.nearestOpen(player.x, player.z); g.heading = dir8(player.yaw);
    const before = g.hiderPos().pos.slice();
    g.freeTick(player.x, player.z, player.yaw, moverMove(g));
    animate(g, before);
    if (g.heard && (!heard || g.heard[1] < heard[1])) heard = g.heard;
  }
  lead.look();

  drawAI(null); hud(); drawFallback();
  if (lead.t >= RULES.max_steps) endRound();
}

function freeShoot() {
  if (state.phase !== "play" || state.role !== "seek" || state.move !== "free" || state.paused) return;
  const now = performance.now();
  if (now - state.lastShot < 400) return;
  state.lastShot = now;
  const lead = state.game;
  if (state.brain === "cont" && state.cg) { contShoot(); return; }
  if (lead.shots >= RULES.ammo) { banner("Out of pellets."); return; }
  lead.shots++; lead.seekerReturn -= RULES.shot_price;
  const res = freeShotAll(state.games, [player.x, EYE, player.z], player.yaw);
  shotBeam({ x: player.x, z: player.z, yaw: player.yaw });
  const left = state.games.filter((h) => !h.found).length;
  if (res.hit === "hider") { banner(left ? `Got one! ${left} still hiding.` : "Got them all!"); updateBodies(); }
  else if (res.hit === "paint") { banner("You shot through some paint."); refreshStrokes(); }
  else banner(`Missed. ${RULES.ammo - lead.shots} pellets left.`);
  hud(); drawMap();
  if (!left) endRound();
  else if (lead.shots >= RULES.ammo) setTimeout(() => { if (state.phase === "play") endRound(); }, 1200);
}

function freeHideTick() {                  // free roam, you hide: the AI seeker's turn (it hears you move)
  if (state.phase !== "play" || state.paused) return;
  const lead = state.game;
  const { action, probs } = mlpAct(state.agents.seeker, state.obs);
  const co = lead.others.map(moverMove), before = lead.others.map((o) => o.hiderPos().pos.slice());
  const moved = state.movedDist > 0.25;
  state.movedDist = 0;
  const res = lead.freeHiderStep(action, moved, co);
  lead.others.forEach((o, k) => animate(o, before[k]));
  state.obs = res.obs;
  afterStep(probs);
  if (lead.found || res.done || lead.shots >= RULES.ammo) endRound();
}


// ------------------------------------------------------------------ the free-moving agents (continuous control)
// They decide four times a second from what they sense (cont.js: the same maths as training). You play on top:
// your position, view and shots go into the same game, so the AI reacts to you exactly as it did in training.
async function loadContAgents() {
  try {
    const res = await fetch("agents/cont.json");
    if (!res.ok) throw new Error(String(res.status));
    const doc = await res.json();
    state.contAgents = { label: doc.label, iteration: doc.iteration, seeker: loadNet(doc.nets.seeker), hider: loadNet(doc.nets.hider) };
  } catch (e) {
    state.contAgents = null;
  }
  if (!state.contAgents) { setVersion("v1"); $("version").hidden = true; }
}
async function loadContWorld(key) {
  if (!state.contAgents || state.contWorlds[key]) return;
  const [cj, colour] = await Promise.all([fetch(`data/${key}/cont.json`).then((r) => r.json()), pngBytes(`data/${key}/colour.dat`)]);
  state.contWorlds[key] = new ContWorld(state.worlds[key], cj, colour);
}

function syncAI(g, h) {                    // the AI hider h's body follows the continuous game
  const c = state.cg, w = state.worlds[state.apt];
  g.free = { pos: [c.hx[h], c.hy[h], c.hz[h]], face: c.hyaw[h], squash: c.squash[h], kind: c.spot[h] >= 0 ? c.w.spotKind[c.spot[h]] : FLOOR_KIND,
    anchor: w.nearestOpen(c.hx[h], c.hz[h]) };
  g.found = !c.alive[h];
}
function syncPerson() {                    // you, as hider 0, go into the continuous game
  const c = state.cg, f = state.game.free;
  c.hx[0] = f.pos[0]; c.hy[0] = f.pos[1]; c.hz[0] = f.pos[2]; c.squash[0] = f.squash; c.hyaw[0] = player.yaw; c.spot[0] = -1;
}
function paintVisual(g, h) {               // recolour the body splats with the room behind them, as seen from the paint viewpoint
  const c = state.cg, cw = c.w, cen = c.centre(h), yaw = c.paintDir[h];
  const vp = [cen[0] + CC.PAINT_FROM * Math.cos(yaw), cw.floor + CC.EYE, cen[2] + CC.PAINT_FROM * Math.sin(yaw)];
  const p = g.hiderPos(), toward = [vp[0], vp[2]], { xyz } = smallBody(g.fig, p.pos, p.face, p.squash, toward);
  for (let i = 0; i < g.nBody; i++) g.splats.rgb.set(cw.behind(vp, [xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]]), 3 * i);
  // the paint only lines up with the room at the angle it was painted, so the body keeps that angle
  g.faceLock = { at: p.pos.slice(), floor: Number.isNaN(p.face), yaw: Number.isNaN(p.face) ? Math.atan2(toward[1] - p.pos[2], toward[0] - p.pos[0]) : p.face };
}
function contGames() {
  const w = state.worlds[state.apt], c = state.cg;
  state.shapes ??= makeShapes(state.agents.figure);
  state.games = [];
  for (let h = 0; h < state.nHiders; h++) {
    const g = new Game(w, state.shapes[CSHAPES[c.shape[h]]]);
    g.reset(0, []); g.livePaint = false;
    g.splats.rgb.fill(0.92, 0, 3 * g.nBody);
    syncAI(g, h);
    state.games.push(g);
  }
  state.game = state.games[0]; state.game.others = state.games.slice(1);
  if (state.role === "hide") setFloor(state.game, c.hx[0], c.hz[0]);
}
function contSetup() {
  state.cg = new ContGame(state.contWorlds[state.apt], state.nHiders);
  if (state.role === "seek") { startContRound(); return; }
  state.phase = "setup";
  state.cg.shape[0] = CSHAPES.indexOf(state.shape);
  contGames();
  renderShapes();
  clearBodies();
  if (scene) { updateBodies(); refreshStrokes(); seekerMarker.visible = false; }
  player.yaw = VIEW_YAW; player.pitch = -0.2;
  for (let d = 2.4; d > 0; d -= 0.2) {       // start a little way into the room: the entrance is too tight for the camera
    const x = state.cg.sx + d * Math.cos(VIEW_YAW), z = state.cg.sz + d * Math.sin(VIEW_YAW);
    if (canStand(x, z)) { setFloor(state.game, x, z); break; }
  }
  syncPerson();
  $("setuptip").innerHTML = '<span class="fine"><kbd>WASD</kbd> walk, drag to look, <kbd>Space</kbd> climb</span><span class="coarse">Walk with the stick, drag to look</span>';
  $("setuphelp").innerHTML = 'Walk around and match something in the room. <span class="fine">Press <kbd>P</kbd> to paint yourself.</span>';
  if (freeCamActive()) freeCamera(1);
}
function contPreviewBody() {                // a new shape, in the same place and with the same paint
  const c = state.cg, w = state.worlds[state.apt], old = state.games[0], g = new Game(w, state.shapes[state.shape]);
  c.shape[0] = CSHAPES.indexOf(state.shape);
  g.reset(0, []); g.livePaint = false; g.splats.rgb.fill(0.92, 0, 3 * g.nBody);
  g.free = old.free; g.others = old.others;
  state.games[0] = state.game = g;
  syncPerson();
  if (c.painted[0]) { c.paint(0, c.paintDir[0]); paintVisual(g, 0); }
  clearBodies();
  if (scene) updateBodies();
}
function startContRound() {
  const c = state.cg;
  state.paintGate = [];
  if (state.role === "seek") { contGames(); Object.assign(player, { x: c.sx, z: c.sz, yaw: VIEW_YAW, pitch: 0 }); }
  state.cam = state.role === "hide" ? "behind" : "eyes";
  state.movedDist = 0; state.lastShot = 0; state.phase = "head";
  clearBodies();
  if (scene) { updateBodies(); refreshStrokes(); }
  hud(); drawMap(); drawContAI();
  placeCamera(true);
  if (freeCamActive()) freeCamera(1);
  countdown("6", state.role === "seek" ? "Eyes closed. They are hiding." : "Hide before it opens its eyes.");
  keyHints();
  if (state.role === "seek" && matchMedia("(pointer: coarse) and (orientation: portrait)").matches) banner("Turn your phone sideways for a wider view.");
  stopTimers();
  state.timer = setInterval(contTick, CC.DT * 1000);
}

const AI_PAINT_GAP = 6;                    // ticks of 0.25 s, so 1.5 s
function contTick() {
  const c = state.cg, lead = state.game, seek = state.role === "seek", A = state.contAgents;
  if (!c || state.paused || !live()) return;
  if (seek) {
    c.sspeed = Math.min(CC.SEEK_SPEED, Math.hypot(player.x - c.sx, player.z - c.sz) / CC.DT);
    c.sx = player.x; c.sz = player.z; c.syaw = player.yaw;
    lead.visited[state.worlds[state.apt].nearestOpen(player.x, player.z)] = 1;
  } else {
    syncPerson();
    c.hspeed[0] = state.movedDist / CC.DT; c.noisy[0] = c.alive[0] && state.movedDist > CC.NOISY_SPEED * CC.DT; state.movedDist = 0;
  }
  const o = c.obs();
  const hCont = [null, null, null], hDisc = [0, 0, 0];
  for (let h = 0; h < CC.MAX_H; h++) {
    if (!c.active[h] || !c.alive[h] || (!seek && h === 0)) continue;
    const a = netAct(A.hider, o.hide[h], { noise: 0.5 });
    hCont[h] = a.cont; hDisc[h] = a.button;
    if (a.button === 2) {                  // repaint cooldown: 1.5 s after moving, 3 s when standing still
      const L = state.paintGate[h], moved = L ? Math.hypot(c.hx[h] - L.x, c.hz[h] - L.z) : 9;
      if (L && c.t - L.t < (moved >= 0.3 ? AI_PAINT_GAP : 2 * AI_PAINT_GAP)) hDisc[h] = 0;
      else state.paintGate[h] = { t: c.t, x: c.hx[h], z: c.hz[h] };
    }
  }
  let sAct = null;
  if (!seek) sAct = netAct(A.seeker, o.seek, { noise: 0.5 });
  const before = state.games.map((g) => hiderNow(g).slice());
  const info = c.step(sAct ? sAct.cont : null, sAct ? sAct.button : 0, hCont, hDisc);
  state.games.forEach((g, h) => {
    if (!seek && h === 0) { g.found = !c.alive[0]; return; }
    syncAI(g, h);
    animate(g, before[h], CC.DT * 1000 * 0.95);
    if (hDisc[h] === 2 && c.alive[h]) paintVisual(g, h);
  });
  lead.t = c.t; lead.shots = CC.AMMO - c.ammo;
  state.contSense = { seek: o.seek, act: sAct };
  if (info.shot) shotBeam({ x: c.sx, z: c.sz, yaw: c.syaw });
  if (!seek && info.caught.length) banner(info.caught.includes(0) ? "The AI caught you!" : "The AI caught one of your teammates!");
  else if (!seek && info.shot) banner("The seeker fired and missed.");
  if (state.phase === "head") {
    if (c.t >= CC.HEAD) {
      state.phase = "play"; countdown(null);
      banner(seek ? "Go! Get within 3 m to catch one." : "The seeker is moving.");
    } else countdown(String(Math.ceil((CC.HEAD - c.t) * CC.DT)), seek ? "Eyes closed. They are hiding." : "Hide before it opens its eyes.");
  }
  if (scene) { updateBodies(); placeCamera(); }
  hud(); drawMap(); drawContAI(); record();
  if (info.done || (!seek && !c.alive[0])) endRound();
}

function contShoot() {
  const c = state.cg, lead = state.game;
  if (c.ammo <= 0) { banner("Out of pellets."); return; }
  c.sx = player.x; c.sz = player.z; c.syaw = player.yaw;
  const k = c.shoot();
  lead.shots = CC.AMMO - c.ammo;
  shotBeam({ x: player.x, z: player.z, yaw: player.yaw });
  if (k >= 0) state.games[k].found = true;
  const left = state.games.filter((h) => !h.found).length;
  if (k >= 0) banner(`Got one! ${left} still hiding.`); else aimHint();
  if (scene) updateBodies();
  hud(); drawMap();
  if (!left) endRound();
  else if (c.ammo <= 0) setTimeout(() => { if (state.phase === "play") endRound(); }, 1200);
}

function contPaintPerson() {
  const c = state.cg, g = state.game;
  syncPerson();
  const yaw = state.cam !== "eyes" ? player.yaw + Math.PI : Math.atan2(c.sz - c.hz[0], c.sx - c.hx[0]);
  c.paint(0, yaw);
  paintVisual(g, 0);
  if (scene) updateBodies();
  banner(`Repainted to match the room, as seen from ${state.cam !== "eyes" ? "your camera" : "the AI seeker"}.`);
}

// what the free-moving seeker senses: 16 feeler rays, how much each hider stands out in its 9 view slices, hearing
function drawContAI() {
  const c = state.cg;
  if (!c) return;
  if (aiv.width !== 320) { aiv.width = 320; aiv.height = 240; aiv.classList.add("radar"); }
  const o = state.contSense?.seek, ctx = actx, cx = 160, cy = 122, sc = 27;
  const hints = state.role === "hide" || state.phase === "over";
  ctx.fillStyle = "#11131f"; ctx.fillRect(0, 0, 320, 240);
  ctx.strokeStyle = "rgba(193,190,209,0.18)"; ctx.lineWidth = 1;
  for (const r of [1, 2, 3, 4]) { ctx.beginPath(); ctx.arc(cx, cy, r * sc, 0, 7); ctx.stroke(); }
  if (o && hints) {
    // view slices (up is where the seeker faces)
    for (let b = 0; b < CC.N_BINS; b++) {
      const v = o[16 + b], d = Math.min(4, o[25 + b] * 8);
      const a0 = -Math.PI / 2 - CC.FOV + (b * 2 * CC.FOV) / CC.N_BINS, a1 = a0 + (2 * CC.FOV) / CC.N_BINS;
      ctx.fillStyle = v > 0.01 ? `rgba(255,90,45,${0.25 + 0.75 * Math.min(1, v)})` : "rgba(182,197,255,0.07)";
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, (v > 0.01 ? d : 4) * sc, a0, a1); ctx.closePath(); ctx.fill();
    }
  }
  if (o) {
    // feelers
    ctx.strokeStyle = "rgba(182,197,255,0.85)"; ctx.lineWidth = 1.5;
    for (let r = 0; r < CC.LIDAR_N; r++) {
      const ang = -Math.PI / 2 + (r * 2 * Math.PI) / CC.LIDAR_N, d = o[r] * CC.LIDAR_RANGE * sc;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(ang) * d, cy + Math.sin(ang) * d); ctx.stroke();
      ctx.fillStyle = "#b6c5ff"; ctx.fillRect(cx + Math.cos(ang) * d - 2, cy + Math.sin(ang) * d - 2, 4, 4);
    }
  }
  if (o && hints) {
    // hearing
    if (o[52] > 0) {
      const ang = -Math.PI / 2 + Math.atan2(o[54], o[53]), d = o[55] * CC.HEAR_RANGE * sc;
      ctx.strokeStyle = "#7fd0a8"; ctx.lineWidth = 3; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(ang) * d, cy + Math.sin(ang) * d); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  ctx.fillStyle = "#eceaf4"; ctx.beginPath(); ctx.moveTo(cx, cy - 9); ctx.lineTo(cx - 6, cy + 6); ctx.lineTo(cx + 6, cy + 6); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#c1bed1"; ctx.font = "500 11px 'Spline Sans Mono', monospace";
  ctx.fillText("1 m rings", 8, 16);
  const act = state.contSense?.act;
  $("probs").innerHTML = act ? `<div>shoot ${(act.probs[1] * 100).toFixed(0)}%<span class="bar"><i style="width:${act.probs[1] * 100}%"></i></span></div>` : "";
  $("aicaption").textContent = state.role === "seek" ? "This is all an AI seeker gets: 16 distances to the walls, and how much something stands out."
    : "What the AI seeker senses: walls (blue), anything that stands out (orange) and footsteps (green).";
}

// ------------------------------------------------------------------ input
const KEYMOVE = { w: 7, e: 8, d: 1, c: 2, x: 3, z: 4, a: 5, q: 6, s: 0, r: 9, f: 10 };   // grid hider moves: 1 + direction
const GAME_KEYS = ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " ", "shift", "r", "f", "p"];
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase(), on = live();
  if (k === "escape") {
    if (state.paused) resume(); else if (on) pause(); else if (state.rep) closeReplay();
    return;
  }
  if (state.paused) return;
  if (on && !e.repeat && k === "v") { toggleAI(); return; }
  if (on && !e.repeat && k === "m") { toggleMap(); return; }
  if (state.move === "free") {
    if (!on && !scouting()) return;
    if (scouting() && k === " " && e.target.closest?.("button")) return;      // Space presses the button you tabbed to
    if (on && !e.repeat && k === "c") { toggleCam(); return; }
    if (GAME_KEYS.includes(k)) e.preventDefault();
    keys.add(k);
    if (e.repeat) return;
    if (state.role === "seek" && k === " ") freeShoot();
    if (state.role === "hide") {
      if (k === " ") jump();
      else if (k === "p") livePaint();
      else if (attached() && ["w", "a", "s", "d", "arrowup", "arrowdown", "r", "f"].includes(k)) crawl(k);
    }
    return;
  }
  if (state.role === "seek" && state.phase === "play") {
    const a = { arrowup: FORWARD, w: FORWARD, arrowleft: LEFT, a: LEFT, arrowright: RIGHT, d: RIGHT, " ": SHOOT }[k];
    if (a !== undefined) { e.preventDefault(); humanSeek(a); }
  } else if (state.role === "hide" && on) {
    if (k === "p") { e.preventDefault(); livePaint(); }
    else if (k in KEYMOVE) { e.preventDefault(); queueMove(KEYMOVE[k]); }
  }
});
window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());
function queueMove(m) {
  state.pendingMove = m;
  const t = state.game.moveTarget(m);
  if (m && t < 0) banner("You can't go that way from here.");
  else if (m) banner(`Next move: ${m === 9 ? "climb up" : m === 10 ? "climb down" : "step"} (${KIND_NAMES[state.game.w.spot_kind[t]]}).`);
}

// mouse: click the view to lock the mouse (or drag to look if the browser refuses); click again to shoot
const lookBy = (dx, dy) => { player.yaw += dx * 0.0025; player.pitch = Math.max(-1.2, Math.min(1.2, player.pitch - dy * 0.0025)); };
const PANELS = "button, #joy, #setup, #over, #replay, #pausebox, #mapbox";
let drag = null;
stage.addEventListener("mousedown", (e) => {
  if (state.move !== "free" || state.paused || !(live() || scouting()) || e.target.closest(PANELS)) return;
  if (scouting()) { drag = { x: e.clientX, y: e.clientY, moved: 0 }; return; }
  if (document.pointerLockElement === stage) { if (state.role === "seek" && e.button === 0) freeShoot(); return; }
  drag = { x: e.clientX, y: e.clientY, moved: 0 };
  lockMouse();
});
document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement === stage) lookBy(e.movementX, e.movementY);
  else if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; lookBy(dx, dy); drag = { x: e.clientX, y: e.clientY, moved: drag.moved + Math.hypot(dx, dy) }; }
});
document.addEventListener("mouseup", () => { if (drag && noLock && drag.moved < 5) freeShoot(); drag = null; });

// touch: joystick on the left, drag anywhere else to look
const joyEl = $("joy");
let joyId = null, lookTouch = null;
joyEl.addEventListener("pointerdown", (e) => { joyId = e.pointerId; joyEl.setPointerCapture(e.pointerId); joyMove(e); });
joyEl.addEventListener("pointermove", (e) => { if (e.pointerId === joyId) joyMove(e); });
const joyEnd = (e) => { if (e.pointerId !== joyId) return; joyId = null; joy.x = 0; joy.y = 0; joyEl.firstElementChild.style.transform = ""; };
joyEl.addEventListener("pointerup", joyEnd); joyEl.addEventListener("pointercancel", joyEnd);
function joyMove(e) {
  const r = joyEl.getBoundingClientRect(), R = r.width / 2;
  let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R;
  const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; }
  joy.x = x; joy.y = y;
  joyEl.firstElementChild.style.transform = `translate(${x * R * 0.6}px, ${y * R * 0.6}px)`;
}
stage.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "touch" || e.target.closest(PANELS) || state.move !== "free") return;
  lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
stage.addEventListener("pointermove", (e) => {
  if (!lookTouch || e.pointerId !== lookTouch.id) return;
  lookBy((e.clientX - lookTouch.x) * 1.6, (e.clientY - lookTouch.y) * 1.6);
  lookTouch.x = e.clientX; lookTouch.y = e.clientY;
});
for (const ev of ["pointerup", "pointercancel"]) stage.addEventListener(ev, (e) => { if (lookTouch && e.pointerId === lookTouch.id) lookTouch = null; });
// pointerdown, not click: a second finger never gets a click, so you could not shoot while walking
$("tshoot").addEventListener("pointerdown", freeShoot);
$("tjump").addEventListener("pointerdown", jump);
$("tpaint").addEventListener("pointerdown", livePaint);
$("trun").addEventListener("pointerdown", () => { player.run = !player.run; $("trun").setAttribute("aria-pressed", player.run); });

$("seekpad").addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b) humanSeek(+b.dataset.act); });
$("hpad").innerHTML = [[6, "↖ Q"], [7, "↑ W"], [8, "↗ E"], [5, "← A"], [0, "stay S"], [1, "→ D"], [4, "↙ Z"], [3, "↓ X"], [2, "↘ C"]]
  .map(([m, t]) => `<button type="button" data-mv="${m}">${t}</button>`).join("");
$("hidepad").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mv]");
  if (b && live() && !state.paused) queueMove(+b.dataset.mv);
  if (e.target.closest("#hpaint")) livePaint();
});
document.addEventListener("click", (e) => {        // AI speed (v1)
  const sp = e.target.closest("[data-speed]");
  if (!sp) return;
  document.querySelectorAll("[data-speed]").forEach((x) => x.setAttribute("aria-pressed", x === sp));
  state.speed = +sp.dataset.speed;
  if (state.timer && state.phase === "play") { stopTimers(); beginPlayTimer(); }
});
function beginPlayTimer() {
  if (state.move === "free") state.timer = setInterval(state.role === "seek" ? freeSeekTick : freeHideTick, state.tickMs);
  else if (state.role === "hide") state.timer = setInterval(aiSeekerStep, state.speed);
}
$("camtoggle").addEventListener("click", () => {
  state.cam = state.cam === "eyes" ? "above" : "eyes";
  $("camtoggle").textContent = state.cam === "eyes" ? "Camera: AI's eyes" : "Camera: above you";
  if (state.game) placeCamera();
});
$("compass").addEventListener("click", (e) => {
  const b = e.target.closest("[data-o]");
  if (!b) return;
  const o = +b.dataset.o, used = state.sheets.filter((m) => m !== NONE).length;
  const next = state.sheets[o] === NONE ? BLEND : state.sheets[o] === BLEND ? LOUD : NONE;
  if (state.sheets[o] === NONE && used >= RULES.max_strokes) return;
  state.sheets[o] = next;
  renderSetup();
});
$("bodycompass").addEventListener("click", (e) => {
  const b = e.target.closest("[data-b]");
  if (!b) return;
  state.bodyDir = +b.dataset.b < 0 ? null : +b.dataset.b;
  renderSetup();
});
$("shapes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-shape]");
  if (!b) return;
  state.shape = b.dataset.shape;
  if (state.brain === "cont" && state.phase === "setup") { renderShapes(); contPreviewBody(); return; }
  clearBodies();
  renderSetup();
});
$("aiplan").addEventListener("click", () => {
  const bank = state.agents.plans[state.apt], [spot, strokes] = bank[Math.floor(Math.random() * bank.length)];
  const w = state.game.w, a = w.spot_anchor[spot];
  state.game.spot = spot; state.sheets.fill(NONE); state.farStrokes = []; state.bodyDir = null;
  for (const [c, o, m] of strokes) {
    if (m === BODY_PAINT) state.bodyDir = o;
    else if (c === a) state.sheets[o] = m;
    else state.farStrokes.push([c, o, m]);
  }
  state.shape = pickShape(w.spot_kind[spot]);
  clearBodies();
  renderSetup();
  const sheets = strokes.filter((s) => s[2] !== BODY_PAINT).length;
  banner(`The AI hider would hide ${KIND_NAMES[w.spot_kind[spot]]} as a ${SHAPE_NAMES[state.shape]}${sheets ? ` with ${sheets} sheet${sheets > 1 ? "s" : ""}` : ""}.`);
});
$("startround").addEventListener("click", () => {
  if (state.brain === "cont") { startContRound(); document.activeElement?.blur(); lockMouse(); return; }
  state.plan = { spot: state.game.spot, strokes: setupStrokes(), shape: state.shape }; startPlay(); });
map.addEventListener("click", (e) => {
  if (state.phase !== "setup") return;
  const r = map.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * map.width, pz = ((e.clientY - r.top) / r.height) * map.height;
  const w = state.game.w;
  let best = -1, bd = 1e9;
  for (let s = 0; s < w.S; s++) {
    if (w.spot_anchor[s] === w.start) continue;
    const d = Math.hypot(mx(w.spot_pos[3 * s]) - px, mz(w.spot_pos[3 * s + 2]) - pz) + (s === state.game.spot ? 6 : 0);
    if (d < bd) { bd = d; best = s; }
  }
  if (best >= 0 && bd < 30) { state.game.spot = best; state.farStrokes = []; renderSetup(); }
});
// v1 = grid steps against the grid agents, v2 = free roam against the free-moving agents; always 3 hiders, furnished home
function setVersion(v) {
  state.version = document.body.dataset.ver = v; state.brain = v === "v2" ? "cont" : "grid"; state.move = v === "v2" ? "free" : "grid"; state.nHiders = 3;
  const [seek, hide] = document.querySelectorAll("#roles span"), two = v === "v2";
  seek.textContent = two ? "Three AI hiders have painted themselves to match the room. Find them in 64 seconds." : `Find three AI hiders in ${RULES.max_steps} steps. They only move when you do.`;
  hide.textContent = two ? "Pick a shape, paint yourself, and stay out of sight of the AI seeker." : "Pick a spot on the map, put up paint, and wait for the AI seeker.";
  $("about").textContent = two ? "Both sides learned by playing each other. Nobody told them where to hide or look." : "The first version: early agents that move in half-metre steps.";
  $("version").textContent = two ? "Play the first version, one step at a time" : "Back to the newest version";
}
$("version").addEventListener("click", () => setVersion(state.version === "v2" ? "v1" : "v2"));
setVersion("v2");
$("roles").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (!state.ready) { state.queued = b.dataset.role; $("loadnote").textContent = `You ${state.queued}. Starting as soon as the apartment loads`; return; }
  state.role = b.dataset.role;
  b.blur();
  newRound();
  if (live()) lockMouse();
});

// ------------------------------------------------------------------ boot
const has3D = setup3D();
if (!has3D) useFlat();
if (matchMedia("(pointer: coarse), (max-width: 1000px)").matches) state.showAI = false;
try {
  await Promise.all([loadAgents(), loadContAgents()]);
  await loadApartment(state.apt);
} catch (e) {
  console.error(e);
  $("loadnote").textContent = "The apartment did not load. Reload the page to try again.";
}
requestAnimationFrame(loop);
window.__game = state;   // for testing
window.__debug = { state, contTick, contShoot, afterStep, refreshStrokes, player, keys, freeShoot, jump, livePaint, crawl, beginPlay, endRound, bodyYaw, bodyKeys };
