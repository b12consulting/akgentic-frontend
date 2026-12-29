import { TestBed } from '@angular/core/testing';

import { makeMemory, makeSkill } from '../../../../testing/library-builders';
import { LibraryApiService } from '../../platform/http/library-api.service';
import { MemoryRecord, SkillRecord } from '../../protocol/library.interface';
import { LibraryService } from './library.service';

describe('LibraryService', () => {
  let api: jasmine.SpyObj<LibraryApiService>;
  let service: LibraryService;

  beforeEach(() => {
    api = jasmine.createSpyObj<LibraryApiService>('LibraryApiService', [
      'listSkills',
      'listMemories',
      'get',
    ]);
    api.listSkills.and.resolveTo([]);
    api.listMemories.and.resolveTo([]);
    TestBed.configureTestingModule({
      providers: [LibraryService, { provide: LibraryApiService, useValue: api }],
    });
    service = TestBed.inject(LibraryService);
  });

  it('leaves out the memories an agent deleted', async () => {
    const kept = makeMemory({ id: 'kept' });
    api.listMemories.and.resolveTo([
      kept,
      makeMemory({ id: 'gone', deleted_at: '2026-12-03T10:00:00Z' }),
    ]);

    await service.loadMemories();

    expect(service.memories()).toEqual({ status: 'ready', records: [kept] });
  });

  it('fails one list without touching the other', async () => {
    api.listSkills.and.rejectWith(new Error('down'));

    await Promise.all([service.loadSkills(), service.loadMemories()]);

    expect(service.skills().status).toBe('error');
    expect(service.memories().status).toBe('ready');
  });

  it('ignores the answer of a load a newer one replaced', async () => {
    let failFirst!: (err: Error) => void;
    api.listMemories.and.returnValues(
      new Promise<MemoryRecord[]>((_, reject) => (failFirst = reject)),
      Promise.resolve([makeMemory()]),
    );

    const first = service.loadMemories();
    await service.loadMemories();
    failFirst(new Error('late'));
    await first;

    expect(service.memories().status).toBe('ready');
  });

  it('starts afresh on load', () => {
    service.openMemory(makeMemory());
    service.load();

    expect(service.opened()).toBeNull();
    expect(service.skills().status).toBe('loading');
    expect(service.memories().status).toBe('loading');
  });

  it('does not reopen a skill closed before its answer', async () => {
    let answer!: (skill: SkillRecord) => void;
    api.get.and.returnValue(new Promise<never>((resolve) => (answer = resolve as never)));

    const opening = service.openSkill(makeSkill());
    service.close();
    answer(makeSkill());
    await opening;

    expect(service.opened()).toBeNull();
  });
});
