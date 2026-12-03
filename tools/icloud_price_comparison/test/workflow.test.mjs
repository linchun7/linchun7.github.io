import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const workflowUrl = new URL('../../../.github/workflows/update-icloud-prices.yml', import.meta.url);
const ciWorkflowUrl = new URL('../../../.github/workflows/validate-icloud-price-comparison.yml', import.meta.url);
const maintenanceWorkflowUrl = new URL('../../../.github/workflows/icloud-repository-maintenance.yml', import.meta.url);
const autoMergeWorkflowUrl = new URL('../../../.github/workflows/auto-merge-official-actions.yml', import.meta.url);
const dependabotUrl = new URL('../../../.github/dependabot.yml', import.meta.url);
const gitignoreUrl = new URL('../../../.gitignore', import.meta.url);
const gitattributesUrl = new URL('../../../.gitattributes', import.meta.url);
const notFoundUrl = new URL('../../../404.html', import.meta.url);
const packageUrl = new URL('../package.json', import.meta.url);
const browserRunnerUrl = new URL('../scripts/test-browsers.mjs', import.meta.url);
const productionVerifierUrl = new URL('../scripts/verify-production-deployment.mjs', import.meta.url);
const updaterUrl = new URL('../scripts/update-prices.mjs', import.meta.url);
const firefoxRunnerUrl = new URL('../scripts/test-firefox.mjs', import.meta.url);
const webkitRunnerUrl = new URL('../scripts/test-webkit.mjs', import.meta.url);
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('keeps the shared 404 page local, private, and CSP-safe', async () => {
  const html = await readFile(notFoundUrl, 'utf8');
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /<meta name="referrer" content="origin">/);
  assert.match(html, /script-src 'none'/);
  assert.doesNotMatch(html, /<script\b|\sstyle=|googletagmanager|google-analytics|googleapis|gstatic|staticfile|jquery/i);
});

test('keeps blog-owned hashed and release-marker text bytes LF-stable across platforms', async () => {
  const attributes = (await readFile(gitattributesUrl, 'utf8')).split(/\r?\n/);
  for (const rule of [
    'css/** text eol=lf',
    'js/** text eol=lf',
    'vendor/fontawesome/** text eol=lf',
    'blog-release.json text eol=lf',
    '.blog-managed-files.json text eol=lf',
    'posts/** text eol=lf'
  ]) {
    assert.ok(attributes.includes(rule), `missing LF-stability rule: ${rule}`);
  }
});

test('keeps only long-lived public Markdown in the project', () => {
  const trackedMarkdown = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: repositoryRoot,
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter((file) => file.startsWith('tools/icloud_price_comparison/')
      && file.endsWith('.md')
      && existsSync(path.join(repositoryRoot, file)))
    .sort();
  assert.deepEqual(trackedMarkdown, [
    'tools/icloud_price_comparison/OPERATIONS.md',
    'tools/icloud_price_comparison/README.md',
    'tools/icloud_price_comparison/THIRD_PARTY_NOTICES.md',
    'tools/icloud_price_comparison/data/apple-snapshots/README.md'
  ]);
});

test('keeps updater locks, recovery journals, temporary writes, and diagnostics out of Git', async () => {
  const gitignore = await readFile(gitignoreUrl, 'utf8');
  for (const pattern of [
    'tools/icloud_price_comparison/artifacts/',
    'tools/icloud_price_comparison/.icloud-price-update.lock',
    'tools/icloud_price_comparison/.icloud-price-update.lock.claim-*',
    'tools/icloud_price_comparison/data/.icloud-price-update-transaction.json',
    'tools/icloud_price_comparison/data/*.tmp-*',
    'tools/icloud_price_comparison/data/apple-snapshots/*.tmp-*',
    'tools/icloud_price_comparison/data/.apple-snapshot-import-*'
  ]) {
    assert.ok(gitignore.split(/\r?\n/).includes(pattern), `missing ignored runtime path: ${pattern}`);
  }
});

