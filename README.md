# system-notifier

DSH 静态插件:**轮次完成 / 审批 / 提问时弹出浏览器系统桌面通知**(Client 半边,浏览器 Notification API)。

> 2026-08 迁移:原 Host 实现(agent/status + notify-send)因插件 apply 时 `ctx.get("shell")` 可能未就绪而静默退出,且依赖 DSH 进程的桌面会话环境,已废弃。现采用社区方案(参照 [bill9109/dsh-web-ui-notify](https://github.com/bill9109/dsh-web-ui-notify)):通知由浏览器发出,与页面绑定——**DSH 页面在后台、你在其他窗口时**也能收到系统通知,点击通知直接跳回对应会话。

## 通知时机

| 时机 | 内容 |
| --- | --- |
| 当前会话每轮完成 | 该轮最终回答摘要(80 字内,纯工具轮显示轮次号) |
| 工具需要审批 | 审批原因或工具名 |
| DSH 提问 | 问题原文 |
| 后台会话整体完成 | 「该会话已完成,可以切回查看」 |

仅当**页面处于后台**(`document.visibilityState === "hidden"`)时通知;同一事件只通知一次,断线重连不重复。

## 授权(必须,一次性)

浏览器要求通知权限必须由用户手势触发:

1. 打开 **设置 → 通用 → 桌面通知**,点 **开启桌面通知**;
2. 浏览器弹出询问,选**允许**,状态变为「已开启」;
3. 若之前拒绝过,去浏览器站点设置里把 DSH 站点的通知权限改回「允许」。

## 安装(挂载方式不变)

通过 `~/.dsh/profiles/web/cordis.patch.yml` 挂载(已有 `system-notifier` 条目),软链接:

```bash
ln -sfn /home/hui/code/deepseek_harness_plugins/system-notifier \
  ~/.dsh/profiles/node_modules/system-notifier
```

**改动生效**:修改本目录代码后,重启 web 进程并硬刷新浏览器页面(client 模块在启动时扫描)。

## 结构与实现说明

```
system-notifier/
├── index.mjs     Host 半边:no-op 占位(loader entry)
├── client.js     浏览器半边:通知逻辑(window.__ModuleLoader__ 格式)
├── package.json  dsh.client 声明(platform: web)+ exports["./client"]
└── README.md
```

- `dsh-client-modules` 扫描 loader entries 中声明 `dsh.client` 的包,通过 `/plugins/system-notifier/client.js` 注入页面;
- 通知依赖:`sessions.list` 快照(items)、当前会话 snapshot(`turnEnds`/`nodes`/`pending`)、`Notification` API;
- 适配说明:社区版(0.1.3)基于 20260812 snapshot 的 `list.ids`/`byId` 形状,当前 DSH(0.1.0-rc.6)为 `list.items` + `entry.title`,本实现已适配。

## 故障排查

| 症状 | 解决 |
| --- | --- |
| 没有通知 | 设置 → 通用 开关为「已开启」、站点权限为「允许」;且必须**切到别的标签页**才通知 |
| 设置里没有该行 | 重启 web + 硬刷新;`curl http://127.0.0.1:9999/plugins/system-notifier/client.js` 确认被 serve |
| 重启后失效 | 浏览器可能重置站点权限,重新授权 |
| 「已被浏览器阻止」 | 去浏览器站点设置改回「允许」,按钮无效 |
