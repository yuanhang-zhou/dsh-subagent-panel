/**
 * dsh-agent-workbench — 智能体工作台（DeepSeek Harness Web UI 插件）
 *
 * 形态：右侧栏标签页，入口是对话标题栏的「智能体工作台」按钮。
 *  - 标签类型：`ctx.sidebarRightTabs.register`（kind `agent-workbench`），
 *    既识别资源地址 `dsh-resource://agent-workbench/session/<rootId>`，
 *    也识别引导页的页面地址 `sidebar://agent-workbench`。
 *  - 标签本体：`sidebar.right.pane.tab`（keyed 座位，key = 实现 id）。
 *  - 资源协议 `agent-workbench`：地址 → 根会话 id；页面地址则由 body 的
 *    session 作用域（`sessionId`）兜底。
 *  - 在 `conversation.session.header.utilities` 提供紧凑入口；不覆盖原生
 *    会话面板按钮、活动状态或会话更多菜单。
 *
 * 功能
 *  - 工作流图：开始节点、真实父子边、宽栏横排/窄栏 DFS 纵排。
 *  - 节点只显示标题、短 id、状态和连线；hover/聚焦浮窗展示创建时间、模型、token、耗时和模式。
 *  - 点击本地节点打开侧边 subagentchat 对话并保留工作台，不再按节点订阅对话流。
 *  - 清除：把子智能体从**本面板**隐藏（按会话持久化到 localStorage），可单个清除、
 *    一键清除已结束、全部恢复。会话日志与子会话本身不受影响。
 *  - 停止：运行中的子智能体可请求中断（`ctx.remote.subagents.interruptByUser`，
 *    通过 `ctx.get('remote.subagents')` 取得——命名空间是独立的服务键）。
 *
 * 约束
 *  - 静态 bundle 的客户端工厂只拿到 `require`，不 require 任何 @deepseek-ai 包。
 *  - `styles.insert` 属于动态插件通道，样式由本插件自建 <style> 注入。
 *  - 只用 --dsw-alias-* / --dsw-radius-* / --dsw-elevation-* 主题 token（带字面量兜底）。
 *  - 卸载时只关闭本 kind 的标签页。
 */

