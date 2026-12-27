# ChatGPT 全球价格对比

[打开价格页](https://www.linchun.com.cn/tools/chatgpt_price_comparison/)

比较 OpenAI 官方 ChatGPT 应用在各 iOS App Store 地区的公开内购标价；不代表官网或 Google Play 月费。覆盖范围由 `markets.json` 决定，实际价格、周期、资格和税费以购买页面为准，人民币值仅供比较。

## 数据与展示

- 唯一价格来源为 Apple 托管的[官方应用页面](https://apps.apple.com/us/app/chatgpt/id6448311069)：App ID 6448311069、开发者 ID 1684349733。结构化价格与可见 DOM 交叉核对，初次采集和变化另做独立确认。
- 套餐保留 Apple 原名；已知更名用明确身份规则保持历史连续，如 Pro 5x → Pro $100、Pro 20x → Pro $200，未知名称不按价格猜身份。同名多金额全部保留，主表取该套餐自身最低公开金额，不推断周期。人民币按核验汇率用 Decimal 折算到分。
- 最近通过校验的价格、人民币值、排名、最低价与历史不设展示期限；失败保留旧数据（retained）及真实价格核验/汇率源时间。无旧价时为 unavailable，未接受候选不参与比较，来源缺失不等于零价。
- 国家历史由 `history_baseline` 和真实变更组成；新套餐从首次有效观察开始，不用 `last_verified_at` 伪造起点，不裁剪已接受记录或推进基线。仅配置移除的市场退出当前历史，不以裁剪历史规避来源预算或线上大小门禁。
- 最低价历史只记录赢家地区集合变化，单纯人民币金额变化不新增换榜。事件、缺口和检查点须时间自洽，证据缺口不造事件；完整缺少一个或以上北京时间日历日也记录证据缺口，恢复时仅保存实际观察，不推断缺口内换榜时间。原因按前后覆盖市场所用币种的实际换算因子判断，无关币种变化不计入，部分汇率证据使用“汇率等因素”，既有事件不重写。
- 事件的 from/to 保留跨期事实；可选 `comparison` 保存事件同次可靠快照的旧/新赢家价格、汇率、观察时间及 revision，Git 回填另存来源 commit。页面箭头只用同期证据，缺价或未保存证据时明确标注，不借用最新价格。
- 页面使用本次打开的快照，不轮询、不显示相对年龄、不持久缓存价格；刷新页面才获取新版本。静态 HTML 在 JavaScript/网络失败时仍可读，内嵌快照经结构、时间和完整性校验后才启用交互。搜索同帧合并渲染，输入法组词期间不重绘、提交后过滤；保留排序表头，结果数按实际行数统计，覆盖数只计有标价地区；图标异步加载。套餐、排序方式与方向写入 URL，可分享、刷新与前进/后退恢复；未知参数回退默认，搜索词不写入链接或持久存储。
- 最低价历史按需读取，累计响应字节上限 2 MB，并严格校验 UTF-8。已验证历史的检查时间覆盖当前快照时，重复打开复用已有记录；刷新失败保留记录和真实截止时间，拒绝检查时间或检查点倒退。没有已确认观察时不伪造截止日期。
- 前端不以访问者设备时间决定价格、人民币换算、排名或已验证历史是否可用，保留真实核验与汇率日期。采集及发布侧仍检查服务器时间、来源和工件一致性；前端保留日期格式、包内先后关系、FX 容差、完整性及历史不回退校验，不设旧价展示期限。
- 历史关闭后回到可用的原触发按钮或对应替代按钮，均不可用时回到表格工作区；旧关闭事件不抢走后来设置的焦点。鼠标/触摸仅抑制国家历史按钮回焦轮廓；Tab、Enter 或无指针的辅助技术激活恢复键盘提示，Escape 保留最近输入方式。

## 更新与发布

[更新工作流](../../.github/workflows/update-chatgpt-prices.yml)：Cloudflare 北京时间 09:05 主触发、GitHub 09:10 兜底，也可在 main 手动运行。自动入口只有数据、历史和完整生产成功证明满足每日条件才跳过抓取并复验线上；手动不跳过。同步但仍处于证据缺口的账本不视作完整结果。Cloudflare 启用状态需查看外部控制面。

- 普通调价和已知更名经双抓确认后接受；新增/移除/替换套餐、币种、多金额变体及极端调价进入持久 `pending`，至少 18 小时后再次确认。
- 覆盖不足丢弃整轮尝试价格。仅配置兼容完整旧基线且取得完整新汇率时整批重算，不混用部分新价；汇率也失败则保留原发布版本。
- 采集预算 240 秒，末尾 45 秒留给汇率。响应体按 64 KiB 分块，在块间及 EOF 后检查预算，超时不接受内容，非 chunked 响应的有效 Content-Length 用于完整性核验；单次 socket 阻塞空闲超时至多 15 秒。这不是整个 HTTP 请求的硬截止，响应头及 chunked framing 仍可能延迟检查。身份、格式、覆盖、时间及跨文件门禁不能放宽。
- prepare 固定最新 main，生成/测试 job 只读；发布 job 重验工件，原子提交 prices、minimum-history、index 三文件。main 前进时只允许在确认为后继且仅改动 iCloud 的四个生成文件时复用一次已验证工件；其他变更停止，不强推。
- 生成与 `--check` 均按 UTF-8 实际字节核验：`prices.json`、`minimum-history.json` 各上限 2,000,000 字节，`index.html` 上限 4,000,000 字节；超限停止发布并保留现网版本，不自动裁剪历史。
- 发布后等待 Pages，核验 canonical JSON、HTML build revision 和资源实际哈希。Pages 轮询失败但已推送时仍做一次有期限的精确候选验收，不把 API 故障、旧版本或后继接管当成该候选上线，不重抓价格或增加发布请求。后继项目部署接管时旧验证标记 superseded，不当作恢复；`scripts/recheck-production.sh` 统一复核接管。
- 故障/降级维护同一条 Issue，保留首个失败步骤、原因样例和运行链接，真实恢复验证后才关闭。YAML 改变后从 main 新建运行，不重跑旧定义。

上游改版、信任根变化或全部套餐消失时保留旧数据并人工核验；公开页没有稳定产品 ID，未知更名/拆分/合并无法完全自动还原。

## 发布前的历史复验

在生成和发布阶段，`pipeline.py --check` 都以检出的同一主线版本为基准。候选目录必须独立于基准目录。复验时按市场配置和原有记录重建国家价格变更、起始记录及最低价账本，逐项核对候选结果。待复核或沿用的市场可随汇率更新人民币值，不能改变已接受的本币报价、来源摘要或核验时间。即使本次不产生可靠的最低价观察，也须保留已有事件、检查点和缺口。基准账本损坏时，两阶段均需完整 Git 历史才能恢复。

## 维护与排障

入口：`scripts/pipeline.py` 采集/汇率/校验/生成，`scripts/change_policy.py` 变更确认，`scripts/minimum_history.py` 账本与 Git 恢复，`scripts/daily_run_guard.py` 每日幂等，`scripts/verify-production.mjs` 线上验收。页面源为 `index.template.html`、`app.js`、`style.css`；`data/prices.json`、`data/minimum-history.json`、`index.html` 是整组生成产物，不手工改价；修改模板后重新生成 HTML。

跨语言契约回归使用同一组人工审阅的合成 golden 样本，分别执行 Python 投影与实际 `app.js` 函数，核对套餐身份、同套餐最低金额、并列最低价、稠密排名、缺汇率及未来时间处理。它验证实现一致性，不证明上游价格真值。

运行环境 Python 3.10+、Node 22、pnpm 10.14.0，浏览器依赖以 package/lockfile 为准；基础开发与离线测试无需额外 API Key。测试在 [GitHub Actions](../../.github/workflows/validate-chatgpt-prices.yml) 执行，保留 Python 离线回归、候选校验、深度 fixture 和锁定 Playwright 的 Chromium/Firefox/WebKit 完整矩阵，main 另验实际部署。

独立的 Playwright package/lock 已纳入 Dependabot 每周升级；共享 tools/browser-tests 的版本不覆盖本项目。单依赖、稳定向前、同 major 的更新在离线回归、依赖审计及 Chromium/Firefox/WebKit 全通过后，才可由默认分支的可信校验器合并精确测试提交。major、锁文件单改、新依赖及任何脚本/配置/工作流混改均须人工复核。

以下两类 PR 可省略 Apple 全量实时来源步骤：经原规则核验的 Dependabot 纯 package+lock 更新；或基准主线的范围检查器确认、实际合并树仅修改白名单内 README、Pages 等待器及其测试、或发布接管脚本，且均为原有普通文件。后者也不跑 PR 三浏览器矩阵，仍跑离线 fixtures 与发布回归；main 的三浏览器及线上验收照旧。工作流、价格源、数据、模板、依赖、未知范围、混合改动或核验失败均不给后者豁免。固定完整性 pnpm 在无凭据的隔离临时 HOME/config/store 中，从明确的 npm 官方 registry 重新解析候选 pin，完整比对锁文件，拒绝额外依赖、registry/integrity 及其他锁语义改写。使用 pnpm 自身生成标准锁，不手写 YAML 解析器；正常锁格式在 Actions 做真实 roundtrip。未来 pnpm 格式或依赖图的变化若无法重现则保守保留实时来源并交由复核。网络、Git 或解析失败保留原实时校验，也不能使自动合并放行。Dependabot 的离线 fixtures、三浏览器和 audit 不变；源码/采集/解析改动仍验全部实时市场，main 线上验收及生产采集发布门禁不变。

从仓库根目录运行：

```sh
python3 -m unittest discover -s tools/chatgpt_price_comparison/scripts -p 'test_*.py' -v
python3 tools/chatgpt_price_comparison/scripts/pipeline.py --output /tmp/chatgpt-candidate
python3 tools/chatgpt_price_comparison/scripts/pipeline.py --check /tmp/chatgpt-candidate
node tools/chatgpt_price_comparison/scripts/browser-test.mjs
```

第二条访问来源并生成候选；浏览器测试读取检出数据，CI 先放入已验证候选。先看失败 run 和 Issue，区分来源、pending、汇率、工件、分支竞争及部署故障；短暂失败不删历史，pending 不直接改为 verified。账本异常需完整 Git 证据，无法可靠恢复就停止，不能清空过关。回滚 revert 整组生成文件，验证后发布，不只恢复一个 JSON。

人工提前接受仅支持 `plan_added`：独立双抓后临时创建 `reviewed-changes.json`，精确指定市场、旧/新指纹、pending 起点、证据 run 和不超过 48 小时有效期；过期或完成后删除。无全局 force，正式更新仍重抓并通过全部门禁，不匹配则恢复默认等待。

同期证据回填：从项目目录运行 `python3 scripts/enrich_minimum_comparisons.py --write`，只从完整 Git 第一父链精确匹配事件时间及 source_revision 的可靠 prices.json 回填；保留事件、归因、缺口和检查点，重复运行不改已有证据。`--report <path>` 导出来源及无法回填原因。命令只生成历史及对应 HTML，不抓 Apple、不改市场价格、不运行测试。

页面与 OpenAI、Apple 无关联。[第三方资源许可](THIRD_PARTY_NOTICES.md) · [汇率服务条款](https://www.exchangerate-api.com/docs/free) · [OpenAI 网页多币种说明](https://help.openai.com/en/articles/10421635-multicurrency-billing)

### 线上 HTML 内容验收

生产校验除版本标记及资源哈希外，同时要求 HTML MIME、唯一且位于有效 body 中的内嵌价格快照，以及与已验证生成页一致的应用主体、静态价格表、历史弹窗和资源标签语义。`scripts/production_html.py` 使用现有 Python 标准库解析显式闭合的生成标记，忽略注释、属性顺序和无关排版空白，不要求 CDN 返回逐字节一致的 HTML；它是本项目生成页的验收契约，不是通用 HTML5 解析器或安全清洗器。主体缺失、隐藏/惰性容器中的伪主体、价格快照错配和失效资源标签都不能只靠正确 head 标记过关。缓存诊断和 canonical 两个阶段都执行此检查，共享原请求预算；既有提交归属、真实线上资源及失败后复核门禁不变。

生产验收还要求 JavaScript/ES module 与 CSS 的响应 MIME 可被浏览器使用，诊断 URL 与普通 URL 均检查；不能仅靠正确资源哈希放行。CDP 浏览器验收累计所有 `Runtime.exceptionThrown`，跨刷新保留并在成功结束前失败关闭，不再只输出日志。

### 统一 Pages 等待器与有限重试

iCloud 更新、ChatGPT 更新及 ChatGPT push 验证统一使用 `.github/scripts/wait-pages-build.mjs`，扫描最近 100 条构建；精确 SHA 或已验证后继才可通过，最新相关排队/失败不能借旧成功过关。首次观察到最新相关构建失败后，最多留 30 秒让新的替代构建出现；失败仍是最新时继续报错。只对 GET 网络/超时、429、明确限流的 403、500/502/503/504 有限重试（每请求最多 3 次，1/2 秒退避并尊重 Retry-After，上限 60 秒）；认证/权限、格式、提交关系错误立即失败。总期限 15 分钟、最多 180 轮，单请求 15 秒包含响应体；失败不能伪装成功。ChatGPT 保留后继项目 supersession 与 canonical 验证，所有项目仍验真实数据、HTML 和资源。共享脚本修改会触发两套 CI 与负面回归。此门禁不请求新构建、不重写生产数据，不以普通 Pages 绿灯代替每日更新端到端验证。


### 汇率异常与独立确认

人民币交叉汇率按上次真实汇率日期检查每日 12% 对称复合变化（至少一天，累计容差最多按七天计算，长期中断不无限扩大容差）。超过此触发线的大幅变化须由 [Frankfurter v2](https://github.com/lineofflight/frankfurter/blob/main/lib/public/v2/openapi.json) 的独立央行/官方来源聚合数据确认：所需 CNY 交叉汇率差异不超过 3%，逐币种日期不超过四天以覆盖周末，拒绝未来、缺失或重复证据。阈值用于触发复核，不永久拒绝合法剧烈变化；长期中断后正常幅度可直接恢复，大幅变化凭独立确认恢复，不因基线过旧无条件跳过检查。首次启动与新币种没有可靠数值锚，保留原有主源结构/时效校验，不强制依赖第二源；这部分不声称已验证数值真值。

第二来源仅确认，不替代主源，不引入凭据；与主源共享既有 45 秒剩余预算。确认失败整份沿用最后有效汇率及原始日期并标记 fallback，首次无有效旧值时停止发布；重试不续期旧基线；容差只按两份真实源日期的间隔增长，最多七天，不按请求时间增长。这意味着 1.4 倍变化可能在第三个真实源日进入容差，但 100 倍变化不会仅凭时间放行；本策略不是持久待确认隔离队列。主源日期倒退亦拒绝。正常小幅变化仍只需一次主源请求。确认源有覆盖或网络限制时保守保留旧值，日志 FX_RETAINED 给出原因；这不是对所有源同时出错或缓慢污染的绝对保证。

价格表首屏展示快照的北京时间（精确到分钟）；单个地区的实际核验时间仍在价格历史详情中。界面不标注「沿用旧价」，采集状态、价格历史和告警规则不变。
