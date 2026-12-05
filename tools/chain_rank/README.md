# 中国连锁 Top100 查询
收录 2021、2022、2023、2024 和 2026 版，各 100 家。用户确认可以使用榜单数据；仅整理字段，不转载图片或附件。保持其他榜单独立。

获得适用的数据使用许可、核对正式榜单之后，才加入 `data/index.json` 与各版次 JSON；不得使用转载方名单冒充独立核对。
- 索引：对象 `{ version: 1, editions: [...] }`；每版 `edition,dataYear,publishedYear,source,notes,file`，文件名固定 `data/<版次>.json`。
- 版次：对象 `{edition,rows}`，每条 `rank,name,salesWan,stores`，金额保留来源的含税万元原数，界面换算亿元。确实未公布的数字使用 `null`；口径例外写入备注，不自行补齐。
- 核验发布链接、原榜首尾、名次、销售额单位、门店范围与缺失标识；不把 2026 版（2025 统计）重命名为 2025 版。
- 测试：`node --test tools/chain_rank/model.test.mjs`。发布前必跑 `node tools/chain_rank/validate-release.mjs`，再在页面检查年份切换、搜索、排序、来源与手机布局。

## 首次导入复核
- 逐行比对同源的两份转录；协会页面分别列在数据索引中。只使用企业名称、名次、销售规模、门店数，不采用转录中的同比列。
- 2026 版三个转录主要差异是盒马门店数。采用[含原榜附注的转录](https://euobiz.cn/retail/china-chain-top100-2026.html)的 970，附注范围为盒马鲜生及超盒算 NB；[另一报道](https://finance.eastmoney.com/a/202606303788344827.html)亦记录 970。只取 490 时逐行汇总为 289,236 家，与协会公布约 28.97 万家不符；970 时合计 289,716 家，与附表合计及协会公告一致。
- 2026 版逐行销售规模合计较同一转录总计差 1 万元；未改动逐行数据，也不把差额强行分摊。
- 历史转录：[2024 带门店数](https://resource.emagecompany.com/trading/2024chainstores100.html) 与 [销售额复核](https://www.cnpp.cn/focus/3523319.html)；[2023](https://www.cnpp.cn/focus/521835.html) 与 [复核](https://www.maigoo.com/news/701943.html)；[2022](https://resource.emagecompany.com/trading/2022chainstores100.html) 与 [复核](https://m.maigoo.com/news/670902.html)；[2021](https://mpp.i987.com/top100-1729.html) 与 [复核](https://m.maigoo.com/news/629630.html)。
