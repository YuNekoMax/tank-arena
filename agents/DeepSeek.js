// 坦克动荡 AI：预判射击、弹道躲弹、BFS 寻路、道具争夺、卡死脱困
let mem = null;

function ai(s) {
  const me = s.you;
  if (!me.alive) return act(false, false, false, false, false);

  const env = s.env;
  const walls = s.arena.walls;

  if (!mem || mem.round !== s.round) {
    mem = {
      round: s.round,
      lastX: me.x,
      lastY: me.y,
      check: s.frame,
      escapeUntil: 0,
      escapeAngle: me.angle,
      path: null,
      pathKey: '',
      pathFrame: -999,
      edges: buildEdges(s),
    };
  }

  // 卡住检测：60 帧净位移太小就脱困
  if (s.frame - mem.check > 60) {
    if (Math.hypot(me.x - mem.lastX, me.y - mem.lastY) < 12) {
      mem.escapeAngle = bestDirection(me, walls, env);
      mem.escapeUntil = s.frame + 30;
    }
    mem.lastX = me.x;
    mem.lastY = me.y;
    mem.check = s.frame;
  }
  if (mem.escapeUntil > s.frame) {
    const w = angleTo(me, me.x + Math.cos(mem.escapeAngle) * 50, me.y + Math.sin(mem.escapeAngle) * 50);
    const early = mem.escapeUntil - s.frame > 15;
    return act(!early, early, w < -0.05, w > 0.05, false);
  }

  // 躲弹优先级最高
  const threat = findThreat(s, me, localWalls(me, walls), env);
  if (threat) return dodge(me, threat, walls, env);

  // 找有视线、角度误差最小的目标
  let shot = null;
  let shotErr = 99;
  let nearest = null;
  let nearestD = 1e9;

  for (const t of s.tanks) {
    if (!t.alive || t.isYou) continue;
    const d = Math.hypot(t.x - me.x, t.y - me.y);
    if (d < nearestD) {
      nearestD = d;
      nearest = t;
    }
    let aim = leadPoint(me, t, env);
    let clear = lineClear(me, aim, walls);
    if (!clear) {
      aim = { x: t.x, y: t.y };
      clear = lineClear(me, t, walls);
    }
    if (!clear) continue;
    const err = Math.abs(angleTo(me, aim.x, aim.y));
    if (err <= aimTolerance(d, env) && err < shotErr) {
      shot = aim;
      shotErr = err;
    }
  }

  if (shot) {
    const w = angleTo(me, shot.x, shot.y);
    return act(false, false, w < -0.03, w > 0.03, true);
  }

  // 看得见但没对准：先停下瞄准
  let visible = null;
  let visibleD = 1e9;
  for (const t of s.tanks) {
    if (!t.alive || t.isYou) continue;
    let aim = leadPoint(me, t, env);
    let clear = lineClear(me, aim, walls);
    if (!clear) {
      aim = { x: t.x, y: t.y };
      clear = lineClear(me, t, walls);
    }
    if (!clear) continue;
    const d = Math.hypot(t.x - me.x, t.y - me.y);
    if (d < visibleD) {
      visibleD = d;
      visible = aim;
    }
  }
  if (visible) {
    const w = angleTo(me, visible.x, visible.y);
    return act(false, false, w < -0.05, w > 0.05, false);
  }

  // 没有视线：顺路捡道具，否则追最近的敌人
  let goal = null;
  const pu = bestPowerup(s, me, nearest, env);
  if (pu) goal = { x: pu.x, y: pu.y, key: 'p' + pu.id };
  else if (nearest) goal = { x: nearest.x, y: nearest.y, key: 'e' + nearest.id };
  if (!goal) return act(false, false, false, false, false);

  const cell = s.arena.cell;
  const key = goal.key + ':' + Math.floor(me.x / cell) + ',' + Math.floor(me.y / cell);
  if (!mem.path || mem.pathKey !== key || s.frame - mem.pathFrame > 18) {
    mem.pathKey = key;
    mem.pathFrame = s.frame;
    mem.path = nextWaypoint(me, goal, mem.edges, env);
  }
  return steer(me, mem.path || goal, env);
}

function act(up, down, left, right, fire) {
  return { up: !!up, down: !!down, left: !!left, right: !!right, fire: !!fire };
}

function angleTo(a, x, y) {
  const w = Math.atan2(y - a.y, x - a.x) - a.angle;
  return Math.atan2(Math.sin(w), Math.cos(w));
}

function leadPoint(me, foe, env) {
  const speed = env.bspd;
  let t = Math.hypot(foe.x - me.x, foe.y - me.y) / speed;
  let px = foe.x;
  let py = foe.y;
  for (let i = 0; i < 3; i++) {
    px = foe.x + (foe.vx || 0) * t;
    py = foe.y + (foe.vy || 0) * t;
    t = Math.hypot(px - me.x, py - me.y) / speed;
  }
  return { x: px, y: py };
}

