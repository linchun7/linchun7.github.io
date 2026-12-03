import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { releaseOnlyScope } from './release-validation-scope.mjs';
import { dependencyOnlyScope, validationScope, parseRawDiff, isDependencyFileSet } from './validation-scope.mjs';

const BASE = 'a'.repeat(40), HEAD = 'b'.repeat(40), MERGE = 'c'.repeat(40), ANCESTOR = 'd'.repeat(40);
const PACKAGE = 'tools/chatgpt_price_comparison/package.json';
const LOCK = 'tools/chatgpt_price_comparison/pnpm-lock.yaml';
const currentManifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const manifest = { ...currentManifest, devDependencies: { playwright: '1.63.0' } };
const candidate = { ...manifest, devDependencies: { playwright: '1.64.0' } };
const event = () => ({
  repository: { full_name: 'owner/repository', default_branch: 'main' },
  pull_request: {
    user: { login: 'dependabot[bot]', type: 'Bot' },
    base: { sha: BASE, ref: 'main', repo: { full_name: 'owner/repository' } },
    head: { sha: HEAD, ref: 'dependabot/npm_and_yarn/tools/chatgpt_price_comparison/playwright-1.64.0', repo: { full_name: 'owner/repository' } },
  },
});
const record = (path, mode = '100644', status = 'M') => ':100644 ' + mode + ' ' + BASE + ' ' + HEAD + ' ' + status + '\0' + path + '\0';
const raw = () => record(PACKAGE) + record(LOCK);

function options(overrides = {}) {
  return {
    repository: 'owner/repository', checkoutSha: MERGE,
    regenerate: async () => 'official lock\n',
    git: args => {
      if (args[0] === 'rev-parse') return MERGE + '\n';
      if (args[0] === 'rev-list') return [MERGE, BASE, HEAD].join(' ') + '\n';
      if (args[0] === 'merge-base') return ANCESTOR + '\n';
      if (args[0] === 'diff') {
        assert.deepEqual(args, ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', ANCESTOR, HEAD, '--']);
        return raw();
      }
      if (args[0] === 'show' && args[1] === ANCESTOR + ':' + PACKAGE) return JSON.stringify(manifest);
      if (args[0] === 'show' && args[1] === HEAD + ':' + PACKAGE) return JSON.stringify(candidate);
      if (args[0] === 'show' && args[1] === HEAD + ':' + LOCK) return 'official lock\n';
      throw new Error('unexpected Git request ' + JSON.stringify(args));
    },
    ...overrides,
  };
}

test('only exact modified manifest+lock regular files qualify, with NUL-safe complete Git records', () => {
  assert.equal(isDependencyFileSet(parseRawDiff(raw())), true);
  for (const diff of [
    record(LOCK), raw() + record('tools/chatgpt_price_comparison/scripts/pipeline.py'),
    raw() + record('.npmrc'), raw() + record('strange\nfilename'),
    record(PACKAGE, '120000') + record(LOCK),
    record(PACKAGE, '100755') + record(LOCK),
    record(PACKAGE, '100644', 'A') + record(LOCK),
    record(PACKAGE) + record(PACKAGE),
  ]) assert.equal(isDependencyFileSet(parseRawDiff(diff)), false);
  for (const diff of [raw().slice(0, -1), 'partial\0', ':100644 100644 ' + BASE + ' ' + HEAD + ' R100\0old\0new\0']) {
    assert.throws(() => parseRawDiff(diff));
  }
});

test('accepts a genuine same-repository dependency PR bound to its base/head checkout', async () => {
  assert.equal(await dependencyOnlyScope(event(), options()), true);
});

test('author lookalikes, forks, wrong branches and base/head bindings retain live validation', async () => {
  for (const mutate of [
    e => { e.pull_request.user.login = 'dependabot'; },
    e => { e.pull_request.user.type = 'User'; },
    e => { e.pull_request.head.repo.full_name = 'fork/repository'; },
    e => { e.pull_request.base.repo.full_name = 'other/repository'; },
    e => { e.pull_request.head.ref = 'dependabot/npm_and_yarn/tools/browser-tests/playwright-1.64.0'; },
    e => { e.pull_request.base.ref = 'other'; },
    e => { e.pull_request.head.sha = 'e'.repeat(40); },
    e => { e.pull_request.base.sha = 'f'.repeat(40); },
    e => { e.pull_request.head.sha = '--option'; },
    e => { e.repository.full_name = 'other/repository'; },
  ]) {
    const value = event(); mutate(value);
    assert.equal((await validationScope(value, options())).dependencyOnly, false);
  }
  assert.equal((await validationScope(event(), options({ checkoutSha: HEAD }))).dependencyOnly, false);
  assert.equal((await validationScope({}, options())).dependencyOnly, false);
});

test('code/config changes, malformed evidence, scripts/registry/integrity edits and network failure retain live validation', async () => {
  const normal = options().git;
  for (const git of [
    args => args[0] === 'diff' ? raw() + record('tools/chatgpt_price_comparison/scripts/pipeline.py') : normal(args),
    args => args[0] === 'diff' ? raw().slice(0, -1) : normal(args),
    args => args[0] === 'show' && args[1] === HEAD + ':' + PACKAGE ? '{invalid' : normal(args),
    args => args[0] === 'show' && args[1] === HEAD + ':' + PACKAGE ? JSON.stringify({ ...candidate, scripts: { bypass: 'true' } }) : normal(args),
    args => args[0] === 'show' && args[1] === HEAD + ':' + LOCK ? 'forged registry/integrity/extra dependency' : normal(args),
    () => { throw new Error('Git unavailable'); },
  ]) assert.equal((await validationScope(event(), options({ git }))).dependencyOnly, false);
  assert.equal((await validationScope(event(), options({
    regenerate: async () => { throw new Error('npm unavailable'); },
  }))).dependencyOnly, false);
});

test('a failed ChatGPT Pages poll requires exact canonical proof, not supersession', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/update-chatgpt-prices.yml', import.meta.url), 'utf8');
  const publish = workflow.split('\n  publish:')[1].split('\n  verify-production:')[0];
  const verify = workflow.split('\n  verify-production:')[1].split('\n  verify-existing-production:')[0];
  assert.match(publish, /pages_unconfirmed:.*steps\.pages\.outcome == 'failure'/);
  assert.match(publish, /id: pages[^]*?continue-on-error: true[^]*?if: steps\.push_data\.outputs\.pushed == 'true'/);
  assert.match(verify, /PUBLISHED_SHA_MISSING[^]*?if \[\[ "\$PAGES_UNCONFIRMED" == true \]\]; then[^]*?exit 0[^]*?SUPERSEDED_CHATGPT_UPDATE_VERIFY/);
  assert.match(verify, /id: recheck[^]*?pages_unconfirmed != 'true'/);
  assert.match(verify, /pages_unconfirmed == 'true' && steps\.verification\.outcome != 'success'[^]*?CHATGPT_PAGES_UNCONFIRMED[^]*?exit 1/);
});

