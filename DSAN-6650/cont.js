// The continuous game, the same maths as training (shs/cont/cenv.py, rules v5c), for one round in the browser.
// v5b/v5c: hiders bend one small body into six poses and paint the front and back of four body patches themselves.
// Positions in metres, angles in radians, one decision every DT = 0.25 s. Rays march in fixed steps so the
// numbers match Python to rounding.

export const C = {
  DT: 0.25, T_MAX: 336, HEAD: 80, EYE: 1.6, SEEK_SPEED: 2.0, HIDE_SPEED: 1.8, TURN: Math.PI,
  AMMO: 12, TAG_RANGE: 3.0, SPRAY: Math.atan(14 / 32), FOV: Math.PI / 4, SEE_RANGE: 10, CELL_SEEN: 6,
  HEAR_RANGE: 4, NOISY_SPEED: 0.6, JUMP_REACH: 1.0, PAINT_FROM: 2.5, STEP: 0.05,
  LIDAR_N: 16, LIDAR_RANGE: 4.0, LIDAR_STEP: 0.1, N_BINS: 9, KINDS: 5, MAX_H: 3,
  // rules v3 (Dec 7)
  PAINT_COOL: 2, SHIFT_COOL: 6, FLASH: 4, STROKE_FLASH: 2, PAINT_COST: 0.005, PAINT_GAIN: 0.05, SHIFT_COST: 0.02, STRIKES: 4, MISS_COST: 0.1,
  OVERLOOK: 0.003, OVERLOOK_RANGE: 4.0, OVERLOOK_CAP: 0.3, EYES_N: 8, EYES_FAR: 4.0,
  DEPTH_N: 8, DEPTH_H: [0.25, 0.75, 1.5], DEPTH_RANGE: 4.0, DEPTH_STEP: 0.1,
  // buttons: 0 nothing, 1 jump, 2..9 paint patch k side s (2 + 2k + s), 10..15 take pose k, 16 decoy (once a round)
  PAINT0: 2, POSE0: 10, DECOY: 16, DECOY_BONUS: 0.1, NPATCH: 4, NSIDE: 2,
};
// v5 poses (the first five took over the v4 shapes' slots)
export const CSHAPES = ["stand", "crouch", "curl", "wall", "stretch", "flat"];
export const POSE_NAMES = ["Stand", "Crouch", "Curl up", "Flat to a wall", "Stretch tall", "Lie flat"];
export const PATCHES = ["head", "torso", "arms", "legs"];
const NP = 6, WALL = 3, FLAT = 5, SCALE = 0.45;
export const SHAPE_SPEED = [1.0, 0.6, 0.3, 0.5, 0.85, 0.35];
// how much each pose stands out where it is (rows: poses; columns: floor, low wall, high wall, furniture, under a table)
export const FIT = [[1.0, 1.0, 1.0, 1.0, 1.0], [0.8, 1.0, 1.0, 0.5, 0.7], [0.7, 1.0, 1.0, 0.5, 0.6], [1.0, 0.4, 0.4, 1.0, 1.0],
  [0.9, 1.0, 1.0, 1.0, 1.0], [0.65, 1.0, 1.0, 0.7, 0.75]];
export const SHAPE_H = [1.74, 1.13, 0.66, 1.91, 2.08, 0.45].map((h) => h * SCALE);
const SHAPE_A = [0.23, 0.17, 0.12, 0.30, 0.21, 0.22];
// the middle of each patch per pose (height above the feet, distance forward) and its share of the body (blender/poses.py)
export const PATCH_UP = [[1.537, 1.187, 1.064, 0.536], [0.931, 0.628, 0.670, 0.353], [0.500, 0.371, 0.343, 0.282],
  [1.505, 1.153, 1.583, 0.516], [1.543, 1.191, 1.702, 0.539], [0.285, 0.279, 0.255, 0.240]].map((r) => r.map((v) => v * SCALE));
export const PATCH_FWD = [[-0.006, -0.032, -0.009, -0.014], [-0.086, -0.266, 0.106, -0.115], [0.348, 0.039, 0.380, 0.065],
  [-0.019, -0.032, -0.009, -0.014], [-0.010, -0.015, 0.008, -0.004], [0.620, 0.267, 0.155, -0.380]].map((r) => r.map((v) => v * SCALE));
export const PATCH_W = [0.131, 0.180, 0.223, 0.466];
export const WHITE = [0.92, 0.92, 0.92];
const TWO_PI = 2 * Math.PI;
export const wrapC = (a) => { let r = (a + Math.PI) % TWO_PI; if (r < 0) r += TWO_PI; return r - Math.PI; };
const clip01 = (v) => Math.min(1, Math.max(0, v));
// how much of the front half a viewer sees, from the cosine between the body's facing and the way to the viewer
export const frontShare = (c) => clip01(0.5 + 0.8 * c);
const EYE_FRONT = Array.from({ length: NP }, (_, p) => Array.from({ length: 8 }, (_, j) => (p === FLAT ? 0 : frontShare(Math.cos((j * TWO_PI) / 8)))));
const roundHalfEven = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; };
const newBody = () => Array.from({ length: 4 }, () => [WHITE.slice(), WHITE.slice()]);
const copyBody = (b) => b.map((p) => p.map((c) => c.slice()));
const mad = (a, b) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;

