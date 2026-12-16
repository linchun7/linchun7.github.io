import { isValidIsoTimestamp } from '../data-contract.js';
import { formatBeijingDate } from './run-context.mjs';
import { normalizedNameKey, resolveMarket } from './market-registry.mjs';

// The first source spelling in chronological snapshot evidence anchors a fallback
// ID. Never trust history.json's claimed ID as its own proof, and never hash a
// later case-only spelling again. Registry aliases still resolve to the same ID.
export function createSnapshotMarketResolver(index, snapshots, resolve = resolveMarket) {
  const firstByName = new Map();
  for (const publication of index.snapshots) {
    for (const revision of publication.revisions) {
      const snapshot = snapshots.get(revision.dataFile);
      if (!snapshot) throw new Error(`Missing market identity evidence: ${revision.dataFile}`);
      for (const { country } of snapshot.countries) {
        const key = normalizedNameKey(country);
        const market = resolve(country);
        const prior = firstByName.get(key);
        if (prior && !market.unknown && prior.id !== market.id) {
          throw new Error(`MARKET_IDENTITY_REKEY: ${country} changes ${prior.id} to ${market.id}`);
        }
        if (!prior) firstByName.set(key, market);
      }
    }
  }
  return (sourceName) => {
    const first = firstByName.get(normalizedNameKey(sourceName));
    if (!first) throw new Error(`Market source name has no snapshot evidence: ${sourceName}`);
    return { ...resolve(sourceName), id: first.id };
  };
}

// Exact evidence anchors only. Publication dating is for archive reconstruction;
// first confirmation dates an online observation. No interval/tolerance inference.
export function evidenceDateAnchors(publication, revision) {
  if (revision.observedAtUtc) return [revision.observedAt];
  return [...new Set([publication.publishedDate, revision.firstConfirmedDate].filter(Boolean))];
}

// Legacy publications have an implicit timeline ordered by first confirmation.
// Once a revision returns, preserve that known prefix and append exact live
// observations; contentRevision metadata and source evidence are never rewritten.
export function snapshotObservations(publication) {
  const { revisions, activations, publishedDate } = publication;
  if (activations === undefined) return revisions;
  const reject = () => { throw new Error(`Invalid Apple snapshot activations for ${publishedDate}`); };
  if (!Array.isArray(activations) || activations.length < 3 || activations.length > 4096) reject();
  const byHash = new Map(revisions.map((revision) => [revision.contentHash, revision]));
  const seen = new Set();
  let previousHash = null;
  let previousDate = '';
  let previousTime = null;
  let restored = false;
  const observed = activations.map((event) => {
    const revision = byHash.get(event?.contentHash);
    if (!revision || previousHash === event.contentHash) reject();
    const isExact = Object.hasOwn(event, 'observedAtUtc');
    if (Object.keys(event).length !== (isExact ? 2 : 1)
      || (!isExact && (previousTime || seen.has(event.contentHash)))
      || (isExact && (!isValidIsoTimestamp(event.observedAtUtc)
        || Date.parse(event.observedAtUtc) > Date.now() + 5 * 60 * 1000
        || (previousTime && event.observedAtUtc <= previousTime)))) reject();
    // The first exact entry must be the return that required explicit activation.
    if (isExact && !previousTime && !seen.has(event.contentHash)) reject();
    const observedAt = isExact ? formatBeijingDate(event.observedAtUtc) : revision.firstConfirmedDate;
    if (observedAt < publishedDate || observedAt < previousDate || observedAt < revision.firstConfirmedDate) reject();
    if (isExact) previousTime = event.observedAtUtc;
    if (seen.has(event.contentHash)) restored = true;
    seen.add(event.contentHash);
    previousHash = event.contentHash;
    previousDate = observedAt;
    return isExact ? { ...revision, observedAt, observedAtUtc: event.observedAtUtc } : revision;
  });
  if (!restored || seen.size !== byHash.size
    || observed[0].contentHash !== revisions[0].contentHash) reject();
  return observed;
}
