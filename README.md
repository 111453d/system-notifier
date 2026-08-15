# system-notifier

DSH 静态插件(Host 半边):**只在任务完成时**发送系统(桌面)通知;消息**发送**时不通知。

| 时机 | 事件 | 通知 |
| --- | --- | --- |
| 消息发送 | `agent/status` → `running`(回合开始) | 无 |
| 任务完成 | `agent/status` → `idle`(回合真正结束,含自行结束) | ✅ 紧急优先级:任务已完成 + 会话号 |

## 为什么监听 `agent/status` 而不是 `agent/turn-stopping`

`dsh-agent-loop` 源码(`lib/index.js`)显示 `agent/turn-stopping` 只在"有 step 执行后的结束"路径发出;会话**自行结束**(首轮无消息直接 `return false`)、max-tokens 断流后无后续、blocked 等路径都**不触发**它。而 `agent/status` 的 `running → idle` 在**所有**结束路径上都会发出(`setPhase` 无条件 emit)。

## 自定义点

- **通知文案 / 紧急度**:改 `notify(...)` 调用里的标题、正文、`urgency`(`low` / `normal` / `critical`)。
- **只通知某个会话**:把 `ONLY_SESSION` 改成目标会话 id(当前为 `null` = 全部)。
- **其他平台**:
  - macOS:`osascript -e 'display notification "正文" with title "标题" sound name "Glass"'`
  - Windows:`powershell -Command "[System.Windows.Forms.MessageBox]::Show('正文','标题')"`

## 安装

在 `~/.dsh/profiles/web/cordis.patch.yml` 中挂载(或复用仓库根目录的 `cordis-patch.example.yml` 片段):

```yaml
- insert:
    - id: system-notifier
      name: system-notifier
      config: {}
```

并确保 `~/.dsh/profiles/node_modules/system-notifier` 软链接指向本目录:

```bash
ln -sfn /home/hui/code/deepseek_harness_plugins/system-notifier \
  ~/.dsh/profiles/node_modules/system-notifier
```

## 注意事项

- 通知命令在沙箱策略下若被拦截,只会记录日志,不影响任何会话事件流。
- 插件会收到**进程内所有会话**的 `agent/status`(除非设置 `ONLY_SESSION`),包括子 agent 的回合;如觉得打扰可配置过滤。
- `notify-send` 依赖桌面通知守护进程;无头(Headless)部署不会弹出通知,但命令仍会执行。
