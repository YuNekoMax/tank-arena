// 弹壳回廊 · 页面逻辑：准备室、实时对局、渲染与状态栏
import {
  CONFIG,
  MAP_PRESETS,
  createMatch,
  step,
  buildState,
  eliminate,
  mulberry32,
} from './engine.js';
import { buildPrompt } from './prompt.js';
import { AIWorker, validateScript } from './sandbox.js';

const PALETTE = [
  '#E4573D',
  '#3D7BD9',
  '#3FA34D',
  '#E8B72C',
  '#8E5BC9',
  '#E06A9A',
  '#2FA7A0',
  '#D9822B',
  '#6D6BD9',
  '#5E7C8B',
];

const $ = (id) => document.getElementById(id);

const refs = {
  setup: $('setup'),
  arena: $('arena'),
  sizes: $('sizes'),
  mazeModes: $('mazeModes'),
  slots: $('slots'),
  rosterHint: $('rosterHint'),
  addSlot: $('btnAddSlot'),
  start: $('btnStart'),
  startHint: $('startHint'),
  btnNew: $('btnNew'),
  btnPause: $('btnPause'),
  btnPrompt: $('btnPrompt'),
  btnSound: $('btnSound'),
  board: $('board'),
  hudTime: $('hudTime'),
  hudAlive: $('hudAlive'),
  hudState: $('hudState'),
  sidebarAlive: $('sidebarAlive'),
  cards: $('cards'),
  matchLog: $('matchLog'),
  touchPad: $('touchPad'),
  result: $('result'),
  resultTitle: $('resultTitle'),
  resultSub: $('resultSub'),
  btnAgain: $('btnAgain'),
  btnBack: $('btnBack'),
  promptModal: $('promptModal'),
  promptText: $('promptText'),
  btnCopyPrompt: $('btnCopyPrompt'),
  btnClosePrompt: $('btnClosePrompt'),
  codeModal: $('codeModal'),
  codeText: $('codeText'),
  codeTitle: $('codeTitle'),
  btnSaveCode: $('btnSaveCode'),
  btnCancelCode: $('btnCancelCode'),
  btnCloseCode: $('btnCloseCode'),
  filePicker: $('filePicker'),
};

const state = {
  mode: 'setup', // setup | loading | running | paused | over
  mapKey: 'normal',
  mazeStep: 1,
  participants: [],
  game: null,
  actions: new Map(),
  loopToken: 0,
  rafId: 0,
  canvasInfo: null,
  cardRefs: [],
  activeSlot: -1,
  playerId: -1,
  input: { up: false, down: false, left: false, right: false, fire: false },
  lastRound: 0,
  lastDecisionRound: -1,
  lastDecisionFrame: -1,
  seenEffects: 0,
};

let finished = false;