window.__ModuleLoader__.load({
  id: 'dsh-agent-workbench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    let ReactDOM = null;
    try { ReactDOM = require('react-dom'); } catch (e) { ReactDOM = null; }

    const NS = 'agent-workbench';
    const TAB_ID = 'dsh-agent-workbench';
    const TAB_KIND = 'agent-workbench';
    const PROTOCOL = 'agent-workbench';
    const ADDRESS_PREFIX = 'dsh-resource://' + PROTOCOL + '/session/';
    const PAGE_ADDRESS = 'sidebar://' + TAB_KIND;
    const RETAIN_SOURCE = 'agentWorkbench';
    /** 清除（隐藏）集合的持久化键。 */
    const HIDDEN_KEY = 'dsh-agent-workbench.hidden.v1';
    const LEGACY_HIDDEN_KEY = 'dsh-subagent-panel.hidden.v1';

    let PLUGIN_CTX = null;

    /* ------------------------------------------------------------------ */
    /* 地址                                                                */
    /* ------------------------------------------------------------------ */

    /** 解析 `dsh-resource://agent-workbench/session/<rootId>`；不是本协议则返回 undefined。 */
    function parsePanelAddress(address) {
      if (typeof address !== 'string' || address.indexOf(ADDRESS_PREFIX) !== 0) return undefined;
      const rest = address.slice(ADDRESS_PREFIX.length).split('?')[0];
      if (rest === '') return undefined;
      try { return decodeURIComponent(rest) } catch (e) { return undefined; }
    }

    /* ------------------------------------------------------------------ */
    /* 清除（隐藏）集合：按会话持久化                                      */
    /* ------------------------------------------------------------------ */

    const hiddenCache = {};

    /** 改名后首次读取时复制旧偏好；保留旧键，避免影响原插件。 */
    function readStored(key, legacyKey) {
      const current = localStorage.getItem(key);
      if (current !== null) return current;
      const legacy = localStorage.getItem(legacyKey);
      if (legacy !== null) {
        try { localStorage.setItem(key, legacy); } catch (e) { /* 只读迁移失败时仍使用旧值 */ }
      }
      return legacy;
    }

    function readHiddenAll() {
      try {
        if (typeof localStorage === 'undefined') return {};
        const raw = readStored(HIDDEN_KEY, LEGACY_HIDDEN_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed !== null && typeof parsed === 'object' ? parsed : {};
      } catch (e) { return {}; }
    }

    function hiddenOf(sessionId) {
      if (Object.prototype.hasOwnProperty.call(hiddenCache, sessionId)) {
        return hiddenCache[sessionId];
      }
      const all = readHiddenAll();
      const list = Array.isArray(all[sessionId]) ? all[sessionId].filter(function (v) {
        return typeof v === 'string';
      }) : [];
      const set = new Set(list);
      hiddenCache[sessionId] = set;
      return set;
    }

    function persistHidden(sessionId, set) {
      hiddenCache[sessionId] = set;
      try {
        if (typeof localStorage === 'undefined') return;
        const all = readHiddenAll();
        const list = Array.from(set);
        if (list.length === 0) delete all[sessionId];
        else all[sessionId] = list;
        localStorage.setItem(HIDDEN_KEY, JSON.stringify(all));
      } catch (e) { /* 存储不可用时仅本次会话生效 */ }
    }

    /* ------------------------------------------------------------------ */
    /* 入口：自动放入 + 快捷键                                             */
    /* ------------------------------------------------------------------ */

    /** 用户明确关掉过面板的会话；这些会话不再自动放入。 */
    const DISMISSED_KEY = 'dsh-agent-workbench.dismissed.v1';
    const LEGACY_DISMISSED_KEY = 'dsh-subagent-panel.dismissed.v1';
    /** 本页生命周期内已自动放入过的会话，用来把「我放进去的现在没了」判定为用户主动关闭。 */
    const provisioned = new Set();

    function readDismissed() {
      try {
        if (typeof localStorage === 'undefined') return [];
        const raw = readStored(DISMISSED_KEY, LEGACY_DISMISSED_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(function (v) { return typeof v === 'string'; }) : [];
      } catch (e) { return []; }
    }

    function writeDismissed(list) {
      try {
        if (typeof localStorage === 'undefined') return;
        const unique = Array.from(new Set(list));
        if (unique.length === 0) localStorage.removeItem(DISMISSED_KEY);
        else localStorage.setItem(DISMISSED_KEY, JSON.stringify(unique));
      } catch (e) { /* 降级：仅本次会话记住 */ }
    }

    function markDismissed(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return;
      const list = readDismissed();
      if (list.indexOf(sessionId) >= 0) return;
      list.push(sessionId);
      writeDismissed(list);
    }

    function clearDismissed(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return;
      const list = readDismissed();
      const next = list.filter(function (v) { return v !== sessionId; });
      if (next.length !== list.length) writeDismissed(next);
    }

    function openTabList(sb) {
      try {
        if (!sb || !sb.openTabs || typeof sb.openTabs.getSnapshot !== 'function') return [];
        const list = sb.openTabs.getSnapshot();
        return Array.isArray(list) ? list : [];
      } catch (e) { return []; }
    }

    function currentSessionOf(sb) {
      try {
        if (sb && sb.mounted && typeof sb.mounted.getSnapshot === 'function') {
          const id = sb.mounted.getSnapshot();
          return typeof id === 'string' ? id : undefined;
        }
      } catch (e) { /* 不可用 */ }
      return undefined;
    }

    /** 该会话的根目录里是否已有子智能体（决定值不值得自动放入）。 */
    function sessionHasSubagents(sessionId) {
      const sessions = getPluginService('sessions');
      if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') return false;
      let snap;
      try { snap = sessions.list.getSnapshot(); } catch (e) { return false; }
      const proj = snap && snap.projectionsBySession ? snap.projectionsBySession[sessionId] : undefined;
      const entries = proj && proj.values ? proj.values.subagentCatalog : undefined;
      return Array.isArray(entries) && entries.length > 0;
    }

    /**
     * 侧栏为空、且当前会话确有子智能体时，静默把本面板放进侧栏。
     * 只在侧栏已展开、且该会话没有任何其它标签页时动手——不抢焦点、不替换用户在看的标签。
     * 用户关掉之后再也不会自动放入（按会话记在 localStorage）。
     */
    /** 「自动放入」的节流：会话流每来一个事件都会触发一次检查，没必要每次都算。 */
    let lastEnsureAt = 0;

    function ensurePanelTab() {
      const nowMs = Date.now();
      if (nowMs - lastEnsureAt < 1000) return;
      lastEnsureAt = nowMs;
      const sb = getPluginService('sidebarRight');
      if (sb === undefined || typeof sb.openTab !== 'function') return;
      const sessionId = currentSessionOf(sb);
      if (sessionId === undefined) return;
      const open = openTabList(sb);
      if (open.length === 0 && sb.openTabs === undefined) return;
      const forSession = open.filter(function (e) { return e && e.sessionId === sessionId; });
      if (forSession.some(function (e) { return e.kind === TAB_KIND; })) {
        provisioned.add(sessionId);
        return;
      }
      // 我放过、现在没了 => 用户主动关掉，记住别再放。
      if (provisioned.has(sessionId)) {
        provisioned.delete(sessionId);
        markDismissed(sessionId);
        return;
      }
      if (forSession.length > 0) return;
      if (readDismissed().indexOf(sessionId) >= 0) return;
      let expanded = true;
      try {
        if (typeof sb.isExpanded === 'function') expanded = sb.isExpanded();
      } catch (e) { expanded = true; }
      if (!expanded) return;
      if (!sessionHasSubagents(sessionId)) return;
      try {
        sb.openTab(TAB_KIND, {});
        provisioned.add(sessionId);
      } catch (e) {
        console.error('[agent-workbench] auto placement failed:', e);
      }
    }

    /** 手动入口（快捷键 / 标题栏）：优先打开明确会话的资源，成功后再记状态。 */
    function openPanelForCurrentSession(sessionId) {
      const sb = getPluginService('sidebarRight');
      if (sb === undefined || (typeof sb.openTab !== 'function' && typeof sb.openResource !== 'function')) return;
      const targetId = typeof sessionId === 'string' && sessionId !== '' ? sessionId : currentSessionOf(sb);
      try {
        if (targetId !== undefined && typeof sb.openResource === 'function') {
          sb.openResource(ADDRESS_PREFIX + encodeURIComponent(targetId), {
            kind: TAB_KIND, revealIfOpened: true,
          });
        } else {
          sb.openTab(TAB_KIND, { revealIfOpened: true });
        }
        if (targetId !== undefined) {
          clearDismissed(targetId);
          provisioned.add(targetId);
        }
      } catch (e) {
        console.error('[agent-workbench] open failed:', e);
      }
    }

    /** 只有当前屏上会话的活动标签确为本工作台时，第二次点击才收起。 */
    function isWorkbenchVisible(sb, targetId) {
      try {
        if (typeof sb.isExpanded !== 'function' || !sb.isExpanded()) return false;
        if (typeof sb.active !== 'function') return false;
        const active = sb.active();
        if (!active || active.kind !== TAB_KIND) return false;
        if (targetId !== undefined && currentSessionOf(sb) !== targetId) return false;
        return true;
      } catch (e) { return false; }
    }

    /** 可见则收起整个右侧栏，否则打开或切换到工作台；不关闭工作台标签。 */
    function togglePanelForCurrentSession(sessionId) {
      const sb = getPluginService('sidebarRight');
      if (sb === undefined) return;
      const targetId = typeof sessionId === 'string' && sessionId !== '' ? sessionId : currentSessionOf(sb);
      if (isWorkbenchVisible(sb, targetId) && typeof sb.toggleExpanded === 'function') {
        try { sb.toggleExpanded(); }
        catch (e) { console.error('[agent-workbench] collapse failed:', e); }
        return;
      }
      openPanelForCurrentSession(targetId);
    }

    /* ------------------------------------------------------------------ */
    /* 文案                                                                */
    /* ------------------------------------------------------------------ */

    const DICT_ZH = {
      'panel.title': '智能体工作台',
      'graph.start': '开始',
      'graph.truncated': '还有更多节点未显示',
      'graph.loadMore': '加载更多',
      'jobs.title': '后台任务',
      'jobs.empty': '暂无后台任务',
      'jobs.unavailable': '后台任务不可用',
      'jobs.loading': '正在加载后台任务…',
      'jobs.stop': '停止',
      'jobs.stopping': '正在停止…',
      'jobs.stopFailed': '停止失败',
      'jobs.expand': '展开输出',
      'jobs.collapse': '收起输出',
      'jobs.copy': '复制输出',
      'jobs.copied': '已复制',
      'jobs.copyFailed': '复制失败',
      'jobs.noOutput': '暂无输出',
      'jobs.gap': '输出有缺口',
      'jobs.error': '输出读取失败',
      'jobs.output': '输出',
      'jobs.bytes': '{value}',
      'jobs.started': '开始于',
      'jobs.finished': '结束于',
      'jobs.statusRunning': '运行中',
      'jobs.statusStopping': '正在停止',
      'jobs.statusCompleted': '已完成',
      'jobs.statusKilled': '已停止',
      'jobs.statusFailed': '失败',
      'jobs.history': '已结束 {count}',
      'jobs.showHistory': '展开历史',
      'jobs.hideHistory': '收起历史',
      'jobs.historyOutputGone': '历史输出已释放',
      'split.adjust': '调整上下栏大小',
      'split.reset': '恢复默认分栏',
      'header.short': '工作台',
      'header.open': '打开或收起智能体工作台：查看子智能体状态与对话',
      'header.hint': '打开或收起智能体工作台，查看当前会话的子智能体状态与对话',
      'panel.guideDesc': '查看当前会话的子智能体：状态、用量与对话预览',
      'panel.refresh': '刷新',
      'panel.empty': '暂无子智能体',
      'panel.idle': '尚未加载子智能体',
      'panel.loading': '正在加载…',
      'panel.migration': '会话需要迁移，暂不支持此版本',
      'progress.completed': '{count} 已完成',
      'progress.active': '{count} 进行中',
      'progress.failed': '{count} 未正常结束',
      'progress.inactive': '{count} 未运行',
      'progress.external': '{count} 外部任务',
      'mode.external': '外部任务',
      'mode.oneShot': '一次性',
      'mode.continuable': '可继续',
      'mode.unknown': '模式未知',
      'state.running': '正在运行',
      'state.completed': '已完成',
      'state.failed': '未正常结束',
      'state.idle': '未运行',
      'catalog.failed': '无法加载子智能体',
      'action.clear': '清除',
      'action.dismiss': '知道了',
      'action.clearRow': '从面板清除「{label}」',
      'action.clearFinished': '清除已结束',
      'action.restoreAll': '全部恢复',
      'action.stop': '停止',
      'action.stopHint': '终止这个正在运行的子代理',
      'action.clearBlocked': '运行中不可清除，请先停止',
      'action.floatCompare': '悬浮对照：将子智能体对话分别打开为独立浮窗',
      'hidden.count': '已隐藏 {count}',
      'hidden.note': '清除只影响本面板显示，未删除任何会话',
      'detail.openAside': '在侧栏打开会话',
      'detail.transcript': '对话预览',
      'detail.loading': '正在读取对话…',
      'detail.failed': '无法读取对话内容',
      'detail.externalBody': '外部任务没有本地会话，无法预览对话内容。',
      'detail.more': '更早内容已省略，打开会话可查看完整记录',
      'detail.created': '创建时间',
      'detail.empty': '该子智能体暂无对话内容',
      'detail.streaming': '正在生成…',
      'meta.duration': '活跃 {value}',
      'meta.durationLabel': '活跃耗时',
      'time.justNow': '刚刚',
      'time.minutes': '{count} 分钟前',
      'time.hours': '{count} 小时前',
      'time.days': '{count} 天前',
      'token.total': 'Token 合计',
      'token.input': '输入',
      'token.output': '输出',
      'token.cacheRead': '缓存读取',
      'token.cacheWrite': '缓存写入',
      'popover.close': '关闭详情',
      'popover.pin': '固定详情',
      'popover.unpin': '取消固定',
      'popover.maxPinned': '最多同时固定 {count} 个悬浮窗',
      'menu.float': '打开独立浮窗',
      'menu.open': '打开',
      'menu.openFloat': '在新窗口打开',
      'menu.delete': '删除',
      'error.render': '工作台渲染出错，请重试',
      'transcript.jump': '跳到最新',
      'card.loading': '读取中…',
      'card.empty': '暂无内容',
      'card.failed': '对话不可读',
      'card.provider': '供应商',
      'card.model': '模型',
      'card.mode': '模式',
      'role.user': '用户',
      'role.assistant': '子智能体',
      'branch.expand': '展开子级',
      'branch.collapse': '收起子级',
      'tok.k': '{value}K tok',
      'tok.m': '{value}M tok',
      'tok.unit': '{value} tok',
      'dur.s': '{s}秒',
      'dur.min': '{m}分{s}秒',
      'dur.hour': '{h}小时{m}分',
      'dur.day': '{d}天{h}小时',
    };

    const DICT_EN = {
      'panel.title': 'Agent Workbench',
      'graph.start': 'Start',
      'graph.truncated': 'More nodes are not shown',
      'graph.loadMore': 'Load more',
      'jobs.title': 'Background jobs',
      'jobs.empty': 'No background jobs',
      'jobs.unavailable': 'Background jobs unavailable',
      'jobs.loading': 'Loading background jobs…',
      'jobs.stop': 'Stop',
      'jobs.stopping': 'Stopping…',
      'jobs.stopFailed': 'Stop failed',
      'jobs.expand': 'Show output',
      'jobs.collapse': 'Hide output',
      'jobs.copy': 'Copy output',
      'jobs.copied': 'Copied',
      'jobs.copyFailed': 'Copy failed',
      'jobs.noOutput': 'No output',
      'jobs.gap': 'Output has a gap',
      'jobs.error': 'Output read failed',
      'jobs.output': 'Output',
      'jobs.bytes': '{value}',
      'jobs.started': 'Started',
      'jobs.finished': 'Finished',
      'jobs.statusRunning': 'Running',
      'jobs.statusStopping': 'Stopping',
      'jobs.statusCompleted': 'Completed',
      'jobs.statusKilled': 'Stopped',
      'jobs.statusFailed': 'Failed',
      'jobs.history': 'Finished {count}',
      'jobs.showHistory': 'Show history',
      'jobs.hideHistory': 'Hide history',
      'jobs.historyOutputGone': 'Historical output is no longer available',
      'split.adjust': 'Resize panels',
      'split.reset': 'Reset split',
      'header.short': 'Workbench',
      'header.open': 'Open or collapse Agent Workbench: inspect subagent activity and conversations',
      'header.hint': 'Open or collapse Agent Workbench to inspect this session\'s subagent activity and conversations',
      'panel.guideDesc': 'Inspect this session\'s subagents: state, usage, and a conversation preview',
      'panel.refresh': 'Refresh',
      'panel.empty': 'No subagents',
      'panel.idle': 'Subagents not loaded',
      'panel.loading': 'Loading…',
      'panel.migration': 'Session migration is required and is not supported by this version',
      'progress.completed': '{count} completed',
      'progress.active': '{count} running',
      'progress.failed': '{count} ended abnormally',
      'progress.inactive': '{count} not running',
      'progress.external': '{count} external',
      'mode.external': 'external task',
      'mode.oneShot': 'one-shot',
      'mode.continuable': 'continuable',
      'mode.unknown': 'unknown mode',
      'state.running': 'running',
      'state.completed': 'completed',
      'state.failed': 'ended abnormally',
      'state.idle': 'not running',
      'catalog.failed': 'Unable to load subagents',
      'action.clear': 'Clear',
      'action.dismiss': 'Dismiss',
      'action.clearRow': 'Clear "{label}" from the panel',
      'action.clearFinished': 'Clear finished',
      'action.restoreAll': 'Restore all',
      'action.stop': 'Stop',
      'action.stopHint': 'Stop this running subagent',
      'action.clearBlocked': 'Running — stop it before clearing',
      'action.floatCompare': 'Float for comparison: open each subagent conversation in its own floating window',
      'hidden.count': '{count} hidden',
      'hidden.note': 'Clearing only hides rows here; no session is deleted',
      'detail.openAside': 'Open the conversation in the sidebar',
      'detail.transcript': 'Transcript preview',
      'detail.loading': 'Loading conversation…',
      'detail.failed': 'Unable to read the conversation',
      'detail.externalBody': 'External tasks have no local session; nothing to preview.',
      'detail.more': 'Older content omitted; open the session for the full record',
      'detail.created': 'Created',
      'detail.empty': 'No conversation content yet',
      'detail.streaming': 'Generating…',
      'meta.duration': 'active {value}',
      'meta.durationLabel': 'Active duration',
      'time.justNow': 'just now',
      'time.minutes': '{count}m ago',
      'time.hours': '{count}h ago',
      'time.days': '{count}d ago',
      'token.total': 'Total tokens',
      'token.input': 'Input',
      'token.output': 'Output',
      'token.cacheRead': 'Cache read',
      'token.cacheWrite': 'Cache write',
      'popover.close': 'Close details',
      'popover.pin': 'Pin details',
      'popover.unpin': 'Unpin details',
      'popover.maxPinned': 'At most {count} details can be pinned at once',
      'menu.float': 'Open floating window',
      'menu.open': 'Open',
      'menu.openFloat': 'Open in new window',
      'menu.delete': 'Delete',
      'error.render': 'Workbench failed to render — retry',
      'transcript.jump': 'Jump to latest',
      'card.loading': 'Loading…',
      'card.empty': 'No content yet',
      'card.failed': 'Conversation unavailable',
      'card.provider': 'via',
      'card.model': 'model',
      'card.mode': 'Mode',
      'role.user': 'User',
      'role.assistant': 'Subagent',
      'branch.expand': 'Expand branch',
      'branch.collapse': 'Collapse branch',
      'tok.k': '{value}K tok',
      'tok.m': '{value}M tok',
      'tok.unit': '{value} tok',
      'dur.s': '{s}s',
      'dur.min': '{m}m {s}s',
      'dur.hour': '{h}h {m}m',
      'dur.day': '{d}d {h}h',
    };

    function makeT(propsT) {
      if (typeof propsT === 'function') return propsT;
      let zhPref = true;
      try {
        const lang = (typeof navigator !== 'undefined' && navigator.language) || '';
        zhPref = String(lang).toLowerCase().indexOf('zh') === 0;
      } catch (e) { zhPref = true; }
      const dict = zhPref ? DICT_ZH : DICT_EN;
      return function t(key, params) {
        let text = dict[key] !== undefined ? dict[key]
          : (DICT_EN[key] !== undefined ? DICT_EN[key] : key);
        if (params) {
          Object.keys(params).forEach(function (k) {
            text = text.split('{' + k + '}').join(String(params[k]));
          });
        }
        return text;
      };
    }

    function localeT(key) {
      const ctx = PLUGIN_CTX;
      if (ctx && ctx.locale && typeof ctx.locale.bind === 'function') {
        try {
          const bound = ctx.locale.bind(NS);
          if (typeof bound === 'function') return bound(key);
        } catch (e) { /* 回退 */ }
      }
      return makeT()(key);
    }

    /* ------------------------------------------------------------------ */
    /* 展示辅助                                                            */
    /* ------------------------------------------------------------------ */

    function tokenTotal(usage) {
      if (usage === undefined || usage === null) return undefined;
      return (usage.uncachedInputTokens || 0) + (usage.outputTokens || 0) +
        (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0);
    }

    function formatTokens(value, t) {
      if (value === undefined || value === null) return undefined;
      if (value < 1000) return t('tok.unit', { value: value });
      if (value < 999950) return t('tok.k', { value: Math.round(value / 100) / 10 });
      return t('tok.m', { value: Math.round(value / 100000) / 10 });
    }

    function formatDuration(ms, t) {
      const totalSeconds = Math.max(0, Math.floor((ms || 0) / 1000));
      const s = totalSeconds % 60;
      const totalMinutes = Math.floor(totalSeconds / 60);
      if (totalMinutes === 0) return t('dur.s', { s: s });
      const m = totalMinutes % 60;
      const totalHours = Math.floor(totalMinutes / 60);
      if (totalHours === 0) return t('dur.min', { m: totalMinutes, s: String(s).padStart(2, '0') });
      const hours = totalHours % 24;
      const days = Math.floor(totalHours / 24);
      if (days === 0) return t('dur.hour', { h: totalHours, m: String(m).padStart(2, '0') });
      return t('dur.day', { d: days, h: hours });
    }

    function formatCreated(ts) {
      if (typeof ts !== 'number' || !isFinite(ts)) return undefined;
      try {
        const d = new Date(ts);
        const p = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
          ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
      } catch (e) { return undefined; }
    }

    function timingMs(timing, activity, now) {
      if (timing === undefined || timing === null) return undefined;
      const settled = typeof timing.settledMs === 'number' && isFinite(timing.settledMs) ? timing.settledMs : 0;
      const active = timing.active;
      if (active === undefined || active === null) return settled;
      if (typeof active.since !== 'number' || !isFinite(active.since)) return settled;
      let end = active.through;
      if (activity === 'running' && typeof now === 'number') end = now;
      if (typeof end !== 'number' || !isFinite(end)) return settled;
      return settled + Math.max(0, end - active.since);
    }

    function projectionValue(listState, id, key) {
      const snapshot = listState.projectionsBySession[id];
      const viaProjection = snapshot && snapshot.values ? snapshot.values[key] : undefined;
      if (viaProjection !== undefined) return viaProjection;
      const row = listState.byId[id];
      return row && row.projectionValues ? row.projectionValues[key] : undefined;
    }

    /**
     * 该子会话实际使用的供应商与模型。
     * 来自子会话自己的 `modelSelection` 投影（`{ lastUsed, pending }`，每项是
     * `{ provider, model, reasoningEffort? }`）：`lastUsed` 是最近一次真正发出去请求
     * 用到的选择，`pending` 是已选但还没发出去的选择，所以优先 lastUsed。
     * 目录条目本身不含模型信息，这里读的是会话投影；读不到就不显示，不猜。
     */
    function selectionOf(listState, id) {
      const projected = projectionValue(listState, id, 'modelSelection');
      if (projected === undefined || projected === null) return undefined;
      const pick = projected.lastUsed || projected.pending;
      if (pick === undefined || pick === null) return undefined;
      if (typeof pick.provider !== 'string' || typeof pick.model !== 'string') return undefined;
      return {
        provider: pick.provider,
        model: pick.model,
        reasoningEffort: typeof pick.reasoningEffort === 'string' ? pick.reasoningEffort : undefined,
      };
    }

    /* ------------------------------------------------------------------ */
    /* 状态模型：running / completed / failed / idle / external            */
    /* ------------------------------------------------------------------ */

    function isRunningChild(listState, statuses, id) {
      if (statuses && typeof statuses.get === 'function') {
        const st = statuses.get(id);
        if (st !== undefined && st !== null) return st.running === true;
      }
      const row = listState.byId[id];
      return row !== undefined && row.running === true;
    }

    /**
     * 只由「是否运行 + 最后一轮是否正常结束」推导，不臆造失败原因：
     * lastTurnCompleted === false 覆盖 aborted / error / blocked / max-tokens。
     */
    function entryState(entry, listState, statuses) {
      if (entry.mode === 'external') return 'external';
      if (isRunningChild(listState, statuses, entry.id)) return 'running';
      const timing = projectionValue(listState, entry.id, 'subagentTiming');
      if (timing !== undefined && timing !== null) {
        if (timing.lastTurnCompleted === true) return 'completed';
        if (timing.lastTurnCompleted === false) return 'failed';
      }
      return 'idle';
    }

    function deriveCatalog(listState, statuses, parentId) {
      const snapshot = listState.projectionsBySession[parentId];
      const projected = snapshot && snapshot.values ? snapshot.values.subagentCatalog : undefined;
      let state = snapshot === undefined ? 'idle' : snapshot.state;
      if (state === 'idle' && projected !== undefined) state = 'ready';
      const entries = (projected === undefined ? [] : projected).map(function (entry) {
        return Object.assign({}, entry, {
          activity: isRunningChild(listState, statuses, entry.id) ? 'running' : 'inactive',
        });
      });
      return {
        state: state,
        error: snapshot === undefined ? null : (snapshot.error || null),
        entries: entries,
      };
    }

    /** 提升计算的最大层数：防止异常数据造成环或过深递归。 */
    const LIFT_MAX_DEPTH = 6;

    /**
     * 过滤掉已清除的卡片，并把它们的下属**上提一层**替换原来的位置。
     * 只清掉外层不该带走整棵子树：被清除的节点让位给它的子级，子级在
     * 当前层级原地出现（缩进也随之少一级），视觉上就是「升了一层」。
     * 被提升的条目带 `lifted` 标记，供渲染层给出提示。
     */
    function liftHiddenLevels(listState, statuses, entries, hiddenSet, depth) {
      const level = typeof depth === 'number' ? depth : 0;
      const out = [];
      entries.forEach(function (entry) {
        if (!hiddenSet.has(entry.id)) { out.push(entry); return; }
        if (level >= LIFT_MAX_DEPTH) return;
        // 该卡片已被清除：把它的子级接到当前层。
        const nested = deriveCatalog(listState, statuses, entry.id);
        if (nested.state !== 'ready' || nested.entries.length === 0) return;
        liftHiddenLevels(listState, statuses, nested.entries, hiddenSet, level + 1)
          .forEach(function (child) {
            out.push(Object.assign({}, child, { lifted: true, actualParentId: child.actualParentId || entry.id }));
          });
      });
      return out;
    }

    function progressLabel(entries, listState, statuses, t) {      let completed = 0, active = 0, failed = 0, inactive = 0, external = 0;
      entries.forEach(function (entry) {
        const state = entryState(entry, listState, statuses);
        if (state === 'external') external++;
        else if (state === 'running') active++;
        else if (state === 'completed') completed++;
        else if (state === 'failed') failed++;
        else inactive++;
      });
      const parts = [];
      if (completed > 0) parts.push(t('progress.completed', { count: completed }));
      if (active > 0) parts.push(t('progress.active', { count: active }));
      if (failed > 0) parts.push(t('progress.failed', { count: failed }));
      if (inactive > 0) parts.push(t('progress.inactive', { count: inactive }));
      if (external > 0) parts.push(t('progress.external', { count: external }));
      return parts.join('\u2002·\u2002');
    }

    function canExpand(entry, listState) {
      if (entry.mode === 'external') return false;
      const projection = listState.projectionsBySession[entry.id];
      if (projection === undefined) return false;
      if (projection.state === 'migration-required' || projection.state === 'error') return false;
      const nested = projection.values ? projection.values.subagentCatalog : undefined;
      return nested !== undefined && nested.length > 0;
    }

    /** 一次遍历回答运行、刚完成、已结束三类状态；已清除行不参与秒级计时。 */
    function scanTree(listState, statuses, rootId, collapsed, hidden, now, limit) {
      const maxNodes = typeof limit === 'number' && limit > 0 ? limit : 200;
      const hiddenSet = hidden || new Set();
      const collapsedSet = collapsed || new Set();
      const result = { running: false, flashing: false, finished: false };
      const seen = new Set();
      const queue = [rootId];
      while (queue.length > 0 && seen.size < maxNodes) {
        const id = queue.shift();
        if (typeof id !== 'string' || seen.has(id)) continue;
        seen.add(id);
        const catalog = deriveCatalog(listState, statuses, id);
        for (let i = 0; i < catalog.entries.length; i++) {
          const entry = catalog.entries[i];
          if (hiddenSet.has(entry.id)) { queue.push(entry.id); continue; }
          const state = entryState(entry, listState, statuses);
          if (state === 'running') result.running = true;
          else result.finished = true;
          if (state !== 'running' && isFreshlyCompleted(entry, listState, statuses, now)) result.flashing = true;
          if (!collapsedSet.has(entry.id)) queue.push(entry.id);
        }
      }
      return result;
    }

    /**
     * 已加载、且在树里可达的所有层级（根 + 未被折叠的分支 + 被清除分支的子级）。
     * 供「刷新全部」与「清除已结束」使用；有上限，避免异常数据下的爆炸。
     */
    function collectLevelIds(listState, statuses, rootId, collapsed, hidden, limit) {
      const maxNodes = typeof limit === 'number' && limit > 0 ? limit : 200;
      const hiddenSet = hidden || new Set();
      const collapsedSet = collapsed || new Set();
      const out = [];
      const seen = new Set();
      const queue = [rootId];
      while (queue.length > 0 && seen.size < maxNodes) {
        const id = queue.shift();
        if (typeof id !== 'string' || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
        const catalog = deriveCatalog(listState, statuses, id);
        for (let i = 0; i < catalog.entries.length; i++) {
          const entry = catalog.entries[i];
          if (hiddenSet.has(entry.id)) { queue.push(entry.id); continue; }
          if (!collapsedSet.has(entry.id)) queue.push(entry.id);
        }
      }
      return out;
    }

    /* ------------------------------------------------------------------ */
    /* 排序与闪动                                                          */
    /* ------------------------------------------------------------------ */

    /** 完成的卡片保持彩色条带闪动的时长。 */
    const FLASH_WINDOW_MS = 30000;

    /** 该卡片的子级里是否还有在运行的（只要分支里有活动，整条分支就该前置）。 */
    function hasRunningDescendant(listState, statuses, id, depth) {
      const level = typeof depth === 'number' ? depth : 0;
      if (level > 3) return false;
      const catalog = deriveCatalog(listState, statuses, id);
      for (let i = 0; i < catalog.entries.length; i++) {
        const entry = catalog.entries[i];
        if (entry.activity === 'running') return true;
        if (hasRunningDescendant(listState, statuses, entry.id, level + 1)) return true;
      }
      return false;
    }

    /**
     * 排序默认值：**整体按时间倒序**（最近的排最前），但含运行中子代理的分支
     * 强制提到最前——它们内部同样按时间倒序。父级随运行中的子级一起前置，
     * 否则分支会被拆散。
     */
    function sortLevelEntries(entries, listState, statuses) {
      const busy = [];
      const rest = [];
      entries.forEach(function (entry, index) {
        const active = entry.activity === 'running' ||
          hasRunningDescendant(listState, statuses, entry.id);
        const createdAt = typeof entry.createdAt === 'number' && isFinite(entry.createdAt) ? entry.createdAt : 0;
        if (active) busy.push({ entry: entry, index: index, createdAt: createdAt });
        else rest.push({ entry: entry, index: index, createdAt: createdAt });
      });
      const byNewest = function (a, b) {
        if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
        return a.index - b.index;
      };
      busy.sort(byNewest);
      rest.sort(byNewest);
      return busy.map(function (item) { return item.entry; })
        .concat(rest.map(function (item) { return item.entry; }));
    }

    /** 上一次观察到的状态，用来识别「运行中 → 完成」这次跃迁。 */
    const observedStates = {};

    /** 卡片的完成时刻：优先用投影里的真实结束时间，其次用跃迁发生的那一刻。 */
    const completionTimes = {};

    /** 记录状态跃迁，不依赖任何子会话事件订阅。 */
    function noteCompletion(entry, listState, statuses, state, now) {
      const id = entry.id;
      const previous = observedStates[id];
      observedStates[id] = state;
      if (state !== 'completed') {
        if (state !== 'running') delete completionTimes[id];
        return;
      }
      const timing = projectionValue(listState, id, 'subagentTiming');
      const endedAt = timing && timing.lastTurnEndedAt;
      if (typeof endedAt === 'number' && isFinite(endedAt)) {
        completionTimes[id] = endedAt;
        return;
      }
      if (typeof completionTimes[id] === 'number') return;
      if (previous === 'running' && typeof now === 'number') completionTimes[id] = now;
    }

    /** 刚完成（30 秒内）的卡片才闪彩环。 */
    function isFreshlyCompleted(entry, listState, statuses, now) {
      const state = entryState(entry, listState, statuses);
      noteCompletion(entry, listState, statuses, state, now);
      if (state !== 'completed') return false;
      const at = completionTimes[entry.id];
      if (typeof at !== 'number' || !isFinite(at)) return false;
      if (typeof now !== 'number') return false;
      const age = now - at;
      return age >= 0 && age < FLASH_WINDOW_MS;
    }

    /** 事件流读到新的最后事件时间时同步一次完成时刻（用于挂载时就已完成的卡片）。 */
    /** 可见范围里是否还有刚完成、正在闪条带的卡片（用于让秒级时钟多跑一分钟）。 */

    /* ------------------------------------------------------------------ */
    /* 刷新与动作                                                          */
    /* ------------------------------------------------------------------ */

    const refreshInFlight = new Map();
    const refreshCooldown = new Map();
    const refreshWaiters = [];
    const MAX_REFRESH_CONCURRENT = 6;
    let refreshActive = 0;

    function acquireRefreshSlot() {
      if (refreshActive < MAX_REFRESH_CONCURRENT) {
        refreshActive++;
        return Promise.resolve();
      }
      return new Promise(function (resolve) { refreshWaiters.push(resolve); });
    }

    function releaseRefreshSlot() {
      refreshActive = Math.max(0, refreshActive - 1);
      const next = refreshWaiters.shift();
      if (next) {
        refreshActive++;
        next();
      }
    }

    function refreshOne(id, force) {
      const sessions = PLUGIN_CTX && PLUGIN_CTX.sessions;
      if (!sessions || !id) return Promise.resolve();
      const existing = refreshInFlight.get(id);
      if (existing) return existing;
      const last = refreshCooldown.get(id) || 0;
      if (force !== true && Date.now() - last < 30000) return Promise.resolve();
      const pending = acquireRefreshSlot()
        .then(function () {
          refreshCooldown.set(id, Date.now());
          return sessions.refreshProjections(id);
        })
        .catch(function (error) {
          refreshCooldown.delete(id);
          console.error('[agent-workbench] refresh projections failed:', error);
        })
        .finally(function () {
          refreshInFlight.delete(id);
          releaseRefreshSlot();
        });
      refreshInFlight.set(id, pending);
      return pending;
    }

    /** 最多 6 个并发，避免打开面板时串行等待，也避免请求风暴。 */
    function refreshMany(ids, force) {
      const unique = Array.from(new Set(ids.filter(function (id) { return typeof id === 'string' && id !== ''; })));
      let cursor = 0;
      const worker = function () {
        const next = function () {
          if (cursor >= unique.length) return Promise.resolve();
          const id = unique[cursor++];
          return refreshOne(id, force).then(next);
        };
        return next();
      };
      const count = Math.min(6, unique.length);
      return Promise.all(Array.from({ length: count }, worker));
    }

    function prepareLevel(parentId, force) {
      // 当前层级只刷新一次；直接子级由 GraphView 按缺失投影统一加载，避免挂载重复刷新。
      return refreshOne(parentId, force);
    }

    /**
     * 读取可选的客户端服务。
     * Cordis 的 ctx 代理对「未声明在 inject 里的服务」会抛 `cannot get property
     * "x" without inject`，所以必须先用 `ctx.get()`（它被明确记录为
     * "without the inject requirement"），再退回属性访问。
     */
    function getPluginService(name) {
      if (PLUGIN_CTX === null) return undefined;
      try {
        if (typeof PLUGIN_CTX.get === 'function') {
          const optional = PLUGIN_CTX.get(name);
          if (optional !== undefined) return optional;
        }
      } catch (e) { /* 继续尝试属性访问 */ }
      try {
        const direct = PLUGIN_CTX[name];
        if (direct !== undefined) return direct;
      } catch (e) { /* 未注入，按不可用处理 */ }
      return undefined;
    }

    /**
     * 取 `remote.subagents` 命名空间。
     * `remote.<namespace>` 在 cordis 里是**独立的服务键**（api-gateway 的
     * `remote.${namespace}`），不能从 `remote` 对象上取属性——那样会抛
     * `cannot get property "remote.subagents" without inject`，而且是在渲染路径上抛，
     * 会把整个插槽条目打崩。所以必须按完整键名走 ctx.get()。
     */
    function remoteSubagents() {
      let ns;
      try { ns = getPluginService('remote.subagents'); } catch (e) { ns = undefined; }
      if (ns !== undefined && ns !== null && typeof ns.interruptByUser === 'function') return ns;
      // 退路：完整键取不到时，试着从 remote 容器上拿命名空间。
      // 这一步必须包在 try 里 —— 容器上的属性访问在未注入时会抛，而这里在渲染路径上。
      let container;
      try { container = getPluginService('remote'); } catch (e) { container = undefined; }
      if (container !== undefined && container !== null) {
        try {
          const fromContainer = container.subagents;
          if (fromContainer && typeof fromContainer.interruptByUser === 'function') return fromContainer;
        } catch (e) { /* 依旧拿不到 */ }
      }
      return undefined;
    }

    function subagentChatAddress(address) {
      const query = new URLSearchParams({
        parent: address.parentSessionId,
        mode: address.mode,
      });
      return 'dsh-resource://subagentchat/session/' +
        encodeURIComponent(address.childSessionId) + '?' + query.toString();
    }

    function openAside(address) {
      const target = getPluginService('sidebarRight');
      if (target === undefined || typeof target.openResource !== 'function') {
        console.error('[agent-workbench] sidebarRight unavailable; cannot open child conversation');
        return;
      }
      try { target.openResource(subagentChatAddress(address), { kind: 'subagentchat', destination: 'sidebar' }); }
      catch (e) { console.error('[agent-workbench] openResource failed:', e); }
    }

    /**
     * 新浮窗的默认矩形：宿主 destination:'float' 的级联默认只有 380×300。
     * 用户要求默认宽×1.5、高×2 → 570×600；位置靠右居中，宿主再自行夹取进视口。
     */
    function defaultFloatRect() {
      const width = 570;
      const height = 600;
      const vw = typeof window !== 'undefined' ? window.innerWidth : width + 120;
      const vh = typeof window !== 'undefined' ? window.innerHeight : height + 80;
      return {
        x: Math.max(16, vw - width - 48),
        y: Math.max(24, Math.round((vh - height) / 2)),
        width: Math.min(width, Math.max(220, vw - 32)),
        height: Math.min(height, Math.max(140, vh - 32)),
      };
    }

    /**
     * 用明确矩形把某个 subagentchat 标签转成浮动面板。
     * openResource 的 destination:'float' 不支持矩形，只能 destination:'sidebar'
     * 打开后调 sidebarRight.float(tabId, rect)——tabId 与内容都保留，只是一次移动。
     */
    function floatChatWithRect(sb, contentId, fallbackTabId) {
      if (typeof sb.float !== 'function' || !sb.openTabs || typeof sb.openTabs.getSnapshot !== 'function') return false;
      let tabId = fallbackTabId;
      try {
        const entry = sb.openTabs.getSnapshot().find(function (item) {
          return item && item.kind === 'subagentchat' && item.contentId === contentId;
        });
        if (entry && entry.tabId) tabId = entry.tabId;
      } catch (e) { /* 找不到时用调用方给的 id */ }
      if (tabId === undefined) return false;
      sb.float(tabId, defaultFloatRect());
      return true;
    }

    /** 同一地址直接开成独立浮动面板（右键菜单“在新窗口打开”），默认 570×600、右下角可缩放。 */
    function openAsideFloat(address) {
      const target = getPluginService('sidebarRight');
      if (target === undefined || typeof target.openResource !== 'function') {
        console.error('[agent-workbench] sidebarRight unavailable; cannot open floating conversation');
        return;
      }
      try {
        const chatAddress = subagentChatAddress(address);
        target.openResource(chatAddress, { kind: 'subagentchat', destination: 'sidebar' });
        floatChatWithRect(target, chatAddress);
      } catch (e) { console.error('[agent-workbench] openResource float failed:', e); }
    }

    /**
     * 挂到 document.body 的传送门：右侧面板整体是 z-index 10 的堆叠上下文，
     * 框架分栏拖拽条故意压在它上面（z-index 11）。悬浮窗留在面板内时
     * z-index 再高也赢不了拖拽条（命中测试永远落到下层）。传送到 body 后
     * z-index 1000 在根层级生效，才能真正盖住下层交互。
     * react-dom 不在模块表里时回退为面板内渲染（旧行为）。
     */
    function BodyPortal(props) {
      if (ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined' && document.body) {
        return ReactDOM.createPortal(props.children, document.body);
      }
      return props.children;
    }

    function useSidebarOpenTabs() {
      const sb = getPluginService('sidebarRight');
      const subscribe = React.useCallback(function (listener) {
        return sb && sb.openTabs ? sb.openTabs.subscribe(listener) : function () {};
      }, [sb]);
      const getSnapshot = React.useCallback(function () {
        return sb && sb.openTabs ? sb.openTabs.getSnapshot() : [];
      }, [sb]);
      return React.useSyncExternalStore(subscribe, getSnapshot);
    }

    function subagentChatTabs(rootId) {
      if (rootId === undefined) return [];
      const sb = getPluginService('sidebarRight');
      if (!sb || !sb.openTabs || typeof sb.openTabs.getSnapshot !== 'function') return [];
      try {
        return sb.openTabs.getSnapshot().filter(function (entry) {
          return entry && entry.sessionId === rootId && entry.kind === 'subagentchat' && entry.contentId;
        });
      } catch (e) { return []; }
    }

    function floatSubagentChats(rootId) {
      const sb = getPluginService('sidebarRight');
      if (!sb || typeof sb.openResource !== 'function') return 0;
      const tabs = subagentChatTabs(rootId);
      tabs.forEach(function (tab) {
        try { sb.openResource(tab.contentId, { kind: 'subagentchat', destination: 'float' }); }
        catch (e) { console.error('[agent-workbench] float compare failed:', e); }
      });
      return tabs.length;
    }

    /** 节点右键菜单：打开 / 在新窗口打开 / 停止 / 删除。 */
    function NodeContextMenu(props) {
      const node = props.node;
      const t = props.t;
      const address = { parentSessionId: node.parentId, childSessionId: node.id, mode: node.mode };
      const running = node.state === 'running';
      const run = function (fn) {
        return function () { fn(); props.onClose(); };
      };
      const item = function (key, label, onClick, options) {
        const opts = options || {};
        if (opts.hidden) return null;
        return h('button', {
          key: key, type: 'button', role: 'menuitem', className: 'dawTabMenuItem',
          disabled: opts.disabled === true,
          title: opts.title,
          onClick: run(onClick),
        }, label);
      };
      const rows = [
        item('open', t('menu.open'), function () { openAside(address); }, { hidden: node.inert }),
        item('float', t('menu.openFloat'), function () { openAsideFloat(address); }, { hidden: node.inert }),
        item('stop', t('action.stop'), function () { void requestStop(node.id).then(function (result) { if (!result.ok) props.reportError(t('action.stop') + ': ' + result.message); }); }, { hidden: node.inert || !running }),
        item('delete', t('menu.delete'), function () { if (props.dismiss) props.dismiss(node.id); }, {
          disabled: running,
          title: running ? t('action.clearBlocked') : undefined,
        }),
      ].filter(Boolean);
      const MENU_WIDTH = 180;
      const estHeight = rows.length * 32 + 8;
      const left = Math.max(8, Math.min(props.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - MENU_WIDTH - 8));
      const top = Math.max(8, Math.min(props.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - estHeight - 8));
      return h('div', {
        className: 'dawNodeMenu', 'data-daw-node-menu': '', role: 'menu',
        'aria-label': node.label,
        style: { left: left + 'px', top: top + 'px', width: MENU_WIDTH + 'px' },
      }, rows);
    }

    function FloatSubagentMenuItem(props) {
      if (!props.tab || props.tab.kind !== 'subagentchat') return null;
      const t = makeT(props.t);
      const openFloat = function () {
        const sb = getPluginService('sidebarRight');
        try {
          if (sb && typeof sb.openResource === 'function' && props.tab.contentId) {
            sb.openResource(props.tab.contentId, { kind: 'subagentchat', destination: 'sidebar' });
            floatChatWithRect(sb, props.tab.contentId, props.tab.id);
          } else if (sb && typeof sb.float === 'function') {
            sb.float(props.tab.id, defaultFloatRect());
          }
        } catch (e) { console.error('[agent-workbench] float subagent failed:', e); }
        if (typeof props.dismiss === 'function') props.dismiss();
      };
      return h('button', { type: 'button', role: 'menuitem', className: 'dawTabMenuItem', onClick: openFloat }, t('menu.float'));
    }

    /**
     * subagent 浮窗任意边框缩放。宿主 dockkit 只给右下角一个隐形缩放角；
     * 公开 API 也没有 resizeFloat（float(tabId, rect) 对已浮窗标签无效）。
     * 这里挂一层 6px 边框热区（四边+四角）：拖动时只写面板的矩形变量做实时预览
     * （`.float` 的静态布局由这些变量驱动，不写模型），松手时通过
     * dock(paneId) → float(tabId, rect) 提交——tabId、内容与滚动位置都保留。
     */
    const FLOAT_RESIZE_MIN = { width: 220, height: 140 };

    function floatResizeRect(start, mode, dx, dy) {
      const right = start.x + start.width;
      const bottom = start.y + start.height;
      let width = start.width;
      let height = start.height;
      if (mode.indexOf('e') >= 0) width = start.width + dx;
      if (mode.indexOf('w') >= 0) width = start.width - dx;
      if (mode.indexOf('s') >= 0) height = start.height + dy;
      if (mode.indexOf('n') >= 0) height = start.height - dy;
      // 西/北方向固定右/下边缘：宽度先夹到不越左/上边界，再回推 x/y。
      width = Math.max(FLOAT_RESIZE_MIN.width, Math.min(width, right - 8));
      height = Math.max(FLOAT_RESIZE_MIN.height, Math.min(height, bottom - 24));
      let x = mode.indexOf('w') >= 0 ? right - width : start.x;
      let y = mode.indexOf('n') >= 0 ? bottom - height : start.y;
      // 东/南方向固定左/上边缘：宽度夹到不越右/下视口边界。
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      width = Math.min(width, vw - 8 - x);
      height = Math.min(height, vh - 8 - y);
      x = Math.max(8, Math.min(x, vw - width - 8));
      y = Math.max(24, Math.min(y, vh - height - 8));
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    }

    function writeFloatRectVars(paneEl, rect) {
      paneEl.style.setProperty('--dsh-dockkit-float-x', rect.x + 'px');
      paneEl.style.setProperty('--dsh-dockkit-float-y', rect.y + 'px');
      paneEl.style.setProperty('--dsh-dockkit-float-width', rect.width + 'px');
      paneEl.style.setProperty('--dsh-dockkit-float-height', rect.height + 'px');
    }

    function tabIdOfChildSession(sb, childId) {
      if (!sb || !sb.openTabs || typeof sb.openTabs.getSnapshot !== 'function') return undefined;
      const prefix = 'dsh-resource://subagentchat/session/' + encodeURIComponent(childId);
      try {
        const entry = sb.openTabs.getSnapshot().find(function (item) {
          return item && item.kind === 'subagentchat' && typeof item.contentId === 'string' &&
            (item.contentId === prefix || item.contentId.indexOf(prefix + '?') === 0);
        });
        return entry && entry.tabId;
      } catch (e) { return undefined; }
    }

    const FLOAT_EDGES = [
      { key: 'n', cursor: 'ns-resize' },
      { key: 's', cursor: 'ns-resize' },
      { key: 'w', cursor: 'ew-resize' },
      { key: 'e', cursor: 'ew-resize' },
      { key: 'nw', cursor: 'nwse-resize' },
      { key: 'ne', cursor: 'nesw-resize' },
      { key: 'sw', cursor: 'nesw-resize' },
      { key: 'se', cursor: 'nwse-resize' },
    ];

    function floatEdgeBoxes(rect) {
      const edge = 6;
      const corner = 14;
      const right = rect.x + rect.width;
      const bottom = rect.y + rect.height;
      return {
        n: { left: rect.x + corner, top: rect.y - 3, width: Math.max(0, rect.width - corner * 2), height: edge },
        s: { left: rect.x + corner, top: bottom - 3, width: Math.max(0, rect.width - corner * 2), height: edge },
        w: { left: rect.x - 3, top: rect.y + corner, width: edge, height: Math.max(0, rect.height - corner * 2) },
        e: { left: right - 3, top: rect.y + corner, width: edge, height: Math.max(0, rect.height - corner * 2) },
        nw: { left: rect.x - 3, top: rect.y - 3, width: corner, height: corner },
        ne: { left: right - corner + 3, top: rect.y - 3, width: corner, height: corner },
        sw: { left: rect.x - 3, top: bottom - corner + 3, width: corner, height: corner },
        se: { left: right - corner + 3, top: bottom - corner + 3, width: corner, height: corner },
      };
    }

    function installFloatResize() {
      if (typeof document === 'undefined' || !document.body) return undefined;
      const overlay = document.createElement('div');
      overlay.className = 'dawFloatResizeLayer';
      overlay.setAttribute('aria-hidden', 'true');
      document.body.appendChild(overlay);
      const tracked = new Map(); // paneEl -> Map<edgeKey, handleEl>
      let drag = null;
      let timer = null;

      const subagentFloatPanes = function () {
        return Array.prototype.slice.call(document.querySelectorAll('[data-dockkit-float]')).filter(function (paneEl) {
          return paneEl.querySelector('[data-sidebar-chat]') !== null;
        });
      };
      const positionHandles = function (paneEl, handleSet) {
        const rect = paneEl.getBoundingClientRect();
        const boxes = floatEdgeBoxes(rect);
        FLOAT_EDGES.forEach(function (part) {
          const el = handleSet.get(part.key);
          const box = boxes[part.key];
          el.style.left = box.left + 'px';
          el.style.top = box.top + 'px';
          el.style.width = box.width + 'px';
          el.style.height = box.height + 'px';
        });
      };
      const syncPanels = function () {
        if (drag !== null) return;
        const panes = subagentFloatPanes();
        tracked.forEach(function (handleSet, paneEl) {
          if (panes.indexOf(paneEl) < 0) {
            handleSet.forEach(function (el) { el.remove(); });
            tracked.delete(paneEl);
          }
        });
        panes.forEach(function (paneEl) {
          let handleSet = tracked.get(paneEl);
          if (handleSet === undefined) {
            handleSet = new Map();
            FLOAT_EDGES.forEach(function (part) {
              const el = document.createElement('div');
              el.className = 'dawFloatResizeHandle';
              el.dataset.edge = part.key;
              el.style.cursor = part.cursor;
              el.addEventListener('pointerdown', function (event) { startDrag(event, paneEl, part.key); });
              overlay.appendChild(el);
              handleSet.set(part.key, el);
            });
            tracked.set(paneEl, handleSet);
          }
          positionHandles(paneEl, handleSet);
        });
      };
      const startDrag = function (event, paneEl, mode) {
        if (event.button !== undefined && event.button !== 0) return;
        // currentTarget 只在按下事件的派发期有效，move/up 闭包里必须引用捕获的元素。
        const target = event.currentTarget;
        const rect = paneEl.getBoundingClientRect();
        drag = { paneEl: paneEl, mode: mode, startX: event.clientX, startY: event.clientY, start: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }, pointerId: event.pointerId };
        target.setPointerCapture(event.pointerId);
        document.body.style.cursor = target.style.cursor;
        const handleSet = tracked.get(paneEl);
        const move = function (moveEvent) {
          if (drag === null || moveEvent.pointerId !== drag.pointerId) return;
          const next = floatResizeRect(drag.start, drag.mode, moveEvent.clientX - drag.startX, moveEvent.clientY - drag.startY);
          drag.next = next;
          writeFloatRectVars(paneEl, next);
          if (handleSet) positionHandles(paneEl, handleSet);
        };
        const up = function (upEvent) {
          if (drag === null || upEvent.pointerId !== drag.pointerId) return;
          const next = drag.next;
          const done = drag;
          drag = null;
          document.body.style.cursor = '';
          if (typeof target.hasPointerCapture === 'function' && target.hasPointerCapture(upEvent.pointerId)) {
            target.releasePointerCapture(upEvent.pointerId);
          }
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', up);
          if (next) commitResize(done.paneEl, next);
          syncPanels();
        };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
        event.preventDefault();
      };
      /** 松手提交：浮窗标签回驻靠泊再以新矩形浮出；之前收起的侧栏恢复原状。 */
      const commitResize = function (paneEl, rect) {
        const sb = getPluginService('sidebarRight');
        if (!sb) return;
        const paneId = paneEl.getAttribute('data-dockkit-float');
        const childEl = paneEl.querySelector('[data-conversation-session]');
        const childId = childEl ? childEl.getAttribute('data-conversation-session') : undefined;
        const tabId = childId === undefined ? undefined : tabIdOfChildSession(sb, childId);
        try {
          const wasExpanded = typeof sb.isExpanded === 'function' ? sb.isExpanded() : true;
          if (paneId && typeof sb.dock === 'function') sb.dock(paneId);
          if (tabId && typeof sb.float === 'function') sb.float(tabId, rect);
          if (!wasExpanded && typeof sb.isExpanded === 'function' && sb.isExpanded() && typeof sb.toggleExpanded === 'function') {
            sb.toggleExpanded();
          }
        } catch (e) { console.error('[agent-workbench] float resize commit failed:', e); }
      };
      timer = (typeof setInterval === 'function' ? setInterval(syncPanels, 150) : null);
      syncPanels();
      return function () {
        if (timer !== null) clearInterval(timer);
        drag = null;
        tracked.forEach(function (handleSet) { handleSet.forEach(function (el) { el.remove(); }); });
        tracked.clear();
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      };
    }

    /**
     * 渲染错误边界：任何渲染期异常显示可恢复提示，而不是让整个注册失活、整页白屏。
     * 类组件是 React 唯一受支持的错误边界形态。
     */
    class ErrorBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error: error }; }
      componentDidCatch(error, info) { console.error('[agent-workbench] render failed:', error, info && info.componentStack); }
      render() {
        if (this.state.error) {
          return h('div', { className: 'dspError', role: 'alert' },
            h('span', null, localeT('error.render')),
            h('button', { type: 'button', className: 'dspLinkButton', onClick: () => { this.setState({ error: null }); } }, localeT('panel.refresh')),
          );
        }
        return this.props.children;
      }
    }

    /**
     * 请求停止一个运行中的子智能体。
     * 客户端 remote 代理返回 `RemoteResult`（`{ok:true,value}` / `{ok:false,error}`），
     * 业务失败不会抛错，所以必须自己检查 `ok`，否则会把拒绝当成成功。
     * @returns `{ ok, message }`，供调用方显示失败原因。
     */
    function requestStop(childSessionId) {
      const subagents = remoteSubagents();
      if (subagents === undefined) {
        console.error('[agent-workbench] interruptByUser unavailable; cannot stop the subagent');
        return Promise.resolve({ ok: false, message: 'interruptByUser unavailable' });
      }
      return Promise.resolve()
        .then(function () { return subagents.interruptByUser(childSessionId); })
        .then(function (result) {
          if (result && result.ok === false) {
            const message = result.error && result.error.message ? result.error.message : 'interrupt refused';
            console.error('[agent-workbench] interruptByUser refused:', message);
            return { ok: false, message: message };
          }
          return { ok: true };
        })
        .catch(function (e) {
          console.error('[agent-workbench] interruptByUser failed:', e);
          return { ok: false, message: (e && e.message) || 'interrupt failed' };
        });
    }

    /* ------------------------------------------------------------------ */
    /* 图标                                                                */
    /* ------------------------------------------------------------------ */

    const STROKE = {
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
      strokeLinecap: 'round', strokeLinejoin: 'round',
    };

    function svgWrap(size, children) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24',
        'aria-hidden': true, style: { flex: 'none', display: 'block' },
      }, children);
    }

    /**
     * 面板图标：与 bundle 自己的 icon.svg 同构（父节点 + 两个子节点 + 连线），
     * 这样「+」引导页里的卡片和插件列表里的图标是同一个视觉。
     */
    function PanelIcon(props) {
      const size = props && props.size ? props.size : 14;
      return svgWrap(size, [
        h('rect', {
          key: 'a', x: 8.7, y: 3.4, width: 6.6, height: 5, rx: 1.6,
          fill: 'currentColor', stroke: 'none',
        }),
        h('path', Object.assign({ key: 'b', d: 'M12 8.4V12M6.4 12h11.2M6.4 12v3M17.6 12v3' }, STROKE, { strokeWidth: 1.5 })),
        h('rect', {
          key: 'c', x: 3.7, y: 15, width: 5.4, height: 4.4, rx: 1.4,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        }),
        h('rect', {
          key: 'd', x: 14.9, y: 15, width: 5.4, height: 4.4, rx: 1.4,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        }),
      ]);
    }

    function ChevronIcon(props) {
      const size = props.size || 12;
      return svgWrap(size, [
        h('path', Object.assign({ key: 'p', d: 'm9 18 6-6-6-6', strokeWidth: 2 }, STROKE)),
      ]);
    }

    function RefreshIcon(props) {
      const size = props.size || 12;
      return svgWrap(size, [
        h('path', Object.assign({ key: 'a', d: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8' }, STROKE)),
        h('path', Object.assign({ key: 'b', d: 'M21 3v5h-5' }, STROKE)),
      ]);
    }

    function ArrowUpRightIcon(props) {
      const size = props.size || 13;
      return svgWrap(size, [
        h('path', Object.assign({ key: 'a', d: 'M7 17 17 7', strokeWidth: 1.8 }, STROKE)),
        h('path', Object.assign({ key: 'b', d: 'M8 7h9v9', strokeWidth: 1.8 }, STROKE)),
      ]);
    }

    function TrashIcon(props) {
      const size = props.size || 12;
      return svgWrap(size, [
        h('path', Object.assign({ key: 'a', d: 'M3 6h18' }, STROKE)),
        h('path', Object.assign({ key: 'b', d: 'M8 6V4h8v2' }, STROKE)),
        h('path', Object.assign({ key: 'c', d: 'M6 6l1 14h10l1-14' }, STROKE)),
      ]);
    }

    function PinIcon(props) {
      const size = props.size || 12;
      return svgWrap(size, [
        h('path', Object.assign({ key: 'a', d: 'M9 3h6l1 7 3 3H5l3-3 1-7z' }, STROKE)),
        h('path', Object.assign({ key: 'b', d: 'M12 13v8' }, STROKE)),
      ]);
    }

    function StopIcon(props) {
      const size = props.size || 11;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      }, h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor' }));
    }

    /**
     * 运行中的指示：与主 UI 一致 —— 一个**描边 SVG 弧线**按 `1s linear` 旋转
     * （官方用的是 IconLoadingOutlineRegular + 同名 spin keyframes）。
     * 早前版本的 CSS 边框圆环在 10px 直径上边框占 40%，看起来又粗又歪。
     */
    function SpinArc(props) {
      const size = props && props.size ? props.size : 12;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true,
        className: 'dspSpin',
        style: { flex: 'none', display: 'block' },
      }, h('circle', {
        cx: 12, cy: 12, r: 9,
        fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.2, strokeLinecap: 'round',
        // 留出约 1/5 的缺口，旋转时才看得出在转
        strokeDasharray: '42 15',
      }));
    }

    /** 状态符号：运行中=旋转弧线，成功=绿，异常结束=红，未运行=空心灰。 */
    function StatusGlyph(props) {
      const state = props.state;
      if (state === 'running') return h(SpinArc, { size: 12 });
      if (state === 'completed') return h('span', { className: 'dspDot', 'data-state': 'completed', 'aria-hidden': true });
      if (state === 'failed') return h('span', { className: 'dspDot', 'data-state': 'failed', 'aria-hidden': true });
      return h('span', { className: 'dspDot', 'data-state': 'idle', 'aria-hidden': true });
    }

    /* ------------------------------------------------------------------ */
    /* 样式                                                                */
    /* ------------------------------------------------------------------ */

    const CSS = [
      // 原 Session panel 保留挂载和开关，只静态化活动岛、流光与过渡。
      '[data-session-panel-toggle]{--motion:0s!important;}',
      '[data-session-panel-toggle]>[class*="_part"]{display:none!important;}',
      '[data-session-panel-toggle]>[class*="_glyph"]{grid-template-columns:1fr!important;}',
      '[data-session-panel-toggle]>[class*="_glyph"]>*{padding-inline:6px!important;opacity:1!important;visibility:visible!important;}',
      '[data-session-panel-toggle]>[class*="_glow"]{display:none!important;}',

      '.dawHeaderActionWrap{position:relative;display:inline-flex;flex:0 1 auto;min-width:32px;max-width:min(320px,40vw);border-radius:var(--dsw-radius-sm,8px);}',
      '.dawHeaderAction{display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:1 1 auto;box-sizing:border-box;min-width:32px;max-width:min(320px,40vw);height:28px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;transition:max-width 400ms cubic-bezier(0.2,0,0,1),color 120ms ease,background 120ms ease;}',
      '.dawHeaderAction[data-active="false"]{max-width:160px;}',
      '.dawHeaderAction[data-active="true"]{color:var(--dsw-alias-brand-primary);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2);}',
      '.dawHeaderAction:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}',
      '@media(hover:hover){.dawHeaderAction:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-label-primary);}}',
      '.dawHeaderDefault,.dawHeaderIsland,.dawHeaderPart{display:inline-flex;align-items:center;min-width:0;transition:opacity 400ms cubic-bezier(0.2,0,0,1);}',
      '@starting-style{.dawHeaderDefault,.dawHeaderIsland{opacity:0;}}',
      '.dawHeaderDefault{gap:5px;}',
      '.dawHeaderIsland{gap:6px;}',
      '.dawHeaderPart{gap:4px;font-size:13px;}',
      '.dawHeaderPart+.dawHeaderPart{padding-inline-start:6px;border-inline-start:1px solid var(--dsw-alias-border-l1);}',
      '.dawHeaderPartBadge{display:inline-grid;place-items:center;flex:none;width:18px;height:18px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;line-height:1;}',
      '.dawHeaderIslandTitle{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dawHeaderText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dawHeaderCount{display:inline-block;min-width:1ch;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;animation:dawHeaderCount .52s cubic-bezier(.3,1.6,.5,1);}',
      '@keyframes dawHeaderCount{from{scale:1.25;}}',
      '.dawHeaderActionWrap[data-active="true"]::after{content:"";position:absolute;inset:0;box-sizing:border-box;border-radius:inherit;padding:1px;background:linear-gradient(110deg,transparent 35%,var(--dsw-alias-brand-primary) 50%,transparent 65%);background-size:250% 100%;-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;opacity:.4;pointer-events:none;animation:dawHeaderGlow 4s linear infinite;}',
      '@keyframes dawHeaderGlow{from{background-position:100% 0;}to{background-position:-150% 0;}}',
      '@media(prefers-reduced-motion:reduce){.dawHeaderAction,.dawHeaderDefault,.dawHeaderIsland{transition:none;}.dawHeaderActionWrap[data-active="true"]::after,.dawHeaderCount{animation:none;}}',

      '.dawGraphWrap{position:relative;display:flex;flex-direction:column;gap:4px;}',
      '.dawGraph{position:relative;min-height:44px;padding-left:16px;}',
      '.dawGraphEdges{position:absolute;inset:0;pointer-events:none;overflow:visible;}',
      '.dawGraphEdge{stroke:var(--dsw-alias-border-l2);stroke-width:1.2;}',
      '.dawGraphEdge[data-state="running"]{stroke:var(--dsw-alias-brand-primary);}',
      '.dawGraphEdge[data-state="completed"]{stroke:var(--dsw-alias-state-success-primary);}',
      '.dawGraphEdge[data-state="failed"]{stroke:var(--dsw-alias-state-error-primary);}',
      '.dawGraphEdge[data-lifted="true"]{stroke-dasharray:4 3;}',
      '.dawGraphNode{position:absolute;display:flex;align-items:stretch;gap:2px;}',
      '.dawGraphNodeButton{display:flex;align-items:center;gap:5px;flex:1 1 auto;box-sizing:border-box;min-width:0;height:100%;padding:5px 7px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer;transition:background 120ms ease,color 120ms ease,border-color 120ms ease;}',
      '@media(hover:hover){.dawGraphNodeButton:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}}',
      '.dawGraphNodeButton:focus-visible{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}',
      '.dawGraphNodeButton[data-state="failed"]{border-color:var(--dsw-alias-state-error-primary);}',
      '.dawGraphNodeButton[data-flash="true"]{animation:dawGraphFlash 2.4s linear infinite;}',
      '@keyframes dawGraphFlash{0%,100%{box-shadow:0 0 0 1px var(--dsw-alias-state-success-primary);}50%{box-shadow:0 0 0 2px var(--dsw-alias-brand-primary);}}',
      '.dawGraphNodeButton[data-lifted="true"],.dawGraphNodeButton[aria-disabled="true"]{border-style:dashed;}',
      '.dawGraphNodeButton[aria-disabled="true"]{cursor:default;opacity:.7;}',
      '.dawGraphLabel{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);}',
      '.dawGraphId{flex:none;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:10px;font-variant-numeric:tabular-nums;}',
      '.dawGraphCount{flex:none;color:var(--dsw-alias-brand-primary);font-size:10px;font-weight:600;}',
      '.dawGraphDisclosure{position:absolute;left:-13px;top:3px;display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));cursor:pointer;}',
      '.dawGraphDisclosure:focus-visible{color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}',
      '.dawGraphDisclosure svg{transition:transform 120ms ease;}',
      '.dawGraphNode:has(.dawGraphDisclosure[aria-expanded="false"]) .dawGraphDisclosure svg{transform:rotate(-90deg);}',
      '.dawPopover{position:fixed;z-index:1000;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;max-width:calc(100vw - 16px);max-height:320px;overflow:auto;overscroll-behavior:contain;pointer-events:auto;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));box-shadow:var(--dsw-alias-elevation-3,0 8px 24px rgba(0,0,0,.14));color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;}',
      '.dawPopoverHead{position:sticky;top:0;z-index:1;display:flex;align-items:flex-start;gap:8px;background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));}',
      '.dawPopoverTitle{flex:1 1 auto;min-width:0;font-weight:600;overflow-wrap:anywhere;}',
      '.dawPopover[data-pinned="true"] .dawPopoverTitle{cursor:grab;touch-action:none;user-select:none;}',
      '.dawPopoverState{display:flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary);}',
      '.dawPopoverFields{display:flex;flex-direction:column;gap:4px;}',
      '.dawPopoverRow{display:grid;grid-template-columns:minmax(72px,auto) minmax(0,1fr);gap:8px;}',
      '.dawPopoverKey{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.dawPopoverValue{min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);}',
      '.dawTokenBreakdown{display:grid;grid-template-columns:1fr 1fr;gap:3px 8px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;}',
      '.dawPopoverActions{display:flex;gap:6px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l1);}',
      '.dawTabMenuItem{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;min-height:var(--dsh-menu-row-height,32px);padding:6px 8px;border:0;border-radius:var(--dsw-radius-md,12px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;}',
      '.dawTabMenuItem:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));outline:none;}',
      '@media(hover:hover){.dawTabMenuItem:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));}}',
      '.dawNodeMenu{position:fixed;z-index:1100;display:flex;flex-direction:column;gap:1px;box-sizing:border-box;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));box-shadow:var(--dsw-alias-elevation-3,0 8px 24px rgba(0,0,0,.14));}',

      // 浮动窗口右下角缩放角：宿主样式默认完全隐形，只有悬停面板或按下才显示，
      // 用户根本发现不了可以拖边框调整大小。这里常亮提示并放大热区。
      '[data-dockkit-float-resize]{width:28px;height:28px;}',
      '[data-dockkit-float-resize]::after{opacity:.55;right:6px;bottom:6px;width:11px;height:11px;transition:opacity 120ms ease-out,border-color 120ms ease-out;}',
      '@media(hover:hover){[data-dockkit-float-resize]:hover::after{opacity:1;}}',
      // subagent 对话窗口（右侧栏或独立浮窗）隐藏输入区下方的统计栏。
      '[data-sidebar-chat] [data-composer-dock]{display:none;}',
      // 任意边框缩放热区：压在浮窗层（宿主浮窗位于 10~20 层级）之上、浮窗悬浮层之下。
      '.dawFloatResizeLayer{position:fixed;inset:0;z-index:39;pointer-events:none;}',
      '.dawFloatResizeHandle{position:fixed;z-index:39;pointer-events:auto;background:transparent;touch-action:none;user-select:none;}',
      '.dawTabMenuItem:disabled{opacity:.45;cursor:default;}',
      // 固定后的图钉：填充为实心，一眼可辨。
      '.dawPopoverPin[data-pinned="true"]{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));}',
      '.dawPopoverPin[data-pinned="true"] svg,.dawPopoverPin[data-pinned="true"] svg *{fill:currentColor;stroke:none;}',
      '@media(prefers-reduced-motion:reduce){.dawGraphNodeButton,.dawGraphNodeButton[data-flash="true"],.dawGraphDisclosure svg{transition:none;animation:none;}}',

      '.dawSplit{display:flex;flex-direction:column;height:100%;min-height:0;}',
      '.dawSplitTop{display:flex;flex-direction:column;min-height:120px;max-height:60%;overflow:auto;scrollbar-gutter:stable;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.dawSplitTop[data-empty="true"]{min-height:36px;max-height:36px;}',
      '.dawSplitBottom{display:flex;flex-direction:column;flex:1 1 auto;min-height:120px;overflow:auto;scrollbar-gutter:stable;}',
      '.dawSplit[data-compact="true"]{overflow:auto;}',
      '.dawSplit[data-compact="true"]>.dawSplitTop{height:auto!important;max-height:none;}',
      '.dawSplit[data-compact="true"]>.dawSplitBottom{height:auto;}',
      '.dawSplitDivider{position:relative;display:grid;place-items:center;flex:none;height:12px;cursor:row-resize;touch-action:none;user-select:none;outline:none;}',
      '.dawSplitDivider::before{content:"";position:absolute;inset:-6px 0;}',
      '.dawSplitDivider[hidden]{display:none;}',
      '.dawSplitDivider>span{display:block;width:48px;height:2px;border-radius:2px;background:var(--dsw-alias-border-l2);}',
      '.dawSplitDivider:focus-visible>span{background:var(--dsw-alias-brand-primary);box-shadow:0 0 0 3px var(--dsw-alias-brand-primary);}',
      '.dawJobsPanel{display:flex;flex-direction:column;min-height:0;}',
      '.dawJobsHeader{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;box-sizing:border-box;flex:none;min-height:36px;padding:6px 8px 6px 12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);line-height:24px;}',
      '.dawJobsLead{display:inline-flex;align-items:center;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.dawSplitBottom>.dspHead{position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);}',
      '.dawJobsTitle{font-size:12px;font-weight:600;line-height:24px;}',
      '.dawJobsCount{margin-left:auto;font-size:11px;line-height:24px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-variant-numeric:tabular-nums;}',
      '.dawJobsList{display:flex;flex-direction:column;gap:4px;padding:0 6px 6px;container-type:inline-size;}',
      '.dawJobsHistory{display:flex;flex-direction:column;gap:4px;}',
      '.dawJobsHistoryTitle{display:flex;align-items:center;gap:6px;padding:2px 4px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:10px;line-height:15px;}',
      '.dawJobsHistoryToggle{margin-left:auto;}',
      '.dawJobRow{display:flex;flex-direction:column;align-items:stretch;gap:0;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);box-shadow:0 1px 2px rgba(0,0,0,.04);transition:background 120ms ease,border-color 120ms ease,box-shadow 120ms ease;}',
      '.dawJobRow[data-status="failed"]{border-color:var(--dsw-alias-state-error-primary);}',
      '.dawJobRow[data-historical="true"]{opacity:.88;}',
      '@media(hover:hover){.dawJobRow:hover{background:var(--dsw-alias-bg-layer-2);}}',
      '.dawJobRow:has(.dawJobMain[aria-expanded="true"]){background:var(--dsw-alias-bg-layer-2);}',
      '.dawJobRowHead{display:flex;align-items:center;gap:2px;min-width:0;min-height:32px;}',
      '.dawJobMain{display:grid;grid-template-columns:14px minmax(0,1fr) minmax(0,auto) auto;align-items:center;gap:6px;flex:1 1 auto;min-width:0;min-height:32px;padding:4px 6px;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer;}',
      '.dawJobLineMain{display:contents;}',
      '.dawJobStatusGlyph{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:18px;}',
      '.dawJobLineMeta{display:flex;align-items:center;gap:6px;flex:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}',
      '.dawJobLineMeta>span+span::before{content:"·";margin-right:6px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.dawJobMain:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px;border-radius:var(--dsw-radius-sm,8px);}',
      '.dawJobLabel{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:12px;font-weight:500;line-height:18px;}',
      '.dawJobStatus{max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;}',
      '.dawJobTime,.dawJobStarted,.dawJobBytes{flex:none;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:10px;line-height:15px;font-variant-numeric:tabular-nums;white-space:nowrap;}',
      '.dawJobTime{justify-self:end;}',
      '.dawJobStarted{max-width:72px;overflow:hidden;text-overflow:ellipsis;}',
      '.dawJobStop{display:inline-flex;align-items:center;justify-content:center;flex:none;align-self:center;width:24px;height:24px;margin-right:4px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;opacity:.65;}',
      '@media(hover:hover){.dawJobStop:hover{color:var(--dsw-alias-state-error-primary);opacity:1;}}',
      '.dawJobStop:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px;opacity:1;}',
      '.dawJobStop:disabled{opacity:.45;cursor:default;}',
      '.dawJobOutput{margin:2px 8px 6px 26px;padding:0;}',
      '.dawJobOutputTools{display:flex;align-items:center;justify-content:space-between;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;line-height:16px;}',
      '.dawJobPre{box-sizing:border-box;max-height:160px;overflow:auto;margin:4px 0 0;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:11px/16px var(--dsw-font-mono,monospace);white-space:pre-wrap;overflow-wrap:anywhere;}',
      '.dawJobNotice,.dawJobError{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.dawJobError{color:var(--dsw-alias-state-error-primary);}',
      '@container(max-width:420px){.dawJobMain{display:grid;grid-template-columns:14px minmax(0,1fr) auto;grid-template-rows:auto auto;gap:2px 6px;}.dawJobLabel{grid-column:2;grid-row:1;}.dawJobTime{grid-column:3;grid-row:1;}.dawJobLineMeta{grid-column:2 / 4;grid-row:2;overflow:hidden;}.dawJobStatus{max-width:none;}}',
      '@media(prefers-reduced-motion:reduce){.dawSplitDivider,.dawJobRow{transition:none;}}',

      '.dspRoot{display:flex;flex-direction:column;box-sizing:border-box;height:100%;min-height:0;min-width:0;}',
      '.dspHead{display:flex;align-items:center;gap:7px;flex:none;min-width:0;padding:6px 8px 6px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.dspLead{display:grid;place-items:center;flex:none;width:14px;height:24px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.dspTitle{flex:none;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:24px;}',
      '.dspProgress{flex:0 1 auto;min-width:0;margin-inline-start:4px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:12px;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums;}',
      '.dspSpring{flex:1 1 auto;min-width:0;}',
      '.dspIconButton{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));cursor:pointer;transition:color 120ms ease,background 120ms ease;}',
      '.dspIconButton:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:1px;}',
      '.dspIconButton:disabled{cursor:default;opacity:.5;}',
      '@media(hover:hover){.dspIconButton:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-label-primary);}}',
      '.dspIconButton[data-busy="true"] svg{animation:dspSpin .9s linear infinite;}',

      '.dspHiddenBar{display:flex;align-items:center;gap:6px;flex:none;padding:4px 10px 4px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;line-height:16px;}',
      '.dspHiddenText{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dspLinkButton{flex:none;padding:2px 6px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;line-height:16px;cursor:pointer;}',
      '@media(hover:hover){.dspLinkButton:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));}}',
      '.dspLinkButton:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:1px;}',

      '.dspBody{flex:1 1 auto;min-height:0;overflow:auto;padding:4px 6px 8px;}',
      '.dspNotice{padding:8px 10px 8px 12px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;line-height:16px;}',
      '.dspError{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;}',
      '.dspRetry{display:inline-flex;align-items:center;gap:3px;flex:none;padding:3px 5px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:inherit;font-size:11px;cursor:pointer;}',
      '@media(hover:hover){.dspRetry:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));}}',
      '.dspRowError{display:flex;align-items:center;gap:6px;padding:2px 10px 6px 37px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;line-height:16px;}',
      '.dspActionError{border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.dspActionErrorText{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;}',

      '.dspNode{position:relative;min-width:0;}',
      // 每张卡片：浅底 + 描边 + 轻微投影，卡片之间留足间距，便于一眼区分。
      '.dspCard{position:relative;display:flex;flex-direction:column;box-sizing:border-box;width:100%;margin:0;padding:7px 8px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);box-shadow:0 1px 2px rgba(0,0,0,0.04);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:17px;text-align:left;cursor:pointer;transition:background 120ms ease,border-color 120ms ease,box-shadow 120ms ease;}',
      '.dspCard:focus-visible{border-color:var(--dsw-alias-border-l2);outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:-2px;}',
      '@media(hover:hover){.dspCard:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2);box-shadow:0 2px 6px rgba(0,0,0,0.07);}}',
      '.dspCard[aria-disabled="true"]{cursor:default;color:var(--dsw-alias-label-secondary);}',
      '@media(hover:hover){.dspCard[aria-disabled="true"]:hover{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l2);box-shadow:0 1px 2px rgba(0,0,0,0.04);}}',
      '.dspCardHead{display:flex;align-items:flex-start;gap:7px;min-width:0;}',
      '.dspCardTitle{display:flex;flex:1;flex-direction:column;min-width:0;}',
      '.dspSubLine{display:flex;align-items:baseline;gap:6px;min-width:0;}',
      '.dspId{flex:none;opacity:.55;font-variant-numeric:tabular-nums;letter-spacing:.02em;}',
      // 最近三行：每行一条消息，单行省略，不再折行撑高卡片。
      '.dspCardLines{display:flex;flex-direction:column;gap:1px;margin:4px 0 0 21px;min-width:0;}',
      '.dspLine{display:flex;gap:5px;min-width:0;font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.dspLine[data-tone="muted"]{opacity:.75;}',
      '.dspLine[data-role="user"] .dspLineRole{color:var(--dsw-alias-label-secondary);}',
      '.dspLineRole{flex:none;opacity:.85;}',
      '.dspLineText{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',

      '.dspDisclosure{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:17px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));cursor:pointer;position:relative;}',
      '.dspDisclosure::after{content:"";position:absolute;top:-4px;bottom:-4px;left:-7px;width:28px;}',
      '.dspDisclosure svg{width:12px;height:12px;transition:transform 120ms ease;}',
      '.dspDisclosure:focus-visible{color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:1px;}',
      '@media(hover:hover){.dspDisclosure:hover{color:var(--dsw-alias-label-primary);}}',
      '.dspNode[data-open="true"]>.dspCard>.dspCardHead>.dspDisclosure svg{transform:rotate(90deg);}',
      '.dspDisclosureSpace{flex:none;width:14px;height:17px;}',

      // 身份标记：每个子智能体一个首字徽标，避免多张卡片彼此看混。
      '.dspAvatar{display:grid;place-items:center;flex:none;width:20px;height:20px;margin-top:1px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:11px;font-weight:600;line-height:1;}',
      '.dspAvatar[data-tone="external"]{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));border-style:dashed;}',
      '.dspTitleLine{display:flex;align-items:center;gap:5px;min-width:0;}',

      // 供应商 / 模型（上下两行，位于 token 之前）与 token / 耗时并排。
      '.dspMetrics{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:8px;flex:none;margin-left:8px;max-width:64%;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:10px;line-height:15px;text-align:right;font-variant-numeric:tabular-nums;}',
      '.dspMetricPair{display:flex;flex-direction:column;min-width:0;}',
      '.dspMetricRow{display:flex;justify-content:flex-end;gap:3px;min-width:0;}',
      '.dspMetricLabel{flex:none;opacity:.7;}',
      '.dspMetricValue{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dspMetricValues{display:flex;flex-direction:column;white-space:nowrap;}',

      '.dspActivity{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:17px;}',
      '.dspDot{width:8px;height:8px;border-radius:50%;box-sizing:border-box;}',
      '.dspDot[data-state="completed"]{background:var(--dsw-alias-state-success-primary);}',
      '.dspDot[data-state="failed"]{background:var(--dsw-alias-state-error-primary);}',
      '.dspDot[data-state="idle"]{border:1.5px solid var(--dsw-alias-state-idle-primary);opacity:.9;}',
      // 与主 UI 一致：描边弧线整体旋转，1s 线性循环。
      '.dspSpin{animation:dspSpin 1s linear infinite;transform-origin:50% 50%;}',
      '@keyframes dspSpin{to{transform:rotate(360deg);}}',

      '.dspTree{display:flex;flex-direction:column;gap:9px;}',
      // 被上提的卡片（原来在已清除的父级之下）用虚线左边框提示它换了一层。
      '.dspNode[data-lifted="true"]>.dspCard{border-left-style:dashed;border-left-width:2px;border-left-color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      // 刚完成的卡片：一圈旋转的彩色渐变环。用 @property 注册角度变量，
      // 由一张 repeating-conic-gradient + mask 只留边框部分，纯 CSS 完成，
      // 命中 GPU 的渐变缓存；不新增 DOM 节点、不碰 JS 计时器。
      '@property --dsp-rotate{syntax:"<angle>";inherits:false;initial-value:0deg;}',
      '.dspNode[data-flash="true"]>.dspCard{position:relative;border-color:transparent;}',
      '.dspNode[data-flash="true"]>.dspCard::after{content:"";position:absolute;inset:-2px;border-radius:calc(var(--dsw-radius-md,12px) + 2px);padding:2px;background:repeating-conic-gradient(from var(--dsp-rotate),#34c759 0deg,#0a84ff 90deg,#bf5af2 180deg,#ff9f0a 270deg,#34c759 360deg);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;animation:dspRing 2.4s linear infinite;pointer-events:none;}',
      '@keyframes dspRing{to{--dsp-rotate:360deg;}}',
      '.dspLabel{color:inherit;flex:1 1 auto;min-width:0;font-size:13px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dspNode[data-current="true"] .dspLabel{font-weight:500;}',
      '.dspSecondary{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dspNode[data-state="failed"] .dspSecondary{color:var(--dsw-alias-state-error-primary);}',

      '.dspAsideButton{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:24px;margin:2px 0;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));cursor:pointer;transition:color 120ms ease,background 120ms ease;}',
      '.dspAsideButton:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-label-primary);outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:1px;}',
      '@media(hover:hover){.dspAsideButton:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-label-primary);}}',

      '.dspRowClear{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;margin:2px 0 2px 0;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));opacity:.75;cursor:pointer;transition:color 120ms ease,background 120ms ease,opacity 120ms ease;}',
      '@media(hover:hover){.dspRowClear:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-state-error-primary);opacity:1;}}',
      '.dspRowClear:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.12));color:var(--dsw-alias-state-error-primary);opacity:1;outline:2px solid var(--dsw-alias-state-error-primary);outline-offset:1px;}',
      '@media(hover:hover){.dspNode:hover .dspRowClear{opacity:1;}}',
      // 门控态：运行中的卡片不提供清除，占位按钮保持布局但不可点、不可聚焦。
      '.dspRowClear[data-gated="true"],.dspDetailButton[data-gated="true"]{opacity:.35;cursor:default;pointer-events:none;}',

      '.dspChildren{display:flex;flex-direction:column;gap:6px;margin:6px 0 0 10px;padding-left:8px;border-left:1px solid var(--dsw-alias-border-l2);}',

      '.dspDetail{padding:2px 10px 10px 30px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;}',
      '.dspDetailMeta{margin:0 0 6px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}',
      '.dspDetailActions{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 6px;}',
      '.dspDetailActionsSecondary{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px;}',
      '.dspDetailButton{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:color 120ms ease,background 120ms ease,border-color 120ms ease;}',
      '.dspDetailButton:focus-visible{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:1px;}',
      '@media(hover:hover){.dspDetailButton:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,0.10));}}',
      '.dspDetailButton[data-danger="true"]{color:var(--dsw-alias-state-error-primary);}',
      '@media(hover:hover){.dspDetailButton[data-danger="true"]:hover{border-color:var(--dsw-alias-state-error-primary);}}',
      '.dspTranscriptTitle{margin:0 0 4px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;font-weight:500;}',
      '.dspTranscriptWrap{position:relative;}',
      '.dspTranscript{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto;scrollbar-gutter:stable;outline:none;}',
      '.dspTranscript:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,rgba(127,127,127,0.6));outline-offset:1px;}',
      '.dspJump{position:sticky;bottom:0;align-self:center;margin-top:4px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer;}',
      '@media(hover:hover){.dspJump:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}}',
      '.dspMsg{padding:6px 8px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2);min-width:0;}',
      '.dspMsg[data-role="user"]{box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l1);}',
      '.dspRole{display:block;margin-bottom:2px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:10px;line-height:14px;}',
      '.dspText{display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;line-height:18px;overflow-wrap:anywhere;white-space:pre-wrap;}',
      '.dspDetailNote{margin:0;padding:8px 0 2px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;line-height:16px;overflow-wrap:anywhere;}',
      '.dspDetailError{margin:0;padding:8px 0 2px;color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;overflow-wrap:anywhere;}',
      '@media(prefers-reduced-motion:reduce){.dspSpin,.dspIconButton[data-busy="true"] svg,.dspNode[data-flash="true"]>.dspCard::after{animation:none;}.dspDisclosure svg{transition:none;}}',
    ].join('\n');

    /* ------------------------------------------------------------------ */
    /* 会话标题栏入口                                                      */
    /* ------------------------------------------------------------------ */

    /** 与宿主 Session island 同口径：只计 running / attention，保留注册顺序。 */
    function readActivityParts(sessionId) {
      const hub = getPluginService('sessionPanelActivities');
      if (!hub || !hub.registeredActivities || !hub.items) return [];
      try {
        const registered = hub.registeredActivities.getSnapshot();
        const bySession = hub.items.getSnapshot().get(sessionId);
        const parts = [];
        registered.forEach(function (activity) {
          if (activity.showOnIsland === false) return;
          const items = bySession && bySession.get(activity.id);
          const ongoing = Array.isArray(items) ? items.filter(function (item) {
            return item && (item.status === 'running' || item.status === 'attention');
          }).length : 0;
          if (ongoing === 0) return;
          parts.push({
            id: activity.id,
            title: activity.title(),
            count: activity.uncounted === true ? undefined : ongoing,
          });
        });
        return parts;
      } catch (e) { return []; }
    }

    function HeaderWorkbenchAction(props) {
      const t = React.useMemo(function () { return makeT(props.t); }, [props.t]);
      const snapshotState = React.useState(function () { return { visible: false, parts: [] }; });
      const snapshot = snapshotState[0];
      const setSnapshot = snapshotState[1];

      React.useEffect(function () {
        let alive = true;
        let signature = '';
        const sb = getPluginService('sidebarRight');
        const hub = getPluginService('sessionPanelActivities');
        const offs = [];
        let release = function () {};
        let disposeClock = function () {};
        const update = function () {
          if (!alive) return;
          const parts = readActivityParts(props.sessionId);
          const visible = isWorkbenchVisible(sb, props.sessionId);
          const nextSignature = visible + '|' + parts.map(function (part) {
            return part.id + ':' + part.title + ':' + String(part.count);
          }).join('|');
          if (nextSignature === signature) return;
          signature = nextSignature;
          setSnapshot({ visible: visible, parts: parts });
        };
        if (hub && hub.items && typeof hub.items.subscribe === 'function') offs.push(hub.items.subscribe(update));
        if (hub && hub.registeredActivities && typeof hub.registeredActivities.subscribe === 'function') {
          offs.push(hub.registeredActivities.subscribe(update));
        }
        if (hub && typeof hub.hold === 'function') release = hub.hold(props.sessionId);
        if (sb && sb.openTabs && typeof sb.openTabs.subscribe === 'function') offs.push(sb.openTabs.subscribe(update));
        if (sb && sb.mounted && typeof sb.mounted.subscribe === 'function') offs.push(sb.mounted.subscribe(update));
        // isExpanded()/active() 没有可订阅接口；轻量补齐原生收起等外部状态变化。
        const clock = getPluginService('timer');
        if (clock && typeof clock.interval === 'function') disposeClock = clock.interval(update, 400);
        else if (typeof setInterval === 'function') {
          const id = setInterval(update, 400);
          disposeClock = function () { clearInterval(id); };
        }
        update();
        return function () {
          alive = false;
          offs.forEach(function (off) { try { off(); } catch (e) {} });
          try { release(); } catch (e) {}
          try { disposeClock(); } catch (e) {}
        };
      }, [props.sessionId]);

      const showIsland = !snapshot.visible && snapshot.parts.length > 0;
      const summary = snapshot.parts.map(function (part) {
        return part.count === undefined ? part.title : part.title + ' ' + part.count;
      }).join(' · ');
      const baseLabel = t('header.open');
      const label = showIsland ? baseLabel + '，' + summary : baseLabel;
      return h('span', { className: 'dawHeaderActionWrap', 'data-active': showIsland ? 'true' : 'false' },
        h('button', {
          type: 'button',
          className: 'dawHeaderAction',
          title: showIsland ? t('header.hint') + '，' + summary : t('header.hint'),
          'aria-label': label,
          'aria-expanded': snapshot.visible,
          'data-active': showIsland ? 'true' : 'false',
          onClick: function () { togglePanelForCurrentSession(props.sessionId); },
        }, showIsland
          ? h('span', { className: 'dawHeaderIsland', 'aria-hidden': true }, snapshot.parts.map(function (part) {
            return h('span', { key: part.id, className: 'dawHeaderPart' },
              part.id === 'subagents' ? null : h('span', { className: 'dawHeaderPartBadge' }, Array.from(part.title)[0] || '·'),
              snapshot.parts.length === 1
                ? h('span', { className: 'dawHeaderIslandTitle' }, part.title)
                : null,
              part.count !== undefined
                ? h('span', { key: part.count, className: 'dawHeaderCount' }, part.count)
                : null,
            );
          }))
          : h('span', { className: 'dawHeaderDefault', 'aria-hidden': true },
            h(PanelIcon, { size: 15 }),
            h('span', { className: 'dawHeaderText' }, t('header.short')),
          )),
      );
    }

    /* ------------------------------------------------------------------ */
    /* 右侧栏标签页本体                                                    */
    /* ------------------------------------------------------------------ */

    const EMPTY_JOBS_SNAPSHOT = { rows: {}, observed: {} };
    const JOB_HISTORY_KEY = 'dsh-agent-workbench.job-history.v1';

    function readJobHistory(sessionId) {
      if (sessionId === undefined) return [];
      try {
        const all = JSON.parse(localStorage.getItem(JOB_HISTORY_KEY) || '{}');
        const rows = all[sessionId];
        return Array.isArray(rows) ? rows.filter(function (row) { return row && typeof row.id === 'string'; }) : [];
      } catch (e) { return []; }
    }

    function recordJobHistory(sessionId, rows) {
      if (sessionId === undefined) return;
      try {
        const all = JSON.parse(localStorage.getItem(JOB_HISTORY_KEY) || '{}');
        const next = new Map(readJobHistory(sessionId).map(function (row) { return [row.id, row]; }));
        let changed = false;
        rows.forEach(function (row) {
          if (jobIsLive(row)) {
            if (next.delete(row.id)) changed = true;
            return;
          }
          if (row.status !== 'completed' && row.status !== 'killed' && row.status !== 'failed') return;
          const serialized = {
            id: row.id, kind: row.kind, label: row.label, owner: row.owner,
            status: row.status, startedAt: row.startedAt, finishedAt: row.finishedAt,
            exitCode: row.exitCode, detail: row.detail, progress: row.progress,
            output: row.output ? { total: row.output.total, earliest: row.output.earliest } : { total: 0, earliest: 0 },
          };
          if (JSON.stringify(next.get(row.id)) !== JSON.stringify(serialized)) {
            next.set(row.id, serialized);
            changed = true;
          }
        });
        const sorted = Array.from(next.values()).sort(function (a, b) { return (b.startedAt || 0) - (a.startedAt || 0); });
        if (sorted.length > 50) { sorted.length = 50; changed = true; }
        if (!changed) return;
        if (sorted.length > 0) all[sessionId] = sorted;
        else delete all[sessionId];
        localStorage.setItem(JOB_HISTORY_KEY, JSON.stringify(all));
      } catch (e) { /* 历史缓存不可用时继续使用当前列表 */ }
    }

    function useJobsSnapshot(sessionId) {
      const jobs = getPluginService('jobs');
      const subscribe = React.useCallback(function (listener) {
        return jobs ? jobs.state.subscribe(listener) : function () {};
      }, [jobs]);
      const getSnapshot = React.useCallback(function () {
        return jobs ? jobs.state.getSnapshot() : EMPTY_JOBS_SNAPSHOT;
      }, [jobs]);
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot);
      React.useEffect(function () {
        if (!jobs || sessionId === undefined) return undefined;
        return jobs.watchRows(sessionId);
      }, [jobs, sessionId]);
      React.useEffect(function () {
        recordJobHistory(sessionId, snapshot.rows[sessionId] || []);
      }, [snapshot, sessionId]);
      return { jobs: jobs, snapshot: snapshot };
    }

    function formatBytes(value) {
      const bytes = Math.max(0, Number(value) || 0);
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function jobIsLive(job) {
      return job.status === 'running' || job.status === 'stopping';
    }

    function jobIsObservable(job) {
      if (job.historical) return false;
      return jobIsLive(job) || (job.output && job.output.total > 0);
    }

    function jobStatusText(job, t) {
      let base;
      if (job.status === 'running') base = t('jobs.statusRunning');
      else if (job.status === 'stopping') base = t('jobs.statusStopping');
      else if (job.status === 'completed') base = t('jobs.statusCompleted');
      else if (job.status === 'killed') base = t('jobs.statusKilled');
      else if (job.status === 'failed') base = t('jobs.statusFailed');
      else base = t('state.idle');
      if (job.progress) return base + ' · ' + job.progress;
      if (job.detail) return base + ' · ' + job.detail;
      if (job.status === 'completed' && job.exitCode !== undefined && job.exitCode !== 0) return base + ' · ' + job.exitCode;
      return base;
    }

    function killJob(jobs, sessionId, id, reportError) {
      return Promise.resolve()
        .then(function () { return jobs.kill(sessionId, id); })
        .then(function (result) {
          if (!result || result.ok === false) {
            const message = result && result.error && result.error.message ? result.error.message : 'kill refused';
            return { ok: false, message: message };
          }
          return { ok: true, outcome: result.value && result.value.outcome };
        })
        .catch(function (error) {
          const message = error && error.message ? error.message : 'kill failed';
          return { ok: false, message: message };
        });
    }

    function JobOutput(props) {
      const jobs = props.jobs;
      const sessionId = props.sessionId;
      const id = props.job.id;
      const view = props.observed[id];
      const outputRef = React.useRef(null);
      const copiedState = React.useState(false);
      const copied = copiedState[0];
      const setCopied = copiedState[1];
      React.useEffect(function () {
        if (!jobs) return undefined;
        return jobs.observe(sessionId, id);
      }, [jobs, sessionId, id]);
      React.useEffect(function () {
        const element = outputRef.current;
        if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 48) element.scrollTop = element.scrollHeight;
      }, [view && view.text]);
      const copy = function () {
        if (!view || typeof navigator === 'undefined' || !navigator.clipboard) return;
        void navigator.clipboard.writeText(view.text).then(function () {
          setCopied(true);
          setTimeout(function () { setCopied(false); }, 900);
        }).catch(function () { props.reportError(props.t('jobs.copyFailed')); });
      };
      return h('div', { className: 'dawJobOutput', id: 'daw-job-output-' + id },
        view && view.gapBefore ? h('div', { className: 'dawJobNotice' }, props.t('jobs.gap')) : null,
        view && view.error ? h('div', { className: 'dawJobError', role: 'alert' }, props.t('jobs.error') + ': ' + view.error) : null,
        h('div', { className: 'dawJobOutputTools' },
          h('span', null, props.t('jobs.output')),
          h('button', { type: 'button', className: 'dspLinkButton', onClick: copy }, copied ? props.t('jobs.copied') : props.t('jobs.copy')),
        ),
        h('pre', { ref: outputRef, className: 'dawJobPre' }, view && view.text ? view.text : props.t('jobs.noOutput')),
      );
    }

    function JobRow(props) {
      const job = props.job;
      const t = props.t;
      const expanded = props.expanded;
      const stoppingState = React.useState(false);
      const stopping = stoppingState[0];
      const setStopping = stoppingState[1];
      const timerRef = React.useRef(null);
      React.useEffect(function () {
        return function () { if (timerRef.current) clearTimeout(timerRef.current); };
      }, []);
      const canStop = props.canStop && job.status === 'running';
      const stop = function (event) {
        event.stopPropagation();
        if (!canStop || stopping) return;
        setStopping(true);
        void killJob(props.jobs, props.sessionId, job.id, props.reportError).then(function (result) {
          setStopping(false);
          if (!result.ok) props.reportError(t('jobs.stopFailed') + ': ' + result.message);
        });
        timerRef.current = setTimeout(function () { setStopping(false); }, 5000);
      };
      const status = jobStatusText(job, t);
      const elapsedMs = (job.finishedAt || props.now) - job.startedAt;
      const elapsed = Math.max(0, elapsedMs);
      const started = formatRelative(job.startedAt, props.now, t);
      return h('div', { className: 'dawJobRow', 'data-status': job.status, 'data-historical': job.historical ? 'true' : undefined },
        h('div', { className: 'dawJobRowHead' },
          h('button', {
            type: 'button', className: 'dawJobMain',
            'aria-expanded': expanded,
            'aria-controls': expanded ? 'daw-job-output-' + job.id : undefined,
            'aria-label': job.label,
            title: job.label + (job.historical ? ' · ' + t('jobs.historyOutputGone') : ''),
            onClick: function () { if (jobIsObservable(job)) props.onToggle(job.id); },
          },
            h('span', { className: 'dawJobLineMain' },
              h('span', { className: 'dawJobStatusGlyph', 'aria-hidden': true },
                h(StatusGlyph, { state: job.status === 'running' || job.status === 'stopping' ? 'running' : job.status === 'completed' ? 'completed' : job.status === 'failed' ? 'failed' : 'idle' }),
              ),
              h('span', { className: 'dawJobLabel' }, job.label),
            ),
            h('span', { className: 'dawJobLineMeta' },
              h('span', { className: 'dawJobStatus' }, status),
              h('span', { className: 'dawJobStarted', title: formatCreated(job.startedAt) }, started),
              h('span', { className: 'dawJobBytes' }, job.output ? formatBytes(job.output.total) : '0 B'),
            ),
            h('span', { className: 'dawJobTime' }, formatDuration(elapsed, t)),
          ),
          canStop ? h('button', { type: 'button', className: 'dawJobStop', title: t('action.stop'), 'aria-label': t('action.stop'), disabled: stopping, onClick: stop }, h(StopIcon, { size: 10 })) : null,
        ),
        expanded ? h(JobOutput, { job: job, jobs: props.jobs, sessionId: props.sessionId, observed: props.observed, t: t, reportError: props.reportError }) : null,
      );
    }

    function JobsPanel(props) {
      const rootId = props.rootId;
      const t = props.t;
      const jobsState = useJobsSnapshot(rootId);
      const jobs = jobsState.jobs;
      const snapshot = jobsState.snapshot;
      const expandedState = React.useState(undefined);
      const expandedId = expandedState[0];
      const setExpandedId = expandedState[1];
      const rows = (snapshot.rows[rootId] || []).slice().sort(function (a, b) {
        const liveA = jobIsLive(a) ? 0 : 1;
        const liveB = jobIsLive(b) ? 0 : 1;
        if (liveA !== liveB) return liveA - liveB;
        return (b.startedAt || 0) - (a.startedAt || 0);
      });
      const historyState = React.useState(false);
      const historyOpen = historyState[0];
      const setHistoryOpen = historyState[1];
      const historicalRows = readJobHistory(rootId).filter(function (row) {
        return !rows.some(function (current) { return current.id === row.id; });
      }).map(function (row) { return Object.assign({}, row, { historical: true }); });
      const liveRows = rows.filter(jobIsLive);
      const settledRows = rows.filter(function (job) { return !jobIsLive(job); }).concat(historicalRows).sort(function (a, b) {
        return (b.startedAt || 0) - (a.startedAt || 0);
      });
      const visibleSettled = historyOpen ? settledRows : [];
      const running = liveRows.length;
      const canKill = props.useSessionAccess ? props.useSessionAccess(rootId, 'job/kill') : false;
      const toggle = function (id) { setExpandedId(function (current) { return current === id ? undefined : id; }); };
      const renderJobRow = function (job) {
        return h(JobRow, {
          key: job.id, job: job, jobs: jobs, sessionId: rootId, now: props.now,
          expanded: expandedId === job.id && jobIsObservable(job), onToggle: toggle, observed: snapshot.observed,
          canStop: canKill, reportError: props.reportError, t: t,
        });
      };
      React.useEffect(function () {
        if (props.onJobsStateChange) props.onJobsStateChange({ empty: rows.length === 0 && historicalRows.length === 0, unavailable: !jobs });
      }, [rows.length, historicalRows.length, jobs, props.onJobsStateChange]);
      return h('section', { className: 'dawJobsPanel', 'aria-labelledby': 'daw-jobs-title' },
        h('div', { className: 'dawJobsHeader' },
          h('span', { className: 'dawJobsLead', 'aria-hidden': true }, h(PanelIcon, { size: 14 })),
          h('span', { id: 'daw-jobs-title', className: 'dawJobsTitle' }, !jobs ? t('jobs.unavailable') : t('jobs.title')),
          running > 0 ? h(SpinArc, { size: 12 }) : null,
          h('span', { className: 'dawJobsCount', 'aria-live': 'polite' }, running + ' / ' + (rows.length + historicalRows.length)),
        ),
        !jobs && historicalRows.length === 0 ? null
          : rows.length === 0 && historicalRows.length === 0 ? null
          : h('div', { className: 'dawJobsList' },
            liveRows.map(renderJobRow),
            settledRows.length > 0 ? h('div', { className: 'dawJobsHistory' },
              h('div', { className: 'dawJobsHistoryTitle' },
                h('span', null, t('jobs.history', { count: settledRows.length })),
                settledRows.length > 0 ? h('button', {
                  type: 'button', className: 'dspLinkButton dawJobsHistoryToggle',
                  'aria-expanded': historyOpen,
                  onClick: function () { const next = !historyOpen; if (!next && expandedId && settledRows.some(function (job) { return job.id === expandedId; })) setExpandedId(undefined); setHistoryOpen(next); },
                }, historyOpen ? t('jobs.hideHistory') : t('jobs.showHistory')) : null,
              ),
              visibleSettled.map(renderJobRow),
            ) : null,
          ),
      );
    }

    const SPLIT_KEY = 'dsh-agent-workbench.split.v1';

    function readSplitRatio() {
      try {
        const value = Number(localStorage.getItem(SPLIT_KEY));
        return value >= 0.15 && value <= 0.6 ? value : 0.4;
      } catch (e) { return 0.4; }
    }

    function SplitLayout(props) {
      const t = props.t;
      const ratioState = React.useState(readSplitRatio);
      const ratio = ratioState[0];
      const setRatio = ratioState[1];
      const rootRef = React.useRef(null);
      const dragRef = React.useRef(null);
      const compactState = React.useState(false);
      const compact = compactState[0];
      const setCompact = compactState[1];
      const jobsEmptyState = React.useState(true);
      const jobsEmpty = jobsEmptyState[0];
      const setJobsEmpty = jobsEmptyState[1];
      React.useEffect(function () {
        if (!dragRef.current) {
          try { localStorage.setItem(SPLIT_KEY, String(ratio)); } catch (e) {}
        }
      }, [ratio]);
      React.useEffect(function () {
        const element = rootRef.current;
        if (!element || typeof ResizeObserver !== 'function') return undefined;
        const update = function () { setCompact(element.clientHeight < 248); };
        const observer = new ResizeObserver(update);
        observer.observe(element);
        update();
        return function () { observer.disconnect(); };
      }, []);
      const changeRatio = function (value) {
        setRatio(Math.max(0.15, Math.min(0.6, value)));
      };
      const onPointerDown = function (event) {
        if (compact || jobsEmpty) return;
        const rect = rootRef.current.getBoundingClientRect();
        dragRef.current = { id: event.pointerId, y: event.clientY, startRatio: ratio, ratio: ratio, height: rect.height };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus();
        event.preventDefault();
      };
      const onPointerMove = function (event) {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.id) return;
        const next = Math.max(0.15, Math.min(0.6, drag.startRatio + (event.clientY - drag.y) / drag.height));
        drag.ratio = next;
        changeRatio(next);
      };
      const onPointerEnd = function (event) {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.id) return;
        dragRef.current = null;
        try { localStorage.setItem(SPLIT_KEY, String(drag.ratio)); } catch (e) {}
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      };
      const onKeyDown = function (event) {
        const step = event.shiftKey ? 0.08 : 0.02;
        if (event.key === 'ArrowUp') { event.preventDefault(); changeRatio(ratio - step); }
        else if (event.key === 'ArrowDown') { event.preventDefault(); changeRatio(ratio + step); }
        else if (event.key === 'Home') { event.preventDefault(); changeRatio(0.15); }
        else if (event.key === 'End') { event.preventDefault(); changeRatio(0.6); }
        else if (event.key === 'Enter') { event.preventDefault(); changeRatio(0.4); }
        else if (event.key === 'Escape') { event.preventDefault(); changeRatio(0.4); }
      };
      return h('div', { className: 'dawSplit', ref: rootRef, 'data-compact': compact ? 'true' : 'false' },
        h('section', { id: 'daw-jobs-top', className: 'dawSplitTop', 'data-empty': jobsEmpty ? 'true' : 'false', style: { height: jobsEmpty ? '36px' : (ratio * 100) + '%' } },
          h(JobsPanel, { rootId: props.rootId, now: props.now, useSessionAccess: props.useSessionAccess, reportError: props.reportError, t: t, onJobsStateChange: function (info) { setJobsEmpty(info.empty); } }),
        ),
        h('div', {
          className: 'dawSplitDivider', role: 'separator', tabIndex: 0, hidden: jobsEmpty,
          'aria-orientation': 'horizontal', 'aria-valuemin': 15, 'aria-valuemax': 60,
          'aria-valuenow': Math.round(ratio * 100), 'aria-label': t('split.adjust'),
          'aria-controls': 'daw-jobs-top daw-subagent-bottom',
          onPointerDown: onPointerDown, onPointerMove: onPointerMove,
          onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onLostPointerCapture: onPointerEnd, onKeyDown: onKeyDown,
        }, h('span', { 'aria-hidden': true })),
        h('section', { id: 'daw-subagent-bottom', className: 'dawSplitBottom' },
          h('div', { className: 'dspHead' },
            h('span', { key: 'lead', className: 'dspLead', 'aria-hidden': true }, h(PanelIcon, { size: 14 })),
            h('span', { key: 'title', className: 'dspTitle' }, t('panel.title')),
            props.runningCount > 0 ? h(SpinArc, { key: 'spin', size: 12 }) : null,
            props.progress !== '' ? h('span', { key: 'progress', className: 'dspProgress', title: props.progress }, props.progress) : null,
            h('span', { key: 'spring', className: 'dspSpring' }),
            props.floatCompare ? h('button', {
              key: 'float', type: 'button', className: 'dspIconButton',
              disabled: !props.hasSubagentChats,
              title: t('action.floatCompare'), 'aria-label': t('action.floatCompare'),
              onClick: props.floatCompare,
            }, h(ArrowUpRightIcon, { size: 13 })) : null,
            props.hasFinished
              ? h('button', {
                key: 'clear', type: 'button', className: 'dspIconButton',
                title: t('action.clearFinished'), 'aria-label': t('action.clearFinished'),
                onClick: props.dismissFinished,
              }, h(TrashIcon, { size: 13 }))
              : null,
            h('button', {
              key: 'refresh', type: 'button', className: 'dspIconButton',
              'data-busy': props.busy ? 'true' : 'false',
              disabled: props.busy,
              title: t('panel.refresh'), 'aria-label': t('panel.refresh'),
              onClick: props.doRefresh,
            }, h(RefreshIcon, { size: 13 })),
          ),
          h(GraphView, {
            parentId: props.rootId, level: 1, listState: props.listState, statuses: props.statuses,
            now: props.now, currentSessionId: props.rootId, collapsed: props.collapsed,
            toggleBranch: props.toggleBranch, hidden: props.hidden, dismiss: props.dismiss,
            reportError: props.reportError, t: t, limit: props.limit, onLoadMore: props.onLoadMore,
          }),
        ),
      );
    }

    function PanelTabBody(props) {
      const tabInfo = props.useTabInfo();
      const tab = tabInfo && tabInfo.tab ? tabInfo.tab : undefined;
      const address = tab !== undefined ? tab.contentId : undefined;
      const resource = props.useResource(address);
      // 资源地址带根会话；引导页的页面地址没有，退回本标签所在会话。
      const rootId = (resource && resource.value && resource.value.sessionId)
        || parsePanelAddress(address)
        || props.sessionId;
      const t = React.useMemo(function () { return makeT(props.t); }, [props.t]);
      const listState = props.useSessions(function (v) { return v; });
      const statuses = props.useSessionStatus(function (v) { return v; });

      // 默认全部展开：记录的是「用户手动折叠了哪些分支」，而不是展开了哪些。
      const collapsedState = React.useState(function () { return new Set(); });
      const collapsed = collapsedState[0];
      const setCollapsed = collapsedState[1];
      const busyState = React.useState(false);
      const busy = busyState[0];
      const setBusy = busyState[1];
      const nowState = React.useState(Date.now());
      const now = nowState[0];
      const setNow = nowState[1];
      const limitState = React.useState(200);
      const limit = limitState[0];
      const setLimit = limitState[1];
      // 清除集合的版本号：变更后强制重渲染。
      // 清除集合存在组件外的 localStorage 里，改它不会触发渲染，所以用一个
      const hiddenTick = React.useState(0);
      const bumpHidden = function () { hiddenTick[1](function (v) { return v + 1; }); };
      // 动作失败（例如停止被拒）要看得见，而不是只进 console。
      const actionErrorState = React.useState(undefined);
      const actionError = actionErrorState[0];
      const setActionError = actionErrorState[1];
      const reportError = React.useCallback(function (message) {
        setActionError(typeof message === 'string' && message !== '' ? message : 'error');
      }, []);

      const hidden = rootId === undefined ? new Set() : hiddenOf(rootId);

      // 面板绑定到具体对话：换会话即是另一棵树，折叠与详情状态一并复位，
      // 免得把上一个对话里的子级 id 带过来。
      React.useEffect(function () {
        setCollapsed(function (current) { return current.size > 0 ? new Set() : current; });
      }, [rootId]);

      const toggleBranch = React.useCallback(function (id) {
        setCollapsed(function (current) {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }, []);
      const doRefresh = function () {
        setBusy(true);
        const ids = collectLevelIds(listState, statuses, rootId, collapsed, hidden, limit).filter(function (id) { return id !== rootId; });
        // 必须保证 busy 一定复位：任何一步 reject 都会让刷新按钮永久禁用。
        void Promise.all([prepareLevel(rootId, true), refreshMany(ids, true)])
          .catch(function (error) { console.error('[agent-workbench] refresh failed:', error); })
          .then(function () { setBusy(false); });
      };

      const dismiss = React.useCallback(function (childId) {
        if (rootId === undefined) return;
        const next = new Set(hiddenOf(rootId));
        next.add(childId);
        persistHidden(rootId, next);
        bumpHidden();
        // 被清除的卡片让位给它的子级：先把这个分支的目录拉起来，
        // 否则上提时读不到子级、子树会整块消失。
        void prepareLevel(childId);
      }, [rootId]);
      /** 批量清除：覆盖所有已加载层级里"非运行中"的行（默认全展开，所以是整棵树）。 */
      const dismissFinished = React.useCallback(function () {
        if (rootId === undefined) return;
        const next = new Set(hiddenOf(rootId));
        collectLevelIds(listState, statuses, rootId, collapsed, hidden, limit).forEach(function (levelId) {
          deriveCatalog(listState, statuses, levelId).entries.forEach(function (entry) {
            if (next.has(entry.id)) return;
            if (entryState(entry, listState, statuses) !== 'running') next.add(entry.id);
          });
        });
        persistHidden(rootId, next);
        bumpHidden();
      }, [rootId, listState, statuses, limit, collapsed]);
      const floatCompare = React.useCallback(function () {
        floatSubagentChats(rootId);
      }, [rootId]);
      const openTabs = useSidebarOpenTabs();
      const hasSubagentChats = openTabs.some(function (entry) {
        return entry && entry.sessionId === rootId && entry.kind === 'subagentchat' && entry.contentId;
      });
      const restoreAll = React.useCallback(function () {
        if (rootId === undefined) return;
        persistHidden(rootId, new Set());
        bumpHidden();
      }, [rootId]);

      // bindCommands 只在 tab 变化时重绑，所以这里用 ref 取最新一次渲染的函数，
      // 避免闭包里抓到旧的折叠集合 / rootId。
      const refreshRef = React.useRef(null);
      refreshRef.current = doRefresh;
      React.useEffect(function () {
        if (!tab || !tab.actions || typeof tab.actions.bindCommands !== 'function') return undefined;
        return tab.actions.bindCommands({
          refresh: function () {
            const latest = refreshRef.current;
            if (typeof latest === 'function') latest();
          },
        });
      }, [tab]);

      // 一次全树扫描同时回答运行中、刚完成、已结束，不再各走一遍。
      const scan = rootId === undefined
        ? { running: false, flashing: false, finished: false }
        : scanTree(listState, statuses, rootId, collapsed, hidden, now, limit);
      const running = scan.running;
      // 刚完成的卡片要在 30 秒内停掉闪动，所以即使没有运行中的子代理，
      // 只要还有新鲜完成的卡片，时钟也得继续走一小会儿。
      const jobsSnapshot = useJobsSnapshot(rootId);
      const jobsRunning = (jobsSnapshot.snapshot.rows[rootId] || []).some(jobIsLive);
      const ticking = running || scan.flashing || jobsRunning;
      React.useEffect(function () {
        if (!ticking) return undefined;
        const clock = getPluginService('timer');
        let dispose;
        if (clock && typeof clock.interval === 'function') {
          dispose = clock.interval(function () { setNow(Date.now()); }, 1000);
        } else if (typeof setInterval === 'function') {
          const id = setInterval(function () { setNow(Date.now()); }, 1000);
          dispose = function () { clearInterval(id); };
        }
        return function () { if (typeof dispose === 'function') dispose(); };
      }, [ticking]);

      React.useEffect(function () {
        if (rootId === undefined) return undefined;
        void prepareLevel(rootId);
        setLimit(200);
        return undefined;
      }, [rootId]);

      if (rootId === undefined) {
        return h('div', { className: 'dspRoot' },
          h('div', { className: 'dspNotice', role: 'status' }, t('panel.loading')));
      }

      const onLoadMore = React.useCallback(function () {
        setLimit(function (current) { return current + 200; });
      }, []);
      const catalog = deriveCatalog(listState, statuses, rootId);
      const visible = catalog.entries.filter(function (e) { return !hidden.has(e.id); });
      const progress = progressLabel(visible, listState, statuses, t);
      let runningCount = 0;
      visible.forEach(function (e) {
        if (entryState(e, listState, statuses) === 'running') runningCount++;
      });
      const hasFinished = scan.finished;

      return h(ErrorBoundary, null, h('div', { className: 'dspRoot', 'data-subagent-inspector': '' },
        hidden.size > 0
          ? h('div', { key: 'hidden', className: 'dspHiddenBar' },
            h('span', { key: 'text', className: 'dspHiddenText', title: t('hidden.note') },
              t('hidden.count', { count: hidden.size }) + ' · ' + t('hidden.note')),
            h('button', {
              key: 'restore', type: 'button', className: 'dspLinkButton',
              onClick: restoreAll,
            }, t('action.restoreAll')),
          )
          : null,
        actionError !== undefined
          ? h('div', { key: 'actionError', className: 'dspError dspActionError', role: 'alert' },
            h('span', { key: 'msg', className: 'dspActionErrorText' }, actionError),
            h('button', {
              key: 'dismiss', type: 'button', className: 'dspLinkButton',
              onClick: function () { setActionError(undefined); },
            }, t('action.dismiss')),
          )
          : null,
        h('div', { className: 'dspBody' },
          h(SplitLayout, {
            rootId: rootId, now: now, listState: listState, statuses: statuses,
            collapsed: collapsed, toggleBranch: toggleBranch, hidden: hidden,
            dismiss: dismiss, reportError: reportError, t: t,
            limit: limit, onLoadMore: onLoadMore, useSessionAccess: props.useSessionAccess,
            runningCount: runningCount, progress: progress, hasFinished: hasFinished,
            dismissFinished: dismissFinished, busy: busy, doRefresh: doRefresh,
            floatCompare: floatCompare, hasSubagentChats: hasSubagentChats,
          }),
        ),
        ),
      );
    }

    /* ------------------------------------------------------------------ */
    /* 工作流图                                                            */
    /* ------------------------------------------------------------------ */

    function formatRelative(ts, now, t) {
      if (typeof ts !== 'number' || !isFinite(ts)) return undefined;
      const seconds = Math.max(0, (now - ts) / 1000);
      if (seconds < 60) return t('time.justNow');
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return t('time.minutes', { count: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return t('time.hours', { count: hours });
      const days = Math.floor(hours / 24);
      if (days < 7) return t('time.days', { count: days });
      return formatCreated(ts);
    }

    /** 构建带真实父子关系的显示树；上提节点保留真实 parentId 供导航使用。 */
    function buildGraph(listState, statuses, rootId, collapsed, hidden, limit) {
      const maxNodes = typeof limit === 'number' && limit > 0 ? limit : 200;
      const hiddenSet = hidden || new Set();
      const collapsedSet = collapsed || new Set();
      const seen = new Set([rootId]);
      let truncated = false;
      const nodes = [{
        id: rootId, parentId: undefined, depth: 0, lifted: false,
        label: '开始', mode: 'root', state: 'idle', createdAt: undefined,
        expandable: true, inert: true, isRoot: true,
      }];
      const visit = function (frame) {
        if (seen.size >= maxNodes) {
          const catalog = deriveCatalog(listState, statuses, frame.id);
          if (catalog.entries.some(function (entry) { return !seen.has(entry.id) && !hiddenSet.has(entry.id); })) truncated = true;
          return;
        }
        if (collapsedSet.has(frame.id)) return;
        const catalog = deriveCatalog(listState, statuses, frame.id);
        const entries = sortLevelEntries(
          liftHiddenLevels(listState, statuses, catalog.entries, hiddenSet),
          listState, statuses,
        );
        entries.forEach(function (entry) {
          if (seen.has(entry.id)) return;
          if (seen.size >= maxNodes) { truncated = true; return; }
          seen.add(entry.id);
          const summary = listState.byId[entry.id];
          const description = entry.label || (summary !== undefined ? summary.title : undefined);
          const name = typeof entry.name === 'string' && entry.name !== '' ? entry.name : undefined;
          const projection = listState.projectionsBySession[entry.id];
          const migration = (summary !== undefined && summary.formatStatus === 'migration-required') ||
            (projection !== undefined && projection.state === 'migration-required');
          nodes.push({
            id: entry.id,
            parentId: entry.actualParentId || frame.id,
            edgeParentId: frame.id,
            depth: frame.depth,
            lifted: frame.lifted || entry.lifted === true,
            label: description || name || '#' + String(entry.id).slice(-4),
            mode: entry.mode,
            state: entryState(entry, listState, statuses),
            createdAt: entry.createdAt,
            expandable: canExpand(entry, listState),
            collapsed: collapsedSet.has(entry.id),
            projectionState: projection === undefined ? undefined : projection.state,
            projectionError: projection === undefined ? undefined : projection.error,
            inert: entry.mode === 'external' || migration,
          });
          if (canExpand(entry, listState) && !collapsedSet.has(entry.id)) {
            visit({ id: entry.id, depth: frame.depth + 1, lifted: frame.lifted || entry.lifted === true });
          }
        });
      };
      visit({ id: rootId, depth: 1, lifted: false });
      nodes.truncated = truncated;
      return nodes;
    }

    /** 按字宽单位截断：宽字符/emoji 计 1，其它计 0.5；最多 10，超出取 9 + …。 */
    let labelSegmenter;
    const labelMetricCache = new Map();

    function labelMetrics(label) {
      const text = String(label || '');
      const cached = labelMetricCache.get(text);
      if (cached) return cached;
      if (!labelSegmenter && typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        labelSegmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
      }
      const segments = labelSegmenter
        ? Array.from(labelSegmenter.segment(text)).map(function (part) { return part.segment; })
        : Array.from(text);
      let units = 0;
      let prefix = '';
      for (const segment of segments) {
        const code = segment.codePointAt(0);
        const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(segment) || code >= 0x20000;
        const unit = wide ? 1 : 0.5;
        if (units + unit <= 9) prefix += segment;
        units += unit;
      }
      const truncated = units > 10;
      const result = {
        text: truncated ? prefix + '…' : text,
        width: truncated ? 120 : Math.max(24, Math.min(120, units * 12)),
      };
      if (labelMetricCache.size >= 500) labelMetricCache.clear();
      labelMetricCache.set(text, result);
      return result;
    }

    function compactNodeWidth(node) {
      return Math.min(170, Math.max(56, 44 + labelMetrics(node.label).width + (node.collapsed ? 24 : 0)));
    }

    /** 纯布局：宽栏兄弟同层横排，窄栏缩进纵排，边使用正交折线。 */
    function layoutGraph(nodes, width) {
      const rects = {};
      const edges = [];
      if (width < 520) {
        let y = 0;
        nodes.forEach(function (node) {
          const indent = 16 + node.depth * 16;
          const nodeWidth = Math.max(40, Math.min(compactNodeWidth(node), Math.max(40, width - indent - 8)));
          rects[node.id] = { x: indent, y: y, w: nodeWidth, h: 36, node: node };
          y += 48;
        });
        nodes.forEach(function (node) {
          const parent = rects[node.edgeParentId || node.parentId];
          const child = rects[node.id];
          if (!parent || !child) return;
          const busX = parent.x + 2;
          edges.push({
            d: 'M' + busX + ',' + (parent.y + parent.h / 2) + 'V' + (child.y + child.h / 2) + 'H' + child.x,
            state: node.state,
            lifted: node.lifted,
          });
        });
        return { rects: rects, edges: edges, height: Math.max(44, y - 12) };
      }

      const levels = [];
      nodes.forEach(function (node) {
        if (levels[node.depth] === undefined) levels[node.depth] = [];
        levels[node.depth].push(node);
      });
      let y = 0;
      for (let depth = 0; depth < levels.length; depth++) {
        const level = levels[depth];
        const indent = depth * 16;
        const available = Math.max(96, width - indent - 24);
        const levelWidth = level.reduce(function (sum, node) { return sum + compactNodeWidth(node); }, 0) + (level.length - 1) * 12;
        if (levelWidth > available) return layoutGraph(nodes, 519);
        let x = indent + Math.max(0, (width - indent - levelWidth) / 2);
        level.forEach(function (node) {
          const nodeWidth = compactNodeWidth(node);
          rects[node.id] = { x: x, y: y, w: nodeWidth, h: 36, node: node };
          x += nodeWidth + 12;
        });
        y += 68;
      }
      nodes.forEach(function (node) {
        const parent = rects[node.edgeParentId || node.parentId];
        const child = rects[node.id];
        if (!parent || !child) return;
        const sx = parent.x + parent.w / 2;
        const sy = parent.y + parent.h;
        const tx = child.x + child.w / 2;
        const midY = sy + (child.y - sy) / 2;
        edges.push({
          d: 'M' + sx + ',' + sy + 'V' + midY + 'H' + tx + 'V' + child.y,
          state: node.state,
          lifted: node.lifted,
        });
      });
      return { rects: rects, edges: edges, height: Math.max(44, y - 12) };
    }

    const GraphNode = React.memo(function GraphNode(props) {
      const node = props.node;
      const rect = props.rect;
      const isCollapsed = props.isCollapsed;
      const isActive = props.isActive;
      const displayLabel = props.displayLabel;
      const nodeChildren = [
        h('button', {
          key: 'main', type: 'button', className: 'dawGraphNodeButton',
          'data-daw-node-id': node.id,
          'data-state': node.state,
          'data-lifted': node.lifted ? 'true' : undefined,
          'data-flash': props.flash ? 'true' : undefined,
          'aria-label': props.fullLabel || displayLabel,
          'aria-disabled': node.isRoot ? undefined : (node.inert || undefined),
          'aria-describedby': isActive ? 'daw-popover-' + node.id : undefined,
          onPointerDown: function (event) {
            props.pointerType.current = event.pointerType || 'mouse';
            props.pointerPoint.current = { x: event.clientX, y: event.clientY };
          },
          onClick: function (event) {
            if (node.inert) return;
            if (props.pointerType.current !== 'mouse' && !isActive) {
              props.openDetails(node, event.currentTarget, 0, props.pointerPoint.current);
              return;
            }
            openAside({ parentSessionId: node.parentId, childSessionId: node.id, mode: node.mode });
          },
          onPointerEnter: function (event) {
            props.pointerType.current = event.pointerType || 'mouse';
            props.pointerPoint.current = { x: event.clientX, y: event.clientY };
            if (props.pointerType.current === 'mouse') props.openDetails(node, event.currentTarget, undefined, props.pointerPoint.current);
          },
          onPointerMove: function (event) {
            if (props.pointerType.current !== 'mouse') return;
            props.updatePointerPoint(node.id, { x: event.clientX, y: event.clientY });
          },
          onMouseLeave: props.closeSoon,
          onFocus: function (event) {
            if (props.suppressFocus.current) { props.suppressFocus.current = false; return; }
            const keyboard = typeof event.currentTarget.matches === 'function' && event.currentTarget.matches(':focus-visible');
            props.openDetails(node, event.currentTarget, keyboard ? 0 : 100, keyboard ? undefined : props.pointerPoint.current);
          },
          onBlur: props.closeSoon,
          onKeyDown: function (event) { props.onNodeKeyDown(event, node); },
        },
          !node.isRoot && node.mode !== 'external' ? h(StatusGlyph, { state: node.state }) : null,
          h('span', { className: 'dawGraphLabel' }, displayLabel),
          isCollapsed ? h('span', { className: 'dawGraphCount' }, '+' + props.collapsedCount) : null,
        ),
      ];
      if (node.expandable) {
        nodeChildren.unshift(h('button', {
          key: 'disclosure', type: 'button', className: 'dawGraphDisclosure',
          tabIndex: -1,
          'aria-label': props.t(isCollapsed ? 'branch.expand' : 'branch.collapse'),
          'aria-expanded': !isCollapsed,
          onClick: function (event) {
            event.preventDefault();
            event.stopPropagation();
            props.toggleBranch(node.id);
          },
        }, h(ChevronIcon, { size: 11 })));
      }
      return h('div', {
        key: node.id,
        className: 'dawGraphNode',
        style: { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' },
        onContextMenu: function (event) { props.onNodeContextMenu(event, node); },
      }, nodeChildren);
    }, function (previous, next) {
      return previous.node === next.node && previous.rect === next.rect &&
        previous.isCollapsed === next.isCollapsed && previous.isActive === next.isActive &&
        previous.flash === next.flash && previous.displayLabel === next.displayLabel &&
        previous.collapsedCount === next.collapsedCount && previous.t === next.t &&
        previous.onNodeKeyDown === next.onNodeKeyDown && previous.updatePointerPoint === next.updatePointerPoint &&
        previous.onNodeContextMenu === next.onNodeContextMenu;
    });

    function popoverPosition(anchor, point, height) {
      const width = 280;
      const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const boxHeight = Math.max(80, Math.min(height || 280, viewportHeight - 16));
      const centerX = point && typeof point.x === 'number' ? Math.min(point.x, anchor.left) : anchor.left;
      const centerY = point && typeof point.y === 'number' ? point.y : (anchor.top + anchor.bottom) / 2;
      return {
        left: Math.max(8, Math.min(centerX - width - 12, viewportWidth - width - 8)),
        top: Math.max(8, Math.min(centerY - boxHeight / 2, viewportHeight - boxHeight - 8)),
        width: width,
      };
    }

    function clampPopoverPosition(position, width, height) {
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
      const boxWidth = width || 280;
      const boxHeight = height || 280;
      return {
        left: Math.max(8, Math.min(position.left, viewportWidth - boxWidth - 8)),
        top: Math.max(8, Math.min(position.top, viewportHeight - boxHeight - 8)),
        width: boxWidth,
      };
    }

    const GraphView = React.memo(function GraphView(props) {
      const listState = props.listState;
      const statuses = props.statuses;
      const t = props.t;
      const collapsed = props.collapsed;
      const hidden = props.hidden;
      const rootId = props.parentId;
      const now = props.now;
      const limit = props.limit === undefined ? 200 : props.limit;
      const nodes = React.useMemo(function () {
        return buildGraph(listState, statuses, rootId, collapsed, hidden, limit);
      }, [listState, statuses, rootId, collapsed, hidden, limit]);
      const widthState = React.useState(320);
      const width = widthState[0];
      const setWidth = widthState[1];
      const rootRef = React.useRef(null);
      const activeState = React.useState(null);
      const active = activeState[0];
      const setActive = activeState[1];
      const activeRef = React.useRef(null);
      activeRef.current = active;
      // 固定列表：每个节点可各自固定一个悬浮窗，独立拖动/关闭。
      const MAX_PINNED = 6;
      const pinnedListState = React.useState([]);
      const pinnedList = pinnedListState[0];
      const setPinnedList = pinnedListState[1];
      const pinnedRefs = React.useRef(new Map());
      const menuState = React.useState(null);
      const menu = menuState[0];
      const setMenu = menuState[1];
      const timers = React.useRef({ open: null, close: null });
      const popoverRef = React.useRef(null);
      const pointerType = React.useRef('mouse');
      const pointerPoint = React.useRef(null);
      const suppressFocus = React.useRef(false);
      const layout = React.useMemo(function () { return layoutGraph(nodes, width); }, [nodes, width]);
      const projectionKey = React.useMemo(function () {
        return nodes.map(function (node) { return node.id; }).join('|');
      }, [nodes]);
      React.useEffect(function () {
        const missing = nodes.filter(function (node) {
          return !node.isRoot && !node.inert &&
            (node.projectionState === undefined || node.projectionState === 'idle');
        }).map(function (node) { return node.id; });
        if (missing.length > 0) void refreshMany(missing);
      }, [projectionKey]);
      React.useEffect(function () {
        const current = activeRef.current;
        if (current && !nodes.some(function (node) { return node.id === current.node.id; })) setActive(null);
        // 节点被折叠/清除时同步清掉它的固定悬浮窗。
        setPinnedList(function (list) {
          const alive = list.filter(function (entry) { return nodes.some(function (node) { return node.id === entry.node.id; }); });
          return alive.length === list.length ? list : alive;
        });
      }, [projectionKey]);

      React.useEffect(function () {
        const element = rootRef.current;
        if (!element) return undefined;
        const update = function () { setWidth(element.clientWidth || 520); };
        update();
        if (typeof ResizeObserver === 'function') {
          const observer = new ResizeObserver(update);
          observer.observe(element);
          return function () { observer.disconnect(); };
        }
        return undefined;
      }, [nodes.length > 1 || collapsed.has(rootId)]);

      React.useEffect(function () {
        return function () {
          if (timers.current.open !== null) clearTimeout(timers.current.open);
          if (timers.current.close !== null) clearTimeout(timers.current.close);
        };
      }, []);

      React.useEffect(function () {
        if (!active) return undefined;
        // 外点只关临时浮窗；固定列表里的悬浮窗不受影响（各自由 ×/Esc/取消固定关闭）。
        const onPointerDown = function (event) {
          const target = event.target;
          if (!target || typeof target.closest !== 'function') return;
          if (target.closest('[data-daw-popover]') || target.closest('[data-daw-node-id="' + active.node.id + '"]')) return;
          setActive(null);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        return function () {
          document.removeEventListener('pointerdown', onPointerDown, true);
        };
      }, [active && active.node.id]);

      React.useEffect(function () {
        if (!active && pinnedList.length === 0) return undefined;
        let frame = 0;
        const onScroll = function () {
          if (frame) return;
          frame = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : function (callback) { return setTimeout(callback, 16); })(function () {
            frame = 0;
            const current = activeRef.current;
            if (current && popoverRef.current) {
              const anchor = current.element.getBoundingClientRect();
              const position = popoverPosition(anchor, current.point, popoverRef.current.getBoundingClientRect().height);
              popoverRef.current.style.left = position.left + 'px';
              popoverRef.current.style.top = position.top + 'px';
            }
            pinnedList.forEach(function (entry) {
              const ref = pinnedRefs.current.get(entry.key);
              if (!ref || !ref.current) return;
              const position = entry.manual
                ? clampPopoverPosition(entry.manual, ref.current.getBoundingClientRect().width, ref.current.getBoundingClientRect().height)
                : popoverPosition(entry.element.getBoundingClientRect(), entry.point, ref.current.getBoundingClientRect().height);
              ref.current.style.left = position.left + 'px';
              ref.current.style.top = position.top + 'px';
            });
          });
        };
        document.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onScroll);
        return function () {
          document.removeEventListener('scroll', onScroll, true);
          window.removeEventListener('resize', onScroll);
          if (frame) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
            else clearTimeout(frame);
          }
        };
      }, [active && active.node.id, pinnedList]);

      const cancelTimers = React.useCallback(function () {
        if (timers.current.open !== null) clearTimeout(timers.current.open);
        if (timers.current.close !== null) clearTimeout(timers.current.close);
        timers.current.open = null;
        timers.current.close = null;
      }, []);
      const updatePointerPoint = React.useCallback(function (nodeId, point) {
        pointerPoint.current = point;
        const current = activeRef.current;
        if (current && current.node.id === nodeId) setActive(Object.assign({}, current, { point: point }));
      }, []);
      const openDetails = React.useCallback(function (node, element, delay, point) {
        if (node.isRoot) return;
        // 已固定的节点不再出临时浮窗，避免同一节点两个浮窗重叠。
        if (pinnedList.some(function (entry) { return entry.node.id === node.id; })) return;
        cancelTimers();
        timers.current.open = setTimeout(function () {
          setActive({ node: node, element: element, openedAt: Date.now(), point: pointerType.current === 'mouse' ? (pointerPoint.current || point) : point });
        }, delay === undefined ? 100 : delay);
      }, [cancelTimers, pinnedList]);
      const closeSoon = React.useCallback(function () {
        cancelTimers();
        timers.current.close = setTimeout(function () { setActive(null); }, 150);
      }, [cancelTimers]);
      const closeNow = React.useCallback(function (restoreFocus) {
        const current = activeRef.current;
        cancelTimers();
        setActive(null);
        if (restoreFocus && current && rootRef.current) {
          suppressFocus.current = true;
          const element = rootRef.current.querySelector('[data-daw-node-id="' + current.node.id + '"]');
          if (element && typeof element.focus === 'function') element.focus();
          else suppressFocus.current = false;
        }
      }, [cancelTimers]);
      /** 把当前临时浮窗转为固定（追加到固定列表）。 */
      const pinActive = React.useCallback(function () {
        const current = activeRef.current;
        if (!current) return;
        if (pinnedList.length >= MAX_PINNED) {
          if (props.reportError) props.reportError(t('popover.maxPinned', { count: MAX_PINNED }));
          return;
        }
        setPinnedList(function (list) {
          return list.concat([{ key: current.node.id, node: current.node, element: current.element, openedAt: current.openedAt, point: current.point, manual: null }]);
        });
        setActive(null);
      }, [pinnedList, props.reportError, t]);
      const unpinEntry = React.useCallback(function (key) {
        setPinnedList(function (list) { return list.filter(function (entry) { return entry.key !== key; }); });
        pinnedRefs.current.delete(key);
      }, []);
      const setEntryManual = React.useCallback(function (key, manual) {
        setPinnedList(function (list) {
          return list.map(function (entry) { return entry.key === key ? Object.assign({}, entry, { manual: manual }) : entry; });
        });
      }, []);
      const ensurePinnedRef = React.useCallback(function (key) {
        let ref = pinnedRefs.current.get(key);
        if (!ref) { ref = { current: null }; pinnedRefs.current.set(key, ref); }
        return ref;
      }, []);
      const onNodeContextMenu = React.useCallback(function (event, node) {
        event.preventDefault();
        event.stopPropagation();
        if (node.isRoot) return;
        closeNow(false);
        setMenu({ node: node, x: event.clientX, y: event.clientY });
      }, [closeNow]);
      /** 右键菜单：外点 / Esc / 滚动关闭；点菜单内部不关。 */
      React.useEffect(function () {
        if (!menu) return undefined;
        const close = function () { setMenu(null); };
        const onPointerDown = function (event) {
          const target = event.target;
          if (target && typeof target.closest === 'function' && target.closest('[data-daw-node-menu]')) return;
          setMenu(null);
        };
        // 命名函数表达式的名字只在函数自身内部可见；清理函数必须引用外层变量。
        const onKeyDown = function (event) { if (event.key === 'Escape') close(); };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('scroll', close, true);
        return function () {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown, true);
          document.removeEventListener('scroll', close, true);
        };
      }, [menu && menu.node.id]);
      const onNodeKeyDown = React.useCallback(function (event, node) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeNow(true);
          event.currentTarget.focus();
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          const elements = Array.prototype.slice.call(rootRef.current.querySelectorAll('[data-daw-node-id]'));
          const index = elements.indexOf(event.currentTarget);
          if (elements.length > 0 && index >= 0) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0
              : event.key === 'End' ? elements.length - 1
              : event.key === 'ArrowDown' ? Math.min(elements.length - 1, index + 1)
              : Math.max(0, index - 1);
            elements[next].focus();
            openDetails(nodes[next], elements[next], 0);
          }
          return;
        }
        if (event.key === 'ArrowRight' && node.expandable && collapsed.has(node.id)) {
          event.preventDefault();
          props.toggleBranch(node.id);
          return;
        }
        if (event.key === 'ArrowLeft' && node.expandable && !collapsed.has(node.id)) {
          event.preventDefault();
          props.toggleBranch(node.id);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          if (!node.inert) openAside({ parentSessionId: node.parentId, childSessionId: node.id, mode: node.mode });
        }
      }, [collapsed, nodes, openDetails]);

      const collapsedCounts = React.useMemo(function () {
        const counts = {};
        nodes.forEach(function (node) {
          if (node.expandable && collapsed.has(node.id)) counts[node.id] = deriveCatalog(listState, statuses, node.id).entries.length;
        });
        return counts;
      }, [nodes, collapsed, listState, statuses]);

      nodes.forEach(function (node) {
        if (!node.isRoot) noteCompletion(node, listState, statuses, node.state, now);
      });
      const flashIds = new Set(nodes.filter(function (node) {
        return node.state === 'completed' && isFreshlyCompleted(node, listState, statuses, now);
      }).map(function (node) { return node.id; }));
      if (nodes.length <= 1 && !collapsed.has(rootId)) {
        const state = deriveCatalog(listState, statuses, rootId).state;
        if (state === 'migration-required') return h('div', { className: 'dspNotice', role: 'status' }, t('panel.migration'));
        if (state === 'error') {
          return h('div', { className: 'dspError', role: 'alert' },
            h('span', null, t('catalog.failed')),
            h('button', { type: 'button', className: 'dspRetry', onClick: function () { void prepareLevel(rootId, true); } }, t('panel.refresh')),
          );
        }
        if (state !== 'ready') return h('div', { className: 'dspNotice', role: 'status' }, t('panel.loading'));
        return h('div', { className: 'dspNotice' }, hidden.size > 0 ? t('hidden.count', { count: hidden.size }) : t('panel.empty'));
      }
      const failedIds = nodes.filter(function (node) { return node.projectionState === 'error'; }).map(function (node) { return node.id; });
      return h('div', { className: 'dawGraphWrap' },
        nodes.truncated ? h('div', { className: 'dspNotice' },
          h('span', null, t('graph.truncated')),
          h('button', { type: 'button', className: 'dspLinkButton', onClick: props.onLoadMore, }, t('graph.loadMore')),
        ) : null,
        h('div', { className: 'dawGraph', ref: rootRef },
        h('svg', { className: 'dawGraphEdges', width: '100%', height: layout.height, 'aria-hidden': true },
          layout.edges.map(function (edge, index) {
            return h('path', {
              key: 'edge-' + index, d: edge.d,
              className: 'dawGraphEdge', 'data-state': edge.state,
              'data-lifted': edge.lifted ? 'true' : undefined,
              fill: 'none',
            });
          }),
        ),
        nodes.map(function (node) {
          return h(GraphNode, {
            key: node.id,
            node: node,
            rect: layout.rects[node.id],
            isCollapsed: node.expandable && collapsed.has(node.id),
            isActive: (active && active.node.id === node.id) || pinnedList.some(function (entry) { return entry.node.id === node.id; }),
            displayLabel: node.isRoot ? t('graph.start') : labelMetrics(node.label).text,
            fullLabel: node.label + ' #' + String(node.id).slice(-4),
            flash: flashIds.has(node.id),
            collapsedCount: collapsedCounts[node.id],
            t: t,
            toggleBranch: props.toggleBranch,
            openDetails: openDetails,
            closeSoon: closeSoon,
            onNodeKeyDown: onNodeKeyDown,
            onNodeContextMenu: onNodeContextMenu,
            pointerType: pointerType,
            pointerPoint: pointerPoint,
            updatePointerPoint: updatePointerPoint,
            suppressFocus: suppressFocus,
          });
        }),
        ),
        h(BodyPortal, null,
          pinnedList.map(function (entry, index) {
            return h(GraphPopover, {
              key: entry.key,
              node: entry.node, anchorElement: entry.element, openedAt: entry.openedAt, point: entry.point, listState: listState,
              pinned: true,
              onTogglePin: function () { unpinEntry(entry.key); },
              manualPosition: entry.manual,
              onManualPositionChange: function (position) { setEntryManual(entry.key, position); },
              onDragStart: function () {},
              popoverKind: 'pinned', zIndex: 1000 + index,
              statuses: statuses, t: t, onMouseEnter: cancelTimers, onMouseLeave: function () {},
              onFocus: cancelTimers, onBlur: function () {}, onClose: function () { unpinEntry(entry.key); },
              dismiss: props.dismiss, reportError: props.reportError, popoverRef: ensurePinnedRef(entry.key),
            });
          }),
          active ? h(GraphPopover, {
            node: active.node, anchorElement: active.element, openedAt: active.openedAt, point: active.point, listState: listState,
            pinned: false,
            onTogglePin: pinActive,
            manualPosition: null, onManualPositionChange: function () {},
            onDragStart: function () {},
            popoverKind: 'main', zIndex: 1050,
            statuses: statuses, t: t, onMouseEnter: cancelTimers, onMouseLeave: closeSoon,
            onFocus: cancelTimers, onBlur: closeSoon, onClose: function () { closeNow(true); },
            dismiss: props.dismiss, reportError: props.reportError, popoverRef: popoverRef,
          }) : null,
          menu ? h(NodeContextMenu, {
            node: menu.node, x: menu.x, y: menu.y, t: t,
            dismiss: props.dismiss, reportError: props.reportError,
            onClose: function () { setMenu(null); },
          }) : null,
        ),
        failedIds.length > 0 ? h('div', { className: 'dspRowError', role: 'alert' },
          h('span', null, t('catalog.failed')),
          h('button', { type: 'button', className: 'dspRetry', onClick: function () { void refreshMany(failedIds, true); } }, t('panel.refresh')),
        ) : null,
      );
    });

    function GraphPopover(props) {
      const node = props.node;
      const t = props.t;
      const now = props.openedAt === undefined ? props.now : props.openedAt;
      const listState = props.listState;
      const statuses = props.statuses;
      const anchor = props.anchorElement.getBoundingClientRect();
      const dragRef = React.useRef(null);
      (React.useLayoutEffect || React.useEffect)(function () {
        if (!props.popoverRef || !props.popoverRef.current || (anchor.width === 0 && anchor.height === 0)) return;
        const position = props.manualPosition
          ? clampPopoverPosition(props.manualPosition, props.popoverRef.current.getBoundingClientRect().width, props.popoverRef.current.getBoundingClientRect().height)
          : popoverPosition(anchor, props.point, props.popoverRef.current.getBoundingClientRect().height);
        props.popoverRef.current.style.left = position.left + 'px';
        props.popoverRef.current.style.top = position.top + 'px';
      }, [props.point && props.point.x, props.point && props.point.y, props.node.id, anchor.left, anchor.top, props.manualPosition]);
      if (anchor.width === 0 && anchor.height === 0) return null;
      const position = props.manualPosition
        ? clampPopoverPosition(props.manualPosition, props.popoverRef && props.popoverRef.current ? props.popoverRef.current.getBoundingClientRect().width : 280, props.popoverRef && props.popoverRef.current ? props.popoverRef.current.getBoundingClientRect().height : 280)
        : popoverPosition(anchor, props.point, props.popoverRef && props.popoverRef.current ? props.popoverRef.current.getBoundingClientRect().height : 280);
      const selection = node.inert ? undefined : selectionOf(listState, node.id);
      const usage = projectionValue(listState, node.id, 'tokenUsage');
      const total = tokenTotal(usage);
      const timing = projectionValue(listState, node.id, 'subagentTiming');
      const duration = timingMs(timing, node.state === 'running' ? 'running' : 'inactive', props.now);
      const created = formatRelative(node.createdAt, now, t);
      const absolute = formatCreated(node.createdAt);
      const mode = node.mode === 'external' ? t('mode.external')
        : node.mode === 'one-shot' ? t('mode.oneShot')
        : node.mode === 'unknown' ? t('mode.unknown')
        : t('mode.continuable');
      const state = node.state === 'external' ? mode
        : node.state === 'running' ? t('state.running')
        : node.state === 'completed' ? t('state.completed')
        : node.state === 'failed' ? t('state.failed')
        : t('state.idle');
      const width = position.width || 280;
      const rows = [];
      const stop = function () {
        void requestStop(node.id).then(function (result) {
          if (!result.ok) props.reportError(t('action.stop') + ': ' + result.message);
        });
      };
      const onTitlePointerDown = function (event) {
        if (!props.pinned || (event.button !== undefined && event.button !== 0)) return;
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return;
        const popover = event.currentTarget.closest('[data-daw-popover]');
        if (!popover) return;
        const rect = popover.getBoundingClientRect();
        dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      const onTitlePointerMove = function (event) {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.id || !props.onManualPositionChange) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.started && Math.abs(dx) + Math.abs(dy) < 3) return;
        if (!drag.started) {
          drag.started = true;
          if (props.onDragStart) props.onDragStart({ left: drag.left, top: drag.top });
        }
        props.onManualPositionChange({
          left: Math.max(8, Math.min(drag.left + dx, window.innerWidth - drag.width - 8)),
          top: Math.max(8, Math.min(drag.top + dy, window.innerHeight - drag.height - 8)),
        });
      };
      const onTitlePointerEnd = function (event) {
        const drag = dragRef.current;
        if (!drag || event.pointerId !== drag.id) return;
        dragRef.current = null;
        if (typeof event.currentTarget.hasPointerCapture === 'function' && event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      };
      const field = function (key, label, value, title) {
        if (value === undefined) return;
        rows.push(h('div', { key: key, className: 'dawPopoverRow', title: title },
          h('span', { className: 'dawPopoverKey' }, label),
          h('span', { className: 'dawPopoverValue' }, value),
        ));
      };
      field('created', t('detail.created'), created, absolute);
      if (selection !== undefined) {
        field('model', t('card.model'), selection.provider + ' / ' + selection.model +
          (selection.reasoningEffort ? ' · ' + selection.reasoningEffort : ''));
      }
      if (total !== undefined) field('tokens', t('token.total'), formatTokens(total, t));
      if (duration !== undefined) {
        rows.push(h('div', { key: 'duration', className: 'dawPopoverRow' },
          h('span', { className: 'dawPopoverKey' }, t('meta.durationLabel')),
          h('span', { className: 'dawPopoverValue' }, formatDuration(duration, t)),
        ));
      }
      field('mode', t('card.mode'), mode);
      return h('div', {
        id: 'daw-popover-' + node.id,
        ref: props.popoverRef,
        className: 'dawPopover',
        'data-daw-popover': props.popoverKind || 'main',
        'data-pinned': props.pinned ? 'true' : 'false',
        role: 'dialog',
        'aria-label': node.label,
        tabIndex: -1,
        style: { left: position.left + 'px', top: position.top + 'px', width: width + 'px', zIndex: props.zIndex },
        onMouseEnter: props.onMouseEnter,
        onMouseLeave: props.onMouseLeave,
        onFocus: props.onFocus,
        onBlur: props.onBlur,
        onPointerDown: function (event) { event.stopPropagation(); },
        onPointerMove: function (event) { event.stopPropagation(); },
        onPointerUp: function (event) { event.stopPropagation(); },
        onClick: function (event) { event.stopPropagation(); },
        onContextMenu: function (event) { event.stopPropagation(); },
        onKeyDown: function (event) {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            props.onClose();
          }
        },
      },
        h('div', { className: 'dawPopoverHead' },
          h('div', {
            className: 'dawPopoverTitle',
            onPointerDown: onTitlePointerDown,
            onPointerMove: onTitlePointerMove,
            onPointerUp: onTitlePointerEnd,
            onPointerCancel: onTitlePointerEnd,
            onLostPointerCapture: onTitlePointerEnd,
          }, node.label),
          h('button', {
            type: 'button', className: 'dspIconButton dawPopoverPin',
            'data-pinned': props.pinned ? 'true' : 'false',
            'aria-label': t(props.pinned ? 'popover.unpin' : 'popover.pin'),
            'aria-pressed': props.pinned === true,
            title: t(props.pinned ? 'popover.unpin' : 'popover.pin'),
            onClick: function (event) { event.stopPropagation(); props.onTogglePin(); },
          }, h(PinIcon, { size: 12 })),
          h('button', { type: 'button', className: 'dspIconButton', 'aria-label': t('popover.close'), onClick: props.onClose }, '×'),
        ),
        h('div', { className: 'dawPopoverState', 'data-state': node.state },
          h(StatusGlyph, { state: node.state }),
          h('span', null, state),
          h('span', { className: 'dawGraphId' }, '#' + String(node.id).slice(-4)),
        ),
        h('div', { className: 'dawPopoverFields' }, rows),
        total !== undefined ? h('div', { className: 'dawTokenBreakdown' },
          h('span', null, t('token.input') + ': ' + formatTokens(usage.uncachedInputTokens || 0, t)),
          h('span', null, t('token.output') + ': ' + formatTokens(usage.outputTokens || 0, t)),
          h('span', null, t('token.cacheRead') + ': ' + formatTokens(usage.cacheReadTokens || 0, t)),
          h('span', null, t('token.cacheWrite') + ': ' + formatTokens(usage.cacheWriteTokens || 0, t)),
        ) : null,
        h('div', { className: 'dawPopoverActions' },
          !node.inert && node.state === 'running'
            ? h('button', { type: 'button', className: 'dspDetailButton', onClick: stop }, h(StopIcon, { size: 10 }), t('action.stop'))
            : null,
          node.state !== 'running'
            ? h('button', {
              type: 'button', className: 'dspDetailButton', 'data-danger': 'true',
              onClick: function () { props.dismiss(node.id); props.onClose(); },
            }, h(TrashIcon, { size: 11 }), t('action.clear'))
            : null,
        ),
      );
    }

    /* ------------------------------------------------------------------ */
    /* 插件入口                                                            */
    /* ------------------------------------------------------------------ */

    return {
      // 只声明真正必需、且客户端一定提供的服务。
      // `remote` / `uiWorkspace` / `timer` 是**可选**依赖，绝不能写进 inject：
      // Cordis 里有一个注入拿不到，整个插件纤维就不会 ACTIVE，它注册的座位会变成
      // inactive —— 座位占着格子却不渲染，表现就是右侧栏一片完全空白。
      // 这三个一律通过 ctx.get()（明确记录为 "without the inject requirement"）取用。
      inject: ['slots', 'locale', 'sessions', 'resources', 'sidebarRight', 'sidebarRightTabs'],
      apply: function (ctx) {
        PLUGIN_CTX = ctx;

        ctx.effect(function () {
          const dispose = ctx.locale.register(NS, { zh: DICT_ZH, en: DICT_EN });
          return function () { if (typeof dispose === 'function') dispose(); };
        }, 'agent-workbench: dictionaries');

        ctx.effect(function () {
          if (typeof document === 'undefined' || !document.head) return undefined;
          const tag = document.createElement('style');
          tag.setAttribute('data-plugin-css', 'dsh-agent-workbench');
          tag.textContent = CSS;
          document.head.appendChild(tag);
          return function () { if (tag.parentNode) tag.parentNode.removeChild(tag); };
        }, 'agent-workbench: stylesheet');

        // subagent 浮窗任意边框缩放热区（仅浏览器环境安装；卸载即清理）。
        ctx.effect(function () {
          return installFloatResize();
        }, 'agent-workbench: float resize');

        ctx.effect(function () {
          return ctx.resources.register({
            protocol: PROTOCOL,
            async *open(address, openCtx) {
              yield { ok: true, value: { sessionId: parsePanelAddress(address) } };
              if (openCtx && openCtx.signal) {
                await new Promise(function (resolve) {
                  if (openCtx.signal.aborted) { resolve(); return; }
                  openCtx.signal.addEventListener('abort', function () { resolve(); }, { once: true });
                });
              }
            },
          });
        }, 'agent-workbench: resource protocol');

        // 同时接受资源地址与引导页的页面地址（sidebar://<kind>）。
        ctx.effect(function () {
          return ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            patterns: [ADDRESS_PREFIX + '**', PAGE_ADDRESS],
            canOpen: function (address) {
              if (typeof address !== 'string') return false;
              if (address === PAGE_ADDRESS) return true;
              return parsePanelAddress(address) !== undefined;
            },
            title: function () { return localeT('panel.title'); },
          });
        }, 'agent-workbench: tab type');

        // 键盘快捷键：不注入 shortcuts（可选依赖），冲突只影响这条快捷键，不影响插件。
        ctx.effect(function () {
          const shortcuts = getPluginService('shortcuts');
          if (shortcuts === undefined || typeof shortcuts.register !== 'function') return undefined;
          try {
            return shortcuts.register({
              id: 'agentWorkbench.open',
              label: function () { return localeT('panel.title'); },
              aliases: ['agent workbench', '智能体工作台', 'subagents', 'subagent panel', '子智能体', '子智能体面板'],
              defaults: {
                'desktop:macos': { code: 'KeyS', modifiers: ['primary', 'shift'] },
                'desktop:windows': { code: 'KeyS', modifiers: ['primary', 'shift'] },
                'desktop:linux': { code: 'KeyS', modifiers: ['primary', 'shift'] },
                'web:macos': { code: 'KeyS', modifiers: ['primary', 'shift'] },
                'web:windows': { code: 'KeyS', modifiers: ['primary', 'shift'] },
                'web:linux': { code: 'KeyS', modifiers: ['primary', 'shift'] },
              },
              regions: ['page', 'editable'],
              modals: [],
              resolve: function () {
                const sb = getPluginService('sidebarRight');
                if (sb === undefined || (typeof sb.openTab !== 'function' && typeof sb.openResource !== 'function')) return { status: 'pass' };
                return { status: 'handled', run: togglePanelForCurrentSession };
              },
            });
          } catch (e) {
            console.error('[agent-workbench] shortcut registration failed (binding conflict?):', e);
            return undefined;
          }
        }, 'agent-workbench: shortcut');

        // 标题栏紧凑入口放在原生会话面板之前；两个原生按钮及其功能均保留。
        ctx.effect(function () {
          return ctx.slots.inject('conversation.session.header.utilities', function () {
            return ctx.slots.register({
              name: 'conversation.session.header.utilities',
              id: 'agent-workbench',
              order: -11,
              locale: NS,
              label: function () { return localeT('panel.title'); },
            }, HeaderWorkbenchAction);
          });
        }, 'agent-workbench: header action');

        // subagentchat 标签菜单：把当前对话转换为独立浮动面板，支持多个对话对照。
        ctx.effect(function () {
          return ctx.slots.inject('sidebar.right.tab.menu.item', function () {
            return ctx.slots.register({
              name: 'sidebar.right.tab.menu.item',
              id: 'agent-workbench-float-subagent',
              order: 20,
              locale: NS,
              label: function () { return localeT('menu.float'); },
            }, FloatSubagentMenuItem);
          });
        }, 'agent-workbench: float subagent menu');

        ctx.effect(function () {
          return ctx.slots.inject('sidebar.right.pane.tab', function () {
            return ctx.slots.register({
              name: 'sidebar.right.pane.tab',
              key: TAB_ID,
              locale: NS,
            }, PanelTabBody);
          });
        }, 'agent-workbench: pane body');

        ctx.effect(function () {
          return function () {
            const sb = getPluginService('sidebarRight');
            if (!sb || !sb.openTabs || typeof sb.openTabs.getSnapshot !== 'function') return;
            let open;
            try { open = sb.openTabs.getSnapshot(); } catch (e) { return; }
            if (!Array.isArray(open)) return;
            open.forEach(function (entry) {
              if (!entry || entry.kind !== TAB_KIND) return;
              try {
                if (typeof sb.closeIn === 'function') sb.closeIn(entry.sessionId, entry.tabId);
                else if (typeof sb.close === 'function') sb.close(entry.tabId);
              } catch (e) { console.error('[agent-workbench] closing own tab failed:', e); }
            });
          };
        }, 'agent-workbench: close own tabs on unload');
      },
    };
  },
});
