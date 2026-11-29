// 弹壳回廊 · 核心引擎（经典坦克动荡规则）
// 60Hz 物理，AI 15Hz 决策；五键控制、惯性滑行、反弹子弹、多轮积分。
// 纯逻辑，不依赖 DOM。

export const CONFIG = {
  CELL: 40, // 基础格
  WALL: 4, // 墙厚
  TANK_R: 9, // 坦克碰撞半径
  ACC: 0.22, // 加速度 px/帧²
  FRIC: 0.9, // 摩擦力
  VMAX: 2.4, // 极速 px/帧
  TURN: 0.055, // 转向 rad/帧
  AI_EVERY: 4, // 每 4 个物理帧决策一次（15Hz）
  BSPD: 3.4, // 子弹速度 px/帧
  BLIFE: 600, // 子弹寿命（帧）=10s
  FCOOL: 10, // 开火冷却（帧）
  SELFSAFE: 20, // 出膛后对己安全的帧数
  POWER_EVERY: 300, // 每 5 秒刷一个道具
  POWER_MAX: 3, // 场上最多 3 个道具
  POWER_PICKUP: 9, // 拾取距离（再加坦克半径）
  BOOST_FRAMES: 480, // 加速持续 8 秒
  RAPID_FRAMES: 480, // 连射持续 8 秒
  BOOST_MUL: 1.5, // 加速倍率
  RAPID_COOL: 5, // 连射冷却（帧）
  ROUND_MAX: 2700, // 单轮上限（帧）=45s
  INTER_ROUND: 90, // 轮间休息（帧）=1.5s
  FIRST_TO: 8, // 先到几分赢下比赛
  MAX_TANKS: 10,
  REPLY_TIMEOUT: 50, // AI 单次决策超时（ms）
};

export const MAP_PRESETS = {
  small: { cols: 16, rows: 10 },
  normal: { cols: 18, rows: 12 },
  large: { cols: 24, rows: 16 },
  huge: { cols: 30, rows: 20 },
};

const EMPTY_ACTION = Object.freeze({ up: false, down: false, left: false, right: false, fire: false });

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/* ---------------- 迷宫 ---------------- */

// 在 2×2 格的宏格上生成完整迷宫：墙只落在 80px 网格线上，
// 通道净宽 76px，墙段互相连接成真正的迷宫。
export function generateMaze(cols, rows, rand = Math.random, step = 1) {
  const cell = CONFIG.CELL;
  const W = CONFIG.WALL;
  const mc = Math.floor(cols / step);
  const mr = Math.floor(rows / step);
  const M = cell * step;
  const width = cols * cell;
  const height = rows * cell;

  const right = Array.from({ length: mc }, () => Array(mr).fill(true));
  const bottom = Array.from({ length: mc }, () => Array(mr).fill(true));
  const visited = Array.from({ length: mc }, () => Array(mr).fill(false));
  const stack = [[0, 0]];
  visited[0][0] = true;

  while (stack.length) {
    const [x, y] = stack[stack.length - 1];
    const nb = [];
    if (x + 1 < mc && !visited[x + 1][y]) nb.push([x + 1, y]);
    if (x - 1 >= 0 && !visited[x - 1][y]) nb.push([x - 1, y]);
    if (y + 1 < mr && !visited[x][y + 1]) nb.push([x, y + 1]);
    if (y - 1 >= 0 && !visited[x][y - 1]) nb.push([x, y - 1]);
    if (!nb.length) {
      stack.pop();
      continue;
    }
    const [nx, ny] = nb[Math.floor(rand() * nb.length)];
    if (nx > x) right[x][y] = false;
    else if (nx < x) right[nx][y] = false;
    else if (ny > y) bottom[x][y] = false;
    else bottom[x][ny] = false;
    visited[nx][ny] = true;
    stack.push([nx, ny]);
  }

  // 少量拆墙制造回路，但保留整体迷宫结构
  const loops = step === 1 ? 0.25 : 0.2;
  for (let x = 0; x < mc; x++) {
    for (let y = 0; y < mr; y++) {
      if (x < mc - 1 && right[x][y] && rand() < loops) right[x][y] = false;
      if (y < mr - 1 && bottom[x][y] && rand() < loops) bottom[x][y] = false;
    }
  }

  const walls = [
    { x: 0, y: 0, w: width, h: W },
    { x: 0, y: height - W, w: width, h: W },
    { x: 0, y: 0, w: W, h: height },
    { x: width - W, y: 0, w: W, h: height },
  ];

  for (let x = 0; x < mc; x++) {
    for (let y = 0; y < mr; y++) {
      if (x < mc - 1 && right[x][y]) {
        walls.push({ x: (x + 1) * M - W / 2, y: y * M - W / 2, w: W, h: M + W });
      }
      if (y < mr - 1 && bottom[x][y]) {
        walls.push({ x: x * M - W / 2, y: (y + 1) * M - W / 2, w: M + W, h: W });
      }
    }
  }

  return { cols, rows, cell, width, height, walls };
}