export class ContWorld {
  // w: the demo's World (walk and sight bits, cells, los); cj: data/<key>/cont.json; colour: Uint8Array of the 10 cm cube colours
  constructor(w, cj, colour) {
    const m = w.meta.walk;
    this.w = w; this.lo = cj.lo; this.floor = cj.floorY; this.colour = colour;
    this.wx = m.nx; this.wz = m.nz; this.vx = m.sight.nx; this.vy = m.sight.ny; this.vz = m.sight.nz;
    this.N = w.N; this.cells = w.cells; this.los = w.los; this.open = cj.open.map((v) => v > 0);
    this.nOpen = this.open.filter(Boolean).length;
    this.start = cj.start;
    this.spotPos = cj.spot_pos; this.spotKind = cj.spot_kind; this.spotFace = cj.spot_face.map((f) => (f === null ? NaN : f));
    this.spotSquash = cj.spot_squash; this.spotDrop = cj.spot_drop; this.S = cj.spot_pos.length;
    this.openCells = []; for (let c = 0; c < this.N; c++) if (this.open[c]) this.openCells.push(c);
  }
  walkable(x, z) {
    const i = Math.floor((x - this.lo[0]) / 0.05), k = Math.floor((z - this.lo[1]) / 0.05);
    if (i < 0 || k < 0 || i >= this.wx || k >= this.wz) return false;
    const b = i * this.wz + k; return ((this.w.walkBits[b >> 3] >> (7 - (b & 7))) & 1) === 1;
  }
  // [solid, i, j, k] with clipped indices, as Python's voxel()
  voxel(x, y, z) {
    const i = Math.floor((x - this.lo[0]) / 0.1), k = Math.floor((z - this.lo[1]) / 0.1), j = Math.floor((y - this.floor) / 0.1);
    const side = i < 0 || k < 0 || i >= this.vx || k >= this.vz, below = j < 0, above = j >= this.vy;
    const ic = Math.min(Math.max(i, 0), this.vx - 1), jc = Math.min(Math.max(j, 0), this.vy - 1), kc = Math.min(Math.max(k, 0), this.vz - 1);
    let solid = side || below;
    if (!solid && !above) { const b = (ic * this.vy + jc) * this.vz + kc; solid = ((this.w.sightBits[b >> 3] >> (7 - (b & 7))) & 1) === 1; }
    return [solid, ic, jc, kc];
  }
  clear(a, b, skipEnd = 0.25, skipStart = 0.1) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(d[0], d[1], d[2]);
    for (let n = 0; ; n++) {
      const t = skipStart + C.STEP * n;
      if (!(t < L - skipEnd)) return true;
      const f = t / Math.max(L, 1e-6);
      if (this.voxel(a[0] + d[0] * f, a[1] + d[1] * f, a[2] + d[2] * f)[0]) return false;
    }
  }
  behind(a, b, far = 8.0) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.max(Math.hypot(d[0], d[1], d[2]), 1e-6);
    const u = [d[0] / L, d[1] / L, d[2] / L], n = Math.trunc(far / C.STEP);
    for (let s = 0; s < n; s++) {
      const t = 0.05 + C.STEP * s;
      const [solid, i, j, k] = this.voxel(b[0] + u[0] * t, b[1] + u[1] * t, b[2] + u[2] * t);
      if (solid) { const q = 3 * ((i * this.vy + j) * this.vz + k); return [this.colour[q] / 255, this.colour[q + 1] / 255, this.colour[q + 2] / 255]; }
    }
    return [0.8, 0.8, 0.8];
  }
  depth(x, y0, z, yaw) {     // depth eyes, height-major, as cenv.Worlds.depth
    const out = [], n = Math.round(C.DEPTH_RANGE / C.DEPTH_STEP);
    for (const hh of C.DEPTH_H) {
      for (let r = 0; r < C.DEPTH_N; r++) {
        const ang = yaw + r * (TWO_PI / C.DEPTH_N), ca = Math.cos(ang), sa = Math.sin(ang);
        let hit = n - 1;
        for (let s = 0; s < n; s++) { const t = C.DEPTH_STEP * (s + 1); if (this.voxel(x + ca * t, y0 + hh, z + sa * t)[0]) { hit = s; break; } }
        out.push((C.DEPTH_STEP * (hit + 1)) / C.DEPTH_RANGE);
      }
    }
    return out;
  }
  lidar(x, z, yaw) {
    const out = new Array(C.LIDAR_N), n = Math.round(C.LIDAR_RANGE / C.LIDAR_STEP);
    for (let r = 0; r < C.LIDAR_N; r++) {
      const ang = yaw + r * (TWO_PI / C.LIDAR_N), ca = Math.cos(ang), sa = Math.sin(ang);
      let hit = n - 1;
      for (let s = 0; s < n; s++) { const t = C.LIDAR_STEP * (s + 1); if (!this.walkable(x + ca * t, z + sa * t)) { hit = s; break; } }
      out[r] = (C.LIDAR_STEP * (hit + 1)) / C.LIDAR_RANGE;
    }
    return out;
  }
  nearestCell(x, z) {
    let best = 0, bd = Infinity;
    for (let c = 0; c < this.N; c++) { const d = (this.cells[2 * c] - x) ** 2 + (this.cells[2 * c + 1] - z) ** 2; if (d < bd) { bd = d; best = c; } }
    return best;
  }
}

