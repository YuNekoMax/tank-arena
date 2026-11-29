let mem = null;

function ai(state) {
  const you = state.you;
  if (!you || !you.alive) {
    return { up: false, down: false, left: false, right: false, fire: false };
  }

  const arena = state.arena;
  const env = state.env || {};
  const cell = arena.cell || env.cell || 40;
  const W = arena.width || 720;
  const H = arena.height || 480;
  const cols = Math.max(1, Math.round(W / cell));
  const rows = Math.max(1, Math.round(H / cell));
  const tankR = env.tankR || 9;
  const bspd = env.bspd || 3.4;
  const vmaxBase = env.vmax || 2.4;
  const accBase = env.acc || 0.22;
  const fric = env.fric || 0.9;
  const turnRate = env.turn || 0.055;
  const boostMul = env.boostMul || 1.5;
  const selfSafe = env.selfSafe || 20;
  const aiEvery = env.aiEvery || 4;
  const walls = arena.walls || [];

  const vmax = you.boost > 0 ? vmaxBase * boostMul : vmaxBase;
  const acc = you.boost > 0 ? accBase * boostMul : accBase;

  if (!mem || mem.round !== state.round) {
    mem = initRoundMemory(state.round, cols, rows, cell, tankR, walls);
  }

  const frame = state.frame || 0;
  const enemies = [];
  if (state.tanks) {
    for (let i = 0; i < state.tanks.length; i++) {
      const t = state.tanks[i];
      if (t.alive && !t.isYou && t.id !== you.id) {
        enemies.push(t);
      }
    }
  }

  // Update stuck detector
  updateStuckState(mem, you, frame);

  // 1. Predict bullet trajectories & check immediate danger
  const bullets = state.bullets || [];
  const bulletPaths = predictBullets(bullets, walls, W, H, you, frame, mem, selfSafe);
  const dangerInfo = evaluatePointDanger(you.x, you.y, bulletPaths, 0, 26);

  // 2. Choose strategic target (powerup or enemy)
  const target = chooseTarget(you, enemies, state.powerups || [], mem, cols, rows, cell);

  // 3. Recompute path periodically or when target cell changes
  const myCol = clamp(Math.floor(you.x / cell), 0, cols - 1);
  const myRow = clamp(Math.floor(you.y / cell), 0, rows - 1);
  const tgtCol = target ? clamp(Math.floor(target.x / cell), 0, cols - 1) : myCol;
  const tgtRow = target ? clamp(Math.floor(target.y / cell), 0, rows - 1) : myRow;

  if (
    !mem.path ||
    frame - mem.pathFrame >= 12 ||
    mem.pathTargetCol !== tgtCol ||
    mem.pathTargetRow !== tgtRow
  ) {
    mem.path = findPathBFS(mem.nav, cols, rows, myCol, myRow, tgtCol, tgtRow);
    mem.pathFrame = frame;
    mem.pathTargetCol = tgtCol;
    mem.pathTargetRow = tgtRow;
  }

  // Smooth waypoint along path
  let moveTarget = target ? { x: target.x, y: target.y } : { x: you.x, y: you.y };
  if (mem.path && mem.path.length > 1) {
    let chosenIdx = 1;
    for (let i = mem.path.length - 1; i >= 1; i--) {
      const wx = (mem.path[i].c + 0.5) * cell;
      const wy = (mem.path[i].r + 0.5) * cell;
      if (hasClearCorridor(you.x, you.y, wx, wy, walls, tankR + 2.5)) {
        chosenIdx = i;
        break;
      }
    }
    if (chosenIdx === mem.path.length - 1 && target && hasClearCorridor(you.x, you.y, target.x, target.y, walls, tankR + 2.5)) {
      moveTarget = { x: target.x, y: target.y };
    } else {
      moveTarget = {
        x: (mem.path[chosenIdx].c + 0.5) * cell,
        y: (mem.path[chosenIdx].r + 0.5) * cell,
      };
    }
  }

  // 4. Aiming & firing decision (direct shot or bank shot)
  const aimResult = computeAimAndFire(you, enemies, walls, W, H, bspd, tankR, selfSafe);

  // 5. Movement decision: Evasion > Stuck Recovery > Navigation/Combat
  let ctrl = { up: false, down: false, left: false, right: false, fire: false };

  if (dangerInfo.inDanger) {
    ctrl = chooseEvasiveMove(
      you,
      bulletPaths,
      walls,
      W,
      H,
      tankR,
      acc,
      fric,
      vmax,
      turnRate,
      aiEvery,
      moveTarget,
      aimResult
    );
  } else if (mem.stuckTimer > 0) {
    mem.stuckTimer--;
    ctrl.down = true;
    if (mem.stuckTurnDir >= 0) ctrl.right = true;
    else ctrl.left = true;
  } else {
    ctrl = computeNavigationMove(
      you,
      moveTarget,
      aimResult,
      enemies,
      walls,
      tankR,
      turnRate,
      aiEvery
    );
  }

  // 6. Final fire safety & cooldown check
  if (you.cool <= 0 && aimResult.shouldFire) {
    if (isShotSafe(you, you.angle, walls, W, H, bspd, tankR, selfSafe, you.spread > 0)) {
      ctrl.fire = true;
    }
  }

  // If we are about to fire, record fire frame
  if (ctrl.fire) {
    mem.lastFireFrame = frame;
  }

  mem.lastCtrl = ctrl;
  return ctrl;
}

