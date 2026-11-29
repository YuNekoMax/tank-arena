'use strict';
// ===== Tank Trouble AI v2 =====
// 结构参考 Gemini 版：优先级 躲弹 > 脱困 > 导航/战斗，平时行为简单可预测。
// 保留：全局 BFS、精确弹道模拟(含反弹/炮弹年龄)、反弹瞄准、道具拾取。

const TAU = Math.PI * 2;
const NOOP = { up: false, down: false, left: false, right: false, fire: false };
const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
let R = null; // 本轮地图
let M = null; // 本轮记忆

function angDiff(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  return d;
}

// ---------------- 地图 ----------------
function initRound(state) {
  const A = state.arena, cell = A.cell || 40;
  const cols = Math.max(1, Math.round(A.width / cell));
  const rows = Math.max(1, Math.round(A.height / cell));
  const walls = [];
  for (const w of A.walls) walls.push({ x: w.x, y: w.y, w: w.w, h: w.h });
  const buckets = [];
  for (let i = 0; i < cols * rows; i++) buckets.push([]);
  const MG = 13;
  for (const w of walls) {
    const x0 = Math.max(0, Math.floor((w.x - MG) / cell));
    const x1 = Math.min(cols - 1, Math.floor((w.x + w.w + MG) / cell));
    const y0 = Math.max(0, Math.floor((w.y - MG) / cell));
    const y1 = Math.min(rows - 1, Math.floor((w.y + w.h + MG) / cell));
    for (let cy = y0; cy <= y1; cy++)
      for (let cx = x0; cx <= x1; cx++) buckets[cy * cols + cx].push(w);
  }
  const open = new Uint8Array(cols * rows * 4);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      for (let d = 0; d < 4; d++) {
        const nx = cx + DX[d], ny = cy + DY[d];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const x1 = (cx + 0.5) * cell, y1 = (cy + 0.5) * cell;
        const x2 = (nx + 0.5) * cell, y2 = (ny + 0.5) * cell;
        const minx = Math.min(x1, x2) - 1, maxx = Math.max(x1, x2) + 1;
        const miny = Math.min(y1, y2) - 1, maxy = Math.max(y1, y2) + 1;
        let blocked = false;
        for (const w of walls) {
          if (w.x < maxx && w.x + w.w > minx && w.y < maxy && w.y + w.h > miny) { blocked = true; break; }
        }
        if (!blocked) open[(cy * cols + cx) * 4 + d] = 1;
      }
    }
  }
  R = { round: state.round, cell, cols, rows, walls, buckets, open };
  M = {
    tracked: [], lastFrame: -1, hist: [], esc: 0, escTh: 0, escTd: 1, lastThrust: 0,
    bankTicks: 0, bankIgnore: 0, puId: -1
  };
}

function cellX(x) { const c = Math.floor(x / R.cell); return c < 0 ? 0 : c >= R.cols ? R.cols - 1 : c; }
function cellY(y) { const c = Math.floor(y / R.cell); return c < 0 ? 0 : c >= R.rows ? R.rows - 1 : c; }
function bucketAt(x, y) { return R.buckets[cellY(y) * R.cols + cellX(x)]; }

function bulletHit(x, y) {
  const bk = bucketAt(x, y);
  for (let i = 0; i < bk.length; i++) {
    const w = bk[i];
    if (x > w.x - 2.5 && x < w.x + w.w + 2.5 && y > w.y - 2.5 && y < w.y + w.h + 2.5) return true;
  }
  return false;
}

function stepBullet(b) { // 1 物理帧 = 3 子步；返回反弹次数
  let n = 0;
  for (let s = 0; s < 3; s++) {
    let nx = b.x + b.vx / 3;
    if (bulletHit(nx, b.y)) { b.vx = -b.vx; nx = b.x; n++; }
    b.x = nx;
    let ny = b.y + b.vy / 3;
    if (bulletHit(b.x, ny)) { b.vy = -b.vy; ny = b.y; n++; }
    b.y = ny;
  }
  return n;
}