const sfx = (() => {
  let ctx = null;
  let enabled = true;
  try {
    enabled = localStorage.getItem('tank-arena-sound') !== 'off';
  } catch (err) {
    enabled = true;
  }
  const last = {};
  const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;

  function ensure() {
    if (!AC) return false;
    if (!ctx) ctx = new AC();
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  }

  function tone(freq, type, dur, vol, slideTo, delay) {
    if (!ensure()) return;
    const t0 = ctx.currentTime + (delay || 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  function noise(dur, vol, freq) {
    if (!ensure()) return;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start();
  }

  const sounds = {
    shot: () => {
      noise(0.05, 0.045, 1200);
      tone(170, 'square', 0.06, 0.02, 70);
    },
    explosion: () => {
      noise(0.4, 0.16, 600);
      tone(85, 'sine', 0.35, 0.09, 35);
    },
    shield: () => {
      tone(880, 'sine', 0.12, 0.04, 1320);
    },
    pickup: () => {
      tone(660, 'sine', 0.08, 0.035);
      tone(990, 'sine', 0.1, 0.035, null, 0.07);
    },
    laser: () => {
      tone(1400, 'sawtooth', 0.28, 0.05, 220);
      noise(0.12, 0.04, 3000);
    },
    round: () => {
      tone(440, 'sine', 0.08, 0.03);
      tone(660, 'sine', 0.1, 0.03, null, 0.09);
    },
    win: () => {
      tone(523, 'sine', 0.14, 0.045);
      tone(659, 'sine', 0.14, 0.045, null, 0.12);
      tone(784, 'sine', 0.24, 0.05, null, 0.24);
    },
  };
  const gaps = { shot: 55, explosion: 70, shield: 60, pickup: 40, laser: 80 };

  return {
    play(name) {
      if (!enabled) return;
      const now = performance.now();
      if (gaps[name] && last[name] && now - last[name] < gaps[name]) return;
      last[name] = now;
      try {
        if (sounds[name]) sounds[name]();
      } catch (err) {
        /* 忽略音频错误 */
      }
    },
    unlock() {
      try {
        ensure();
      } catch (err) {
        /* 忽略 */
      }
    },
    toggle() {
      enabled = !enabled;
      try {
        localStorage.setItem('tank-arena-sound', enabled ? 'on' : 'off');
      } catch (err) {
        /* 忽略 */
      }
      if (enabled) this.unlock();
      return enabled;
    },
    get enabled() {
      return enabled;
    },
  };
})();

function updateSoundButton() {
  if (refs.btnSound) refs.btnSound.textContent = sfx.enabled ? '音效' : '静音';
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------------- 参赛者 ---------------- */

function addSlot() {
  if (state.participants.length >= CONFIG.MAX_TANKS) return;
  const used = new Set(state.participants.map((p) => p.color));
  const color = PALETTE.find((c) => !used.has(c)) || PALETTE[state.participants.length % PALETTE.length];
  state.participants.push({
    name: `AI ${String(state.participants.length + 1).padStart(2, '0')}`,
    color,
    kind: 'ai',
    code: '',
    status: 'empty',
    note: '未载入脚本',
    worker: null,
  });
  renderSlots();
}

function removeSlot(index) {
  const [removed] = state.participants.splice(index, 1);
  if (removed && removed.worker) removed.worker.dispose();
  renderSlots();
}

function badgeInfo(p) {
  if (p.kind === 'player') return { text: '玩家', cls: 'player' };
  if (p.status === 'ready') return { text: 'AI 就绪', cls: 'ready' };
  if (p.status === 'hung') return { text: '脚本卡死', cls: 'error' };
  if (p.status === 'checking') return { text: '校验中', cls: 'checking' };
  if (p.status === 'error') return { text: '脚本错误', cls: 'error' };
  return { text: '未载入', cls: '' };
}

function renderSlots() {
  refs.slots.innerHTML = '';
  state.participants.forEach((p, i) => {
    const badge = badgeInfo(p);
    const isPlayer = p.kind === 'player';
    const el = document.createElement('div');
    el.className = 'slot';
    el.dataset.idx = String(i);
    el.innerHTML = `
      <span class="chip-dot" style="background:${p.color}"></span>
      <div class="slot-body">
        <div class="slot-line">
          <input class="slot-name" maxlength="12" value="" />
          <span class="slot-badge ${badge.cls}">${escapeHtml(badge.text)}</span>
        </div>
        <p class="slot-note ${p.status === 'error' ? 'error' : ''}"></p>
        <div class="slot-actions">
          ${
            isPlayer
              ? ''
              : '<button type="button" data-act="upload">上传</button><button type="button" data-act="paste">粘贴</button>'
          }
          <button type="button" data-act="player">${isPlayer ? '改为 AI' : '玩家'}</button>
          <button type="button" data-act="remove">移除</button>
        </div>
      </div>`;
    el.querySelector('.slot-name').value = p.name;
    el.querySelector('.slot-note').textContent = p.note;
    refs.slots.appendChild(el);
  });
  updateStartState();
}

function updateStartState() {
  const ps = state.participants;
  refs.rosterHint.textContent = `${ps.length} / ${CONFIG.MAX_TANKS}`;
  refs.addSlot.disabled = ps.length >= CONFIG.MAX_TANKS;

  const ready = ps.length >= 2 && ps.every((p) => p.kind === 'player' || p.status === 'ready');
  refs.start.disabled = !ready || state.mode === 'loading';

  let hint;
  if (ps.length < 2) hint = '至少 2 位参赛者才能开局';
  else if (ps.some((p) => p.kind === 'ai' && p.status === 'checking')) hint = '正在校验脚本…';
  else if (ps.some((p) => p.kind === 'ai' && p.status === 'empty')) hint = '有参赛者还没载入脚本';
  else if (ps.some((p) => p.kind === 'ai' && p.status === 'error')) hint = '有脚本校验失败，请重新载入';
  else {
    const hasPlayer = ps.some((p) => p.kind === 'player');
    const dims = MAP_PRESETS[state.mapKey];
    hint = `共 ${ps.length} 辆坦克${hasPlayer ? '（含玩家）' : ''} · ${dims.cols}×${dims.rows} 迷宫 · ${state.mazeStep}×${state.mazeStep} 通道 · 先到 ${CONFIG.FIRST_TO} 分`;
  }
  if (state.mode === 'loading') hint = '正在准备对局…';
  refs.startHint.textContent = hint;
}

function loadCode(index, code, label) {
  const p = state.participants[index];
  if (!p) return;
  p.code = code;
  p.kind = 'ai';
  p.status = 'checking';
  p.note = '正在校验脚本…';
  renderSlots();
  validateScript(code).then((res) => {
    if (!state.participants.includes(p) || p.code !== code) return;
    if (res.ok) {
      p.status = 'ready';
      p.note = label;
    } else {
      p.status = 'error';
      p.note = res.error || '脚本校验失败';
    }
    renderSlots();
  });
}

function togglePlayer(index) {
  const p = state.participants[index];
  if (!p) return;
  if (p.kind === 'player') {
    p.kind = 'ai';
    p.status = 'empty';
    p.code = '';
    p.name = p.name === '玩家' ? `AI ${String(index + 1).padStart(2, '0')}` : p.name;
    p.note = '未载入脚本';
  } else {
    for (const q of state.participants) {
      if (q !== p && q.kind === 'player') {
        q.kind = 'ai';
        q.status = 'empty';
        q.code = '';
        q.note = '未载入脚本';
      }
    }
    p.kind = 'player';
    p.status = 'ready';
    p.code = '';
    p.name = '玩家';
    p.note = '方向键移动 / 空格开火，先到 ' + CONFIG.FIRST_TO + ' 分';
  }
  renderSlots();
}

/* ---------------- 开局 ---------------- */

function emptyAction() {
  return { up: false, down: false, left: false, right: false, fire: false };
}

function resetActions(game) {
  state.actions = new Map();
  for (const p of game.players) state.actions.set(p.id, emptyAction());
}

async function startGame() {
  if (state.mode === 'loading') return;
  const ps = state.participants;
  if (ps.length < 2) return;
  if (!ps.every((p) => p.kind === 'player' || p.status === 'ready')) return;

  state.mode = 'loading';
  state.loopToken++;
  finished = false;
  resetInput();
  sfx.unlock();
  updateStartState();
  refs.result.hidden = true;
  refs.btnNew.hidden = true;
  refs.btnPause.hidden = false;
  refs.btnPause.textContent = '暂停';

  for (const p of ps) {
    if (p.worker) {
      p.worker.dispose();
      p.worker = null;
    }
  }

  const dims = MAP_PRESETS[state.mapKey];
  const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
  const rand = mulberry32(seed);
  const game = createMatch({
    players: ps.map((p) => ({
      name: (p.name || 'AI').trim() || 'AI',
      color: p.color,
      kind: p.kind,
    })),
    cols: dims.cols,
    rows: dims.rows,
    firstTo: CONFIG.FIRST_TO,
    mazeStep: state.mazeStep,
    rand,
  });
  state.game = game;
  state.playerId = ps.findIndex((p) => p.kind === 'player');
  resetActions(game);
  state.lastRound = game.round;
  state.lastDecisionRound = -1;
  state.lastDecisionFrame = -1;

  const failures = [];
  await Promise.all(
    ps.map(async (p) => {
      if (p.kind !== 'ai') return;
      const worker = new AIWorker(p.code);
      p.worker = worker;
      const ok = await worker.start();
      if (!ok) failures.push({ p, error: worker.error || '脚本启动失败' });
    })
  );

  if (failures.length) {
    for (const { p, error } of failures) {
      p.status = 'error';
      p.note = error;
    }
    for (const p of ps) {
      if (p.worker) {
        p.worker.dispose();
        p.worker = null;
      }
    }
    state.game = null;
    state.mode = 'setup';
    renderSlots();
    updateStartState();
    refs.startHint.textContent = '有脚本启动失败，请重新载入后再试';
    return;
  }

  state.mode = 'running';
  refs.setup.hidden = true;
  refs.arena.hidden = false;
  refs.btnNew.hidden = false;
  refs.btnPause.hidden = false;
  refs.result.hidden = true;
  refs.touchPad.hidden = !(
    state.playerId >= 0 &&
    (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 720)
  );

  buildCards();
  setupCanvas(game);
  state.seenEffects = 0;
  sfx.play('round');
  updateHUD();
  updateCards();
  updateLog();
  state.loopToken++;
  gameLoop(state.loopToken);
}

function resetInput() {
  state.input.up = false;
  state.input.down = false;
  state.input.left = false;
  state.input.right = false;
  state.input.fire = false;
}

function gameLoop(token) {
  let last = performance.now();
  let acc = 0;
  let hudAcc = 1;
  let logAcc = 1;
  const FRAME = 1 / 60;

  const frame = (now) => {
    if (token !== state.loopToken || state.mode !== 'running') return;
    const game = state.game;
    if (!game) return;

    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    acc += dt;
    hudAcc += dt;
    logAcc += dt;

    let steps = 0;
    while (acc >= FRAME && steps < 8 && !game.over) {
      applyPlayerInput(game);
      maybeDecide(game, token);
      step(game, state.actions);
      if (game.round !== state.lastRound) {
        state.lastRound = game.round;
        resetActions(game);
        state.lastDecisionRound = -1;
        state.lastDecisionFrame = -1;
        state.seenEffects = 0;
        rebuildMap(game);
        for (let i = 0; i < state.participants.length; i++) {
          if (state.participants[i].status === 'hung') eliminate(game, i, '脚本卡死');
        }
        sfx.play('round');
        updateCards();
      }
      acc -= FRAME;
      steps++;
    }

    processSounds(game);

    if (hudAcc >= 0.1) {
      hudAcc = 0;
      updateHUD();
      updateCards();
    }
    if (logAcc >= 0.3) {
      logAcc = 0;
      updateLog();
    }

    drawFrame(game);

    if (game.over) {
      updateHUD();
      updateCards();
      updateLog();
      finishGame();
      return;
    }
    state.rafId = requestAnimationFrame(frame);
  };

  state.rafId = requestAnimationFrame(frame);
}

function applyPlayerInput(game) {
  if (state.playerId < 0) return;
  const pt = game.players[state.playerId];
  if (!pt || !pt.alive) return;
  state.actions.set(state.playerId, { ...state.input });
}

function maybeDecide(game, token) {
  if (game.roundEnd || game.over) return;
  if (game.frame % CONFIG.AI_EVERY !== 0) return;
  if (state.lastDecisionRound === game.round && state.lastDecisionFrame === game.frame) return;
  state.lastDecisionRound = game.round;
  state.lastDecisionFrame = game.frame;

  const round = game.round;
  for (const p of game.players) {
    if (!p.alive) continue;
    const part = state.participants[p.id];
    if (!part || part.kind !== 'ai') continue;
    if (part.worker && part.worker.status === 'hung') {
      handleHang(part);
      continue;
    }
    if (!part.worker || part.worker.status !== 'ready' || part.worker.errors >= 3) continue;
    const st = buildState(game, p);
    part.worker.tick(st, CONFIG.REPLY_TIMEOUT).then((action) => {
      if (token !== state.loopToken || state.mode !== 'running') return;
      if (!state.game || state.game.round !== round) return;
      if (part.worker && part.worker.status === 'hung') {
        handleHang(part);
        return;
      }
      state.actions.set(p.id, action || emptyAction());
    });
  }
}

function handleHang(part) {
  if (!part || part.status === 'hung') return;
  part.status = 'hung';
  part.note = '脚本卡死，已判负';
  if (part.worker) {
    part.worker.dispose();
    part.worker = null;
  }
  const index = state.participants.indexOf(part);
  if (index >= 0 && state.game) eliminate(state.game, index, '脚本卡死');
  updateCards();
}

function processSounds(game) {
  const fx = game.effects;
  if (state.seenEffects > fx.length) state.seenEffects = 0;
  for (let i = state.seenEffects; i < fx.length; i++) {
    const type = fx[i].type;
    if (type === 'shot') sfx.play('shot');
    else if (type === 'explosion') sfx.play('explosion');
    else if (type === 'shield') sfx.play('shield');
    else if (type === 'pickup') sfx.play('pickup');
    else if (type === 'laser') sfx.play('laser');
  }
  state.seenEffects = fx.length;
}

function finishGame() {
  if (finished) return;
  finished = true;
  state.mode = 'over';
  state.loopToken++;
  cancelAnimationFrame(state.rafId);
  for (const p of state.participants) {
    if (p.worker) {
      p.worker.dispose();
      p.worker = null;
    }
  }
  state.actions.clear();
  refs.btnPause.hidden = true;
  refs.btnNew.hidden = false;
  updateHUD();
  updateCards();

  const game = state.game;
  const winner = game.winner;
  refs.resultTitle.textContent = winner ? `${winner.name} 夺冠` : '比赛结束';
  const ranked = game.players
    .slice()
    .sort((a, b) => b.score - a.score || b.kills - a.kills || a.id - b.id);
  const top = ranked.slice(0, 4).map((p) => `${p.name} ${p.score} 分 · ${p.kills} 杀`);
  refs.resultSub.textContent = top.join(' / ');
  refs.result.hidden = false;
  sfx.play('win');
}

function backToSetup() {
  state.mode = 'setup';
  state.loopToken++;
  finished = false;
  resetInput();
  cancelAnimationFrame(state.rafId);
  state.rafId = 0;
  for (const p of state.participants) {
    if (p.worker) {
      p.worker.dispose();
      p.worker = null;
    }
  }
  state.game = null;
  state.playerId = -1;
  state.actions = new Map();
  state.seenEffects = 0;
  refs.arena.hidden = true;
  refs.setup.hidden = false;
  refs.btnNew.hidden = true;
  refs.btnPause.hidden = false;
  refs.btnPause.textContent = '暂停';
  refs.result.hidden = true;
  refs.cards.innerHTML = '<p class="empty">对局开始后，这里显示每位参赛者的实时状态。</p>';
  refs.matchLog.innerHTML = '<p>对局开始后，这里显示最近事件。</p>';
  refs.sidebarAlive.textContent = '—';
  state.cardRefs = [];
  renderSlots();
}

function togglePause() {
  if (state.mode === 'running') {
    state.mode = 'paused';
    state.loopToken++;
    cancelAnimationFrame(state.rafId);
    refs.btnPause.textContent = '继续';
    updateHUD();
  } else if (state.mode === 'paused') {
    state.mode = 'running';
    state.loopToken++;
    refs.btnPause.textContent = '暂停';
    updateHUD();
    gameLoop(state.loopToken);
  }
}

/* ---------------- 侧栏状态 ---------------- */

function buildCards() {
  refs.cards.innerHTML = '';
  state.cardRefs = [];
  state.participants.forEach((p) => {
    const el = document.createElement('article');
    el.className = 'card';
    el.innerHTML = `
      <div class="card-head">
        <span class="chip-dot" style="background:${p.color}"></span>
        <span class="card-name"></span>
        <span class="card-tag"></span>
        <span class="card-score"></span>
      </div>
      <div class="card-meta">
        <span class="card-state"></span>
        <span class="card-kills"></span>
        <span class="card-buff"></span>
      </div>
      <div class="meter"><i></i></div>
      <p class="card-log"></p>`;
    refs.cards.appendChild(el);
    state.cardRefs.push({
      el,
      name: el.querySelector('.card-name'),
      tag: el.querySelector('.card-tag'),
      score: el.querySelector('.card-score'),
      state: el.querySelector('.card-state'),
      kills: el.querySelector('.card-kills'),
      buff: el.querySelector('.card-buff'),
      meter: el.querySelector('.meter i'),
      log: el.querySelector('.card-log'),
    });
  });
}

function updateCards() {
  const game = state.game;
  if (!game) return;
  state.participants.forEach((p, i) => {
    const t = game.players[i];
    const ref = state.cardRefs[i];
    if (!t || !ref) return;

    const winner = game.over && game.winner && game.winner.id === i;
    ref.el.classList.toggle('dead', !t.alive && !game.roundEnd);
    ref.el.classList.toggle('winner', !!winner);

    ref.name.textContent = t.name;
    ref.tag.textContent = p.kind === 'player' ? '玩家' : 'AI';
    ref.score.textContent = `${t.score} 分`;
    ref.kills.textContent = `击杀 ${t.kills}`;

    const buffs = [];
    if (t.shield) buffs.push('护盾');
    if (t.boost > 0) buffs.push(`加速 ${Math.ceil(t.boost / 60)}s`);
    if (t.rapid > 0) buffs.push(`连射 ${Math.ceil(t.rapid / 60)}s`);
    if (t.spread) buffs.push('散弹');
    if (t.laser) buffs.push('激光');
    ref.buff.textContent = buffs.join(' · ') || '无道具';

    const maxCool = t.rapid > 0 ? CONFIG.RAPID_COOL : CONFIG.FCOOL;
    ref.meter.style.width = t.alive
      ? `${Math.round(t.cool > 0 ? (1 - t.cool / maxCool) * 100 : 100)}%`
      : '0%';

    let text = '存活';
    let cls = '';
    if (p.kind === 'player') text = '手动操作';
    if (game.roundEnd && t.alive) text = '轮间休息';
    if (!t.alive) text = '已淘汰';
    if (game.over && winner) text = '冠军';
    if (p.kind === 'ai' && p.status === 'hung') {
      text = '脚本卡死';
      cls = 'bad';
    } else if (p.kind === 'ai' && p.worker) {
      if (p.worker.status === 'error') {
        text = '脚本错误';
        cls = 'bad';
      } else if (p.worker.status === 'hung') {
        text = '脚本卡死';
        cls = 'bad';
      } else if (p.worker.errors >= 3) {
        text = '脚本出错';
        cls = 'bad';
      } else if (p.worker.errors > 0) {
        text = `出错 ×${p.worker.errors}`;
        cls = 'warn';
      } else if (p.worker.timeouts > 0) {
        text = '响应慢';
        cls = 'warn';
      }
    }
    ref.state.textContent = text;
    ref.state.className = `card-state${cls ? ' ' + cls : ''}`;

    let log = '';
    if (game.roundEnd) log = '等待下一轮';
    else if (!t.alive) log = '已被淘汰';
    else if (p.kind === 'player') log = '方向键移动 / 空格开火';
    else if (p.status === 'hung') log = '脚本卡死，已判负';
    else if (p.worker) {
      if (p.worker.status === 'hung') log = '脚本无响应，已跳过';
      else if (p.worker.status === 'error') log = p.worker.error || '脚本错误';
      else if (p.worker.errors > 0 && p.worker.lastError) log = p.worker.lastError;
      else log = p.worker.lastLog() || '';
    }
    ref.log.textContent = log;
  });
}

function updateHUD() {
  const game = state.game;
  if (!game) return;
  const alive = game.players.filter((p) => p.alive).length;
  refs.hudTime.textContent = fmtTime((game.frame / 60) * 1000);
  refs.hudAlive.textContent = `${alive} / ${game.players.length}`;
  refs.hudState.textContent = game.over
    ? '已结束'
    : state.mode === 'paused'
    ? '已暂停'
    : game.roundEnd
    ? '轮间休息'
    : `第 ${game.round} 轮`;
  refs.sidebarAlive.textContent = `第 ${game.round} 轮 · 存活 ${alive} / ${game.players.length}`;
}

function updateLog() {
  const game = state.game;
  if (!game) return;
  const events = game.events.slice(0, 4);
  refs.matchLog.innerHTML = '';
  if (!events.length) {
    const p = document.createElement('p');
    p.textContent = '对局开始后，这里显示最近事件。';
    refs.matchLog.appendChild(p);
    return;
  }
  for (const text of events) {
    const line = document.createElement('p');
    line.textContent = text;
    refs.matchLog.appendChild(line);
  }
}

function fmtTime(ms) {
  const total = Math.floor(ms / 1000);
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/* ---------------- 画布 ---------------- */

function setupCanvas(game) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  refs.board.width = Math.round(game.map.width * dpr);
  refs.board.height = Math.round(game.map.height * dpr);
  const ctx = refs.board.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const mapCanvas = document.createElement('canvas');
  mapCanvas.width = refs.board.width;
  mapCanvas.height = refs.board.height;

  state.canvasInfo = { dpr, mapCanvas };
  rebuildMap(game);
}

function rebuildMap(game) {
  const info = state.canvasInfo;
  if (!info) return;
  const ctx = info.mapCanvas.getContext('2d');
  ctx.setTransform(info.dpr, 0, 0, info.dpr, 0, 0);
  drawMap(ctx, game.map);
}

function drawMap(ctx, map) {
  const { width, height, cell, walls } = map;
  ctx.fillStyle = '#e8e4d8';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = '#e0dccb';
  ctx.lineWidth = 1;
  for (let x = cell; x < width; x += cell) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = cell; y < height; y += cell) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  ctx.fillStyle = '#2b2721';
  for (const w of walls) ctx.fillRect(w.x, w.y, w.w, w.h);
}

const POWERUP_COLORS = {
  boost: '#E8B72C',
  rapid: '#D9822B',
  spread: '#3D7BD9',
  shield: '#2FA7A0',
  laser: '#E4483F',
};

function drawPowerup(ctx, pu, frame) {
  const color = POWERUP_COLORS[pu.type] || '#8a8478';
  const pulse = 1 + 0.07 * Math.sin((frame + pu.id * 11) * 0.12);
  const r = 10 * pulse;
  ctx.save();
  ctx.translate(pu.x, pu.y);
  ctx.fillStyle = '#fffdf8';
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = color;
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  if (pu.type === 'boost') {
    ctx.beginPath();
    ctx.moveTo(-2.5, -6);
    ctx.lineTo(3.5, -0.5);
    ctx.lineTo(0.5, -0.5);
    ctx.lineTo(2.5, 6);
    ctx.lineTo(-3.5, 0.5);
    ctx.lineTo(-0.5, 0.5);
    ctx.closePath();
    ctx.fill();
  } else if (pu.type === 'rapid') {
    ctx.fillRect(-4.5, -4.5, 9, 2.6);
    ctx.fillRect(-4.5, 2, 9, 2.6);
  } else if (pu.type === 'spread') {
    for (const [dx, dy] of [[-4, 3], [0, -3], [4, 3]]) {
      ctx.beginPath();
      ctx.arc(dx, dy, 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (pu.type === 'laser') {
    ctx.beginPath();
    ctx.moveTo(-6, 4);
    ctx.lineTo(5, -4);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(5.5, -4.5, 1.6, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, 4.6, -0.2 * Math.PI, 1.2 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}

function drawEffects(ctx, game) {
  for (const e of game.effects) {
    const age = game.frame - e.frame;
    if (age < 0) continue;
    if (e.type === 'explosion') {
      if (age > 60) continue;
      const p = age / 60;
      const x = e.x;
      const y = e.y;
      ctx.save();
      // 外圈冲击波
      ctx.globalAlpha = Math.max(0, 1 - p * 1.15);
      ctx.strokeStyle = 'rgba(255, 244, 214, 0.9)';
      ctx.lineWidth = 5 * (1 - p) + 1;
      ctx.beginPath();
      ctx.arc(x, y, 8 + 52 * p, 0, Math.PI * 2);
      ctx.stroke();
      // 火球
      if (p < 0.55) {
        ctx.globalAlpha = 1 - p / 0.55;
        ctx.fillStyle = '#f2a541';
        ctx.beginPath();
        ctx.arc(x, y, 18 * (1 - p * 1.3) + 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff1c9';
        ctx.beginPath();
        ctx.arc(x, y, 10 * (1 - p * 1.5) + 2, 0, Math.PI * 2);
        ctx.fill();
      }
      // 碎片与烟团
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * Math.PI * 2 + 0.2;
        const rr = 6 + 46 * p;
        ctx.globalAlpha = Math.max(0, 1 - p) * 0.9;
        ctx.fillStyle = k % 3 === 0 ? e.color : k % 3 === 1 ? '#e86a3a' : '#6b5f52';
        ctx.beginPath();
        ctx.arc(
          x + Math.cos(a) * rr,
          y + Math.sin(a) * rr,
          (k % 3 === 2 ? 7 : 4.5) * (1 - p) + 1.2,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }
      ctx.restore();
    } else if (e.type === 'laser') {
      if (age > 20) continue;
      const p = 1 - age / 20;
      ctx.save();
      ctx.globalAlpha = p;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      const path = () => {
        ctx.beginPath();
        for (let i = 0; i < e.points.length; i++) {
          const pt = e.points[i];
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
      };
      path();
      ctx.strokeStyle = 'rgba(232, 72, 63, 0.28)';
      ctx.lineWidth = 10;
      ctx.stroke();
      path();
      ctx.strokeStyle = '#ff5a4a';
      ctx.lineWidth = 3;
      ctx.stroke();
      path();
      ctx.strokeStyle = 'rgba(255, 241, 220, 0.9)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    } else if (e.type === 'pickup') {
      if (age > 24) continue;
      const p = age / 24;
      ctx.save();
      ctx.globalAlpha = 1 - p;
      ctx.strokeStyle = POWERUP_COLORS[e.puType] || '#8a8478';
      ctx.lineWidth = 2.5 * (1 - p) + 0.5;
      ctx.beginPath();
      ctx.arc(e.x, e.y, 8 + 18 * p, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else if (e.type === 'shield') {
      if (age > 30) continue;
      const p = age / 30;
      ctx.save();
      ctx.globalAlpha = 1 - p;
      ctx.strokeStyle = '#2FA7A0';
      ctx.lineWidth = 3 * (1 - p) + 0.5;
      ctx.beginPath();
      ctx.arc(e.x, e.y, 10 + 20 * p, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawFrame(game) {
  const info = state.canvasInfo;
  if (!info) return;
  const ctx = refs.board.getContext('2d');
  const { dpr, mapCanvas } = info;
  const map = game.map;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, map.width, map.height);
  ctx.drawImage(mapCanvas, 0, 0, map.width, map.height);

  // 道具
  for (const pu of game.powerups) drawPowerup(ctx, pu, game.frame);

  // 子弹
  for (const b of game.bullets) {
    if (b.age > CONFIG.BLIFE - 90 && b.age % 8 < 4) continue;
    ctx.fillStyle = '#1c1a15';
    ctx.beginPath();
    ctx.arc(b.x, b.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // 坦克
  for (const p of game.players) {
    if (!p.alive) continue;
    const rs = CONFIG.TANK_R / 9;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.fillStyle = p.color;
    ctx.fillRect(-11 * rs, -8 * rs, 22 * rs, 16 * rs);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.fillRect(-11 * rs, -8 * rs, 22 * rs, 3 * rs);
    ctx.fillRect(-11 * rs, 5 * rs, 22 * rs, 3 * rs);
    ctx.fillStyle = p.color;
    ctx.fillRect(6 * rs, -2.5 * rs, 12 * rs, 5 * rs);
    ctx.restore();

    if (p.shield > 0) {
      ctx.save();
      ctx.fillStyle = 'rgba(47, 167, 160, 0.12)';
      ctx.strokeStyle = 'rgba(47, 167, 160, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, CONFIG.TANK_R + 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (p.kind === 'player') {
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.4)';
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, CONFIG.TANK_R + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(p.kind === 'player' ? `${p.name} · 你` : p.name, p.x, p.y - CONFIG.TANK_R - 6);
  }

  drawEffects(ctx, game);
}

/* ---------------- 弹层与事件 ---------------- */

function openModal(el) {
  el.hidden = false;
}

function closeModal(el) {
  el.hidden = true;
}

function updateSizeChips() {
  refs.sizes.querySelectorAll('.chip').forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.size === state.mapKey);
  });
}

function updateMazeChips() {
  refs.mazeModes.querySelectorAll('.chip').forEach((btn) => {
    btn.classList.toggle('selected', Number(btn.dataset.maze) === state.mazeStep);
  });
}

async function copyPrompt() {
  const text = refs.promptText.value;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (err) {
    try {
      refs.promptText.focus();
      refs.promptText.select();
      ok = document.execCommand('copy');
    } catch (e2) {
      ok = false;
    }
  }
  const btn = refs.btnCopyPrompt;
  const prev = btn.textContent;
  btn.textContent = ok ? '已复制' : '复制失败，请手动选择';
  setTimeout(() => {
    btn.textContent = prev;
  }, 1600);
}

function stripFences(text) {
  const trimmed = text.trim();
  const match = trimmed.match(/^```[a-zA-Z0-9]*\s*\n([\s\S]*?)\n```$/);
  return match ? match[1].trim() : trimmed;
}

function isTypingTarget(target) {
  return (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
  );
}

function bindEvents() {
  refs.sizes.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    state.mapKey = btn.dataset.size;
    updateSizeChips();
    updateStartState();
  });

  refs.mazeModes.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    state.mazeStep = Number(btn.dataset.maze);
    updateMazeChips();
    updateStartState();
  });

  refs.addSlot.addEventListener('click', addSlot);

  refs.slots.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const slotEl = btn.closest('.slot');
    const index = Number(slotEl.dataset.idx);
    const act = btn.dataset.act;
    if (act === 'upload') {
      state.activeSlot = index;
      refs.filePicker.click();
    } else if (act === 'paste') {
      state.activeSlot = index;
      refs.codeTitle.textContent = '粘贴脚本';
      refs.codeText.value = '';
      openModal(refs.codeModal);
      refs.codeText.focus();
    } else if (act === 'player') {
      togglePlayer(index);
    } else if (act === 'remove') {
      removeSlot(index);
    }
  });

  refs.slots.addEventListener('input', (e) => {
    const input = e.target;
    if (!input.classList || !input.classList.contains('slot-name')) return;
    const slotEl = input.closest('.slot');
    const index = Number(slotEl.dataset.idx);
    if (state.participants[index]) state.participants[index].name = input.value;
  });

  refs.filePicker.addEventListener('change', async () => {
    const file = refs.filePicker.files && refs.filePicker.files[0];
    refs.filePicker.value = '';
    const index = state.activeSlot;
    if (!file || index < 0) return;
    try {
      const text = await file.text();
      loadCode(index, stripFences(text), `已载入 ${file.name}`);
    } catch (err) {
      const p = state.participants[index];
      if (p) {
        p.status = 'error';
        p.note = '文件读取失败';
        renderSlots();
      }
    }
  });

  refs.start.addEventListener('click', () => {
    startGame();
  });

  refs.btnNew.addEventListener('click', backToSetup);
  refs.btnPause.addEventListener('click', togglePause);
  refs.btnBack.addEventListener('click', backToSetup);
  refs.btnAgain.addEventListener('click', () => {
    finished = false;
    refs.result.hidden = true;
    startGame();
  });

  refs.btnSound.addEventListener('click', () => {
    sfx.toggle();
    updateSoundButton();
  });

  refs.btnPrompt.addEventListener('click', () => {
    refs.promptText.value = buildPrompt(state.mapKey);
    openModal(refs.promptModal);
  });
  refs.btnClosePrompt.addEventListener('click', () => closeModal(refs.promptModal));
  refs.btnCopyPrompt.addEventListener('click', copyPrompt);

  refs.btnCloseCode.addEventListener('click', () => closeModal(refs.codeModal));
  refs.btnCancelCode.addEventListener('click', () => closeModal(refs.codeModal));
  refs.btnSaveCode.addEventListener('click', () => {
    const index = state.activeSlot;
    const code = stripFences(refs.codeText.value);
    if (!code) return;
    closeModal(refs.codeModal);
    loadCode(index, code, '已载入粘贴脚本');
  });

  refs.promptModal.addEventListener('click', (e) => {
    if (e.target === refs.promptModal) closeModal(refs.promptModal);
  });
  refs.codeModal.addEventListener('click', (e) => {
    if (e.target === refs.codeModal) closeModal(refs.codeModal);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal(refs.promptModal);
      closeModal(refs.codeModal);
      return;
    }
    if (state.mode !== 'running' || state.playerId < 0 || isTypingTarget(e.target)) return;
    const key = e.key;
    if (
      key === 'ArrowUp' ||
      key === 'ArrowDown' ||
      key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === ' '
    ) {
      e.preventDefault();
    }
    if (key === 'ArrowUp' || key === 'w' || key === 'W') state.input.up = true;
    else if (key === 'ArrowDown' || key === 's' || key === 'S') state.input.down = true;
    else if (key === 'ArrowLeft' || key === 'a' || key === 'A') state.input.left = true;
    else if (key === 'ArrowRight' || key === 'd' || key === 'D') state.input.right = true;
    else if (key === ' ') state.input.fire = true;
  });

  window.addEventListener('keyup', (e) => {
    const key = e.key;
    if (key === 'ArrowUp' || key === 'w' || key === 'W') state.input.up = false;
    else if (key === 'ArrowDown' || key === 's' || key === 'S') state.input.down = false;
    else if (key === 'ArrowLeft' || key === 'a' || key === 'A') state.input.left = false;
    else if (key === 'ArrowRight' || key === 'd' || key === 'D') state.input.right = false;
    else if (key === ' ') state.input.fire = false;
  });

  const setKey = (key, value) => {
    if (key in state.input) state.input[key] = value;
  };
  refs.touchPad.querySelectorAll('[data-key]').forEach((btn) => {
    const key = btn.dataset.key;
    const on = (e) => {
      e.preventDefault();
      setKey(key, true);
    };
    const off = (e) => {
      e.preventDefault();
      setKey(key, false);
    };
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointerleave', off);
    btn.addEventListener('pointercancel', off);
  });
}

/* ---------------- 初始化 ---------------- */

function init() {
  updateSizeChips();
  updateMazeChips();
  updateSoundButton();
  bindEvents();
  addSlot();
  addSlot();
}

init();