export class ContGame {
  constructor(cw, nHiders = 3, rand = Math.random) {
    this.w = cw; this.rand = rand;
    this.reset(nHiders);
  }
  reset(nHiders, spawnRandom = 0) {
    const w = this.w, H = C.MAX_H, r = this.rand;
    this.t = 0; this.sx = w.start[0]; this.sz = w.start[1]; this.syaw = (r() * 2 - 1) * Math.PI;
    this.ammo = C.STRIKES; this.sspeed = 0; this.seen = new Array(w.N).fill(false); this.prevVis = new Array(2 * C.N_BINS).fill(0);
    this.lastShot = [0, 0];
    this.active = Array.from({ length: H }, (_, h) => h < nHiders); this.alive = this.active.slice();
    this.hx = []; this.hz = []; this.hy = []; this.hyaw = []; this.spot = []; this.shape = []; this.squash = [];
    this.body = []; this.painted = []; this.noisy = []; this.hspeed = [];
    this.eyeKey = [null, null, null]; this.bgp = [null, null, null];      // colour-eye cache, as cenv.all_eyes
    this.pcool = [0, 0, 0]; this.scool = [0, 0, 0]; this.flash = [0, 0, 0]; this.hturn = [0, 0, 0]; this.jumped = [false, false, false]; this.overlook = [0, 0, 0];
    this.kindOverride = [null, null, null];      // a person's hider sits on the page's own spots: its kind comes from there
    this.dOn = [false, false, false]; this.dUsed = [false, false, false]; this.dcen = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; this.dfoot = [0, 0, 0];
    this.dshape = [0, 0, 0]; this.dsquash = [1, 1, 1]; this.dyaw = [0, 0, 0]; this.dbody = [newBody(), newBody(), newBody()];
    this.dkind = [0, 0, 0]; this.dflash = [0, 0, 0]; this.lastDecoy = -1;
    for (let h = 0; h < H; h++) {
      let x = w.start[0], z = w.start[1];
      if (r() < spawnRandom) { const c = w.openCells[Math.floor(r() * w.openCells.length)]; x = w.cells[2 * c]; z = w.cells[2 * c + 1]; }
      for (let k = 0; k < 20; k++) { const xx = x + (r() * 0.6 - 0.3), zz = z + (r() * 0.6 - 0.3); if (w.walkable(xx, zz)) { x = xx; z = zz; break; } }
      this.hx.push(x); this.hz.push(z); this.hy.push(w.floor); this.hyaw.push((r() * 2 - 1) * Math.PI);
      this.spot.push(-1); this.shape.push(Math.floor(r() * CSHAPES.length)); this.squash.push(1);
      this.body.push(newBody()); this.painted.push([[false, false], [false, false], [false, false], [false, false]]); this.noisy.push(false); this.hspeed.push(0);
    }
  }
  setState(s) {     // from a Python record (parity tests)
    Object.assign(this, { t: s.t, sx: s.sx, sz: s.sz, syaw: s.syaw, ammo: s.ammo, sspeed: s.sspeed, seen: s.seen.slice(), prevVis: s.prev_vis.slice(),
      lastShot: s.last_shot.slice(), active: s.active.slice(), alive: s.alive.slice(), hx: s.hx.slice(), hz: s.hz.slice(), hy: s.hy.slice(),
      hyaw: s.hyaw.slice(), spot: s.spot.slice(), shape: s.shape.slice(), squash: s.squash.slice(), body: s.body.map(copyBody),
      painted: s.painted.map((p) => p.map((q) => q.slice())), noisy: s.noisy.slice(), hspeed: s.hspeed.slice(),
      pcool: s.pcool.slice(), scool: s.scool.slice(), flash: s.flash.slice(), hturn: s.hturn.slice(), jumped: s.jumped.slice(), overlook: s.overlook.slice() });
    if (s.d_on) Object.assign(this, { dOn: s.d_on.slice(), dUsed: s.d_used.slice(), dcen: s.dcen.map((v) => v.slice()), dfoot: s.dfoot.slice(), dshape: s.dshape.slice(),
      dsquash: s.dsquash.slice(), dyaw: s.dyaw.slice(), dbody: s.dbody.map(copyBody), dkind: s.dkind.slice(), dflash: s.dflash.slice() });
    if (s._eye_key) { this.eyeKey = s._eye_key.map((k) => k.map((v) => (v === null ? NaN : v))); this.bgp = s._bgp.map((b) => b.map((p) => p.map((c) => c.slice()))); }
    else { this.eyeKey = [null, null, null]; this.bgp = [null, null, null]; }
  }
  getState() {
    return { t: this.t, sx: this.sx, sz: this.sz, syaw: this.syaw, ammo: this.ammo, sspeed: this.sspeed, seen: this.seen, prev_vis: this.prevVis,
      last_shot: this.lastShot, active: this.active, alive: this.alive, hx: this.hx, hz: this.hz, hy: this.hy, hyaw: this.hyaw, spot: this.spot,
      shape: this.shape, squash: this.squash, body: this.body, painted: this.painted, noisy: this.noisy, hspeed: this.hspeed,
      pcool: this.pcool, scool: this.scool, flash: this.flash, hturn: this.hturn, jumped: this.jumped, overlook: this.overlook,
      d_on: this.dOn, d_used: this.dUsed, dcen: this.dcen, dfoot: this.dfoot, dshape: this.dshape, dsquash: this.dsquash, dyaw: this.dyaw, dbody: this.dbody,
      dkind: this.dkind, dflash: this.dflash };
  }

  move(x, z, vx, vz) {
    const w = this.w;
    for (let s = 0; s < 5; s++) {
      const dx = (vx * C.DT) / 5, dz = (vz * C.DT) / 5;
      const ok = w.walkable(x + dx, z + dz), okx = w.walkable(x + dx, z), okz = w.walkable(x, z + dz);
      const nx = ok ? x + dx : okx ? x + dx : x;
      const nz = ok ? z + dz : okx ? z : okz ? z + dz : z;
      x = nx; z = nz;
    }
    return [x, z];
  }
  height(h) { return SHAPE_H[this.shape[h]] * this.squash[h]; }
  centre(h) { return [this.hx[h], this.hy[h] + 0.5 * this.height(h), this.hz[h]]; }
  eye() { return [this.sx, this.w.floor + C.EYE, this.sz]; }

