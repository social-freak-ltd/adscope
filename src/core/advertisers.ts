import type { Advertiser } from "../schema/ad.js";

/** The best match for a name: exact, then prefix, then substring, then most ads. */
export function pickAdvertiser(name: string, candidates: Advertiser[]): Advertiser | undefined {
  const wanted = normaliseName(name);
  const score = (candidate: Advertiser) => {
    const actual = normaliseName(candidate.name);
    if (actual === wanted) return 3;
    if (actual.startsWith(wanted)) return 2;
    return actual.includes(wanted) ? 1 : 0;
  };
  return [...candidates].sort(
    (a, b) => score(b) - score(a) || (b.adCount ?? 0) - (a.adCount ?? 0),
  )[0];
}

function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}
