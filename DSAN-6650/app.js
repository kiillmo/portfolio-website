import { BLEND, BODY_PAINT, covToSplat, pngBytes, strokeCentre, FLOOR, FLOOR_KIND, FORWARD, Game, HIDER_ACTIONS, KIND_NAMES, LEFT, LOUD, mlpAct, NH, NONE, RIGHT, RULES,
  SHOOT, smallBody, TOP, UNDER, W, H, WALL_HIGH, WALL_LOW, World, SHAPES, SHAPE_NAMES, makeShapes, freeShotAll } from "./engine.js?v=4";
import { C as CC, ContWorld, ContGame, CSHAPES, POSE_NAMES, PATCHES, PATCH_W, loadNet, netAct, wrapC } from "./cont.js?v=11";
import { bodyKit, PosedBody } from "./body.js?v=6";

const $ = (id) => document.getElementById(id);
const KIND_COL = ["#d9d6e6", "#b6c5ff", "#ff8fa3", "#7fd0a8", "#ffb347"];
const EYE = FLOOR + 1.6;
// v5: the hiders bend one body into six poses. The older parts of the page (flat view, camera height) still ask for a
// figure by shape name; give them the posed body's figure, or the closest old shape if the 3D kit did not load.
const POSE_OLD = { stand: "figure", crouch: "crate", curl: "ball", wall: "slab", stretch: "pole", flat: "slab" };
const POSE_TIPS = ["Standing is quick but the easiest pose to spot.", "Crouched, you pass for a lump among furniture.",
  "Curled up, you look like a bag or a cushion, but you crawl.", "Flat to a wall like a poster. From the side you almost vanish.",
  "Stretched tall, you can pass for a lamp or a coat stand.", "Lying flat on the floor, only your back shows. Paint it like the floor."];
const HALF_NAMES = ["front", "back"];
function poseIdx() { const k = CSHAPES.indexOf(state.shape); return k < 0 ? 0 : k; }
function contFig(k) { const name = CSHAPES[k] || "stand"; return state.bodyKit?.figs[name] || contShapes()[POSE_OLD[name]] || contShapes().figure; }

// ------------------------------------------------------------------ 3D (Spark), with a flat fallback
let THREE = null, Spark = null;
try {
  THREE = await import("three");
  Spark = await import("@sparkjsdev/spark");
} catch (e) {
  console.warn("3D view unavailable, using the flat view", e);
}

const state = { brain: "cont", contAgents: null, contWorlds: {}, cg: null, apt: "home", role: "seek", move: "free", nHiders: 3, shape: "figure", shapes: null, worlds: {}, scans: {}, agents: null,
  game: null, games: [], phase: "start", busy: false, plan: null, pendingMove: 0, speed: 380, tickMs: 350, timer: null, cam: "eyes",
  sheets: new Array(NH).fill(NONE), bodyDir: null, farStrokes: [], obs: null, movedDist: 0, lastShot: 0, lastPaint: 0 };
const player = { x: 0, z: 0, yaw: 0, pitch: 0, run: false };     // a person in free roam (seeker), or the camera orbit (hider)
const keys = new Set();
const joy = { x: 0, y: 0 };

const stage = $("stage"), canvas = $("view");
let renderer, scene, camera, spark, bodyMesh = null, strokeMeshes = [], seekerMarker, beam = null;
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
    new ResizeObserver(resize).observe(stage);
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
  camera.fov = (2 * Math.atan(Math.tan(Math.PI / 4) / camera.aspect) * 180) / Math.PI;
  camera.updateProjectionMatrix();
}

let lastT = 0, lastMap = 0;
// the page's CSS lays the game out from these (which panels show while setting up, playing or after a round)
function syncBody() {
  const d = document.body.dataset;
  if (d.phase !== state.phase) d.phase = state.phase || "start";
  if (d.role !== state.role) d.role = state.role;
  if (d.move !== state.move) d.move = state.move;
}
function loop(t) {
  const dt = Math.min(0.1, Math.max(0, (t - lastT) / 1000)); lastT = t;
  try {
    syncBody();
    freeUpdate(dt);
    if (state.game && state.move === "free" && state.phase === "play" && t - lastMap > 120) { lastMap = t; drawMap(); if (!renderer) drawFallback(); }
    if (renderer) frame(dt);
  } catch (e) { console.warn(e); }
  requestAnimationFrame(loop);
}

