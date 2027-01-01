import { makeMemory, makeSkill } from '../../../../testing/library-builders';
import { LibraryScope, MemoryRecord, SHARED_OWNER } from '../../protocol/library.interface';
import {
  filterRecords,
  groupRecords,
  LibraryFilters,
  metadataChoices,
  NO_FILTERS,
  ownerChoices,
  scopeChoices,
  tagChoices,
} from './library-filters';

type Pair = [key: string, value: string];

const path = (...pairs: Pair[]): LibraryScope['metadata'] =>
  pairs.map(([key, value]) => ({ key, value }));

const at = (id: string, scope_id: string, ...pairs: Pair[]): MemoryRecord =>
  makeMemory({ id, scope: { scope_id, metadata: path(...pairs) } });

const tagged = (id: string, tag: string | null, scope_id = ''): MemoryRecord =>
  makeMemory({ id, tag, scope: { scope_id, metadata: [] } });

const ids = (records: readonly { id: string }[]): string[] => records.map(({ id }) => id);

const ACME: Pair = ['customer', 'acme'];
const CASE_42: Pair = ['case', '42'];

describe('library filters', () => {
  const records = [
    at('everywhere', ''),
    at('support', 'support'),
    at('acme', '', ACME),
    at('case', 'support', ACME, CASE_42),
    at('reversed', '', CASE_42, ACME),
    at('contoso', 'support', ['customer', 'contoso']),
  ];

  describe('filterRecords', () => {
    it('keeps everything without a filter', () => {
      expect(filterRecords(records, NO_FILTERS)).toEqual(records);
    });

    it('tells the personal records from the shared ones', () => {
      const skills = [makeSkill({ id: 'mine' }), makeSkill({ id: 'all', owner: SHARED_OWNER })];
      expect(ids(filterRecords(skills, { ...NO_FILTERS, owner: 'personal' }))).toEqual(['mine']);
      expect(ids(filterRecords(skills, { ...NO_FILTERS, owner: 'shared' }))).toEqual(['all']);
    });

    it('keeps one scope, or the records without any', () => {
      expect(ids(filterRecords(records, { ...NO_FILTERS, scopeId: 'support' }))).toEqual([
        'support',
        'case',
        'contoso',
      ]);
      expect(ids(filterRecords(records, { ...NO_FILTERS, scopeId: '' }))).toEqual([
        'everywhere',
        'acme',
        'reversed',
      ]);
    });

    it('keeps the metadata that starts with the path, in this order only', () => {
      const keep = (...pairs: Pair[]): string[] =>
        ids(filterRecords(records, { ...NO_FILTERS, metadata: path(...pairs) }));
      expect(keep(ACME)).toEqual(['acme', 'case']);
      expect(keep(ACME, CASE_42)).toEqual(['case']);
      expect(keep(CASE_42)).toEqual(['reversed']);
    });

    it('keeps only the records without metadata on an empty path', () => {
      expect(ids(filterRecords(records, { ...NO_FILTERS, metadata: [] }))).toEqual([
        'everywhere',
        'support',
      ]);
    });

    it('is not fooled by a value that reads like a longer path', () => {
      const forged = at('forged', '', ['customer', 'acme › case: 42']);
      const metadata = path(ACME, CASE_42);
      expect(filterRecords([forged], { ...NO_FILTERS, metadata })).toEqual([]);
    });

    it('keeps one exact tag, or the records without any, in one scope or in all', () => {
      const memories = [
        tagged('1', 'style'),
        tagged('2', 'styles'),
        tagged('3', null),
        tagged('4', 'style', 'support'),
      ];
      const keep = (filters: Partial<LibraryFilters>): string[] =>
        ids(filterRecords(memories, { ...NO_FILTERS, ...filters }));
      expect(keep({ tag: 'style' })).toEqual(['1', '4']);
      expect(keep({ tag: '' })).toEqual(['3']);
      expect(keep({ tag: 'style', scopeId: 'support' })).toEqual(['4']);
    });

    it('combines the filters', () => {
      const filters = {
        owner: 'personal',
        scopeId: 'support',
        metadata: path(ACME),
        tag: null,
      } as const;
      expect(ids(filterRecords(records, filters))).toEqual(['case']);
      expect(filterRecords(records, { ...filters, owner: 'shared' })).toEqual([]);
    });
  });

  describe('choices', () => {
    const drawn = (choices: { label: string; count: number }[]): [string, number][] =>
      choices.map(({ label, count }) => [label, count]);

    it('counts the personal and the shared records', () => {
      const skills = [makeSkill(), makeSkill({ owner: SHARED_OWNER }), makeSkill()];
      expect(ownerChoices(skills).map(({ value, count }) => [value, count])).toEqual([
        [null, 3],
        ['personal', 2],
        ['shared', 1],
      ]);
    });

    it('offers all, each scope once with its exact case, then no scope', () => {
      const scoped = [at('1', 'case 42'), at('2', 'ACME'), at('3', 'acme'), at('4', 'case 9')];
      const choices = scopeChoices([...scoped, at('5', 'acme'), at('6', '')], null);
      expect(choices.map(({ value, count }) => [value, count])).toEqual([
        [null, 6],
        ['acme', 2],
        ['ACME', 1],
        ['case 9', 1],
        ['case 42', 1],
        ['', 1],
      ]);
    });

    it('offers all, each tag once, then no tag', () => {
      const memories = [tagged('1', 'style'), tagged('2', null), tagged('3', 'billing')];
      const choices = tagChoices([...memories, tagged('4', 'style')], null);
      expect(choices.map(({ value, count }) => [value, count])).toEqual([
        [null, 4],
        ['billing', 1],
        ['style', 2],
        ['', 1],
      ]);
    });

    it('offers each metadata path and each of its beginnings, once', () => {
      const choices = metadataChoices(records, null);
      expect(drawn(choices)).toEqual([
        ['', 6],
        ['case: 42', 1],
        ['case: 42 › customer: acme', 1],
        ['customer: acme', 2],
        ['customer: acme › case: 42', 1],
        ['customer: contoso', 1],
        ['', 2],
      ]);
      expect(choices[0].value).toBeNull();
      expect(choices.at(-1)!.value).toEqual([]);
      expect(choices[4].value).toEqual(path(ACME, CASE_42));
    });

    it('offers a path that is only the beginning of others', () => {
      expect(drawn(metadataChoices([at('1', '', ACME, CASE_42)], null))).toContain([
        'customer: acme',
        1,
      ]);
    });

    it('keeps two paths apart when their labels are the same', () => {
      const forged = at('forged', '', ['customer', 'acme › case: 42']);
      const choices = metadataChoices([forged, at('1', '', ACME, CASE_42)], null);
      expect(drawn(choices).filter(([label]) => label === 'customer: acme › case: 42')).toEqual([
        ['customer: acme › case: 42', 1],
        ['customer: acme › case: 42', 1],
      ]);
    });

    it('keeps a chosen value that no record has, with a count of 0', () => {
      expect(drawn(scopeChoices([], 'gone'))).toEqual([
        ['', 0],
        ['gone', 0],
        ['', 0],
      ]);
      expect(drawn(tagChoices([tagged('1', null)], 'gone'))).toEqual([
        ['', 1],
        ['gone', 0],
        ['', 1],
      ]);
      expect(drawn(metadataChoices([], path(ACME)))).toEqual([
        ['', 0],
        ['customer: acme', 0],
        ['', 0],
      ]);
    });

    it('does not repeat a chosen value', () => {
      expect(scopeChoices(records, 'support').length).toBe(3);
      expect(scopeChoices(records, '').length).toBe(3);
      expect(tagChoices([tagged('1', 'style')], 'style').length).toBe(3);
      expect(tagChoices([tagged('1', 'style')], '').length).toBe(3);
      expect(metadataChoices(records, path(ACME)).length).toBe(7);
      expect(metadataChoices(records, []).length).toBe(7);
    });
  });

  describe('groupRecords', () => {
    const drawn = (...args: Parameters<typeof groupRecords<MemoryRecord>>): [string, string[]][] =>
      groupRecords(...args).map((group) => [group.label, ids(group.records)]);

    const updated = (record: MemoryRecord, updated_at: string): MemoryRecord => ({
      ...record,
      updated_at,
    });

    it('groups by scope, sorted, with the records without any last', () => {
      expect(drawn([at('w', 'web'), ...records, at('b', 'billing')], 'scope')).toEqual([
        ['billing', ['b']],
        ['support', ['case', 'contoso', 'support']],
        ['web', ['w']],
        ['', ['reversed', 'acme', 'everywhere']],
      ]);
    });

    it('groups by the full metadata path', () => {
      expect(drawn(records, 'metadata')).toEqual([
        ['case: 42 › customer: acme', ['reversed']],
        ['customer: acme', ['acme']],
        ['customer: acme › case: 42', ['case']],
        ['customer: contoso', ['contoso']],
        ['', ['support', 'everywhere']],
      ]);
    });

    it('puts the same conditions together, the most recently updated first', () => {
      const mixed = [
        updated(at('none', 'support'), '2026-12-09T10:00:00Z'),
        updated(at('42 old', 'support', CASE_42), '2026-12-01T10:00:00Z'),
        updated(at('9', 'support', ['case', '9']), '2026-12-02T10:00:00Z'),
        // Later than the next one, and before it as text.
        updated(at('42 new', 'support', CASE_42), '2026-12-05T10:00:00.500000Z'),
        updated(at('42', 'support', CASE_42), '2026-12-05T10:00:00Z'),
      ];
      const before = [...mixed];
      expect(drawn(mixed, 'scope')).toEqual([['support', ['9', '42 new', '42', '42 old', 'none']]]);
      expect(mixed).toEqual(before);
    });

    it('orders a metadata group by scope, then by date', () => {
      const mixed = [
        updated(at('none', '', ACME), '2026-12-09T10:00:00Z'),
        updated(at('web', 'web', ACME), '2026-12-08T10:00:00Z'),
        updated(at('old', 'support', ACME), '2026-12-01T10:00:00Z'),
        updated(at('new', 'support', ACME), '2026-12-02T10:00:00Z'),
      ];
      expect(drawn(mixed, 'metadata')).toEqual([['customer: acme', ['new', 'old', 'web', 'none']]]);
    });

    it('puts the most recently updated record first without grouping', () => {
      const mixed = [
        updated(at('old', 'a'), '2026-12-01T10:00:00Z'),
        updated(at('new', 'b'), '2026-12-02T10:00:00Z'),
      ];
      expect(drawn(mixed, 'none')).toEqual([['', ['new', 'old']]]);
    });

    it('puts case 9 before case 42', () => {
      const cases = [at('42', '', CASE_42), at('9', '', ['case', '9'])];
      expect(drawn(cases, 'metadata').map(([label]) => label)).toEqual(['case: 9', 'case: 42']);
    });

    it('makes one group without grouping, and none without a record', () => {
      expect(drawn(records, 'none')).toEqual([['', ids(records)]]);
      expect(drawn([], 'none')).toEqual([]);
      expect(drawn([], 'scope')).toEqual([]);
    });
  });
});