  // seeker: [forward, sideways, turn] in -1..1 (null = do not move it, a person drives it); hiders: arrays per hider (null = person)
  step(sCont, sShoot, hCont, hDisc) {
    const w = this.w, H = C.MAX_H, head = this.t < C.HEAD;
    const info = { caught: [], shot: false, painted: [], shifted: [], decoyed: [], decoyShot: [] };
    for (let h = 0; h < H; h++) { this.pcool[h] = Math.max(this.pcool[h] - 1, 0); this.scool[h] = Math.max(this.scool[h] - 1, 0); this.flash[h] = Math.max(this.flash[h] - 1, 0); this.dflash[h] = Math.max(this.dflash[h] - 1, 0); }
    if (sCont) {
      const s = sCont.map((v) => Math.min(1, Math.max(-1, v)));
      const nrm = Math.max(1, Math.hypot(s[0], s[1])), m0 = s[0] / nrm, m1 = s[1] / nrm;
      this.syaw = wrapC(this.syaw + (head ? 0 : s[2] * C.TURN * C.DT));
      const c = Math.cos(this.syaw), si = Math.sin(this.syaw);
      let vx = C.SEEK_SPEED * (m0 * c - m1 * si), vz = C.SEEK_SPEED * (m0 * si + m1 * c);
      if (head) { vx = 0; vz = 0; }
      const [nx, nz] = this.move(this.sx, this.sz, vx, vz);
      this.sspeed = Math.hypot(nx - this.sx, nz - this.sz) / C.DT;
      this.sx = nx; this.sz = nz;
    }
    const jumped = new Array(H).fill(false);
    for (let h = 0; h < H; h++) {
      if (!hCont || !hCont[h]) continue;
      const live = this.alive[h], onFloor = this.spot[h] < 0;
      const hc = hCont[h].map((v) => Math.min(1, Math.max(-1, v)));
      const nrm = Math.max(1, Math.hypot(hc[0], hc[1])), m0 = hc[0] / nrm, m1 = hc[1] / nrm;
      this.hyaw[h] = wrapC(this.hyaw[h] + (live ? hc[2] * C.TURN * C.DT : 0));
      this.hturn[h] = live ? Math.abs(hc[2]) : 0;
      const c = Math.cos(this.hyaw[h]), si = Math.sin(this.hyaw[h]), spd = C.HIDE_SPEED * SHAPE_SPEED[this.shape[h]];
      let vx = spd * (m0 * c - m1 * si), vz = spd * (m0 * si + m1 * c);
      if (!(live && onFloor)) { vx = 0; vz = 0; }
      const [nx, nz] = this.move(this.hx[h], this.hz[h], vx, vz);
      this.hspeed[h] = Math.hypot(nx - this.hx[h], nz - this.hz[h]) / C.DT;
      this.hx[h] = nx; this.hz[h] = nz;
    }
    for (let h = 0; h < H; h++) if (hDisc && hDisc[h] === 1 && this.alive[h]) jumped[h] = this.jump(h);
    const shifted = new Array(H).fill(false);
    for (let h = 0; h < H; h++) if (hDisc && hDisc[h] >= C.POSE0 && hDisc[h] < C.DECOY && this.alive[h]) shifted[h] = this.shift(h, hDisc[h] - C.POSE0);
    for (let h = 0; h < H; h++) {
      if (!(hDisc && hCont && hCont[h] && hDisc[h] >= C.PAINT0 && hDisc[h] < C.POSE0 && this.alive[h])) continue;
      const b = hDisc[h] - C.PAINT0, base = hCont[h].length >= 6 + 3 * b ? 3 + 3 * b : 3;    // v5c: each half has its own colour output (v5b agents: one shared)
      const col = [0, 1, 2].map((i) => clip01((Math.min(1, Math.max(-1, hCont[h][base + i])) + 1) / 2));
      if (this.stroke(h, b >> 1, b & 1, col)) info.painted.push(h);
    }
    for (let h = 0; h < H; h++) this.allEyes(h);      // as cenv v5c: the match reward looks at every body's eyes every tick
    for (let h = 0; h < H; h++) if (shifted[h]) info.shifted.push(h);
    for (let h = 0; h < H; h++) if (hDisc && hDisc[h] === C.DECOY && this.placeDecoy(h)) info.decoyed.push(h);
    for (let h = 0; h < H; h++) if (hCont && hCont[h]) {
      this.jumped[h] = jumped[h];
      this.noisy[h] = this.alive[h] && (this.hspeed[h] > C.NOISY_SPEED || jumped[h] || shifted[h]);
    }
    this.lastShot = [0, 0];
    if (sShoot && !head && this.ammo > 0) { info.shot = true; const k = this.shoot(); if (k >= 0) info.caught.push(k); if (this.lastDecoy >= 0) info.decoyShot.push(this.lastDecoy); }
    // overlooked: in the seeker's view within 4 m, clear line, not caught
    info.overlooked = [];
    if (!head) {
      const eye = this.eye();
      for (let h = 0; h < H; h++) {
        if (!this.alive[h]) continue;
        const cen = this.centre(h), dx = cen[0] - this.sx, dz = cen[2] - this.sz, od = Math.hypot(dx, dz);
        if (od > C.OVERLOOK_RANGE || Math.abs(wrapC(Math.atan2(dz, dx) - this.syaw)) > C.FOV || !w.clear(eye, cen)) continue;
        const gain = Math.min(C.OVERLOOK * (1 - od / C.OVERLOOK_RANGE), Math.max(C.OVERLOOK_CAP - this.overlook[h], 0));
        this.overlook[h] += gain; info.overlooked.push(h);
      }
    }
    this.t += 1;
    this.look();
    info.struckOut = this.ammo <= 0;
    info.done = this.t >= C.T_MAX || !this.alive.some((a, h) => a && this.active[h]) || this.ammo <= 0;
    return info;
  }
  jump(h) {                // onto the nearest free spot within reach, or back down; true if it happened
    const w = this.w;
    if (this.spot[h] >= 0) {
      const sp = this.spot[h];
      this.hx[h] = w.spotDrop[sp][0]; this.hz[h] = w.spotDrop[sp][1]; this.hy[h] = w.floor; this.spot[h] = -1; this.squash[h] = 1;
      return true;
    }
    const taken = new Set(); for (let k = 0; k < C.MAX_H; k++) if (k !== h && this.alive[k] && this.spot[k] >= 0) taken.add(this.spot[k]);
    let best = -1, bd = Infinity;
    for (let s = 0; s < w.S; s++) {
      if (taken.has(s)) continue;
      const d = Math.hypot(w.spotPos[s][0] - this.hx[h], w.spotPos[s][2] - this.hz[h]);
      if (d < bd) { bd = d; best = s; }
    }
    if (best < 0 || bd > C.JUMP_REACH) return false;
    this.spot[h] = best; [this.hx[h], this.hy[h], this.hz[h]] = w.spotPos[best]; this.squash[h] = w.spotSquash[best];
    if (Number.isFinite(w.spotFace[best])) this.hyaw[h] = wrapC(w.spotFace[best]);
    return true;
  }
  // take pose k (1.5 s cooldown, the body shimmers for 1 s); false if not allowed now
  shift(h, k) {
    if (!this.alive[h] || this.scool[h] > 0 || k === this.shape[h] || k < 0 || k >= CSHAPES.length) return false;
    this.shape[h] = k; this.scool[h] = C.SHIFT_COOL; this.flash[h] = C.FLASH;
    return true;
  }
  // leave a frozen copy of yourself here (once a round); it shimmers for a second as it appears
  placeDecoy(h) {
    if (!this.alive[h] || this.dUsed[h] || this.t < C.HEAD) return false;      // only once the hunt is on
    this.dcen[h] = this.centre(h); this.dfoot[h] = this.hy[h]; this.dshape[h] = this.shape[h]; this.dsquash[h] = this.squash[h];
    this.dyaw[h] = this.hyaw[h]; this.dbody[h] = copyBody(this.body[h]); this.dkind[h] = this.kindNow(h); this.dflash[h] = C.FLASH;
    this.dOn[h] = true; this.dUsed[h] = true;
    return true;
  }
  // one stroke: fill one half (side 0 front, 1 back) of patch k with a colour (0..1 rgb); 0.5 s between strokes, 0.5 s shimmer
  stroke(h, k, side, col) {
    if (!this.alive[h] || this.pcool[h] > 0) return false;
    this.body[h][k][side] = col.slice(); this.painted[h][k][side] = true;
    this.pcool[h] = C.PAINT_COOL; this.flash[h] = Math.max(this.flash[h], C.STROKE_FLASH);
    return true;
  }
  kindNow(h) { if (this.kindOverride && this.kindOverride[h] != null) return this.kindOverride[h]; return this.spot[h] >= 0 ? this.w.spotKind[this.spot[h]] : 0; }
  fit(h) { return FIT[this.shape[h]][this.kindNow(h)]; }
  change(h) {             // 0..1: moving, turning, jumping, or still shimmering
    const mv = Math.max(Math.max(this.hspeed[h] / C.HIDE_SPEED, 0.5 * this.hturn[h]), this.jumped[h] ? 1 : 0);
    return this.alive[h] ? Math.min(1, Math.max(0, Math.max(mv, this.flash[h] / C.FLASH))) : 0;
  }
  // the middle of each body patch for a body standing at (x, y, z) facing yaw
  patchPoints(x, y, z, shape, squash, yaw) {
    const c = Math.cos(yaw), si = Math.sin(yaw);
    return PATCH_UP[shape].map((u, k) => [x + PATCH_FWD[shape][k] * c, y + u * squash, z + PATCH_FWD[shape][k] * si]);
  }
  // the room behind each patch as seen from 8 places around the body, 2.5 m away at eye height: [patch][eye] rgb
  eyesOf(h) {
    const w = this.w, pts = this.patchPoints(this.hx[h], this.hy[h], this.hz[h], this.shape[h], this.squash[h], this.hyaw[h]);
    return pts.map((P) => Array.from({ length: C.EYES_N }, (_, j) => {
      const ang = this.hyaw[h] + j * (TWO_PI / C.EYES_N);
      return w.behind([P[0] + C.PAINT_FROM * Math.cos(ang), w.floor + C.EYE, P[2] + C.PAINT_FROM * Math.sin(ang)], P, C.EYES_FAR);
    }));
  }
  allEyes(h) {              // cached like cenv.all_eyes: looked at again only when the body moved, turned or changed pose (and is alive)
    const key = [this.hx[h], this.hy[h], this.hz[h], this.hyaw[h], this.shape[h], this.squash[h]];
    const k0 = this.eyeKey[h];
    const same = k0 && key.every((v, i) => v === k0[i]);
    if (!this.bgp[h] || (!same && this.alive[h])) { this.bgp[h] = this.eyesOf(h); this.eyeKey[h] = key; }
    return this.bgp[h];
  }
  // 0..1 per patch and eye: how far the patch is from the room behind it, each half weighted by how much of it that eye sees
  mismatchP(body, bg, shape) {
    return bg.map((row, k) => row.map((b, j) => {
      const wf = EYE_FRONT[shape][j];
      return wf * clip01(mad(b, body[k][0]) / 0.3) + (1 - wf) * clip01(mad(b, body[k][1]) / 0.3);
    }));
  }
  shoot() {                // one hider per shot: the first in the spray, within 3 m, with a clear line to its body
    const w = this.w, eye = this.eye();
    for (let h = 0; h < C.MAX_H; h++) {
      if (!this.alive[h]) continue;
      const dx = this.hx[h] - this.sx, dz = this.hz[h] - this.sz, d = Math.hypot(dx, dz);
      if (d > C.TAG_RANGE || Math.abs(wrapC(Math.atan2(dz, dx) - this.syaw)) > C.SPRAY) continue;
      const ht = this.height(h);
      if ([0.85, 0.5, 0.15].some((f) => w.clear(eye, [this.hx[h], this.hy[h] + f * ht, this.hz[h]]))) {
        this.alive[h] = false; this.lastShot = [1, 0]; this.lastDecoy = -1; return h;
      }
    }
    this.lastDecoy = -1;
    for (let h = 0; h < C.MAX_H; h++) {               // a decoy in the spray pops (still a miss)
      if (!this.dOn[h]) continue;
      const dx = this.dcen[h][0] - this.sx, dz = this.dcen[h][2] - this.sz;
      if (Math.hypot(dx, dz) > C.TAG_RANGE || Math.abs(wrapC(Math.atan2(dz, dx) - this.syaw)) > C.SPRAY) continue;
      const ht = SHAPE_H[this.dshape[h]] * this.dsquash[h];
      if ([0.85, 0.5, 0.15].some((f) => w.clear(eye, [this.dcen[h][0], this.dfoot[h] + f * ht, this.dcen[h][2]]))) { this.dOn[h] = false; this.lastDecoy = h; break; }
    }
    this.lastShot = [0, 1]; this.ammo -= 1;          // a miss costs a strike
    return -1;
  }
  look() {
    const w = this.w, sc = w.nearestCell(this.sx, this.sz);
    for (let c = 0; c < w.N; c++) {
      const dx = w.cells[2 * c] - this.sx, dz = w.cells[2 * c + 1] - this.sz, d = Math.hypot(dx, dz);
      const rel = wrapC(Math.atan2(dz, dx) - this.syaw);
      if (w.open[c] && d <= C.CELL_SEEN && (Math.abs(rel) <= C.FOV || d < 0.6) && w.los[sc * w.N + c] && this.t > C.HEAD) this.seen[c] = true;
    }
  }