// ============================================================================
// Initialization & Grid Navigation
// ============================================================================

function initRoundMemory(round, cols, rows, cell, tankR, walls) {
  const nav = buildNavGrid(cols, rows, cell, tankR, walls);
  return {
    round,
    nav,
    path: null,
    pathFrame: -999,
    pathTargetCol: -1,
    pathTargetRow: -1,
    lastX: null,
    lastY: null,
    stuckCount: 0,
    stuckTimer: 0,
    stuckTurnDir: 1,
    lastFireFrame: -999,
    lastCtrl: { up: false, down: false, left: false, right: false, fire: false },
  };
}

function buildNavGrid(cols, rows, cell, tankR, walls) {
  // bitmask: 1=N, 2=E, 4=S, 8=W
  const nav = new Uint8Array(cols * rows);
  const pad = tankR + 1.5;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = (c + 0.5) * cell;
      const cy = (r + 0.5) * cell;
      let mask = 0;
      if (r > 0 && hasClearCorridor(cx, cy, cx, cy - cell, walls, pad)) mask |= 1;
      if (c < cols - 1 && hasClearCorridor(cx, cy, cx + cell, cy, walls, pad)) mask |= 2;
      if (r < rows - 1 && hasClearCorridor(cx, cy, cx, cy + cell, walls, pad)) mask |= 4;
      if (c > 0 && hasClearCorridor(cx, cy, cx - cell, cy, walls, pad)) mask |= 8;
      nav[r * cols + c] = mask;
    }
  }
  return nav;
}

function findPathBFS(nav, cols, rows, sc, sr, tc, tr) {
  if (sc === tc && sr === tr) return [{ c: sc, r: sr }];
  const total = cols * rows;
  const parent = new Int32Array(total);
  parent.fill(-1);
  const startIdx = sr * cols + sc;
  const targetIdx = tr * cols + tc;
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;
  parent[startIdx] = startIdx;

  let found = false;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === targetIdx) {
      found = true;
      break;
    }
    const r = Math.floor(cur / cols);
    const c = cur % cols;
    const mask = nav[cur];

    if (mask & 1) {
      const nxt = (r - 1) * cols + c;
      if (parent[nxt] === -1) { parent[nxt] = cur; queue[tail++] = nxt; }
    }
    if (mask & 2) {
      const nxt = r * cols + (c + 1);
      if (parent[nxt] === -1) { parent[nxt] = cur; queue[tail++] = nxt; }
    }
    if (mask & 4) {
      const nxt = (r + 1) * cols + c;
      if (parent[nxt] === -1) { parent[nxt] = cur; queue[tail++] = nxt; }
    }
    if (mask & 8) {
      const nxt = r * cols + (c - 1);
      if (parent[nxt] === -1) { parent[nxt] = cur; queue[tail++] = nxt; }
    }
  }

  if (!found) {
    return [{ c: sc, r: sr }, { c: tc, r: tr }];
  }

  const path = [];
  let cur = targetIdx;
  while (cur !== startIdx) {
    path.push({ c: cur % cols, r: Math.floor(cur / cols) });
    cur = parent[cur];
  }
  path.push({ c: sc, r: sr });
  path.reverse();
  return path;
}

// ============================================================================
// Target Selection
// ============================================================================

