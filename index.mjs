// system-notifier — DSH 静态插件(Host 半边)。
//
// 通知逻辑已迁移到浏览器(Client)半边(client.js,浏览器 Notification API):
// 轮次完成 / 审批 / 提问时,在页面隐藏时弹系统桌面通知,点击可跳回会话。
//
// Host 半边保留为加载占位:作为 loader entry 存在,其 package.json 的
// `dsh.client` 声明让 dsh-client-modules 扫描到 client.js 并注入浏览器页面。
//
// 迁移原因(2026-08):原 Host 实现依赖 ctx.shell + notify-send,
// 插件 apply 时 ctx.get("shell") 可能未就绪而静默退出,且依赖进程桌面会话;
// 浏览器方案与页面绑定,更贴合"浏览其他窗口时被提醒"的场景。

const name = "system-notifier";

/** Host 半边无行为(no-op)。 */
function apply() {
  // 所有行为在浏览器半边(client.js)。
}

export { apply, name };
