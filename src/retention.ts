export interface PrEntry {
  name: string;
  committedAt: number;
}

const PR_NAME_PATTERN = /^pr-\d+$/;

export function selectPruned(entries: PrEntry[], current: string, keep: number): string[] {
  if (keep <= 0) return [];

  const others = entries
    .filter((entry) => PR_NAME_PATTERN.test(entry.name) && entry.name !== current)
    .sort(
      (a, b) => b.committedAt - a.committedAt || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );

  return others.slice(keep - 1).map((entry) => entry.name);
}