function chooseTarget(you, enemies, powerups, mem, cols, rows, cell) {
  let nearestEnemy = null;
  let minEnemyDist = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const d = Math.hypot(e.x - you.x, e.y - you.y);
    if (d < minEnemyDist) {
      minEnemyDist = d;
      nearestEnemy = e;
    }
  }

  // Evaluate powerups using BFS distance or heuristic
  let bestPowerup = null;
  let bestScore = Infinity;
  if (powerups && powerups.length > 0) {
    for (let i = 0; i < powerups.length; i++) {
      const p = powerups[i];
      const d = Math.hypot(p.x - you.x, p.y - you.y);
      let priorityMul = 1.0;
      if (p.type === 'shield' && you.shield === 0) priorityMul = 0.55;
      else if (p.type === 'rapid' && you.rapid <= 1) priorityMul = 0.65;
      else if (p.type === 'boost' && you.boost <= 1) priorityMul = 0.72;
      else if (p.type === 'spread' && you.spread === 0) priorityMul = 0.75;
      else priorityMul = 1.3;

      const score = d * priorityMul;
      if (score < bestScore) {
        bestScore = score;
        bestPowerup = p;
      }
    }
  }

  if (bestPowerup && (!nearestEnemy || bestScore < minEnemyDist * 0.9 || minEnemyDist > 160)) {
    return bestPowerup;
  }
  return nearestEnemy;
}

// ============================================================================
// Geometry & Collision Helpers
// ============================================================================

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function segIntersectsAABB(x1, y1, x2, y2, rx, ry, rw, rh) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [x1 - rx, rx + rw - x1, y1 - ry, ry + rh - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

function hasClearCorridor(x1, y1, x2, y2, walls, pad) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (segIntersectsAABB(x1, y1, x2, y2, w.x - pad, w.y - pad, w.w + pad * 2, w.h + pad * 2)) {
      return false;
    }
  }
  return true;
}

// ============================================================================
// Bullet Prediction & Evasion
// ============================================================================

function predictBullets(bullets, walls, W, H, you, frame, mem, selfSafe) {
  const maxBullets = Math.min(bullets.length, 24);
  const horizon = 44;
  const bRad = 2.5;
  const paths = [];

  // Sort bullets by distance to you so we always process the closest threats
  const sorted = bullets.slice(0);
  if (sorted.length > maxBullets) {
    sorted.sort((a, b) => {
      const da = (a.x - you.x) * (a.x - you.x) + (a.y - you.y) * (a.y - you.y);
      const db = (b.x - you.x) * (b.x - you.x) + (b.y - you.y) * (b.y - you.y);
      return da - db;
    });
  }

  for (let i = 0; i < maxBullets; i++) {
    const b = sorted[i];
    const distSq = (b.x - you.x) * (b.x - you.x) + (b.y - you.y) * (b.y - you.y);
    if (distSq > 360 * 360) continue;

    // Skip own freshly fired bullet moving away
    if (b.owner === you.id && frame - mem.lastFireFrame <= 10) {
      const dot = (b.x - you.x) * b.vx + (b.y - you.y) * b.vy;
      if (dot > 0 && distSq < 36 * 36) {
        // Still simulate from frame 12+ just in case it bounces back
      }
    }

    const pts = new Float32Array(horizon * 2);
    let bx = b.x;
    let by = b.y;
    let bvx = b.vx;
    let bvy = b.vy;

    for (let f = 0; f < horizon; f++) {
      for (let s = 0; s < 3; s++) {
        const nx = bx + bvx / 3;
        const ny = by + bvy / 3;
        let hitX = false;
        let hitY = false;

        for (let wi = 0; wi < walls.length; wi++) {
          const w = walls[wi];
          const wx0 = w.x - bRad;
          const wy0 = w.y - bRad;
          const wx1 = w.x + w.w + bRad;
          const wy1 = w.y + w.h + bRad;

          if (nx > wx0 && nx < wx1 && by > wy0 && by < wy1) hitX = true;
          if (bx > wx0 && bx < wx1 && ny > wy0 && ny < wy1) hitY = true;
        }

        if (hitX) bvx = -bvx;
        else bx = nx;

        if (hitY) bvy = -bvy;
        else by = ny;
      }
      pts[f * 2] = bx;
      pts[f * 2 + 1] = by;
    }

    paths.push({
      owner: b.owner,
      pts,
      horizon,
      freshSelf: b.owner === you.id && frame - mem.lastFireFrame <= 8 && distSq < 34 * 34,
    });
  }

  return paths;
}