const docs = 'tools/chatgpt_price_comparison/README.md';
const waiter = '.github/scripts/wait-pages-build.mjs';
function releaseOptions(diff) {
  const fallback = options().git;
  return options({ git: args => {
    if (args[0] !== 'diff') return fallback(args);
    assert.deepEqual(args, ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', BASE, MERGE, '--']);
    return diff;
  } });
}

test('the exact same-repo merged tree can exempt only documented release changes', () => {
  assert.equal(releaseOnlyScope(event(), releaseOptions(record(docs))), true);
  assert.equal(releaseOnlyScope(event(), releaseOptions(record(docs) + record(waiter))), true);
  for (const path of [
    'tools/chatgpt_price_comparison/markets.json',
    'tools/chatgpt_price_comparison/data/prices.json',
    'tools/chatgpt_price_comparison/app.js',
    'tools/chatgpt_price_comparison/index.template.html',
    'tools/chatgpt_price_comparison/scripts/pipeline.py',
    'tools/chatgpt_price_comparison/scripts/verify-production.mjs',
    'tools/chatgpt_price_comparison/scripts/release-validation-scope.mjs',
    '.github/workflows/validate-chatgpt-prices.yml',
    '.github/workflows/update-chatgpt-prices.yml',
    'tools/icloud_price_comparison/README.md',
    PACKAGE, LOCK, '.gitattributes', '.github/scripts/wait-pages-build-copy.mjs',
  ]) {
    assert.equal(releaseOnlyScope(event(), releaseOptions(record(docs) + record(path))), false, path);
  }
});

test('empty, malformed, renamed, duplicate, unsafe modes and untrusted PR metadata retain full validation', () => {
  for (const diff of [
    '', record(docs).slice(0, -1), record(docs, '100644', 'A'), record(docs, '100644', 'D'),
    record(docs, '120000'), record(docs) + record(docs),
    record(docs).replace('100644 100644', '100644 100755'), record(docs, '100644', 'R'),
  ]) assert.equal(releaseOnlyScope(event(), releaseOptions(diff)), false, diff);
  for (const mutate of [
    e => { e.pull_request.head.repo.full_name = 'fork/repository'; },
    e => { e.pull_request.base.sha = HEAD; },
    e => { e.pull_request.head.sha = MERGE; },
    e => { e.pull_request.base.ref = 'not-main'; },
  ]) {
    const value = event(); mutate(value);
    assert.equal(releaseOnlyScope(value, releaseOptions(record(waiter))), false);
  }
  assert.equal(releaseOnlyScope(event(), options({ git: () => { throw new Error('missing Git'); } })), false);
  assert.equal(releaseOnlyScope({}, options()), false);
});

test('a proven release-only or docs PR saves browser and live-source work without changing daily or main proof', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/validate-chatgpt-prices.yml', import.meta.url), 'utf8');
  const scope = workflow.split('\n  validation-scope:')[1].split('\n  tests:')[0];
  const core = workflow.split('\n  tests:')[1].split('\n  browser-matrix:')[0];
  const browser = workflow.split('\n  browser-matrix:')[1].split('\n  production-smoke:')[0];
  const main = workflow.split('\n  production-smoke:')[1].split('\n  live-source:')[0];
  const live = workflow.split('\n  live-source:')[1];
  assert.match(scope, /if: github\.event_name == 'pull_request'/);
  assert.match(scope, /git show "\$BASE_SHA:\$path"[^]*?node "\$selector"[^]*?release_only=false/);
  assert.match(core, /wait-pages-build\.test\.mjs/);
  assert.match(core, /unittest discover/);
  assert.match(browser, /!cancelled\(\) && needs\.tests\.result == 'success' && needs\.validation-scope\.outputs\.release_only != 'true'/);
  assert.match(browser, /browser: \[chromium, firefox, webkit\]/);
  assert.match(main, /!cancelled\(\) && github\.event_name == 'push' && needs\.tests\.result == 'success' && needs\.browser-matrix\.result == 'success'[^]*?needs: \[tests, browser-matrix\]/);
  assert.match(main, /verify-production\.mjs/);
  assert.match(live, /dependency_only != 'true' && needs\.validation-scope\.outputs\.release_only != 'true'/);
  assert.match(live, /validate_live_candidate/);
});