function aimTolerance(d, env) {
  return Math.min(0.4, Math.atan2(env.tankR + 3, Math.max(20, d - 12)) + 0.025);
}

function nearWall(x, y, walls, r) {
  for (const w of walls) {
    const px = Math.max(w.x, Math.min(x, w.x + w.w));
    const py = Math.max(w.y, Math.min(y, w.y + w.h));
    const dx = x - px;
    const dy = y - py;
    if (dx * dx + dy * dy < r * r) return true;
  }
  return false;
}

function lineClear(a, b, walls) {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
  for (let i = 1; i < n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const y = a.y + ((b.y - a.y) * i) / n;
    for (const w of walls) {
      if (x > w.x && x < w.x + w.w && y > w.y && y < w.y + w.h) return false;
    }
  }
  return true;
}

function localWalls(me, walls) {
  const out = [];
  for (const w of walls) {
    if (w.x > me.x + 320 || w.x + w.w < me.x - 320) continue;
    if (w.y > me.y + 320 || w.y + w.h < me.y - 320) continue;
    out.push(w);
  }
  return out;
}

function simulateShell(b, me, walls, env) {
  let x = b.x;
  let y = b.y;
  let vx = b.vx;
  let vy = b.vy;
  const r = 2.5;
  const hitR = env.tankR + 4;
  for (let f = 1; f <= 60; f++) {
    x += vx;
    y += vy;
    for (const w of walls) {
      if (!(x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h)) continue;
      const dl = x + r - w.x;
      const dr = w.x + w.w - (x - r);
      const dt = y + r - w.y;
      const db = w.y + w.h - (y - r);
      const m = Math.min(dl, dr, dt, db);
      if (m === dl || m === dr) {
        vx = -vx;
        x = m === dl ? w.x - r - 0.3 : w.x + w.w + r + 0.3;
      } else {
        vy = -vy;
        y = m === dt ? w.y - r - 0.3 : w.y + w.h + r + 0.3;
      }
    }
    if (Math.hypot(me.x - x, me.y - y) < hitR) return { f: f, vx: vx, vy: vy };
  }
  return null;
}

function findThreat(s, me, walls, env) {
  const list = [];
  for (const b of s.bullets) {
    const dx = me.x - b.x;
    const dy = me.y - b.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > 240 * 240) continue;
    list.push([d2, b]);
  }
  list.sort((a, b) => a[0] - b[0]);
  let best = null;
  const n = Math.min(10, list.length);
  for (let i = 0; i < n; i++) {
    const hit = simulateShell(list[i][1], me, walls, env);
    if (hit && (!best || hit.f < best.f)) best = hit;
  }
  return best;
}

function dodge(me, hit, walls, env) {
  const vAng = Math.atan2(hit.vy, hit.vx);
  let bestDir = vAng + Math.PI;
  let bestClear = -1;
  for (const side of [1, -1]) {
    const dir = vAng + (side * Math.PI) / 2;
    let clear = 0;
    for (let d = 10; d <= 56; d += 8) {
      const x = me.x + Math.cos(dir) * d;
      const y = me.y + Math.sin(dir) * d;
      if (nearWall(x, y, walls, env.tankR + 2)) break;
      clear = d;
    }
    if (clear > bestClear) {
      bestClear = clear;
      bestDir = dir;
    }
  }
  const w = angleTo(me, me.x + Math.cos(bestDir) * 40, me.y + Math.sin(bestDir) * 40);
  return act(Math.cos(w) > 0.2, Math.cos(w) < -0.2, w < -0.05, w > 0.05, false);
}

