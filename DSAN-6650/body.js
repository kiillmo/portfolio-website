// The v5 hider body: one small mannequin made in Blender (blender/poses.py -> agents/body.json). Its splats are tied to
// 11 bones; six poses and a walk cycle say where each bone goes. Every body part has a front and a back half that are
// painted separately, the same split the rules use (cont.js: body[patch][side]).
//
// Drawing: one Spark mesh per bone, so a pose change or a step only moves 11 objects; a mesh is rebuilt only when the
// paint on its body part changes.

const POSE_ORDER = ["stand", "crouch", "curl", "wall", "stretch", "flat"];
const WALKS = [true, false, false, false, true, false];        // poses that walk; the others shuffle along
const dec = (b64, T) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new T(u.buffer); };

// what every body shares: splats in their bones' frames, which half each splat is on, and the bone placements per pose
export function bodyKit(doc, { THREE, Spark, covToSplat }) {
  const n = doc.splats.n, bone = dec(doc.splats.bone, Uint8Array), xyz = dec(doc.splats.xyz, Float32Array);
  const cov = dec(doc.splats.cov, Float32Array), shade = dec(doc.splats.shade, Float32Array);
  const NB = doc.bones.length, patchOf = doc.bones.map((b) => doc.patches.indexOf(b.patch));
  const side = new Uint8Array(n), perBone = Array.from({ length: NB }, () => []), decomp = new Array(n);
  for (let i = 0; i < n; i++) {
    side[i] = xyz[3 * i] >= 0 ? 0 : 1;                           // in front of its bone (x is forward): front half
    perBone[bone[i]].push(i);
    decomp[i] = covToSplat(cov.subarray(9 * i, 9 * i + 9));
  }
  const toQP = (arr) => arr.map(([qx, qy, qz, qw, px, py, pz]) => ({ q: new THREE.Quaternion(qx, qy, qz, qw), p: new THREE.Vector3(px, py, pz) }));
  const poses = POSE_ORDER.map((name) => toQP(doc.poses[name]));
  const walk = doc.walk.map(toQP);
  const kit = { THREE, Spark, n, NB, bone, xyz, cov, shade, side, patchOf, perBone, decomp, poses, walk, measure: doc.measure };
  // whole-body figures per pose (figure units, facing +x), for the parts of the page that still want one splat list
  const v = new THREE.Vector3(), m = new THREE.Matrix3(), M4 = new THREE.Matrix4();
  kit.figs = {};
  POSE_ORDER.forEach((name, k) => {
    const X = new Float32Array(3 * n), C = new Float32Array(9 * n);
    for (let i = 0; i < n; i++) {
      const b = poses[k][bone[i]];
      v.set(xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]).applyQuaternion(b.q).add(b.p);
      X[3 * i] = v.x; X[3 * i + 1] = v.y; X[3 * i + 2] = v.z;
      m.setFromMatrix4(M4.makeRotationFromQuaternion(b.q));
      const R = m.elements, S = cov.subarray(9 * i, 9 * i + 9);     // column-major R; cov rows are row-major
      for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) {
        let s = 0;
        for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) s += R[3 * a + p] * S[3 * a + c] * R[3 * c + q];
        C[9 * i + 3 * p + q] = s;
      }
    }
    kit.figs[name] = { xyz: X, cov: C, rgb: new Float32Array(3 * n).fill(0.92), height: doc.measure[name].height, name: "pose-" + name };
  });
  return kit;
}