function evaluatePointDanger(x, y, bulletPaths, startFrame, dangerThresh) {
  let minD = Infinity;
  let inDanger = false;

  for (let i = 0; i < bulletPaths.length; i++) {
    const bp = bulletPaths[i];
    const fStart = bp.freshSelf ? Math.max(startFrame, 10) : startFrame;
    for (let f = fStart; f < bp.horizon; f++) {
      const bx = bp.pts[f * 2];
      const by = bp.pts[f * 2 + 1];
      const d = Math.hypot(bx - x, by - y);
      if (d < minD) minD = d;
      if (d < dangerThresh) inDanger = true;
    }
  }
  return { minD, inDanger };
}

function chooseEvasiveMove(
  you,
  bulletPaths,
  walls,
  W,
  H,
  tankR,
  acc,
  fric,
  vmax,
  turnRate,
  aiEvery,
  moveTarget,
  aimResult
) {
  const candidates = [
    { up: true, down: false, left: false, right: false },
    { up: true, down: false, left: true, right: false },
    { up: true, down: false, left: false, right: true },
    { up: false, down: true, left: false, right: false },
    { up: false, down: true, left: true, right: false },
    { up: false, down: true, left: false, right: true },
    { up: false, down: false, left: true, right: false },
    { up: false, down: false, left: false, right: true },
    { up: false, down: false, left: false, right: false },
  ];

  let bestCtrl = candidates[0];
  let bestScore = -Infinity;
  const simFrames = 20;

  for (let ci = 0; ci < candidates.length; ci++) {
    const c = candidates[ci];
    let x = you.x;
    let y = you.y;
    let vx = you.vx;
    let vy = you.vy;
    let angle = you.angle;

    let minBulletDist = Infinity;
    let hitWallPenalty = 0;

    for (let f = 0; f < simFrames; f++) {
      if (f < aiEvery) {
        if (c.left) angle -= turnRate;
        if (c.right) angle += turnRate;
        if (c.up) {
          vx += Math.cos(angle) * acc;
          vy += Math.sin(angle) * acc;
        }
        if (c.down) {
          vx -= Math.cos(angle) * acc * 0.85;
          vy -= Math.sin(angle) * acc * 0.85;
        }
      }

      vx *= fric;
      vy *= fric;
      const spd = Math.hypot(vx, vy);
      if (spd > vmax) {
        vx = (vx / spd) * vmax;
        vy = (vy / spd) * vmax;
      }

      // Move + AABB wall collision
      const nx = x + vx;
      const ny = y + vy;
      let collided = false;
      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        const rx0 = w.x - tankR;
        const ry0 = w.y - tankR;
        const rx1 = w.x + w.w + tankR;
        const ry1 = w.y + w.h + tankR;

        if (nx > rx0 && nx < rx1 && y > ry0 && y < ry1) {
          vx *= -0.15;
          collided = true;
        }
        if (x > rx0 && x < rx1 && ny > ry0 && ny < ry1) {
          vy *= -0.15;
          collided = true;
        }
      }
      if (!collided) {
        x = nx;
        y = ny;
      } else {
        x += vx;
        y += vy;
        hitWallPenalty += 1.5;
      }

      for (let bi = 0; bi < bulletPaths.length; bi++) {
        const bp = bulletPaths[bi];
        if (f >= bp.horizon) continue;
        if (bp.freshSelf && f < 10) continue;
        const d = Math.hypot(bp.pts[f * 2] - x, bp.pts[f * 2 + 1] - y);
        if (d < minBulletDist) minBulletDist = d;
      }
    }

    let score = Math.min(minBulletDist, 45) * 10 - hitWallPenalty;
    if (minBulletDist < 13.5) score -= 1000;
    else if (minBulletDist < 17) score -= 200;

    // Slight tie-breaker toward goal
    const dGoal = Math.hypot(moveTarget.x - x, moveTarget.y - y);
    score -= dGoal * 0.05;

    if (score > bestScore) {
      bestScore = score;
      bestCtrl = c;
    }
  }

  return {
    up: bestCtrl.up,
    down: bestCtrl.down,
    left: bestCtrl.left,
    right: bestCtrl.right,
    fire: false,
  };
}

// ============================================================================
// Aiming & Bank-Shot Solver
// ============================================================================