export function pickSpawns(map, n, rand = Math.random) {
  const cells = [];
  for (let x = 0; x < map.cols; x++) {
    for (let y = 0; y < map.rows; y++) cells.push([x, y]);
  }
  shuffle(cells, rand);

  const picks = [cells[0]];
  while (picks.length < n) {
    let best = null;
    let bd = -1;
    for (const c of cells) {
      if (picks.some((p) => p[0] === c[0] && p[1] === c[1])) continue;
      let d = Infinity;
      for (const p of picks) {
        const dd = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2;
        if (dd < d) d = dd;
      }
      if (d > bd) {
        bd = d;
        best = c;
      }
    }
    if (!best) break;
    picks.push(best);
  }

  return picks.map(([x, y]) => ({
    x: x * map.cell + map.cell / 2,
    y: y * map.cell + map.cell / 2,
  }));
}

/* ---------------- 对局 ---------------- */

export function createMatch({ players, cols, rows, firstTo = CONFIG.FIRST_TO, mazeStep = 1, rand = Math.random }) {
  const game = {
    players: players.map((p, i) => ({
      id: i,
      name: p.name,
      color: p.color,
      kind: p.kind || 'ai',
      x: 0,
      y: 0,
      angle: 0,
      vx: 0,
      vy: 0,
      alive: true,
      cool: 0,
      score: 0,
      kills: 0,
      shots: 0,
      shield: 0,
      spread: 0,
      boost: 0,
      rapid: 0,
      laser: 0,
    })),
    firstTo,
    cols,
    rows,
    mazeStep,
    rand,
    map: null,
    walls: [],
    bullets: [],
    powerups: [],
    effects: [],
    powerTimer: 0,
    nextPowerupId: 1,
    frame: 0,
    round: 0,
    roundEnd: 0,
    over: false,
    winner: null,
    events: [],
  };
  startRound(game);
  return game;
}

export function startRound(game) {
  const rand = game.rand;
  game.round++;
  game.frame = 0;
  game.roundEnd = 0;
  game.bullets = [];
  game.powerups = [];
  game.effects = [];
  game.powerTimer = 0;
  game.map = generateMaze(game.cols, game.rows, rand, game.mazeStep);
  game.walls = game.map.walls;

  const spawns = pickSpawns(game.map, game.players.length, rand);
  game.players.forEach((p, i) => {
    p.x = spawns[i].x;
    p.y = spawns[i].y;
    p.angle = Math.floor(rand() * 8) * (Math.PI / 4);
    p.vx = 0;
    p.vy = 0;
    p.alive = true;
    p.cool = 0;
    p.shield = 0;
    p.spread = 0;
    p.boost = 0;
    p.rapid = 0;
    p.laser = 0;
  });

  pushEvent(game, `第 ${game.round} 轮开始`);
}

function pushEvent(game, text) {
  game.events.unshift(text);
  if (game.events.length > 40) game.events.length = 40;
}

