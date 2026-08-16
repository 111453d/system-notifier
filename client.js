// system-notifier — 浏览器(Client)半边:轮次完成 / 审批 / 提问 系统桌面通知
//
// 实现参照 github.com/bill9109/dsh-web-ui-notify(0.1.3),针对当前 DSH
// (0.1.0-rc.6) 的 client API 做了适配:
//   1. sessions.list.getSnapshot() 返回 { ids, byId, current } —— 与社区版一致;
//      (曾误用 items 字段导致列表恒空、seenTurns 被误清、轮次永远被 baseline
//      吸收而不通知,2026-08-16 已修正)
//   2. 会话标题字段是 byId[sid].displayTitle —— 与社区版一致。
// 其余(snapshot.turnEnds/nodes/pending、PendingWait、Notification API)均一致。
//
// 通过 package.json 的 dsh.client 声明被 dsh-client-modules 扫描,以
// window.__ModuleLoader__.load({ id, factory }) 格式注入浏览器。

window.__ModuleLoader__.load({
  id: "system-notifier",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    let React = require("react");

    const NS = "system-notifier";
    const SUMMARY_MAX = 80;
    const SESSION_LABEL_MAX = 40;

    // ── 文案(参照社区 locales.ts,键集一致) ──────────────────────
    const zh = {
      'settings.title': '桌面通知',
      'settings.description': '当工具需要审批、向你提问、或轮次完成，而你正在浏览其他标签页时，弹出系统通知提醒你。',
      'settings.status.granted': '已开启',
      'settings.status.denied': '已被浏览器阻止',
      'settings.status.default': '未授权',
      'settings.status.unsupported': '浏览器不支持',
      'settings.request': '开启桌面通知',
      'notify.approval.title': '需要审批',
      'notify.approval.body': '工具 {toolName} 请求越权执行',
      'notify.question.title': '需要你的回答',
      'notify.question.bodyGeneric': 'Agent 有一个问题需要你回答',
      'notify.turn.title': '轮次完成',
      'notify.turn.body': '第 {turn} 轮已完成',
      'notify.sessionDone.title': '会话完成',
      'notify.other.done.body': '该会话已完成，可以切回查看',
    };
    const en = {
      'settings.title': 'Desktop notifications',
      'settings.description': 'Show a system notification when a tool needs approval, asks you a question, or a turn finishes while you are on another tab.',
      'settings.status.granted': 'On',
      'settings.status.denied': 'Blocked by the browser',
      'settings.status.default': 'Not granted',
      'settings.status.unsupported': 'Not supported',
      'settings.request': 'Enable desktop notifications',
      'notify.approval.title': 'Approval required',
      'notify.approval.body': 'Tool {toolName} requests privileged execution',
      'notify.question.title': 'Your answer is needed',
      'notify.question.bodyGeneric': 'The agent has a question for you',
      'notify.turn.title': 'Turn finished',
      'notify.turn.body': 'Turn {turn} completed',
      'notify.sessionDone.title': 'Session finished',
      'notify.other.done.body': 'This session finished — switch over to see the result',
    };

    // ── 通知 helpers(参照社区 notify.ts) ────────────────────────
    // "页面在后台"判定:不可见 或 窗口失去焦点。
    // 仅靠 visibilityState 时,应用窗口(PWA/独立窗口)模式下切到别的应用,
    // 窗口未最小化、visibilityState 仍为 visible,通知不会触发;
    // 加上 document.hasFocus() 判断后,窗口失去焦点同样视为"用户不在看"。
    function hiddenNow() {
      if (typeof document === "undefined") return false;
      if (document.visibilityState === "hidden") return true;
      if (typeof document.hasFocus === "function" && !document.hasFocus()) return true;
      return false;
    }
    function notificationUsable() {
      return typeof Notification !== "undefined" && Notification.permission === "granted";
    }
    function permissionState() {
      if (typeof Notification === "undefined") return "unsupported";
      return Notification.permission;
    }
    function withClickFocus(notification, onOpen) {
      notification.onclick = () => {
        window.focus();
        onOpen();
        notification.close();
      };
      return notification;
    }
    function titled(kindTitle, label) {
      return label === "" ? kindTitle : label + " · " + kindTitle;
    }
    // ── 通知生命周期:完成类等焦点后倒计时,交互类处理后倒计时 ──────
    const DONE_DISMISS_MS = 3000;      // 完成类:页面获得焦点后多久自动关闭
    const INTERACT_DISMISS_MS = 5000;  // 交互类:用户处理后多久自动关闭
    /** tag → { notification, kind };kind: 'done' | 'interactive' */
    const liveNotifications = new Map();
    /** 完成类倒计时(页面失焦时取消,重新聚焦重新计时) */
    let dismissTimer = null;
    /** 交互类倒计时:tag → timerId(用户已处理,等待自动关闭) */
    const interactiveTimers = new Map();

    function scheduleDoneDismiss() {
      if (dismissTimer !== null) return;
      dismissTimer = setTimeout(() => {
        dismissTimer = null;
        for (const [tag, entry] of liveNotifications) {
          if (entry.kind !== "done") continue;
          try { entry.notification.close(); } catch (e) { /* noop */ }
        }
      }, DONE_DISMISS_MS);
    }
    function cancelDoneDismiss() {
      if (dismissTimer !== null) {
        clearTimeout(dismissTimer);
        dismissTimer = null;
      }
    }

    function show(title, body, tag, target, kind) {
      try {
        const n = new Notification(title, { body, tag, requireInteraction: true });
        withClickFocus(n, target.onOpen);
        liveNotifications.set(tag, { notification: n, kind: kind || "done" });
        n.onclose = () => { liveNotifications.delete(tag); };
        return n;
      } catch (e) {
        console.error("[system-notifier] notification failed:", e);
        return undefined;
      }
    }
    // 审批 / 提问通知(社区 fireNotification)
    function fireNotification(wait, t, target) {
      const title = wait.kind === "approval"
        ? t("notify.approval.title")
        : t("notify.question.title");
      let body;
      if (wait.kind === "approval") {
        const reason = wait.payload && wait.payload.reason;
        const toolName = wait.payload && wait.payload.toolName;
        body = (reason && reason !== "")
          ? reason
          : t("notify.approval.body", { toolName: toolName || "" });
      } else {
        const first = wait.payload && wait.payload.questions && wait.payload.questions[0];
        body = (first && first.question && first.question !== "")
          ? first.question
          : t("notify.question.bodyGeneric");
      }
      const tag = wait.sessionId + ":" + wait.key;
      return show(titled(title, target.label), body, tag, target, "interactive");
    }
    // 轮次完成通知(社区 fireTurnNotification;tag 由调用方带会话 id,防跨会话替换)
    function fireTurnNotification(turn, summary, t, target) {
      const body = (summary !== undefined && summary !== "")
        ? summary
        : t("notify.turn.body", { turn: String(turn) });
      return show(titled(t("notify.turn.title"), target.label), body, target.tag, target, "done");
    }
    // 后台会话整体完成(社区 fireSessionDoneNotification)
    function fireSessionDoneNotification(t, target) {
      return show(titled(t("notify.sessionDone.title"), target.label), t("notify.other.done.body"), target.tag, target, "done");
    }

    // ── 轮次摘要提取(社区 turnSummaryOf:最后一个 assistant 节点的文本块) ──
    function turnSummaryOf(nodes, turn) {
      let text = "";
      for (const node of nodes) {
        if (node.kind !== "assistant" || node.turn !== turn) continue;
        let joined = "";
        for (const block of node.blocks) {
          if (block.kind === "text") joined += block.text;
        }
        if (joined !== "") text = joined;
      }
      if (text === "") return undefined;
      const trimmed = text.replace(/\s+/gu, " ").trim();
      return trimmed.length > SUMMARY_MAX ? trimmed.slice(0, SUMMARY_MAX) + "…" : trimmed;
    }

    // ── 诊断探针(排障用):模块级共享,组件与 apply 都读它 ────────
    const diag = {
      applyOk: true, current: null, binding: false, openState: null,
      turnEnds: 0, seen: 0, listItems: 0, pending: 0,
      lastReason: "none", lastFire: null, notifyCount: 0, initError: null,
    };

    // ── 设置行组件(社区 NotificationSettingsRow,JSX-free + 内联样式) ──
    function statusKey(state) {
      switch (state) {
        case "granted": return "settings.status.granted";
        case "denied": return "settings.status.denied";
        case "default": return "settings.status.default";
        case "unsupported": return "settings.status.unsupported";
        default: return "settings.status.default";
      }
    }
    function NotificationSettingsRow(props) {
      const t = (props && props.t) || ((k) => k);
      const [state, setState] = React.useState(permissionState);
      const request = async () => {
        if (typeof Notification === "undefined") return;
        const next = await Notification.requestPermission();
        setState(next);
      };
      const rowStyle = { borderBottom: "1px solid var(--dsw-alias-border-l2)", alignItems: "center", gap: "8px", padding: "16px 0", display: "flex" };
      const rowTextStyle = { flexDirection: "column", flex: 1, gap: "4px", minWidth: 0, paddingRight: "48px", display: "flex" };
      const titleStyle = { color: "var(--dsw-alias-label-primary)", fontSize: "14px", fontWeight: 400, lineHeight: "22px" };
      const descStyle = { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", fontWeight: 400, lineHeight: "18px" };
      const statusStyle = { color: "var(--dsw-alias-label-secondary)", fontSize: "12px", fontWeight: 400, lineHeight: "18px" };
      const buttonStyle = { background: "var(--dsw-alias-bg-module-platform)", height: "36px", font: "inherit", color: "var(--dsw-alias-label-primary)", cursor: "pointer", border: "none", borderRadius: "18px", alignItems: "center", gap: "12px", padding: "0 14px", fontSize: "14px", lineHeight: "22px", display: "inline-flex" };
      const showButton = state !== "granted" && state !== "unsupported";
      // 诊断行:排障时把触发现场暴露出来(正常使用可忽略)
      const diagText = (function () {
        try {
          return "diag: " + JSON.stringify(diag);
        } catch (e) { return "diag unavailable"; }
      })();
      const diagStyle = { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)", fontFamily: "monospace", whiteSpace: "pre-wrap", wordBreak: "break-all" };
      return React.createElement(
        "div", { style: rowStyle },
        React.createElement(
          "div", { style: rowTextStyle },
          React.createElement("div", { style: titleStyle }, t("settings.title")),
          React.createElement("div", { style: descStyle }, t("settings.description")),
          React.createElement("div", { style: statusStyle }, t(statusKey(state))),
          React.createElement("div", { style: diagStyle }, diagText)
        ),
        showButton
          ? React.createElement("button", { type: "button", style: buttonStyle, onClick: () => { void request(); } }, t("settings.request"))
          : null
      );
    }

    // ── 插件体(社区 apply,适配 items 形状) ───────────────────────
    exports.inject = ["slots", "sessions", "locale"];

    exports.apply = function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "system-notifier: dictionaries");
      const t = ctx.locale.bind(NS);
      const sessions = ctx.sessions;


      // 已通知去重:wait-key / 会话完成 / 已见轮次
      const notified = new Set();
      const completedNotified = new Set();
      const seenTurns = new Map();
      let unsubSession;
      let watched;

      // 会话显示名(byId 快照;displayTitle 是宿主投影的标题,与社区版一致)
      const labelOf = (sid) => {
        const list = sessions.list.getSnapshot();
        const summary = list.byId ? list.byId[sid] : undefined;
        const label = (summary && summary.displayTitle) || sid;
        return label.length > SESSION_LABEL_MAX ? label.slice(0, SESSION_LABEL_MAX) + "…" : label;
      };

      // 点击通知:聚焦窗口并打开对应会话(会话仍在列表中才打开)
      const openOf = (sid) => () => {
        const list = sessions.list.getSnapshot();
        if (list.byId && list.byId[sid] !== undefined) sessions.open(sid);
      };

      // 当前会话的轮次完成扫描(try/catch 防异常外泄到订阅派发器)
      const scan = () => {
        try {
          const current = sessions.list.getSnapshot().current;
          diag.current = current;
          if (current === undefined) { diag.lastReason = "no-current"; return; }
          const binding = sessions.binding(current);
          diag.binding = binding !== undefined && binding.session !== undefined;
          if (!diag.binding) { diag.lastReason = "no-binding"; return; }
          const snapshot = binding.session.getSnapshot();
          if (!snapshot || typeof snapshot !== "object") { diag.lastReason = "bad-snapshot"; return; }
          const turnEnds = snapshot.turnEnds;
          if (!turnEnds || typeof turnEnds.keys !== "function") { diag.lastReason = "bad-turnEnds"; return; }
          diag.openState = snapshot.openState;
          diag.turnEnds = turnEnds.size;
          if (snapshot.openState !== "open") { diag.lastReason = "not-open:" + snapshot.openState; return; }
          let turns = seenTurns.get(current);
          if (turns === undefined) {
            turns = new Set(turnEnds.keys());
            seenTurns.set(current, turns);
            diag.seen = turns.size;
            diag.lastReason = "baseline-absorbed";
            return;
          }
          diag.seen = turns.size;
          // 保留上限:防单会话轮次过多时集合无限增长(turnEnds 只增不重放,裁剪安全)
          if (turns.size > 200) {
            const all = Array.from(turns);
            turns = new Set(all.slice(all.length - 200));
            seenTurns.set(current, turns);
          }
          let fired = false;
          for (const turn of turnEnds.keys()) {
            if (turns.has(turn)) continue;
            turns.add(turn);
            const h = hiddenNow();
            const u = notificationUsable();
            if (h && u) {
              diag.lastReason = "fired:" + turn;
              diag.lastFire = Date.now();
              diag.notifyCount += 1;
              fired = true;
              fireTurnNotification(turn, turnSummaryOf(snapshot.nodes, turn), t, {
                label: labelOf(current), onOpen: openOf(current),
                tag: "turn:" + current + ":" + turn,
              });
            } else {
              diag.lastReason = "skip:hidden=" + h + ",usable=" + u + ",turn=" + turn;
            }
          }
          if (!fired && diag.lastReason.indexOf("skip") !== 0) diag.lastReason = "no-new-turn";
        } catch (e) {
          diag.initError = String((e && e.message) || e);
          console.error("[system-notifier] scan failed:", e);
        }
      };

      // 列表扫描:后台会话的审批/提问 + 整体完成(try/catch 防异常外泄)
      const scanList = () => {
        try {
          const list = sessions.list.getSnapshot();
          const ids = list.ids || [];
          const byId = list.byId || {};
          const current = list.current;
          diag.listItems = ids.length;
          const liveKeys = new Set();
          const liveSids = new Set();
          for (const sid of ids) {
            const summary = byId[sid];
            if (summary === undefined) continue;
            liveSids.add(sid);
            // 有等待交互的会话(trigger),等待内容从会话快照读取
            if (summary.pendingInteraction !== undefined) {
              const binding = sessions.binding(sid);
              if (binding !== undefined && binding.session !== undefined) {
                const pending = binding.session.getSnapshot().pending;
                diag.pending = Array.isArray(pending) ? pending.length : 0;
                if (Array.isArray(pending)) {
                  for (const wait of pending) {
                    const key = sid + ":" + wait.key;
                    liveKeys.add(key);
                    if (notified.has(key)) continue;
                    notified.add(key);
                    if (hiddenNow() && notificationUsable()) {
                      fireNotification(wait, t, { label: labelOf(sid), onOpen: openOf(sid) });
                    }
                  }
                }
              }
            }
            // 后台会话整体完成(每会话一次;标志消失可再次通知)
            if (sid !== current && summary.completed === true) {
              if (!completedNotified.has(sid)) {
                completedNotified.add(sid);
                if (hiddenNow() && notificationUsable()) {
                  fireSessionDoneNotification(t, {
                    label: labelOf(sid), onOpen: openOf(sid), tag: sid + ":done",
                  });
                }
              }
            } else if (summary.completed !== true) {
              completedNotified.delete(sid);
            }
          }
          // notified 只保留仍挂起的 key(wait 解决即释放,集合有界)
          for (const key of notified) {
            if (!liveKeys.has(key)) notified.delete(key);
          }
          // 交互类:不在 pending 里的通知 = 用户已在页面处理 → 倒计时后关闭;
          // 仍在 pending 的则取消已排的关闭(防误关)
          for (const [tag, entry] of liveNotifications) {
            if (entry.kind !== "interactive") continue;
            if (!liveKeys.has(tag)) {
              if (!interactiveTimers.has(tag)) {
                interactiveTimers.set(tag, setTimeout(() => {
                  interactiveTimers.delete(tag);
                  const rec = liveNotifications.get(tag);
                  if (rec) { try { rec.notification.close(); } catch (e) { /* noop */ } }
                }, INTERACT_DISMISS_MS));
              }
            } else {
              const timer = interactiveTimers.get(tag);
              if (timer !== undefined) { clearTimeout(timer); interactiveTimers.delete(tag); }
            }
          }
          // 清理离开列表的会话状态(seenTurns / completedNotified)
          for (const sid of seenTurns.keys()) {
            if (!liveSids.has(sid)) seenTurns.delete(sid);
          }
          for (const sid of completedNotified) {
            if (!liveSids.has(sid)) completedNotified.delete(sid);
          }
        } catch (e) {
          console.error("[system-notifier] scanList failed:", e);
        }
      };

      // 当前会话切换时重订阅快照
      const watchCurrent = () => {
        const current = sessions.list.getSnapshot().current;
        if (current === watched) return;
        if (unsubSession) { unsubSession(); unsubSession = undefined; }
        watched = current;
        if (current === undefined) return;
        const binding = sessions.binding(current);
        if (binding === undefined || binding.session === undefined) return;
        unsubSession = binding.session.subscribe(scan);
        scan();
      };

      const unsubList = sessions.list.subscribe(() => { watchCurrent(); scanList(); });
      watchCurrent();
      scanList();
      ctx.effect(() => () => {
        unsubList();
        if (unsubSession) unsubSession();
      }, "system-notifier: session subscription");

      // 完成类通知:页面获得焦点 → 倒计时后自动关闭;失焦取消计时
      const onFocus = () => { scheduleDoneDismiss(); };
      const onBlur = () => { cancelDoneDismiss(); };
      const onVisibility = () => {
        if (typeof document === "undefined") return;
        if (document.visibilityState === "visible") scheduleDoneDismiss();
        else cancelDoneDismiss();
      };
      window.addEventListener("focus", onFocus);
      window.addEventListener("blur", onBlur);
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
      ctx.effect(() => () => {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("blur", onBlur);
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
        cancelDoneDismiss();
        for (const timer of interactiveTimers.values()) clearTimeout(timer);
        interactiveTimers.clear();
      }, "system-notifier: notification lifecycle");

      // 设置 → 通用 的授权行(浏览器要求用户手势授权通知权限)
      ctx.slots.inject("settings.general.item", () => ctx.slots.register(
        {
          name: "settings.general.item",
          id: "system-notifier",
          order: 30,
          locale: NS,
        },
        NotificationSettingsRow
      ));
    };

    return module.exports;
  }
});