function collideTank(t) {
  const bk = bucketAt(t.x, t.y);
  for (let i = 0; i < bk.length; i++) {
    const w = bk[i];
    const l = w.x - 9, r = w.x + w.w + 9, tp = w.y - 9, b = w.y + w.h + 9;
    if (t.x > l && t.x < r && t.y > tp && t.y < b) {
      const dl = t.x - l, dr = r - t.x, dt = t.y - tp, db = b - t.y;
      const m = Math.min(dl, dr, dt, db);
      if (m === dl) { t.x = l; if (t.vx > 0) t.vx *= -0.15; }
      else if (m === dr) { t.x = r; if (t.vx < 0) t.vx *= -0.15; }
      else if (m === dt) { t.y = tp; if (t.vy > 0) t.vy *= -0.15; }
      else { t.y = b; if (t.vy < 0) t.vy *= -0.15; }
    }
  }
}

function stepTank(t, td, th, P) {
  t.a += td * P.turn;
  const ac = th * P.acc;
  t.vx = (t.vx + Math.cos(t.a) * ac) * P.fric;
  t.vy = (t.vy + Math.sin(t.a) * ac) * P.fric;
  const sp = Math.hypot(t.vx, t.vy);
  if (sp > P.vmax) { const k = P.vmax / sp; t.vx *= k; t.vy *= k; }
  t.x += t.vx; t.y += t.vy;
  collideTank(t);
}

function segHitsRect(x1, y1, x2, y2, l, t, r, b) {
  let tmin = 0, tmax = 1;
  const dx = x2 - x1, dy = y2 - y1;
  if (Math.abs(dx) < 1e-9) { if (x1 <= l || x1 >= r) return false; }
  else {
    let a = (l - x1) / dx, c = (r - x1) / dx;
    if (a > c) { const s = a; a = c; c = s; }
    if (a > tmin) tmin = a; if (c < tmax) tmax = c;
    if (tmin > tmax) return false;
  }
  if (Math.abs(dy) < 1e-9) { if (y1 <= t || y1 >= b) return false; }
  else {
    let a = (t - y1) / dy, c = (b - y1) / dy;
    if (a > c) { const s = a; a = c; c = s; }
    if (a > tmin) tmin = a; if (c < tmax) tmax = c;
    if (tmin > tmax) return false;
  }
  return true;
}

function lineClear(x1, y1, x2, y2, rad) {
  const ws = R.walls;
  const mx1 = Math.min(x1, x2) - rad, mx2 = Math.max(x1, x2) + rad;
  const my1 = Math.min(y1, y2) - rad, my2 = Math.max(y1, y2) + rad;
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (mx2 < w.x || mx1 > w.x + w.w || my2 < w.y || my1 > w.y + w.h) continue;
    if (segHitsRect(x1, y1, x2, y2, w.x - rad, w.y - rad, w.x + w.w + rad, w.y + w.h + rad)) return false;
  }
  return true;
}

function bfs(sx, sy) {
  const n = R.cols * R.rows;
  const dist = new Int16Array(n).fill(-1), par = new Int16Array(n).fill(-1);
  const q = new Int16Array(n);
  let h = 0, tl = 0;
  const s = sy * R.cols + sx;
  dist[s] = 0; q[tl++] = s;
  while (h < tl) {
    const c = q[h++];
    const cx = c % R.cols, cy = (c / R.cols) | 0;
    for (let d = 0; d < 4; d++) {
      if (!R.open[c * 4 + d]) continue;
      const nc = (cy + DY[d]) * R.cols + cx + DX[d];
      if (dist[nc] < 0) { dist[nc] = dist[c] + 1; par[nc] = c; q[tl++] = nc; }
    }
  }
  return { dist, par };
}

// ---------------- 炮弹跟踪（估计年龄）----------------
function updateTracking(state, me) {
  const cur = state.bullets || [];
  const prev = M.tracked;
  const dt = Math.max(1, Math.min(12, state.frame - M.lastFrame));
  const used = new Uint8Array(prev.length);
  const preds = prev.map(p => {
    const q = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
    for (let i = 0; i < dt; i++) stepBullet(q);
    return q;
  });
  const out = [];
  for (const b of cur) {
    let bi = -1, bd = 36;
    for (let i = 0; i < prev.length; i++) {
      if (used[i] || prev[i].owner !== b.owner) continue;
      const dx = preds[i].x - b.x, dy = preds[i].y - b.y, d2 = dx * dx + dy * dy;
      if (d2 < bd) { bd = d2; bi = i; }
    }
    let age;
    if (bi >= 0) { used[bi] = 1; age = prev[bi].age + dt; }
    else {
      const dx = b.x - me.x, dy = b.y - me.y;
      age = (b.owner === me.id && dx * dx + dy * dy < 2500) ? 2 : 99;
    }
    out.push({ owner: b.owner, x: b.x, y: b.y, vx: b.vx, vy: b.vy, age });
  }
  M.tracked = out;
  M.lastFrame = state.frame;
}