test('the CLI classifies actual Git merge trees and fails wide for mixed changes', async t => {
  const { execFileSync } = await import('node:child_process');
  const { mkdir, mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const cwd = await mkdtemp(join(tmpdir(), 'chatgpt-release-scope-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const file = name => join(cwd, name);
  const app = 'tools/chatgpt_price_comparison/app.js';
  await mkdir(dirname(file(docs)), { recursive: true });
  await writeFile(file(docs), 'original\n');
  await writeFile(file(app), 'export {};\n');
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('add', '--', docs, app);
  git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-c', 'topic');
  await writeFile(file(docs), 'documentation edit\n');
  git('add', '--', docs);
  git('commit', '-m', 'docs');
  const eventPath = file('event.json');
  const out = file('output');
  const selector = fileURLToPath(new URL('./release-validation-scope.mjs', import.meta.url));

  async function check(branch, expected) {
    const head = git('rev-parse', 'topic');
    git('switch', '-c', branch, base);
    git('merge', '--no-ff', '--no-edit', 'topic');
    const value = event();
    value.pull_request.base.sha = base;
    value.pull_request.head.sha = head;
    await writeFile(eventPath, JSON.stringify(value));
    await writeFile(out, '');
    execFileSync(process.execPath, [selector], {
      cwd, env: { ...process.env, GITHUB_SHA: git('rev-parse', 'HEAD'), GITHUB_REPOSITORY: value.repository.full_name,
        GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: out },
    });
    assert.equal(await readFile(out, 'utf8'), 'release_only=' + expected + '\n');
  }
  await check('test-docs', 'true');
  git('switch', 'topic');
  await writeFile(file(app), 'export const changed = true;\n');
  git('add', '--', app);
  git('commit', '-m', 'mixed code');
  await check('test-mixed', 'false');
});