function computeAimAndFire(you, enemies, walls, W, H, bspd, tankR, selfSafe) {
  if (enemies.length === 0) {
    return { shouldFire: false, wantAim: false, aimAngle: you.angle };
  }

  let bestAimAngle = you.angle;
  let wantAim = false;
  let shouldFire = false;

  // 1. Check direct line-of-sight to each enemy (with velocity lead)
  let bestDirectDist = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dist = Math.hypot(e.x - you.x, e.y - you.y);
    const tLead = clamp(dist / bspd, 0, 32) * 0.78;
    let px = e.x + (e.vx || 0) * tLead;
    let py = e.y + (e.vy || 0) * tLead;

    // Clamp lead point if wall blocks enemy's predicted path
    if (!hasClearCorridor(e.x, e.y, px, py, walls, tankR)) {
      px = e.x;
      py = e.y;
    }

    if (hasClearCorridor(you.x, you.y, px, py, walls, 2.5)) {
      const aimA = Math.atan2(py - you.y, px - you.x);
      const diff = Math.abs(normAngle(aimA - you.angle));
      if (dist < bestDirectDist) {
        bestDirectDist = dist;
        bestAimAngle = aimA;
        wantAim = true;
      }
      if (diff < 0.145) {
        shouldFire = true;
      }
    }
  }

  if (shouldFire) {
    return { shouldFire: true, wantAim: true, aimAngle: bestAimAngle };
  }

  // 2. If no direct shot fired, check 1-2 bounce bank shot near current angle or toward closest enemy
  if (you.cool <= 0) {
    const testAngles = [you.angle];
    // Test small offsets around current angle for opportunistic bank shots
    for (let k = -2; k <= 2; k++) {
      if (k !== 0) testAngles.push(you.angle + k * 0.07);
    }

    for (let ai = 0; ai < testAngles.length; ai++) {
      const a = testAngles[ai];
      const hitEnemy = traceShotHitsEnemy(you, a, enemies, walls, bspd, 95);
      if (hitEnemy) {
        const diff = Math.abs(normAngle(a - you.angle));
        if (diff < 0.145) {
          return { shouldFire: true, wantAim: true, aimAngle: a };
        }
        if (!wantAim) {
          wantAim = true;
          bestAimAngle = a;
        }
      }
    }
  }

  return { shouldFire: false, wantAim, aimAngle: bestAimAngle };
}

function traceShotHitsEnemy(you, angle, enemies, walls, bspd, maxFrames) {
  let bx = you.x + Math.cos(angle) * 10;
  let by = you.y + Math.sin(angle) * 10;
  // Verify muzzle isn't behind a wall
  if (!hasClearCorridor(you.x, you.y, bx, by, walls, 2.5)) {
    bx = you.x;
    by = you.y;
  }
  let bvx = Math.cos(angle) * bspd + (you.vx || 0) * 0.35;
  let bvy = Math.sin(angle) * bspd + (you.vy || 0) * 0.35;
  const bRad = 2.5;
  let bounces = 0;

  for (let f = 0; f < maxFrames; f++) {
    for (let s = 0; s < 3; s++) {
      const nx = bx + bvx / 3;
      const ny = by + bvy / 3;
      let hitX = false;
      let hitY = false;

      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        const wx0 = w.x - bRad;
        const wy0 = w.y - bRad;
        const wx1 = w.x + w.w + bRad;
        const wy1 = w.y + w.h + bRad;
        if (nx > wx0 && nx < wx1 && by > wy0 && by < wy1) hitX = true;
        if (bx > wx0 && bx < wx1 && ny > wy0 && ny < wy1) hitY = true;
      }

      if (hitX) { bvx = -bvx; bounces++; }
      else bx = nx;

      if (hitY) { bvy = -bvy; bounces++; }
      else by = ny;

      if (bounces > 3) return false;
    }

    if (f >= 20 && Math.hypot(bx - you.x, by - you.y) < 15) {
      return false;
    }

    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      const ex = e.x + (e.vx || 0) * f * 0.7;
      const ey = e.y + (e.vy || 0) * f * 0.7;
      if (Math.hypot(bx - ex, by - ey) < 11.5) {
        return true;
      }
    }
  }
  return false;
}

