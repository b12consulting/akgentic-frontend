import { computed, inject, Injectable, signal, WritableSignal } from '@angular/core';

import { HttpError } from '../../platform/http/fetch.service';
import { LibraryApiService } from '../../platform/http/library-api.service';
import {
  LibraryCreates,
  LibraryKind,
  LibraryRecords,
  LibraryUpdates,
  MemoryRecord,
  SkillImportResult,
  SkillRecord,
  SkillSummary,
} from '../../protocol/library.interface';

export interface LibraryList<T> {
  readonly status: 'loading' | 'error' | 'ready';
  readonly records: readonly T[];
}

/** The record shown in detail. Only a skill has something left to fetch. */
export type OpenedRecord =
  | { readonly kind: 'memories'; readonly record: MemoryRecord }
  | {
      readonly kind: 'skills';
      readonly record: SkillSummary;
      readonly status: 'loading' | 'error' | 'ready';
      /** Empty until `ready`. */
      readonly content: string;
    };

/** In place of the record with the same id, or first if it is new. */
function withRecord<T extends { id: string }>(record: T): (records: readonly T[]) => readonly T[] {
  return (records) =>
    records.some(({ id }) => id === record.id)
      ? records.map((existing) => (existing.id === record.id ? record : existing))
      : [record, ...records];
}

function withoutRecord<T extends { id: string }>(
  removed: string,
): (records: readonly T[]) => readonly T[] {
  return (records) => records.filter(({ id }) => id !== removed);
}

function hasStatus(err: unknown, status: number): boolean {
  return err instanceof HttpError && err.status === status;
}

/**
 * The library page's state: its two lists and the open record.
 *
 * Each request writes its answer only if the state it started from is still
 * there, so a late answer never replaces a newer one.
 *
 * Provided on the route, whose injector outlives the page. The page calls
 * `load()` each time it opens.
 */
@Injectable()
export class LibraryService {
  private readonly api = inject(LibraryApiService);

  private readonly skillList = signal<LibraryList<SkillSummary>>({ status: 'loading', records: [] });
  /** Every memory of the server, those an agent deleted included. */
  private readonly memoryList = signal<LibraryList<MemoryRecord>>({
    status: 'loading',
    records: [],
  });
  private readonly openedRecord = signal<OpenedRecord | null>(null);

  readonly skills = this.skillList.asReadonly();
  /** Without the memories an agent deleted. */
  readonly memories = computed<LibraryList<MemoryRecord>>(() => {
    const { status, records } = this.memoryList();
    return { status, records: records.filter(({ deleted_at }) => !deleted_at) };
  });
  /** Those an agent deleted, the last one first. */
  readonly deletedMemories = computed<readonly MemoryRecord[]>(() => {
    const deletedAt = (memory: MemoryRecord): number => Date.parse(memory.deleted_at ?? '');
    return this.memoryList()
      .records.filter(({ deleted_at }) => deleted_at)
      .sort((a, b) => deletedAt(b) - deletedAt(a));
  });
  readonly opened = this.openedRecord.asReadonly();
  /** An export is in flight. Kept here, since its button goes away with the tab. */
  exporting = false;

  /** Start afresh: no open record, and both lists read again. */
  load(): void {
    this.close();
    void this.loadSkills();
    void this.loadMemories();
  }

  loadSkills(): Promise<void> {
    return this.loadList(this.skillList, () => this.api.listSkills());
  }

  loadMemories(): Promise<void> {
    return this.loadList(this.memoryList, () => this.api.listMemories());
  }

  openMemory(record: MemoryRecord): void {
    this.openedRecord.set({ kind: 'memories', record });
  }

  async openSkill(record: SkillSummary): Promise<void> {
    const loading: OpenedRecord = { kind: 'skills', record, status: 'loading', content: '' };
    this.openedRecord.set(loading);

    let result: OpenedRecord;
    try {
      const full = await this.api.get('skills', record.id);
      result = { kind: 'skills', record: full, status: 'ready', content: full.content };
    } catch {
      result = { ...loading, status: 'error' };
    }
    if (this.openedRecord() === loading) {
      this.openedRecord.set(result);
    }
  }

  close(): void {
    this.openedRecord.set(null);
  }

  /** Rejects with the API's failure, which the user has not been told about. */
  async create<K extends LibraryKind>(kind: K, record: LibraryCreates[K]): Promise<void> {
    this.put(kind, await this.api.create(kind, record));
  }

