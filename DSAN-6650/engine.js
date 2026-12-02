// The hide and seek game, ported from the Python training code (shs2/env2.py and friends) so that people can play
// against the trained agents in the browser. The AI sees exactly what it saw in training: a 64 x 48 picture made of
// the stored photo of the empty apartment with the hider's paint and body drawn on top, summarised into coarse maps.

export const NH = 8, W = 64, H = 48, FX = 32, NEAR = 0.15, EYE_UP = 1.6, FLOOR = -1.71;
export const FORWARD = 0, LEFT = 1, RIGHT = 2, SHOOT = 3;
export const MAP_ROWS = 6, MAP_COLS = 8, BLOCK = 8, N_MAPS = 96;
export const FLOOR_KIND = 0, WALL_LOW = 1, WALL_HIGH = 2, TOP = 3, UNDER = 4;
export const KIND_NAMES = ["on the floor", "low on a wall", "high on a wall", "on furniture", "under a table"];
export const HIDER_ACTIONS = 11, UP = 9, DOWN = 10;
export const NONE = 0, BLEND = 1, LOUD = 2, BODY_PAINT = 3;
const ORANGE = [1.0, 0.45, 0.05];
const STROKE_WIDTH = 0.62, STROKE_HEIGHT = 1.95, STROKE_GAP = 0.3, ACROSS = 10, UPN = 30, PER_STROKE = 300;
const LOCAL_N = 81, LOCAL_CH = 4, GLOBALS = 29, MOVER_G = 16, MOVER_A = 12;

export const RULES = {
  max_steps: 200, wrong_threshold: 0.06, shoot_half_width: 14.0, shoot_range: 4.0, shoot_depth: 0.3, stroke_spacing: 0.2,
  stroke_price: 0.25, found_bonus: 0.5, max_strokes: 6, tag_range: 3.0, tag_pixels: 6, shot_price: 0.02,
  hider_speed: 0.75, noise_range: 3.0, solid_share: 0.5, scale: 0.45, ammo: 12, head_start: 12,
};

// ------------------------------------------------------------------ body shapes (same number of splats as the figure)
export const SHAPES = ["figure", "crate", "ball", "slab", "pole"];
export const SHAPE_NAMES = { figure: "small figure", crate: "crate", ball: "ball", slab: "flat panel", pole: "pole" };
export function makeShapes(fig) {
  const n = fig.xyz.length / 3, out = { figure: { ...fig, height: 1.72, name: "figure" } };
  const make = (name, height, pointAt, sigma) => {
    const xyz = new Float32Array(3 * n), cov = new Float32Array(9 * n), rgb = new Float32Array(3 * n).fill(0.92);
    for (let i = 0; i < n; i++) {
      const [x, y, z, sx, sy, sz] = pointAt(i, n);
      xyz.set([x, y, z], 3 * i);
      cov[9 * i] = sx * sx; cov[9 * i + 4] = sy * sy; cov[9 * i + 8] = sz * sz;
    }
    out[name] = { xyz, cov, rgb, height, name };
  };
  const golden = Math.PI * (3 - Math.sqrt(5));
  // crate: 1.1 wide, 1.0 tall cube shell (about 0.5 m once shrunk)
  make("crate", 1.0, (i) => {
    const f = i % 6, k = Math.floor(i / 6), u = ((k % 4) + 0.5) / 4 - 0.5, v = (Math.floor(k / 4) % 4 + 0.5) / 4 - 0.5;
    const a = 0.55, p = [[a, 0.5 + v, u * 1.1], [-a, 0.5 + v, u * 1.1], [u * 1.1, 0.5 + v, a], [u * 1.1, 0.5 + v, -a], [u * 1.1, 1.0, v * 1.1], [u * 1.1, 0.02, v * 1.1]][f];
    const t = 0.16, thin = 0.04;
    return [p[0], p[1], p[2], f < 2 ? thin : t, f >= 4 ? thin : t, f === 2 || f === 3 ? thin : t];
  }, 0);
  // ball: radius 0.55 sphere sitting on the floor
  make("ball", 1.1, (i, m) => {
    const y = 1 - (2 * (i + 0.5)) / m, r = Math.sqrt(1 - y * y), th = golden * i;
    return [0.55 * r * Math.cos(th), 0.55 + 0.55 * y, 0.55 * r * Math.sin(th), 0.15, 0.15, 0.15];
  });
  // slab: a thin panel 1.4 wide and 1.7 tall, like a poster on a wall
  make("slab", 1.7, (i) => {
    const c = i % 8, r = Math.floor(i / 8) % 12;
    return [((c + 0.5) / 8 - 0.5) * 1.4, ((r + 0.5) / 12) * 1.7, 0, 0.11, 0.1, 0.03];
  });
  // pole: a thin cylinder 3.4 tall (about 1.5 m), like a floor lamp
  make("pole", 3.4, (i, m) => {
    const th = golden * i * 3, y = ((i + 0.5) / m) * 3.4;
    return [0.14 * Math.cos(th), y, 0.14 * Math.sin(th), 0.08, 0.2, 0.08];
  });
  return out;
}

// all hiders' splats as one set, so one seeker sees every hider (caught hiders are gone)
export function mergeSplats(games) {
  let n = 0;
  for (const g of games) n += g.splats.n;
  const M = new Splats(n);
  let off = 0;
  games.forEach((g, gi) => {
    const S = g.splats;
    M.xyz.set(S.xyz, 3 * off); M.cov.set(S.cov, 9 * off); M.rgb.set(S.rgb, 3 * off); M.alpha.set(S.alpha, off);
    M.body.set(S.body, off); M.alive.set(S.alive, off);
    for (let i = 0; i < S.n; i++) M.stroke[off + i] = S.stroke[i] >= 0 ? S.stroke[i] + 64 * gi : -1;
    if (g.found) for (let i = 0; i < g.nBody; i++) M.alive[off + i] = 0;
    off += S.n;
  });
  return M;
}

// a person's shot from a free position at several hiders: catch one, else burn the nearest paint of anyone's
export function freeShotAll(games, eye, yaw) {
  for (const g of games) if (!g.found && g.freeHitsHider(eye, yaw)) { g.found = true; g.seekerReturn += g.r.found_bonus; return { hit: "hider", game: g }; }
  const res = games.map((g) => g.freePaintHits(eye, yaw)), first = Math.min(...res.map((r) => r.first));
  if (!Number.isFinite(first)) return { hit: "nothing" };
  let n = 0;
  games.forEach((g, k) => { n += g.burnHits(res[k].hits, first + g.r.shoot_depth); });
  return { hit: "paint", burned: n };
}

const wrapAngle = (a) => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };

// ------------------------------------------------------------------ loading

async function imagePixels(url, onBytes) {
  const blob = await fetchWithProgress(url, onBytes).then((b) => new Blob([b]));
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const cv = document.createElement("canvas");
  cv.width = bmp.width; cv.height = bmp.height;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return { data: ctx.getImageData(0, 0, bmp.width, bmp.height).data, width: bmp.width, height: bmp.height };
}

// bytes packed into a lossless RGB PNG (see pack_png.py): 4 bytes of length, then three bytes per pixel
export async function pngBytes(url, onBytes) {
  const { data, width, height } = await imagePixels(url, onBytes);
  const out = new Uint8Array(width * height * 3);
  for (let p = 0, q = 0; p < width * height; p++, q += 3) { out[q] = data[4 * p]; out[q + 1] = data[4 * p + 1]; out[q + 2] = data[4 * p + 2]; }
  const n = out[0] | (out[1] << 8) | (out[2] << 16) | (out[3] << 24);
  return out.slice(4, 4 + n);
}

export async function fetchWithProgress(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load ${url} (${res.status})`);
  if (!res.body || !onBytes) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length; onBytes(value.length);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

const DTYPES = { float32: Float32Array, int16: Int16Array, uint8: Uint8Array, int32: Int32Array };

export class World {
  static async load(base, onBytes) {
    const w = new World();
    w.meta = await (await fetch(base + "/meta.json")).json();
    const buf = w.meta.packed === "png" ? (await pngBytes(base + "/tables.dat", onBytes)).buffer : (await fetchWithProgress(base + "/tables.bin", onBytes)).buffer;
    for (const [name, t] of Object.entries(w.meta.tables)) {
      const n = t.shape.reduce((a, b) => a * b, 1);
      w[name] = new DTYPES[t.dtype](buf, t.offset, n);
    }
    const [rgb, dep] = await Promise.all([imagePixels(base + "/photos.dat", onBytes), imagePixels(base + "/depth.dat", onBytes)]);
    w._init(rgb, dep);
    if (w.meta.walk) {
      const bytes = await pngBytes(base + "/walk.dat", onBytes), m = w.meta.walk;
      w.walkBits = bytes.subarray(0, m.bytes); w.sightBits = bytes.subarray(m.bytes, m.bytes + m.sight.bytes);
    }
    return w;
  }

  _init(rgb, dep) {
    const m = this.meta;
    const N = (this.N = m.N), S = (this.S = m.S);
    this.start = m.start;
    this.open = Array.from(this.blocked, (b) => !b);
    this.yaw = Array.from({ length: NH }, (_, k) => (k * 2 * Math.PI) / NH);
    this.R = this.yaw.map((y) => { const c = Math.cos(y), s = Math.sin(y); return [-s, 0, c, 0, -1, 0, c, 0, s]; });
    this.eyes = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { this.eyes[3 * i] = this.cells[2 * i]; this.eyes[3 * i + 1] = FLOOR + EYE_UP; this.eyes[3 * i + 2] = this.cells[2 * i + 1]; }
    this.dist = new Float32Array(N * N); this.angle = new Float32Array(N * N);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const dx = this.cells[2 * j] - this.cells[2 * i], dz = this.cells[2 * j + 1] - this.cells[2 * i + 1];
      this.dist[i * N + j] = Math.hypot(dx, dz); this.angle[i * N + j] = Math.atan2(dz, dx);
    }
    this.spotDist = new Float32Array(N * S);
    for (let i = 0; i < N; i++) for (let s = 0; s < S; s++)
      this.spotDist[i * S + s] = Math.hypot(this.spot_pos[3 * s] - this.cells[2 * i], this.spot_pos[3 * s + 2] - this.cells[2 * i + 1]);
    // photos and depth, one tile per (open cell, heading)
    const { cols, tw, th } = m.atlas, nt = this.tile_of.reduce((a, t) => Math.max(a, t), -1) + 1;
    this.photo = new Uint8Array(nt * NH * W * H * 3);
    this.depth = new Float32Array(nt * NH * W * H);
    const near = m.depth.near, span = m.depth.far - m.depth.near;
    for (let t = 0; t < nt * NH; t++) {
      const y0 = Math.floor(t / cols) * th, x0 = (t % cols) * tw;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const a = ((y0 + y) * rgb.width + x0 + x) * 4, p = t * W * H + y * W + x;
        this.photo[3 * p] = rgb.data[a]; this.photo[3 * p + 1] = rgb.data[a + 1]; this.photo[3 * p + 2] = rgb.data[a + 2];
        const q = dep.data[((y0 + y) * dep.width + x0 + x) * 4] / 255;
        this.depth[p] = near + q * q * span;
      }
    }
    this.cuts = new Map();
    this.nb = this._neighbours();
  }

  view(cell, k) { return (this.tile_of[cell] * NH + k) * W * H; }   // first pixel of that tile
  seen(cell, k, s) { const b = (cell * NH + k) * this.S + s; return (this.spot_seen[b >> 3] >> (7 - (b & 7))) & 1; }
  seenRow(cell, k) { const out = new Uint8Array(this.S); for (let s = 0; s < this.S; s++) out[s] = this.seen(cell, k, s); return out; }
  cellX(c) { return this.cells[2 * c]; }
  cellZ(c) { return this.cells[2 * c + 1]; }

  _neighbours() {
    const key = new Map();
    for (let i = 0; i < this.N; i++) key.set(Math.round(this.cells[2 * i] * 2) + "," + Math.round(this.cells[2 * i + 1] * 2), i);
    const nb = new Int16Array(this.N * NH).fill(-1);
    for (let c = 0; c < this.N; c++) for (let k = 0; k < NH; k++) {
      const dx = Math.round(Math.cos(this.yaw[k])), dz = Math.round(Math.sin(this.yaw[k]));
      const v = key.get(Math.round(this.cells[2 * c] * 2 + dx) + "," + Math.round(this.cells[2 * c + 1] * 2 + dz));
      if (v !== undefined) nb[c * NH + k] = v;
    }
    return nb;
  }

  // ---- free roam: the 5 cm walking map and the 10 cm sight cubes (see walkmap.py)
  walkable(x, z) {
    const m = this.meta.walk; if (!m) return true;
    const i = Math.floor((x - m.lo[0]) / m.res), k = Math.floor((z - m.lo[1]) / m.res);
    if (i < 0 || k < 0 || i >= m.nx || k >= m.nz) return false;
    const b = i * m.nz + k; return (this.walkBits[b >> 3] >> (7 - (b & 7))) & 1;
  }
  solidAt(x, y, z) {
    const m = this.meta.walk; if (!m) return false;
    const v = m.sight, i = Math.floor((x - m.lo[0]) / v.res), j = Math.floor((y - FLOOR) / v.res), k = Math.floor((z - m.lo[1]) / v.res);
    if (i < 0 || j < 0 || k < 0 || i >= v.nx || j >= v.ny || k >= v.nz) return false;
    const b = (i * v.ny + j) * v.nz + k; return (this.sightBits[b >> 3] >> (7 - (b & 7))) & 1;
  }
  // is the straight line from a to b free of the scan? (the last `skipEnd` metres are not checked)
  lineClear(a, b, skipEnd = 0.2, skipStart = 0.1) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(d[0], d[1], d[2]);
    for (let t = skipStart; t < L - skipEnd; t += 0.05) {
      const f = t / L;
      if (this.solidAt(a[0] + d[0] * f, a[1] + d[1] * f, a[2] + d[2] * f)) return false;
    }
    return true;
  }
  nearestOpen(x, z) {
    let best = this.start, bd = 1e9;
    for (let i = 0; i < this.N; i++) { if (!this.open[i]) continue; const d = (this.cells[2 * i] - x) ** 2 + (this.cells[2 * i + 1] - z) ** 2; if (d < bd) { bd = d; best = i; } }
    return best;
  }

  nearest(x, z) {
    let best = 0, bd = 1e9;
    for (let i = 0; i < this.N; i++) { const d = (this.cells[2 * i] - x) ** 2 + (this.cells[2 * i + 1] - z) ** 2; if (d < bd) { bd = d; best = i; } }
    return best;
  }

  // the steps a paint sheet at (cell, orientation) stands across
  stroke_cuts(cell, o) {
    const k = cell * NH + o;
    if (this.cuts.has(k)) return this.cuts.get(k);
    const n = [Math.cos(this.yaw[o]), Math.sin(this.yaw[o])], t = [-n[1], n[0]];
    const cx = this.cellX(cell) + STROKE_GAP * n[0], cz = this.cellZ(cell) + STROKE_GAP * n[1];
    const a0 = [cx - (t[0] * STROKE_WIDTH) / 2, cz - (t[1] * STROKE_WIDTH) / 2], a1 = [cx + (t[0] * STROKE_WIDTH) / 2, cz + (t[1] * STROKE_WIDTH) / 2];
    const out = [];
    for (let c = 0; c < this.N; c++) {
      if (Math.hypot(this.cellX(c) - cx, this.cellZ(c) - cz) >= 1.0) continue;
      for (let h = 0; h < NH; h++) {
        const nbc = this.fwd[c * NH + h];
        if (nbc !== c && crosses([this.cellX(c), this.cellZ(c)], [this.cellX(nbc), this.cellZ(nbc)], a0, a1)) out.push([c, h]);
      }
    }
    this.cuts.set(k, out);
    return out;
  }
}

function crosses(p0, p1, q0, q1) {
  const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return o(p0, p1, q0) !== o(p0, p1, q1) && o(q0, q1, p0) !== o(q0, q1, p1);
}

// ------------------------------------------------------------------ splats

export class Splats {
  constructor(n) {
    this.n = n;
    this.xyz = new Float32Array(3 * n); this.cov = new Float32Array(9 * n); this.alpha = new Float32Array(n).fill(0.99);
    this.rgb = new Float32Array(3 * n); this.body = new Uint8Array(n); this.stroke = new Int16Array(n).fill(-1); this.alive = new Uint8Array(n).fill(1);
  }
}

// the small hider: the white figure at 0.45 size with its feet at pos, facing `face` or turning to face `toward`
export function smallBody(fig, pos, face, squash, toward, scale = RULES.scale) {
  const yaw = Number.isNaN(face) ? Math.atan2(toward[1] - pos[2], toward[0] - pos[0]) : face;
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const M = [-s, 0, c, 0, 1, 0, c, 0, s];                      // symmetric, so M = M^T
  const d = [scale, scale * squash, scale];
  const n = fig.xyz.length / 3, xyz = new Float32Array(3 * n), cov = new Float32Array(9 * n);
  for (let i = 0; i < n; i++) {
    const x = [fig.xyz[3 * i] * d[0], fig.xyz[3 * i + 1] * d[1], fig.xyz[3 * i + 2] * d[2]];
    for (let j = 0; j < 3; j++) xyz[3 * i + j] = x[0] * M[j] + x[1] * M[3 + j] + x[2] * M[6 + j] + pos[j];
    // cov' = M D C D M
    const C = fig.cov.subarray(9 * i, 9 * i + 9), A = new Array(9);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) A[3 * a + b] = d[a] * C[3 * a + b] * d[b];
    const T = new Array(9);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let v = 0; for (let k = 0; k < 3; k++) v += M[3 * a + k] * A[3 * k + b]; T[3 * a + b] = v; }
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let v = 0; for (let k = 0; k < 3; k++) v += T[3 * a + k] * M[3 * k + b]; cov[9 * i + 3 * a + b] = v; }
  }
  return { xyz, cov };
}

// what the empty apartment shows behind each point, seen from `cell` (the blend colour)
export function colourBehind(w, pts, cell) {
  const n = pts.length / 3, out = new Float32Array(3 * n), ex = w.eyes[3 * cell], ey = w.eyes[3 * cell + 1], ez = w.eyes[3 * cell + 2];
  for (let i = 0; i < n; i++) {
    const dx = pts[3 * i] - ex, dy = pts[3 * i + 1] - ey, dz = pts[3 * i + 2] - ez;
    let k = Math.round(Math.atan2(dz, dx) / ((2 * Math.PI) / NH)); k = ((k % NH) + NH) % NH;
    const R = w.R[k];
    const px = R[0] * dx + R[1] * dy + R[2] * dz, py = R[3] * dx + R[4] * dy + R[5] * dz, pz = R[6] * dx + R[7] * dy + R[8] * dz;
    const u = Math.min(W - 1, Math.max(0, Math.floor((FX * px) / pz + W / 2))), v = Math.min(H - 1, Math.max(0, Math.floor((FX * py) / pz + H / 2)));
    const p = w.view(cell, k) + v * W + u;
    for (let j = 0; j < 3; j++) out[3 * i + j] = w.photo[3 * p + j] / 255;
  }
  return out;
}

export function viewpoint(w, cell, o) {
  let best = -1, bs = 1e9;
  for (let j = 0; j < w.N; j++) {
    if (!w.los[cell * w.N + j] || w.tile_of[j] < 0) continue;
    const d = w.dist[cell * w.N + j], off = wrapAngle(w.angle[cell * w.N + j] - w.yaw[o]);
    if (d < 1.0 || d > 3.5 || Math.abs(off) > Math.PI / 8 + 1e-6) continue;
    const sc = Math.abs(d - 2.5) + Math.abs(off);
    if (sc < bs) { bs = sc; best = j; }
  }
  return best < 0 || w.tile_of[cell] < 0 ? (w.tile_of[cell] >= 0 ? cell : best < 0 ? w.start : best) : best;
}

export function strokeCentre(w, cell, o) {
  return [w.cellX(cell) + STROKE_GAP * Math.cos(w.yaw[o]), w.cellZ(cell) + STROKE_GAP * Math.sin(w.yaw[o])];
}

// one sheet of paint: 10 x 30 flat splats standing 0.3 m in front of `cell`, facing direction o
export function strokeSplats(w, cell, o, mode) {
  const n = [Math.cos(w.yaw[o]), Math.sin(w.yaw[o])], t = [-n[1], n[0]];
  const c = strokeCentre(w, cell, o);
  const su = STROKE_WIDTH / ACROSS, sy = STROKE_HEIGHT / UPN;
  const xyz = new Float32Array(PER_STROKE * 3);
  let i = 0;
  for (let r = 0; r < UPN; r++) for (let q = 0; q < ACROSS; q++) {
    const u = (q + 0.5) * su - STROKE_WIDTH / 2, y = FLOOR + (r + 0.5) * sy;
    xyz[3 * i] = c[0] + u * t[0]; xyz[3 * i + 1] = y; xyz[3 * i + 2] = c[1] + u * t[1]; i++;
  }
  // axes: along the sheet, up, facing; sizes (0.7 su, 0.7 sy, 0.004)
  const A = [t[0], 0, n[0], 0, 1, 0, t[1], 0, n[1]], s2 = [(0.7 * su) ** 2, (0.7 * sy) ** 2, 0.004 ** 2];
  const cov = new Float32Array(9);
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let v = 0; for (let k = 0; k < 3; k++) v += A[3 * a + k] * s2[k] * A[3 * b + k]; cov[3 * a + b] = v; }
  const rgb = mode === BLEND ? colourBehind(w, xyz, viewpoint(w, cell, o)) : new Float32Array(PER_STROKE * 3).map((_, j) => ORANGE[j % 3]);
  return { xyz, cov, rgb, axes: { t, n, sizes: [0.7 * su, 0.7 * sy, 0.004] } };
}

// ------------------------------------------------------------------ the renderer the agents see with

export function draw(w, cell, heading, S) {
  const R = w.R[heading], ex = w.eyes[3 * cell], ey = w.eyes[3 * cell + 1], ez = w.eyes[3 * cell + 2];
  const items = [];
  for (let i = 0; i < S.n; i++) {
    if (!S.alive[i]) continue;
    const dx = S.xyz[3 * i] - ex, dy = S.xyz[3 * i + 1] - ey, dz = S.xyz[3 * i + 2] - ez;
    const px = R[0] * dx + R[1] * dy + R[2] * dz, py = R[3] * dx + R[4] * dy + R[5] * dz, z = R[6] * dx + R[7] * dy + R[8] * dz;
    if (z <= NEAR || Math.abs(px) >= (1.3 * z * (W / 2)) / FX || Math.abs(py) >= (1.3 * z * (H / 2)) / FX) continue;
    items.push([z, i, px, py]);
  }
  if (!items.length) return null;
  items.sort((a, b) => a[0] - b[0]);
  const T = new Float32Array(W * H).fill(1), diff = new Float32Array(W * H * 3), bodyw = new Float32Array(W * H);
  const base = w.view(cell, heading);
  const C2 = new Array(9);
  for (const [z, i, px, py] of items) {
    const C = S.cov.subarray(9 * i, 9 * i + 9);
    // C2 = R C R^T
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
      let v = 0;
      for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) v += R[3 * a + k] * C[3 * k + l] * R[3 * b + l];
      C2[3 * a + b] = v;
    }
    const j0 = FX / z, jx = (-FX * px) / (z * z), jy = (-FX * py) / (z * z);
    const a = j0 * j0 * C2[0] + 2 * j0 * jx * C2[2] + jx * jx * C2[8] + 0.3;
    const b = j0 * j0 * C2[1] + j0 * jy * C2[2] + j0 * jx * C2[5] + jx * jy * C2[8];
    const c = j0 * j0 * C2[4] + 2 * j0 * jy * C2[5] + jy * jy * C2[8] + 0.3;
    const det = Math.max(a * c - b * b, 1e-9), ca = c / det, cb = -b / det, cc = a / det, rad = 3 * Math.sqrt(Math.max(a, c));
    const mx = (FX * px) / z + W / 2, my = (FX * py) / z + H / 2;
    const x0 = Math.max(0, Math.floor(mx - rad)), x1 = Math.min(W - 1, Math.ceil(mx + rad));
    const y0 = Math.max(0, Math.floor(my - rad)), y1 = Math.min(H - 1, Math.ceil(my + rad));
    const op = S.alpha[i], isb = S.body[i];
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - my;
      for (let x = x0; x <= x1; x++) {
        const p = y * W + x, t = T[p];
        if (t < 0.003 || z >= w.depth[base + p]) continue;
        const dx = x + 0.5 - mx, q = ca * dx * dx + 2 * cb * dx * dy + cc * dy * dy;
        if (q > 9) continue;
        let al = op * Math.exp(-0.5 * q);
        if (al < 0.004) continue;
        if (al > 0.99) al = 0.99;
        const wt = t * al;
        diff[3 * p] += wt * S.rgb[3 * i]; diff[3 * p + 1] += wt * S.rgb[3 * i + 1]; diff[3 * p + 2] += wt * S.rgb[3 * i + 2];
        bodyw[p] += wt * isb;
        T[p] = t * (1 - al);
      }
    }
  }
  for (let p = 0; p < W * H; p++) {
    const k = (1 - T[p]) / 255, q = 3 * (base + p);
    diff[3 * p] -= k * w.photo[q]; diff[3 * p + 1] -= k * w.photo[q + 1]; diff[3 * p + 2] -= k * w.photo[q + 2];
  }
  return { diff, bodyw };
}

export function summarise(out, thr) {
  const wrong = new Float32Array(MAP_ROWS * MAP_COLS), mag = new Float32Array(MAP_ROWS * MAP_COLS);
  let body = 0;
  const per = 1 / (BLOCK * BLOCK);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, m = (Math.abs(out.diff[3 * p]) + Math.abs(out.diff[3 * p + 1]) + Math.abs(out.diff[3 * p + 2])) / 3;
    const blk = Math.floor(y / BLOCK) * MAP_COLS + Math.floor(x / BLOCK);
    if (m > thr) wrong[blk] += per;
    mag[blk] += m * per;
    if (out.bodyw[p] > 0.5) body++;
  }
  for (let i = 0; i < mag.length; i++) mag[i] = Math.min(1, mag[i] * 4);
  return { wrong, mag, body };
}

// ------------------------------------------------------------------ networks

export function mlpAct(P, obs, greedy = false) {
  const lin = (x, Wt, b) => {
    const nOut = b.length, h = new Float32Array(b);
    for (let i = 0; i < x.length; i++) { const xi = x[i]; if (xi === 0) continue; const row = i * nOut; for (let j = 0; j < nOut; j++) h[j] += xi * Wt[row + j]; }
    return h;
  };
  const h1 = lin(obs, P.W1, P.b1).map(Math.tanh), h2 = lin(h1, P.W2, P.b2).map(Math.tanh);
  const logits = lin(h2, P.Wp, P.bp), mx = Math.max(...logits);
  const p = logits.map((v) => Math.exp(v - mx)), sum = p.reduce((a, b) => a + b, 0);
  for (let i = 0; i < p.length; i++) p[i] /= sum;
  let a = 0;
  if (greedy) { for (let i = 1; i < p.length; i++) if (p[i] > p[a]) a = i; }
  else { let r = Math.random(); for (a = 0; a < p.length - 1; a++) { r -= p[a]; if (r < 0) break; } }
  return { action: a, probs: p };
}

// ------------------------------------------------------------------ the game

export class Game {
  constructor(world, figure, rules = RULES) { this.w = world; this.fig = figure; this.r = rules; this.others = []; }
  allGames() { return [this, ...this.others]; }
  allFound() { return this.allGames().every((g) => g.found); }

  reset(spot, strokes) {
    const w = this.w, r = this.r;
    this.spot = spot; this.path = [spot]; this.free = null;
    this.cell = w.start; this.heading = 0; this.t = 0;
    const parts = [], centres = [];
    this.strokes = [];
    this.bodyDir = null;
    for (const [cell, o0, mode] of strokes) if (mode === BODY_PAINT) this.bodyDir = ((o0 % NH) + NH) % NH;
    for (const [cell, o0, mode] of strokes.filter((s) => s[2] !== BODY_PAINT).slice(0, r.max_strokes)) {
      if (mode === NONE) continue;
      const o = ((o0 % NH) + NH) % NH, c = strokeCentre(w, cell, o);
      if (centres.some((q) => Math.hypot(c[0] - q[0], c[1] - q[1]) < r.stroke_spacing)) continue;
      centres.push(c);
      const st = strokeSplats(w, cell, o, mode);
      this.strokes.push({ cell, o, mode, cuts: w.stroke_cuts(cell, o), splats: st });
      parts.push(st);
    }
    const nb = this.fig.xyz.length / 3, n = nb + PER_STROKE * this.strokes.length;
    const S = (this.splats = new Splats(n));
    for (let i = 0; i < nb; i++) { S.body[i] = 1; S.rgb.set(this.fig.rgb.subarray(3 * i, 3 * i + 3), 3 * i); }
    if (this.bodyDir !== null) this.paintBody(this.bodyDir);
    this.strokes.forEach((st, k) => {
      const off = nb + k * PER_STROKE;
      S.xyz.set(st.splats.xyz, 3 * off); S.rgb.set(st.splats.rgb, 3 * off);
      for (let i = 0; i < PER_STROKE; i++) { S.cov.set(st.splats.cov, 9 * (off + i)); S.stroke[off + i] = k; }
    });
    this.nBody = nb;
    this.updateCuts();
    this.seenSpots = new Uint8Array(w.S); this.visited = new Uint8Array(w.N); this.noiseMap = new Float32Array(w.N);
    this.heard = null; this.found = false; this.destroyed = 0; this.shots = 0; this.seekerReturn = 0; this.moves = 0;
    this.lastShot = null;
    for (const o of this.others) o.seenSpots = this.seenSpots;
    return this.look();
  }

  // body paint: every body splat copies the empty room behind it, seen from about 2.5 m away in direction o
  paintBody(o) {
    const w = this.w, p = this.hiderPos(), a = this.hiderAnchor();
    const vp = viewpoint(w, a, o), toward = [w.cellX(vp), w.cellZ(vp)];
    const { xyz } = smallBody(this.fig, p.pos, p.face, p.squash, toward);
    const rgb = colourBehind(w, xyz, vp);
    this.splats.rgb.set(rgb, 0);
    this.bodyDir = o;
    // the paint only lines up with the room at the angle it was painted, so the body keeps that angle
    this.faceLock = { at: p.pos.slice(), floor: Number.isNaN(p.face), yaw: Number.isNaN(p.face) ? Math.atan2(toward[1] - p.pos[2], toward[0] - p.pos[0]) : p.face };
  }

  // where the hider is: its spot, or a free position (free-roam players)
  hiderPos() {
    if (this.free) return this.free;
    const w = this.w, s = this.spot;
    return { pos: [w.spot_pos[3 * s], w.spot_pos[3 * s + 1], w.spot_pos[3 * s + 2]], face: w.spot_face[s], squash: w.spot_squash[s], kind: w.spot_kind[s] };
  }
  hiderAnchor() { return this.free ? this.free.anchor : this.w.spot_anchor[this.spot]; }
  hiderDist(cell) {
    const p = this.hiderPos().pos, w = this.w;
    return Math.hypot(p[0] - w.cellX(cell), p[2] - w.cellZ(cell));
  }

  updateCuts() {
    const w = this.w, S = this.splats;
    this.cut = new Uint8Array(w.N * NH);
    const alive = new Array(this.strokes.length).fill(0);
    for (let i = this.nBody; i < S.n; i++) if (S.alive[i]) alive[S.stroke[i]]++;
    this.strokes.forEach((st, k) => { st.alive = alive[k]; if (alive[k] > this.r.solid_share * PER_STROKE) for (const [c, h] of st.cuts) this.cut[c * NH + h] = 1; });
  }

  get hiderReturn() { return -this.seekerReturn; }
  hiderTurn() { const s = this.r.hider_speed; return Math.floor((this.t + 1) * s) > Math.floor(this.t * s); }
  blocksSeeker(spot) { const k = this.free ? this.free.kind : this.w.spot_kind[spot]; return k === FLOOR_KIND || k === WALL_LOW; }
  forwardOpen() {
    const w = this.w, n = w.fwd[this.cell * NH + this.heading], k = this.cell * NH + this.heading;
    return n !== this.cell && !this.cut[k] && !this.others.some((o) => o.cut[k]);
  }

  // where a hider move would lead (or -1 when it cannot be made)
  moveTarget(move) {
    const w = this.w, s = this.spot, dest = w.spot_step[s * HIDER_ACTIONS + move];
    if (move === 0 || dest === s) return -1;
    const a = w.spot_anchor[s];
    if (move >= 1 && move <= NH && w.open[a] && w.fwd[a * NH + move - 1] !== a && this.cut[a * NH + move - 1]) return -1;
    if (w.spot_anchor[dest] === this.cell && this.blocksSeeker(dest)) return -1;
    return dest;
  }

  // one step: the seeker's action, and the hider's move (0 = stay) on the hider's turns
  step(action, hiderMove = 0, coMoves = null) {
    const w = this.w, r = this.r;
    let reward = -1 / r.max_steps;
    this.heard = null; this.lastShot = null;
    if (action === FORWARD) {
      const nxt = w.fwd[this.cell * NH + this.heading];
      if (this.forwardOpen() && !this.allGames().some((g) => !g.found && nxt === g.hiderAnchor() && g.blocksSeeker(g.spot))) this.cell = nxt;
    } else if (action === LEFT) this.heading = (this.heading + NH - 1) % NH;
    else if (action === RIGHT) this.heading = (this.heading + 1) % NH;
    else if (action === SHOOT && this.shots >= r.ammo) this.lastShot = { hit: "empty" };
    else if (action === SHOOT) {
      reward -= r.shot_price; this.shots++;
      for (const o of this.others) { o.cell = this.cell; o.heading = this.heading; }
      const caught = this.allGames().find((g) => !g.found && g.tag());
      if (caught) { caught.found = true; this.lastShot = { hit: "hider", game: caught }; }
      else {
        const n = this.shoot();
        this.lastShot = { hit: n ? "paint" : "nothing", burned: n };
        if (n) { this.destroyed += n; reward -= (r.stroke_price / PER_STROKE) * n; this.updateCuts(); }
      }
    }
    if (hiderMove && !this.found) this.hear(this.moveHider(hiderMove));
    if (coMoves) this.others.forEach((o, k) => { if (coMoves[k] && !o.found) { o.cell = this.cell; o.heading = this.heading; this.hear(o.moveHider(coMoves[k])); } });
    this.path.push(this.spot);
    this.t++;
    for (const o of this.others) { o.cell = this.cell; o.heading = this.heading; o.t = this.t; }
    const obs = this.look();
    if (this.lastShot?.hit === "hider") reward += r.found_bonus;
    this.seekerReturn += reward;
    return { obs, reward, done: this.allFound() || this.t >= r.max_steps };
  }

  // move this hider along its spot graph; returns what the seeker hears ([direction, distance]) or null
  moveHider(move) {
    const w = this.w, r = this.r, dest = this.moveTarget(move);
    if (dest < 0) return null;
    this.spot = dest; this.moves++;
    if (this.livePaint) this.paintBody(this.towardSeeker());
    const dx = w.spot_pos[3 * dest] - w.cellX(this.cell), dz = w.spot_pos[3 * dest + 2] - w.cellZ(this.cell), d = Math.hypot(dx, dz);
    if (d > r.noise_range) return null;
    let rel = (Math.atan2(dz, dx) - w.yaw[this.heading]) % (2 * Math.PI); if (rel < 0) rel += 2 * Math.PI;
    return { dir: Math.round(rel / ((2 * Math.PI) / NH)) % NH, d, cell: w.spot_anchor[dest] };
  }
  hear(h) {
    if (!h) return;
    if (!this.heard || h.d < this.heard[1]) this.heard = [h.dir, h.d];
    this.noiseMap[h.cell] = 1;
  }
  // live body paint: the direction (0..7) from this hider toward the seeker
  towardSeeker(sx, sz) {
    const w = this.w, p = this.hiderPos().pos;
    const x = sx ?? w.cellX(this.cell), z = sz ?? w.cellZ(this.cell);
    return ((Math.round(Math.atan2(z - p[2], x - p[0]) / (Math.PI / 4)) % NH) + NH) % NH;
  }
  // the head start: the hider moves on its own before the seeker opens its eyes (nobody hears it)
  headMove(move) {
    const dest = this.moveTarget(move);
    if (dest < 0) return false;
    this.spot = dest; this.moves++; this.path.push(dest);
    if (this.livePaint) this.paintBody(this.towardSeeker());
    return true;
  }

  // ---- free roam
  // the AI hider's turn when a person seeks: snap the person to the grid for the hider's eyes, then move
  freeTick(px, pz, yaw, move) {
    const w = this.w, r = this.r;
    this.cell = w.nearestOpen(px, pz);
    this.heading = ((Math.round(yaw / (Math.PI / 4)) % NH) + NH) % NH;
    for (let s = 0; s < w.S; s++) if (w.seen(this.cell, this.heading, s)) this.seenSpots[s] = 1;
    this.visited[this.cell] = 1;
    this.heard = null;
    let reward = -1 / r.max_steps;
    if (move && !this.found) {
      const dest = this.moveTarget(move);
      if (dest >= 0) {
        this.spot = dest; this.moves++;
        if (this.livePaint) this.paintBody(this.towardSeeker(px, pz));
        const dx = w.spot_pos[3 * dest] - px, dz = w.spot_pos[3 * dest + 2] - pz, d = Math.hypot(dx, dz);
        if (d <= r.noise_range) {
          let rel = (Math.atan2(dz, dx) - yaw) % (2 * Math.PI); if (rel < 0) rel += 2 * Math.PI;
          this.heard = [Math.round(rel / ((2 * Math.PI) / NH)) % NH, d];
        }
      }
    }
    this.path.push(this.spot);
    this.t++;
    this.seekerReturn += reward;
    return this.found || this.t >= r.max_steps;
  }

  // a person's shot from a free position: catch the hider, else burn the nearest paint in the spray
  freeShot(eye, yaw) {
    this.shots++; this.seekerReturn -= this.r.shot_price;
    return freeShotAll([this], eye, yaw);
  }
  inSpray(eye, yaw, x, z, range) {
    const half = Math.atan(this.r.shoot_half_width / FX), dx = x - eye[0], dz = z - eye[2], d = Math.hypot(dx, dz);
    return d <= range && Math.abs(wrapAngle(Math.atan2(dz, dx) - yaw)) <= half ? d : -1;
  }
  freeHitsHider(eye, yaw) {
    const w = this.w, r = this.r, p = this.hiderPos(), h = (this.fig.height || 1.72) * r.scale * p.squash;
    if (this.inSpray(eye, yaw, p.pos[0], p.pos[2], r.tag_range) < 0) return false;
    for (const f of [0.85, 0.5, 0.15]) {
      const pt = [p.pos[0], p.pos[1] + f * h, p.pos[2]];
      if (w.lineClear(eye, pt, 0.25) && !this.sheetBetween(eye, pt)) return true;
    }
    return false;
  }
  freePaintHits(eye, yaw) {
    const w = this.w, S = this.splats, hits = [];
    for (let i = this.nBody; i < S.n; i++) {
      if (!S.alive[i]) continue;
      const d = this.inSpray(eye, yaw, S.xyz[3 * i], S.xyz[3 * i + 2], this.r.shoot_range);
      if (d >= 0) hits.push([i, d]);
    }
    hits.sort((a, b) => a[1] - b[1]);
    const first = hits.find(([i]) => w.lineClear(eye, [S.xyz[3 * i], S.xyz[3 * i + 1], S.xyz[3 * i + 2]], 0.1));
    return { hits, first: first ? first[1] : Infinity };
  }
  burnHits(hits, upTo) {
    let n = 0;
    for (const [i, d] of hits) if (d <= upTo) { this.splats.alive[i] = 0; n++; }
    if (n) { this.destroyed += n; this.seekerReturn -= (this.r.stroke_price / PER_STROKE) * n; this.updateCuts(); }
    return n;
  }

  // does a standing paint sheet (still more than half there) cut the line from a to b, seen from above?
  sheetBetween(a, b) {
    const w = this.w;
    for (const st of this.strokes) {
      if (st.alive <= this.r.solid_share * PER_STROKE) continue;
      const n = [Math.cos(w.yaw[st.o]), Math.sin(w.yaw[st.o])], c = strokeCentre(w, st.cell, st.o), t = [-n[1], n[0]];
      const q0 = [c[0] - (t[0] * STROKE_WIDTH) / 2, c[1] - (t[1] * STROKE_WIDTH) / 2], q1 = [c[0] + (t[0] * STROKE_WIDTH) / 2, c[1] + (t[1] * STROKE_WIDTH) / 2];
      if (crosses([a[0], a[2]], [b[0], b[2]], q0, q1)) return true;
    }
    return false;
  }

  // the AI seeker's step when a person hides: as step(), with noise from the person's own movement
  freeHiderStep(action, moved, coMoves = null) {
    const w = this.w, r = this.r;
    const res = this.step(action, 0, coMoves);
    if (moved && !this.found) {
      const p = this.hiderPos().pos, dx = p[0] - w.cellX(this.cell), dz = p[2] - w.cellZ(this.cell), d = Math.hypot(dx, dz);
      if (d <= r.noise_range) {
        let rel = (Math.atan2(dz, dx) - w.yaw[this.heading]) % (2 * Math.PI); if (rel < 0) rel += 2 * Math.PI;
        if (!this.heard || d < this.heard[1]) this.heard = [Math.round(rel / ((2 * Math.PI) / NH)) % NH, d];
        this.noiseMap[this.free.anchor] = 1;
        res.obs = this.observation(this.maps);      // hear it on this step
      }
    }
    return res;
  }

  placeBody() {
    const w = this.w, p = this.hiderPos();
    const { xyz, cov } = smallBody(this.fig, p.pos, p.face, p.squash, [w.cellX(this.cell), w.cellZ(this.cell)]);
    this.splats.xyz.set(xyz, 0); this.splats.cov.set(cov, 0);
  }

  tag() {
    const w = this.w, r = this.r;
    if (this.hiderDist(this.cell) > r.tag_range) return false;
    this.placeBody();
    const out = draw(w, this.cell, this.heading, this.splats);
    if (!out) return false;
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.abs(x + 0.5 - W / 2) < r.shoot_half_width && out.bodyw[y * W + x] > 0.5) n++;
    return n >= r.tag_pixels;
  }

  shoot() {
    if (this.others.length) {
      const per = this.allGames().map((g) => { g.cell = this.cell; g.heading = this.heading; return g.paintHits(); });
      const zmin = Math.min(...per.flat().map((h) => h[1]));
      if (!Number.isFinite(zmin)) return 0;
      let n = 0;
      this.allGames().forEach((g, k) => {
        let m = 0;
        for (const [i, z] of per[k]) if (z <= zmin + this.r.shoot_depth) { g.splats.alive[i] = 0; m++; }
        if (m && g !== this) g.updateCuts();
        n += m;
      });
      return n;
    }
    const hits = this.paintHits();
    if (!hits.length) return 0;
    const zmin = Math.min(...hits.map((h) => h[1]));
    let n = 0;
    for (const [i, z] of hits) if (z <= zmin + this.r.shoot_depth) { this.splats.alive[i] = 0; n++; }
    return n;
  }
  paintHits() {
    const w = this.w, r = this.r, S = this.splats, R = w.R[this.heading];
    const ex = w.eyes[3 * this.cell], ey = w.eyes[3 * this.cell + 1], ez = w.eyes[3 * this.cell + 2], base = w.view(this.cell, this.heading);
    const hits = [];
    for (let i = this.nBody; i < S.n; i++) {
      if (!S.alive[i]) continue;
      const dx = S.xyz[3 * i] - ex, dy = S.xyz[3 * i + 1] - ey, dz = S.xyz[3 * i + 2] - ez;
      const px = R[0] * dx + R[1] * dy + R[2] * dz, py = R[3] * dx + R[4] * dy + R[5] * dz, z = R[6] * dx + R[7] * dy + R[8] * dz;
      const zc = Math.max(z, 1e-3), u = (FX * px) / zc + W / 2, v = (FX * py) / zc + H / 2;
      if (z <= 0.15 || z > r.shoot_range || Math.abs(u - W / 2) >= r.shoot_half_width) continue;
      const ui = Math.min(W - 1, Math.max(0, Math.floor(u))), vi = Math.min(H - 1, Math.max(0, Math.floor(v)));
      if (z < w.depth[base + vi * W + ui] + 0.1) hits.push([i, z]);
    }
    return hits;
  }

  look() {
    const w = this.w;
    for (let s = 0; s < w.S; s++) if (w.seen(this.cell, this.heading, s)) this.seenSpots[s] = 1;
    this.visited[this.cell] = 1;
    for (const o of this.others) { o.cell = this.cell; o.heading = this.heading; o.placeBody(); }
    this.placeBody();
    const out = draw(w, this.cell, this.heading, this.others.length ? mergeSplats(this.allGames()) : this.splats);
    let maps = new Float32Array(N_MAPS);
    if (out) {
      const sm = summarise(out, this.r.wrong_threshold);
      maps.set(sm.wrong, 0); maps.set(sm.mag, 48); this.bodyPixels = sm.body; this.diff = out.diff;
    } else { this.diff = null; this.bodyPixels = 0; }
    this.maps = maps;
    const obs = this.observation(maps);
    for (let i = 0; i < w.N; i++) this.noiseMap[i] *= 0.7;
    return obs;
  }

  observation(maps) {
    const w = this.w, N = w.N, S = w.S;
    const unseen = new Float32Array(N);
    for (let s = 0; s < S; s++) if (!this.seenSpots[s]) unseen[w.spot_anchor[s]] += 1;
    this.unseenCell = unseen;
    // local 9 x 9 patch
    const patch = new Float32Array(LOCAL_CH * LOCAL_N), li = (this.cell * NH + this.heading) * LOCAL_N;
    for (let k = 0; k < LOCAL_N; k++) {
      const c = w.local[li + k];
      if (c < 0) continue;
      patch[k] = w.open[c] ? 1 : 0;
      patch[LOCAL_N + k] = unseen[c] / Math.max(w.spot_count[c], 1);
      patch[2 * LOCAL_N + k] = this.visited[c];
      patch[3 * LOCAL_N + k] = this.noiseMap[c];
    }
    // directions: unseen spots within 8 m, and walking steps to the nearest cell with unseen spots
    const g = new Float32Array(GLOBALS), sec = (this.cell * NH + this.heading) * N;
    const dmin = new Float32Array(NH).fill(40);
    for (let j = 0; j < N; j++) {
      const k = w.sector[sec + j];
      if (w.dist[this.cell * N + j] <= 8.0) g[k] += unseen[j] / 20;
      if (unseen[j] > 0) dmin[k] = Math.min(dmin[k], Math.min(w.cell_approach[this.cell * N + j], 40));
    }
    for (let k = 0; k < NH; k++) { g[k] = Math.min(g[k], 2); g[8 + k] = dmin[k] / 40; }
    g[16] = this.forwardOpen() ? 1 : 0;
    g[17] = this.t / this.r.max_steps;
    if (this.heard) { g[18] = 1; g[19 + this.heard[0]] = 1; g[27] = this.heard[1] / this.r.noise_range; }
    g[28] = Math.min(this.shots, 20) / 20;
    const o = new Float32Array(patch.length + GLOBALS + N_MAPS);
    o.set(patch, 0); o.set(g, patch.length); o.set(maps, patch.length + GLOBALS);
    return o;
  }

  moverObservation() {
    const w = this.w, r = this.r, s = this.spot, S = w.S, N = w.N;
    const o = new Float32Array(MOVER_G + HIDER_ACTIONS * MOVER_A);
    const dx = w.spot_pos[3 * s] - w.cellX(this.cell), dz = w.spot_pos[3 * s + 2] - w.cellZ(this.cell);
    const ang = Math.atan2(dz, dx) - w.yaw[this.heading];
    const appr = (d) => Math.min(w.cell_approach[this.cell * N + w.spot_anchor[d]], 40) / 40;
    o[0] = this.t / r.max_steps; o[1] = Math.hypot(dx, dz) / 8; o[2] = appr(s); o[3] = Math.cos(ang); o[4] = Math.sin(ang);
    o[5] = w.seen(this.cell, this.heading, s); o[6] = this.seenSpots[s]; o[7 + w.spot_kind[s]] = 1;
    o[12] = w.spot_height[s] / 2; o[13] = w.exposure[s] * 5;
    if (this.strokes.length) { let a = 0, n = 0; for (let i = this.nBody; i < this.splats.n; i++) { a += this.splats.alive[i]; n++; } o[14] = a / n; }
    o[15] = w.los[this.cell * N + w.spot_anchor[s]];
    for (let m = 0; m < HIDER_ACTIONS; m++) {
      const d = w.spot_step[s * HIDER_ACTIONS + m], f = MOVER_G + m * MOVER_A;
      o[f] = d !== s || m === 0 ? 1 : 0; o[f + 1] = w.seen(this.cell, this.heading, d); o[f + 2] = this.seenSpots[d];
      o[f + 3] = w.spotDist[this.cell * S + d] / 8; o[f + 4] = appr(d); o[f + 5 + w.spot_kind[d]] = 1;
      o[f + 10] = w.exposure[d] * 5; o[f + 11] = w.spot_height[d] / 2;
    }
    return o;
  }

  // the AI's picture: stored photo plus what was drawn, 64 x 48 RGBA bytes
  viewImage() {
    const w = this.w, base = w.view(this.cell, this.heading), img = new Uint8ClampedArray(W * H * 4);
    for (let p = 0; p < W * H; p++) {
      for (let j = 0; j < 3; j++) img[4 * p + j] = w.photo[3 * (base + p) + j] + (this.diff ? this.diff[3 * p + j] * 255 : 0);
      img[4 * p + 3] = 255;
    }
    return img;
  }
}

// a hider plan's strokes as splats for the 3D view: scales and rotations from each covariance
export function covToSplat(C) {
  // Jacobi eigen decomposition of a symmetric 3 x 3 matrix
  const a = [[C[0], C[1], C[2]], [C[3], C[4], C[5]], [C[6], C[7], C[8]]], V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-14) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
    }
  }
  const det = V[0][0] * (V[1][1] * V[2][2] - V[1][2] * V[2][1]) - V[0][1] * (V[1][0] * V[2][2] - V[1][2] * V[2][0]) + V[0][2] * (V[1][0] * V[2][1] - V[1][1] * V[2][0]);
  if (det < 0) for (let k = 0; k < 3; k++) V[k][2] *= -1;
  const scales = [0, 1, 2].map((i) => Math.sqrt(Math.max(a[i][i], 1e-10)));
  return { scales, quat: matToQuat(V) };
}

export function matToQuat(m) {   // columns are the axes; returns x, y, z, w
  const tr = m[0][0] + m[1][1] + m[2][2];
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (m[2][1] - m[1][2]) / s; y = (m[0][2] - m[2][0]) / s; z = (m[1][0] - m[0][1]) / s; }
  else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2; w = (m[2][1] - m[1][2]) / s; x = s / 4; y = (m[0][1] + m[1][0]) / s; z = (m[0][2] + m[2][0]) / s; }
  else if (m[1][1] > m[2][2]) { const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2; w = (m[0][2] - m[2][0]) / s; x = (m[0][1] + m[1][0]) / s; y = s / 4; z = (m[1][2] + m[2][1]) / s; }
  else { const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2; w = (m[1][0] - m[0][1]) / s; x = (m[0][2] + m[2][0]) / s; y = (m[1][2] + m[2][1]) / s; z = s / 4; }
  return [x, y, z, w];
}