// ---------------- 瞄准 ----------------
function interceptAngle(me, e, P) {
  let t = Math.hypot(e.x - me.x, e.y - me.y) / P.bspd;
  let ux = 1, uy = 0;
  for (let i = 0; i < 4; i++) {
    const tt = Math.min(t, 18);
    const px = e.x + e.vx * tt, py = e.y + e.vy * tt;
    const dx = px - me.x - 0.35 * me.vx * t, dy = py - me.y - 0.35 * me.vy * t;
    const d = Math.hypot(dx, dy) || 1;
    ux = dx / d; uy = dy / d;
    t = d / P.bspd;
  }
  return Math.atan2(uy, ux);
}

// 模拟一发子弹：命中敌人 / 流弹回头打到自己(bad) / 都没有
function simShot(me, ang, enemies, P, Tmax) {
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const mx = me.x + ca * 12, my = me.y + sa * 12;
  if (!lineClear(me.x, me.y, mx, my, 2.5)) return { hit: false, bad: true, t: 0, n: 0 };
  const b = { x: mx, y: my, vx: P.bspd * ca + 0.35 * me.vx, vy: P.bspd * sa + 0.35 * me.vy };
  let n = 0;
  for (let t = 1; t <= Tmax; t++) {
    n += stepBullet(b);
    if (n > 3) break;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const tt = t < 18 ? t : 18;
      const dx = b.x - (e.x + e.vx * tt), dy = b.y - (e.y + e.vy * tt);
      const rr = 13 + 0.07 * (t < 60 ? t : 60);
      if (dx * dx + dy * dy < rr * rr) return { hit: true, bad: false, t, n };
    }
    if (t >= P.selfSafe) {
      const dx = b.x - me.x, dy = b.y - me.y;
      if (dx * dx + dy * dy < 225) return { hit: false, bad: true, t, n };
    }
  }
  return { hit: false, bad: false, t: 0, n: 0 };
}

// 开火判定：预测命中，或“直瞄且误差很小”的宽松射击（子弹无限，但必须不会回头打到自己）
function shouldFire(me, ang, enemies, P) {
  const spread = me.spread > 0;
  const c = simShot(me, ang, enemies, P, 110);
  if (c.bad) return false;
  if (c.hit) return true;
  if (spread) {
    if (simShot(me, ang - 0.18, enemies, P, 110).hit || simShot(me, ang + 0.18, enemies, P, 110).hit) return true;
  }
  for (const e of enemies) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d > 300 || !lineClear(me.x, me.y, e.x, e.y, 2.5)) continue;
    if (Math.abs(angDiff(ang, interceptAngle(me, e, P))) < 0.1) return true;
  }
  return false;
}

// 全方向扫描，找最近的可命中角度（含反弹）
function findAim(me, enemies, P) {
  const angs = [];
  const N = 90;
  for (let i = 0; i < N; i++) angs.push(-Math.PI + (i + 0.5) * TAU / N);
  for (const e of enemies) {
    const base = interceptAngle(me, e, P);
    for (let k = -3; k <= 3; k++) angs.push(base + k * 0.025);
  }
  let best = null, bs = 1e9;
  for (const a of angs) {
    const diff = Math.abs(angDiff(me.angle, a));
    if (diff > 1.4) continue;
    const r = simShot(me, a, enemies, P, 100);
    if (!r.hit) continue;
    const sc = diff + 0.3 * r.n + r.t / 300;
    if (sc < bs) { bs = sc; best = { ang: a, t: r.t, n: r.n }; }
  }
  return best;
}

// ---------------- 躲弹 ----------------
const RD2 = 14.5 * 14.5;
function evalCand(me, td, th, tb, P, threats, H, PH, W) {
  const K = threats.length;
  const tk = { x: me.x, y: me.y, vx: me.vx, vy: me.vy, a: me.angle };
  const flags = new Uint8Array(K), dmin = new Float64Array(K).fill(1e9);
  let hit = 0;
  for (let f = 0; f < H; f++) {
    if (f < PH) stepTank(tk, td, th, P); else stepTank(tk, 0, tb, P);
    for (let k = 0; k < K; k++) {
      const T = threats[k];
      if (T.own && T.age + f + 1 < P.selfSafe - 2) continue; // 自己刚打出的子弹暂时打不到自己
      const dx = T.px[f] - tk.x, dy = T.py[f] - tk.y, d2 = dx * dx + dy * dy;
      if (d2 < dmin[k]) dmin[k] = d2;
      if (d2 < RD2 && !flags[k]) { flags[k] = 1; hit += 450 + (H - f) * 12; }
    }
  }
  let soft = 0;
  for (let k = 0; k < K; k++) {
    if (flags[k]) continue;
    const d = Math.sqrt(dmin[k]);
    if (d < 26) soft += (26 - d) * 2.5;
  }
  return {
    hit, soft,
    dEnd: Math.hypot(W.x - tk.x, W.y - tk.y),
    aErr: Math.abs(angDiff(tk.a, Math.atan2(W.y - tk.y, W.x - tk.x)))
  };
}