  /** Rejects as `create` does. A record that no longer exists leaves the list. */
  async update<K extends LibraryKind>(
    kind: K,
    id: string,
    record: LibraryUpdates[K],
  ): Promise<void> {
    try {
      this.put(kind, await this.api.update(kind, id, record));
    } catch (err) {
      if (hasStatus(err, 404)) this.drop(kind, id);
      throw err;
    }
  }

  /**
   * Rejects as `create` does. A record that no longer exists leaves the list, and
   * one that changed is read again, without a second try.
   */
  async restore<K extends LibraryKind>(
    kind: K,
    { id, version: expected_version }: Pick<LibraryRecords[K], 'id' | 'version'>,
    version: number,
  ): Promise<void> {
    try {
      this.put(kind, await this.api.restore(kind, id, { version, expected_version }));
    } catch (err) {
      if (hasStatus(err, 404)) this.drop(kind, id);
      if (hasStatus(err, 409)) await this.reload(kind, id).catch(() => undefined);
      throw err;
    }
  }

  /**
   * The current record, or `null` if it no longer exists, a memory an agent
   * deleted included. The list follows. Rejects as `create` does.
   */
  async reload<K extends LibraryKind>(kind: K, id: string): Promise<LibraryRecords[K] | null> {
    let record: LibraryRecords[K];
    try {
      record = await this.api.get(kind, id);
    } catch (err) {
      if (!hasStatus(err, 404)) throw err;
      this.drop(kind, id);
      return null;
    }
    this.put(kind, record);
    if ('deleted_at' in record && record.deleted_at) {
      this.closeRecord(kind, id);
      return null;
    }
    return record;
  }

  /**
   * Final. Whether the record is gone. Never rejects: a failure has had its
   * toast, and the record stays.
   */
  async remove(kind: LibraryKind, id: string): Promise<boolean> {
    try {
      await this.api.delete(kind, id);
    } catch (err) {
      if (!hasStatus(err, 404)) return false;
    }
    this.drop(kind, id);
    return true;
  }

  /**
   * Rejects as `create` does. The list is read again either way: an import that
   * fails may have saved some skills.
   */
  async importSkills(file: Blob, shared: boolean): Promise<SkillImportResult> {
    try {
      return await this.api.importSkills(file, shared);
    } finally {
      void this.loadSkills();
    }
  }

  /** In its list, and in the detail if it is the open record. */
  private put(kind: LibraryKind, record: LibraryRecords[LibraryKind]): void {
    const open = this.isOpen(kind, record.id);
    if (kind === 'skills') {
      const skill = record as SkillRecord;
      this.change(this.skillList, () => this.loadSkills(), withRecord<SkillSummary>(skill));
      if (open) {
        this.openedRecord.set({ kind, record: skill, status: 'ready', content: skill.content });
      }
    } else {
      const memory = record as MemoryRecord;
      this.change(this.memoryList, () => this.loadMemories(), withRecord(memory));
      if (open) this.openMemory(memory);
    }
  }

  private drop(kind: LibraryKind, id: string): void {
    if (kind === 'skills') {
      this.change(this.skillList, () => this.loadSkills(), withoutRecord(id));
    } else {
      this.change(this.memoryList, () => this.loadMemories(), withoutRecord(id));
    }
    this.closeRecord(kind, id);
  }

  private closeRecord(kind: LibraryKind, id: string): void {
    if (this.isOpen(kind, id)) this.close();
  }

  private isOpen(kind: LibraryKind, id: string): boolean {
    const opened = this.openedRecord();
    return opened?.kind === kind && opened.record.id === id;
  }

  /**
   * Change a list in place, which keeps the scroll. One that is not `ready` is
   * read again instead: writing into it would discard the answer on its way.
   */
  private change<T>(
    list: WritableSignal<LibraryList<T>>,
    load: () => Promise<void>,
    edit: (records: readonly T[]) => readonly T[],
  ): void {
    if (list().status === 'ready') {
      list.update(({ status, records }) => ({ status, records: edit(records) }));
    } else {
      void load();
    }
  }

  private async loadList<T>(
    list: WritableSignal<LibraryList<T>>,
    read: () => Promise<T[]>,
  ): Promise<void> {
    const loading: LibraryList<T> = { status: 'loading', records: [] };
    list.set(loading);

    let result: LibraryList<T>;
    try {
      result = { status: 'ready', records: await read() };
    } catch {
      result = { status: 'error', records: [] };
    }
    if (list() === loading) {
      list.set(result);
    }
  }
}