function isShotSafe(you, angle, walls, W, H, bspd, tankR, selfSafe, isSpread) {
  const angles = isSpread ? [angle - 0.18, angle, angle + 0.18] : [angle];
  const bRad = 2.5;
  const checkFrames = 52;

  for (let ai = 0; ai < angles.length; ai++) {
    const a = angles[ai];
    let bx = you.x + Math.cos(a) * 10;
    let by = you.y + Math.sin(a) * 10;
    if (!hasClearCorridor(you.x, you.y, bx, by, walls, bRad)) {
      bx = you.x;
      by = you.y;
    }
    let bvx = Math.cos(a) * bspd + (you.vx || 0) * 0.35;
    let bvy = Math.sin(a) * bspd + (you.vy || 0) * 0.35;

    let tx = you.x;
    let ty = you.y;
    let tvx = you.vx || 0;
    let tvy = you.vy || 0;

    for (let f = 0; f < checkFrames; f++) {
      tvx *= 0.9;
      tvy *= 0.9;
      tx += tvx;
      ty += tvy;

      for (let s = 0; s < 3; s++) {
        const nx = bx + bvx / 3;
        const ny = by + bvy / 3;
        let hitX = false;
        let hitY = false;

        for (let wi = 0; wi < walls.length; wi++) {
          const w = walls[wi];
          const wx0 = w.x - bRad;
          const wy0 = w.y - bRad;
          const wx1 = w.x + w.w + bRad;
          const wy1 = w.y + w.h + bRad;
          if (nx > wx0 && nx < wx1 && by > wy0 && by < wy1) hitX = true;
          if (bx > wx0 && bx < wx1 && ny > wy0 && ny < wy1) hitY = true;
        }

        if (hitX) bvx = -bvx;
        else bx = nx;

        if (hitY) bvy = -bvy;
        else by = ny;
      }

      if (f >= selfSafe) {
        if (Math.hypot(bx - tx, by - ty) < 16.5) {
          return false;
        }
      }
    }
  }
  return true;
}

// ============================================================================
// Navigation & Movement Control
// ============================================================================

function computeNavigationMove(you, moveTarget, aimResult, enemies, walls, tankR, turnRate, aiEvery) {
  let up = false;
  let down = false;
  let left = false;
  let right = false;

  const dx = moveTarget.x - you.x;
  const dy = moveTarget.y - you.y;
  const distToTarget = Math.hypot(dx, dy);
  const moveAngle = Math.atan2(dy, dx);

  // If we have clear direct sight to an enemy and are within combat range, prioritize aiming
  let desiredAngle = moveAngle;
  let holdPositionForAim = false;

  if (aimResult.wantAim) {
    let nearestEnemyDist = Infinity;
    for (let i = 0; i < enemies.length; i++) {
      const d = Math.hypot(enemies[i].x - you.x, enemies[i].y - you.y);
      if (d < nearestEnemyDist) nearestEnemyDist = d;
    }
    if (nearestEnemyDist < 240) {
      desiredAngle = aimResult.aimAngle;
      if (nearestEnemyDist < 130) {
        holdPositionForAim = true;
      }
    }
  }

  const diff = normAngle(desiredAngle - you.angle);
  const absDiff = Math.abs(diff);

  // Deadzone 0.14 rad (~0.64 of 0.220 rad per decision) prevents oscillation
  if (absDiff > 0.14) {
    if (diff > 0) right = true;
    else left = true;
  }

  if (!holdPositionForAim && distToTarget > 12) {
    if (absDiff < 0.95) {
      up = true;
    } else if (absDiff > 2.35 && distToTarget < 55) {
      down = true;
    }
  }

  return { up, down, left, right, fire: false };
}

function updateStuckState(mem, you, frame) {
  if (mem.lastX === null) {
    mem.lastX = you.x;
    mem.lastY = you.y;
    return;
  }

  const moved = Math.hypot(you.x - mem.lastX, you.y - mem.lastY);
  const triedToMove = mem.lastCtrl.up || mem.lastCtrl.down;

  if (triedToMove && moved < 1.2) {
    mem.stuckCount++;
    if (mem.stuckCount >= 6 && mem.stuckTimer <= 0) {
      mem.stuckTimer = 5; // 5 AI ticks = 20 physics frames
      mem.stuckTurnDir = (frame % 2 === 0) ? 1 : -1;
      mem.stuckCount = 0;
    }
  } else {
    mem.stuckCount = Math.max(0, mem.stuckCount - 1);
  }

  mem.lastX = you.x;
  mem.lastY = you.y;
}