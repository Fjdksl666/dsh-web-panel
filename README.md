# 网页面板 · dsh-web-panel

把网页托管进 DeepSeek Harness（DSH）：左侧工具栏多一个入口，点一下就在主区域打开网页，默认是 `chat.deepseek.com`。名称和网址都能在设置里改，改完立刻生效。

<p align="center">
  <img src="icon.svg" width="72" alt="网页面板图标" />
</p>

<p align="center">
  <img src="screenshots/panel.png" width="720" alt="网页面板：主区域打开 chat.deepseek.com" />
</p>

## 功能

- **一个入口**：左侧工具栏（插件、日程那一排）多出一个图标，名字默认是 **DeepSeek 网页**。
- **内置浏览器**：点开就在主区域打开网页，顶部一条细工具栏：名称、后退、前进、刷新、在系统浏览器中打开。

<p align="center">
  <img src="screenshots/panel-alt.png" width="720" alt="内置浏览器：主区域打开 chat.deepseek.com" />
</p>
- **随时改**：**设置 → 网页面板** 里改名称和网址；名称留空回到默认名字，网址留空或填错会提示，不会把面板弄坏。

<p align="center">
  <img src="screenshots/settings.png" width="720" alt="设置 → 网页面板：改名称和网址" />
</p>
- **登录态保留**：同一次运行里，面板切走再切回来，登录态还在。

<p align="center">
  <img src="screenshots/login.png" width="720" alt="网页面板：chat.deepseek.com 登录页" />
</p>

## 它是什么、不是什么

| 做 | 不做 |
|---|---|
| 用桌面端自带的 `<webview>` 显示网页 | 不碰站点接口，不构造请求，不解析响应 |
| 只向 DSH 要一份浏览器租约 | 不读、不快照 cookie / localStorage |
| 隔离配置由 DSH 主进程执行 | 不注入脚本，不改站点指纹（只从 UA 去掉 `Electron/x.y.z`） |

## 已知边界

- **只在 DSH 桌面端可用**。Web 版没有 `<webview>` 宿主，面板会显示「只能在桌面端使用」。
- **重启 DSH 需要重新登录**：租约分区是内存的，DSH 不落盘 cookie。同一次运行里，面板切走再切回来登录态还在。
- **网页独占键盘焦点**：光标在网页里时，DSH 自己的快捷键和 Esc 不生效，按键归网页。
- **站点权限一律拒绝**：摄像头、麦克风、通知、剪贴板权限、文件下载都不可用。选中文字后 `Ctrl+C` 走系统复制，正常。
- **站点弹窗**：`http(s)` 的弹窗在当前面板里打开，其它忽略。
- 只放行 `http(s)`；`file:`、`javascript:`、`data:` 之类不会进入面板。

## 安装

方式一：通过插件索引（推荐）

在 DSH 侧栏打开 **插件 → 发现**，添加索引源：

```
https://raw.githubusercontent.com/Fjdksl666/dsh-plugins-index/main/index.json
```

然后在列表里找到「网页面板」，点安装并重启 DSH。

方式二：本地目录

```
dsh plugin --profile desktop add <本仓库目录>
```

或在 **插件 → 添加插件** 里选这个目录。卸载：**插件** 页里点卸载，或 `dsh plugin --profile desktop remove dsh-web-panel`。

## 兼容性

- DSH Desktop 0.2.2 及以上（需要 `sidebar.panellist`、`main`、`settings.section`、`settings.section.icon` 这几个扩展点）。
- 只用客户端宿主能力 + 一条 bundle 记录，不依赖任何第三方包。
- 改完源码要重启 DSH 才会重新加载客户端代码。

## 许可

MIT

---

## English

A DSH plugin that opens a web page directly in the main area: one entry in the left toolbar, embedded with the desktop app's own `<webview>`. The name and address are editable in **Settings → Web panel** and take effect immediately. Desktop only; the page's sign-in state lasts until this run ends.

Install by adding the index URL above in **Plugins → Discover**, then install and restart DSH.
