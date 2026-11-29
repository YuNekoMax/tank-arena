import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG,
  generateMaze,
  pickSpawns,
  createMatch,
  step,
  buildState,
  countBullets,
  eliminate,
  mulberry32,
} from '../src/engine.js';

const EMPTY = { up: false, down: false, left: false, right: false, fire: false };

function actionsFor(game, id, action) {
  const map = new Map();
  for (const p of game.players) map.set(p.id, p.id === id ? action : EMPTY);
  return map;
}

function setCustomArena(game, width, height, extraWalls = []) {
  const walls = [
    { x: 0, y: 0, w: width, h: CONFIG.WALL },
    { x: 0, y: height - CONFIG.WALL, w: width, h: CONFIG.WALL },
    { x: 0, y: 0, w: CONFIG.WALL, h: height },
    { x: width - CONFIG.WALL, y: 0, w: CONFIG.WALL, h: height },
  ].concat(extraWalls);
  game.walls = walls;
  game.map = { width, height, cell: CONFIG.CELL, cols: width / CONFIG.CELL, rows: height / CONFIG.CELL, walls };
}

test('迷宫：墙体在格子线上，格心可通行', () => {
  for (const [cols, rows] of [
    [15, 10],
    [18, 12],
    [24, 16],
    [30, 20],
  ]) {
    const map = generateMaze(cols, rows, mulberry32(cols * 31 + rows));
    assert.equal(map.walls.length >= 4, true);
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < rows; y++) {
        const cx = x * map.cell + map.cell / 2;
        const cy = y * map.cell + map.cell / 2;
        for (const w of map.walls) {
          const inside =
            cx > w.x - CONFIG.TANK_R &&
            cx < w.x + w.w + CONFIG.TANK_R &&
            cy > w.y - CONFIG.TANK_R &&
            cy < w.y + w.h + CONFIG.TANK_R;
          assert.equal(inside, false, `格心 (${x},${y}) 离墙太近`);
        }
      }
    }
  }
});

test('出生点：数量正确且都在格子中心', () => {
  const map = generateMaze(18, 12, mulberry32(7));
  const spawns = pickSpawns(map, 10, mulberry32(9));
  assert.equal(spawns.length, 10);
  const keys = new Set();
  for (const s of spawns) {
    const cx = Math.floor(s.x / map.cell);
    const cy = Math.floor(s.y / map.cell);
    assert.equal(s.x, cx * map.cell + map.cell / 2);
    assert.equal(s.y, cy * map.cell + map.cell / 2);
    const k = `${cx},${cy}`;
    assert.equal(keys.has(k), false);
    keys.add(k);
  }
});

test('五键惯性：松手后仍会滑行', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 2000, 2000);
  game.players[0].x = 100;
  game.players[0].y = 100;
  game.players[0].angle = 0;
  game.players[1].x = 1800;
  game.players[1].y = 1800;
  game.roundEnd = 0;

  for (let i = 0; i < 60; i++) step(game, actionsFor(game, 0, { ...EMPTY, up: true }));
  const speedBefore = Math.hypot(game.players[0].vx, game.players[0].vy);
  assert.ok(speedBefore > 1.5, `极速 ${speedBefore}`);
  const xBefore = game.players[0].x;
  for (let i = 0; i < 5; i++) step(game, actionsFor(game, 0, EMPTY));
  const xAfter = game.players[0].x;
  const speedAfter = Math.hypot(game.players[0].vx, game.players[0].vy);
  assert.ok(xAfter > xBefore, '松手后应继续滑行');
  assert.ok(speedAfter < speedBefore, '速度应逐渐衰减');
});

test('坦克会被墙挡住', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 400, 400, [{ x: 140, y: 60, w: CONFIG.WALL, h: 280 }]);
  const p = game.players[0];
  p.x = 100;
  p.y = 200;
  p.angle = 0;
  p.vx = 0;
  p.vy = 0;
  game.players[1].x = 380;
  game.players[1].y = 380;
  game.roundEnd = 0;

  for (let i = 0; i < 120; i++) step(game, actionsFor(game, 0, { ...EMPTY, up: true }));
  assert.ok(p.x + CONFIG.TANK_R <= 140 + 0.5, `坦克 x=${p.x}`);
  assert.ok(p.x > 110, '坦克应该已经向前开了一段');
});

