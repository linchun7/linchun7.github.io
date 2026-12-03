import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SHA = /^[a-f0-9]{40}$/;
const SAFE_PATHS = new Set([
  'tools/chatgpt_price_comparison/README.md',
  'tools/chatgpt_price_comparison/scripts/recheck-production.sh',
  '.github/scripts/wait-pages-build.mjs',
  '.github/scripts/wait-pages-build.test.mjs',
]);

export function releaseOnlyScope(event, {
  repository, checkoutSha,
  git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 15_000 }),
} = {}) {
  try {
    const pr = event?.pull_request;
    const base = pr?.base?.sha;
    const head = pr?.head?.sha;
    if (!repository || event?.repository?.full_name !== repository
      || pr?.base?.repo?.full_name !== repository || pr?.head?.repo?.full_name !== repository
      || !event.repository.default_branch || pr.base.ref !== event.repository.default_branch
      || ![base, head, checkoutSha].every(sha => SHA.test(sha || ''))) return false;
    if (git(['rev-parse', 'HEAD']).trim() !== checkoutSha) return false;
    const parents = git(['rev-list', '--parents', '-n', '1', checkoutSha]).trim().split(/\s+/);
    if (parents.length !== 3 || parents[0] !== checkoutSha || parents[1] !== base || parents[2] !== head) return false;

    // Inspect the actual tree under test, including every path outside this project.
    const diff = git(['diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, checkoutSha, '--']);
    const fields = diff.split('\0');
    if (fields.pop() !== '' || fields.length === 0 || fields.length % 2 !== 0) return false;
    const seen = new Set();
    for (let index = 0; index < fields.length; index += 2) {
      const match = /^:(100644|100755) \1 [a-f0-9]{40} [a-f0-9]{40} M$/.exec(fields[index]);
      const filename = fields[index + 1];
      if (!match || !SAFE_PATHS.has(filename) || seen.has(filename)) return false;
      seen.add(filename);
    }
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  let event;
  try { event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')); }
  catch { event = {}; }
  const releaseOnly = releaseOnlyScope(event, {
    repository: process.env.GITHUB_REPOSITORY,
    checkoutSha: process.env.GITHUB_SHA,
  });
  appendFileSync(process.env.GITHUB_OUTPUT, 'release_only=' + releaseOnly + '\n');
  console.log('ChatGPT PR scope: release_only=' + releaseOnly);
}
