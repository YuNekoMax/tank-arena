// AI 脚本沙箱：每个脚本一个 Web Worker，卡死只影响它自己。

const WORKER_SOURCE = `
"use strict";
let aiFn = null;
let logs = [];

function fmt(v) {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}
function makeConsole() {
  const push = (...a) => {
    if (logs.length < 20) logs.push(a.map(fmt).join(" "));
  };
  return { log: push, info: push, warn: push, error: push, debug: push };
}
function deny(name) {
  return function () { throw new Error("沙箱内不可使用 " + name); };
}

// 砍掉网络能力，公平起见
try {
  self.fetch = undefined;
  self.XMLHttpRequest = undefined;
  self.WebSocket = undefined;
  self.importScripts = deny("importScripts");
} catch (e) {}

function sanitize(a) {
  if (!a || typeof a !== "object") {
    return { up: false, down: false, left: false, right: false, fire: false };
  }
  const b = (v) => v === true || v === 1;
  return { up: b(a.up), down: b(a.down), left: b(a.left), right: b(a.right), fire: b(a.fire) };
}

self.onmessage = function (e) {
  const m = e.data;
  if (!m || typeof m !== "object") return;

  if (m.type === "init") {
    logs = [];
    try {
      const factory = new Function(
        "console", "fetch", "XMLHttpRequest", "WebSocket", "importScripts",
        '"use strict";' + String(m.code || '') + '\\n; return typeof ai === "function" ? ai : null;'
      );
      const fn = factory(
        makeConsole(),
        deny("fetch"),
        deny("XMLHttpRequest"),
        deny("WebSocket"),
        deny("importScripts")
      );
      if (typeof fn !== "function") throw new Error("脚本里没有找到 ai(state) 函数");
      aiFn = fn;
      self.postMessage({ type: "ready", logs: logs.slice() });
    } catch (err) {
      self.postMessage({
        type: "init-error",
        message: String((err && err.message) || err),
        logs: logs.slice(),
      });
    }
    return;
  }

  if (m.type === "tick") {
    const id = m.id;
    if (!aiFn) {
      self.postMessage({ type: "action", id, action: sanitize(null), logs: [] });
      return;
    }
    logs = [];
    try {
      const action = sanitize(aiFn(m.state));
      self.postMessage({ type: "action", id, action, logs: logs.slice() });
    } catch (err) {
      self.postMessage({
        type: "action-error",
        id,
        message: String((err && err.message) || err),
        logs: logs.slice(),
      });
    }
  }
};
`;

function workerUrl() {
  return URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
}

export class AIWorker {
  constructor(code) {
    this.code = code;
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.status = 'idle'; // idle | ready | error | hung | closed
    this.error = '';
    this.lastError = '';
    this.errors = 0;
    this.logs = [];
    this.timeouts = 0;
  }

  start(timeoutMs = 3000) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };

      const url = workerUrl();
      try {
        this.worker = new Worker(url);
      } catch (err) {
        URL.revokeObjectURL(url);
        this.status = 'error';
        this.error = `Worker 创建失败：${err && err.message ? err.message : err}`;
        resolve(false);
        return;
      }
      URL.revokeObjectURL(url);

      const timer = setTimeout(() => {
        if (settled) return;
        this.status = 'error';
        this.error = '脚本初始化超时';
        finish(false);
      }, timeoutMs);

      this.worker.onmessage = (e) => {
        const m = e.data;
        if (!m || typeof m !== 'object') return;

        if (m.type === 'ready') {
          this.status = 'ready';
          this.logs = Array.isArray(m.logs) ? m.logs.slice(-4) : [];
          finish(true);
          return;
        }
        if (m.type === 'init-error') {
          this.status = 'error';
          this.error = m.message || '脚本初始化失败';
          this.logs = Array.isArray(m.logs) ? m.logs.slice(-4) : [];
          finish(false);
          return;
        }
        if (m.type === 'action' || m.type === 'action-error') {
          const p = this.pending.get(m.id);
          if (!p) return;
          clearTimeout(p.timer);
          this.pending.delete(m.id);
          this.timeouts = 0;
          if (Array.isArray(m.logs) && m.logs.length) this.logs = m.logs.slice(-4);
          if (m.type === 'action-error') {
            this.errors++;
            this.lastError = m.message || '脚本运行出错';
            p.resolve(null);
          } else {
            p.resolve(m.action);
          }
        }
      };

      this.worker.onerror = (err) => {
        if (this.status === 'ready' && this.pending.size === 0) {
          this.status = 'error';
          this.error = (err && err.message) || 'Worker 异常';
          return;
        }
        this.status = 'error';
        this.error = (err && err.message) || 'Worker 异常';
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.resolve(null);
          this.pending.delete(id);
        }
        finish(false);
      };

      this.worker.postMessage({ type: 'init', code: this.code });
    });
  }

  tick(state, timeoutMs = 50) {
    if (!this.worker || this.status !== 'ready') return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.timeouts++;
        if (this.timeouts >= 3) this.status = 'hung';
        resolve(null);
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        this.worker.postMessage({ type: 'tick', id, state });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(null);
      }
    });
  }

  lastLog() {
    return this.logs.length ? this.logs[this.logs.length - 1] : '';
  }

  dispose() {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch (err) {
        /* ignore */
      }
    }
    this.worker = null;
    this.status = 'closed';
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    this.pending.clear();
  }
}

// 开局前校验脚本能否跑起来
export async function validateScript(code) {
  const w = new AIWorker(code);
  const ok = await w.start();
  const result = { ok, error: w.error, log: w.lastLog() };
  w.dispose();
  return result;
}
