let TT_MEM = {
  round: -1,
  gridKey: "",
  nav: null,
  path: [],
  pathAt: -9999,
  targetKey: "",
  lastX: 0,
  lastY: 0,
  stuck: 0,
  reverseUntil: -1,
  turnBias: 1,
  shotTimes: [],
  wander: 0
};

function ai(state) {
  const NO = { up: false, down: false, left: false, right: false, fire: false };
  if (!state || !state.you || !state.you.alive) return NO;

  const y = state.you;
  const A = state.arena;
  const E = state.env || {};
  const frame = state.frame | 0;
  const round = state.round | 0;
  const walls = A.walls || [];
  const tankR = E.tankR || 9;
  const cell = A.cell || E.cell || 40;
  const stepFrames = E.aiEvery || 4;

  if (TT_MEM.round !== round) {
    TT_MEM.round = round;
    TT_MEM.gridKey = "";
    TT_MEM.nav = null;
    TT_MEM.path = [];
    TT_MEM.pathAt = -9999;
    TT_MEM.targetKey = "";
    TT_MEM.lastX = y.x;
    TT_MEM.lastY = y.y;
    TT_MEM.stuck = 0;
    TT_MEM.reverseUntil = -1;
    TT_MEM.turnBias = ((round + y.id) & 1) ? 1 : -1;
    TT_MEM.shotTimes = [];
    TT_MEM.wander = 0;
  }

  const wrap = a => {
    a = (a + Math.PI) % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    return a - Math.PI;
  };
  const d2 = (ax, ay, bx, by) => {
    const dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  };
  const pointRect = (px, py, r, w) =>
    px >= w.x - r && px <= w.x + w.w + r &&
    py >= w.y - r && py <= w.y + w.h + r;
  const blockedPoint = (px, py, r) => {
    if (px < r || py < r || px > A.width - r || py > A.height - r) return true;
    for (let i = 0; i < walls.length; i++) if (pointRect(px, py, r, walls[i])) return true;
    return false;
  };
  const segmentClear = (x1, y1, x2, y2, r) => {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const n = Math.max(1, Math.ceil(dist / Math.max(4, r * 0.7)));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (blockedPoint(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, r)) return false;
    }
    return true;
  };
  const wallNearAhead = (ang, dist, radius) => {
    const n = Math.max(2, Math.ceil(dist / 4));
    for (let i = 1; i <= n; i++) {
      const q = dist * i / n;
      if (blockedPoint(y.x + Math.cos(ang) * q, y.y + Math.sin(ang) * q, radius)) return true;
    }
    return false;
  };

  const key = [A.width, A.height, cell, walls.length,
    walls.map(w => [w.x, w.y, w.w, w.h].join(",")).join(";")].join("|");

  if (!TT_MEM.nav || TT_MEM.gridKey !== key) {
    const cols = Math.max(1, Math.floor(A.width / cell));
    const rows = Math.max(1, Math.floor(A.height / cell));
    const pts = new Array(cols * rows);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        let px = Math.min(A.width - tankR - 2, Math.max(tankR + 2, gx * cell + cell * 0.5));
        let py = Math.min(A.height - tankR - 2, Math.max(tankR + 2, gy * cell + cell * 0.5));
        pts[gy * cols + gx] = { x: px, y: py, ok: !blockedPoint(px, py, tankR + 2) };
      }
    }
    const adj = new Array(pts.length);
    const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
    for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) {
      const i = gy * cols + gx;
      adj[i] = [];
      if (!pts[i].ok) continue;
      for (let k = 0; k < dirs.length; k++) {
        const nx = gx + dirs[k][0], ny = gy + dirs[k][1];
        if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
        const j = ny * cols + nx;
        if (pts[j].ok && segmentClear(pts[i].x, pts[i].y, pts[j].x, pts[j].y, tankR + 1)) adj[i].push(j);
      }
    }
    TT_MEM.nav = { cols, rows, pts, adj };
    TT_MEM.gridKey = key;
    TT_MEM.path = [];
  }

  const nav = TT_MEM.nav;
  const nearestNode = (px, py) => {
    let best = -1, bd = Infinity;
    for (let i = 0; i < nav.pts.length; i++) if (nav.pts[i].ok) {
      const q = d2(px, py, nav.pts[i].x, nav.pts[i].y);
      if (q < bd && segmentClear(px, py, nav.pts[i].x, nav.pts[i].y, tankR + 1)) { bd = q; best = i; }
    }
    if (best >= 0) return best;
    for (let i = 0; i < nav.pts.length; i++) if (nav.pts[i].ok) {
      const q = d2(px, py, nav.pts[i].x, nav.pts[i].y);
      if (q < bd) { bd = q; best = i; }
    }
    return best;
  };
  const findPath = (sx, sy, tx, ty) => {
    const s = nearestNode(sx, sy), g = nearestNode(tx, ty);
    if (s < 0 || g < 0) return [];
    const n = nav.pts.length, prev = new Int16Array(n), seen = new Uint8Array(n), q = new Int16Array(n);
    prev.fill(-1);
    let h = 0, t = 0; q[t++] = s; seen[s] = 1;
    while (h < t) {
      const u = q[h++];
      if (u === g) break;
      const ns = nav.adj[u];
      for (let k = 0; k < ns.length; k++) if (!seen[ns[k]]) {
        seen[ns[k]] = 1; prev[ns[k]] = u; q[t++] = ns[k];
      }
    }
    if (!seen[g]) return [];
    const out = [];
    for (let u = g; u !== -1; u = prev[u]) { out.push(nav.pts[u]); if (u === s) break; }
    out.reverse(); out.push({ x: tx, y: ty });
    return out;
  };

  const enemies = (state.tanks || []).filter(t => t.alive && t.id !== y.id && !t.isYou);
  let enemy = null, enemyScore = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dist = Math.sqrt(d2(y.x, y.y, e.x, e.y));
    let score = dist + (e.shield ? 35 : 0);
    if (segmentClear(y.x, y.y, e.x, e.y, 3)) score -= 90;
    if (score < enemyScore) { enemyScore = score; enemy = e; }
  }

  // Estimate immediate bullet danger using forward simulation with cheap axis-aligned bounces.
  let dangerX = 0, dangerY = 0, danger = 0;
  const bullets = state.bullets || [];
  for (let bi = 0; bi < bullets.length; bi++) {
    const b = bullets[bi];
    let bx = b.x, by = b.y, bvx = b.vx, bvy = b.vy;
    let best = Infinity, hitT = -1;
    for (let f = 1; f <= 72; f += 3) {
      let nx = bx + bvx * 3, ny = by + bvy * 3;
      let flipX = false, flipY = false;
      if (blockedPoint(nx, by, 2.5)) flipX = true;
      if (blockedPoint(bx, ny, 2.5)) flipY = true;
      if (flipX) { bvx = -bvx; nx = bx + bvx * 3; }
      if (flipY) { bvy = -bvy; ny = by + bvy * 3; }
      if (blockedPoint(nx, ny, 2.5)) { bvx = -bvx; bvy = -bvy; nx = bx + bvx * 3; ny = by + bvy * 3; }
      bx = nx; by = ny;
      const yf = f + 6;
      const px = y.x + y.vx * Math.min(yf, 18) * 0.65;
      const py = y.y + y.vy * Math.min(yf, 18) * 0.65;
      const dd = d2(bx, by, px, py);
      if (dd < best) { best = dd; hitT = f; }
    }
    const threshold = y.shield ? 20 : 42;
    if (best < threshold * threshold) {
      const mag = Math.hypot(b.vx, b.vy) || 1;
      const urgency = (1 - Math.min(1, Math.sqrt(best) / threshold)) * (1.2 - Math.min(hitT, 72) / 90);
      dangerX += (-b.vy / mag) * urgency;
      dangerY += ( b.vx / mag) * urgency;
      danger += urgency;
    }
  }

  // Pick a power-up when worthwhile and reachable; shields and spread get tactical priority.
  let target = null, targetKind = "";
  const powers = state.powerups || [];
  let bestPower = Infinity;
  for (let i = 0; i < powers.length; i++) {
    const p = powers[i];
    const dist = Math.sqrt(d2(y.x, y.y, p.x, p.y));
    let value = p.type === "shield" ? 0 : p.type === "spread" ? 28 : p.type === "rapid" ? 42 : 55;
    if (p.type === "shield" && y.shield) value += 180;
    if (p.type === "rapid" && y.rapid > 2) value += 120;
    if (p.type === "boost" && y.boost > 2) value += 100;
    if (p.type === "spread" && y.spread) value += 150;
    let score = dist + value;
    if (danger > 0.55 && p.type !== "shield") score += 100;
    if (score < bestPower && (dist < 300 || !enemy)) { bestPower = score; target = p; targetKind = "p" + p.id; }
  }

  if (!target && enemy) {
    const dist = Math.sqrt(d2(y.x, y.y, enemy.x, enemy.y));
    // Keep a useful fighting distance rather than ramming the opponent.
    if (dist < 90) {
      const a = Math.atan2(y.y - enemy.y, y.x - enemy.x);
      target = { x: y.x + Math.cos(a) * 110, y: y.y + Math.sin(a) * 110 };
      target.x = Math.max(16, Math.min(A.width - 16, target.x));
      target.y = Math.max(16, Math.min(A.height - 16, target.y));
      targetKind = "retreat" + enemy.id;
    } else {
      target = { x: enemy.x + enemy.vx * 16, y: enemy.y + enemy.vy * 16 };
      targetKind = "e" + enemy.id;
    }
  }

  if (!target) {
    const safe = nav.pts.filter(p => p.ok);
    if (safe.length) {
      TT_MEM.wander = (TT_MEM.wander + 7 + round) % safe.length;
      target = safe[TT_MEM.wander]; targetKind = "w" + TT_MEM.wander;
    } else target = { x: A.width / 2, y: A.height / 2 };
  }

  let desiredX = target.x, desiredY = target.y;
  if (danger > 0.22) {
    let dm = Math.hypot(dangerX, dangerY) || 1;
    let ex = dangerX / dm, ey = dangerY / dm;
    const c1x = y.x + ex * 95, c1y = y.y + ey * 95;
    const c2x = y.x - ex * 95, c2y = y.y - ey * 95;
    const ok1 = !blockedPoint(c1x, c1y, tankR + 3);
    const ok2 = !blockedPoint(c2x, c2y, tankR + 3);
    if (!ok1 && ok2) { ex = -ex; ey = -ey; }
    else if (ok1 && ok2 && enemy) {
      const s1 = d2(c1x, c1y, enemy.x, enemy.y), s2 = d2(c2x, c2y, enemy.x, enemy.y);
      if (s2 > s1) { ex = -ex; ey = -ey; }
    }
    desiredX = Math.max(14, Math.min(A.width - 14, y.x + ex * 115));
    desiredY = Math.max(14, Math.min(A.height - 14, y.y + ey * 115));
    targetKind = "dodge" + ((frame / 12) | 0);
  }

  const needPath = frame - TT_MEM.pathAt >= 16 || TT_MEM.targetKey !== targetKind || !TT_MEM.path.length;
  if (needPath) {
    TT_MEM.path = findPath(y.x, y.y, desiredX, desiredY);
    TT_MEM.pathAt = frame;
    TT_MEM.targetKey = targetKind;
  }
  while (TT_MEM.path.length > 1 && d2(y.x, y.y, TT_MEM.path[0].x, TT_MEM.path[0].y) < 22 * 22) TT_MEM.path.shift();
  // Skip waypoints when a farther one is directly reachable.
  for (let i = Math.min(TT_MEM.path.length - 1, 3); i >= 1; i--) {
    if (segmentClear(y.x, y.y, TT_MEM.path[i].x, TT_MEM.path[i].y, tankR + 2)) {
      TT_MEM.path.splice(0, i); break;
    }
  }
  const waypoint = TT_MEM.path[0] || { x: desiredX, y: desiredY };
  let moveAngle = Math.atan2(waypoint.y - y.y, waypoint.x - y.x);

  const moved = Math.hypot(y.x - TT_MEM.lastX, y.y - TT_MEM.lastY);
  const trying = Math.hypot(waypoint.x - y.x, waypoint.y - y.y) > 24;
  if (trying && moved < 1.15) TT_MEM.stuck++; else TT_MEM.stuck = Math.max(0, TT_MEM.stuck - 2);
  TT_MEM.lastX = y.x; TT_MEM.lastY = y.y;
  if (TT_MEM.stuck >= 4) {
    TT_MEM.reverseUntil = frame + 20;
    TT_MEM.turnBias = -TT_MEM.turnBias;
    TT_MEM.stuck = 0;
    TT_MEM.path = [];
  }

  let reverse = frame < TT_MEM.reverseUntil;
  let turnAngle = moveAngle;
  if (reverse) turnAngle = wrap(moveAngle + Math.PI);
  let delta = wrap(turnAngle - y.angle);

  const out = { up: false, down: false, left: false, right: false, fire: false };
  const dead = danger > 0.35 ? 0.10 : 0.14;
  if (delta > dead) out.right = true;
  else if (delta < -dead) out.left = true;
  else if (reverse) out.down = true;
  else out.up = true;

  if (reverse) {
    if (Math.abs(delta) < 0.7) out.down = true;
    if (Math.abs(delta) < dead && TT_MEM.turnBias > 0) out.right = true;
    if (Math.abs(delta) < dead && TT_MEM.turnBias < 0) out.left = true;
  } else {
    const speed = Math.hypot(y.vx, y.vy);
    const aheadWall = wallNearAhead(y.angle, 24 + speed * 7, tankR + 2);
    if (aheadWall && Math.abs(delta) > 0.45) out.up = false;
    if (aheadWall && Math.abs(delta) < 0.3) {
      out.up = false; out.down = true;
      if (TT_MEM.turnBias > 0) out.right = true; else out.left = true;
    }
  }

  // Aim with target lead. Fire only through a clear muzzle corridor and avoid predictable self-bounces.
  if (enemy && y.cool <= 0) {
    const dx = enemy.x - y.x, dy = enemy.y - y.y;
    const dist = Math.hypot(dx, dy);
    const bs = E.bspd || 3.4;
    const leadT = Math.min(70, dist / Math.max(1.5, bs));
    const ex = enemy.x + enemy.vx * leadT * 0.72;
    const ey = enemy.y + enemy.vy * leadT * 0.72;
    const aim = Math.atan2(ey - y.y, ex - y.x);
    const aimErr = Math.abs(wrap(aim - y.angle));
    const muzzleX = y.x + Math.cos(y.angle) * 14;
    const muzzleY = y.y + Math.sin(y.angle) * 14;
    const clearShot = segmentClear(muzzleX, muzzleY, ex, ey, 2.8);
    const muzzleSafe = !wallNearAhead(y.angle, 17, 3.3);
    let friendlySelfRisk = false;
    // Reject shots likely to hit a nearby wall nearly head-on and return quickly.
    if (!clearShot && wallNearAhead(y.angle, 45, 3)) friendlySelfRisk = true;
    const recent = TT_MEM.shotTimes.filter(f => frame - f < 140);
    TT_MEM.shotTimes = recent;
    const spamSafe = recent.length < (y.rapid > 0 ? 9 : 6);
    const tolerance = y.spread ? 0.24 : (dist < 150 ? 0.14 : 0.10);
    if (aimErr < tolerance && clearShot && muzzleSafe && !friendlySelfRisk && spamSafe) {
      out.fire = true;
      TT_MEM.shotTimes.push(frame);
    }
    // If line of sight exists, let aiming override navigation turning without stopping evasive motion.
    if (clearShot && danger < 0.5 && aimErr < 0.65) {
      const ad = wrap(aim - y.angle);
      out.left = ad < -dead;
      out.right = ad > dead;
      if (dist > 105 && Math.abs(ad) < 0.45 && !wallNearAhead(y.angle, 25, tankR + 2)) out.up = true;
    }
  }

  if (out.left && out.right) { out.left = false; out.right = false; }
  if (out.up && out.down) { if (reverse) out.up = false; else out.down = false; }
  return out;
}