test('炮弹反弹后可以打中自己', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 400, 400, [{ x: 300, y: 0, w: CONFIG.WALL, h: 400 }]);
  const p = game.players[0];
  p.x = 100;
  p.y = 100;
  p.angle = 0;
  game.players[1].x = 380;
  game.players[1].y = 380;
  game.roundEnd = 0;

  let bounced = false;
  for (let i = 0; i < 300 && p.alive; i++) {
    step(game, actionsFor(game, 0, { ...EMPTY, fire: true }));
    if (game.bullets.some((b) => b.vx < 0)) bounced = true;
  }
  assert.equal(p.alive, false, '反弹弹应打中射手自己');
  assert.equal(game.players[0].kills, 0, '自杀不计击杀');
  assert.ok(bounced, '炮弹应反弹');
});

test('开火只受冷却限制，场上子弹不设上限', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 3000, 3000);
  const p = game.players[0];
  p.x = 100;
  p.y = 100;
  p.angle = 0;
  game.players[1].x = 2800;
  game.players[1].y = 2800;
  game.roundEnd = 0;

  for (let i = 0; i < 300; i++) {
    step(game, actionsFor(game, 0, { ...EMPTY, fire: true }));
  }
  assert.ok(p.shots >= 28 && p.shots <= 31, `300 帧内开火 ${p.shots} 次`);
  assert.ok(countBullets(game, p.id) > 5, '场上子弹不应被 5 发上限卡住');
});

test('护盾：抵挡一次致命命中后破碎', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 800, 600);
  const p = game.players[0];
  p.x = 200;
  p.y = 200;
  p.angle = 0;
  p.shield = 1;
  game.players[1].x = 600;
  game.players[1].y = 500;

  game.bullets.push({ owner: 1, x: 200, y: 200, vx: 0, vy: 0, age: 30 });
  step(game, new Map());
  assert.equal(p.alive, true);
  assert.equal(p.shield, 0);
  assert.ok(game.effects.some((e) => e.type === 'shield'));

  game.bullets.push({ owner: 1, x: 200, y: 200, vx: 0, vy: 0, age: 30 });
  step(game, new Map());
  assert.equal(p.alive, false);
  assert.ok(game.effects.some((e) => e.type === 'explosion'));
});

test('道具：拾取、散弹与刷新', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: mulberry32(11),
  });
  setCustomArena(game, 800, 600);
  const p = game.players[0];
  p.x = 200;
  p.y = 200;
  p.angle = 0;
  game.players[1].x = 600;
  game.players[1].y = 500;
  game.powerups.push({ id: 1, type: 'shield', x: 200, y: 200 });
  step(game, new Map());
  assert.equal(p.shield, 1);
  assert.equal(game.powerups.length, 0);
  assert.ok(game.effects.some((e) => e.type === 'pickup'));

  p.spread = 1;
  const before = game.bullets.length;
  step(game, actionsFor(game, 0, { ...EMPTY, fire: true }));
  assert.equal(game.bullets.length - before, 3, '散弹应一次发射三颗');
  assert.equal(p.spread, 0);

  // 跑够刷道具的时间，场上应有道具且不超过上限
  for (let i = 0; i < CONFIG.POWER_EVERY + 10; i++) step(game, new Map());
  assert.ok(game.powerups.length >= 1);
  assert.ok(game.powerups.length <= CONFIG.POWER_MAX);
  for (const pu of game.powerups) {
    const cell = game.map.cell;
    assert.equal((pu.x - cell / 2) % cell, 0);
    assert.equal((pu.y - cell / 2) % cell, 0);
  }
});

test('加速道具提高极速', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 3000, 3000);
  const p = game.players[0];
  p.x = 100;
  p.y = 100;
  p.angle = 0;
  game.players[1].x = 2800;
  game.players[1].y = 2800;
  p.boost = CONFIG.BOOST_FRAMES;

  for (let i = 0; i < 80; i++) step(game, actionsFor(game, 0, { ...EMPTY, up: true }));
  const speed = Math.hypot(p.vx, p.vy);
  assert.ok(speed > CONFIG.VMAX, `加速后速度 ${speed} 应超过基础极速 ${CONFIG.VMAX}`);
  assert.ok(speed <= CONFIG.VMAX * CONFIG.BOOST_MUL + 0.01);
});