function frame(dt) {
  const k = 1 - Math.exp(-dt * 12);
  if (state.game && state.phase !== "start") { updateBodies(); updateMarker(dt); }
  if (freeCamActive()) freeCamera(dt);
  else {
    if (state.phase === "start") {          // the menu slowly looks around the scan, and hurries past walls close to the eye
      const d = state.menuRing ? openAt(state.menuRing, camGoal.yaw) : 3;
      camGoal.yaw += dt * (0.1 + 0.45 * Math.min(1, Math.max(0, (2.6 - d) / 1.4)));
    }
    for (const key of ["x", "y", "z", "pitch"]) camPose[key] += (camGoal[key] - camPose[key]) * k;
    let dy = camGoal.yaw - camPose.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); camPose.yaw += dy * k;
  }
  camera.position.set(camPose.x, camPose.y, camPose.z);
  const cp = Math.cos(camPose.pitch);
  camera.lookAt(camPose.x + Math.cos(camPose.yaw) * cp, camPose.y + Math.sin(camPose.pitch), camPose.z + Math.sin(camPose.yaw) * cp);
  if (beam) { beam.material.opacity -= dt * 3; if (beam.material.opacity <= 0) { scene.remove(beam); beam = null; } }
  renderer.render(scene, camera);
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
  $("go").disabled = true; $("go").textContent = "Loading the apartment";
  const meta = await (await fetch(`data/${key}/meta.json`)).json();
  const use3D = !!(Spark && renderer);
  const total = 1400000 + 1900000 + 1200000 + (use3D ? meta.scan.bytes * 0.75 : 0);
  let got = 0;
  const onBytes = (n) => { got += n; loadbar.style.width = `${Math.min(100, (100 * got) / total)}%`; };
  if (!state.worlds[key]) state.worlds[key] = await World.load(`data/${key}`, onBytes);
  if (use3D && !state.scans[key]) {
    $("go").textContent = "Loading the 3D scan";
    try {
      state.detailInfo ??= await fetch(`data/${key}/detail.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (state.detailInfo) await loadDetail(key, onBytes);
      else {                                   // older data folders: the thinned scan as .splat records
        const parts = await Promise.all(meta.scan.files.map((f) => pngBytes(`data/${key}/${f}`, onBytes)));
        const bytes = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
        let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
        const mesh = new Spark.SplatMesh({ fileBytes: bytes.buffer, fileType: "splat" });
        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("3D scan took too long")), 90000));
        await Promise.race([mesh.initialized, timeout]);
        state.scans[key] = [mesh];
      }
    } catch (e) {
      console.warn("3D scan failed, using the flat view", e);
      useFlat();
    }
  }
  await loadContWorld(key);
  if (scene) for (const [k, meshes] of Object.entries(state.scans)) for (const m of meshes) { if (k === key) scene.add(m); else scene.remove(m); }
  loadbar.style.width = "100%";
  $("go").disabled = false; $("go").textContent = "Play";
  if (state.phase === "start") menuCamera(true);
}

// Scan detail: "full" = every splat (about 3.2 million, 4 parts of ~11 MB that each cover the whole room, so the
// first part already shows everything and the rest fill it in); "light" = 900k splats in one 13 MB part, for phones.
async function loadDetail(key, onBytes) {
  const info = state.detailInfo[state.detail] || state.detailInfo.light, gen = (state.detailGen = (state.detailGen || 0) + 1);
  const meshes = [];
  state.scans[key] = meshes;
  const one = async (f) => {
    const bytes = await pngBytes(`data/${key}/${f}`, onBytes);
    const mesh = new Spark.SplatMesh({ fileBytes: bytes.buffer, fileType: "spz" });
    await mesh.initialized;
    if (gen !== state.detailGen) { mesh.dispose?.(); return; }
    meshes.push(mesh);
    if (scene && key === state.apt) scene.add(mesh);
  };
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("3D scan took too long")), 120000));
  await Promise.race([one(info.files[0]), timeout]);        // play as soon as the first part is in
  const rest = info.files.slice(1).map(one);
  Promise.all(rest).then(() => { if (gen === state.detailGen) $("detailnote").textContent = `${(info.splats / 1e6).toFixed(1)} million splats loaded.`; }).catch((e) => console.warn("scan part failed", e));
  $("detailnote").textContent = info.files.length > 1 ? "Loading the rest of the detail in the background." : `${(info.splats / 1e6).toFixed(1)} million splats loaded.`;
}
async function switchDetail(v) {
  if (v === state.detail) return;
  state.detail = v;
  const key = state.apt;
  for (const m of state.scans[key] || []) { scene?.remove(m); m.dispose?.(); }
  delete state.scans[key];
  if (!scene || !state.detailInfo) return;
  $("go").disabled = true; $("go").textContent = "Loading the 3D scan";
  await loadDetail(key, () => {});
  $("go").disabled = false; $("go").textContent = "Play";
}

function menuCamera(instant) {          // behind the menu: stand at the apartment's start and turn slowly
  const w = state.worlds[state.apt]; if (!w) return;
  const x = w.cellX(w.start), z = w.cellZ(w.start);
  state.menuRing = openRing(x, z);
  Object.assign(camGoal, { x, y: EYE, z, pitch: -0.06 });
  if (instant) { if (state.menuRing) camGoal.yaw = mostOpen(state.menuRing); Object.assign(camPose, camGoal); }
}
// how far the eye can see along 72 headings from (x, z), smoothed over about 15 degrees, so the menu and the
// seeker's first look face open room instead of a blank wall a metre away
function openRing(x, z) {
  const cw = state.contWorlds[state.apt]; if (!cw) return null;
  const y = cw.floor + 1.6, raw = new Float32Array(72), out = new Float32Array(72);
  for (let r = 0; r < 72; r++) {
    const a = (r * Math.PI) / 36, ca = Math.cos(a), sa = Math.sin(a);
    let d = 6;
    for (let t = 0.2; t < 6; t += 0.1) if (cw.voxel(x + ca * t, y, z + sa * t)[0]) { d = t; break; }
    raw[r] = d;
  }
  for (let r = 0; r < 72; r++) { let s = 0; for (let k = -1; k <= 1; k++) s += raw[(r + k + 72) % 72]; out[r] = s / 3; }
  return out;
}
const openAt = (ring, yaw) => ring[((Math.round(yaw / (Math.PI / 36)) % 72) + 72) % 72];
function mostOpen(ring) { let b = 0; for (let r = 1; r < 72; r++) if (ring[r] > ring[b]) b = r; return (b * Math.PI) / 36; }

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
  agentLabel();
}
function agentLabel() {
  const v2 = state.version === "v2" && state.contAgents, a = v2 ? state.contAgents : state.agents;
  $("agentinfo").textContent = a ? `Agents: ${v2 ? `free-moving, ${a.label}` : `grid, ${a.label}`}.` : "";
}
function setLine() {
  $("setline").textContent = `${state.version === "v1" ? "v1 grid steps" : "v2 free roam"} · ${state.detail === "full" ? "full scan" : "light scan"}`;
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
  clearPosed();
  for (const m of bodyMeshes) if (m) { scene?.remove(m); m.dispose?.(); }
  bodyMeshes.length = 0; bodyKeys.length = 0;
  clearDecoyMeshes();
}
// v4 decoys: a frozen copy of a hider's body (shape and paint) where it was left; it shimmers for a second as it appears
const decoyMeshes = [], decoyKeys = [];
function clearDecoyMeshes() {
  for (const m of decoyMeshes) if (m) { scene?.remove(m); m.dispose?.(); }
  decoyMeshes.length = 0; decoyKeys.length = 0;
}
function updateDecoys() {
  if (!scene) return;
  const c = state.cg, ds = state.decoyGames || [];
  for (let h = 0; h < CC.MAX_H; h++) {
    const d = ds[h];
    if (!d) { if (decoyMeshes[h]) decoyMeshes[h].visible = false; continue; }
    const lit = !!(c && c.dflash[h] > 0 && state.phase !== "over"), key = `${lit}|${Math.floor(performance.now() / 120) % 4}`;
    if (!decoyMeshes[h] || (lit && key !== decoyKeys[h]) || (!lit && decoyKeys[h] !== "still")) {
      if (decoyMeshes[h]) { scene.remove(decoyMeshes[h]); decoyMeshes[h].dispose?.(); }
      const p = d.free, { xyz, cov } = smallBody(d.fig, [0, 0, 0], 0, p.squash, [1, 0]), rgb = d.decoyRgb, list = [];
      for (let k = 0; k < d.nBody; k++) {
        const on = lit && Math.random() < 0.3;
        list.push({ x: xyz[3 * k], y: xyz[3 * k + 1], z: xyz[3 * k + 2], cov: cov.subarray(9 * k, 9 * k + 9), r: on ? 1 : rgb[3 * k], g: on ? 1 : rgb[3 * k + 1], b: on ? 1 : rgb[3 * k + 2], a: 0.99 });
      }
      decoyMeshes[h] = splatMesh(list); scene.add(decoyMeshes[h]); decoyKeys[h] = lit ? key : "still";
    }
    const m = decoyMeshes[h];
    m.position.set(d.free.pos[0], d.free.pos[1], d.free.pos[2]); m.rotation.set(0, -d.decoyYaw, 0);
    m.visible = !d.found && !(state.role === "seek" && state.phase === "head");
  }
}
function makeDecoy(h) {                     // the page's copy of hider h's decoy (the rules already placed it in state.cg)
  const g = state.games[h], w = state.worlds[state.apt];
  if (!g) return null;
  const d = new Game(w, g.fig);
  d.reset(0, []); d.livePaint = false;
  const n = 3 * g.nBody, rgb = (g.baseRgb && g.baseRgb.length === n ? g.baseRgb : g.splats.rgb.subarray(0, n)).slice();
  d.splats.rgb.set(rgb); d.decoyRgb = rgb; d.isDecoy = true; d.owner = h;
  const at = hiderNow(g);
  d.free = { ...g.hiderPos(), pos: at.slice() };
  d.decoyYaw = bodyYaw(g); d.free.face = d.decoyYaw; d.faceLock = null;
  state.decoyGames[h] = d;
  state.game.others.push(d);              // the flat view draws it like any other hider
  return d;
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
// v5: posed bodies (body.js), one per hider and one per decoy, posed, painted and placed from the rules every frame
const posed = [], posedDecoys = [];
let posedT = 0;
function clearPosed() {
  for (const pb of posed.concat(posedDecoys)) pb?.dispose();
  posed.length = 0; posedDecoys.length = 0;
}
function updatePosedBodies() {
  const now = performance.now(), dt = posedT ? Math.min(0.1, (now - posedT) / 1000) : 0, c = state.cg;
  posedT = now;
  const make = () => { const pb = new PosedBody(state.bodyKit); scene.add(pb.root); return pb; };
  state.games.forEach((g, i) => {
    const fresh = !posed[i], pb = posed[i] ??= make(), at = hiderNow(g);
    pb.setPose(c.shape[i]); pb.setColours(c.body[i]);
    pb.setPlace(at, c.hyaw[i], g.hiderPos().squash, fresh);
    if (fresh) pb.place(1);
    pb.update(dt, at, c.alive[i] && state.phase !== "over" ? c.flash[i] / CC.FLASH : 0);
    pb.root.visible = (!g.found || state.phase === "over") && !(state.role === "seek" && state.phase === "head");
  });
  for (let i = state.games.length; i < posed.length; i++) if (posed[i]) posed[i].root.visible = false;
  for (let h = 0; h < CC.MAX_H; h++) {
    const d = state.decoyGames?.[h];
    if (!d) { if (posedDecoys[h]) posedDecoys[h].root.visible = false; continue; }
    const fresh = !posedDecoys[h], pb = posedDecoys[h] ??= make(), at = [c.dcen[h][0], c.dfoot[h], c.dcen[h][2]];
    pb.setPose(c.dshape[h]); pb.setColours(c.dbody[h]); pb.setPlace(at, c.dyaw[h], c.dsquash[h], true);
    if (fresh) pb.place(1);
    pb.update(dt, at, state.phase !== "over" ? c.dflash[h] / CC.FLASH : 0);
    pb.root.visible = !d.found && !(state.role === "seek" && state.phase === "head");
  }
}
function updateBodies() {
  if (!scene || !state.game) return;
  if (state.brain === "cont" && state.bodyKit && state.cg) { updatePosedBodies(); return; }
  state.games.forEach((g, i) => {
    ensureBodyMesh(i);
    const m = bodyMeshes[i], at = hiderNow(g);
    m.position.set(at[0], at[1], at[2]);
    m.rotation.set(0, -bodyYaw(g), 0);
    m.visible = (!g.found || state.phase === "over") && !(state.role === "seek" && state.phase === "head");   // nothing to see while your eyes are closed
  });
  for (let i = state.games.length; i < bodyMeshes.length; i++) if (bodyMeshes[i]) bodyMeshes[i].visible = false;
  if (state.brain === "cont") updateDecoys();
}
const markerGoal = { x: 0, z: 0, yaw: 0 };
function updateMarker(dt) {
  if (!seekerMarker) return;
  const k = 1 - Math.exp(-dt * 10), m = seekerMarker;
  m.position.x += (markerGoal.x - m.position.x) * k; m.position.z += (markerGoal.z - m.position.z) * k; m.position.y = EYE;
  let dy = -markerGoal.yaw - m.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); m.rotation.y += dy * k;
  // v5 hiders start beside the waiting seeker: keep its big model out of the way while it stands right at your camera
  if (state.role === "hide" && state.brain === "cont" && state.cg && camera) {
    const near = Math.hypot(camera.position.x - m.position.x, camera.position.z - m.position.z) < 1.6;
    m.visible = state.cam !== "eyes" && state.phase !== "setup" && !(near && state.phase === "head");
  }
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
  return state.move === "free" && !!state.game && (state.phase === "play" || state.phase === "head") && !(state.role === "hide" && state.cam === "eyes");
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
  if (state.move !== "free" || !state.game || !(state.phase === "play" || state.phase === "head")) return;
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
  if (state.role !== "hide" || state.move !== "free" || !(state.phase === "play" || state.phase === "head")) return;
  const g = state.game, w = g.w, f = g.free, before = hiderNow(g).slice();
  if (f.kind === FLOOR_KIND) {
    let best = -1, bd = 0.95;
    for (let s = 0; s < w.S; s++) {
      if (w.spot_kind[s] === FLOOR_KIND) continue;
      const dx = w.spot_pos[3 * s] - f.pos[0], dz = w.spot_pos[3 * s + 2] - f.pos[2];
      const d = Math.hypot(dx, dz) + 0.25 * Math.abs(wrap(Math.atan2(dz, dx) - player.yaw)) / Math.PI;   // nearest, a little toward where you look
      if (d < bd) { bd = d; best = s; }
    }
    if (best < 0) { banner("Nothing to jump onto here. Get within a metre of a wall or a piece of furniture."); return; }
    attachTo(g, best);
    const face = g.free.face;                          // keep the camera on the room side of the wall
    if (!Number.isNaN(face) && Math.abs(wrap(player.yaw - (face + Math.PI))) > Math.PI / 2) player.yaw = face + Math.PI;
  } else {
    const p = floorNear(f.pos[0], f.pos[2]);
    if (!p) { banner("No room to drop down here."); return; }
    setFloor(g, p[0], p[1]);
  }
  g.anim = { from: before, to: g.free.pos.slice(), t0: performance.now(), dur: 280 };
  state.movedDist += 0.6; state.jumpedTick = true;
  banner(attached() ? `You jumped ${KIND_NAMES[g.free.kind]}. WASD crawls to the next spot, R/F climbs, Space drops down.` : "You dropped to the floor.");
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
}
function livePaint() {
  if (state.role !== "hide" || !(state.phase === "play" || state.phase === "head")) return;
  if (state.brain === "cont" && state.cg) { contPaintPerson(); return; }      // v5: the rules hold strokes to one every 0.5 s
  const now = performance.now();
  if (now - state.lastPaint < 800) return;
  state.lastPaint = now;
  const g = state.game, fromCamera = state.move === "free" && state.cam !== "eyes";
  const o = fromCamera ? dir8(player.yaw + Math.PI) : g.towardSeeker();
  g.paintBody(o);
  state.bodyDir = o;
  updateBodies();
  banner(`You repainted your body to match the room as seen from ${fromCamera ? "your camera" : "the AI seeker"}.`);
}

// ------------------------------------------------------------------ the map
const map = $("map"), mctx = map.getContext("2d");
let mapT = null;
function mapTransform(w) {
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (let c = 0; c < w.N; c++) { x0 = Math.min(x0, w.cellX(c)); x1 = Math.max(x1, w.cellX(c)); z0 = Math.min(z0, w.cellZ(c)); z1 = Math.max(z1, w.cellZ(c)); }
  const span = Math.max(x1 - x0, z1 - z0) + 1.2, sc = map.width / span;
  return { sc, ox: (map.width - (x1 - x0) * sc) / 2 - x0 * sc, oz: (map.height - (z1 - z0) * sc) / 2 - z0 * sc };
}
const mx = (x) => x * mapT.sc + mapT.ox, mz = (z) => z * mapT.sc + mapT.oz;

function drawMap() {
  const g = state.game, w = g.w, hide = state.role === "hide", over = state.phase === "over";
  mapT = mapTransform(w);
  const half = 0.25 * mapT.sc;
  mctx.clearRect(0, 0, map.width, map.height);
  for (let c = 0; c < w.N; c++) {
    mctx.fillStyle = w.open[c] ? (g.visited[c] && !hide ? "#3a3e66" : "#262a42") : "#3b2c35";
    mctx.fillRect(mx(w.cellX(c)) - half, mz(w.cellZ(c)) - half, 2 * half, 2 * half);
  }
  // walls: an open cell with no step toward its neighbour
  mctx.strokeStyle = "#dfd5ff"; mctx.lineWidth = 2;
  mctx.beginPath();
  for (let c = 0; c < w.N; c++) {
    if (!w.open[c]) continue;
    for (const k of [0, 2, 4, 6]) {
      const n = w.nb[c * NH + k];
      if (n >= 0 && (!w.open[n] || w.fwd[c * NH + k] === n)) continue;
      const dx = Math.round(Math.cos(w.yaw[k])), dz = Math.round(Math.sin(w.yaw[k]));
      const ex = w.cellX(c) + dx * 0.25, ez = w.cellZ(c) + dz * 0.25;
      mctx.moveTo(mx(ex - dz * 0.25), mz(ez - dx * 0.25)); mctx.lineTo(mx(ex + dz * 0.25), mz(ez + dx * 0.25));
    }
  }
  mctx.stroke();
  // paint (you see the sheets when hiding, and everyone's at the end)
  if (hide || over) for (const h of state.games) h.strokes?.forEach((st) => {
    if (st.alive !== undefined && st.alive <= RULES.solid_share * st.splats.xyz.length / 3) return;
    const n = [Math.cos(w.yaw[st.o]), Math.sin(w.yaw[st.o])], c = strokeCentre(w, st.cell, st.o);
    mctx.strokeStyle = st.mode === LOUD ? "#ff5a2d" : "#7fd0a8"; mctx.lineWidth = 4;
    mctx.beginPath(); mctx.moveTo(mx(c[0] - n[1] * 0.31), mz(c[1] + n[0] * 0.31)); mctx.lineTo(mx(c[0] + n[1] * 0.31), mz(c[1] - n[0] * 0.31)); mctx.stroke();
  });
  // hiding spots during setup
  if (state.phase === "setup") {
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
      mctx.strokeStyle = "#8f8ca3"; mctx.lineWidth = 3; mctx.beginPath();
      mctx.moveTo(x - 6, z - 6); mctx.lineTo(x + 6, z + 6); mctx.moveTo(x + 6, z - 6); mctx.lineTo(x - 6, z + 6); mctx.stroke();
      return;
    }
    mctx.fillStyle = h.found ? "#6e6b82" : you ? "#ffffff" : "#ffd2a8"; mctx.strokeStyle = "#ff5a2d"; mctx.lineWidth = 3;
    mctx.beginPath(); mctx.arc(x, z, you ? 8 : 6.5, 0, 7); mctx.fill(); mctx.stroke();
  });
  // decoys: dashed rings (a cross once shot)
  if (state.brain === "cont") (state.decoyGames || []).forEach((d) => {
    if (!d || !(hide || over || d.found)) return;
    const x = mx(d.free.pos[0]), z = mz(d.free.pos[2]);
    mctx.strokeStyle = d.found ? "#8f8ca3" : "#ffd2a8"; mctx.lineWidth = 2;
    if (d.found) { mctx.beginPath(); mctx.moveTo(x - 4, z - 4); mctx.lineTo(x + 4, z + 4); mctx.moveTo(x + 4, z - 4); mctx.lineTo(x - 4, z + 4); mctx.stroke(); }
    else { mctx.setLineDash([3, 3]); mctx.beginPath(); mctx.arc(x, z, 6.5, 0, 7); mctx.stroke(); mctx.setLineDash([]); }
  });
  // after a free-roam round: the seeker's path, and a line for every moment it looked straight at you and missed you
  if (over && state.brain === "cont" && state.trail?.length > 1) {
    mctx.strokeStyle = "rgba(182,197,255,0.55)"; mctx.lineWidth = 2; mctx.setLineDash([4, 4]);
    mctx.beginPath(); state.trail.forEach(([x, z], i) => (i ? mctx.lineTo(mx(x), mz(z)) : mctx.moveTo(mx(x), mz(z)))); mctx.stroke(); mctx.setLineDash([]);
    mctx.strokeStyle = "rgba(255,214,90,0.75)"; mctx.lineWidth = 1.5;
    for (const [sx, sz, hx, hz] of state.overlookLines || []) { mctx.beginPath(); mctx.moveTo(mx(sx), mz(sz)); mctx.lineTo(mx(hx), mz(hz)); mctx.stroke(); }
  }
  // the seeker
  if (state.phase !== "setup") {
    const fp = state.move === "free" && !hide, cs = state.brain === "cont" && state.cg && hide ? state.cg : null;
    const x = mx(cs ? cs.sx : fp ? player.x : w.cellX(g.cell)), z = mz(cs ? cs.sz : fp ? player.z : w.cellZ(g.cell)), yaw = cs ? cs.syaw : fp ? player.yaw : w.yaw[g.heading];
    mctx.fillStyle = hide ? "rgba(182,197,255,0.16)" : "rgba(255,255,255,0.10)";
    mctx.beginPath(); mctx.moveTo(x, z); mctx.arc(x, z, 4 * mapT.sc, yaw - Math.PI / 4, yaw + Math.PI / 4); mctx.closePath(); mctx.fill();
    mctx.fillStyle = hide ? "#b6c5ff" : "#ffffff";
    mctx.beginPath(); mctx.arc(x, z, 7, 0, 7); mctx.fill();
    mctx.strokeStyle = mctx.fillStyle; mctx.lineWidth = 3; mctx.beginPath(); mctx.moveTo(x, z); mctx.lineTo(x + Math.cos(yaw) * 16, z + Math.sin(yaw) * 16); mctx.stroke();
  }
  // the entrance
  mctx.fillStyle = "#c1bed1"; mctx.font = "600 20px 'Spline Sans', sans-serif";
  if (state.phase === "setup") mctx.fillText("start", mx(w.cellX(w.start)) - 20, mz(w.cellZ(w.start)) + 26);
}

function drawLegend() {
  const items = state.phase === "setup" ? KIND_NAMES.map((n, k) => [KIND_COL[k], n]) :
    state.role === "hide" ? [["#ffffff", "you"], ["#ffd2a8", "AI teammates"], ["#b6c5ff", "AI seeker"]].concat(state.brain === "cont" ? [["transparent", "dashed ring: decoy"]] : [["#7fd0a8", "blend sheet"], ["#ff5a2d", "loud sheet"]])
      : [["#ffffff", "you"], ["#8f8ca3", "caught"], ["#3a3e66", "where you have been"]];
  $("legend").innerHTML = items.map(([c, n]) => `<span><i style="background:${c}"></i>${n}</span>`).join("");
}

// ------------------------------------------------------------------ HUD and messages
const DIRS = ["ahead", "ahead and to the right", "to your right", "behind you on the right", "behind you", "behind you on the left", "to your left", "ahead and to the left"];
function hud() {
  const g = state.game;
  if (!g) return;
  const n = state.games.length, caught = state.games.filter((h) => h.found).length;
  const burned = state.games.reduce((a, h) => a + h.destroyed, 0);
  const cont = state.brain === "cont" && state.cg;
  const secs = cont ? Math.max(0, Math.ceil((CC.T_MAX - state.cg.t) * CC.DT))
    : state.move === "free" ? Math.max(0, Math.ceil(((RULES.max_steps - g.t) * state.tickMs) / 1000)) : null;
  const items = [secs !== null ? [secs, "seconds", secs <= 10] : [RULES.max_steps - g.t, "steps left", RULES.max_steps - g.t <= 20]];
  if (cont && state.role === "hide" && state.phase === "head") {
    const head = Math.max(0, Math.ceil((CC.HEAD - state.cg.t) * CC.DT));
    items[0] = [head, "head start", head <= 5];
  }
  items.push(state.role === "seek" ? [`${caught}/${n}`, "caught", false] : [`${n - caught}/${n}`, "hiders left", false]);
  if (cont) {
    const c = state.cg;
    items.push([`${c.ammo}/${CC.STRIKES}`, "misses left", c.ammo <= 1]);
    if (state.role === "hide" && c.alive[0]) {
      const fit = c.fit(0);
      items.push([fit < 1 ? `−${Math.round((1 - fit) * 100)}%` : "none", "pose blend here", false]);
      items.push([c.scool[0] ? `${(c.scool[0] * CC.DT).toFixed(1)} s` : "ready", "pose change", false]);
      items.push([!c.dUsed[0] ? "ready" : c.dOn[0] ? "standing" : "shot", "decoy", false]);
    }
  } else {
    const ammo = RULES.ammo - g.shots;
    items.push([`${ammo}/${RULES.ammo}`, "pellets", ammo <= 2]);
    items.push([burned, "paint burned", false]);
  }
  $("hud").innerHTML = items.map(([v, l, hot]) => `<div class="stat"><b${hot ? ' class="hot"' : ""}>${v}</b><span>${l}</span></div>`).join("");
  renderKit();
}
let noiseTimer = null;
function showNoise(h) {
  const el = $("noise");
  el.firstElementChild.style.transform = `rotate(${h[0] * 45}deg)`;
  el.classList.add("on"); clearTimeout(noiseTimer); noiseTimer = setTimeout(() => el.classList.remove("on"), 700);
}
let bannerTimer = 0;
const banner = (t) => {
  const b = $("banner"); b.textContent = t; b.classList.remove("faded"); clearTimeout(bannerTimer);
  if (t) bannerTimer = setTimeout(() => { if (state.phase === "head" || state.phase === "play") b.classList.add("faded"); }, 7000);
};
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

const K = (...ks) => ks.map((k) => `<kbd>${k}</kbd>`).join("");
function keyHelp() {
  const cont = state.brain === "cont", line = (keys, text) => `<span>${keys} ${text}</span>`;
  if (state.role === "seek") return [
    line(K("W", "A", "S", "D"), "move, mouse looks (click to lock it, Esc frees it)"),
    line(K("Shift"), "run"),
    line(K("Click") + K("Space"), "shoot, from within 3 m"),
    cont ? line("", `A hit is free. Each miss costs one of ${CC.STRIKES} strikes, and a decoy counts as a miss.`) : line("", `${RULES.ammo} pellets.`),
  ].join("");
  return [
    line(K("W", "A", "S", "D"), "move, mouse looks around"),
    line(K("Shift"), "run"),
    line(K("Space"), "jump onto the nearest wall or furniture" + (cont ? "; on a wall " + K("R") + K("F") + " climb" : "")),
    cont ? line(K("1") + "&ndash;" + K("6"), "change pose") : line(K("P"), "repaint to match the room"),
    cont ? line(K("C") + K("E") + K("P"), "next body part, pick up the colour under the dot, paint") : "",
    cont ? line(K("Q"), "leave a decoy, once, after the head start") : "",
    cont ? line("", "Stand still and the camera can circle you to check your paint.") : "",
    line(K("M") + K("V"), "map, AI view"),
  ].join("");
}

function newRound() {
  stopTimers();
  if (document.pointerLockElement) document.exitPointerLock?.();
  const w = state.worlds[state.apt];
  state.shapes ??= makeShapes(state.agents.figure);
  clearBodies();
  $("over").hidden = true;
  $("start").hidden = true;
  document.body.classList.remove("big-map");
  const free = state.move === "free";
  $("where").textContent = `${state.version === "v1" ? "v1 · grid steps" : "v2 · free roam"} · you ${state.role}`;
  $("seekpad").hidden = state.role !== "seek" || free; $("hidepad").hidden = state.role !== "hide" || free;
  $("freehelp").hidden = !free; $("camtoggle2").hidden = state.role !== "hide";
  $("freekeys").innerHTML = keyHelp();
  $("touch").hidden = !free;
  $("tshoot").hidden = state.role !== "seek"; $("tjump").hidden = state.role !== "hide"; $("tpaint").hidden = state.role !== "hide";
  $("tshape").hidden = state.role !== "hide" || state.brain !== "cont";
  $("tdecoy").hidden = state.role !== "hide" || state.brain !== "cont";
  $("cross").hidden = state.role !== "seek" && !(free && state.brain === "cont");
  $("cross").classList.toggle("dot", state.role !== "seek");
  $("tshape").textContent = "Pose";
  state.cam = free && state.role === "hide" ? "behind" : "eyes";
  $("camtoggle2").textContent = "Camera: behind you";
  $("camtoggle").textContent = "Camera: AI's eyes";
  $("maptitle").textContent = state.role === "seek" ? "Map" : "Map: pick where to start";
  $("aititle").textContent = state.role === "seek" ? "Your view, as an AI seeker would see it" : "What the AI seeker sees";
  $("speedctl").hidden = state.brain === "cont";
  if (state.brain === "cont" && state.contWorlds[state.apt]) { contSetup(); return; }
  if (state.role === "seek") {
    state.games = pickPlans(state.nHiders).map((p) => aiHider(w, p));
    state.game = state.games[0];
    state.game.others = state.games.slice(1);
    startPlay();
  } else {
    state.phase = "setup";
    $("setupbox").hidden = false; $("sheetsetup").hidden = false; $("aiplan").hidden = false; $("setuptitle").textContent = "Pick your shape";
    const g = new Game(w, state.shapes[state.shape]);
    state.games = [g]; state.game = g;
    state.sheets.fill(NONE); state.farStrokes = []; state.bodyDir = null;
    let spot = 0;
    for (let s = 0; s < w.S; s++) if (w.spot_kind[s] === WALL_HIGH && w.spotDist[w.start * w.S + s] > 4) { spot = s; break; }
    g.reset(spot, []);
    renderSetup();
    banner("Pick a starting spot on the map, choose a shape, then paint sheets and your body if you like.");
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
  drawLegend(); drawMap(); renderCompass(); renderBodyCompass(); renderShapes();
  if (scene) { updateBodies(); refreshStrokes(); previewCamera(g.spot); seekerMarker.visible = false; }
  drawFallback();
  const w = g.w, s = g.spot;
  $("maptitle").textContent = `Map: you start ${KIND_NAMES[w.spot_kind[s]]}`;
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
function renderShapes() {
  if (state.brain === "cont") {
    const k = poseIdx();
    $("shapes").innerHTML = CSHAPES.map((s, i) => `<button type="button" data-shape="${s}" aria-pressed="${i === k}">${POSE_NAMES[i]}</button>`).join("");
    return;
  }
  $("shapes").innerHTML = SHAPES.map((s) => `<button type="button" data-shape="${s}" aria-pressed="${s === state.shape}">${SHAPE_NAMES[s]}</button>`).join("");
}

function startPlay() {
  const lead = state.game, w = lead.w;
  $("setupbox").hidden = true;
  if (state.role === "hide") {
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
  drawLegend(); hud(); drawMap(); drawFallback(); drawAI(null);
  placeCamera(true);
  if (freeCamActive()) freeCamera(1);
  startHead();
}

// the head start: hiders move while the seeker waits at the entrance with its eyes closed
function startHead() {
  const lead = state.game, w = lead.w, every = 500;
  state.phase = "head";
  drawLegend();
  $("maptitle").textContent = "Map";
  let left = RULES.head_start;
  const tell = () => countdown(String(Math.ceil((left * every) / 1000)), state.role === "seek" ? "Eyes closed. The hiders are hiding." : "Head start: hide before the seeker opens its eyes.");
  tell();
  banner(state.role === "seek" ? `${state.nHiders} AI hider${state.nHiders > 1 ? "s are" : " is"} hiding. They can be on walls, on furniture or under tables, and they repaint themselves when they move.` : "Head start! Move now: the AI seeker is waiting at the entrance with its eyes closed.");
  state.timer = setInterval(() => {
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
    drawMap();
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
  banner(state.role === "seek" ? `Go! Catch them with a shot from within 3 m. The shot sprays about 24 degrees either side of the crosshair. ${RULES.ammo} pellets.` : "The AI seeker is coming. Stay out of its sight, or repaint yourself.");
}

function afterStep(probs, instant = false) {
  const g = state.game;
  if (scene) { updateBodies(); if (g.lastShot?.burned || instant) refreshStrokes(); placeCamera(instant); if (g.lastShot && g.lastShot.hit !== "empty") shotBeam(); }
  drawFallback(); drawMap(); hud(); drawAI(probs);
  if (state.role === "seek") {

    if (g.lastShot) {
      const left = state.games.filter((h) => !h.found).length;
      banner(g.lastShot.hit === "hider" ? (left ? `Got one! ${left} still hiding.` : "Got them all!") : g.lastShot.hit === "paint" ? `You burned ${g.lastShot.burned} splats of paint.` : g.lastShot.hit === "empty" ? "Out of pellets." : "Missed.");
    }
  } else if (g.lastShot?.hit === "hider" && g.lastShot.game !== g) banner("The AI caught one of your teammates!");
}

function endRound() {
  stopTimers();
  state.phase = "over";
  countdown(null);
  if (document.pointerLockElement) document.exitPointerLock?.();
  const lead = state.game, n = state.games.length, caught = state.games.filter((h) => h.found).length;
  const when = state.brain === "cont" && state.cg ? `${Math.round(state.cg.t * CC.DT)} s` : state.move === "free" ? `${Math.round((lead.t * state.tickMs) / 1000)} s` : `${lead.t} steps`;
  const cont = state.brain === "cont" && state.cg, ammo = cont ? CC.STRIKES : RULES.ammo;
  const out = cont ? state.cg.ammo <= 0 : lead.shots >= ammo;
  if (state.role === "seek") banner(caught === n ? `You caught ${n > 1 ? `all ${n}` : "it"} after ${when}!` : `Round over: you caught ${caught} of ${n}. ${out ? (cont ? `You missed ${CC.STRIKES} times, so the hiders win. ` : "You ran out of pellets. ") : ""}The ones you missed are on the map now.`);
  else if (cont) banner(lead.found ? `The AI caught you after ${when}, ${KIND_NAMES[lead.hiderPos().kind]}. It caught ${caught} of ${n} hiders.`
    : `You survived! ${out ? `The AI missed ${CC.STRIKES} times and struck out. ` : ""}It caught ${caught} of ${n} hiders${state.overlookTicks ? ` and looked right past you for ${(state.overlookTicks * CC.DT).toFixed(1)} s` : ""}.`);
  else banner(lead.found ? `The AI caught you after ${when}, ${KIND_NAMES[lead.hiderPos().kind]}. It caught ${caught} of ${n} hiders.` : `You survived! The AI caught ${caught} of ${n} hiders and fired ${lead.shots} of ${ammo} pellets.`);
  showOver(caught, n, when, ammo);
  if (scene) { updateBodies(); refreshStrokes(); }
  drawMap(); drawLegend(); hud();
  if (scene && state.move === "grid") { seekerMarker.visible = true; state.cam = "above"; placeCamera(); }
}

function showOver(caught, n, when, ammo) {
  const lead = state.game, seek = state.role === "seek";
  const cont = state.brain === "cont" && state.cg;
  const shots = cont ? CC.STRIKES - state.cg.ammo : lead.shots;
  const win = seek ? caught === n : !lead.found;
  const t = $("overtitle");
  t.textContent = seek ? (win ? "You found them all" : caught ? `You found ${caught} of ${n}` : "They stayed hidden") : (win ? "You stayed hidden" : "The AI found you");
  t.className = win ? "win" : "lose";
  $("overkicker").textContent = `Round over · ${state.version === "v1" ? "v1 grid steps" : "v2 free roam"} · you ${state.role}`;
  $("overmsg").textContent = $("banner").textContent;
  const third = cont ? (seek ? [`${shots}/${ammo}`, "Misses"] : [`${(state.overlookTicks * CC.DT).toFixed(1)} s`, "Overlooked"]) : [`${shots}/${ammo}`, "Pellets"];
  if (cont && !seek && state.overlookTicks) $("overmsg").textContent += " The yellow lines on the map are the moments it looked right at you from within 4 m and missed you.";
  $("overstats").innerHTML = [[when, seek ? "Time" : win ? "Survived" : "Caught at"], [`${caught}/${n}`, "Caught"], third]
    .map(([v, l]) => `<div><dt>${v}</dt><dd>${l}</dd></div>`).join("");
  $("over").hidden = false;
}
$("again").addEventListener("click", () => newRound());
$("swap").addEventListener("click", () => { pressRole(state.role === "seek" ? "hide" : "seek"); newRound(); });
$("tomenu").addEventListener("click", () => $("newround").click());

// ------------------------------------------------------------------ the AI's turns
function moverMove(g) { return !g.found && g.hiderTurn() ? mlpAct(state.agents.mover, g.moverObservation()).action : 0; }

function humanSeek(action) {               // grid steps: one key is one step for everyone
  if (state.phase !== "play" || state.role !== "seek" || state.busy) return;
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
  if (state.phase !== "play") return;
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
  if (state.phase !== "play") return;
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
  if (state.phase !== "play" || state.role !== "seek" || state.move !== "free") return;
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
  else if (res.hit === "paint") { banner(`You burned ${res.burned} splats of paint.`); refreshStrokes(); }
  else banner(`Missed. ${RULES.ammo - lead.shots} pellets left.`);
  hud(); drawMap();
  if (!left) endRound();
  else if (lead.shots >= RULES.ammo) setTimeout(() => { if (state.phase === "play") endRound(); }, 1200);
}

function freeHideTick() {                  // free roam, you hide: the AI seeker's turn (it hears you move)
  if (state.phase !== "play") return;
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
    const res = await fetch("agents/cont.json?v=11");
    if (!res.ok) throw new Error(String(res.status));
    const doc = await res.json();
    state.contAgents = { label: doc.label, iteration: doc.iteration, seeker: loadNet(doc.nets.seeker), hider: loadNet(doc.nets.hider) };
  } catch (e) {
    state.contAgents = null;
  }
  document.querySelector('#versions [data-ver="v2"]').hidden = !state.contAgents;
  if (!state.contAgents) pressVersion("v1");
  agentLabel();
}
// shapes and the AI seeker modelled in Blender (blender/assets.py), sampled into splats
async function loadAssets3d() {
  try {
    const doc = await (await fetch("agents/assets3d.json")).json();
    const dec = (b) => { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Float32Array(u.buffer); };
    // assets face +x; game bodies face +z (smallBody), so turn them a quarter turn: (x, y, z) -> (-z, y, x)
    const R = [0, 0, -1, 0, 1, 0, 1, 0, 0];
    const turn = (xyz, cov) => {
      const n = xyz.length / 3, X = new Float32Array(3 * n), C = new Float32Array(9 * n);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < 3; j++) X[3 * i + j] = R[3 * j] * xyz[3 * i] + R[3 * j + 1] * xyz[3 * i + 1] + R[3 * j + 2] * xyz[3 * i + 2];
        for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) {
          let v = 0;
          for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += R[3 * p + k] * cov[9 * i + 3 * k + l] * R[3 * q + l];
          C[9 * i + 3 * p + q] = v;
        }
      }
      return [X, C];
    };
    state.shapes3d = {};
    for (const [name, s] of Object.entries(doc.shapes)) {
      const [xyz, cov] = turn(dec(s.xyz), dec(s.cov));
      state.shapes3d[name] = { xyz, cov, rgb: new Float32Array(xyz.length).fill(0.92), height: name === "figure" ? 1.72 : s.height, name: name + "3d" };
    }
    const sk = doc.seeker, sx = dec(sk.xyz), sc = dec(sk.cov), sr = dec(sk.rgb), list = [];
    for (let i = 0; i < sk.n; i++) list.push({ x: sx[3 * i], y: sx[3 * i + 1], z: sx[3 * i + 2], cov: sc.subarray(9 * i, 9 * i + 9), r: sr[3 * i], g: sr[3 * i + 1], b: sr[3 * i + 2], a: 0.99 });
    state.seekerSplats = list;
    if (scene && seekerMarker && Spark) {
      const m = splatMesh(list);
      for (const ch of seekerMarker.children.slice(0, 2)) ch.visible = false;     // the old head and cone
      seekerMarker.add(m);
    }
  } catch (e) {
    console.warn("no Blender assets", e);
  }
  try {
    if (THREE && Spark) state.bodyKit = bodyKit(await (await fetch("agents/body.json?v=6")).json(), { THREE, Spark, covToSplat });
  } catch (e) {
    console.warn("no posed body, falling back to the flat figure", e);
  }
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
  c.hx[0] = f.pos[0]; c.hy[0] = f.pos[1]; c.hz[0] = f.pos[2]; c.squash[0] = f.squash; c.spot[0] = -1;
  // your body turns the way you look only while you move: standing still, the camera can circle you to check your paint
  if (state.personYaw == null || state.movedDist > 0.001) state.personYaw = player.yaw;
  if (!Number.isNaN(f.face) && f.kind !== FLOOR_KIND) state.personYaw = f.face;   // on a wall or furniture: the spot's facing
  c.hyaw[0] = state.personYaw;
  c.kindOverride[0] = f.kind;
}
function paintVisual(g, h) {               // recolour the body splats with the room behind them, as seen from the paint viewpoint
  if (state.brain === "cont" && state.cg && state.cg.body[h] && Array.isArray(state.cg.body[h][0])) {   // v5: the flat view shows the paint's average
    const avg = [0, 1, 2].map((j) => state.cg.body[h].flat().reduce((a, col) => a + col[j], 0) / 8);
    for (let i = 0; i < g.nBody; i++) g.splats.rgb.set(avg, 3 * i);
    g.baseRgb = g.splats.rgb.slice(0, 3 * g.nBody);
    return;
  }
  const c = state.cg, cw = c.w, cen = c.centre(h), yaw = c.paintDir[h];
  const vp = [cen[0] + CC.PAINT_FROM * Math.cos(yaw), cw.floor + CC.EYE, cen[2] + CC.PAINT_FROM * Math.sin(yaw)];
  const p = g.hiderPos(), toward = [vp[0], vp[2]], { xyz } = smallBody(g.fig, p.pos, p.face, p.squash, toward);
  for (let i = 0; i < g.nBody; i++) g.splats.rgb.set(cw.behind(vp, [xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]]), 3 * i);
  g.baseRgb = g.splats.rgb.slice(0, 3 * g.nBody);
  // the paint only lines up with the room at the angle it was painted, so the body keeps that angle
  g.faceLock = { at: p.pos.slice(), floor: Number.isNaN(p.face), yaw: Number.isNaN(p.face) ? Math.atan2(toward[1] - p.pos[2], toward[0] - p.pos[0]) : p.face };
}
// v3: a new shape keeps its paint; a fresh coat or a new shape shimmers for a second (the AI seeker can notice it)
function contReshape(g, h) {
  const c = state.cg;
  g.fig = contFig(c.shape[h]);
  if (state.bodyKit) return;                 // the posed body takes its pose and paint from the rules every frame
  if (c.painted[h]) paintVisual(g, h);
  else { g.splats.rgb.fill(0.92, 0, 3 * g.nBody); g.baseRgb = g.splats.rgb.slice(0, 3 * g.nBody); }
}
function shimmer(g, h) {
  const c = state.cg, f = c.flash[h], n = 3 * g.nBody;
  if (!g.baseRgb || g.baseRgb.length !== n) g.baseRgb = g.splats.rgb.slice(0, n);
  if (f > 0 && c.alive[h]) {
    const p = (0.5 * f) / CC.FLASH;
    for (let i = 0; i < g.nBody; i++) {
      const lit = Math.random() < p;
      for (let j = 0; j < 3; j++) g.splats.rgb[3 * i + j] = lit ? 1.0 : g.baseRgb[3 * i + j];
    }
    g.shimmering = true;
  } else if (g.shimmering) { g.splats.rgb.set(g.baseRgb); g.shimmering = false; }
}
function contShapes() { return state.shapes3d || state.shapes; }
function contGames() {
  const w = state.worlds[state.apt], c = state.cg;
  state.shapes ??= makeShapes(state.agents.figure);
  state.games = [];
  for (let h = 0; h < state.nHiders; h++) {
    const g = new Game(w, contFig(c.shape[h]));
    g.reset(0, []); g.livePaint = false;
    g.splats.rgb.fill(0.92, 0, 3 * g.nBody); g.baseRgb = g.splats.rgb.slice(0, 3 * g.nBody);
    syncAI(g, h);
    state.games.push(g);
  }
  state.game = state.games[0]; state.game.others = state.games.slice(1);
  state.decoyGames = [null, null, null];
  if (state.role === "hide") setFloor(state.game, c.hx[0], c.hz[0]);
}
function contSetup() {
  state.cg = new ContGame(state.contWorlds[state.apt], state.nHiders);
  if (state.role === "seek") { startContRound(); return; }
  state.phase = "setup";
  state.cg.shape[0] = poseIdx();
  contGames();
  $("setupbox").hidden = false; $("sheetsetup").hidden = true; $("aiplan").hidden = true;
  $("setuptitle").textContent = "Pick your starting pose";
  renderShapes();
  clearBodies();
  if (scene) { updateBodies(); refreshStrokes(); seekerMarker.visible = false; }
  const c = state.cg;
  player.yaw = c.hyaw[0]; player.pitch = -0.25;
  Object.assign(camGoal, { x: c.sx - 1.6 * Math.cos(player.yaw), y: EYE + 0.4, z: c.sz - 1.6 * Math.sin(player.yaw), yaw: player.yaw, pitch: -0.35 });
  drawLegend(); drawMap(); hud(); drawContAI();
  $("maptitle").textContent = "Map";
  banner(`Pick a pose to start in, then start the round. Everyone begins at the entrance; you get ${Math.round(CC.HEAD * CC.DT)} seconds to hide and paint.`);
}
function contPreviewBody() {
  const c = state.cg;
  c.shape[0] = poseIdx();
  state.games[0].fig = contFig(poseIdx());
  clearBodies();
  if (scene) updateBodies();
}
function startContRound() {
  const c = state.cg;
  state.overlookTicks = 0; state.jumpedTick = false; state.trail = []; state.overlookLines = [];
  if (state.role === "hide") c.shape[0] = poseIdx();
  contGames();
  $("setupbox").hidden = true;
  if (state.role === "seek") {
    const ring = openRing(c.sx, c.sz);
    Object.assign(player, { x: c.sx, z: c.sz, yaw: ring ? mostOpen(ring) : c.syaw, pitch: 0 });
  }
  else { player.yaw = c.hyaw[0]; player.pitch = -0.25; }
  state.cam = state.role === "hide" ? "behind" : "eyes";
  state.personYaw = null; state.strokes = 0; state.picking = false;
  state.movedDist = 0; state.lastShot = 0; state.phase = "head";
  clearBodies();
  if (scene) { updateBodies(); refreshStrokes(); }
  drawLegend(); hud(); drawMap(); drawContAI();
  placeCamera(true);
  if (freeCamActive()) freeCamera(1);
  const headSecs = Math.round(CC.HEAD * CC.DT);
  countdown(state.role === "seek" ? String(headSecs) : null, "Eyes closed. The hiders are hiding and painting.");
  banner(state.role === "seek" ? `${state.nHiders} AI hider${state.nHiders > 1 ? "s are" : " is"} running off to hide. They bend into poses and paint themselves, part by part, to match the room.`
    : `You have ${headSecs} seconds before the seeker opens its eyes. Find a spot, pick a pose, then paint each body part, front and back, to match what is behind it.`);
  stopTimers();
  state.timer = setInterval(contTick, CC.DT * 1000);
}

function contTick() {
  const c = state.cg, lead = state.game, seek = state.role === "seek", A = state.contAgents;
  if (!c || !(state.phase === "head" || state.phase === "play")) return;
  if (seek) {
    c.sspeed = Math.min(CC.SEEK_SPEED, Math.hypot(player.x - c.sx, player.z - c.sz) / CC.DT);
    c.sx = player.x; c.sz = player.z; c.syaw = player.yaw;
    lead.visited[state.worlds[state.apt].nearestOpen(player.x, player.z)] = 1;
  } else {
    syncPerson();
    c.hspeed[0] = state.movedDist / CC.DT; c.noisy[0] = c.alive[0] && (state.movedDist > CC.NOISY_SPEED * CC.DT || state.jumpedTick); state.movedDist = 0;
    c.hturn[0] = 0;                       // your body does not turn with the camera
    c.jumped[0] = state.jumpedTick; state.jumpedTick = false;
  }
  const o = c.obs();
  const hCont = [null, null, null], hDisc = [0, 0, 0];
  for (let h = 0; h < CC.MAX_H; h++) {
    if (!c.active[h] || !c.alive[h] || (!seek && h === 0)) continue;
    const a = netAct(A.hider, o.hide[h], { noise: 0.5 });
    hCont[h] = a.cont.map((v, i) => (i >= 3 ? a.mean[i] : v)); hDisc[h] = a.button;   // paint with its best-guess colour (moves keep half the noise); the rules hold paint to once every 0.5 s
  }
  let sAct = null;
  if (!seek) sAct = netAct(A.seeker, o.seek, { noise: 0.5 });
  const before = state.games.map((g) => hiderNow(g).slice());
  const info = c.step(sAct ? sAct.cont : null, sAct ? sAct.button : 0, hCont, hDisc);
  state.games.forEach((g, h) => {
    if (!seek && h === 0) { g.found = !c.alive[0]; return; }
    syncAI(g, h);
    animate(g, before[h], CC.DT * 1000 * 0.95);
    if (info.shifted.includes(h)) contReshape(g, h);
    else if (info.painted.includes(h)) paintVisual(g, h);
  });
  state.games.forEach((g, h) => shimmer(g, h));
  for (const h of info.decoyed) if (seek || h !== 0) makeDecoy(h);
  for (const h of info.decoyShot) if (state.decoyGames[h]) state.decoyGames[h].found = true;
  if (!seek && info.overlooked.includes(0)) { state.overlookTicks += 1; state.overlookLines.push([c.sx, c.sz, c.hx[0], c.hz[0]]); }
  if (c.t >= CC.HEAD) state.trail.push([c.sx, c.sz]);
  lead.t = c.t; lead.shots = CC.STRIKES - c.ammo;
  state.contSense = { seek: o.seek, act: sAct };
  if (info.shot) shotBeam({ x: c.sx, z: c.sz, yaw: c.syaw });
  if (!seek && info.caught.length) banner(info.caught.includes(0) ? "The AI caught you!" : "The AI caught one of your teammates!");
  else if (!seek && info.decoyShot.length) banner(`The AI seeker shot ${info.decoyShot.includes(0) ? "your" : "a teammate's"} decoy. That cost it a strike${c.ammo > 0 ? `; it can miss ${c.ammo} more time${c.ammo > 1 ? "s" : ""}` : " and it struck out"}.`);
  else if (!seek && info.decoyed.some((h) => h !== 0)) banner("One of your AI teammates left a decoy (the dashed ring on the map).");
  else if (!seek && info.shot) banner(c.ammo > 0 ? `The AI seeker fired and missed. It can miss ${c.ammo} more time${c.ammo > 1 ? "s" : ""}.` : "The AI seeker missed again and struck out.");
  if (state.phase === "head") {
    if (c.t >= CC.HEAD) {
      state.phase = "play"; countdown(null);
      banner(seek ? `Go! Catch them with a shot from within 3 m. The shot sprays about 24 degrees either side of the crosshair. Hits are free; ${CC.STRIKES} misses and you lose.`
        : "The AI seeker is moving. Stay out of its sight, hold still, and touch up your paint where it shows.");
    } else if (seek) countdown(String(Math.ceil((CC.HEAD - c.t) * CC.DT)), "Eyes closed. The hiders are hiding and painting.");
  }
  if (scene) { updateBodies(); placeCamera(); }
  hud(); drawMap(); drawContAI();
  if (info.done || (!seek && !c.alive[0])) endRound();
}

function contShoot() {
  const c = state.cg, lead = state.game;
  if (c.ammo <= 0) { banner(`You missed ${CC.STRIKES} times.`); return; }
  c.sx = player.x; c.sz = player.z; c.syaw = player.yaw;
  const k = c.shoot();
  lead.shots = CC.STRIKES - c.ammo;
  shotBeam({ x: player.x, z: player.z, yaw: player.yaw });
  if (k >= 0) state.games[k].found = true;
  const popped = k < 0 && c.lastDecoy >= 0 && state.decoyGames[c.lastDecoy];
  if (popped) popped.found = true;
  const left = state.games.filter((h) => !h.found).length;
  banner(k >= 0 ? (left ? `Got one! ${left} still hiding.` : "Got them all!") : popped ? `That was a decoy! It cost you a strike${c.ammo > 0 ? `; you can miss ${c.ammo} more time${c.ammo > 1 ? "s" : ""}` : ", and that was your last one"}.` : c.ammo > 0 ? `Missed. You can miss ${c.ammo} more time${c.ammo > 1 ? "s" : ""}.` : `That was miss number ${CC.STRIKES}. The hiders win.`);
  if (scene) updateBodies();
  hud(); drawMap();
  if (!left) endRound();
  else if (c.ammo <= 0) setTimeout(() => { if (state.phase === "play") endRound(); }, 1200);
}

function contPaintPerson() {             // P (or Paint): brush the chosen half of one body part with the brush colour
  const c = state.cg;
  if (!c || !c.alive[0]) return;
  syncPerson();
  const [k, side] = state.half;
  if (!c.stroke(0, k, side, state.brush)) return;          // the last stroke is still wet (half a second)
  for (let h = 0; h < CC.MAX_H; h++) c.allEyes(h);
  state.strokes = (state.strokes || 0) + 1;
  if (scene) updateBodies();
  hud();
  if (state.strokes === 1) banner("Fresh paint shimmers for half a second, and the seeker notices shimmer. Paint before it can see you.");
}
function contDecoy() {                    // Q (or the Decoy button): leave a frozen copy of yourself here, once a round
  const c = state.cg;
  if (!c || state.role !== "hide" || !(state.phase === "play" || state.phase === "head") || !c.alive[0]) return;
  syncPerson();
  if (!c.placeDecoy(0)) { banner(c.dUsed[0] ? "You already left your decoy this round." : "Decoys work once the hunt starts, after the head start."); return; }
  makeDecoy(0);
  if (scene) updateBodies();
  hud(); drawMap();
  banner("You left a decoy. To the AI seeker it looks exactly like you; a shot at it costs the seeker a strike. Now sneak away.");
}
function contShift(k) {                   // keys 1 to 6 (or the Pose button): bend into another pose
  const c = state.cg, g = state.game;
  if (!c || state.role !== "hide" || !(state.phase === "play" || state.phase === "head") || !c.alive[0]) return;
  if (k === c.shape[0]) return;
  if (!c.shift(0, k)) { banner(`You can change pose again in ${(c.scool[0] * CC.DT).toFixed(1)} s.`); return; }
  state.shape = CSHAPES[k];
  contReshape(g, 0); shimmer(g, 0);
  if (scene) updateBodies();
  hud();
  banner(`${POSE_NAMES[k]}. ${POSE_TIPS[k]}`);
}

// ------------------------------------------------------------------ v5 paint kit
// Pick a body part and a side (front or back), pick a colour (from the room with the eyedropper, or mix one), paint.
// Nothing matches itself: the match numbers only say how close each half is to the room a seeker would see behind it.
const PART_LABELS = ["Head", "Torso", "Arms", "Legs"];
const FRONT_EYES = [7, 0, 1], BACK_EYES = [3, 4, 5];       // the rules' 8 eyes around a body; eye 0 looks at its face
state.half = [1, 0]; state.brush = [0.92, 0.92, 0.92]; state.picking = false;
const toHex = (c) => "#" + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
function kitOn() {
  return state.brain === "cont" && state.role === "hide" && state.move === "free" && !!state.cg && state.cg.alive[0] && (state.phase === "head" || state.phase === "play");
}
function halfMatch(c, k, side) {         // 0..1, the rules' own measure: 1 minus the colour gap (in 0.3 steps) to the room behind
  const bg = c.allEyes(0)[k], col = c.body[0][k][side];
  let m = 0;
  for (const j of side === 0 ? FRONT_EYES : BACK_EYES) m += Math.min(1, (Math.abs(bg[j][0] - col[0]) + Math.abs(bg[j][1] - col[1]) + Math.abs(bg[j][2] - col[2])) / 3 / 0.3);
  return 1 - m / 3;
}
function buildKit() {
  $("kitposes").innerHTML = CSHAPES.map((s, i) => `<button type="button" data-pose="${i}" title="${POSE_TIPS[i]}"><kbd>${i + 1}</kbd>${POSE_NAMES[i]}</button>`).join("");
  $("kitparts").innerHTML = PART_LABELS.map((name, k) => `<div class="part"><span>${name}</span>` +
    [0, 1].map((sd) => `<button type="button" class="sw" data-k="${k}" data-s="${sd}" aria-label="${name}, ${HALF_NAMES[sd]}"><b></b></button>`).join("") + "</div>").join("");
}
function renderKit() {
  const on = kitOn();
  $("kit").hidden = !on;
  document.body.classList.toggle("kit-on", on);
  if (!on) { document.body.classList.remove("kit-open"); state.picking = false; return; }
  const c = state.cg, pose = c.shape[0], flat = CSHAPES[pose] === "flat", [hk, hs] = state.half;
  for (const b of $("kitposes").children) {
    b.setAttribute("aria-pressed", +b.dataset.pose === pose);
    b.classList.toggle("cool", c.scool[0] > 0 && +b.dataset.pose !== pose);
  }
  let front = 0, back = 0;
  for (const b of $("kitparts").querySelectorAll(".sw")) {
    const k = +b.dataset.k, sd = +b.dataset.s, col = c.body[0][k][sd], m = halfMatch(c, k, sd), off = flat && sd === 0;
    if (sd === 0) front += m * PATCH_W[k]; else back += m * PATCH_W[k];
    b.style.background = toHex(col);
    b.style.color = lum(col) > 0.55 ? "#181b2a" : "#f6f3eb";
    b.firstElementChild.textContent = off ? "face down" : `${Math.round(m * 100)}%`;
    b.classList.toggle("off", off);
    b.setAttribute("aria-pressed", k === hk && sd === hs);
  }
  const W = PATCH_W.reduce((a, v) => a + v, 0);
  $("kitnote").textContent = flat ? `back ${Math.round((back / W) * 100)}% match` : `front ${Math.round((front / W) * 100)}% · back ${Math.round((back / W) * 100)}% match`;
  $("brushchip").style.background = toHex(state.brush);
  if (document.activeElement !== $("mix")) $("mix").value = toHex(state.brush);
  $("kithalf").textContent = `${PART_LABELS[hk].toLowerCase()} ${HALF_NAMES[hs]}`;
  $("pick").setAttribute("aria-pressed", state.picking);
  const aim = aimColour();
  if (aim) $("aimchip").style.background = toHex(aim);
}
function nextHalf(step) {
  const i = (((state.half[0] * 2 + state.half[1] + step) % 8) + 8) % 8;
  state.half = [i >> 1, i & 1];
  renderKit();
}
function rayColour(o, d) {               // the room's colour where a ray from o along d first hits something (the rules' 10 cm cubes)
  const c = state.cg;
  return c ? c.w.behind([o.x - d.x * 0.1, o.y - d.y * 0.1, o.z - d.z * 0.1], [o.x, o.y, o.z], 12) : null;
}
function aimColour() {                   // what the eyedropper would pick at the dot in the middle of the view
  if (!camera || !THREE) return null;
  const d = new THREE.Vector3(); camera.getWorldDirection(d);
  return rayColour(camera.position, d);
}
function pickAt(nx, ny) {                // nx, ny: -1..1 across the view
  if (!camera || !THREE) return;
  const rc = new THREE.Raycaster(); rc.setFromCamera(new THREE.Vector2(nx, ny), camera);
  const col = rayColour(rc.ray.origin, rc.ray.direction);
  if (!col) return;
  state.brush = col; state.picking = false;
  renderKit();
  $("brushchip").classList.remove("pop"); void $("brushchip").offsetWidth; $("brushchip").classList.add("pop");
}
function pickAtClient(x, y) {
  const r = $("view").getBoundingClientRect();
  pickAt(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
}
function pickKey() {                     // E: with the mouse held by the view, pick at the dot; otherwise wait for a click
  if (!kitOn()) return;
  if (document.pointerLockElement === stage) { pickAt(0, 0); return; }
  state.picking = !state.picking;
  if (state.picking) {
    banner(matchMedia("(pointer: coarse)").matches ? "Tap the room where you want the colour from." : "Click the room where you want the colour from.");
    document.body.classList.remove("kit-open");
  }
  renderKit();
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
  if (o && hints && o.length > 87) {
    // "something changed": movement, turning, jumps or shimmer it noticed (yellow rims)
    for (let b = 0; b < CC.N_BINS; b++) {
      const v = o[79 + b];
      if (v < 0.02) continue;
      const a0 = -Math.PI / 2 - CC.FOV + (b * 2 * CC.FOV) / CC.N_BINS, a1 = a0 + (2 * CC.FOV) / CC.N_BINS;
      ctx.strokeStyle = `rgba(255,214,90,${0.35 + 0.65 * Math.min(1, v)})`; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(cx, cy, 4.1 * sc, a0, a1); ctx.stroke();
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
  $("probs").innerHTML = act ? `<div>shoot ${(act.probs[1] * 100).toFixed(0)}%<span class="bar"><i style="width:${act.probs[1] * 100}%"></i></span></div>` +
    `<div>forward ${act.mean[0].toFixed(2)}</div><div>sideways ${act.mean[1].toFixed(2)}</div><div>turn ${act.mean[2].toFixed(2)}</div>` : "";
  $("aicaption").textContent = !hints ? "While you seek, this only shows the walls around you, the way the AI seeker feels them with 16 rays. Where hiders stand out appears here when the round ends." : "No pictures here. The free-moving seeker feels the walls with 16 rays (blue lines), notices a hider by how much it stands out from the room behind it (orange slices: brighter means easier to see), notices anything that moves or shimmers (yellow rim), and hears footsteps within 4 m (green).";
}

// ------------------------------------------------------------------ input
const KEYMOVE = { w: 7, e: 8, d: 1, c: 2, x: 3, z: 4, a: 5, q: 6, s: 0, r: 9, f: 10 };   // grid hider moves: 1 + direction
const GAME_KEYS = ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " ", "shift", "r", "f", "p"];
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase(), live = state.phase === "play" || state.phase === "head";
  if (state.phase !== "start" && !e.repeat && (k === "m" || k === "v")) { (k === "m" ? toggleMap : toggleAI)(); return; }
  if (state.move === "free") {
    if (!live) return;
    if (GAME_KEYS.includes(k)) e.preventDefault();
    keys.add(k);
    if (e.repeat) return;
    if (state.role === "seek" && k === " ") freeShoot();
    if (state.role === "hide") {
      if (k === " ") jump();
      else if (k === "p") livePaint();
      else if (state.brain === "cont" && "123456".includes(k) && k.length === 1) contShift(+k - 1);
      else if (state.brain === "cont" && k === "q") contDecoy();
      else if (state.brain === "cont" && k === "e") pickKey();
      else if (state.brain === "cont" && k === "c") nextHalf(e.shiftKey ? -1 : 1);
      else if (attached() && ["w", "a", "s", "d", "arrowup", "arrowdown", "r", "f"].includes(k)) crawl(k);
    }
    return;
  }
  if (state.role === "seek" && state.phase === "play") {
    const a = { arrowup: FORWARD, w: FORWARD, arrowleft: LEFT, a: LEFT, arrowright: RIGHT, d: RIGHT, " ": SHOOT }[k];
    if (a !== undefined) { e.preventDefault(); humanSeek(a); }
  } else if (state.role === "hide" && live) {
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
let drag = null;
stage.addEventListener("mousedown", (e) => {
  if (state.move !== "free" || !(state.phase === "play" || state.phase === "head") || e.target.closest("button, input, label, .joy, .over, .box")) return;
  if (state.picking && e.button === 0) { if (document.pointerLockElement === stage) pickAt(0, 0); else pickAtClient(e.clientX, e.clientY); return; }
  if (document.pointerLockElement === stage) { if (state.role === "seek" && e.button === 0) freeShoot(); return; }
  drag = { x: e.clientX, y: e.clientY };
  try { const p = stage.requestPointerLock?.(); p?.catch?.(() => {}); } catch (err) { /* drag to look instead */ }
});
document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement === stage) lookBy(e.movementX, e.movementY);
  else if (drag) { lookBy(e.clientX - drag.x, e.clientY - drag.y); drag = { x: e.clientX, y: e.clientY }; }
});
document.addEventListener("mouseup", () => { drag = null; });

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
  if (e.pointerType !== "touch" || e.target.closest("button, input, label, .joy, .over, .box") || state.move !== "free") return;
  if (state.picking) {                    // reopen the paint sheet after the tap's click has landed, or it would hit a swatch
    pickAtClient(e.clientX, e.clientY);
    setTimeout(() => { document.body.classList.add("kit-open"); renderKit(); }, 450);
    return;
  }
  lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
stage.addEventListener("pointermove", (e) => {
  if (!lookTouch || e.pointerId !== lookTouch.id) return;
  lookBy((e.clientX - lookTouch.x) * 1.6, (e.clientY - lookTouch.y) * 1.6);
  lookTouch.x = e.clientX; lookTouch.y = e.clientY;
});
stage.addEventListener("pointerup", (e) => { if (lookTouch && e.pointerId === lookTouch.id) lookTouch = null; });
$("tshoot").addEventListener("click", freeShoot);
$("tjump").addEventListener("click", jump);
$("tpaint").addEventListener("click", () => { if (state.brain === "cont") { document.body.classList.toggle("kit-open"); renderKit(); } else livePaint(); });
$("tshape").addEventListener("click", () => { if (state.cg) contShift((state.cg.shape[0] + 1) % CSHAPES.length); });
$("tdecoy").addEventListener("click", contDecoy);
buildKit();
$("kitposes").addEventListener("click", (e) => { const b = e.target.closest("[data-pose]"); if (b) contShift(+b.dataset.pose); });
$("kitparts").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) { state.half = [+b.dataset.k, +b.dataset.s]; renderKit(); } });
$("pick").addEventListener("click", pickKey);
$("mix").addEventListener("input", (e) => { state.brush = fromHex(e.target.value); state.picking = false; renderKit(); });
$("kitpaint").addEventListener("click", livePaint);
$("kitclose").addEventListener("click", () => document.body.classList.remove("kit-open"));
$("trun").addEventListener("click", () => { player.run = !player.run; $("trun").setAttribute("aria-pressed", player.run); });

$("seekpad").addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b) humanSeek(+b.dataset.act); });
$("hpad").innerHTML = [[6, "↖ Q"], [7, "↑ W"], [8, "↗ E"], [5, "← A"], [0, "stay S"], [1, "→ D"], [4, "↙ Z"], [3, "↓ X"], [2, "↘ C"]]
  .map(([m, t]) => `<button type="button" data-mv="${m}">${t}</button>`).join("");
$("hidepad").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mv]");
  if (b && (state.phase === "play" || state.phase === "head")) queueMove(+b.dataset.mv);
  if (e.target.closest("#hpaint")) livePaint();
});
document.addEventListener("click", (e) => {        // AI speed, for both kinds of movement
  const sp = e.target.closest("[data-speed]");
  if (!sp) return;
  const box = sp.closest("#hidepad, #freehelp"), v = +sp.dataset.speed;
  box.querySelectorAll("[data-speed]").forEach((x) => x.setAttribute("aria-pressed", x === sp));
  if (box.id === "hidepad") state.speed = v; else state.tickMs = v;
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
$("camtoggle2").addEventListener("click", () => {
  state.cam = state.cam === "eyes" ? "behind" : "eyes";
  $("camtoggle2").textContent = state.cam === "eyes" ? "Camera: AI's eyes" : "Camera: behind you";
  if (state.game) placeCamera(true);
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
  if (state.brain === "cont") { startContRound(); return; } state.plan = { spot: state.game.spot, strokes: setupStrokes(), shape: state.shape }; startPlay(); });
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
function toggleMap() { const off = document.body.classList.toggle("hide-map"); $("tgmap").setAttribute("aria-pressed", !off); }
function toggleAI() { const on = document.body.classList.toggle("show-ai"); $("tgai").setAttribute("aria-pressed", on); if (on && state.brain === "cont" && state.cg) drawContAI(); }
$("tgmap").addEventListener("click", (e) => { toggleMap(); e.currentTarget.blur(); });
$("tgai").addEventListener("click", (e) => { toggleAI(); e.currentTarget.blur(); });
// on a phone the map is a small corner picture while playing: a tap makes it big, another tap small again
$("mapbox").addEventListener("click", () => {
  if (!matchMedia("(pointer: coarse)").matches || state.phase === "setup" || state.phase === "start") return;
  document.body.classList.toggle("big-map");
});
const pick = (group, attr, set) => $(group).addEventListener("click", (e) => {
  const b = e.target.closest(`[data-${attr}]`); if (!b) return;
  document.querySelectorAll(`#${group} [data-${attr}]`).forEach((x) => x.setAttribute("aria-pressed", x === b));
  set(b.dataset[attr]);
});
pick("roles", "role", (v) => { state.role = v; });
function pressRole(v) { state.role = v; document.querySelectorAll("#roles [data-role]").forEach((x) => x.setAttribute("aria-pressed", x.dataset.role === v)); }
// v1 = grid steps against the grid agents, v2 = free roam against the free-moving agents; always 3 hiders, furnished home
function setVersion(v) { state.version = v; state.brain = v === "v2" ? "cont" : "grid"; state.move = v === "v2" ? "free" : "grid"; state.nHiders = 3; agentLabel(); setLine(); }
function pressVersion(v) { setVersion(v); document.querySelectorAll("#versions [data-ver]").forEach((x) => x.setAttribute("aria-pressed", x.dataset.ver === v)); }
pick("versions", "ver", (v) => setVersion(v));
pick("detail", "detail", (v) => { switchDetail(v); setLine(); });
setVersion("v2");
$("go").addEventListener("click", newRound);
$("newround").addEventListener("click", () => {
  stopTimers(); state.phase = "start"; countdown(null); $("over").hidden = true;
  if (document.pointerLockElement) document.exitPointerLock?.();
  $("start").hidden = false; banner(""); menuCamera(false); document.body.classList.remove("big-map");
});

// ------------------------------------------------------------------ boot
state.detail = matchMedia("(pointer: coarse)").matches || innerWidth < 820 ? "light" : "full";
document.querySelectorAll("#detail [data-detail]").forEach((x) => x.setAttribute("aria-pressed", x.dataset.detail === state.detail));
setLine();
const has3D = setup3D();
if (!has3D) useFlat();
await loadAgents();
await loadContAgents();
await loadAssets3d();
await loadApartment(state.apt);
requestAnimationFrame(loop);
window.__game = state;   // for testing
window.__debug = { state, contTick, contShoot, contDecoy, makeDecoy, afterStep, refreshStrokes, player, keys, freeShoot, jump, livePaint, crawl, beginPlay, endRound, bodyYaw, bodyKeys, renderKit, pickAt, contShift, stopTimers, camera: () => camera, posed, setFloor };