// ---------------- 主决策 ----------------
function decide(state) {
  const me = state.you;
  if (!R || !M || R.round !== state.round || state.frame < M.lastFrame) initRound(state);
  if (!me || !me.alive) return NOOP;
  const env = state.env || {};
  const mul = me.boost > 0 ? (env.boostMul || 1.5) : 1;
  const P = {
    acc: (env.acc || 0.22) * mul, fric: env.fric || 0.9, vmax: (env.vmax || 2.4) * mul,
    turn: env.turn || 0.055, bspd: env.bspd || 3.4, selfSafe: env.selfSafe || 20
  };
  const cell = R.cell;
  const pick = env.powerPickup || 18;
  const enemies = state.tanks.filter(t => !t.isYou && t.alive);
  updateTracking(state, me);
  if (enemies.length === 0) return NOOP;

  // ---- 1. 威胁弹道（只算真实子弹）----
  const H = 30, PH = 8;
  const near = M.tracked.filter(b => {
    const dx = b.x - me.x, dy = b.y - me.y;
    return dx * dx + dy * dy < 210 * 210;
  }).sort((a, b) => ((a.x - me.x) ** 2 + (a.y - me.y) ** 2) - ((b.x - me.x) ** 2 + (b.y - me.y) ** 2)).slice(0, 30);
  const threats = [];
  for (const b of near) {
    const q = { x: b.x, y: b.y, vx: b.vx, vy: b.vy };
    const px = new Float32Array(H), py = new Float32Array(H);
    for (let f = 0; f < H; f++) { stepBullet(q); px[f] = q.x; py[f] = q.y; }
    threats.push({ px, py, own: b.owner === me.id, age: b.age });
  }

  // ---- 2. 目标选择：近处道具优先，敌人远时主动去捡 ----
  const bf = bfs(cellX(me.x), cellY(me.y));
  let ne = null, ndPx = 1e9;
  for (const e of enemies) {
    const d = bf.dist[cellY(e.y) * R.cols + cellX(e.x)];
    const eu = Math.hypot(e.x - me.x, e.y - me.y);
    const px = d < 0 ? eu * 2 : Math.max(d * cell, eu);
    if (px < ndPx) { ndPx = px; ne = e; }
  }
  let tgt = { x: ne.x, y: ne.y, c: cellY(ne.y) * R.cols + cellX(ne.x), pu: false, id: -1 };
  let bestPu = null, bs = 1e9;
  for (const pu of (state.powerups || [])) {
    const c = cellY(pu.y) * R.cols + cellX(pu.x);
    const d = bf.dist[c];
    if (d < 0 || d > 14) continue;
    let m = 1.6;
    if (pu.type === 'shield' && !me.shield) m = 0.55;
    else if (pu.type === 'rapid' && me.rapid <= 1) m = 0.65;
    else if (pu.type === 'boost' && me.boost <= 1) m = 0.72;
    else if (pu.type === 'spread' && !me.spread) m = 0.75;
    let sc = Math.max(d * cell, Math.hypot(pu.x - me.x, pu.y - me.y)) * m;
    if (M.puId === pu.id) sc *= 0.8; // 目标粘性，避免来回切换
    if (sc < bs) { bs = sc; bestPu = { x: pu.x, y: pu.y, c, pu: true, id: pu.id }; }
  }
  if (bestPu && (bs < ndPx * 0.9 || ndPx > 160)) tgt = bestPu;
  M.puId = tgt.pu ? tgt.id : -1;

  // ---- 3. 路点：沿 BFS 路径取视线可达的最远点 ----
  const path = [];
  if (bf.dist[tgt.c] >= 0) {
    let c = tgt.c;
    while (c >= 0) { path.push(c); c = bf.par[c]; }
    path.reverse();
  }
  let W = { x: tgt.x, y: tgt.y };
  if (path.length > 1) {
    let found = false;
    for (let i = Math.min(path.length - 1, 6); i >= 1; i--) {
      const last = i === path.length - 1;
      const cx = last ? tgt.x : ((path[i] % R.cols) + 0.5) * cell;
      const cy = last ? tgt.y : (((path[i] / R.cols) | 0) + 0.5) * cell;
      if (lineClear(me.x, me.y, cx, cy, 11)) { W = { x: cx, y: cy }; found = true; break; }
    }
    if (!found) W = { x: ((path[1] % R.cols) + 0.5) * cell, y: (((path[1] / R.cols) | 0) + 0.5) * cell };
  }
  const dW = Math.hypot(W.x - me.x, W.y - me.y);

  // ---- 4. 战斗意图 ----
  const puNear = tgt.pu && Math.hypot(tgt.x - me.x, tgt.y - me.y) < 70 && lineClear(me.x, me.y, tgt.x, tgt.y, 9);
  if (M.bankIgnore > 0) M.bankIgnore--;
  let aim = findAim(me, enemies, P);
  if (aim && aim.t > 70) aim = null;
  if (aim && aim.n > 0 && M.bankIgnore > 0) aim = null; // 反弹解卡太久就先忽略
  if (puNear) aim = null;
  let eDist = 1e9;
  for (const e of enemies) eDist = Math.min(eDist, Math.hypot(e.x - me.x, e.y - me.y));

  // ---- 5. 导航：转向死区 0.14，朝向差 <0.95 才前进 ----
  let desired = Math.atan2(W.y - me.y, W.x - me.x);
  let hold = false;
  if (aim) {
    desired = aim.ang;
    hold = aim.n > 0 || eDist < 130; // 反弹解 / 贴脸直瞄：站定瞄准
    if (aim.n > 0) M.bankTicks++; else M.bankTicks = 0;
    if (M.bankTicks > 10) { M.bankIgnore = 14; M.bankTicks = 0; }
  } else {
    M.bankTicks = 0;
  }
  const diff = angDiff(me.angle, desired), ad = Math.abs(diff);
  let td = ad > 0.14 ? (diff > 0 ? 1 : -1) : 0;
  let th = 0;
  if (!hold) {
    if (aim) { if (ad < 0.95 && eDist > 130) th = 1; }
    else if (ad < 0.95 && dW > 6) th = 1;
    else if (!aim && ad > 2.35 && dW < 55) th = -1;
  }

  // ---- 6. 脱困 ----
  M.hist.push({ x: me.x, y: me.y });
  if (M.hist.length > 8) M.hist.shift();
  if (M.esc <= 0 && M.hist.length >= 8 && M.lastThrust !== 0) {
    const o = M.hist[0];
    if (Math.hypot(me.x - o.x, me.y - o.y) < 6 && dW > 25) {
      M.esc = 6; M.escTh = -M.lastThrust; M.escTd = Math.random() < 0.5 ? -1 : 1;
    }
  }
  if (M.esc > 0) { M.esc--; th = M.escTh; td = M.escTd; }
  const navTd = td, navTh = th;

  // ---- 7. 躲弹：仅当当前动作预测会被击中时才介入 ----
  if (threats.length) {
    const c0 = evalCand(me, td, th, th, P, threats, H, PH, W);
    if (c0.hit > 0) {
      let best = 1e18;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const r = evalCand(me, a, b, c, P, threats, H, PH, W);
        const cost = r.hit + r.soft + 0.15 * r.dEnd + 4 * r.aErr +
          (a !== navTd ? 2 : 0) + (b !== navTh ? 2 : 0) + (b < 0 ? 3 : 0) + (c < 0 ? 3 : 0);
        if (cost < best) { best = cost; td = a; th = b; }
      }
    }
  }
  M.lastThrust = th;

  // ---- 8. 开火 ----
  let fire = false;
  if (me.cool <= 3) {
    const ang = td === 0 ? me.angle : me.angle + td * P.turn * (me.cool + 0.5);
    fire = shouldFire(me, ang, enemies, P);
    if (fire) M.bankTicks = 0;
  }
  return { up: th > 0, down: th < 0, left: td < 0, right: td > 0, fire };
}

function ai(state) {
  try {
    return decide(state);
  } catch (e) {
    return { up: true, down: false, left: false, right: false, fire: false };
  }
}