  // how much each hider stands out to the seeker (see cenv.standout)
  lookAt(cen, foot, shape, squash, yaw, body, fit, alive) {
    const w = this.w, eye = this.eye();
    const dx = cen[0] - this.sx, dz = cen[2] - this.sz, d = Math.hypot(dx, dz);
    const rel = wrapC(Math.atan2(dz, dx) - this.syaw);
    const los = w.clear(eye, cen) && alive && d <= C.SEE_RANGE;
    const pts = this.patchPoints(cen[0], foot, cen[2], shape, squash, yaw);          // every patch against the room behind it
    const cf = Math.cos(wrapC(Math.atan2(-dz, -dx) - yaw));                           // the body's facing against the way to the seeker
    const wf = shape === FLAT ? 0 : frontShare(cf);                                   // share of the front half the seeker sees
    let mismatch = 0;
    for (let k = 0; k < 4; k++) { const bg = w.behind(eye, pts[k]); mismatch += PATCH_W[k] * (wf * mad(body[k][0], bg) + (1 - wf) * mad(body[k][1], bg)); }
    const face = Math.abs(cf);
    const el = Math.atan2(eye[1] - cen[1], Math.max(d, 0.3));
    const aniso = shape === WALL ? 0.3 + 0.7 * face : shape === FLAT ? 0.35 + 0.65 * Math.sin(el) : 1.0;
    const size = clip01((SHAPE_A[shape] * squash * aniso) / (0.05 * Math.max(d, 0.3) ** 2));
    const sto = size * fit * clip01(0.1 + 0.95 * mismatch) * (los ? 1 : 0);   // Dec 9: every stroke from an unpainted body counts (was / 0.3)
    const inview = Math.abs(rel) <= C.FOV && this.t >= C.HEAD;
    return { inview, vis: inview ? sto : 0, sto, d, rel, los, size, wf };
  }
  standout() {
    const out = [];
    for (let h = 0; h < C.MAX_H; h++) {
      const fit = this.fit(h), o = this.lookAt(this.centre(h), this.hy[h], this.shape[h], this.squash[h], this.hyaw[h], this.body[h], fit, this.alive[h]);
      o.alert = o.size * this.change(h) * (o.los ? 1 : 0); o.fit = fit;
      out.push(o);
    }
    // decoys look exactly like hiders to the seeker, and shimmer for a second when they appear
    out.decoys = [];
    for (let h = 0; h < C.MAX_H; h++) {
      const o = this.lookAt(this.dcen[h], this.dfoot[h], this.dshape[h], this.dsquash[h], this.dyaw[h], this.dbody[h], FIT[this.dshape[h]][this.dkind[h]], this.dOn[h]);
      o.alert = o.size * (this.dflash[h] / C.FLASH) * (o.los ? 1 : 0) * (o.inview ? 1 : 0);
      out.decoys.push(o);
    }
    return out;
  }

