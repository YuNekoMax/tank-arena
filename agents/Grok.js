// Tank Trouble AI - competitive bot
let mem = {
  round: -1,
  path: [],
  pathIdx: 0,
  lastPathFrame: -999,
  stuck: 0,
  lastX: 0,
  lastY: 0,
  targetId: -1,
  aimAngle: 0,
  dodgeDir: 0,
  lastFireFrame: -999,
  mode: 'hunt' // hunt | power | dodge | stuck
};

const PI = Math.PI;
const TWO_PI = PI * 2;

function normAngle(a) {
  while (a > PI) a -= TWO_PI;
  while (a < -PI) a += TWO_PI;
  return a;
}

function dist(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

function dist2(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  return dx * dx + dy * dy;
}

function pointInExpandedWall(px, py, wall, r) {
  return px >= wall.x - r && px <= wall.x + wall.w + r &&
         py >= wall.y - r && py <= wall.y + wall.h + r;
}

function lineHitsWall(x1, y1, x2, y2, walls, r) {
  // coarse segment vs expanded AABB
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    for (const w of walls) {
      if (pointInExpandedWall(x, y, w, r)) return true;
    }
  }
  return false;
}

function canSee(x1, y1, x2, y2, walls, r = 6) {
  return !lineHitsWall(x1, y1, x2, y2, walls, r);
}

// grid pathfinding (A*)
function buildGrid(arena, env) {
  const cell = arena.cell;
  const cols = Math.ceil(arena.width / cell);
  const rows = Math.ceil(arena.height / cell);
  const blocked = new Array(rows);
  for (let r = 0; r < rows; r++) {
    blocked[r] = new Array(cols).fill(false);
  }
  const margin = env.tankR + 2;
  for (const w of arena.walls) {
    const x0 = Math.max(0, Math.floor((w.x - margin) / cell));
    const y0 = Math.max(0, Math.floor((w.y - margin) / cell));
    const x1 = Math.min(cols - 1, Math.floor((w.x + w.w + margin) / cell));
    const y1 = Math.min(rows - 1, Math.floor((w.y + w.h + margin) / cell));
    for (let r = y0; r <= y1; r++) {
      for (let c = x0; c <= x1; c++) {
        // sample cell center
        const cx = (c + 0.5) * cell;
        const cy = (r + 0.5) * cell;
        if (pointInExpandedWall(cx, cy, w, margin)) {
          blocked[r][c] = true;
        }
      }
    }
  }
  return { blocked, cols, rows, cell };
}

function aStar(grid, sx, sy, gx, gy) {
  const { blocked, cols, rows, cell } = grid;
  const sc = Math.max(0, Math.min(cols - 1, Math.floor(sx / cell)));
  const sr = Math.max(0, Math.min(rows - 1, Math.floor(sy / cell)));
  const gc = Math.max(0, Math.min(cols - 1, Math.floor(gx / cell)));
  const gr = Math.max(0, Math.min(rows - 1, Math.floor(gy / cell)));
  if (blocked[sr][sc] || blocked[gr][gc]) return [];

  const key = (c, r) => r * cols + c;
  const open = [{ c: sc, r: sr, g: 0, f: 0, parent: -1 }];
  const came = new Map();
  const gScore = new Map();
  gScore.set(key(sc, sr), 0);
  const closed = new Set();
  const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];

  let found = null;
  let iter = 0;
  while (open.length && iter++ < 800) {
    open.sort((a, b) => a.f - b.f);
    const cur = open.shift();
    const ck = key(cur.c, cur.r);
    if (closed.has(ck)) continue;
    closed.add(ck);
    if (cur.c === gc && cur.r === gr) {
      found = cur;
      break;
    }
    for (const [dc, dr] of dirs) {
      const nc = cur.c + dc, nr = cur.r + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      if (blocked[nr][nc]) continue;
      // prevent cutting corners through walls
      if (dc !== 0 && dr !== 0) {
        if (blocked[cur.r][nc] || blocked[nr][cur.c]) continue;
      }
      const nk = key(nc, nr);
      if (closed.has(nk)) continue;
      const step = (dc !== 0 && dr !== 0) ? 1.414 : 1;
      const ng = cur.g + step;
      if (ng >= (gScore.get(nk) || Infinity)) continue;
      gScore.set(nk, ng);
      const h = Math.hypot(nc - gc, nr - gr);
      open.push({ c: nc, r: nr, g: ng, f: ng + h, parent: ck });
      came.set(nk, { c: cur.c, r: cur.r });
    }
  }
  if (!found) return [];
  const path = [];
  let k = key(found.c, found.r);
  path.push({ x: (found.c + 0.5) * cell, y: (found.r + 0.5) * cell });
  while (came.has(k)) {
    const p = came.get(k);
    path.push({ x: (p.c + 0.5) * cell, y: (p.r + 0.5) * cell });
    k = key(p.c, p.r);
  }
  path.reverse();
  return path;
}

