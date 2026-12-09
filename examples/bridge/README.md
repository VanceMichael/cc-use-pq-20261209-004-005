# 桥区共享过场复核（pq-20261209-004-005）

两个创作组 `paper`（旧节目 `bridge-old`）与 `thread`（新节目 `bridge-new`）在 `bridge` 区
共用可叠色灯组 `arch` 完成交接；`rail` 是仅授权给 `paper` 的独占灯组。场地表与主仓库
`examples/scenes.ts` 同为 `walk-v1`：north 支路软限 100、硬限 140（负荷单位为满亮度渠道
估算值，与 `frame`/`audit` 的 `power.amount` 一致）。

## 彩排单 `sheet.json`

| 字段 | 含义 |
| --- | --- |
| `edition` / `zone` / `fixture` | 场地版本、桥区、过场主灯组（`arch`） |
| `from` / `to` | 过场半开时间窗 `[6,18)`（节拍整数） |
| `cellTicks` | 相邻预览格的节拍步长（这里为 1，逐拍取样） |
| `maxDelta` | 相邻预览格允许的最大 RGB 欧氏颜色差（这里 40） |
| `tolerance` | 端点/曲线颜色比对的每通道容差（这里 0，要求精确达到） |
| `startColour` / `endColour` | 两端在 `arch` 上应达到的颜色：`[255,0,0]` → `[0,255,0]` |
| `budget` | 批准的估算负荷，按支路给出（`north: 180`） |
| `oldGroup`/`oldTitle`、`newGroup`/`newTitle` | 两组资料与过场的唯一对应选择器 |
| `curve` | 期望颜色曲线的逐拍节点；节点可带 `side`+`track` 指向具体节目段落，用于截断检查 |

## 场务复核流程

```sh
# 1. 把两组的可编辑脚本打成位编码节目包（仓库根目录执行）
node dist/src/main.js pack examples/bridge/paper-bridge-naive.json  examples/bridge/paper-bridge-naive.cue
node dist/src/main.js pack examples/bridge/thread-bridge-naive.json examples/bridge/thread-bridge-naive.cue
node dist/src/main.js pack examples/bridge/paper-bridge-fixed.json  examples/bridge/paper-bridge-fixed.cue
node dist/src/main.js pack examples/bridge/thread-bridge-fixed.json examples/bridge/thread-bridge-fixed.cue

# 2. 复核当前（相加硬重叠）切换；报告写入 reports/，失败时退出码 2
node dist/src/main.js transition examples/bridge/venue.json examples/bridge/sheet.json \
  examples/bridge/reports/review-naive.json \
  examples/bridge/paper-bridge-naive.cue examples/bridge/thread-bridge-naive.cue

# 3. 复核协调后的渐变交接；通过时退出码 0
node dist/src/main.js transition examples/bridge/venue.json examples/bridge/sheet.json \
  examples/bridge/reports/review-fixed.json \
  examples/bridge/paper-bridge-fixed.cue examples/bridge/thread-bridge-fixed.cue

# 或一次性重演全部五种情形（含三种不合格资料），重写 reports/ 下全部报告
npm run demo:bridge
```

`transition` 在输入无效（场地/彩排单/节目包损坏或授权不符）时返回 1；复核完成但切换不通过
时返回 2；通过返回 0。完整 JSON 报告含 `cells`（逐预览格颜色、出处轨、相邻色差）、
`endpoints`、`correspondence`、`curve`、`findings` 与合并后的 `windows`。

## 本次切换的复核结论

### 当前相加轨做法 —— 不通过（`reports/review-naive.json`，18 个阻断项）

两组把 `arch` 洗光都开到 63 级并在 `[10,18)` 同时满叠加，正好命中题目描述的两个毛病：

- **节目配合**
  - `[9,10)`：`arch` 从纯红 `[255,0,0]` 一步跳到满叠加黄 `[255,255,0]`，色差 255，
    远超 `maxDelta=40`（`continuity-jump`）。
  - `[7,18)`：实测颜色偏离彩排单曲线（`curve-colour`，如 t=10 应为 `[170,85,0]`，
    实际被顶到高亮 `[255,255,0]`）。
  - `[17,18)`：结束格 `arch` 仍是黄 `[255,255,0]`，未达到 `endColour [0,255,0]`
    （`endpoint-colour`）；且旧节目 `paper/bridge-old/wash` 在 t=18 仍在出处列表中
    （`end-provenance`），不满足“结束时只能剩下新图案”。
  - 起点 t=6 旧图案完整（`arch` 纯红、`rail` 独占红均在），窗内也没有全暗空档。
- **预算**
  - `[6,10)`：north 负荷 150，超过硬限 140（`load-hard`）。
  - `[10,18)`：`arch` 黄叠加（165）+ `rail` 红（60）= 225，既超过批准估算 180
    （`load-budget`），也超过硬限 140（`load-hard`）。

### 协调渐变做法 —— 通过（`reports/review-fixed.json`，0 阻断）

旧组 `arch/wash` 每拍降一级（63→5），新组 `arch/wash` 每拍升一级（0→58）并在 t=18
接 63 级保持；`rail/edge` 同步压低电平让路。逐拍最大色差约 28.3 ≤ 40，曲线 13 个节点
全部精确命中，t=6 为 `[255,0,0]`、t=18 只剩 `thread/bridge-new/wash` 的 `[0,255,0]`，
无全暗段；north 窗内峰值约 139.4（低于批准 180 与硬限 140，仅有越过软限 100 的
`load-notice` 提示，不阻断）。

### 三种“不算通过”的资料情形（`npm run demo:bridge` 生成）

- `reports/review-ambiguous.json`：同一组 `paper` 另有 `bridge-alt` 节目触及过场窗，
  仅按组无法唯一对应 → `correspondence-ambiguous`。
- `reports/review-truncated.json`：新节目由 `extract` 截成 `[6,14)` 的片段（节拍平移为
  `[0,8)`），曲线 t=16 指向的 `wash` 段落只覆盖 `[0,8)` → `curve-truncated`。
- `reports/review-exclusive.json`：第三个独占节目 `paper/rail-comeback/comeback` 在
  `[12,16)` 插入 `rail` → `exclusive-insertion`，并与旧 `rail/edge` 发生
  `exclusive-overlap`（合成器在 tick 12 报独占重叠）。

只相加或只独占的常规节目仍走原 `audit`/`frame`/`evidence` 等命令照常预演，新命令不改变
既有编码、合成与预算路径。
