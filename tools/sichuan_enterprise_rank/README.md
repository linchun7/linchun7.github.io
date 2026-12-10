# 四川企业 100 强

独立综合榜，非四川民营企业榜。首版包括 2021–2025 年版，对应 2020–2024 年营业收入。逐版数据来源在 `data/index.json` 中，各版前台均只显示经核实的「注册地」，未知存为 null；2024、2025 原榜「所在地」及名次与财务数字均保留，原所在地另存为 sourceCity，不作为前台注册地。保存营收的整数单位为 100 元，即 0.01 万元；列表以万元呈现。历史数据按规范化同名及逐项核证的原榜异写连接，不将母、子公司或未证实更名合并。2026 年尚未纳入。

从仓库根运行：

```sh
node tools/sichuan_enterprise_rank/generate.mjs
node tools/sichuan_enterprise_rank/generate.mjs --check
node --test tools/sichuan_enterprise_rank/model.test.mjs
```

生成最新榜单的完整静态 HTML 供无 JavaScript 和搜索索引使用。年度切换及历史详情直接使用静态内嵌数据。更新时核对协会同版名单、收入财务年、单位、排名、来源、所在地区，再重新生成静态首屏。不改现有四川民营企业榜或共享模块。

## 网页与跨年口径

与四川民营企业100强复用银行榜的 CSS、排序图标、工具栏和移动端适配，不复用民企地区回填或亿元显示口径。首页预渲染最新100条，五版原始数据高精度内嵌，查询、换年和详情不再请求年度 JSON。更新数据后运行生成器；源数据及完整原榜来源仍保留。

2024 第26名原榜名保留「成都世纪贸易有限公司」；同财年四川服务业民营榜以「成都京东世纪贸易有限公司」列3,759,780万元，与本榜3,759,780.54万元的公布精度吻合，成都榜附件及交易所京东披露也用完整法名。只给2024这条原榜写法建立人工核实关联，不视为工商更名。
- 2024综合榜：https://sichuan.scol.com.cn/ggxw/202409/82616541.html
- 同期另一榜发布：https://www.sctyzx.gov.cn/tzzx/202410/54310159.html
- 成都百强附件，PDF p3：https://aimg8.dlssyht.cn/u/2105407/ueditor/file/1053/2105407/1731422907847262.pdf#page=3
- 交易所披露，PDF p34：https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2025-07-21/243418_20250721_FQEE.pdf#page=34

新的四川能源发展集团与2024原四川省能源投资集团为新设合并前后，不直接接续排名。东方电气集团与上市公司、新希望控股与新希望六和均不串联。中建三局集团西南有限公司与中建三局集团有限公司西南分公司分别保留。

## 本次补核历史名称

- 2021、2022：四川省交通建设集团股份有限公司 → 四川省交通建设集团有限责任公司。2022 年 11 月更名为四川省交通建设集团有限责任公司。 https://static.cninfo.com.cn/finalpage/2025-06-28/1224015954.PDF#page=1
- 2021、2023、2024：四川新派餐饮管理有限公司 → 四川新派餐饮管理集团有限公司。海底捞历年年报确认新旧名称属于同一家子公司。 https://www.hkexnews.hk/listedco/listconews/sehk/2026/0424/2026042401135_c.pdf#page=10
- 2021：成都城建投资管理集团有限公司 → 成都城建投资管理集团有限责任公司。同一企业在榜单和公开披露中使用了不同写法。 https://static.sse.com.cn/disclosure/bond/announcement/company/c/new/2026-04-30/244026_20260430_ZISZ.pdf#page=11
- 2021：国机重型装备集团有限公司 → 国机重型装备集团股份有限公司。早期榜单使用简写，发行人当期披露采用全称。 https://www.sinomach-he.cn/xwzx/zzxw/202412/t20241214_489414.html
- 2021：四川邦泰投资有限责任公司 → 四川邦泰投资集团有限责任公司。同一统计期的综合榜和民企榜写法不同，公布的营业收入一致。 https://www.scecea.org.cn/uploadfile/2022/1216/20221216020221558.pdf#page=4
- 新派旧名的海底捞 2024 年报：https://www1.hkexnews.hk/listedco/listconews/sehk/2025/0424/2025042400828.pdf#page=11 。邦泰对应民营榜同营收证据：https://resource.emagecompany.com/sichuan/2022sichuanmy100.html 。榜单保留原榜名称，不跨断档年度计算名次变化。

## 历史注册地

逐项证据及保留的来源见 `data/registration-evidence.json`。不以总部、办公地点或较新榜单的地区替代目标期工商注册市州；同一主体的当期证据连续时可以补齐空档，跨市迁移和口径冲突不机械回填。重新生成 HTML 后核对已核覆盖，原榜排名和营收不变。
