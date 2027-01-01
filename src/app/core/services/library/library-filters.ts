import { LibraryScope, SHARED_OWNER } from '../../protocol/library.interface';

type Metadata = LibraryScope['metadata'];

/** `null` = no filter. The empty values are those of the wire. */
export interface LibraryFilters {
  readonly owner: 'personal' | 'shared' | null;
  /** `''` = no scope. */
  readonly scopeId: string | null;
  /** The start of the path. `[]` = no metadata. */
  readonly metadata: Metadata | null;
  /** `''` = no tag. */
  readonly tag: string | null;
}

export type LibraryGrouping = 'scope' | 'metadata' | 'none';

/** One value of a filter, and the number of records it keeps on its own. */
export interface LibraryChoice<V> {
  readonly value: V;
  /** Empty for "all" and for "none", which the page names. */
  readonly label: string;
  readonly count: number;
}

export interface LibraryGroup<T> {
  /** Empty for the records without the condition. */
  readonly label: string;
  readonly records: readonly T[];
}

interface Located {
  readonly owner: string;
  readonly scope: LibraryScope;
  /** A skill has none. */
  readonly tag?: string | null;
}

/** The condition that orders the records of a group. */
const WITHIN = { scope: 'metadata', metadata: 'scope', none: 'none' } as const;

export const NO_FILTERS: LibraryFilters = {
  owner: null,
  scopeId: null,
  metadata: null,
  tag: null,
};

export function filterRecords<T extends Located>(
  records: readonly T[],
  { owner, scopeId, metadata, tag }: LibraryFilters,
): readonly T[] {
  return records.filter(
    (record) =>
      (owner === null || owner === (record.owner === SHARED_OWNER ? 'shared' : 'personal')) &&
      (scopeId === null || scopeId === record.scope.scope_id) &&
      (metadata === null || startsWith(record.scope.metadata, metadata)) &&
      (tag === null || tag === (record.tag ?? '')),
  );
}

export function ownerChoices(
  records: readonly Located[],
): LibraryChoice<LibraryFilters['owner']>[] {
  return ([null, 'personal', 'shared'] as const).map((owner) => ({
    value: owner,
    label: '',
    count: filterRecords(records, { ...NO_FILTERS, owner }).length,
  }));
}

export function scopeChoices(
  records: readonly Located[],
  chosen: string | null,
): LibraryChoice<string | null>[] {
  const inUse = records.map(({ scope }) => scope.scope_id);
  return textChoices(records, 'scopeId', inUse, chosen);
}

export function tagChoices(
  records: readonly (Located & { readonly tag: string | null })[],
  chosen: string | null,
): LibraryChoice<string | null>[] {
  const inUse = records.map(({ tag }) => tag ?? '');
  return textChoices(records, 'tag', inUse, chosen);
}

/** The chosen value is always there, even when no record has it any more. */
function textChoices(
  records: readonly Located[],
  filter: 'scopeId' | 'tag',
  inUse: readonly string[],
  chosen: string | null,
): LibraryChoice<string | null>[] {
  const named = [...new Set([...inUse, chosen ?? ''])].filter((value) => value !== '');
  return [null, ...named.sort(compareLabels), ''].map((value) => ({
    value,
    label: value ?? '',
    count: filterRecords(records, { ...NO_FILTERS, [filter]: value }).length,
  }));
}

/** Each path in use and each of its beginnings. The chosen one is always there. */
export function metadataChoices(
  records: readonly Located[],
  chosen: Metadata | null,
): LibraryChoice<Metadata | null>[] {
  const paths = records.flatMap(({ scope }) =>
    scope.metadata.map((_, index) => scope.metadata.slice(0, index + 1)),
  );
  if (chosen?.length) paths.push(chosen);
  const named = [...new Map(paths.map((path) => [pathKey(path), path])).values()].sort((a, b) =>
    compareLabels(pathLabel(a), pathLabel(b)),
  );
  return [null, ...named, []].map((metadata) => ({
    value: metadata,
    label: pathLabel(metadata ?? []),
    count: filterRecords(records, { ...NO_FILTERS, metadata }).length,
  }));
}

/**
 * Inside a group, the records with the same conditions are next to each other,
 * the most recently updated first.
 */
export function groupRecords<T extends Located & { readonly updated_at: string }>(
  records: readonly T[],
  grouping: LibraryGrouping,
): readonly LibraryGroup<T>[] {
  // Parsed: the server leaves out the microseconds when they are zero.
  const latestFirst = [...records].sort(
    (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
  );
  return groupBy(latestFirst, grouping).map((group) => ({
    label: group.label,
    records: groupBy(group.records, WITHIN[grouping]).flatMap((same) => same.records),
  }));
}

/** Sorted by label, the records without the condition last. */
function groupBy<T extends Located>(
  records: readonly T[],
  grouping: LibraryGrouping,
): readonly LibraryGroup<T>[] {
  const groups = new Map<string, { label: string; records: T[] }>();
  for (const record of records) {
    const { key, label } = groupOf(record.scope, grouping);
    const group = groups.get(key);
    if (group) {
      group.records.push(record);
    } else {
      groups.set(key, { label, records: [record] });
    }
  }
  return [...groups.values()].sort(
    (a, b) => Number(a.label === '') - Number(b.label === '') || compareLabels(a.label, b.label),
  );
}

function groupOf(
  { scope_id, metadata }: LibraryScope,
  grouping: LibraryGrouping,
): { key: string; label: string } {
  switch (grouping) {
    case 'scope':
      return { key: scope_id, label: scope_id };
    case 'metadata':
      return { key: pathKey(metadata), label: pathLabel(metadata) };
    case 'none':
      return { key: '', label: '' };
  }
}

/** Every path starts with `[]`, which stands for no metadata at all. */
function startsWith(path: Metadata, start: Metadata): boolean {
  if (start.length === 0) return path.length === 0;
  return start.every(({ key, value }, i) => path[i]?.key === key && path[i].value === value);
}

/** The label is not one: a value may contain its separators. */
export function pathKey(path: Metadata): string {
  return JSON.stringify(path.map(({ key, value }) => [key, value]));
}

function pathLabel(path: Metadata): string {
  return path.map(({ key, value }) => `${key}: ${value}`).join(' › ');
}

function compareLabels(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}
