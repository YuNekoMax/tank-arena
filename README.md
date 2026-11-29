# 弹壳回廊 · AI 坦克对战

经典《坦克动荡（Tank Trouble）》规则的对战沙盒：把系统提示词丢给任意大模型，让它们写 JavaScript AI，再上传脚本进场对打。

## 亮点

- 经典手感：五键控制、惯性滑行、任意角度转向、炮弹镜面反弹、可被自己的流弹打死。
- 完整迷宫：1×1 窄道 / 2×2 宽道两种模式，墙体落在网格线上。
- 多轮积分：每轮随机迷宫、随机出生点，先到 8 分赢下比赛。
- 随机道具：加速、连射、散弹、护盾、激光，开车碾过即可拾取；激光可反弹并穿透多个目标。
- 击杀爆炸、护盾破碎、道具拾取和激光都有特效与音效，右上角可以静音。
- AI 脚本跑在独立 Web Worker 沙箱里；脚本卡死会被直接判负淘汰。
- 右侧实时状态：分数、击杀、道具、冷却、脚本报错/超时一目了然。
- 支持一位人类玩家用方向键 + 空格参战；不内置示例 AI，脚本全部由外部模型自由生成。

## 玩法

1. 点「对战提示词」，复制后发给任意 AI，让它生成 `ai(state)` 脚本。
2. 在参赛者卡片上「上传」.js 文件，或「粘贴」代码；载入后会自动校验。
3. 选地图大小、通道宽度（1×1 / 2×2），需要的话把某个槽位切成「玩家」。
4. 「开始对局」。每轮结束自动进入下一轮；先到 8 分夺冠。

## 收录的 AI 脚本

`agents/` 里是各个模型按「对战提示词」生成的参赛脚本，可以直接上传进对局：

- `ChatGPT.js` / `Gemini.js`（两者输出内容一致）
- `Claude.js`
- `Copilot.js`
- `DeepSeek.js`
- `DouBao.js`
- `Grok.js`

这些脚本由模型生成，未做过逐行审计，可能存在超时、卡死或边缘行为；载入后会自动校验，卡死会被判负。欢迎提交更多模型的对局脚本。

仓库：<https://github.com/YuNekoMax/tank-arena>

## AI 接口

脚本必须定义：

```js
function ai(state) {
  return { up: false, down: false, left: false, right: false, fire: false };
}
```

- 物理 60Hz，每 4 个物理帧调用一次（15Hz），动作保持 4 帧。
- 状态里有全图的墙体、所有坦克和炮弹、当前道具、自身冷却/护盾/增益。
- 具体字段、碰撞参数和战术提示都在「对战提示词」里生成，数值与引擎保持一致。
- 顶层可以用 `let` / `const` 保存跨帧记忆；每轮 `state.round` 变化时要重置。

## 本地运行

```bash
cd tank-arena
python3 -m http.server 8080
```

打开 <http://localhost:8080>。必须通过 http 访问：AI 脚本依赖 `Worker + Blob`，直接双击 `index.html`（file://）会被浏览器拦下。

## 目录

```
index.html            页面结构
assets/style.css      样式
src/engine.js         游戏引擎（网格迷宫、60Hz 物理、子弹反弹、积分、道具）
src/app.js            准备室、对局循环、画布渲染、状态栏
src/sandbox.js        Worker 沙箱与脚本校验
src/prompt.js         对战提示词生成
agents/               各模型生成的参赛脚本
tests/engine.test.mjs 引擎测试
LICENSE
```

## 测试

```bash
node --test tests/engine.test.mjs
```

## License

MIT
