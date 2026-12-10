# 四川民营企业 100 强榜单

查询页展示四川省工商联发布的综合民营企业百强，不混入制造业、服务业等专项榜。包含 2021–2026 六个完整版次，每版 100 家；版次对应发布年份，数据为前一年度。所有版次收录原始名次、企业名与营收总额（万元正整数）；2026 版以同批分榜及逐企公开证据补充注册地，不补行业；2022 版不填行业。其余版次的注册地/行业只取同版资料。2026 年注册地核对依据见 `data/2026-city-evidence.json`。每版页内保留发布资料链接，仓库不托管来源图片。

## 首次录入复核

- 2026：[发布机构](https://www.sctyzx.gov.cn/tzzx/202610/54322770.html)，[四川日报集团原榜报道](https://sichuan.scol.com.cn/ggxw/202610/83338600.html)，[转录一](https://resource.emagecompany.com/sichuan/2026sichuanmy100.html)与[转录二](https://www.maigoo.com/news/755800.html)逐行名次、名称与营收相同，合计约 1.72 万亿元、末名约 40.1 亿元。
- 2025：[全国工商联报道](https://www.acfic.org.cn/gdgslgz/sc/bjgslgz/202511/t20251107_322405.html)，[转录一](https://resource.emagecompany.com/sichuan/2025sichuanmy100.html)与[转录二](https://www.cnpp.cn/focus/3530324.html)逐行营收、注册地相同，五处名称异字按公开企业名称处理（例如[成都云图控股年报](https://disc.static.szse.cn/disc/disk03/finalpage/2026-04-15/ca4585f1-4792-4b44-873a-a3131dad62c6.PDF#page=33)）。
- 2024：[四川统一战线原榜](https://www.sctyzx.gov.cn/tzzx/202410/54310133.html)，[转录](https://resource.emagecompany.com/sichuan/2024sichuanmy100.html)，逐行总计与[官方发布稿](https://www.sctyzx.gov.cn/tzzx/202410/54310159.html)的 18,914.10 亿元吻合。
- 2023：[原发布消息](https://www.acfic.org.cn/gdgslgz/sc/bjgslgz/202311/t20231109_296181.html)，[转录一](https://resource.emagecompany.com/sichuan/2023scmy100qiang.html)与[转录二](https://www.maigoo.com/news/691276.html)逐行核对；末名两转录均有漏字，按[企业官网](https://schongdagroup.com/)核正。
- 2022：[全国工商联报道](https://www.acfic.org.cn/gdgslgz/sc/bjgslgz/202211/t20221121_296152.html)，[转录一](https://resource.emagecompany.com/sichuan/2022sichuanmy100.html)与[转录二](https://www.maigoo.com/news/651192.html)逐行名次、企业、注册地与营收相同。
- 2021：[四川日报集团原榜报道](https://sichuan.scol.com.cn/ggxw/202110/58305965.html)，[转录](https://www.maigoo.com/news/605942.html)，逐行合计与[发布会报道](https://www.scjjrb.com/2021/10/09/wap_99293148.html)的 11,533.08 亿元吻合。

以后仅为通过完整性校验并核对发布口径的 100 条数据增加版次，增加对应测试基线。运行 `node --test tools/sichuan_private_rank/model.test.mjs`。

## 复核口径

- 每版校验原榜名次 1–100 无缺项、营收按原榜次序不增、金额为整万元；主表换算为亿元，详情显示万元。六版 600 条的结构校验不等于 600 条重新对照发布原榜。
- 相邻两版按同一上榜主体比较。极米经[发行人公告的历史沿革](https://big5.sse.com.cn/site/cht/www.sse.com.cn/disclosure/listedinfo/announcement/c/new/2024-08-30/688696_20240830_022N.pdf#page=75)确认同一主体更名；[2025 年发布报道](https://cbgc.scol.com.cn/news/6931217)确认由新希望六和替换新希望控股集团申报，不承接集团名次。成都蛟龙港是原榜持续列示的共同申报项，不作单一法人归并。
- 2026 年补充项只记录注册地市州，不能用办公地址替代；证据分层详见 `data/2026-city-evidence.json`。2021–2025 按各版披露口径保留，不以最新注册地回填往年。

`_source/registration-evidence.json` 保存存在注册地口径疑点的原来源市州、比对出处和处理结论，不用于前台地区筛选或详情。未能确认的注册地不填，原版名称、名次与营收不变。
