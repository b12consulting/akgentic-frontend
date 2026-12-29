import { inject, Injectable, signal, WritableSignal } from '@angular/core';

import { LibraryApiService } from '../../platform/http/library-api.service';
import { MemoryRecord, SkillSummary } from '../../protocol/library.interface';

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
  private readonly memoryList = signal<LibraryList<MemoryRecord>>({
    status: 'loading',
    records: [],
  });
  private readonly openedRecord = signal<OpenedRecord | null>(null);

  readonly skills = this.skillList.asReadonly();
  /** Without the memories an agent deleted. */
  readonly memories = this.memoryList.asReadonly();
  readonly opened = this.openedRecord.asReadonly();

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
    return this.loadList(this.memoryList, async () =>
      (await this.api.listMemories()).filter((memory) => !memory.deleted_at),
    );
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
