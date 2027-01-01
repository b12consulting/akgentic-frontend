import { inject, Injectable } from '@angular/core';

import {
  LibraryCreates,
  LibraryKind,
  LibraryRecords,
  LibraryRestore,
  LibraryUpdates,
  MemoryRecord,
  SkillImportResult,
  SkillSummary,
} from '../../protocol/library.interface';
import { ConfigService } from '../config/config.service';
import { FetchService } from './fetch.service';

/**
 * The calls of the `/library` API, one method each.
 *
 * Every call but `delete` is `silent`: its caller tells the user about a failure,
 * or expects a 404 from a server that has no library.
 */
@Injectable({ providedIn: 'root' })
export class LibraryApiService {
  private readonly fetchService = inject(FetchService);
  private readonly config = inject(ConfigService);

  /** The caller's own skills and every shared one, without their content. */
  async listSkills(): Promise<SkillSummary[]> {
    return this.fetchService.fetch({ url: this.url('skills'), silent: true });
  }

  /** The caller's memories, those an agent deleted included. */
  async listMemories(): Promise<MemoryRecord[]> {
    return this.fetchService.fetch({ url: this.url('memories'), silent: true });
  }

  async get<K extends LibraryKind>(kind: K, id: string): Promise<LibraryRecords[K]> {
    return this.fetchService.fetch({ url: this.url(kind, id), silent: true });
  }

  async create<K extends LibraryKind>(
    kind: K,
    record: LibraryCreates[K],
  ): Promise<LibraryRecords[K]> {
    return this.fetchService.fetch({
      url: this.url(kind),
      options: this.json('POST', record),
      silent: true,
    });
  }

  async update<K extends LibraryKind>(
    kind: K,
    id: string,
    record: LibraryUpdates[K],
  ): Promise<LibraryRecords[K]> {
    return this.fetchService.fetch({
      url: this.url(kind, id),
      options: this.json('PUT', record),
      silent: true,
    });
  }

  /** Final: a deleted record cannot be restored. */
  async delete(kind: LibraryKind, id: string): Promise<void> {
    await this.fetchService.fetch({
      url: this.url(kind, id),
      options: { method: 'DELETE' },
    });
  }

  /** The versions before the current one, newest first. */
  async listVersions<K extends LibraryKind>(
    kind: K,
    id: string,
  ): Promise<LibraryRecords[K][]> {
    return this.fetchService.fetch({ url: `${this.url(kind, id)}/versions`, silent: true });
  }

  /** Also brings back a memory an agent deleted, from its current version. */
  async restore<K extends LibraryKind>(
    kind: K,
    id: string,
    restore: LibraryRestore,
  ): Promise<LibraryRecords[K]> {
    return this.fetchService.fetch({
      url: `${this.url(kind, id)}/restore`,
      options: this.json('POST', restore),
      silent: true,
    });
  }

  /** The server's file, as it is. `undefined` if the answer is empty. */
  async exportSkills(): Promise<Blob | undefined> {
    return this.fetchService.fetch({
      url: `${this.url('skills')}/export`,
      responseType: 'blob',
      silent: true,
    });
  }

  async importSkills(file: Blob, shared = false): Promise<SkillImportResult> {
    return this.fetchService.fetch({
      url: `${this.url('skills')}/import?shared=${shared}`,
      options: {
        method: 'POST',
        body: file,
        // Otherwise the browser sends the type of the file.
        headers: { 'Content-Type': 'application/octet-stream' },
      },
      silent: true,
    });
  }

  private url(kind: LibraryKind, id?: string): string {
    const list = `${this.config.api}/library/${kind}`;
    return id === undefined ? list : `${list}/${encodeURIComponent(id)}`;
  }

  private json(method: 'POST' | 'PUT', body: object): RequestInit {
    return {
      method,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    };
  }
}
