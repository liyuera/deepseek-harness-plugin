# 编排台 UI 按钮与层级规范（P2.15）

> 适用于编排台主面板（light DOM，`.orch-*`）与画布 shadow（`.tbtn` / 节点卡片）。
> 所有新增按钮必须先选语义色，再套交互规则；不允许出现浏览器默认按钮外观。

## 1. 语义按钮（带警示意图：删除 / 驳回 / 批准）

| 语义 | class | 颜色 token | 适用场景 |
| --- | --- | --- | --- |
| 危险 | `orch-btn-danger` / `.tbtn.danger` | `--orch-red`（画布 `--red` / `--red-solid`） | 删除项目、确认删除、停止引擎 |
| 警告 | `orch-btn-warn` / `.tbtn.warn` | `--orch-amber`（画布 `--amber` / `--amber-solid`） | 暂停引擎、待人工提醒条、以及只提示不破坏的操作 |
| 成功 | `orch-btn-success` | `--orch-green` | 批准计划 / 批准门禁 / 批准提议 |

### 1.1 状态规则（三色一致）

| 状态 | 表现 |
| --- | --- |
| 常态（默认） | **镂空**：`background: transparent`，1px 同色描边（`color-mix(--tone 34%, border)`），文字同色 |
| hover | **填充**：`background: var(--tone)`，边框同色，文字 **白色**，轻投影 `0 2px 6px --tone 28%` |
| active | 压深：`color-mix(--tone 86%, #000)`，白字，无投影 |
| focus-visible | 2px 同色 ring（`--tone 45%`），offset 1px |
| disabled | `opacity:.55`，保持镂空，无投影 |
| 过渡 | 140–160ms `ease`；按钮只做颜色/阴影，画布节点 hover 可做 1px 位移 |

实现要点：面板侧用 CSS 变量 `--tone` 驱动一套规则；画布 shadow 侧因 token 名不同（`--amber/--amber-solid`、`--red/--red-solid`）单独写等价规则。

### 1.2 映射（当前落点）

- 删除项目（顶栏 / 项目卡右上角图标 + 确认弹窗） → `orch-btn-danger`
- 驳回计划 / 驳回门禁 / 驳回提议 → `orch-btn-danger`（驳回按删除色处理，红色镂空）
- 批准计划 / 批准门禁 / 批准提议 → `orch-btn-success`
- 待人工提示条「去处理」 → 红色镂空小按钮，hover 填充红 + 白字
- 画布引擎控制「暂停」→ `.tbtn.warn`，「停止」→ `.tbtn.danger`（常态镂空，hover 填充）

### 1.3 审批块

- 「审批」卡片**只保留警告色描边**（`--orch-amber` 48% 混色），**不加任何底色**。
- 卡片内：批准=绿色镂空按钮，驳回=红色镂空按钮（danger），理由输入框保持表面色。

## 1.4 过渡动画

- 所有按钮（`.orch-btn`、`.tbtn`）统一 `transition` 颜色/边框/阴影/透明度 140ms。
- 卡片/节点：`box-shadow / border-color / opacity / transform` 160ms（画布节点 hover 位移 1px）。
- 弹窗：`orch-modal-in` 入场动画（16ms→160ms fade + 6px 上移 + 0.985 缩放）；遮罩 140ms 淡入。
- 图例/横幅类浮层：边框/阴影 160ms。
- `prefers-reduced-motion: reduce` 下关闭全部动画与过渡（面板/弹窗/toast）。
- 不允许出现“无过渡的突兀变色/位移”。

## 2. 弹窗与层级

| 层 | z-index | 说明 |
| --- | --- | --- |
| 确认弹窗（新建/删除项目） | **60** | 最高层；遮罩同时压暗画布与右侧悬浮面板 |
| 右侧悬浮对话面板 / FAB | 40 | 常态最上的交互面板 |
| 画布控件（顶栏/小地图/图例/项目卡） | 20–50 | 见 shadow CSS |

- 弹窗按钮组**右对齐**（主操作在右、取消在左）。
- 删除弹窗：说明文字与按钮组间距 18px（+200%）。
- 文案与单按钮（如「打开节点会话」）作为一组居中，按钮紧跟文案下方，不允许被 `flex:1` 撑到底部。

## 3. 其他近期 UI 约束

- 画布右上角不再提供「返回对话」按钮；退出走 Esc 或侧栏。
- 图例强制单行（`nowrap`，最大宽度 `min(680px, calc(100% - 32px))`），不得与左下小地图重叠。
- 节点间距 `GAPX=168`、`GAPY=52`（原型 84/26 的 2 倍），改布局常量时需同步验收连线不重叠。
- 顶栏不再有「主控会话」按钮；主控会话通过项目节点的「对话」打开。
