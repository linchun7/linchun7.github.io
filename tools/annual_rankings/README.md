# 年度企业百强榜
三个独立榜单：`chain_rank`、`supermarket_rank`、`sichuan_private_rank`。来源、数据与各自校验独立；仅共用样式、交互和静态生成器。

更新某个榜单时先维护该榜的 `data/index.json` 与对应版次 JSON，并运行榜单专用校验。再运行 `node tools/annual_rankings/generate-static.mjs`，连同被更新的 HTML 一起提交。CI 检查静态页面与源文件完全一致。

正式 HTML 内含最新 100 行和历年结构化数据。不执行 JavaScript 也能阅读最新榜单；年份切换、筛选、排序在页面中执行，不另发数据请求。每版仍展示原发布链接、统计年和来源口径。
