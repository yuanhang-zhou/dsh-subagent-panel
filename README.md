# dsh-agent-workbench

Agent Workbench is a **workflow graph for DeepSeek Harness subagents**. It turns the parent/child subagent tree into a title-only graph, keeps metadata on hover or keyboard focus, and opens a child's conversation in the right Sidebar without closing the workbench.

![Workflow graph with title-only nodes and a metadata popover](docs/preview.svg)

> Forked from [BevalZ/dsh-subagent-panel](https://github.com/BevalZ/dsh-subagent-panel) and maintained as **dsh-agent-workbench** by [yuanhang-zhou](https://github.com/yuanhang-zhou); the original author's MIT license and copyright are retained.

## Features

- **Title-only workflow nodes.** The graph starts at the current conversation, draws parent/child edges, and keeps each node to its title, short `#id`, and status. Running nodes use an animated arc, completed nodes are green, abnormal endings are red, and inactive nodes are hollow grey. External tasks are dashed, non-navigable leaves.
- **Metadata on demand.** Hover or focus a node for a non-modal details card: full title and state, relative creation time with an absolute-time tooltip, provider/model/reasoning effort when recorded, total and split token usage, active duration, and mode. Empty fields are omitted instead of invented.
- **Open a child conversation in the right Sidebar.** Click a local node to open its exact `subagentchat` address with `destination: 'sidebar'`. The workbench stays open; touch users can select once for details and again to open. Use the tab menu's **Open floating window** action or the workbench's **Float for comparison** button to open independent floating conversations.
- **Workflow controls.** Expand or collapse a branch, navigate nodes by keyboard, use Enter/Space to open, and Escape to close details. Clear one node or every finished node, restore hidden nodes, stop a running child, and refresh projections. Clearing a parent lifts its children instead of hiding them.
- **Live without transcript subscriptions.** Nodes and details use `subagentCatalog`, `subagentTiming`, `modelSelection`, and `tokenUsage` projections only. There is no per-node `sessions.retain` or transcript event stream; the Sidebar conversation owns its own session lifetime.
- **Session-header activity island.** While the workbench is hidden, its Session-header button uses the host activity service to show running and attention counts with subtle motion. The shipped Session panel toggle stays static, and reduced-motion preferences disable added animation.
- **Chinese and English** UI, following the app locale.

## Install

### From npm

```bash
dsh plugin install dsh-agent-workbench
```

Or through the Harness UI: **Settings → Plugins → Install**, and enter `dsh-agent-workbench`.

### From a local checkout

Point the plugin manager at this directory; it is a linked local bundle, so edits take effect after a page reload:

```bash
dsh plugin install /absolute/path/to/dsh-agent-workbench
```

## Opening the workbench

There are four entry points, all inside the conversation:

1. **Session header.** Use the compact **Agent Workbench** button beside the Session panel toggle. Click it again to collapse the whole right Sidebar without closing the workbench tab, and click once more to reopen it. The shipped Session panel and More menu remain available.
2. **Automatic.** When the right Sidebar is expanded, holds no tabs for the current conversation, and that conversation already has subagents, the workbench is placed there silently — no focus stealing, no replacing whatever you were viewing.
3. **Keyboard.** `Ctrl+Shift+S`. The command is registered in the shortcut catalog, so you can rebind it under **Settings → Shortcuts**.
4. **Guide card.** Right Sidebar → `+` → **Agent Workbench**.

Closing the workbench is remembered per conversation: it will not reappear automatically. Open it manually to bring it back.

## How it works

This is a DeepSeek Harness **bundle**: `package.json` declares `dsh.bundle.patch` and `dsh.client`, the patch inserts the plugin into the loader, and the client half renders into the right Sidebar.

| Concern | Mechanism |
| --- | --- |
| Graph | `buildGraph` reads direct `subagentCatalog` children recursively and `layoutGraph` positions nodes and orthogonal edges |
| Node body | Title, short id, state, disclosure; no transcript or secondary metadata |
| Details | Non-modal, focusable popover rendered in the workbench React tree with `position: fixed` |
| Tab type | `ctx.sidebarRightTabs.register` with kind `agent-workbench`, no guide card, and a `Ctrl+Shift+S` shortcut |
| Tab body | `sidebar.right.pane.tab`, keyed by the package id |
| Header entry | `conversation.session.header.utilities`, ordered before the shipped Session panel toggle without replacing it |
| Address | `dsh-resource://agent-workbench/session/<rootId>` for an explicitly addressed tab, `sidebar://agent-workbench` for the page tab |
| Data | `useSessions` / `useSessionStatus` projections — `subagentCatalog`, `subagentTiming`, `modelSelection`, `tokenUsage` |
| Child conversation | `ctx.get('sidebarRight').openResource(subagentChatAddress(...), { kind: 'subagentchat', destination: 'sidebar' })`; tab menu uses `destination: 'float'` |
| Stop | `ctx.get('remote.subagents').interruptByUser(sessionId)` |

It reads only session data already held by the client and makes **no model requests of its own**.

## Performance

- `buildGraph` and `layoutGraph` are memoized by their actual inputs; timer ticks, hover, and scroll do not rebuild the graph unnecessarily.
- Projection refreshes are deduplicated while in flight and limited to six workers per refresh batch, replacing the original serial mount path.
- While details are open, scrolling updates only the popover position through `requestAnimationFrame` instead of re-rendering the graph.

## Requirements

- A DeepSeek Harness build that ships the right Sidebar (`sidebar.right.pane.tab`) and the shortcuts service. Developed against the current desktop build.
- No dependencies, no build step: `client.js` is plain browser JavaScript using `React.createElement`.

## Known limitations

- Graph discovery depends on the projections already available to the client. A child whose nested catalog has not loaded is shown as a leaf until the next refresh.
- The graph caps traversal at 200 Sessions to protect the panel from cycles or unexpectedly large trees.
- Clearing is view-level: the session log and subagent sessions themselves are untouched.
- Hidden nodes are stored in `localStorage` per conversation and are not evicted.
- External tasks have no local conversation, so they do not open a child chat.
- On unload the plugin closes only the tabs of conversations this window adopted.

## 中文说明

**智能体工作台**把当前会话的子智能体层级显示为工作流图。节点只保留标题、短 `#id` 和状态，连线表达父子关系；鼠标移入或键盘聚焦后，浮窗展示完整标题、状态、相对创建时间（悬停可看绝对时间）、供应商/模型/推理强度、Token 合计及输入/输出/缓存分项、活跃耗时和模式。读不到的字段直接省略，不猜测。

点击本地子智能体节点会打开精确的 `subagentchat` 侧边会话，统一进入右侧栏，工作台保持打开；标签右键菜单可打开独立浮窗，工作台栏头的“悬浮对照”按钮可把多个对话分别打开为浮窗。触屏可先选中查看详情，再次点击打开。方向键移动节点，左右键展开或折叠，Enter/Space 打开，Escape 关闭详情。支持单个清除、批量清除已结束、全部恢复、停止运行中节点和刷新。

节点与浮窗只读 `subagentCatalog`、`subagentTiming`、`modelSelection` 和 `tokenUsage` 投影，不再为每个节点保留会话或订阅对话流。标题栏按钮沿用宿主活动服务显示运行中和待处理数量，原会话面板按钮保持静态；减少动态效果开启时关闭附加动画。

性能上，图和布局按实际输入做记忆化，刷新请求在途去重并限制并发；浮窗滚动只通过 `requestAnimationFrame` 更新位置，不触发整棵图重绘。

安装：

```bash
dsh plugin install dsh-agent-workbench
```

## License

[MIT](LICENSE)
