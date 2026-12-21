# dsh-agent-workbench

DeepSeek Harness 的子智能体与后台任务工作台——上栏列后台任务，下栏画子智能体工作流图。

![智能体工作台](docs/preview.svg)

> Forked from [BevalZ/dsh-subagent-panel](https://github.com/BevalZ/dsh-subagent-panel)，由 [yuanhang-zhou](https://github.com/yuanhang-zhou) 维护，保留原作者 MIT 许可与版权。

## 界面

| | |
|---|---|
| ![分栏工作台](docs/split-view.svg) | ![多固定悬浮窗](docs/multi-pin-popovers.svg) |

## 功能

- **分栏工作台**：上栏后台任务（支持停止、展开输出、查看历史），下栏子智能体工作流图；分隔条可拖拽调整比例。
- **工作流图**：递归画出嵌套子代理树；点击节点打开对话，右键可停止或删除。
- **悬浮窗**：悬停查看模型、Token、耗时，可固定多个并排对照；对话可转为独立浮窗，任意边框调整大小。

## 安装

```bash
dsh plugin install @yuanhang-zhou/dsh-agent-workbench
```

发布在 GitHub Packages（`npm.pkg.github.com`），安装前把 `npm.pkg.github.com` 的认证 token 写进 `.npmrc`。

## 使用

标题栏“工作台”按钮或 `Ctrl+Shift+S` 打开；点击节点开对话，悬停看详情，右键出菜单。

---

# Agent Workbench

A DeepSeek Harness console for subagents and background jobs — background jobs on top, the subagent workflow graph below.

![Agent Workbench](docs/preview.svg)

> Forked from [BevalZ/dsh-subagent-panel](https://github.com/BevalZ/dsh-subagent-panel) and maintained by [yuanhang-zhou](https://github.com/yuanhang-zhou); the original author's MIT license and copyright are retained.

## Preview

| | |
|---|---|
| ![Split workbench](docs/split-view.svg) | ![Pinned popovers](docs/multi-pin-popovers.svg) |

## Features

- **Split workbench**: background jobs on top (stop them, expand output, browse history), the subagent workflow graph below; the divider drags to resize.
- **Workflow graph**: the nested subagent tree; click a node to open its chat, right-click to stop or delete.
- **Popovers**: hover for model, tokens, and duration; pin several side by side. Chats also open as floating windows, resizable from any edge.

## Install

```bash
dsh plugin install @yuanhang-zhou/dsh-agent-workbench
```

Published to GitHub Packages (`npm.pkg.github.com`); add your token for that registry to `.npmrc` first.

## Usage

Open with the header button or `Ctrl+Shift+S`. Click a node for the chat, hover for details, right-click for the menu.

## License

[MIT](LICENSE)