function predictBullet(b, walls, frames, env) {
  // simulate a few frames with wall bounces (simplified)
  let x = b.x, y = b.y, vx = b.vx, vy = b.vy;
  const r = 2.5;
  const pts = [{ x, y }];
  for (let f = 0; f < frames; f++) {
    for (let s = 0; s < 3; s++) {
      x += vx / 3;
      y += vy / 3;
      for (const w of walls) {
        // simple bounce
        if (x > w.x - r && x < w.x + w.w + r && y > w.y - r && y < w.y + w.h + r) {
          // decide axis
          const dl = x - (w.x - r);
          const dr = (w.x + w.w + r) - x;
          const dt = y - (w.y - r);
          const db = (w.y + w.h + r) - y;
          const m = Math.min(dl, dr, dt, db);
          if (m === dl || m === dr) vx = -vx;
          else vy = -vy;
          // push out a bit
          if (m === dl) x = w.x - r - 0.1;
          else if (m === dr) x = w.x + w.w + r + 0.1;
          else if (m === dt) y = w.y - r - 0.1;
          else y = w.y + w.h + r + 0.1;
        }
      }
    }
    pts.push({ x, y });
  }
  return pts;
}

function threatFromBullets(you, bullets, walls, env) {
  let bestThreat = null;
  let bestDist = 1e9;
  for (const b of bullets) {
    if (b.owner === you.id) continue;
    // rough time to impact if coming toward us
    const dx = you.x - b.x, dy = you.y - b.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 280) continue;
    const vx = b.vx, vy = b.vy;
    const closing = -(dx * vx + dy * vy) / (d + 1e-6);
    if (closing < 0.3) continue; // not approaching
    // check if line roughly hits us
    const t = d / (Math.hypot(vx, vy) + 1e-6);
    if (t > 90) continue;
    const px = b.x + vx * t;
    const py = b.y + vy * t;
    if (dist(px, py, you.x, you.y) < 18) {
      if (d < bestDist) {
        bestDist = d;
        bestThreat = { b, t, d };
      }
    }
  }
  return bestThreat;
}