test('轮次：淘汰对手得 1 分并进入下一轮', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  game.players[1].alive = false;
  step(game, new Map());
  assert.equal(game.players[0].score, 1);
  assert.ok(game.roundEnd > 0);
  const firstRound = game.round;
  for (let i = 0; i < CONFIG.INTER_ROUND + 5; i++) step(game, new Map());
  assert.equal(game.round, firstRound + 1);
  assert.ok(game.players.every((p) => p.alive));
});

test('先到 8 分结束比赛', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    firstTo: 2,
    rand: () => 0.1,
  });
  game.players[0].score = 1;
  game.players[1].alive = false;
  step(game, new Map());
  assert.equal(game.players[0].score, 2);
  for (let i = 0; i < CONFIG.INTER_ROUND + 5; i++) step(game, new Map());
  assert.equal(game.over, true);
  assert.equal(game.winner.id, 0);
});

test('buildState：全图信息和自身状态', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
      { name: 'C', color: '#222' },
    ],
    cols: 15,
    rows: 10,
    rand: mulberry32(3),
  });
  const p = game.players[0];
  game.bullets.push({ owner: p.id, x: 10, y: 10, vx: 1, vy: 0, age: 30 });
  game.powerups.push({ id: 1, type: 'boost', x: 100, y: 100 });
  const s = buildState(game, p);
  assert.equal(s.round, 1);
  assert.equal(s.tanks.length, 3);
  assert.equal(s.bullets.length, 1);
  assert.equal(s.powerups.length, 1);
  assert.equal(s.you.shield, 0);
  assert.equal(typeof s.you.cool, 'number');
  assert.equal(s.tanks.find((t) => t.isYou).id, p.id);
  assert.equal(s.arena.walls, game.walls);
  assert.equal(s.env.tankR, CONFIG.TANK_R);
  assert.equal(s.arena.width, 600);
});

test('激光：穿透并击毁路径上的所有敌人', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
      { name: 'C', color: '#222' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 900, 600);
  const [a, b, c] = game.players;
  a.x = 100;
  a.y = 300;
  a.angle = 0;
  a.cool = 0;
  a.laser = 1;
  b.x = 300;
  b.y = 300;
  c.x = 500;
  c.y = 300;

  step(game, actionsFor(game, 0, { ...EMPTY, fire: true }));
  assert.equal(a.laser, 0);
  assert.equal(b.alive, false);
  assert.equal(c.alive, false);
  assert.equal(a.kills, 2);
  assert.ok(game.effects.some((e) => e.type === 'laser'));
  assert.ok(game.effects.some((e) => e.type === 'explosion'));
});

test('激光会被护盾挡下一次', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 800, 600);
  const [a, b] = game.players;
  a.x = 100;
  a.y = 300;
  a.angle = 0;
  a.cool = 0;
  a.laser = 1;
  b.x = 300;
  b.y = 300;
  b.shield = 1;

  step(game, actionsFor(game, 0, { ...EMPTY, fire: true }));
  assert.equal(b.alive, true);
  assert.equal(b.shield, 0);
  assert.ok(game.effects.some((e) => e.type === 'shield'));
});

test('拾取激光道具后获得一次激光', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  setCustomArena(game, 800, 600);
  const a = game.players[0];
  a.x = 200;
  a.y = 200;
  game.players[1].x = 600;
  game.players[1].y = 500;
  game.powerups.push({ id: 7, type: 'laser', x: 200, y: 200 });
  step(game, new Map());
  assert.equal(a.laser, 1);
  assert.equal(game.powerups.length, 0);
});

test('脚本卡死判负：eliminate 直接淘汰坦克', () => {
  const game = createMatch({
    players: [
      { name: 'A', color: '#000' },
      { name: 'B', color: '#111' },
    ],
    cols: 18,
    rows: 12,
    rand: () => 0.1,
  });
  const ok = eliminate(game, 1, '脚本卡死');
  assert.equal(ok, true);
  assert.equal(game.players[1].alive, false);
  assert.equal(game.players[0].score, 1);
  assert.ok(game.roundEnd > 0);
  assert.ok(game.events.some((e) => e.includes('脚本卡死')));
  assert.ok(game.effects.some((e) => e.type === 'explosion'));
});