test('keeps the scheduled update workflow guarded and ordered', async () => {
  const [workflow, verifier, updater] = await Promise.all([
    readFile(workflowUrl, 'utf8'),
    readFile(productionVerifierUrl, 'utf8'),
    readFile(updaterUrl, 'utf8')
  ]);
  assert.match(
    workflow,
    /cron:\s*['"](?:[0-5]?\d) (?:[01]?\d|2[0-3]) \* \* \*['"]/,
    'workflow must keep a valid daily schedule without locking its execution time',
  );
  assert.match(workflow, /cron:\s*['"]10 0 \* \* \*['"]/, 'GitHub backup must target 08:10 Beijing time');
  assert.doesNotMatch(workflow, /cron:\s*['"]5 1 \* \* \*['"]/, 'the old 09:05 Beijing backup schedule must be removed');
  assert.doesNotMatch(workflow, /cron:\s*['"]5 0 \* \* \*['"]/, 'Cloudflare owns the 08:05 primary trigger');
  assert.match(workflow, /workflow_dispatch:[\s\S]*?trigger_source:[\s\S]*?default: manual[\s\S]*?options:[\s\S]*?- manual[\s\S]*?- cloudflare/);
  assert.match(workflow, /name: 检查每日幂等状态[\s\S]*?id: daily_guard[\s\S]*?node scripts\/daily-run-guard\.mjs/);
  assert.match(workflow, /name: 读取并深验最新 main 的每日幂等状态[\s\S]*?id: validate_main_data[\s\S]*?git archive --format=tar "\$validated_main_sha" tools\/icloud_price_comparison\/data[\s\S]*?tar --extract --file=-/);
  assert.match(workflow, /validated_main_sha=\$\(git rev-parse origin\/main\)[\s\S]*?git diff --quiet "\$executing_sha" "\$validated_main_sha"[\s\S]*?git checkout --detach "\$validated_main_sha"[\s\S]*?git archive --format=tar "\$validated_main_sha"[\s\S]*?validate-data-artifact\.mjs[\s\S]*?validated_main_sha=\$validated_main_sha/);
  assert.match(workflow, /validated_main_sha:\s*\$\{\{ steps\.validate_main_data\.outputs\.validated_main_sha \}\}/);
  assert.match(workflow, /validate-data-artifact\.mjs[\s\S]*?--data-dir "\$main_snapshot\/tools\/icloud_price_comparison\/data"/);
  assert.match(workflow, /ICLOUD_RUN_LOG_PATH:\s*\$\{\{ runner\.temp \}\}\/icloud-main-snapshot\/tools\/icloud_price_comparison\/data\/run-log\.json/);
  assert.match(workflow, /update:[\s\S]*?needs: prepare[\s\S]*?if: needs\.prepare\.outputs\.should_run == 'true'/);
  const updateJob = workflow.slice(workflow.indexOf('\n  update:'), workflow.indexOf('\n  publish:'));
  assert.match(updateJob, /name: 检出 prepare 已验证的精确 main[\s\S]*?ref: \$\{\{ needs\.prepare\.outputs\.validated_main_sha \}\}[\s\S]*?fetch-depth: 1/);
  assert.match(updateJob, /VALIDATED_MAIN_SHA: \$\{\{ needs\.prepare\.outputs\.validated_main_sha \}\}[\s\S]*?git rev-parse HEAD[\s\S]*?GENERATION_BASE_SHA=\$VALIDATED_MAIN_SHA/);
  assert.doesNotMatch(updateJob, /git checkout --detach origin\/main|git fetch origin main --depth=1/, 'generation must not re-resolve mutable main after prepare');
  assert.match(workflow, /ICLOUD_TRIGGER_SOURCE:\s*\$\{\{ needs\.prepare\.outputs\.trigger_source \}\}/);
  assert.match(workflow, /ICLOUD_AUTOMATIC_RUN_DATE_BEIJING:\s*\$\{\{ needs\.prepare\.outputs\.automatic_run_date_beijing \}\}/);
  assert.match(workflow, /concurrency:[\s\S]*?group: update-icloud-prices[\s\S]*?cancel-in-progress: false/);
  assert.match(workflow, /permissions:\s+contents: read/, 'the workflow must default to read-only repository access');
  assert.match(workflow, /update:[\s\S]*?permissions:\s+contents: read/, 'generation and tests must remain read-only');
  assert.match(workflow, /publish:[\s\S]*?permissions:\s+contents: write/, 'only the dependency-free publisher may write committed data');
  assert.match(workflow, /verify-production:[\s\S]*?permissions:\s+contents: read/);
  assert.match(workflow, /verify-existing-production:[\s\S]*?permissions:\s+contents: read/);
  assert.match(workflow, /notify:[\s\S]*?permissions: \{\}/);
  assert.match(workflow, /persist-credentials: false/g);
  assert.match(workflow, /name: 启用并校验 pnpm[\s\S]*?corepack enable[\s\S]*?pnpm --version/);
  assert.doesNotMatch(workflow, /npm install[^\n]*pnpm/);
  assert.match(workflow, /pnpm install --frozen-lockfile --ignore-scripts/);
  assert.match(updateJob, /name: 验证实际候选的数据、静态页面与资源[\s\S]*?id: candidate_gate\s+run: pnpm test:daily-candidate/);
  assert.doesNotMatch(updateJob, /run: pnpm test:(?:core|ui|browsers)\b|playwright install/, 'software and browser matrices belong to change/weekly CI');
  assert.match(updateJob, /steps\.candidate_gate\.outcome[^]*?failure[^]*?severe_failure=true/);
  assert.match(workflow, /name: 抓取并校验 Apple 价格[\s\S]*?id: update_data[\s\S]*?EXCHANGE_RATE_API_KEY:\s*\$\{\{ secrets\.EXCHANGE_RATE_API_KEY \}\}[\s\S]*?run: pnpm update:data/);
  assert.doesNotMatch(workflow, /v6\/\$\{\{ secrets\.EXCHANGE_RATE_API_KEY \}\}/, 'the API key must not be placed in a request URL');
  assert.match(workflow, /actions\/upload-artifact@[a-f0-9]{40} # v\d+\.\d+\.\d+/);
  assert.match(workflow, /actions\/download-artifact@[a-f0-9]{40} # v\d+\.\d+\.\d+/);
  assert.match(workflow, /retention-days:\s*14/);
  assert.match(workflow, /GENERATION_BASE_SHA/);
  assert.match(
    workflow,
    /current_main_sha=\$\(git rev-parse origin\/main\)[\s\S]*?if ! changed_paths=\$\(git diff --name-only "\$GENERATION_BASE_SHA" "\$current_main_sha" --\)[\s\S]*?PUBLISH_BASE_COMPARISON_FAILED[\s\S]*?exit 1[\s\S]*?tools\/icloud_price_comparison\/\*[\s\S]*?\.github\/workflows\/\*icloud\*[\s\S]*?git checkout --detach "\$current_main_sha"[\s\S]*?publish_base_sha="\$current_main_sha"/,
    'publisher must adopt unrelated main advances but reject iCloud-sensitive advances',
  );
  assert.match(
    workflow,
    /publish_base_sha=\$publish_base_sha[\s\S]*?PUBLISH_BASE_SHA:\s*\$\{\{ steps\.prepare_publish\.outputs\.publish_base_sha \}\}[\s\S]*?git rev-parse origin\/main\)" != "\$PUBLISH_BASE_SHA"/,
    'final push must compare against the adopted publish base',
  );
  assert.match(
    workflow,
    /git rev-parse origin\/main[\s\S]*?GENERATION_BASE_SHA[\s\S]*?push origin HEAD:main/,
  );
  assert.doesNotMatch(workflow, /git pull --rebase origin main/);
  assert.doesNotMatch(workflow, /git push --force/);
  assert.doesNotMatch(workflow, /fetch-depth: 0|git count-objects|git_kib >=/, 'daily jobs must not fetch or audit full history');
  assert.equal((workflow.match(/fetch-depth: 1/g) ?? []).length, 4, 'update, publish, and both production verification checkouts must be shallow');
  assert.match(workflow, /name: 补充未报告的失败摘要[\s\S]*if: failure\(\)/);
  assert.match(workflow, /steps\.update_data\.outcome[\s\S]*artifacts\/run-report\.json[\s\S]*更新器已写入详细失败摘要/);
  assert.match(workflow, /::error title=iCloud\+ 价格更新失败/);
  assert.match(workflow, /上一份有效数据继续保留/);
  assert.match(workflow, /ICLOUD_HEALTHCHECK_PING_URL[\s\S]*?HEALTHCHECK_PING_URL%\/\}\/\$status/);
  assert.match(workflow, /prepare:[\s\S]*?runs-on: ubuntu-latest\s+timeout-minutes: 5[\s\S]*?\n  update:/);
  assert.match(workflow, /classify_prepare[\s\S]*?steps\.validate_main_data\.outcome[\s\S]*?steps\.daily_guard\.outcome[\s\S]*?severe_failure/);
  assert.match(workflow, /classify_update[\s\S]*?steps\.package_data\.outcome[\s\S]*?update_failure_severe=true[\s\S]*?report\.healthcheckSeverity === "transient"[\s\S]*?2>\/dev\/null[\s\S]*?source\?\.parser[\s\S]*?2>\/dev\/null[\s\S]*?cross-checked/);
  assert.match(workflow, /classify_publish[\s\S]*?steps\.validate_data_artifact\.outcome[\s\S]*?severe_failure/);
  assert.match(workflow, /publish_outcome=main_advanced[\s\S]*?PUBLISH_MAIN_ADVANCED[\s\S]*?exit 1/);
  assert.match(workflow, /steps\.push_data\.outcome[^]*?failure[^]*?severe_failure=true[^]*?publish_outcome=push_failed/);
  assert.match(workflow, /publish_candidate=no_data_changes[\s\S]*?publish_outcome=no_data_changes/);
  assert.match(workflow, /steps\.prepare_publish\.outputs\.should_push == 'true'/, 'unresolved advancement and no-data paths must skip the push');
  assert.match(workflow, /publish:[\s\S]*?permissions:[\s\S]*?contents: write[\s\S]*?pages: write/);
  assert.match(workflow, /steps\.push_data\.outputs\.pushed == 'true'[\s\S]*?gh api --method POST[\s\S]*?repos\/\$GITHUB_REPOSITORY\/pages\/builds/);
  assert.match(workflow, /wait_pages_build[\s\S]*?node \.github\/scripts\/wait-pages-build\.mjs/);
  assert.match(workflow, /steps\.push_data\.outputs\.pushed_sha[^]*?publish_outcome=pages_built[^]*?publish_outcome=pages_unconfirmed/);
  assert.match(workflow, /verify-production:[\s\S]*?needs:[\s\S]*?- publish[\s\S]*?publish_outcome == 'pages_built'[\s\S]*?publish_outcome == 'no_data_changes'[^]*?publish_outcome == 'pages_unconfirmed'/);
  const verifyProductionJob = workflow.slice(
    workflow.indexOf('\n  verify-production:'),
    workflow.indexOf('\n  verify-existing-production:')
  );
  assert.match(verifyProductionJob, /name: 检出验证脚本[\s\S]*?ref: \$\{\{ needs\.update\.outputs\.generation_base_sha \}\}[\s\S]*?fetch-depth: 1[\s\S]*?persist-credentials: false/);
  assert.doesNotMatch(verifyProductionJob, /ref: main/, 'verification code must never come from mutable main');
  assert.match(verifyProductionJob, /git -C "\$GITHUB_WORKSPACE" fetch origin main --depth=1[\s\S]*?CURRENT_MAIN_SHA=\$\(git -C "\$GITHUB_WORKSPACE" rev-parse origin\/main\)[\s\S]*?git -C "\$GITHUB_WORKSPACE" archive --format=tar "\$CURRENT_MAIN_SHA" tools\/icloud_price_comparison\/data[\s\S]*?--data-dir "\$current_main_root\/tools\/icloud_price_comparison\/data"/);
  assert.match(workflow, /validate_expected_artifact[\s\S]*?sha256sum --check[\s\S]*?--archive[\s\S]*?--data-dir[\s\S]*?verify-production-deployment\.mjs/);
  assert.match(workflow, /verify_production\.outcome[^]*?!= "success"[^]*?severe_failure=true[^]*?production_not_updated[\s\S]*?PUBLISH_PRODUCTION_NOT_UPDATED/);
  assert.match(workflow, /PREPARE_SEVERE_FAILURE:[\s\S]*?UPDATE_SEVERE_FAILURE:[\s\S]*?PUBLISH_SEVERE_FAILURE:/);
  assert.match(workflow, /VERIFY_RESULT:\s*\$\{\{ needs\.verify-production\.result \}\}/);
  assert.match(workflow, /VERIFY_SEVERE_FAILURE:\s*\$\{\{ needs\.verify-production\.outputs\.severe_failure \}\}/);
  assert.match(workflow, /PREPARE_SEVERE_FAILURE[\s\S]*?status=1[\s\S]*?PUBLISH_OUTCOME[^]*?pages_built[^]*?status=0[\s\S]*?单次暂时故障[\s\S]*?exit 0/);
  assert.doesNotMatch(
    workflow,
    /PREPARE_RESULT" != success[\s\S]*?status=1/,
    'one ordinary failed run must not immediately signal a Healthchecks failure',
  );
  assert.match(workflow, /sha256sum --check icloud-price-data\.tar\.sha256/);
  assert.match(workflow, /pnpm render:static/);
  assert.doesNotMatch(workflow, /pnpm render:static:check/, 'core owns the static projection check');
  assert.match(workflow, /icloud-price-index\.html\.sha256[\s\S]*?sha256sum --check icloud-price-index\.html\.sha256/);
  assert.match(updateJob, /id: candidate_gate\s+run: pnpm test:daily-candidate[\s\S]*?id: package_data[\s\S]*?tar --format=ustar/);
  assert.match(workflow, /validate-data-artifact\.mjs"[\s\S]*?--archive icloud-price-data\.tar[\s\S]*?tar --extract[\s\S]*?--no-same-owner --no-same-permissions[\s\S]*?--data-dir unpacked\/tools\/icloud_price_comparison\/data/);
  assert.doesNotMatch(workflow, /tar -tf icloud-price-data\.tar|find unpacked\/tools\/icloud_price_comparison\/data/);
  assert.match(workflow, /validated_data=.*unpacked\/tools\/icloud_price_comparison\/data[\s\S]*?rm -rf tools\/icloud_price_comparison\/data[\s\S]*?cp -a "\$validated_data" tools\/icloud_price_comparison\/data/);
  assert.match(workflow, /stage-price-publication\.mjs/);
  assert.match(workflow, /generation-base-index\.html[\s\S]*?validate-static-page-update\.mjs[\s\S]*?tools\/icloud_price_comparison\/index\.html/);
  const stagingSource = await readFile(new URL('../scripts/stage-price-publication.mjs', import.meta.url), 'utf8');
  assert.match(stagingSource, /git\('add', '--all', '--force', '--', DATA, INDEX\)/);
  assert.match(stagingSource, /git\('write-tree'\)/);
  assert.match(stagingSource, /git\('cat-file','blob'/);
  assert.match(stagingSource, /STAGED_ARTIFACT_BYTES_CHANGED/);
  assert.match(stagingSource, /validateExtractedDataArtifact\(stagedData\)/);
  assert.ok(workflow.indexOf('stage-price-publication.mjs') < workflow.indexOf('git commit -m "chore: update iCloud prices"'));
  assert.match(workflow, /git diff --cached --quiet/);
  assert.doesNotMatch(workflow, /cp -a .*data\/\." tools\/icloud_price_comparison\/data\//, 'publisher must replace the complete validated data directory');
  assert.match(workflow, /GITHUB_TOKEN:\s*\$\{\{ github\.token \}\}[\s\S]*?push origin HEAD:main/);
  assert.match(verifier, /https:\/\/www\.linchun\.com\.cn\/tools\/icloud_price_comparison\/data\/prices\.json/);
  assert.match(verifier, /https:\/\/www\.linchun\.com\.cn\/tools\/icloud_price_comparison\/data\/history\.json/);
  assert.match(verifier, /https:\/\/www\.linchun\.com\.cn\/tools\/icloud_price_comparison\/data\/run-log\.json/);
  assert.match(verifier, /https:\/\/www\.linchun\.com\.cn\/tools\/icloud_price_comparison\//);
  assert.match(verifier, /assertStaticPageMatches\(productionHtml, observed\.prices, observed\.history\)/);
  assert.match(verifier, /DEFAULT_MAX_WAIT_MS = 5 \* 60 \* 1_000/);
  assert.match(verifier, /DEFAULT_INTERVAL_MS = 15 \* 1_000/);
  assert.match(verifier, /DEFAULT_REQUEST_TIMEOUT_MS = 10 \* 1_000/);
  assert.match(verifier, /if \(cacheBypass\)[\s\S]*?options\.cache = 'no-store'[\s\S]*?'cache-control': 'no-cache'[\s\S]*?pragma: 'no-cache'/);
  assert.match(verifier, /diagnostic \? verificationUrl\(value, runId, attempt\) : new URL\(value\)/);
  assert.match(verifier, /canonicalAssetUrl[\s\S]*?requestOptions\(signal, \{ cacheBypass: diagnostic \}\)/);
  assert.match(verifier, /schemaVersion !== 4[\s\S]*?parser !== 'cross-checked'/);
  assert.match(verifier, /observed\.prices\.generatedAt === expected\.prices\.generatedAt[\s\S]*?observed\.prices\.run\.finishedAtUtc === expected\.prices\.run\.finishedAtUtc/);
  assert.match(verifier, /pricesMatch && artifactHashesMatch\(observed, expected\)/);
  assert.match(verifier, /JSON_FILES\.every\(\(\[key\]\) => left\.hashes\[key\] === right\.hashes\[key\]\)/);
  assert.match(verifier, /\['minimumHistory', 'minimum-history\.json'\]/);
  assert.match(verifier, /assertMinimumHistoryMatches\(values\.minimumHistory, values\.prices\)/);
  assert.match(updater, /MARKET_REVIEW_DEBT/);
  assert.doesNotMatch(updater, /::warning title=Unknown Apple market requires registry review::/);
  assert.doesNotMatch(updater, /UNKNOWN_APPLE_MARKET[^\n]*(?:throw|fail)/i);

  const candidateGate = updateJob.indexOf('run: pnpm test:daily-candidate');
  const update = updateJob.indexOf('run: pnpm update:data');
  const render = updateJob.indexOf('pnpm render:static');
  const packageData = updateJob.indexOf('id: package_data');
  assert.ok(update >= 0 && update < render && render < candidateGate && candidateGate < packageData,
    'the actual rendered candidate must pass its gate before packaging');
  assert.equal((updateJob.match(/run: pnpm test:daily-candidate\b/g) ?? []).length, 1);
  const gateStep = updateJob.slice(updateJob.indexOf('id: candidate_gate'), candidateGate);
  assert.doesNotMatch(gateStep, /continue-on-error|\bif:/);
  const packageStep = updateJob.match(/id: package_data[^]*?(?=\n      - name:)/)?.[0];
  assert.ok(packageStep);
  assert.doesNotMatch(packageStep, /validate-data-artifact/);
  const packageJson = JSON.parse(await readFile(packageUrl, 'utf8'));
  assert.equal(packageJson.scripts['test:daily-candidate'],
    'node --check script.js && pnpm assets:check && pnpm render:static:check && pnpm test:data && pnpm validate:artifact');
  for (const file of ['data-contract', 'data-integrity', 'state-contract']) {
    assert.ok(packageJson.scripts['test:core'].includes('test/' + file + '.test.mjs'));
    assert.ok(packageJson.scripts['test:data'].includes('test/' + file + '.test.mjs'));
  }
  const ciWorkflow = await readFile(ciWorkflowUrl, 'utf8');
  assert.match(ciWorkflow, /run: pnpm test:daily-candidate/);
  assert.match(ciWorkflow, /run: pnpm test:core/);
  assert.match(ciWorkflow, /browser: \[chromium, firefox, webkit\]/);
  assert.ok(workflow.indexOf('id: verify_production') < workflow.indexOf('status=0'),
    'Healthcheck success must follow production verification');

});

test('requires production proof before an idempotent run reports success', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  const existingVerificationJob = workflow.slice(
    workflow.indexOf('\n  verify-existing-production:'),
    workflow.indexOf('\n  notify:')
  );
  const notifyJob = workflow.slice(workflow.indexOf('\n  notify:'));

  assert.match(
    existingVerificationJob,
    /needs: prepare[\s\S]*?if: needs\.prepare\.result == 'success' && needs\.prepare\.outputs\.should_run != 'true' && needs\.prepare\.outputs\.trigger_source != 'manual'/,
    'only a successful automatic idempotent prepare may enter existing-production verification'
  );
  assert.match(
    existingVerificationJob,
    /name: 检出已验证 main 快照[\s\S]*?ref: \$\{\{ needs\.prepare\.outputs\.validated_main_sha \}\}[\s\S]*?fetch-depth: 1[\s\S]*?persist-credentials: false/,
    'verifier and validator code must be pinned to the validated main commit'
  );
  assert.match(existingVerificationJob, /validate-data-artifact\.mjs[\s\S]*?--data-dir tools\/icloud_price_comparison\/data/);
  assert.match(
    existingVerificationJob,
    /verify-production-deployment\.mjs[\s\S]*?--expected-data-dir tools\/icloud_price_comparison\/data/,
    'the exact validated checkout must remain the expected production payload'
  );
  assert.match(
    existingVerificationJob,
    /git fetch origin main --depth=1[\s\S]*?CURRENT_MAIN_SHA=\$\(git rev-parse origin\/main\)[\s\S]*?git archive --format=tar "\$CURRENT_MAIN_SHA" tools\/icloud_price_comparison\/data[\s\S]*?--data-dir "\$current_main_root\/tools\/icloud_price_comparison\/data"[\s\S]*?--current-main-data-dir "\$RUNNER_TEMP\/current-main-artifact\/tools\/icloud_price_comparison\/data"/,
    'mutable main may be read only as the newer-deployment proof'
  );
  assert.doesNotMatch(existingVerificationJob, /pnpm update:data|EXCHANGE_RATE_API_KEY|support\.apple\.com|git commit|git push/);
  assert.match(existingVerificationJob, /verify_production\.outcome[\s\S]*?severe_failure=true[\s\S]*?production_not_updated[\s\S]*?PUBLISH_PRODUCTION_NOT_UPDATED/);

  assert.match(notifyJob, /EXISTING_VERIFY_RESULT:\s*\$\{\{ needs\.verify-existing-production\.result \}\}/);
  assert.match(notifyJob, /EXISTING_VERIFY_SEVERE_FAILURE:\s*\$\{\{ needs\.verify-existing-production\.outputs\.severe_failure \}\}/);
  assert.match(notifyJob, /EXISTING_VERIFY_SEVERE_FAILURE[^]*?status=1/,
    'an idempotent verification failure must send /1');
  assert.match(
    notifyJob,
    /SHOULD_RUN" != true[\s\S]*?TRIGGER_SOURCE" != manual[\s\S]*?EXISTING_VERIFY_RESULT" == success[\s\S]*?status=0/,
    'an idempotent run may send /0 only after production proof succeeds'
  );
  assert.match(
    notifyJob,
    /SHOULD_RUN" == true[\s\S]*?UPDATE_RESULT" == success[\s\S]*?PUBLISH_RESULT" == success[\s\S]*?VERIFY_RESULT" == success[\s\S]*?PUBLISH_OUTCOME" == pages_built[\s\S]*?PUBLISH_OUTCOME" == no_data_changes/,
    'the ordinary update success path must retain its full production proof'
  );
  assert.doesNotMatch(
    notifyJob,
    /\[\[ "\$SHOULD_RUN" != true \]\]\s*\\\s*\|\|/,
    'should_run=false must never be an unconditional Healthcheck success condition'
  );
});

test('moves full-history growth checks into a weekly read-only workflow', async () => {
  const workflow = await readFile(maintenanceWorkflowUrl, 'utf8');
  assert.match(workflow, /schedule:[\s\S]*?cron:\s*['"]15 22 \* \* 6['"]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /permissions:\s+contents: read/);
  assert.doesNotMatch(workflow, /contents: write|secrets\.|pnpm install|npm install/);
  assert.match(workflow, /actions\/checkout@[a-f0-9]{40} # v\d+[\s\S]*?fetch-depth: 0[\s\S]*?persist-credentials: false/);
  assert.match(workflow, /git count-objects -vH/);
  assert.match(workflow, /history\.json/);
  assert.match(workflow, /apple-snapshots[\s\S]*?snapshot_json_count[\s\S]*?remote_branch_count/);
  assert.match(workflow, /git_kib >= 819200[\s\S]*?::error[\s\S]*?exit 1[\s\S]*?git_kib >= 512000[\s\S]*?::warning/);
});

test('keeps pull-request validation read-only, complete, and SHA-pinned', async () => {
  const [updateWorkflow, ciWorkflow, maintenanceWorkflow, autoMergeWorkflow] = await Promise.all([
    readFile(workflowUrl, 'utf8'),
    readFile(ciWorkflowUrl, 'utf8'),
    readFile(maintenanceWorkflowUrl, 'utf8'),
    readFile(autoMergeWorkflowUrl, 'utf8'),
  ]);
  const workflows = `${updateWorkflow}\n${ciWorkflow}\n${maintenanceWorkflow}\n${autoMergeWorkflow}`;
  const actionReferences = [...workflows.matchAll(/uses:\s*[^@\s]+@([^\s#]+)/g)].map(([, reference]) => reference);
  assert.ok(actionReferences.length >= 5);
  assert.ok(actionReferences.every((reference) => /^[a-f0-9]{40}$/.test(reference)), 'all third-party actions must use full commit SHAs');

  assert.match(ciWorkflow, /pull_request:[\s\S]*?\.github\/dependabot\.yml[\s\S]*?push:[\s\S]*?\.github\/dependabot\.yml[\s\S]*?workflow_dispatch:/);
  assert.doesNotMatch(ciWorkflow, /\.github\/workflows\/\*\*/);
  assert.doesNotMatch(ciWorkflow, /update-chatgpt-prices\.yml|validate-chatgpt-prices\.yml/,
    'ChatGPT workflow-only changes must not enqueue the full iCloud browser matrix');
  for (const workflowName of [
    'auto-merge-official-actions.yml',
    'icloud-repository-maintenance.yml',
    'monitor-icloud-zh-markets.yml',
    'update-icloud-prices.yml',
    'validate-action-artifact-roundtrip.yml',
    'validate-icloud-price-comparison.yml',
    'validate-static-tools.yml'
  ]) {
    assert.ok(ciWorkflow.includes(`.github/workflows/${workflowName}`), `missing iCloud validation trigger: ${workflowName}`);
  }
  assert.match(ciWorkflow, /permissions:\s+contents: read/);
  assert.match(ciWorkflow, /uses: actions\/checkout@[a-f0-9]{40}[^]*?persist-credentials: false/);
  assert.doesNotMatch(ciWorkflow, /contents: write|secrets\./);
  assert.match(ciWorkflow, /name: 启用并校验 pnpm[\s\S]*?corepack enable[\s\S]*?pnpm --version/);
  assert.doesNotMatch(ciWorkflow, /npm install[^\n]*pnpm/);
  assert.match(ciWorkflow, /pnpm install --frozen-lockfile --ignore-scripts/);
  assert.match(ciWorkflow, /strategy:[\s\S]*?fail-fast: false[\s\S]*?browser: \[chromium, firefox, webkit\]/);
  assert.match(ciWorkflow, /pnpm exec playwright install --with-deps \$\{\{ matrix\.browser \}\}/);
  assert.match(ciWorkflow, /run: pnpm test:core/);
  assert.match(ciWorkflow, /run: pnpm test:daily-candidate/);
  assert.match(ciWorkflow, /schedule:[\s\S]*?cron:\s*['"]5 22 \* \* 0['"]/);
  assert.match(ciWorkflow, /run: pnpm validate:snapshots/);
  assert.equal(ciWorkflow.includes("if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'"), false);
  assert.match(ciWorkflow, /group: validate-icloud-price-comparison-\$\{\{ github\.ref \}\}/);
  assert.match(ciWorkflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.doesNotMatch(ciWorkflow, /run: pnpm test:browsers/);
  assert.match(ciWorkflow, /PLAYWRIGHT_BROWSER: \$\{\{ matrix\.browser \}\}[\s\S]*?node --test test\/ui-smoke\.test\.mjs/);
  const coreJob = ciWorkflow.match(/\n  core:[\s\S]*?(?=\n  browser:)/)?.[0] ?? '';
  assert.doesNotMatch(coreJob, /playwright install|test:browsers|ui-smoke/);
  assert.match(ciWorkflow, /run: pnpm audit --audit-level low/);
  assert.match(coreJob, /name: 强制关键架构更新同步文档[\s\S]*?if: github\.event_name == 'pull_request'/);
  const docsGate = coreJob.match(/- name: 强制关键架构更新同步文档[\s\S]*?(?=\n      - name: 强制已发布 marketId 永久保留)/)?.[0] ?? '';
  assert.match(docsGate, /run: node tools\/icloud_price_comparison\/scripts\/validate-documentation-change\.mjs/);
  assert.match(docsGate, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(docsGate, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  const docsValidator = await readFile(new URL('../scripts/validate-documentation-change.mjs', import.meta.url), 'utf8');
  assert.match(docsValidator, /data-model\.js/);
  assert.doesNotMatch(docsValidator, /tools\/icloud_price_comparison\/script\.js/);
  assert.ok(coreJob.indexOf('node-version: 22') < coreJob.indexOf('name: 强制关键架构更新同步文档'));
  assert.ok(coreJob.includes('name: 强制已发布 marketId 永久保留'));
  assert.ok(coreJob.includes('Published marketId removed from history ledger'));
  assert.ok(coreJob.includes('Published source identity rekeyed'));
  assert.ok(coreJob.includes('name: 检查已提交 PR 差异格式'));
  assert.ok(coreJob.includes('run: git diff --check "$BASE_SHA" HEAD'));
  assert.ok(coreJob.includes('name: 检查工作区差异格式'));
  assert.ok(coreJob.includes("if: github.event_name != 'pull_request'"));
  assert.match(coreJob, /fetch-depth: 0/);
});

test('runs the same UI acceptance suite in Chromium, Firefox, and WebKit', async () => {
  const [packageText, browserRunner, firefoxRunner, webkitRunner] = await Promise.all([
    readFile(packageUrl, 'utf8'),
    readFile(browserRunnerUrl, 'utf8'),
    readFile(firefoxRunnerUrl, 'utf8'),
    readFile(webkitRunnerUrl, 'utf8')
  ]);
  const packageJson = JSON.parse(packageText);

  assert.equal(
    packageJson.packageManager,
    'pnpm@10.14.0+sha512.ad27a79641b49c3e481a16a805baa71817a04bbe06a38d17e60e2eaee83f6a146c6a688125f5792e48dd5ba30e7da52a5cda4c3992b9ccf333f9ce223af84748'
  );
  assert.match(browserRunner, /for \(const browser of \['chromium', 'firefox', 'webkit'\]\)[\s\S]*?await runBrowserSuite\(browser\)/);
  assert.doesNotMatch(browserRunner, /Promise\.all/);
  assert.equal(packageJson.scripts['test:firefox'], 'node --test scripts/test-firefox.mjs');
  assert.equal(packageJson.scripts['test:webkit'], 'node --test scripts/test-webkit.mjs');
  assert.match(firefoxRunner, /PLAYWRIGHT_BROWSER = 'firefox'[\s\S]*?import\('\.\.\/test\/ui-smoke\.test\.mjs'\)/);
  assert.match(webkitRunner, /PLAYWRIGHT_BROWSER = 'webkit'[\s\S]*?import\('\.\.\/test\/ui-smoke\.test\.mjs'\)/);
});

test('auto-merges only isolated Dependabot scopes after the matching validation workflow succeeds', async () => {
  const [autoMergeWorkflow, dependabot] = await Promise.all([
    readFile(autoMergeWorkflowUrl, 'utf8'),
    readFile(dependabotUrl, 'utf8'),
  ]);

  assert.match(dependabot, /package-ecosystem: github-actions/);
  assert.match(dependabot, /interval: weekly/);
  assert.match(dependabot, /allow:[\s\S]*?dependency-name: ["']actions\/\*["']/);
  assert.match(dependabot, /package-ecosystem: npm[\s\S]*?directory: \/tools\/icloud_price_comparison/);
  assert.match(dependabot, /package-ecosystem: npm[\s\S]*?directory: \/tools\/browser-tests/);
  assert.doesNotMatch(dependabot, /^\s+groups:/m, 'dependency updates must remain isolated instead of grouped');
  assert.doesNotMatch(dependabot, /pip|docker/);

  assert.match(autoMergeWorkflow, /workflow_run:[\s\S]*?Validate iCloud price comparison[\s\S]*?Validate static tools[\s\S]*?completed/);
  assert.match(autoMergeWorkflow, /workflow_run\.conclusion == 'success'/);
  assert.match(autoMergeWorkflow, /workflow_run\.event == 'pull_request'/);
  assert.match(autoMergeWorkflow, /workflow_run\.actor\.login == 'dependabot\[bot\]'/);
  assert.match(autoMergeWorkflow, /workflow_run\.name == 'Validate iCloud price comparison'/);
  assert.match(autoMergeWorkflow, /startsWith\(github\.event\.workflow_run\.head_branch, 'dependabot\/github_actions\/'\)/);
  assert.match(autoMergeWorkflow, /startsWith\(github\.event\.workflow_run\.head_branch, 'dependabot\/npm_and_yarn\/tools\/icloud_price_comparison\/'\)/);
  assert.match(autoMergeWorkflow, /workflow_run\.name == 'Validate static tools'/);
  assert.match(autoMergeWorkflow, /startsWith\(github\.event\.workflow_run\.head_branch, 'dependabot\/npm_and_yarn\/tools\/browser-tests\/'\)/);
  assert.match(autoMergeWorkflow, /pull_requests\[0\]\.number > 0/);
  assert.match(autoMergeWorkflow, /permissions:\s+contents: write\s+pull-requests: write/);
  assert.doesNotMatch(autoMergeWorkflow, /pull_request_target|secrets\.(?!GITHUB_TOKEN)/);
  assert.match(autoMergeWorkflow, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}[\s\S]*?persist-credentials: false/);
  assert.match(autoMergeWorkflow, /actions\/setup-node@[a-f0-9]{40} # v\d+[\s\S]*?node-version: 22/);
  assert.match(autoMergeWorkflow, /RUN_BASE_SHA: \$\{\{ github\.event\.workflow_run\.pull_requests\[0\]\.base\.sha \}\}/);
  assert.match(autoMergeWorkflow, /RUN_HEAD_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.match(autoMergeWorkflow, /VALIDATION_WORKFLOW: \$\{\{ github\.event\.workflow_run\.name \}\}/);
  assert.match(autoMergeWorkflow, /node tools\/icloud_price_comparison\/scripts\/auto-merge-official-actions\.mjs/);
});

test('backup idempotence requires full production proof and stale updater reruns fail closed', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  assert.match(workflow, /permissions:[\s\S]*?contents: read[\s\S]*?actions: read/);
  assert.match(workflow, /executing_sha=\$\(git rev-parse HEAD\)[\s\S]*?git diff --quiet "\$executing_sha" "\$validated_main_sha" -- \.github\/workflows\/update-icloud-prices\.yml[\s\S]*?STALE_WORKFLOW_DEFINITION/);
  assert.match(workflow, /STALE_WORKFLOW_DEFINITION[\s\S]*?git checkout --detach "\$validated_main_sha"[\s\S]*?test "\$\(git rev-parse HEAD\)" = "\$validated_main_sha"/,
    'after the workflow compatibility check, prepare validators and guards must execute from the same validated main SHA');
  assert.match(workflow, /name: 检查今天完整生产成功证明[\s\S]*?id: production_proof[\s\S]*?actions\/workflows\/update-icloud-prices\.yml\/runs\?status=success&per_page=50[\s\S]*?production_success_today=/);
  assert.match(workflow, /PRODUCTION_SUCCESS_TODAY:\s*\$\{\{ steps\.production_proof\.outputs\.production_success_today \}\}[\s\S]*?node scripts\/daily-run-guard\.mjs/);
  assert.match(workflow, /classify_prepare[\s\S]*?steps\.validate_main_data\.outcome[\s\S]*?steps\.production_proof\.outcome[\s\S]*?steps\.daily_guard\.outcome/);
});

test('retained FX stays publishable but cannot report a healthy heartbeat or skip refresh', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  const classifier = workflow.match(/if ! parser=\$\(node -e '([\s\S]*?)' 2>\/dev\/null\); then/)[1];
  for (const [parser, stale, expected] of [
    ['cross-checked', false, 'cross-checked'],
    ['cross-checked', true, 'retained-fx'],
    ['fallback', true, 'fallback'],
    [null, true, 'missing'],
  ]) {
    let output = '';
    runInNewContext(classifier, {
      require: () => ({ readFileSync: () => JSON.stringify({ source: { parser }, fx: { stale } }) }),
      process: { stdout: { write: value => { output += value; } } },
    });
    assert.equal(output, expected);
  }
  const proofCode = workflow.match(/const proof = ([\s\S]*?);\n\s*console.log\(`production_success_today=/)[1];
  for (const stale of [false, true, undefined]) {
    const proof = runInNewContext(proofCode, {
      prices: { generatedAt: '2026-10-01T00:00:00Z', fx: { stale } },
      response: { workflow_runs: [] }, date: '2026-10-01', now: new Date(),
      findSuccessfulProductionWorkflowRun: () => ({ id: 'earlier-fresh-success' }),
    });
    assert.equal(Boolean(proof), stale === false, 'earlier fresh proof cannot bless a currently retained-FX snapshot');
  }
  const notify = workflow.split('      - name: 报告每日更新结果')[1].split('        run: |\n')[1]
    .split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n')
    .replace(/curl --fail[^\n]+/, 'echo "PING=$status"');
  const healthy = {
    ...process.env, HEALTHCHECK_PING_URL: 'https://example.invalid/test',
    PREPARE_RESULT: 'success', SHOULD_RUN: 'true', TRIGGER_SOURCE: 'cloudflare',
    UPDATE_RESULT: 'success', PUBLISH_RESULT: 'success', VERIFY_RESULT: 'success',
    PUBLISH_OUTCOME: 'pages_built', PREPARE_SEVERE_FAILURE: 'false',
    UPDATE_SEVERE_FAILURE: 'false', PUBLISH_SEVERE_FAILURE: 'false',
    VERIFY_SEVERE_FAILURE: 'false', EXISTING_VERIFY_SEVERE_FAILURE: 'false',
    UPDATE_RETAINED_FX: 'false',
  };
  for (const [overrides, expected] of [
    [{}, 'PING=0'],
    [{ PUBLISH_OUTCOME: 'pages_unconfirmed' }, 'PING=0'],
    [{ PUBLISH_OUTCOME: 'pages_unconfirmed', VERIFY_RESULT: 'failure', VERIFY_SEVERE_FAILURE: 'true' }, 'PING=1'],
    [{ UPDATE_RETAINED_FX: 'true' }, '宽限期'],
    [{ UPDATE_RETAINED_FX: 'true', UPDATE_SEVERE_FAILURE: 'true' }, 'PING=1'],
    [{ VERIFY_RESULT: 'failure' }, '单次暂时故障'],
  ]) {
    const output = execFileSync('bash', ['-c', notify], { env: { ...healthy, ...overrides }, encoding: 'utf8' });
    assert.ok(output.includes(expected), output);
    if (overrides.UPDATE_RETAINED_FX === 'true' && overrides.UPDATE_SEVERE_FAILURE !== 'true') assert.doesNotMatch(output, /PING=/);
  }
  assert.match(workflow, /needs\.update\.result == 'success'/, 'degradation metadata never blocks accepted snapshot publication');
});

test('main code pushes verify the deployed iCloud artifact and assets after all local checks', async () => {
  const workflow = await readFile(ciWorkflowUrl, 'utf8');
  const job = workflow.split('\n  production:\n')[1];
  assert.ok(job);
  assert.match(job, /if: github\.event_name == 'push'/);
  assert.match(job, /needs: \[core, browser\]/);
  assert.match(job, /permissions:\s*contents: read/);
  assert.doesNotMatch(job, /contents: write|secrets\.|git push|pnpm update:data/);
  assert.match(job, /persist-credentials: false/);
  assert.match(job, /verify-production-deployment\.mjs/);
  assert.match(job, /--expected-data-dir tools\/icloud_price_comparison\/data/);
  assert.match(job, /--current-main-data-dir/);
  assert.match(job, /--max-wait-ms 600000/);
});


test('Pages polling uses the shared tested bounded waiter', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  const publish = workflow.slice(workflow.indexOf('\n  publish:'), workflow.indexOf('\n  verify-production:'));
  assert.match(publish, /timeout-minutes: 25/);
  const step = workflow.slice(workflow.indexOf('      - name: 等待 Pages 构建完成'), workflow.indexOf('      - name: 分类发布故障'));
  assert.match(step, /timeout-minutes: 20/);
  assert.match(step, /node \.github\/scripts\/wait-pages-build\.mjs/);
  assert.doesNotMatch(step, /pages\/builds\/latest/);
});


test('publication main comparison fails closed before checkout/staging when git diff fails', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const workflow = await readFile(workflowUrl, 'utf8');
  const step = workflow.slice(workflow.indexOf('      - name: 确认发布基线并准备提交'),
    workflow.indexOf('      - name: 仅在最终步骤推送'));
  const script = step.slice(step.indexOf('        run: |\n') + '        run: |\n'.length)
    .split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
  const base = 'a'.repeat(40), latest = 'b'.repeat(40);
  const mock = [
    'git() {',
    '  printf "git %s\\n" "$*" >> "$TRACE"',
    '  case "$1 $2" in',
    '    "fetch origin") return 0 ;;',
    '    "rev-parse origin/main") printf "%s\\n" "$CURRENT_SHA"; return 0 ;;',
    '    "diff --name-only")',
    '      case "$SCENARIO" in',
    '        diff-failure) return 128 ;;',
    '        partial-failure) printf "css/style.css\\n"; return 128 ;;',
    '        related) printf "tools/icloud_price_comparison/data/prices.json\\n"; return 0 ;;',
    '        workflow-related) printf ".github/workflows/update-icloud-prices.yml\\n"; return 0 ;;',
    '        unrelated) printf "css/style.css\\n"; return 0 ;;',
    '        empty) return 0 ;;',
    '        *) return 99 ;;',
    '      esac ;;',
    '    "checkout --detach") return 0 ;;',
    '    "show "*) printf "<html>fixture</html>\\n"; return 0 ;;',
    '    "diff --cached") return 0 ;;',
    '    *) return 99 ;;',
    '  esac',
    '}',
    'rm() { printf "rm %s\\n" "$*" >> "$TRACE"; }',
    'cp() { printf "cp %s\\n" "$*" >> "$TRACE"; }',
    'node() { printf "node %s\\n" "$*" >> "$TRACE"; }'
  ].join('\n');
  for (const scenario of ['diff-failure', 'partial-failure', 'related', 'workflow-related', 'unrelated', 'empty', 'unchanged']) {
    await t.test(scenario, async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'icloud-base-guard-'));
      try {
        const output = path.join(root, 'output'), trace = path.join(root, 'trace');
        await writeFile(output, ''); await writeFile(trace, '');
        let failed = false, stdout = '';
        try {
          stdout = execFileSync('bash', ['--noprofile', '--norc', '-c', mock + '\n' + script], {
            encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, GENERATION_BASE_SHA:base, CURRENT_SHA:scenario === 'unchanged' ? base : latest,
              GITHUB_OUTPUT:output, RUNNER_TEMP:root, TRACE:trace, SCENARIO:scenario }
          });
        } catch (error) {
          assert.equal(error.status, 1, error.stderr);
          failed = true; stdout = String(error.stdout);
        }
        const actual = await readFile(output, 'utf8'), calls = await readFile(trace, 'utf8');
        const error = scenario.endsWith('failure');
        const sensitive = ['related', 'workflow-related'].includes(scenario);
        assert.equal(failed, error);
        assert.match(actual, /should_push=false/);
        assert.doesNotMatch(actual, /should_push=true/);
        if (error || sensitive) {
          assert.doesNotMatch(calls, /git checkout|git show|node |cp |rm /);
          assert.doesNotMatch(actual, /publish_base_sha=|publish_candidate=/);
          if (error) assert.match(stdout, /PUBLISH_BASE_COMPARISON_FAILED/);
          else assert.match(actual, /main_advanced=true/);
        } else {
          assert.match(calls, /node .*stage-price-publication\.mjs/);
          assert.match(actual, /publish_candidate=no_data_changes/);
          assert.ok(actual.includes('publish_base_sha=' + (scenario === 'unchanged' ? base : latest)));
          if (scenario === 'unchanged') assert.doesNotMatch(calls, /diff --name-only|checkout --detach/);
          else assert.match(calls, /git checkout --detach/);
        }
      } finally { await rm(root, {recursive:true, force:true}); }
    });
  }
});

test('Pages recovery is scoped to exact verified main, once, and cannot recollect or push data', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  recover-existing-production:'), workflow.indexOf('\n  notify:'));
  assert.match(job, /github\.ref == 'refs\/heads\/main' && github\.run_attempt == 1/);
  assert.match(job, /permissions:\s+contents: read\s+pages: write/);
  assert.equal((job.match(/gh api --method POST/g) ?? []).length, 1);
  assert.doesNotMatch(job, /git push|update:data|contents: write/);
  const request = job.indexOf('gh api --method POST');
  const guard = 'test "$(git rev-parse origin/main)" = "$TARGET_SHA"';
  assert.ok(job.indexOf(guard) < request && job.lastIndexOf(guard) > request);
  assert.match(job, /validate-data-artifact\.mjs[\s\S]*render-static-page\.mjs --check[\s\S]*update-asset-versions\.mjs --check[\s\S]*gh api --method POST/);
  assert.match(job, /wait-pages-build\.mjs[\s\S]*verify-production-deployment\.mjs/);
});

test('Pages API ambiguity can never substitute for exact iCloud live verification', async () => {
  const workflow = await readFile(workflowUrl, 'utf8');
  const publish = workflow.split('id: classify_publish')[1].split('\n  verify-production:')[0];
  const verify = workflow.split('\n  verify-production:')[1].split('\n  verify-existing-production:')[0];
  assert.match(publish, /steps\.push_data\.outcome[^]*?failure[^]*?publish_outcome=push_failed[^]*?pushed_sha[^]*?publish_outcome=pages_unconfirmed/);
  assert.match(verify, /current_main=\(\)[^]*?if \[\[ "\$PUBLISH_OUTCOME" != pages_unconfirmed \]\]; then[^]*?current_main=\(--current-main-data-dir[^]*?verify-production-deployment\.mjs[^]*?"\$\{current_main\[@\]\}"/);
  assert.match(verify, /steps\.verify_production\.outcome[^]*?!= "success"[^]*?production_not_updated[^]*?exit 1/);
});

test('the iCloud publisher advances to verification only for an accepted no-op or a proven push', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const tmp = await mkdtemp(path.join(tmpdir(), 'icloud-pages-classifier-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const workflow = await readFile(workflowUrl, 'utf8');
  const classifier = workflow.split('id: classify_publish')[1].split('\n  verify-production:')[0]
    .split('        run: |\n')[1].split('\n').map(line => line.slice(10)).join('\n');
  for (const [caseName, overrides, outcome, exitCode] of [
    ['Pages API errors after push', {}, 'pages_unconfirmed', 0],
    ['replacement build recorded', { 'steps.wait_pages_build.outputs.pages_built': 'true' }, 'pages_built', 0],
    ['no push', { 'steps.push_data.outputs.pushed': 'false' }, 'push_failed', 1],
    ['no verified commit SHA', { 'steps.push_data.outputs.pushed_sha': '' }, 'push_failed', 1],
    ['failed artifact', { 'steps.validate_data_artifact.outcome': 'failure' }, 'artifact_invalid', 1],
    ['main advanced', { 'steps.push_data.outputs.main_advanced': 'true' }, 'main_advanced', 1],
    ['unchanged package', { 'steps.prepare_publish.outputs.publish_candidate': 'no_data_changes', 'steps.push_data.outputs.pushed': 'false' }, 'no_data_changes', 0],
  ]) {
    const values = {
      'steps.validate_data_artifact.outcome': 'success',
      'steps.push_data.outcome': 'success',
      'steps.push_data.outputs.pushed': 'true',
      'steps.push_data.outputs.pushed_sha': 'a'.repeat(40),
      ...overrides,
    };
    const rendered = classifier.replace(/\$\{\{ ([^}]+?) \}\}/g, (_whole, name) => values[name] ?? '');
    const outputFile = path.join(tmp, outcome + '-' + Object.keys(overrides).join('-') + '.out');
    let status = 0;
    try {
      execFileSync('bash', ['-c', rendered], {
        env: { ...process.env, GITHUB_OUTPUT: outputFile }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      status = error.status;
    }
    assert.equal(status, exitCode, caseName);
    assert.ok((await readFile(outputFile, 'utf8')).split('\n').includes('publish_outcome=' + outcome), caseName);
  }
});
