// Tank Trouble battle AI
let mem = {
  round: -1,
  grid: null,
  path: [],
  goalKey: '',
  repath: 0,
  lastPos: null,
  stuck: 0,
  stuckMode: 0,
  stuckDir: 1,
  dodgeUntil: 0,
  dodgeAngle: 0,
  orbitDir: 1,
  roam: null
};

function resetMem(state) {
  if (mem.round === state.round) return;
  mem.round = state.round;
  mem.grid = null;
  mem.path = [];
  mem.goalKey = '';
  mem.repath = 0;
  mem.lastPos = null;
  mem.stuck = 0;
  mem.stuckMode = 0;
  mem.dodgeUntil = 0;
  mem.roam = null;
}

function normAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function hitsWall(x, y, walls, pad) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (x > w.x - pad && x < w.x + w.w + pad && y > w.y - pad && y < w.y + w.h + pad) return true;
  }
  return false;
}

function segClear(x1, y1, x2, y2, walls, pad) {
  const dx = x2 - x1, dy = y2 - y1;
  const d = Math.hypot(dx, dy);
  const steps = Math.max(2, Math.ceil(d / 7));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (hitsWall(x1 + dx * t, y1 + dy * t, walls, pad)) return false;
  }
  return true;
}

function buildGrid(state) {
  const cell = state.arena.cell;
  const cols = Math.ceil(state.arena.width / cell);
  const rows = Math.ceil(state.arena.height / cell);
  const blocked = new Array(cols * rows).fill(false);
  const walls = state.arena.walls;
  const pad = state.env.tankR;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const px = cx * cell + cell / 2;
      const py = cy * cell + cell / 2;
      if (hitsWall(px, py, walls, pad)) blocked[cy * cols + cx] = true;
    }
  }
  return { cols, rows, cell, blocked };
}

function cellOf(grid, x, y) {
  let cx = Math.floor(x / grid.cell);
  let cy = Math.floor(y / grid.cell);
  cx = Math.max(0, Math.min(grid.cols - 1, cx));
  cy = Math.max(0, Math.min(grid.rows - 1, cy));
  return [cx, cy];
}

