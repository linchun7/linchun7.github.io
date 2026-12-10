# 四川企业 100 强

独立综合榜，非四川民营企业榜。首版包括 2021–2025 年版，对应 2020–2024 年营业收入。逐版数据来源在 `data/index.json` 中，地区只使用榜单原列，不补填。保存营收的整数单位为 100 元，即 0.01 万元；列表以万元呈现。历史数据只以规范化同名连接，不将母、子公司或未证实更名合并。2026 年尚未纳入。

从仓库根运行：

```sh
node tools/sichuan_enterprise_rank/generate.mjs
node tools/sichuan_enterprise_rank/generate.mjs --check
node --test tools/sichuan_enterprise_rank/model.test.mjs
```

生成最新榜单的完整静态 HTML 供无 JavaScript 和搜索索引使用。年份切换仅获取本年与上一版；详情按需获取历年文件。更新时核对协会同版名单、收入财务年、单位、排名、来源、所在地区，再重新生成静态首屏。不改现有四川民营企业榜或共享模块。