export class PosedBody {
  constructor(kit, { scale = 0.45 } = {}) {
    const { THREE } = kit;
    this.k = kit; this.scale = scale;
    this.root = new THREE.Group();
    this.bones = []; this.meshes = []; this.sparks = []; this.keys = [];
    this.cur = kit.poses[0].map((b) => ({ q: b.q.clone(), p: b.p.clone() }));
    this.pose = 0; this.walkPhase = 0; this.lastPos = null; this.speed = 0;
    for (let b = 0; b < kit.NB; b++) {
      const g = new THREE.Group();
      this.root.add(g); this.bones.push(g); this.meshes.push(null); this.keys.push("");
      // a sparkle layer (a quarter of the bone's splats in white) that flickers while fresh paint or a new pose shimmers
      const idx = kit.perBone[b].filter((_, j) => j % 4 === 0);
      const sp = this._mesh(idx, () => [1, 1, 1], 0.9);
      sp.visible = false; g.add(sp); this.sparks.push(sp);
    }
    this.place(1);
  }
  _mesh(idx, colourOf, alpha = 0.99) {
    const { THREE, Spark, xyz, decomp } = this.k;
    const v = new THREE.Vector3(), s = new THREE.Vector3(), q = new THREE.Quaternion(), c = new THREE.Color();
    return new Spark.SplatMesh({
      constructSplats: (splats) => {
        for (const i of idx) {
          const { scales, quat } = decomp[i], col = colourOf(i);
          v.set(xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]); s.set(scales[0], scales[1], scales[2]); q.set(quat[0], quat[1], quat[2], quat[3]);
          c.r = col[0]; c.g = col[1]; c.b = col[2];
          splats.pushSplat(v, s, q, alpha, c);
        }
      },
    });
  }
  // body: [patch][side] -> rgb 0..1 (cont.js ContGame.body[h])
  setColours(body) {
    const k = this.k;
    for (let b = 0; b < k.NB; b++) {
      const pc = body[k.patchOf[b]], key = pc.map((c) => c.map((v) => v.toFixed(3)).join(",")).join("|");
      if (key === this.keys[b]) continue;
      if (this.meshes[b]) { this.bones[b].remove(this.meshes[b]); this.meshes[b].dispose?.(); }
      const m = this._mesh(k.perBone[b], (i) => { const c = pc[k.side[i]], sh = k.shade[i]; return [c[0] * sh, c[1] * sh, c[2] * sh]; });
      this.bones[b].add(m); this.meshes[b] = m; this.keys[b] = key;
    }
  }
  setPose(k) { this.pose = k; }
  // feet at pos, facing yaw (forward = (cos yaw, sin yaw) on the floor), squash shrinks the height (a low spot)
  setPlace(pos, yaw, squash = 1, snap = false) {
    this.root.position.set(pos[0], pos[1], pos[2]);
    this.yawGoal = yaw;
    if (snap || this.yawNow === undefined) this.yawNow = yaw;
    this.root.rotation.set(0, -this.yawNow, 0);
    this.root.scale.set(this.scale, this.scale * squash, this.scale);
  }
  // move the bones a little toward the pose (or the walk, while moving); k = 1 jumps straight there
  place(k) {
    const kit = this.k, walking = WALKS[this.pose] && this.speed > 0.08;
    let target = kit.poses[this.pose];
    if (walking) {
      const W = kit.walk, f = (((this.walkPhase % 1) + 1) % 1) * W.length, i0 = Math.floor(f) % W.length, i1 = (i0 + 1) % W.length, a = f - Math.floor(f);
      target = W[i0].map((b, j) => ({ q: b.q.clone().slerp(W[i1][j].q, a), p: b.p.clone().lerp(W[i1][j].p, a) }));
      if (this.pose !== 0) {        // stretch tall walks with its arms up: walk legs, pose arms and head
        const P = kit.poses[this.pose];
        target = target.map((b, j) => (j >= 2 && j <= 6 ? { q: P[j].q, p: b.p } : b));
      }
    }
    for (let j = 0; j < kit.NB; j++) {
      this.cur[j].q.slerp(target[j].q, k); this.cur[j].p.lerp(target[j].p, k);
      this.bones[j].position.copy(this.cur[j].p); this.bones[j].quaternion.copy(this.cur[j].q);
    }
  }
  // per frame: dt in seconds, the body's feet now (to see how fast it is going), shimmer 0..1
  update(dt, pos, shimmer = 0) {
    if (this.lastPos && dt > 0) {
      const d = Math.hypot(pos[0] - this.lastPos[0], pos[2] - this.lastPos[2]);
      this.speed += (Math.min(3, d / dt) - this.speed) * (1 - Math.exp(-dt * 8));
      this.walkPhase += d * 1.35;                       // about one step pair every 0.75 m of a small body
    }
    this.lastPos = pos.slice();
    if (this.yawGoal !== undefined) {                 // turn smoothly (the rules turn bodies in 0.25 s steps)
      const d = Math.atan2(Math.sin(this.yawGoal - this.yawNow), Math.cos(this.yawGoal - this.yawNow));
      this.yawNow += d * (1 - Math.exp(-dt * 12));
      this.root.rotation.set(0, -this.yawNow, 0);
    }
    this.place(1 - Math.exp(-dt * 11));
    for (const s of this.sparks) s.visible = shimmer > 0 && Math.random() < 0.25 + 0.5 * shimmer;
  }
  dispose() {
    for (const m of this.meshes.concat(this.sparks)) m?.dispose?.();
    this.root.parent?.remove(this.root);
  }
}
