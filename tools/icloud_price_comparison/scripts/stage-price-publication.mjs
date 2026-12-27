import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {parseJsonStrictBytes, validateExtractedDataArtifact} from './validate-data-artifact.mjs';
import {advanceMinimumHistory, assertMinimumHistoryMatches} from './minimum-history.mjs';
import {snapshotObservations} from './market-evidence.mjs';
import {assertSafeStaticPageUpdate} from './validate-static-page-projection.mjs';

const DATA = 'tools/icloud_price_comparison/data';
const INDEX = 'tools/icloud_price_comparison/index.html';
async function files(directory, prefix = '') {
  const out = [];
  for (const entry of await readdir(directory, {withFileTypes:true})) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) out.push(...await files(path.join(directory, entry.name), relative + '/'));
    else if (entry.isFile()) out.push(relative);
    else throw new Error('STAGED_ARTIFACT_UNSAFE_ENTRY');
  }
  return out.sort();
}

// The candidate can be internally consistent even after losing earlier evidence.
// Replay one daily update from the checked-out publication, using only Git blobs.
function assertPublicationContinuity(git, base, tree, prices) {
  const read = (ref, file) => parseJsonStrictBytes(git('cat-file','blob',ref+':'+DATA+'/'+file), file);
  const previous = read(base, 'prices.json');
  const ledger = read(base, 'minimum-history.json');
  assertMinimumHistoryMatches(ledger, previous);
  if (!isDeepStrictEqual(read(tree, 'minimum-history.json'), advanceMinimumHistory(ledger, prices))) {
    throw new Error('MINIMUM_HISTORY_DISCONTINUITY');
  }

  const oldLog = read(base, 'run-log.json');
  const log = read(tree, 'run-log.json');
  const expectedRuns = previous.generatedAt === prices.generatedAt
    ? oldLog.runs
    : [...oldLog.runs, log.runs.at(-1)].slice(-oldLog.retention);
  if (log.retention !== oldLog.retention || !isDeepStrictEqual(log.runs, expectedRuns)) {
    throw new Error('RUN_LOG_DISCONTINUITY');
  }

  // Preserve revision hashes and activation order, including A → B → A.
  // validateExtractedDataArtifact has already matched every hash to its file.
  const index = 'apple-snapshots/index.json';
  const snapshots = read(tree, index).snapshots;
  for (const [i, publication] of read(base, index).snapshots.entries()) {
    const prior = snapshotObservations(publication);
    if (snapshots[i]?.publishedDate !== publication.publishedDate
      || !isDeepStrictEqual(snapshotObservations(snapshots[i]).slice(0, prior.length), prior)) {
      throw new Error('APPLE_SNAPSHOT_DISCONTINUITY: '+publication.publishedDate);
    }
  }
}

export async function stagePricePublication({repoRoot, validatedData, validatedIndex, baseIndex}) {
  await validateExtractedDataArtifact(validatedData);
  const git = (...args) => execFileSync('git', args, {cwd:repoRoot, maxBuffer:64*1024*1024});
  const baseTree = git('rev-parse','HEAD^{tree}').toString().trim();
  // A repository ignore rule must not omit a validated new snapshot.
  git('add', '--all', '--force', '--', DATA, INDEX);
  const changed = git('diff','--cached','--name-only','-z').toString().split('\0').filter(Boolean);
  if (changed.some(name => name !== INDEX && !name.startsWith(DATA + '/'))) throw new Error('UNEXPECTED_STAGED_PATH');
  const tree = git('write-tree').toString().trim();
  const directory = await mkdtemp(path.join(tmpdir(), 'icloud-staged-'));
  try {
    const stagedData = path.join(directory,DATA), stagedIndex = path.join(directory,INDEX);
    const expectedFiles = await files(validatedData);
    const expectedPaths = [...expectedFiles.map(name => DATA+'/'+name),INDEX].sort();
    const actualPaths = git('ls-tree','-r','--name-only','-z',tree,'--',DATA,INDEX).toString().split('\0').filter(Boolean).sort();
    if (JSON.stringify(expectedPaths) !== JSON.stringify(actualPaths)) throw new Error('STAGED_ARTIFACT_FILE_SET_CHANGED');
    // Read raw Git blobs. Archive/checkout filters must not conceal a transformed committed blob.
    for (const relative of expectedPaths) {
      const expected = await readFile(relative === INDEX ? validatedIndex : path.join(validatedData,relative.slice(DATA.length+1)));
      const actual = git('cat-file','blob',tree+':'+relative);
      if (!expected.equals(actual)) throw new Error('STAGED_ARTIFACT_BYTES_CHANGED: '+relative);
      const destination = path.join(directory,relative);
      await mkdir(path.dirname(destination),{recursive:true});
      await writeFile(destination,actual);
    }
    const [actualIndex,base] = await Promise.all([readFile(stagedIndex),readFile(baseIndex,'utf8')]);
    await validateExtractedDataArtifact(stagedData);
    const prices = JSON.parse(await readFile(path.join(stagedData,'prices.json'),'utf8'));
    const history = JSON.parse(await readFile(path.join(stagedData,'history.json'),'utf8'));
    assertPublicationContinuity(git, baseTree, tree, prices);
    assertSafeStaticPageUpdate(base, actualIndex.toString('utf8'), prices, history);
    return {tree, files:expectedFiles.length};
  } finally {await rm(directory,{recursive:true,force:true});}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [validatedData,validatedIndex,baseIndex] = process.argv.slice(2);
  if (!validatedData || !validatedIndex || !baseIndex || process.argv.length !== 5) throw new Error('Usage: stage-price-publication.mjs VALIDATED_DATA VALIDATED_INDEX BASE_INDEX');
  console.log('Staged publication verified:', await stagePricePublication({repoRoot:process.cwd(),validatedData,validatedIndex,baseIndex}));
}