  seekerObs(so = this.standout()) {
    const w = this.w, N = C.N_BINS, H = C.MAX_H;
    const vb = new Array(N).fill(0), db = new Array(N).fill(1), ab = new Array(N).fill(0);
    for (let h = 0; h < H; h++) {
      const b = Math.min(N - 1, Math.max(0, Math.trunc(((so[h].rel + C.FOV) / (2 * C.FOV)) * N)));
      if (so[h].vis > vb[b]) { vb[b] = so[h].vis; db[b] = Math.min(so[h].d / 8, 1); }
      const al = so[h].inview ? so[h].alert : 0;
      if (al > ab[b]) ab[b] = al;
    }
    for (const o of so.decoys || []) {
      const b = Math.min(N - 1, Math.max(0, Math.trunc(((o.rel + C.FOV) / (2 * C.FOV)) * N)));
      if (o.vis > vb[b]) { vb[b] = o.vis; db[b] = Math.min(o.d / 8, 1); }
      if (o.alert > ab[b]) ab[b] = o.alert;
    }
    const vision = vb.concat(db);
    let k = 0, best = Infinity, heard = false;
    for (let h = 0; h < H; h++) {
      const noisy = this.noisy[h] && this.alive[h] && so[h].d <= C.HEAR_RANGE && this.t >= C.HEAD;
      if (noisy) { heard = true; if (so[h].d < best) { best = so[h].d; k = h; } }
    }
    const hr = so[k].rel, hv = heard ? 1 : 0;
    const hearing = [hv, hv * Math.cos(hr), hv * Math.sin(hr), hv * (Math.min(heard ? best : 1e9, C.HEAR_RANGE) / C.HEAR_RANGE)];
    const mass = new Array(8).fill(0), near = new Array(8).fill(1e9), count = new Array(8).fill(0);
    for (let c = 0; c < w.N; c++) {
      if (!w.open[c] || this.seen[c]) continue;
      const dx = w.cells[2 * c] - this.sx, dz = w.cells[2 * c + 1] - this.sz, cd = Math.hypot(dx, dz);
      const crel = wrapC(Math.atan2(dz, dx) - this.syaw);
      const s = Math.trunc((crel + Math.PI) / (Math.PI / 4)) % 8;
      count[s]++; if (cd < near[s]) near[s] = cd;
    }
    for (let s = 0; s < 8; s++) { mass[s] = Math.min((count[s] / Math.max(1, w.nOpen)) * 8, 1); near[s] = Math.min(near[s] / 10, 1); }
    const alive = this.alive.filter((a, h) => a && this.active[h]).length, act = Math.max(1, this.active.filter(Boolean).length);
    const selfs = [this.t / C.T_MAX, this.t < C.HEAD ? 1 : 0, this.ammo / C.STRIKES, alive / act, this.sspeed / C.SEEK_SPEED];
    const obs = w.lidar(this.sx, this.sz, this.syaw).concat(vision, this.prevVis, hearing, mass, near, selfs, this.lastShot,
      ab, w.depth(this.sx, w.floor, this.sz, this.syaw), this.spotsNear(this.sx, this.sz, this.syaw));
    this.prevVis = vision;
    return obs;
  }