function bestDirection(me, walls, env) {
  let best = me.angle;
  let bestScore = -1;
  for (let k = 0; k < 16; k++) {
    const a = (k * Math.PI) / 8;
    let clear = 0;
    for (let d = 10; d <= 70; d += 10) {
      const x = me.x + Math.cos(a) * d;
      const y = me.y + Math.sin(a) * d;
      if (nearWall(x, y, walls, env.tankR + 1)) break;
      clear = d;
    }
    const score = clear + Math.cos(a - me.angle) * 10;
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

function bestPowerup(s, me, foe, env) {
  let best = null;
  let bestScore = 1e9;
  const fd = foe ? Math.hypot(foe.x - me.x, foe.y - me.y) : 1e9;
  for (const pu of s.powerups) {
    const d = Math.hypot(pu.x - me.x, pu.y - me.y);
    if (d > 300 || d > fd * 0.95) continue;
    let score = d;
    if (pu.type === 'shield' && !me.shield) score -= 90;
    if (pu.type === 'boost') score -= 20;
    if (pu.type === 'rapid') score -= 10;
    if (score < bestScore) {
      bestScore = score;
      best = pu;
    }
  }
  return best;
}

function steer(me, target, env) {
  const w = angleTo(me, target.x, target.y);
  const d = Math.hypot(target.x - me.x, target.y - me.y);
  if (Math.abs(w) > 1.2) return act(false, false, w < 0, w > 0, false);
  return act(d > 6 && Math.cos(w) > -0.2, false, w < -0.06, w > 0.06, false);
}

function buildEdges(s) {
  const cell = s.arena.cell;
  const cols = Math.max(1, Math.round(s.arena.width / cell));
  const rows = Math.max(1, Math.round(s.arena.height / cell));
  const walls = s.arena.walls;
  const r = s.env.tankR + 1;

  // 把墙分桶到附近的格子，避免每条边都遍历全部墙
  const buckets = [];
  for (let x = 0; x < cols; x++) {
    const col = [];
    for (let y = 0; y < rows; y++) col.push([]);
    buckets.push(col);
  }
  for (const w of walls) {
    const x0 = Math.max(0, Math.floor((w.x - r) / cell));
    const x1 = Math.min(cols - 1, Math.floor((w.x + w.w + r) / cell));
    const y0 = Math.max(0, Math.floor((w.y - r) / cell));
    const y1 = Math.min(rows - 1, Math.floor((w.y + w.h + r) / cell));
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) buckets[x][y].push(w);
    }
  }

  const blocked = (x, y) => {
    const bx = Math.max(0, Math.min(cols - 1, Math.floor(x / cell)));
    const by = Math.max(0, Math.min(rows - 1, Math.floor(y / cell)));
    for (const w of buckets[bx][by]) {
      const px = Math.max(w.x, Math.min(x, w.x + w.w));
      const py = Math.max(w.y, Math.min(y, w.y + w.h));
      const dx = x - px;
      const dy = y - py;
      if (dx * dx + dy * dy < r * r) return true;
    }
    return false;
  };

  const pass = (ax, ay, bx, by) => {
    for (let i = 1; i < 7; i++) {
      const x = ax + ((bx - ax) * i) / 7;
      const y = ay + ((by - ay) * i) / 7;
      if (blocked(x, y)) return false;
    }
    return true;
  };

  const right = [];
  const down = [];
  for (let x = 0; x < cols; x++) {
    right.push(new Array(rows).fill(false));
    down.push(new Array(rows).fill(false));
  }
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      const cx = (x + 0.5) * cell;
      const cy = (y + 0.5) * cell;
      if (x + 1 < cols) right[x][y] = pass(cx, cy, cx + cell, cy);
      if (y + 1 < rows) down[x][y] = pass(cx, cy, cx, cy + cell);
    }
  }
  return { cols: cols, rows: rows, right: right, down: down };
}

function nextWaypoint(me, goal, edges, env) {
  const cell = env.cell;
  const cols = edges.cols;
  const rows = edges.rows;
  const sx = Math.max(0, Math.min(cols - 1, Math.floor(me.x / cell)));
  const sy = Math.max(0, Math.min(rows - 1, Math.floor(me.y / cell)));
  const gx = Math.max(0, Math.min(cols - 1, Math.floor(goal.x / cell)));
  const gy = Math.max(0, Math.min(rows - 1, Math.floor(goal.y / cell)));
  if (sx === gx && sy === gy) return { x: goal.x, y: goal.y };

  const start = gy * cols + gx;
  const end = sy * cols + sx;
  const dist = new Array(cols * rows).fill(-1);
  const q = [start];
  dist[start] = 0;

  for (let h = 0; h < q.length; h++) {
    const cur = q[h];
    const cx = cur % cols;
    const cy = (cur / cols) | 0;
    if (cx + 1 < cols && edges.right[cx][cy]) {
      const ni = cur + 1;
      if (dist[ni] < 0) {
        dist[ni] = dist[cur] + 1;
        q.push(ni);
      }
    }
    if (cx - 1 >= 0 && edges.right[cx - 1][cy]) {
      const ni = cur - 1;
      if (dist[ni] < 0) {
        dist[ni] = dist[cur] + 1;
        q.push(ni);
      }
    }
    if (cy + 1 < rows && edges.down[cx][cy]) {
      const ni = cur + cols;
      if (dist[ni] < 0) {
        dist[ni] = dist[cur] + 1;
        q.push(ni);
      }
    }
    if (cy - 1 >= 0 && edges.down[cx][cy - 1]) {
      const ni = cur - cols;
      if (dist[ni] < 0) {
        dist[ni] = dist[cur] + 1;
        q.push(ni);
      }
    }
  }

  if (dist[end] < 0) return null;
  const want = dist[end] - 1;
  const moves = [
    [1, 0, sx + 1 < cols && edges.right[sx][sy]],
    [-1, 0, sx - 1 >= 0 && edges.right[sx - 1][sy]],
    [0, 1, sy + 1 < rows && edges.down[sx][sy]],
    [0, -1, sy - 1 >= 0 && edges.down[sx][sy - 1]],
  ];
  for (const m of moves) {
    if (!m[2]) continue;
    const nx = sx + m[0];
    const ny = sy + m[1];
    if (dist[ny * cols + nx] === want) {
      return { x: (nx + 0.5) * cell, y: (ny + 0.5) * cell };
    }
  }
  return null;
}
