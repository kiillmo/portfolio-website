// The continuous game, the same maths as training (shs/cont/cenv.py), for one round in the browser.
// Positions in metres, angles in radians, one decision every DT = 0.25 s. Rays march in fixed steps so the
// numbers match Python to rounding.

export const C = {
  DT: 0.25, T_MAX: 280, HEAD: 24, EYE: 1.6, SEEK_SPEED: 2.0, HIDE_SPEED: 1.8, TURN: Math.PI,
  AMMO: 12, TAG_RANGE: 3.0, SPRAY: Math.atan(14 / 32), FOV: Math.PI / 4, SEE_RANGE: 10, CELL_SEEN: 6,
  HEAR_RANGE: 4, NOISY_SPEED: 0.6, JUMP_REACH: 1.0, PAINT_FROM: 2.5, STEP: 0.05,
  LIDAR_N: 16, LIDAR_RANGE: 4.0, LIDAR_STEP: 0.1, N_BINS: 9, KINDS: 5, MAX_H: 3,
};
export const CSHAPES = ["figure", "crate", "ball", "slab", "pole"];
const SHAPE_H = [1.72, 1.0, 1.1, 1.7, 3.4].map((h) => h * 0.45);
const SHAPE_A = [0.23, 0.25, 0.2, 0.3, 0.18];
const WHITE = [0.92, 0.92, 0.92];
const TWO_PI = 2 * Math.PI;
export const wrapC = (a) => { let r = (a + Math.PI) % TWO_PI; if (r < 0) r += TWO_PI; return r - Math.PI; };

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
    this.ammo = C.AMMO; this.sspeed = 0; this.seen = new Array(w.N).fill(false); this.prevVis = new Array(2 * C.N_BINS).fill(0);
    this.lastShot = [0, 0];
    this.active = Array.from({ length: H }, (_, h) => h < nHiders); this.alive = this.active.slice();
    this.hx = []; this.hz = []; this.hy = []; this.hyaw = []; this.spot = []; this.shape = []; this.squash = [];
    this.body = []; this.painted = []; this.paintDir = []; this.noisy = []; this.hspeed = [];
    for (let h = 0; h < H; h++) {
      let x = w.start[0], z = w.start[1];
      if (r() < spawnRandom) { const c = w.openCells[Math.floor(r() * w.openCells.length)]; x = w.cells[2 * c]; z = w.cells[2 * c + 1]; }
      for (let k = 0; k < 20; k++) { const xx = x + (r() * 0.6 - 0.3), zz = z + (r() * 0.6 - 0.3); if (w.walkable(xx, zz)) { x = xx; z = zz; break; } }
      this.hx.push(x); this.hz.push(z); this.hy.push(w.floor); this.hyaw.push((r() * 2 - 1) * Math.PI);
      this.spot.push(-1); this.shape.push(Math.floor(r() * CSHAPES.length)); this.squash.push(1);
      this.body.push(WHITE.slice()); this.painted.push(false); this.paintDir.push(0); this.noisy.push(false); this.hspeed.push(0);
    }
  }
  setState(s) {     // from a Python record (parity tests)
    Object.assign(this, { t: s.t, sx: s.sx, sz: s.sz, syaw: s.syaw, ammo: s.ammo, sspeed: s.sspeed, seen: s.seen.slice(), prevVis: s.prev_vis.slice(),
      lastShot: s.last_shot.slice(), active: s.active.slice(), alive: s.alive.slice(), hx: s.hx.slice(), hz: s.hz.slice(), hy: s.hy.slice(),
      hyaw: s.hyaw.slice(), spot: s.spot.slice(), shape: s.shape.slice(), squash: s.squash.slice(), body: s.body.map((b) => b.slice()),
      painted: s.painted.slice(), paintDir: s.paint_dir.slice(), noisy: s.noisy.slice(), hspeed: s.hspeed.slice() });
  }
  getState() {
    return { t: this.t, sx: this.sx, sz: this.sz, syaw: this.syaw, ammo: this.ammo, sspeed: this.sspeed, seen: this.seen, prev_vis: this.prevVis,
      last_shot: this.lastShot, active: this.active, alive: this.alive, hx: this.hx, hz: this.hz, hy: this.hy, hyaw: this.hyaw, spot: this.spot,
      shape: this.shape, squash: this.squash, body: this.body, painted: this.painted, paint_dir: this.paintDir, noisy: this.noisy, hspeed: this.hspeed };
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
    const info = { caught: [], shot: false };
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
      const c = Math.cos(this.hyaw[h]), si = Math.sin(this.hyaw[h]);
      let vx = C.HIDE_SPEED * (m0 * c - m1 * si), vz = C.HIDE_SPEED * (m0 * si + m1 * c);
      if (!(live && onFloor)) { vx = 0; vz = 0; }
      const [nx, nz] = this.move(this.hx[h], this.hz[h], vx, vz);
      this.hspeed[h] = Math.hypot(nx - this.hx[h], nz - this.hz[h]) / C.DT;
      this.hx[h] = nx; this.hz[h] = nz;
    }
    for (let h = 0; h < H; h++) if (hDisc && hDisc[h] === 1 && this.alive[h]) jumped[h] = this.jump(h);
    for (let h = 0; h < H; h++) if (hDisc && hDisc[h] === 2 && this.alive[h]) this.paint(h);
    for (let h = 0; h < H; h++) if (hCont && hCont[h]) this.noisy[h] = this.alive[h] && (this.hspeed[h] > C.NOISY_SPEED || jumped[h]);
    this.lastShot = [0, 0];
    if (sShoot && !head && this.ammo > 0) { info.shot = true; const k = this.shoot(); if (k >= 0) info.caught.push(k); }
    this.t += 1;
    this.look();
    info.done = this.t >= C.T_MAX || !this.alive.some((a, h) => a && this.active[h]);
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
  paint(h, yaw = this.hyaw[h]) {     // copy the room behind you, as seen from 2.5 m in front at eye height
    const cen = this.centre(h), w = this.w;
    const vp = [cen[0] + C.PAINT_FROM * Math.cos(yaw), w.floor + C.EYE, cen[2] + C.PAINT_FROM * Math.sin(yaw)];
    this.body[h] = w.behind(vp, cen); this.painted[h] = true; this.paintDir[h] = yaw;
    return vp;
  }
  shoot() {                // one hider per shot: the first in the spray, within 3 m, with a clear line to its body
    const w = this.w, eye = this.eye();
    this.ammo -= 1;
    for (let h = 0; h < C.MAX_H; h++) {
      if (!this.alive[h]) continue;
      const dx = this.hx[h] - this.sx, dz = this.hz[h] - this.sz, d = Math.hypot(dx, dz);
      if (d > C.TAG_RANGE || Math.abs(wrapC(Math.atan2(dz, dx) - this.syaw)) > C.SPRAY) continue;
      const ht = this.height(h);
      if ([0.85, 0.5, 0.15].some((f) => w.clear(eye, [this.hx[h], this.hy[h] + f * ht, this.hz[h]]))) {
        this.alive[h] = false; this.lastShot = [1, 0]; return h;
      }
    }
    this.lastShot = [0, 1];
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
  standout() {
    const w = this.w, eye = this.eye(), out = [];
    for (let h = 0; h < C.MAX_H; h++) {
      const cen = this.centre(h), dx = cen[0] - this.sx, dz = cen[2] - this.sz, d = Math.hypot(dx, dz);
      const rel = wrapC(Math.atan2(dz, dx) - this.syaw);
      const los = w.clear(eye, cen) && this.alive[h] && d <= C.SEE_RANGE;
      const bg = w.behind(eye, cen);
      const mismatch = (Math.abs(this.body[h][0] - bg[0]) + Math.abs(this.body[h][1] - bg[1]) + Math.abs(this.body[h][2] - bg[2])) / 3;
      const size = Math.min(1, Math.max(0, (SHAPE_A[this.shape[h]] * this.squash[h]) / (0.05 * Math.max(d, 0.3) ** 2)));
      const sto = size * Math.min(1, Math.max(0, 0.1 + mismatch / 0.3)) * (los ? 1 : 0);
      const inview = Math.abs(rel) <= C.FOV && this.t >= C.HEAD;
      out.push({ inview, vis: inview ? sto : 0, sto, d, rel, los });
    }
    return out;
  }

  seekerObs(so = this.standout()) {
    const w = this.w, N = C.N_BINS, H = C.MAX_H;
    const vb = new Array(N).fill(0), db = new Array(N).fill(1);
    for (let h = 0; h < H; h++) {
      const b = Math.min(N - 1, Math.max(0, Math.trunc(((so[h].rel + C.FOV) / (2 * C.FOV)) * N)));
      if (so[h].vis > vb[b]) { vb[b] = so[h].vis; db[b] = Math.min(so[h].d / 8, 1); }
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
    const selfs = [this.t / C.T_MAX, this.t < C.HEAD ? 1 : 0, this.ammo / C.AMMO, alive / act, this.sspeed / C.SEEK_SPEED];
    const obs = w.lidar(this.sx, this.sz, this.syaw).concat(vision, this.prevVis, hearing, mass, near, selfs, this.lastShot);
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
    for (let kk = 1; kk < C.KINDS; kk++) {
      let best = -1, bd = 1e9;
      for (let s = 0; s < w.S; s++) {
        if (w.spotKind[s] !== kk) continue;
        const d = Math.hypot(w.spotPos[s][0] - this.hx[h], w.spotPos[s][2] - this.hz[h]);
        if (d < bd) { bd = d; best = s; }
      }
      if (best >= 0 && bd <= 3.0) {
        const r = wrapC(Math.atan2(w.spotPos[best][2] - this.hz[h], w.spotPos[best][0] - this.hx[h]) - this.hyaw[h]);
        out.push(Math.cos(r), Math.sin(r), bd / 3);
      } else out.push(0, 0, 1);
    }
    const attached = this.spot[h] >= 0, kind = attached ? w.spotKind[this.spot[h]] : 0;
    out.push(attached ? 1 : 0);
    for (let k = 0; k < C.KINDS; k++) out.push(k === kind ? 1 : 0);
    for (let k = 0; k < CSHAPES.length; k++) out.push(k === this.shape[h] ? 1 : 0);
    out.push(this.painted[h] ? 1 : 0, (this.painted[h] ? 1 : 0) * Math.cos(wrapC(this.paintDir[h] - toS)));
    const alive = this.alive.filter((a, k) => a && this.active[k]).length, act = Math.max(1, this.active.filter(Boolean).length);
    out.push(this.t / C.T_MAX, this.t < C.HEAD ? 1 : 0, this.ammo / C.AMMO, alive / act);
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
