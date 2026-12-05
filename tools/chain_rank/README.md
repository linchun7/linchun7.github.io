# 中国连锁 Top100 查询
本分支是待数据的查询版，不是正式档案页的替代发布。保持其他榜单独立。

获得适用的数据使用许可、核对正式榜单之后，才加入 `data/index.json` 与各版次 JSON；不得使用转载方名单冒充独立核对。
- 索引：对象 `{ version: 1, editions: [...] }`；每版 `edition,dataYear,publishedYear,source,notes,file`，文件名固定 `data/<版次>.json`。
- 版次：对象 `{edition,rows}`，每条 `rank,name,salesWan,stores`，金额保留来源的含税万元原数，界面换算亿元。确实未公布的数字使用 `null`；口径例外写入备注，不自行补齐。
- 核验发布链接、原榜首尾、名次、销售额单位、门店范围与缺失标识；不把 2026 版（2025 统计）重命名为 2025 版。
- 测试：`node --test tools/chain_rank/model.test.mjs`。发布前必跑 `node tools/chain_rank/validate-release.mjs`，再在页面检查年份切换、搜索、排序、来源与手机布局。现阶段没有正式数据，不允许合并上线。