function chooseTarget(you, tanks, walls) {
  let best = null;
  let bestScore = 1e9;
  for (const t of tanks) {
    if (!t.alive || t.isYou) continue;
    const d = dist(you.x, you.y, t.x, t.y);
    const visible = canSee(you.x, you.y, t.x, t.y, walls, 5);
    let score = d;
    if (!visible) score += 120;
    if (t.shield) score += 40;
    // prefer closer + visible
    if (score < bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

function choosePowerup(you, powerups, walls, env) {
  let best = null;
  let bestScore = 1e9;
  for (const p of powerups) {
    const d = dist(you.x, you.y, p.x, p.y);
    if (d > 320) continue;
    let score = d;
    // priority: shield > boost > rapid > spread
    if (p.type === 'shield') score -= 80;
    else if (p.type === 'boost') score -= 50;
    else if (p.type === 'rapid') score -= 30;
    else score -= 10;
    if (!canSee(you.x, you.y, p.x, p.y, walls, 4)) score += 60;
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

function aimAt(you, target, bullets, walls, env) {
  // lead the target
  const dx = target.x - you.x;
  const dy = target.y - you.y;
  const d = Math.sqrt(dx * dx + dy * dy) + 1e-6;
  const bulletSpeed = env.bspd;
  // time estimate
  let t = d / bulletSpeed;
  // iterate lead
  let px = target.x + target.vx * t;
  let py = target.y + target.vy * t;
  for (let i = 0; i < 3; i++) {
    const nd = dist(you.x, you.y, px, py);
    t = nd / bulletSpeed;
    px = target.x + target.vx * t;
    py = target.y + target.vy * t;
  }
  // also inherit a bit of our velocity? (engine does 35%)
  const desired = Math.atan2(py - you.y, px - you.x);
  return desired;
}

function isPathClear(you, angle, distMax, walls, env) {
  const steps = 12;
  const r = env.tankR + 1;
  for (let i = 1; i <= steps; i++) {
    const t = (i / steps) * distMax;
    const x = you.x + Math.cos(angle) * t;
    const y = you.y + Math.sin(angle) * t;
    for (const w of walls) {
      if (pointInExpandedWall(x, y, w, r)) return false;
    }
  }
  return true;
}

function ai(state) {
  const { you, tanks, bullets, powerups, arena, env, frame, round } = state;
  const out = { up: false, down: false, left: false, right: false, fire: false };

  if (!you.alive) return out;

  // reset memory on new round
  if (round !== mem.round) {
    mem.round = round;
    mem.path = [];
    mem.pathIdx = 0;
    mem.lastPathFrame = -999;
    mem.stuck = 0;
    mem.lastX = you.x;
    mem.lastY = you.y;
    mem.targetId = -1;
    mem.dodgeDir = 0;
    mem.mode = 'hunt';
  }

  // stuck detection
  const moved = dist(you.x, you.y, mem.lastX, mem.lastY);
  if (moved < 0.4) mem.stuck++;
  else mem.stuck = Math.max(0, mem.stuck - 2);
  mem.lastX = you.x;
  mem.lastY = you.y;

  // threats
  const threat = threatFromBullets(you, bullets, arena.walls, env);

  // targets
  let target = null;
  for (const t of tanks) {
    if (t.id === mem.targetId && t.alive && !t.isYou) {
      target = t;
      break;
    }
  }
  if (!target) {
    target = chooseTarget(you, tanks, arena.walls);
    mem.targetId = target ? target.id : -1;
  }

  const power = choosePowerup(you, powerups, arena.walls, env);

  // decide mode
  if (threat && threat.d < 140) {
    mem.mode = 'dodge';
  } else if (mem.stuck > 12) {
    mem.mode = 'stuck';
  } else if (power && (!target || dist(you.x, you.y, power.x, power.y) < dist(you.x, you.y, target.x, target.y) * 0.7)) {
    mem.mode = 'power';
  } else {
    mem.mode = 'hunt';
  }

  // movement goal
  let goalX = you.x, goalY = you.y;
  if (mem.mode === 'dodge' && threat) {
    // strafe perpendicular to incoming
    const b = threat.b;
    const toMeX = you.x - b.x;
    const toMeY = you.y - b.y;
    const len = Math.hypot(toMeX, toMeY) + 1e-6;
    // perpendicular
    let px = -toMeY / len;
    let py = toMeX / len;
    // choose side that has more space / away from wall
    if (mem.dodgeDir === 0) {
      const test1 = isPathClear(you, Math.atan2(py, px), 40, arena.walls, env);
      const test2 = isPathClear(you, Math.atan2(-py, -px), 40, arena.walls, env);
      mem.dodgeDir = test1 ? 1 : (test2 ? -1 : 1);
    }
    px *= mem.dodgeDir;
    py *= mem.dodgeDir;
    goalX = you.x + px * 60;
    goalY = you.y + py * 60;
  } else if (mem.mode === 'power' && power) {
    goalX = power.x;
    goalY = power.y;
  } else if (target) {
    // keep some distance if very close, otherwise approach
    const d = dist(you.x, you.y, target.x, target.y);
    if (d < 55) {
      // back off a bit
      const ang = Math.atan2(you.y - target.y, you.x - target.x);
      goalX = you.x + Math.cos(ang) * 40;
      goalY = you.y + Math.sin(ang) * 40;
    } else {
      goalX = target.x;
      goalY = target.y;
    }
  }

  // pathfinding (recompute every ~12 AI ticks ≈ 48 frames)
  if (frame - mem.lastPathFrame > 48 || mem.path.length === 0) {
    const grid = buildGrid(arena, env);
    mem.path = aStar(grid, you.x, you.y, goalX, goalY);
    mem.pathIdx = 0;
    mem.lastPathFrame = frame;
  }

  // follow path
  let moveAngle = you.angle;
  if (mem.path.length > 0) {
    // advance index if close
    while (mem.pathIdx < mem.path.length - 1 &&
           dist(you.x, you.y, mem.path[mem.pathIdx].x, mem.path[mem.pathIdx].y) < 22) {
      mem.pathIdx++;
    }
    const wp = mem.path[Math.min(mem.pathIdx, mem.path.length - 1)];
    moveAngle = Math.atan2(wp.y - you.y, wp.x - you.x);
  } else {
    moveAngle = Math.atan2(goalY - you.y, goalX - you.x);
  }

  // stuck recovery
  if (mem.mode === 'stuck') {
    out.down = true;
    out.left = (frame % 20 < 10);
    out.right = !out.left;
    // occasional fire to clear
    if (you.cool <= 0 && frame % 30 === 0) out.fire = true;
    return out;
  }

  // steering
  let angDiff = normAngle(moveAngle - you.angle);
  const turnDead = 0.13;
  if (angDiff > turnDead) {
    out.right = true;
  } else if (angDiff < -turnDead) {
    out.left = true;
  }

  // forward / reverse
  const facingOk = Math.abs(angDiff) < 0.55;
  if (facingOk) {
    // if goal is behind, reverse
    if (Math.abs(angDiff) > 2.0) {
      out.down = true;
    } else {
      out.up = true;
    }
  } else if (Math.abs(angDiff) > 1.8) {
    // almost opposite - reverse while turning
    out.down = true;
  } else {
    // turn in place a bit
    if (Math.abs(angDiff) > 0.9) {
      // slight reverse to help turn
      out.down = true;
    }
  }

  // dodge override: also push sideways by turning
  if (mem.mode === 'dodge') {
    out.up = true;
    if (mem.dodgeDir > 0) out.right = true;
    else out.left = true;
  }

  // shooting
  if (target && you.cool <= 0) {
    const desired = aimAt(you, target, bullets, arena.walls, env);
    const aimDiff = normAngle(desired - you.angle);
    const d = dist(you.x, you.y, target.x, target.y);
    const visible = canSee(you.x, you.y, target.x, target.y, arena.walls, 4);

    // fire if roughly aimed and not too close to wall in front
    if (Math.abs(aimDiff) < 0.18 && visible && d < 380) {
      // check muzzle not too close to wall
      const mx = you.x + Math.cos(you.angle) * 16;
      const my = you.y + Math.sin(you.angle) * 16;
      let nearWall = false;
      for (const w of arena.walls) {
        if (pointInExpandedWall(mx, my, w, 6)) {
          nearWall = true;
          break;
        }
      }
      if (!nearWall) {
        out.fire = true;
        // while aiming hard, slow down a bit
        if (Math.abs(aimDiff) < 0.08) {
          // fine
        } else {
          // keep turning
          if (aimDiff > 0) { out.right = true; out.left = false; }
          else { out.left = true; out.right = false; }
        }
      }
    } else if (Math.abs(aimDiff) < 0.35 && visible && d < 220) {
      // still turn toward target even if not firing yet
      if (aimDiff > 0.05) { out.right = true; out.left = false; }
      else if (aimDiff < -0.05) { out.left = true; out.right = false; }
    }
  }

  // opportunistic fire at nearby visible enemies even if not main target
  if (!out.fire && you.cool <= 0) {
    for (const t of tanks) {
      if (!t.alive || t.isYou) continue;
      const d = dist(you.x, you.y, t.x, t.y);
      if (d > 160) continue;
      if (!canSee(you.x, you.y, t.x, t.y, arena.walls, 4)) continue;
      const desired = Math.atan2(t.y - you.y, t.x - you.x);
      if (Math.abs(normAngle(desired - you.angle)) < 0.12) {
        out.fire = true;
        break;
      }
    }
  }

  // don't reverse and forward at same time
  if (out.up && out.down) out.down = false;
  if (out.left && out.right) {
    out.left = false;
    out.right = false;
  }

  return out;
}