  hiderObs(h, so) {
    const w = this.w, H = C.MAX_H;
    const toS = Math.atan2(this.sz - this.hz[h], this.sx - this.hx[h]), srel = wrapC(toS - this.hyaw[h]);
    const looking = Math.cos(wrapC(Math.atan2(this.hz[h] - this.sz, this.hx[h] - this.sx) - this.syaw));
    const sees = so[h].los ? 1 : 0;
    const out = w.lidar(this.hx[h], this.hz[h], this.hyaw[h]);
    out.push(sees, sees * Math.cos(srel), sees * Math.sin(srel), Math.min(so[h].d / 8, 1), sees * looking, so[h].sto);
    out.push(...this.spotsNear(this.hx[h], this.hz[h], this.hyaw[h]));
    const attached = this.spot[h] >= 0, kind = attached ? w.spotKind[this.spot[h]] : 0;
    out.push(attached ? 1 : 0);
    for (let k = 0; k < C.KINDS; k++) out.push(k === kind ? 1 : 0);
    for (let k = 0; k < 5; k++) out.push(k === this.shape[h] ? 1 : 0);
    const eyes = this.colourEyes(h);
    const nPainted = this.painted[h].flat().filter(Boolean).length;
    const jS = ((roundHalfEven(wrapC(toS - this.hyaw[h]) / (TWO_PI / C.EYES_N)) % C.EYES_N) + C.EYES_N) % C.EYES_N;   // the eye facing the seeker
    out.push(nPainted / 8, (nPainted > 0 ? 1 : 0) * (1 - eyes.mis[jS]));
    const alive = this.alive.filter((a, k) => a && this.active[k]).length, act = Math.max(1, this.active.filter(Boolean).length);
    out.push(this.t / C.T_MAX, this.t < C.HEAD ? 1 : 0, this.ammo / C.STRIKES, alive / act);
    let j = -1, od = 1e9;
    for (let k = 0; k < H; k++) {
      if (k === h || !this.alive[k]) continue;
      const d = Math.hypot(this.hx[k] - this.hx[h], this.hz[k] - this.hz[h]);
      if (d < od) { od = d; j = k; }
    }
    if (j >= 0) {
      const ang = wrapC(Math.atan2(this.hz[j] - this.hz[h], this.hx[j] - this.hx[h]) - this.hyaw[h]);
      out.push(1, Math.cos(ang), Math.sin(ang), Math.min(od / 8, 1));
    } else out.push(0, 0, 0, 1);
    // v3: colour eyes, depth eyes, what the seeker would notice, cooldowns, fit here
    out.push(...eyes.mis, ...eyes.lum, ...w.depth(this.hx[h], this.hy[h], this.hz[h], this.hyaw[h]));
    out.push(this.t >= C.HEAD ? so[h].alert : 0, this.pcool[h] / C.PAINT_COOL, this.scool[h] / C.SHIFT_COOL, so[h].fit);
    out.push(this.dUsed[h] ? 1 : 0, this.dOn[h] ? 1 : 0);
    // v5: lying flat, the 8 half colours, the room behind each patch from front, left, back, right, each half's own mismatch
    out.push(this.shape[h] === FLAT ? 1 : 0);
    for (let k = 0; k < 4; k++) for (let sd = 0; sd < 2; sd++) out.push(...this.body[h][k][sd]);
    for (let k = 0; k < 4; k++) for (const j of [0, 2, 4, 6]) out.push(...eyes.bgp[k][j]);
    for (let k = 0; k < 4; k++) {
      const bf = [7, 0, 1].reduce((a, j) => a + clip01(mad(eyes.bgp[k][j], this.body[h][k][0]) / 0.3), 0) / 3;
      const bb = [3, 4, 5].reduce((a, j) => a + clip01(mad(eyes.bgp[k][j], this.body[h][k][1]) / 0.3), 0) / 3;
      out.push(bf, bb);
    }
    return out;
  }
  // the colour eyes: per eye, the body's mismatch and the room's brightness, each patch weighted by its share of the body
  colourEyes(h) {
    const bgp = this.allEyes(h), misp = this.mismatchP(this.body[h], bgp, this.shape[h]), mis = [], lum = [];
    for (let j = 0; j < C.EYES_N; j++) {
      let m = 0, l = 0;
      for (let k = 0; k < 4; k++) { m += misp[k][j] * PATCH_W[k]; l += ((bgp[k][j][0] + bgp[k][j][1] + bgp[k][j][2]) / 3) * PATCH_W[k]; }
      mis.push(m); lum.push(l);
    }
    return { mis, lum, bgp, misp };
  }
  spotsNear(x, z, yaw) {      // nearest hiding spot of each kind within 3 m (cos, sin of bearing, distance / 3)
    const w = this.w, out = [];
    for (let kk = 1; kk < C.KINDS; kk++) {
      let best = -1, bd = 1e9;
      for (let s = 0; s < w.S; s++) {
        if (w.spotKind[s] !== kk) continue;
        const d = Math.hypot(w.spotPos[s][0] - x, w.spotPos[s][2] - z);
        if (d < bd) { bd = d; best = s; }
      }
      if (best >= 0 && bd <= 3.0) {
        const r = wrapC(Math.atan2(w.spotPos[best][2] - z, w.spotPos[best][0] - x) - yaw);
        out.push(Math.cos(r), Math.sin(r), bd / 3);
      } else out.push(0, 0, 1);
    }
    return out;
  }

