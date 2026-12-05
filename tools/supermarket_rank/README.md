# 中国超市 Top100 企业查询

仅整理榜单事实字段，不转载表格图片、附件或新闻原文。中国超市榜与中国连锁榜各自保存数据。2026 版按发布年命名、统计 2025 年；此前各版以统计年命名。销售规模的入库单位是万元，前台用亿元。允许原榜并列，排序不能重新计算榜单名次。

## 数据复核

- 2026：[转录一](https://resource.emagecompany.com/trading/2026supermarket100.html)；[转录二](https://m.maigoo.com/news/751620.html)；协会原发布见当年 JSON 索引。
- 2024：[转录一](https://resource.emagecompany.com/trading/2024supermarket100.html)；[转录二](https://m.maigoo.com/news/738460.html)；协会原发布见当年 JSON 索引。
- 2023：[转录一](https://resource.emagecompany.com/trading/2023supermarket100.html)；[转录二](https://m.maigoo.com/news/704539.html)；协会原发布见当年 JSON 索引。
- 2022：[转录一](https://resource.emagecompany.com/trading/2022supermarket100.html)；[转录二](https://m.maigoo.com/news/672803.html)；协会原发布见当年 JSON 索引。
- 2021：[转录一](https://resource.emagecompany.com/trading/2021supermarket100.html)；[转录二](https://m.maigoo.com/news/636211.html)；协会原发布见当年 JSON 索引。
- 2020：[转录一](https://resource.emagecompany.com/trading/2020supermarket100.html)；[转录二](https://m.maigoo.com/news/601966.html)；协会原发布见当年 JSON 索引。
- 2026：600 条跨年记录中的最新一期共 100 条，逐行合计 8,854.7512 亿元、21,027 家门店，与协会公布的圆整规模一致。同比以协会公布的可比样本为准，不用两个完整名单的差值替代。
- 2024：第 96 名采用 [FoodTalks 对照表](https://www.foodtalks.cn/news/57874) 和转录一一致的“中国顺客隆控股有限公司”，不采用另一转录中的冲突主体称谓。品牌和规模、门店数一致。
- 2023：转录一第 82 名有两家，数值一致；另一转录表以序号排列，误将第二家列作 83，另有字形转录差异。采用 [嗨特购的同期名次旁证](https://finance.sina.com.cn/tech/roll/2024-09-14/doc-incpaxkq4924264.shtml) 及 [公司全名旁证](https://paper.people.com.cn/zgcsb/pad/content/202608/24/content_30176767.html)，保留原榜并列。
- 2022：逐行合计为 93,688,697 万元，比[协会简报](https://www.ccfa.org.cn/portal/cn/xiangxi.jsp?id=444667&type=2)附告的总额多 2 万元；保持逐行数据，不人工调整。

## 检查

先执行 `node --test tools/supermarket_rank/model.test.mjs`，发布前执行 `node tools/supermarket_rank/validate-release.mjs`。必须每版恰有 100 条完整记录。