function aabb(cx, cy, r, w) {
  return cx + r > w.x && cx - r < w.x + w.w && cy + r > w.y && cy - r < w.y + w.h;
}

// 炮口贴墙时往回收，避免子弹生在墙里
function muzzle(p, walls, angle = p.angle) {
  const cx = Math.cos(angle);
  const cy = Math.sin(angle);
  for (let d = 15; d >= 6; d--) {
    const x = p.x + cx * d;
    const y = p.y + cy * d;
    let hit = false;
    for (const w of walls) {
      if (aabb(x, y, 3, w)) {
        hit = true;
        break;
      }
    }
    if (!hit) return { x, y };
  }
  return { x: p.x + cx * 5, y: p.y + cy * 5 };
}

export function countBullets(game, ownerId) {
  let n = 0;
  for (const b of game.bullets) if (b.owner === ownerId) n++;
  return n;
}

export function step(game, actions) {
  if (game.over) return;

  // 轮间休息
  if (game.roundEnd) {
    game.frame++;
    if (game.frame >= game.roundEnd) {
      const champ = game.players.find((p) => p.score >= game.firstTo);
      if (champ) {
        game.over = true;
        game.winner = champ;
        pushEvent(game, `${champ.name} 率先拿到 ${game.firstTo} 分，赢得比赛`);
      } else {
        startRound(game);
      }
    }
    return;
  }

  game.frame++;

  // 输入、加速、开火（子弹不限数量，只受冷却限制）
  for (const p of game.players) {
    if (!p.alive) continue;
    if (p.boost > 0) p.boost--;
    if (p.rapid > 0) p.rapid--;
    const act = actions.get(p.id) || EMPTY_ACTION;
    if (act.left) p.angle -= CONFIG.TURN;
    if (act.right) p.angle += CONFIG.TURN;

    const boost = p.boost > 0 ? CONFIG.BOOST_MUL : 1;
    const th = (act.up ? 1 : 0) - (act.down ? 1 : 0);
    p.vx += Math.cos(p.angle) * CONFIG.ACC * boost * th;
    p.vy += Math.sin(p.angle) * CONFIG.ACC * boost * th;

    if (act.fire && p.cool <= 0) {
      p.cool = p.rapid > 0 ? CONFIG.RAPID_COOL : CONFIG.FCOOL;
      p.shots++;
      if (p.laser > 0) {
        p.laser = 0;
        fireLaser(game, p);
      } else {
        const offsets = p.spread ? [-0.18, 0, 0.18] : [0];
        if (p.spread) p.spread = 0;
        const m0 = muzzle(p, game.walls, p.angle);
        game.effects.push({ type: 'shot', x: m0.x, y: m0.y, color: p.color, frame: game.frame });
        for (const off of offsets) {
          const a = p.angle + off;
          const m = muzzle(p, game.walls, a);
          game.bullets.push({
            owner: p.id,
            x: m.x,
            y: m.y,
            vx: p.vx * 0.35 + Math.cos(a) * CONFIG.BSPD,
            vy: p.vy * 0.35 + Math.sin(a) * CONFIG.BSPD,
            age: 0,
          });
        }
      }
    }
  }

  // 惯性、移动、撞墙
  for (const p of game.players) {
    if (!p.alive) continue;
    if (p.cool > 0) p.cool--;

    const boost = p.boost > 0 ? CONFIG.BOOST_MUL : 1;
    const maxSpeed = CONFIG.VMAX * boost;
    const sp = Math.hypot(p.vx, p.vy);
    if (sp > maxSpeed) {
      p.vx *= maxSpeed / sp;
      p.vy *= maxSpeed / sp;
    }
    p.vx *= CONFIG.FRIC;
    p.vy *= CONFIG.FRIC;
    p.x += p.vx;
    p.y += p.vy;

    for (const w of game.walls) {
      if (!aabb(p.x, p.y, CONFIG.TANK_R, w)) continue;
      const dl = p.x + CONFIG.TANK_R - w.x;
      const dr = w.x + w.w - (p.x - CONFIG.TANK_R);
      const dt = p.y + CONFIG.TANK_R - w.y;
      const db = w.y + w.h - (p.y - CONFIG.TANK_R);
      const m = Math.min(dl, dr, dt, db);
      if (m === dl) {
        p.x = w.x - CONFIG.TANK_R;
        p.vx *= -0.15;
      } else if (m === dr) {
        p.x = w.x + w.w + CONFIG.TANK_R;
        p.vx *= -0.15;
      } else if (m === dt) {
        p.y = w.y - CONFIG.TANK_R;
        p.vy *= -0.15;
      } else {
        p.y = w.y + w.h + CONFIG.TANK_R;
        p.vy *= -0.15;
      }
    }
  }

  // 坦克互相推开
  const alive = game.players.filter((p) => p.alive);
  for (let i = 0; i < alive.length; i++) {
    for (let j = i + 1; j < alive.length; j++) {
      const a = alive[i];
      const b = alive[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 0.01;
      const ov = CONFIG.TANK_R * 2 - d;
      if (ov > 0) {
        const nx = dx / d;
        const ny = dy / d;
        a.x -= (nx * ov) / 2;
        a.y -= (ny * ov) / 2;
        b.x += (nx * ov) / 2;
        b.y += (ny * ov) / 2;
      }
    }
  }

  // 道具刷新与拾取
  game.powerTimer++;
  if (game.powerTimer >= CONFIG.POWER_EVERY) {
    game.powerTimer = 0;
    spawnPowerup(game);
  }
  for (let i = game.powerups.length - 1; i >= 0; i--) {
    const pu = game.powerups[i];
    for (const p of game.players) {
      if (!p.alive) continue;
      if (Math.hypot(p.x - pu.x, p.y - pu.y) > CONFIG.TANK_R + CONFIG.POWER_PICKUP) continue;
      applyPowerup(p, pu.type);
      game.effects.push({ type: 'pickup', puType: pu.type, x: pu.x, y: pu.y, frame: game.frame });
      pushEvent(game, `${p.name} 拾取${POWERUP_LABELS[pu.type]}`);
      game.powerups.splice(i, 1);
      break;
    }
  }

  // 子弹
  for (let bi = game.bullets.length - 1; bi >= 0; bi--) {
    const b = game.bullets[bi];
    b.age++;
    let dead = b.age > CONFIG.BLIFE;

    for (let s = 0; s < 3 && !dead; s++) {
      b.x += b.vx / 3;
      b.y += b.vy / 3;

      for (const w of game.walls) {
        if (!aabb(b.x, b.y, 2.5, w)) continue;
        const dl = b.x + 2.5 - w.x;
        const dr = w.x + w.w - (b.x - 2.5);
        const dt = b.y + 2.5 - w.y;
        const db = w.y + w.h - (b.y - 2.5);
        const m = Math.min(dl, dr, dt, db);
        if (m === dl || m === dr) {
          b.vx = -b.vx;
          b.x = m === dl ? w.x - 2.7 : w.x + w.w + 2.7;
        } else {
          b.vy = -b.vy;
          b.y = m === dt ? w.y - 2.7 : w.y + w.h + 2.7;
        }
      }

      for (const p of game.players) {
        if (!p.alive) continue;
        if (b.owner === p.id && b.age < CONFIG.SELFSAFE) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < CONFIG.TANK_R + 3) {
          const killer = game.players[b.owner];
          if (p.shield > 0) {
            p.shield = 0;
            dead = true;
            game.effects.push({ type: 'shield', x: p.x, y: p.y, frame: game.frame });
            pushEvent(game, `${p.name} 的护盾挡下一发`);
          } else {
            p.alive = false;
            dead = true;
            game.effects.push({ type: 'explosion', x: p.x, y: p.y, color: p.color, frame: game.frame });
            pushEvent(
              game,
              `${p.name} 被 ${killer === p ? '自己的流弹' : killer.name} 击毁`
            );
            if (killer !== p) killer.kills++;
          }
          break;
        }
      }
    }

    if (dead) game.bullets.splice(bi, 1);
  }

  checkRoundEnd(game);
}

