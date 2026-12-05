/**
 * 宿主侧的占位入口。
 *
 * 这个插件不需要任何 Host 能力：网页由桌面端自带的 <webview> 承载，
 * 名称/网址存在客户端 localStorage 里。所以这里只提供一条可被 Loader
 * 装载的空记录，真正的界面在 client.js。
 */
export function apply() {}
