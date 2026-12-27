# iCloud 维护与排障

使用、代码入口及验证命令见 [README](README.md)。

## 数据与身份

- 原币价格与币种不变时，大幅人民币跳动须有对应币种的 FX sanity 通过记录；整体检查通过、基线过旧跳过，或币种样本不足均不能代替。未核验的大幅变化先拒绝该汇率候选，沿用既有备用来源或已验证旧汇率/派生值；兼容旧值也不存在则保留线上版本。普通幅度恢复与无可比基线的新市场沿用原契约。
- 当前价格唯一事实源是 `data/prices.json`（schema 4）。Apple 英文页决定价格、币种、容量及原始 Published Date，中文页只用于人工名称映射。双解析器须一致，语义变化另需独立抓取；两种解析不是两个独立来源。
- 保加利亚（稳定 ID `bg`）例外：自 2026-01-01 生效，通用英文页若仍返回与[苹果专项公告第 1 页](https://www.apple.com/legal/currency/Bulgaria-Euro-Adoption.pdf#page=1)完全对应的五档旧 BGN 价，则按该公告的五档含税 EUR 价发布。不做汇率换算推价；通用页改为 EUR 后用其原始报价，旧币行或容量结构不符时停止发布并复核。在双解析通过后，对每次独立抓取执行同一规则；快照记录生效报价，运行日志的 parserStatus 记录公告链接，既有 BGN 快照/历史不回填。Apple 页面发布日期、公告生效日期和本次观察时间各自保留，原有门禁不变。
- 身份按已发布 prices/history 的 identity ledger → `scripts/market-registry.mjs` → 确定性 `apple-*` 解析。已发布 `marketId` 永久冻结，不 rekey、不复用退市 ID；source alias 只绑定来源措辞，不猜改名。价格历史按永久 ID 连续，发布日期事件保留原 source name，不重写历史价格或观察时间。
- 全精度人民币值及既有容差生成排名，前端不按展示金额重排。新派生人民币参考价将已解析的有限正数金额/汇率按 canonical 十进制（含科学记数法）转为精确比例，除法完成后仅做一次 half-up 到分；不先四舍五入汇率或中间值。最终 Number 的 canonical 十进制须能精确还原已舍入分值；不能还原则明示精度错误并停止该轮发布，保留旧数据，不以固定金额上限替代精确检查。低于半分而舍入为 0 的候选仍由正价格契约拒绝，未放宽发布门禁；已有历史和降级复用人民币值保持原样。Apple 失败保留完整旧快照，不伪造成功观察单独刷新汇率；汇率失败只沿用校验通过且兼容的旧派生结果，保留原源日期，不设年龄淘汰。缺原始汇率不能从人民币分位反推或计算新价/新币种。独立确认市场下架时，兼容市场保留人民币值，按原排名分组消除空档，保留次序和并列。
- 最低价账本只追加可核验变化，证据不全保留缺口。Git 回填遇缺失或不可解析价格版本即停止并报告 SHA，不跳过重写。价格、history.json、快照、运行日志和静态页跨文件一致；`assertStaticPageMatches` 及暂存 Git tree 门禁同时核验内嵌数据和表格。
- Apple 快照只保存规范化 JSON，不保存原始 HTML，不覆盖同日不同修订。已通过双解析及独立抓取的 A → B → A 可重新激活原有快照；旧归档重放不能改变活动修订，候选与活动快照不符仍停止；导入及恢复见[快照说明](data/apple-snapshots/README.md)。

页尾「Apple 来源页发布日期」随日更使用已校验的英文 Apple 来源页日期；仅修改来源文案的新版也随已接受快照发布，但不会增加各地区价格事件。价格变更弹窗继续筛掉无实质变更的日期，不用于覆盖页尾。当前价格的发布门禁不变。

## 中文名称

`scripts/country-names.zh.json` 只存稳定 ID 对应的人工核验中文名称，原样取 Apple 中文页，禁止翻译、按行序或同价猜配；不确定保留英文，不阻断更新。欧元区显示“欧盟”。变更需逐项核对英文身份、官方中文原文及来源，保留 ID，更新显示映射后完整验证并核对页面；core 的成员/映射一致性检查不能代替人工身份核验。

监测分别检查英文数据仍显示英文的成员变化，以及中文来源新增未复核/尚未显示的官方名称。`scripts/apple-zh-reviewed-markets.json` 只增不减，名称消失不视为新问题；告警不自动绑定市场，“已复核”不等于“已上线”，仅改复核集合不能替代显示映射。

## 发布与权限

1. prepare 拒绝旧工作流并固定最新 main SHA；生成/测试 job 只读，从该版本生成候选，用 `pnpm test:daily-candidate` 检查实际候选的数据契约、完整工件、静态投影和资源版本，不在日更重复安装浏览器。完整 core、工件深验与 Playwright Chromium/Firefox/WebKit 在代码变更及每周 CI 运行。
2. 独立发布 job 重验下载工件，不安装项目依赖。main 只有无关工具变更时保持工件字节并重验；iCloud 相关变化须废弃候选，禁止强推。
3. `stage-price-publication.mjs` 仅暂存已测 data/index 路径，从 Git tree 读取原始 blob，核对完整文件集、字节并深验；忽略规则或属性转码导致差异即在提交前停止。CLI 与暂存门禁共用严格页面投影判断：容量增删只允许对应生成区域及六处确定的 SEO/品牌文案改变，CSP、资源引用及其余 shell 必须逐字保持。发布日期回归以临时完整合成工件测试新日期，不固定生产数据日期。
4. 等待 Pages，验证 canonical 数据、HTML 投影及资源实际哈希；仅完整成功构成每日幂等/恢复证明。Pages 请求或轮询未确认、但候选已推送时，仍限时核验精确候选；这一分支不使用后继接管、不追加请求，也不重抓价格，线上不匹配才报失败。可信 main 完整后继版本可接管旧验证，包括只更新资源；同时间异数据、混合资源或缺可信证据均拒绝，被取代的旧验证不冒充恢复。

GITHUB_TOKEN 发布数据提交不会再触发普通 push 验证，updater 必须保留完整验收；普通 main 代码提交在核心/三浏览器通过后使用同一生产校验器。YAML 改变后从 main 新建 Run workflow，不重跑旧定义。关键契约、生成器和 update/validate workflow 变化须同步两份指南，测试、工件复验和生产验收门禁均保留。

文档门禁仅豁免官方 Action 的可信 Dependabot pin-only 升级：PR 作者和事件发送者均为固定账号 ID 的 Dependabot Bot，同仓库 Actions 分支指向默认分支，实际受测合并提交绑定精确 base/head。全部差异只能替换同一个 actions/* 的完整 SHA 与版本注释，同 major 稳定 release 向前；新旧 SHA 都须与官方标签解析结果一致，其余文件、权限、命令、缩进和字节不得变化。身份、完整性、标签解析或网络异常均保留两份指南要求，并输出失败原因；人工 PR、major、回退和不可解析 SHA 不豁免。文档豁免不跳过核心、工件、快照、审计或三浏览器验收，也不扩大自动合并的受信范围或权限。

## 排障与告警

先看失败 run 的首个失败步骤、错误码和真实价格/汇率时间，不先改 JSON。

- 网络/来源失败：保留旧数据，查来源状态，短暂故障交后续正常更新
- `STALE_WORKFLOW_DEFINITION`：从最新 main 新建运行
- parser disagreement/独立确认不一致：查官方页或挑战页，用 fixture 修解析，不关闭交叉核验
- Published Date 倒退/未来：查官方日期及采集/发布机器时钟，不改成今天
- FX stale/缺币种：查真实源日期和兼容条件，不伪造汇率
- artifact/snapshot/static mismatch：定位跨文件根因，不要逐个手拼 JSON、改 active hash 或单换 prices.json
- main advanced：相关变更须重新生成，不覆盖新 main
- 内嵌数据读取失败：静态价格可读，查 HTML、console、CSP 和生成区域；启动不读 prices.json，清 localStorage 无助于修复
- 访问者设备时间：不参与已发布价格、排名或历史的可用性判断；前端只保留格式、包内时间关系及版本完整性检查，展示真实核验及汇率日期。设备时间变化、可见/恢复及交互不请求主价格。采集及发布侧保留服务器时间、来源、运行日志与工件校验。
- Actions 成功但页面旧：核对最终 Pages SHA、canonical 验证及资源哈希
- lock/journal 残留：确认无活跃更新，让正常入口恢复，不手删新鲜事务文件
- `bad tree object`：从权威远端恢复精确 Git 对象，不 prune、删分支或改数据掩盖缺失

诊断用 `pnpm test:core`、`pnpm validate:artifact`、`pnpm validate:snapshots`，界面问题查看三浏览器结果。不要用 `pnpm update:data` 试探生产；只读在线检查用 `pnpm check:live`。

完整生产成功且汇率未降级才发送健康心跳 /0；沿用旧汇率可发布可靠价格，但不发成功心跳、不因当天较早成功跳过更新。严重数据/测试/发布失败发送 /1；单次 transient 与持续汇率故障由缺失成功心跳的宽限期发现。仅真实验证恢复后关闭故障，中文监测另查结果。


下载 Action 升级须通过 artifact-roundtrip；HTTP 429 重试不能替代哈希核对或放宽发布门禁。

## 回滚与外部配置

回滚用 revert 完整坏提交，保留 Git 历史。数据事故先协调自动更新，恢复整组数据/快照/索引/HTML，通过工件、浏览器及线上验证后恢复自动更新，不单独 checkout prices.json。

- `EXCHANGE_RATE_API_KEY` 仅用于认证源 HTTPS Authorization: Bearer，不进 URL、日志或工件
- `ICLOUD_HEALTHCHECK_PING_URL` 整值是凭据，不打印或入库
- GitHub、Cloudflare、DNS 和外部触发器状态不能由仓库单独证明
- HTML/JSON 短缓存；静态资源内容哈希用 assets:update/check 管理，不手填。资源声明放在 meta CSP 后、内嵌 JSON 前，既保留 CSP 又及早发现资源
- Cloudflare HTTP CSP 与页面 meta CSP 保持最小一致权限；frame-ancestors 需 HTTP header，不为加载扩大第三方域名

HTTP 基线：Referrer-Policy: origin、X-Content-Type-Options: nosniff、X-Frame-Options: DENY；Permissions-Policy 禁用摄像头/麦克风/定位/支付/USB；HSTS max-age=31536000; includeSubDomains; preload。保持 HTTPS、最低 TLS 1.2、有效证书及 DNSSEC 链，控制面变化单独核验。


setup-node 同 major 升级保留显式 Node.js 22 与锁定 pnpm；验收核心、工件及三浏览器，网络失败单独诊断。

## 依赖与归属

Dependabot 每周一北京时间 10:20（iCloud npm）、11:20（共享浏览器 Playwright）、12:20（Actions）错峰检查，保持独立 PR。npm 精确稳定版本 major/minor/patch 在严格文件范围及完整测试通过后可自动合并；Playwright 验证 Chromium/Firefox/WebKit。官方 Action 仅同 major 精确 SHA 向前升级可自动合并，Action major 更新和第三方 Action 人工复核。


上传 Action 升级须验证 artifact-roundtrip 的上传、下载及 SHA 一致性；不扩大工件内容或权限。

保留 LICENSE、THIRD_PARTY_NOTICES、vendor 来源/哈希及规范化价格证据。长期文档仅 README、本说明、短快照说明和第三方归属。


静态资源版本检查失败时，验证工作流会输出预期内容哈希供定位；仍须更新引用并让完整检查通过，不自动改生产数据或绕过检查。日期 formatter 缓存回归覆盖 UTC/北京跨日、空值与无效日期，并断言重复调用不重新构造 formatter。国家历史仍要求不晚于当前价格且最新原币事实兼容；独立最低价历史可更新到更晚观察，检查时间与检查点均不得倒退。浏览器仅在内嵌价格和 history.json 已分别完整校验后调用 assertValidatedPriceHistoryConsistency；其他原始输入继续使用完整校验的 validatePriceHistoryConsistency。历史结构或 schema 错误不重试，仅跨文件关系不兼容时 reload 一次，失败保留旧记录并拒绝回退。

### Pages 排队超时诊断

Pages 构建可能排队超过 5 分钟。发布后最多检查 180 次、每次间隔 5 秒（约 15 分钟），等待步骤和发布 job 分别以 20/25 分钟兜底。每 12 次轮询打印目标提交、观察提交、构建状态及提交关系；达到上限仍失败并保留最后状态。只有精确 SHA 或已验证后继提交的成功构建可进入真实生产验证，失败构建不吞错，旧失败记录不删除。更改 workflow 后须合并经验证的修复，再从最新 main 新建运行；旧 run 的重跑仍使用旧定义。

### 最低价历史同期比较

日更暂存检查从当前检出的 HEAD 读取旧数据，用候选价格重算一次最低价账本。运行日志只允许按原保留窗口追加本次成功记录，重复验证同一版不得重复追加。Apple 历次快照的文件哈希、来源及启用顺序必须完整保留，允许新增修订或重新启用旧修订。出现 `MINIMUM_HISTORY_DISCONTINUITY`、`RUN_LOG_DISCONTINUITY` 或 `APPLE_SNAPSHOT_DISCONTINUITY` 时，保留线上版本，从最新主线重新生成并核查差异。归档导入和回填走单独审查流程。

按北京时间自然日判断漏更。两次有效观察之间缺少一整天，即使没有写入失败记录，也要保留缺口。恢复时保留实际赢家变化，原因记为未确定。回填遇到缺失或无效的生成时间会停止，按报错中的提交 SHA 核查原始价格证据。

事件的原始 from/to、previousAt、原因与赢家集合永久保留。展示层使用新增可选 comparison：at 必须等于事件时间，fingerprint 绑定当时完整 prices.json，sourceCommit 与事件一致；basis、fxFetchedAt、同期 from/to 和缺失名单共同保留证据。旧赢家现价只从该次快照按永久 ID 提取；地区或容量消失时标注同期价缺失，旧事件没有 comparison 时标注同期价未记录，不回退到旧价格，也不使用今天的汇率。

新事件由生成器自动附加同期证据。补充旧事件时，读取 event.sourceCommit 的原始 prices.json，核对 generatedAt、有效汇率窗口、赢家身份及新赢家报价；用 enrichMinimumEvent(event, data, { sourceCommit }) 生成，校验后确认剥离 comparison 的账本与原件完全一致。无可靠源证据则保留缺失，不改历史。完整回填仍需完整 Git 历史并遵守缺失对象即停止的规则。

本轮两条展示变更已核对原提交：2026-08-10 50GB 巴基斯坦和俄罗斯显示同为 4.86，但俄罗斯未舍入价格更低；2026-09-25 6TB 同期台湾 189.96、墨西哥 189.67。前端展示到分不重判排名，原精度规则继续适用。历史记录完整展示并列名单，首页卡片省略、原因标签与发布门禁不变。验收覆盖旧事件兼容、移除地区/容量、同期证据损坏拒绝、原历史不变、资源版本、三浏览器及线上校验。

Pages 等待现读取最近 100 条构建记录，不仅依赖可能回退的 `builds/latest` 指针；按 API 的最新优先顺序寻找精确提交或经 ancestry 验证的后继。最新相关构建若仍排队或失败，不接受更旧的成功记录；首次观察到最新相关构建失败后，最多留 30 秒让新的替代构建出现；仍是最新时继续报错。读取/关系查询错误立即失败。仍保留 180 次轮询和真实生产数据/资源验证，不重试提交、不放宽验收。回归覆盖旧指针遮挡、较新失败/排队遮挡旧成功、空结果及 API 故障。

### 生产验收的实时 main 证明与流式限长

生产长轮询遇到更新版本时，每次重新 fetch main，固定精确 SHA 后读取同一提交的四份数据及全部静态资源，并核验该提交是当前验收 checkout 的后继；canonical 验收完成后再确认 main 未前进，否则重试。兼容的 `--current-main-data-dir` 参数仅开启此实时证明，启动时导出的冻结目录不再作为当前 main 的依据。JSON、HTML、JS/CSS 响应按流累计字节，缺失或虚假的 Content-Length 也不能突破上限；越限、HTTP/MIME 拒绝和中止均清理流并释放 reader，不先完整缓冲后检查。

### 统一 Pages 等待器与有限重试

iCloud 更新、ChatGPT 更新及 ChatGPT push 验证统一使用 `.github/scripts/wait-pages-build.mjs`，扫描最近 100 条构建；精确 SHA 或已验证后继才可通过，最新相关排队/失败不能借旧成功过关。首次观察到最新相关构建失败后，最多留 30 秒让新的替代构建出现；失败仍是最新时继续报错。只对 GET 网络/超时、429、明确限流的 403、500/502/503/504 有限重试（每请求最多 3 次，1/2 秒退避并尊重 Retry-After，上限 60 秒）；认证/权限、格式、提交关系错误立即失败。总期限 15 分钟、最多 180 轮，单请求 15 秒包含响应体；失败不能伪装成功。ChatGPT 保留后继项目 supersession 与 canonical 验证，所有项目仍验真实数据、HTML 和资源。共享脚本修改会触发两套 CI 与负面回归。此门禁不请求新构建、不重写生产数据，不以普通 Pages 绿灯代替每日更新端到端验证。

发布基线比较先完整捕获并检查 `git diff --name-only` 的退出状态，再分类路径；任何比较失败（包括无输出或部分输出的 exit 128）以 `PUBLISH_BASE_COMPARISON_FAILED` 停止，不 checkout 最新 main、不覆盖候选文件、不暂存或提交。仅比较成功且全部改动无关时才沿用已测候选，敏感改动继续拒绝；同一 main 或成功的空 diff 保留既有正常路径。


### 首屏渐进传输与内嵌快照位置

价格元信息留在 head 的 META 区；相同、已转义的内嵌 JSON 放在可读页面之后的 DATA 区。两个区域都由静态生成器严格校验并纳入发布边界，缺失或改坏 DATA 不可发布；仍不额外请求 prices.json，模块在文档解析完毕后使用同一快照。首屏布局、无 JavaScript 静态表及数据内容不变。受控 gzip 流式浏览器基准比较位置，记录 FCP（浏览器支持时）、标题到达及可交互时间，不将实验结果当作线上 CDN 或 LCP 指标。

### 当日已发布快照的有限恢复

自动任务跳过重复抓价但 canonical 验证仍失败时，验证器仅对可确认的旧快照或已定位的静态资源版本/字节不一致输出恢复证据。权限、网络、无效工件一律不能触发自动重建。独立生产恢复 job 在固定的已验收 SHA 上再验工件，确认 main 未前进后只请求一次 Pages 重建，随后复核 main、精确构建与 canonical 资源。恢复失败保留原告警，不重新收集价格或修改 main。旧流程 run 的重试不会再次请求恢复构建；改用当前 main 的新执行单独排障。

依赖安全：Cheerio 1.2.0 所要求的 parse5 7.x、domutils 3.x 已无法在其声明的版本范围内完成安全修复。更新器改用 jsdom 28.1.0（保持 Node 22.12 最低要求）及 jquery 4.1.0 的 Node.js slim 工厂，通过惰性 HTML 文档适配层保留现有两条独立价格解析逻辑。parse5 8.1.1 直接锁定；使用原解析器的 HTML tokenization 语义，排除 noscript 隐藏回退价格后建立惰性文档。不含 domutils，不再需要旧 css-what 覆盖。不得启用外部资源加载或脚本执行；解析完毕关闭文档。直接更新三个新解析依赖需人工复核，现有依赖安全审计、离线夹具及三浏览器门禁不变。

前端搜索优先精确筛选当前报价使用的币种；其次使用登记表已核对的名称别名；完整 marketId 与文字模糊匹配并存时仍置顶。此展示规则不参与采集、归一或价格核验。

Apple 同发布日期恢复已存内容时，`activations` 保留旧版索引可证明的生效顺序，并追加本次 UTC 观测；活动报价以最后一条为准，快照按内容去重，首次确认和字节哈希不回填。已记录恢复的发布日期不允许历史输入加入尚未核实归属的新内容（`APPLE_ARCHIVE_ACTIVATION_REVIEW_REQUIRED`）；已有内容可重放，但不改已接受的时间线。
