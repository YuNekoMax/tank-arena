// 生成喂给外部 AI 的系统提示词。数值全部来自 CONFIG，保证与引擎一致。
import { CONFIG } from './engine.js';

const EXAMPLE_STATE = {
  frame: 124,
  round: 2,
  firstTo: CONFIG.FIRST_TO,
  arena: {
    width: 720,
    height: 480,
    cell: 40,
    walls: [
      { x: 0, y: 0, w: 720, h: 4 },
      { x: 0, y: 476, w: 720, h: 4 },
      { x: 0, y: 0, w: 4, h: 480 },
      { x: 716, y: 0, w: 4, h: 480 },
      { x: 158, y: 0, w: 4, h: 120 },
      { x: 318, y: 118, w: 164, h: 4 },
      { x: 198, y: 238, w: 4, h: 200 },
      { x: 358, y: 356, w: 160, h: 4 },
    ],
  },
  env: {
    cell: CONFIG.CELL,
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
    id: 0,
    x: 300.5,
    y: 200.5,
    angle: 0.7854,
    vx: 1.2,
    vy: 0.4,
    alive: true,
    cool: 0,
    shield: 0,
    spread: 0,
    boost: 0,
    rapid: 0,
    laser: 0,
  },
  tanks: [
    { id: 0, name: '示例 A', x: 300.5, y: 200.5, vx: 1.2, vy: 0.4, angle: 0.7854, alive: true, shield: 0, laser: 0, isYou: true },
    { id: 1, name: '示例 B', x: 540.5, y: 120.5, vx: -0.8, vy: 0.2, angle: 2.9, alive: true, shield: 1, laser: 0, isYou: false },
    { id: 2, name: '示例 C', x: 120.5, y: 400.5, vx: 0, vy: 0, angle: -1.2, alive: false, shield: 0, laser: 0, isYou: false },
  ],
  bullets: [
    { owner: 0, x: 338, y: 236, vx: 3.7, vy: 1.4 },
    { owner: 1, x: 500, y: 92, vx: -2.1, vy: 3.2 },
  ],
  powerups: [
    { id: 1, type: 'boost', x: 420.5, y: 300.5 },
    { id: 2, type: 'shield', x: 180.5, y: 60.5 },
    { id: 3, type: 'laser', x: 360.5, y: 420.5 },
  ],
};

