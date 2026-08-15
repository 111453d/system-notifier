// system-notifier — DSH 静态插件(Host 半边)。
//
// 需求:只在任务**完成**时发送系统(桌面)通知;消息**发送**时不通知。
//
// 实现:监听 agent 状态事件(`agent/status` 变为 `idle`),通过 ctx.shell
// 执行 `notify-send` 发送桌面通知。
//
// 为什么监听 agent/status 而不是 agent/turn-stopping:
//   dsh-agent-loop 源码显示 turn-stopping 只在"有 step 执行后的结束"路径
//   发出;会话**自行结束**(首轮无消息直接 return)、max-tokens 断流后无
//   后续、blocked 等路径都不触发它。而 agent/status 的 running → idle 在
//   所有结束路径上都会发出(setPhase 无条件 emit),既能覆盖正常完成,
//   也能覆盖自行结束。消息发送时状态是 idle → running,不通知。

const name = "system-notifier";

/** Host plugin body. */
function apply(ctx) {
  // ── 配置 ──────────────────────────────────────────────────
  // 只通知指定会话:填入会话 id 字符串;null = 通知所有会话
  const ONLY_SESSION = null;

  // 用 ctx.get 检查 shell 服务(弱依赖;不可用时只记日志,不阻塞事件流)
  const shell = ctx.get("shell");
  if (shell === undefined) {
    console.error("[notify] shell service NOT available — no notifications will fire");
    return;
  }

  // shell 单引号转义(防止内容里的特殊字符破坏命令)
  const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

  // 发送系统通知;失败只记日志,绝不影响事件流
  const notify = (title, body, urgency) => {
    const command = "notify-send -u " + shq(urgency) + " " + shq(title) + " " + shq(body);
    const spec = shell.resolve({ command, timeoutMs: 5000 });
    return shell.run(spec)
      .then((result) => {
        if (result.exitCode !== 0) console.warn("[notify] exit " + result.exitCode + " stderr: " + result.stderr.text);
      })
      .catch((error) => console.error("[notify] failed:", error));
  };

  const want = (agentId) => ONLY_SESSION === null || ONLY_SESSION === agentId;

  // 「完成」通知:agent 状态回到 idle = 回合(含自行结束)真正结束。
  // 5 秒防抖:同一 agent 短时间内不重复通知。
  const lastIdleAt = new Map();
  ctx.on("agent/status", (payload) => {
    const { agent, status } = payload;
    if (status !== "idle") return;
    if (!want(agent.id)) return;
    const now = Date.now();
    const prev = lastIdleAt.get(agent.id) || 0;
    if (now - prev < 5000) return;
    lastIdleAt.set(agent.id, now);
    notify("✅ 任务已完成", "会话 " + agent.id.slice(0, 8) + " 已结束回合", "critical");
  });
}

export { apply, name };