function checkRoundEnd(game) {
  if (game.roundEnd || game.over) return;
  const left = game.players.filter((p) => p.alive);
  if (!(left.length <= 1 || game.frame >= CONFIG.ROUND_MAX)) return;
  if (left.length === 1) {
    left[0].score++;
    pushEvent(game, `第 ${game.round} 轮：${left[0].name} 拿下一分（${left[0].score} 分）`);
  } else if (left.length === 0) {
    pushEvent(game, `第 ${game.round} 轮：全员阵亡，无人得分`);
  } else {
    pushEvent(game, `第 ${game.round} 轮：超时，无人得分`);
  }
  game.roundEnd = game.frame + CONFIG.INTER_ROUND;
}

// 外部判负：脚本卡死时由页面调用，直接淘汰这辆坦克
export function eliminate(game, id, reason = '判负') {
  if (!game || game.over || game.roundEnd) return false;
  const p = game.players[id];
  if (!p || !p.alive) return false;
  p.alive = false;
  game.effects.push({ type: 'explosion', x: p.x, y: p.y, color: p.color, frame: game.frame });
  pushEvent(game, `${p.name} ${reason}，已淘汰`);
  checkRoundEnd(game);
  return true;
}

const POWERUP_LABELS = { boost: '加速', rapid: '连射', spread: '散弹', shield: '护盾', laser: '激光' };
const POWERUP_TYPES = ['boost', 'rapid', 'spread', 'shield', 'laser'];