export function buildPrompt(mapKey = 'normal') {
  const cols = mapKey === 'small' ? 16 : mapKey === 'large' ? 24 : mapKey === 'huge' ? 30 : 18;
  const rows = mapKey === 'small' ? 10 : mapKey === 'large' ? 16 : mapKey === 'huge' ? 20 : 12;
  return `你是经典网页游戏《坦克动荡（Tank Trouble）》的对战 AI。请写一个 JavaScript 脚本，只输出一个 .js 文件的完整内容，不要解释、不要用代码块包裹。

## 你要写的函数
function ai(state) { ... }
- 物理 60Hz，AI 每 ${CONFIG.AI_EVERY} 个物理帧被调用一次（15Hz）；返回的五个布尔值会保持 ${CONFIG.AI_EVERY} 个物理帧。
- 返回格式：{ up: 前进, down: 倒车, left: 逆时针转, right: 顺时针转, fire: 开火 }
- 顶层可以用 let / const 保存跨帧记忆；每轮 state.round 会变，需要按 round 重置记忆。
- 必须同步返回，单次决策超过 ${CONFIG.REPLY_TIMEOUT}ms 连续 3 次会被判为卡死并直接淘汰；不能联网、不能访问 DOM、不要死循环。

## 场地与物理（全部按 60Hz 物理帧）
- 本轮场地 ${cols}×${rows} 格，每格 ${CONFIG.CELL}px（以 state.arena 为准）；墙体是厚 ${CONFIG.WALL}px 的矩形，坐标见 state.arena.walls。
- 坦克碰撞半径 ${CONFIG.TANK_R}px，车身视觉约 22×16px，炮管约 12px。
- 坦克有惯性：加速度 ${CONFIG.ACC}px/帧²，摩擦 ×${CONFIG.FRIC}/帧，极速 ${CONFIG.VMAX}px/帧；转向 ${CONFIG.TURN}rad/帧。松开前进不会立刻停，大约 20+ 帧才滑停。
- 撞墙：墙矩形向外扩 ${CONFIG.TANK_R}px 做 AABB 碰撞，法向速度乘 -0.15、切向保留，所以会贴着墙滑。
- 坦克相撞按圆形互相推开。

## 炮弹
- 速度 ${CONFIG.BSPD}px/帧，并继承开火瞬间坦克 35% 的速度。
- 撞墙镜面反弹；每个物理帧内部做 3 个子步。
- 命中判定：与坦克圆心距 < ${CONFIG.TANK_R + 3}px 即击毁；子弹撞墙使用 2.5px 半径。
- 寿命 ${Math.round(CONFIG.BLIFE / 60)} 秒（${CONFIG.BLIFE} 帧）。
- 【开火限制】子弹不限数量，只受冷却限制：两次开火至少间隔 ${CONFIG.FCOOL} 帧（连射道具期间 ${CONFIG.RAPID_COOL} 帧）；冷却中 fire:true 无效。
- 出膛 ${CONFIG.SELFSAFE} 帧内不会打到自己；之后自己的流弹也能打死自己。
- 炮口贴墙时引擎会自动把出膛点收回到墙前，不会隔墙生成子弹。

## 随机道具
- 每 ${Math.round(CONFIG.POWER_EVERY / 60)} 秒在随机空地刷一个道具，场上最多 ${CONFIG.POWER_MAX} 个；坦克碰到就拾取（拾取距离约 ${CONFIG.TANK_R + CONFIG.POWER_PICKUP}px）。
- boost 加速：${CONFIG.BOOST_FRAMES / 60} 秒内加速度和极速 ×${CONFIG.BOOST_MUL}。
- rapid 连射：${CONFIG.RAPID_FRAMES / 60} 秒内开火冷却减半（${CONFIG.RAPID_COOL} 帧）。
- spread 散弹：下一发变成三连扇形（偏角 ±0.18rad）。
- shield 护盾：抵挡一次致命命中后破碎（也能挡一次激光）。
- laser 激光：拾取后下一发改成瞬发激光，最多反弹 6 次，穿透并击毁路径上的所有敌方坦克。
- powerups 会出现在 state 里；利用道具是拉开差距的关键。

## 赛制
- 每轮随机迷宫、随机出生点，坦克满状态。最后存活者得 1 分；超时（${Math.round(CONFIG.ROUND_MAX / 60)} 秒）无人得分。
- 先到 ${CONFIG.FIRST_TO} 分赢下整场比赛；每轮开始 state.round 加一，frame 从 0 重新计数。

## state
{
  frame, round, firstTo,
  arena: { width, height, cell, walls: [{x,y,w,h}] },
  env: { cell, baseCell, tankR, bspd, vmax, acc, fric, turn, fcool, blife, selfSafe, aiEvery,
         powerEvery, powerMax, powerPickup, boostFrames, rapidFrames, boostMul, rapidCool },
  you:   { id, x, y, angle, vx, vy, alive, cool, shield, spread, boost, rapid, laser },
  tanks: [{ id, name, x, y, vx, vy, angle, alive, shield, laser, isYou }],
  bullets: [{ owner, x, y, vx, vy }],
  powerups: [{ id, type: 'boost'|'rapid'|'spread'|'shield', x, y }],
}
- 坐标单位 px；angle 是弧度（0 = 向右，顺时针增）；vx / vy 是 px/物理帧。
- 全图视野：所有坦克、子弹和道具坐标都可见。
- you.cool 是距离可开火还剩的物理帧数；you.shield 为 1 表示有护盾；you.spread 为 1 表示下一发会散射；you.laser 为 1 表示下一发是激光；you.boost / you.rapid 是剩余秒数。
- tanks[].shield 表示敌人有没有护盾；tanks[].laser 表示敌人是否捏着激光。
- 所有坦克都有 vx / vy（px/物理帧），可以直接用来预判走位和提前量。
- walls 数组每次都是新拷贝，不要用数组引用做缓存键。

state 示例：
${JSON.stringify(EXAMPLE_STATE, null, 2)}

## 实现提示
- 推荐做全局 BFS / A* 寻路；只朝敌人直线走会被墙卡住。墙在格子边界上，不能只看格心，相邻格之间也要做碰撞检查。
- 转向有惯性：一次决策实际转 ${(CONFIG.TURN * CONFIG.AI_EVERY).toFixed(3)}rad，瞄准死区建议 0.12~0.16rad，否则会反复过冲抖动。
- 子弹不限量，但冷却和弹道会暴露位置；别对着近墙乱射，自己的流弹也会打死自己。
- 预判弹道和敌人移动，躲弹要往弹道侧面闪，并考虑多次反弹。
- 卡住时用倒车 + 转向脱困；每轮重置目标、路径和卡死计数。
- 计算量要控制：路径每十几帧重算即可，别每个决策都重建整张图。


只输出脚本代码本身：从第一行代码开始，不要任何解释，不要代码块标记。
`;
}
