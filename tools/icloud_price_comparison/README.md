# iCloud+ 全球价格比较

[打开价格页](https://www.linchun.com.cn/tools/icloud_price_comparison/) · [维护与排障](OPERATIONS.md)

比较 Apple 各地区 iCloud+ 当地月费及人民币参考价。价格、币种、容量和发布日期以 [Apple 英文价格页](https://support.apple.com/en-us/108047) 为准；保加利亚旧币行仍与[苹果专项公告](https://www.apple.com/legal/currency/Bulgaria-Euro-Adoption.pdf#page=1)冲突时，以公告中的欧元含税价为准。中文名称仅用人工核对的 [Apple 简体中文价格页](https://support.apple.com/zh-cn/108047) 原文，不自行翻译或猜配，缺失或不确定时保留英文。税费、付款资格和最终结算以 Apple 为准。

## 使用与数据

- 原币价未变、人民币参考价却大幅跳动时，只有该币种通过汇率异常核验才可采用；未核验的候选不会覆盖已核验的旧值。
- 默认按 200GB 人民币价升序，不存在则取首个容量。新派生人民币参考价按已解析金额和汇率的十进制值精确换算，四舍五入（half-up）到分；新参考金额不能准确保存到分时停止该轮发布并保留旧数据。原币价及税费口径不变。价格用生成器既有全精度及容差生成的全球排名，筛选不重排名；国家排序显示当前列表序号。最近通过校验的价格、人民币值、排名、最低价与历史不设展示期限，失败保留旧值和真实价格核验/汇率源日期，已发布历史与降级复用的人民币值不按新舍入口径重算。
- 静态表格与安全转义的紧凑内嵌 JSON 来自同一价格产物；校验后启用交互，启动不请求 prices.json。坏内嵌数据保留只读静态表，日期格式或包内关系异常时不启用交互；刷新按钮重新加载整页。国家、发布日期及最低价历史按需读取，页尾 Apple 来源页发布日期取最近一次已验证的官方来源快照，来源变更记录另从历史投影，图标异步加载。国家/发布日期历史经完整结构校验后只检查跨文件关系，避免再次遍历全部历史；独立公开校验入口仍完整校验两份原始输入。
- 搜索经 NFKC 规范化，支持 marketId、中英文名称、地区和完整币种代码。完整币种及常见币种中文名精确筛选；已核对的名称别名和完整 marketId 优先匹配，不从搜索词推断市场身份。URL 只保存容量、排序及地区筛选，不存搜索词；地址同步失败不阻塞交互。页面不轮询新价、不因年龄禁用价格，应用不持久缓存价格。
- 最低价换榜展示按事件发生时同一快照比较旧、新赢家：原始 `from/to` 历史事实不改，新增可选 `comparison` 保存同期报价、源提交、快照指纹与汇率时间。旧记录仅凭对应源提交补充；缺少同期证据明确标注，不以旧价或今天汇率替代。历史完整列出并列地区，首页卡片省略规则不变。人民币显示到分不改变原有全精度/存储排名判定，因此显示金额相同不一定并列。
- 国家历史与最低价历史独立；容量下架/恢复和证据缺口不造虚假涨跌，不同步的历史不推算当前涨跌。已验证最低价历史的检查时间覆盖页面快照时重复打开复用；刷新失败保留记录及真实截止时间，拒绝检查时间或检查点倒退。
- 前端不以访问者设备时间决定价格、排名或已验证历史是否可用，保留真实价格及汇率日期。采集及发布侧仍检查服务器时间、来源和工件一致性；前端保留日期格式、包内先后关系、FX 容差、完整性及历史不回退校验，不设旧价展示期限。
- 历史关闭后回到可用的原触发按钮或对应替代按钮，均不可用时回到表格工作区；旧关闭事件不抢走后来设置的焦点。鼠标/触摸只抑制国家历史按钮回焦轮廓，Tab、Enter 或无指针辅助激活恢复键盘提示，Escape 保留最近输入方式。

## 数据与代码入口

- `data/prices.json`：已核验当前价格及全球排名
- `data/history.json`、`data/minimum-history.json`：原币价格/发布日期历史、最低价账本
- `data/apple-snapshots/`：规范化 Apple JSON 证据，见[快照说明](data/apple-snapshots/README.md)
- `data/run-log.json`：最近 90 次成功运行
- `scripts/update-prices.mjs`、`data-contract.js`：生成入口及共享数据契约
- `scripts/market-registry.mjs`、`scripts/country-names.zh.json`：稳定身份及人工中文映射
- `scripts/static-page.mjs`、`scripts/render-static-page.mjs`：静态生成源

日更发布会对照 Git 中的上一版，逐项核对最低价账本、最近 90 条成功运行日志和 Apple 历次快照。即使最新价格正确，丢失历史也会停止发布。两次有效观察之间若缺了完整的北京时间自然日，账本会记录缺口，跨缺口的换榜不归为单一原因。

发布前的页面与暂存 Git tree 使用同一严格投影门禁：仅允许校验价格生成区域及由该价格确定的六处 SEO/品牌文案变化，容量变化不会放宽 CSP、脚本引用或其他页面内容。生产页尾日期断言跟随已校验的 Apple 来源元数据，固定日期语义在临时合成工件中验证。

日期展示的四个 helper 复用三种固定 Intl.DateTimeFormat（UTC 日期、北京时间、北京日期分量），不改变时区或日期解析。回归测试同时锁住国家历史兼容检查与最低价历史可接受更晚、拒绝回退的不同策略。

`index.html` 为生成产物。`seoProjection()` 维护 `ICLOUD_STATIC_*` markers 外的 SEO Projection，不直接改生成结果；JS/CSS 变化用内容哈希更新资源版本。关键契约、生成器或发布规则变化需同步本说明及 OPERATIONS 两份指南。唯一文档豁免是可信 Dependabot 的官方 Action pin-only 升级：完整 SHA 与旧新稳定 release 匹配，同 major 向前，且其余工作流字节不变；身份、标签或网络校验失败仍要求文档。完整测试与自动合并条件不变。


下载工件使用固定 SHA 的 actions/download-artifact v8.0.2，改善限流重试；下载后仍须通过工件完整性与发布校验。

## 更新与验证

- [更新价格](../../.github/workflows/update-icloud-prices.yml)：Cloudflare 主触发约北京时间 08:05，GitHub 08:10 兜底；手动选择 main
- [完整验证](../../.github/workflows/validate-icloud-price-comparison.yml)：核心、工件、全部快照、依赖安全及锁定 Playwright 的 Chromium/Firefox/WebKit；main 代码提交再验线上数据、页面和资源哈希
- [中文名称监测](../../.github/workflows/monitor-icloud-zh-markets.yml)：提醒人工核对，不自动绑定身份

自动入口只有当日完整生产成功证明才跳过，手动不跳过。上游失败保留已发布数据；汇率降级不发健康心跳，也不跳过自动重试。Cloudflare 触发、DNS 和安全头需查看控制面，不能由仓库文字证明。


Node 配置使用固定 SHA 的 actions/setup-node v7.1.0，工作流仍显式选择 Node.js 22，pnpm 版本保持不变。

运行环境 Node.js >=22.12.0、pnpm 10.14.0，依赖以 package/lockfile 为准。项目目录内的验证入口：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test:core
pnpm validate:artifact
pnpm validate:snapshots
pnpm test:browsers
pnpm audit --audit-level low
```

定向生成/检查：`pnpm render:static`、`pnpm render:static:check`、`pnpm assets:update`、`pnpm assets:check`。日更用 `pnpm test:daily-candidate` 核验当次候选的数据契约、完整工件、确定性静态页及资源版本；完整 core 和锁定 Playwright 三浏览器在代码变更及每周 CI 运行。`pnpm check:live` 为只读在线诊断，`pnpm update:data` 会写数据，不用于试探排障。


上传工件使用固定 SHA 的 actions/upload-artifact v7.0.2，沿用原工件名称、保留期和发布范围。

## 来源、隐私与许可

汇率来自 ExchangeRate-API，认证源不可用时尝试[开放源](https://open.er-api.com/v6/latest/USD)。页面加载 GA4 和 Cloudflare Web Analytics；加载前清理搜索词及非法 URL 参数，GA4 可能写统计 Cookie。

本工具与 Apple Inc. 无关联。自有代码见 [LICENSE](LICENSE)，第三方归属见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

### Pages 排队与发布等待

每日更新的 Pages 等待保留精确提交或已验证后继提交检查，最多轮询 180 次、间隔 5 秒，约 15 分钟；等待步骤上限 20 分钟、发布 job 上限 25 分钟，为排队、API 请求及收尾留出余量。最新相关构建失败后最多给替代构建 30 秒，持续失败仍报错，超时记录最后观察的提交、状态及关系，不把数据推送成功当作生产验证成功。已推送但 Pages 未确认时继续限时核验精确线上候选；没有精确证明仍失败。

Pages 等待现读取最近 100 条构建记录，不仅依赖可能回退的 `builds/latest` 指针；按 API 的最新优先顺序寻找精确提交或经 ancestry 验证的后继。最新相关构建若仍排队或失败，不接受更旧的成功记录；读取/关系查询错误立即失败。仍保留 180 次轮询和真实生产数据/资源验证，不重试提交、不放宽验收。回归覆盖旧指针遮挡、较新失败/排队遮挡旧成功、空结果及 API 故障。

### 生产验收的实时 main 证明与流式限长

生产长轮询遇到更新版本时，每次重新 fetch main，固定精确 SHA 后读取同一提交的四份数据及全部静态资源，并核验该提交是当前验收 checkout 的后继；canonical 验收完成后再确认 main 未前进，否则重试。兼容的 `--current-main-data-dir` 参数仅开启此实时证明，启动时导出的冻结目录不再作为当前 main 的依据。JSON、HTML、JS/CSS 响应按流累计字节，缺失或虚假的 Content-Length 也不能突破上限；越限、HTTP/MIME 拒绝和中止均清理流并释放 reader，不先完整缓冲后检查。

### 统一 Pages 等待器与有限重试

iCloud 更新、ChatGPT 更新及 ChatGPT push 验证统一使用 `.github/scripts/wait-pages-build.mjs`，扫描最近 100 条构建；精确 SHA 或已验证后继才可通过，最新相关排队/失败不能借旧成功过关。首次看到失败后给替代构建最多 30 秒；仍是最新时继续报错。只对 GET 网络/超时、429、明确限流的 403、500/502/503/504 有限重试（每请求最多 3 次，1/2 秒退避并尊重 Retry-After，上限 60 秒）；认证/权限、格式、提交关系错误立即失败。总期限 15 分钟、最多 180 轮，单请求 15 秒包含响应体；失败不能伪装成功。ChatGPT 保留后继项目 supersession 与 canonical 验证，所有项目仍验真实数据、HTML 和资源。共享脚本修改会触发两套 CI 与负面回归。此门禁不请求新构建、不重写生产数据，不以普通 Pages 绿灯代替每日更新端到端验证。

发布基线比较先完整捕获并检查 `git diff --name-only` 的退出状态，再分类路径；任何比较失败（包括无输出或部分输出的 exit 128）以 `PUBLISH_BASE_COMPARISON_FAILED` 停止，不 checkout 最新 main、不覆盖候选文件、不暂存或提交。仅比较成功且全部改动无关时才沿用已测候选，敏感改动继续拒绝；同一 main 或成功的空 diff 保留既有正常路径。


### 首屏渐进传输与内嵌快照位置

价格元信息留在 head 的 META 区；相同、已转义的内嵌 JSON 放在可读页面之后的 DATA 区。两个区域都由静态生成器严格校验并纳入发布边界，缺失或改坏 DATA 不可发布；仍不额外请求 prices.json，模块在文档解析完毕后使用同一快照。首屏布局、无 JavaScript 静态表及数据内容不变。受控 gzip 流式浏览器基准比较位置，记录 FCP（浏览器支持时）、标题到达及可交互时间，不将实验结果当作线上 CDN 或 LCP 指标。

### 汇率与地区报价条件

- 在线汇率不得早于上一份已发布汇率；过旧来源会被跳过，备用来源仍可尝试。全部不可用时，继续遵守既有保留规则，页面标记「沿用上次汇率」并显示原日期，不隐藏价格或排名。
- 韩国地区的现行 Apple 标价适用于 2024 年 8 月 21 日起的新订阅；这项说明不改变原币金额或全球标价排名。
- 当日幂等跳过更新后，只有验证器确认 canonical 落后或静态资源版本不一致，且 main 仍是已核验的同一 SHA 时，才允许请求一次 Pages 重建。不得重新抓价、推送数据或恢复未验证工件。

依赖安全：Cheerio 1.2.0 所要求的 parse5 7.x、domutils 3.x 已无法在其声明的版本范围内完成安全修复。更新器改用 jsdom 28.1.0（保持 Node 22.12 最低要求）及 jquery 4.1.0 的 Node.js slim 工厂，通过惰性 HTML 文档适配层保留现有两条独立价格解析逻辑。parse5 8.1.1 直接锁定；使用原解析器的 HTML tokenization 语义，排除 noscript 隐藏回退价格后建立惰性文档。不含 domutils，不再需要旧 css-what 覆盖。不得启用外部资源加载或脚本执行；解析完毕关闭文档。直接更新三个新解析依赖需人工复核，现有依赖安全审计、离线夹具及三浏览器门禁不变。

同一 Apple 发布日期内，如果已核验报价恢复为旧版本，系统保留原始快照文件及其首次核验日期，只记录这次重新生效的时间；价格历史保留中间的有效变动。
