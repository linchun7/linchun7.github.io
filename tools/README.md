# 静态小工具开发

- 小工具在本目录原地维护；不因博客生成覆盖工具。
- 共享布局基元在 `css/tool-layout.css`，仅由明确采用的页面引用。保留页面现有交互与数据口径，CSS 内容修改后刷新对应内容哈希版本号。
- 界面改动使用项目维护技能 `linchun-tool-ui`（如维护者工作环境可用），从实际工具入口测试。此处只记录公开工具的实现入口，不另维护技能正文。
- 本地从仓库根目录启动 HTTP 服务；通过 `tools/browser-tests/tool-ui-guidelines-regression.mjs` 及既有测试验证。该测试会阻止外部请求，适用 `BASE_URL` 与 `PLAYWRIGHT_BROWSER`。