  obs() {
    const so = this.standout();
    const seek = this.seekerObs(so);
    return { seek, hide: [0, 1, 2].map((h) => this.hiderObs(h, so)), so };
  }
}

// ------------------------------------------------------------------ the networks
const dec = (b64) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
export function loadNet(n) { const out = {}; for (const [k, v] of Object.entries(n)) out[k] = { shape: v.shape, data: dec(v.data) }; return out; }

function dense(x, W, b, act) {
  const [nin, nout] = W.shape, y = new Float64Array(nout);
  for (let j = 0; j < nout; j++) y[j] = b.data[j];
  for (let i = 0; i < nin; i++) { const xi = x[i]; if (xi === 0) continue; const row = i * nout; for (let j = 0; j < nout; j++) y[j] += xi * W.data[row + j]; }
  if (act) for (let j = 0; j < nout; j++) y[j] = Math.tanh(y[j]);
  return y;
}
// steering mean, button probabilities and the network's value guess
export function netAct(p, x, { noise = 0.0, greedyButtons = false, rand = Math.random } = {}) {
  let h = dense(x, p.W1, p.b1, true); h = dense(h, p.W2, p.b2, true);
  const mean = Array.from(dense(h, p.Wm, p.bm, false)), logits = Array.from(dense(h, p.Wd, p.bd, false));
  let v = dense(x, p.V1, p.c1, true); v = dense(v, p.V2, p.c2, true);
  const value = dense(v, p.Wv, p.cv, false)[0];
  const mx = Math.max(...logits), e = logits.map((l) => Math.exp(l - mx)), sum = e.reduce((a, b) => a + b, 0), probs = e.map((q) => q / sum);
  const cont = mean.map((m, i) => {
    if (!noise) return m;
    const g = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    return m + noise * Math.exp(p.logstd.data[i]) * g;
  });
  let button = 0;
  if (greedyButtons) button = probs.indexOf(Math.max(...probs));
  else { let u = rand(); for (let i = 0; i < probs.length; i++) { u -= probs[i]; if (u <= 0) { button = i; break; } button = i; } }
  return { cont, button, probs, mean, value };
}
