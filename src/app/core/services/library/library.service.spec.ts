import { TestBed } from '@angular/core/testing';

import { makeMemory, makeSkill } from '../../../../testing/library-builders';
import { HttpError } from '../../platform/http/fetch.service';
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
      'create',
      'update',
      'delete',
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

  describe('writing', () => {
    const memory = { text: 't', tag: null, scope: makeMemory().scope };
    const a = makeMemory({ id: 'a' });
    const b = makeMemory({ id: 'b' });

    beforeEach(async () => {
      api.listMemories.and.resolveTo([a, b]);
      await service.loadMemories();
      api.listMemories.calls.reset();
    });

    it('puts a new record first, without reading the list again', async () => {
      const created = makeMemory({ id: 'c' });
      api.create.and.resolveTo(created as never);
      await service.create('memories', memory);

      expect(service.memories()).toEqual({ status: 'ready', records: [created, a, b] });
      expect(api.listMemories).not.toHaveBeenCalled();
    });

    it('replaces an updated record in place', async () => {
      const updated = makeMemory({ id: 'b', text: 'new' });
      api.update.and.resolveTo(updated as never);
      await service.update('memories', 'b', { ...memory, expected_version: 1 });

      expect(service.memories().records).toEqual([a, updated]);
    });

    it('writes a skill into the list of skills', async () => {
      await service.loadSkills();
      const created = makeSkill();
      api.create.and.resolveTo(created as never);
      await service.create('skills', { name: 'n', description: 'd', content: 'c', scope: a.scope });

      expect(service.skills().records).toEqual([created]);
      expect(service.memories().records).toEqual([a, b]);
    });

    it('reads the list again when a record is created during the first load', async () => {
      const created = makeMemory({ id: 'c' });
      let answerFirst!: (records: MemoryRecord[]) => void;
      api.listMemories.and.returnValues(
        new Promise<MemoryRecord[]>((resolve) => (answerFirst = resolve)),
        Promise.resolve([created, a]),
      );
      api.create.and.resolveTo(created as never);
      const first = service.loadMemories();
      await service.create('memories', memory);
      answerFirst([a]);
      await first;

      expect(service.memories()).toEqual({ status: 'ready', records: [created, a] });
    });

    it('rejects and leaves the list when a write fails', async () => {
      api.update.and.rejectWith(new HttpError('m', 409, {}));
      await expectAsync(
        service.update('memories', 'a', { ...memory, expected_version: 1 }),
      ).toBeRejected();
      expect(service.memories().records).toEqual([a, b]);
    });

    it('drops a record that an update finds unknown, and still rejects', async () => {
      api.update.and.rejectWith(new HttpError('m', 404, {}));
      await expectAsync(
        service.update('memories', 'a', { ...memory, expected_version: 1 }),
      ).toBeRejected();
      expect(service.memories().records).toEqual([b]);
    });

    it('puts a reloaded record in the list', async () => {
      const current = makeMemory({ id: 'a', version: 4 });
      api.get.and.resolveTo(current);

      expect(await service.reload('memories', 'a')).toBe(current);
      expect(service.memories().records).toEqual([current, b]);
    });

    it('drops a record that a reload finds deleted or unknown', async () => {
      api.get.and.resolveTo(makeMemory({ id: 'a', deleted_at: '2026-12-03T10:00:00Z' }));
      expect(await service.reload('memories', 'a')).toBeNull();
      expect(service.memories().records).toEqual([b]);

      api.get.and.rejectWith(new HttpError('m', 404, {}));
      expect(await service.reload('memories', 'b')).toBeNull();
      expect(service.memories().records).toEqual([]);
    });

    it('drops a deleted record, and closes it if it was opened again', async () => {
      api.delete.and.resolveTo();
      service.openMemory(b);
      await service.remove('memories', 'a');
      expect(service.memories().records).toEqual([b]);
      expect(service.opened()).not.toBeNull();

      await service.remove('memories', 'b');
      expect(service.opened()).toBeNull();
    });

    it('drops a record the server no longer has, and keeps it on another failure', async () => {
      api.delete.and.rejectWith(new HttpError('m', 404, {}));
      await service.remove('memories', 'a');
      expect(service.memories().records).toEqual([b]);

      api.delete.and.rejectWith(new HttpError('m', 500, {}));
      await service.remove('memories', 'b');
      expect(service.memories().records).toEqual([b]);
    });
  });
});