function bfs(grid, walls, sx, sy, gx, gy) {
  const cols = grid.cols, rows = grid.rows, blocked = grid.blocked, cell = grid.cell;
  const start = sy * cols + sx;
  const goal = gy * cols + gx;
  if (blocked[start] || blocked[goal]) return [];
  if (start === goal) return [[sx, sy]];
  const prev = new Array(cols * rows).fill(-1);
  prev[start] = start;
  const q = [start];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  let head = 0;
  while (head < q.length) {
    const cur = q[head++];
    if (cur === goal) break;
    const cx = cur % cols, cy = Math.floor(cur / cols);
    const cpx = cx * cell + cell / 2;
    const cpy = cy * cell + cell / 2;
    for (let d = 0; d < dirs.length; d++) {
      const nx = cx + dirs[d][0], ny = cy + dirs[d][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (blocked[ni] || prev[ni] !== -1) continue;
      const npx = nx * cell + cell / 2;
      const npy = ny * cell + cell / 2;
      if (!segClear(cpx, cpy, npx, npy, walls, stateEnvPad)) continue;
      prev[ni] = cur;
      q.push(ni);
    }
  }
  if (prev[goal] === -1) return [];
  const path = [];
  let cur = goal;
  while (cur !== start) {
    path.push([cur % cols, Math.floor(cur / cols)]);
    cur = prev[cur];
  }
  path.push([sx, sy]);
  path.reverse();
  return path;
}

// pad kept at module level so BFS neighbor checks stay cheap
let stateEnvPad = 9;

function ai(state) {
  resetMem(state);
  const you = state.you;
  const walls = state.arena.walls;
  const env = state.env;
  const out = { up: false, down: false, left: false, right: false, fire: false };

  if (!you.alive) return out;

  stateEnvPad = env.tankR;
  if (!mem.grid) mem.grid = buildGrid(state);
  const grid = mem.grid;

  const enemies = state.tanks.filter(t => t.alive && !t.isYou);

  // ---------- 子弹预判与侧面闪避 ----------
  let danger = false;
  for (let i = 0; i < state.bullets.length; i++) {
    const b = state.bullets[i];
    if (b.owner === you.id) continue;
    const rx = you.x - b.x, ry = you.y - b.y;
    const v2 = b.vx * b.vx + b.vy * b.vy;
    if (v2 < 0.01) continue;
    const vlen = Math.sqrt(v2);
    let t = -(rx * b.vx + ry * b.vy) / v2;
    if (t < 0 || t > 30) continue;
    const cxp = b.x + b.vx * t, cyp = b.y + b.vy * t;
    const dmin = Math.hypot(you.x - cxp, you.y - cyp);
    const dnow = Math.hypot(rx, ry);
    if (dmin < 24 && dnow < 150) {
      let px = -b.vy / vlen, py = b.vx / vlen;
      const ax = you.x + px * 60, ay = you.y + py * 60;
      const bx2 = you.x - px * 60, by2 = you.y - py * 60;
      const aBad = hitsWall(ax, ay, walls, 10);
      const bBad = hitsWall(bx2, by2, walls, 10);
      if (!aBad && (bBad || Math.random() < 0.5)) {
        mem.dodgeAngle = Math.atan2(ay - you.y, ax - you.x);
      } else {
        mem.dodgeAngle = Math.atan2(by2 - you.y, bx2 - you.x);
      }
      mem.dodgeUntil = state.frame + 5;
      danger = true;
      break;
    }
  }

  // ---------- 最近敌人 ----------
  let aimEnemy = null, engageDist = Infinity;
  if (enemies.length) {
    let best = 1e9;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const d = Math.hypot(e.x - you.x, e.y - you.y);
      if (d < best) { best = d; aimEnemy = e; }
    }
    engageDist = best;
  }

  // ---------- 道具评估 ----------
  let pu = null, puScore = -1e9;
  for (let i = 0; i < state.powerups.length; i++) {
    const p = state.powerups[i];
    const d = Math.hypot(p.x - you.x, p.y - you.y);
    let w;
    if (p.type === 'shield') w = you.shield ? 15 : 130;
    else if (p.type === 'rapid') w = 75;
    else if (p.type === 'boost') w = 62;
    else w = 50;
    const score = w - d * 0.09;
    if (score > puScore) { puScore = score; pu = p; }
  }

  // ---------- 目标决策 ----------
  let goalX, goalY, goalKind, goalRef;
  if (danger || state.frame < mem.dodgeUntil) {
    goalKind = 'dodge'; goalRef = 0;
    goalX = you.x + Math.cos(mem.dodgeAngle) * 70;
    goalY = you.y + Math.sin(mem.dodgeAngle) * 70;
  } else if (pu && (you.shield === 0 && pu.type === 'shield' || engageDist > 260)) {
    goalKind = 'pu'; goalRef = pu.id; goalX = pu.x; goalY = pu.y;
  } else if (aimEnemy) {
    goalKind = 'enemy'; goalRef = aimEnemy.id; goalX = aimEnemy.x; goalY = aimEnemy.y;
  } else if (pu) {
    goalKind = 'pu'; goalRef = pu.id; goalX = pu.x; goalY = pu.y;
  } else {
    goalKind = 'roam'; goalRef = 0;
    if (!mem.roam || Math.hypot(mem.roam.x - you.x, mem.roam.y - you.y) < 60) {
      mem.roam = {
        x: 60 + Math.random() * (state.arena.width - 120),
        y: 60 + Math.random() * (state.arena.height - 120)
      };
    }
    goalX = mem.roam.x; goalY = mem.roam.y;
  }

  // ---------- BFS 寻路（节流 + 相邻格穿墙检查） ----------
  mem.repath--;
  const here = cellOf(grid, you.x, you.y);
  const gCell = cellOf(grid, goalX, goalY);
  const goalKey = goalKind + ':' + goalRef + ':' + gCell[0] + ',' + gCell[1];

  if (mem.path.length && mem.path[0][0] === here[0] && mem.path[0][1] === here[1]) {
    mem.path.shift();
  }

  if (mem.repath <= 0 || mem.path.length === 0 || mem.goalKey !== goalKey) {
    mem.goalKey = goalKey;
    mem.path = bfs(grid, walls, here[0], here[1], gCell[0], gCell[1]);
    mem.repath = 10;
  }

  // ---------- 路径航点 ----------
  let wx = goalX, wy = goalY;
  if (mem.path.length >= 2) {
    wx = mem.path[1][0] * grid.cell + grid.cell / 2;
    wy = mem.path[1][1] * grid.cell + grid.cell / 2;
  }
  let want = Math.atan2(wy - you.y, wx - you.x);

  // ---------- 瞄准、提前量与开火 ----------
  let firing = false;
  let losClear = false;
  if (!danger && aimEnemy) {
    const dist = engageDist;
    const tLead = Math.min(20, dist / env.bspd);
    const tx = aimEnemy.x + aimEnemy.vx * tLead * 0.55;
    const ty = aimEnemy.y + aimEnemy.vy * tLead * 0.55;
    const aim = Math.atan2(ty - you.y, tx - you.x);
    const dAim = Math.abs(normAngle(you.angle - aim));
    losClear = segClear(you.x, you.y, tx, ty, walls, 3);
    const mx = you.x + Math.cos(you.angle) * 18;
    const my = you.y + Math.sin(you.angle) * 18;
    const muzzleClear = !hitsWall(mx, my, walls, 5);

    if (losClear && muzzleClear && dAim < 0.15 && you.cool <= 0) firing = true;

    // 视距内：近距离保距绕圈，中距离对准，远距离沿路径接近
    if (losClear) {
      if (dist < 130) {
        const away = Math.atan2(you.y - aimEnemy.y, you.x - aimEnemy.x);
        const orbit = aim + mem.orbitDir * Math.PI / 2;
        want = normAngle(away) * 0.5 + normAngle(orbit) * 0.5;
        want = Math.atan2(Math.sin(want), Math.cos(want));
      } else if (dist > 230) {
        want = Math.atan2(wy - you.y, wx - you.x);
      } else {
        want = aim + mem.orbitDir * Math.PI / 2 * 0.6;
      }
      if (dAim < 0.5) want = aim;
    }
  }

  // ---------- 卡死脱困 ----------
  if (mem.stuckMode > 0) {
    mem.stuckMode--;
    out.down = true;
    if (mem.stuckDir > 0) out.right = true; else out.left = true;
    mem.lastPos = [you.x, you.y];
    mem.path = [];
    return out;
  }

  // ---------- 转向与推进 ----------
  const diff = normAngle(want - you.angle);
  const absDiff = Math.abs(diff);

  if (absDiff > 0.30) {
    if (diff > 0) out.right = true; else out.left = true;
    if (absDiff <= 0.95) out.up = true;
  } else {
    out.up = true;
    if (diff > 0.06) out.right = true;
    else if (diff < -0.06) out.left = true;
  }

  // 近距离且有视线时避免直冲敌人
  if (aimEnemy && losClear && engageDist < 110) out.up = false;

  // ---------- 卡顿检测 ----------
  if (mem.lastPos) {
    const moved = Math.hypot(you.x - mem.lastPos[0], you.y - mem.lastPos[1]);
    const speed = Math.hypot(you.vx, you.vy);
    if (moved < 1.1 && speed < 0.6) {
      mem.stuck++;
      if (mem.stuck >= 6) {
        mem.stuckMode = 5;
        mem.stuck = 0;
        mem.stuckDir = normAngle(want - you.angle) > 0 ? 1 : -1;
        mem.path = [];
      }
    } else {
      mem.stuck = 0;
    }
  }
  mem.lastPos = [you.x, you.y];

  out.fire = firing;
  return out;
}