function applyPowerup(p, type) {
  if (type === 'boost') p.boost = CONFIG.BOOST_FRAMES;
  else if (type === 'rapid') p.rapid = CONFIG.RAPID_FRAMES;
  else if (type === 'spread') p.spread = 1;
  else if (type === 'shield') p.shield = 1;
  else if (type === 'laser') p.laser = 1;
}

function spawnPowerup(game) {
  if (game.powerups.length >= CONFIG.POWER_MAX) return;
  const cell = game.map.cell;
  const cols = game.map.cols;
  const rows = game.map.rows;
  for (let i = 0; i < 40; i++) {
    const x = Math.floor(game.rand() * cols) * cell + cell / 2;
    const y = Math.floor(game.rand() * rows) * cell + cell / 2;
    if (game.players.some((p) => p.alive && Math.hypot(p.x - x, p.y - y) < 80)) continue;
    if (game.powerups.some((pu) => Math.hypot(pu.x - x, pu.y - y) < 50)) continue;
    game.powerups.push({
      id: game.nextPowerupId++,
      type: POWERUP_TYPES[Math.floor(game.rand() * POWERUP_TYPES.length)],
      x,
      y,
    });
    return;
  }
}

function laserDamage(game, victim, owner) {
  if (victim.shield > 0) {
    victim.shield = 0;
    game.effects.push({ type: 'shield', x: victim.x, y: victim.y, frame: game.frame });
    pushEvent(game, `${victim.name} 的护盾挡下激光`);
    return;
  }
  victim.alive = false;
  game.effects.push({ type: 'explosion', x: victim.x, y: victim.y, color: victim.color, frame: game.frame });
  if (owner.id !== victim.id) owner.kills++;
  pushEvent(game, `${victim.name} 被 ${owner.name} 的激光击毁`);
}

// 激光：瞬发、可反弹、穿透，命中路径上的所有敌人
function fireLaser(game, owner) {
  const rad = owner.angle;
  let dx = Math.cos(rad);
  let dy = Math.sin(rad);
  let x = owner.x + dx * (CONFIG.TANK_R + 3);
  let y = owner.y + dy * (CONFIG.TANK_R + 3);
  const points = [{ x: x, y: y }];
  const hit = new Set();
  let traveled = 0;
  let bounces = 0;
  let sincePoint = 0;

  while (traveled < 1200 && bounces <= 6) {
    x += dx * 2;
    y += dy * 2;
    traveled += 2;
    sincePoint += 2;

    for (const w of game.walls) {
      if (!aabb(x, y, 2.5, w)) continue;
      const dl = x + 2.5 - w.x;
      const dr = w.x + w.w - (x - 2.5);
      const dt = y + 2.5 - w.y;
      const db = w.y + w.h - (y - 2.5);
      const m = Math.min(dl, dr, dt, db);
      if (m === dl || m === dr) {
        dx = -dx;
        x = m === dl ? w.x - 2.7 : w.x + w.w + 2.7;
      } else {
        dy = -dy;
        y = m === dt ? w.y - 2.7 : w.y + w.h + 2.7;
      }
      bounces++;
      break;
    }
    if (bounces > 6) {
      points.push({ x: x, y: y });
      break;
    }

    for (const t of game.players) {
      if (!t.alive || t.id === owner.id || hit.has(t.id)) continue;
      if (Math.hypot(t.x - x, t.y - y) < CONFIG.TANK_R + 3) {
        hit.add(t.id);
        laserDamage(game, t, owner);
      }
    }

    if (sincePoint >= 10) {
      points.push({ x: x, y: y });
      sincePoint = 0;
    }
  }
  points.push({ x: x, y: y });
  game.effects.push({ type: 'laser', points: points, color: owner.color, frame: game.frame });
}

/* ---------------- 给 AI 的观测 ---------------- */

// 全图视野：所有墙体、坦克和子弹坐标都可见。
export function buildState(game, p) {
  return {
    frame: game.frame,
    round: game.round,
    firstTo: game.firstTo,
    arena: {
      width: game.map.width,
      height: game.map.height,
      cell: game.map.cell,
      walls: game.walls,
    },
    env: {
      cell: game.map.cell,
      baseCell: CONFIG.CELL,
      tankR: CONFIG.TANK_R,
      bspd: CONFIG.BSPD,
      vmax: CONFIG.VMAX,
      acc: CONFIG.ACC,
      fric: CONFIG.FRIC,
      turn: CONFIG.TURN,
      fcool: CONFIG.FCOOL,
      blife: CONFIG.BLIFE,
      selfSafe: CONFIG.SELFSAFE,
      aiEvery: CONFIG.AI_EVERY,
      powerEvery: CONFIG.POWER_EVERY,
      powerMax: CONFIG.POWER_MAX,
      powerPickup: CONFIG.TANK_R + CONFIG.POWER_PICKUP,
      boostFrames: CONFIG.BOOST_FRAMES,
      rapidFrames: CONFIG.RAPID_FRAMES,
      boostMul: CONFIG.BOOST_MUL,
      rapidCool: CONFIG.RAPID_COOL,
    },
    you: {
      id: p.id,
      x: +p.x.toFixed(2),
      y: +p.y.toFixed(2),
      angle: +p.angle.toFixed(4),
      vx: +p.vx.toFixed(2),
      vy: +p.vy.toFixed(2),
      alive: p.alive,
      cool: p.cool,
      shield: p.shield,
      spread: p.spread,
      boost: +(p.boost / 60).toFixed(1),
      rapid: +(p.rapid / 60).toFixed(1),
      laser: p.laser,
    },
    tanks: game.players.map((o) => ({
      id: o.id,
      name: o.name,
      x: +o.x.toFixed(2),
      y: +o.y.toFixed(2),
      vx: +o.vx.toFixed(2),
      vy: +o.vy.toFixed(2),
      angle: +o.angle.toFixed(4),
      alive: o.alive,
      shield: o.shield,
      laser: o.laser,
      isYou: o.id === p.id,
    })),
    bullets: game.bullets.map((b) => ({
      owner: b.owner,
      x: +b.x.toFixed(2),
      y: +b.y.toFixed(2),
      vx: +b.vx.toFixed(2),
      vy: +b.vy.toFixed(2),
    })),
    powerups: game.powerups.map((pu) => ({
      id: pu.id,
      type: pu.type,
      x: +pu.x.toFixed(2),
      y: +pu.y.toFixed(2),
    })),
  };
}
