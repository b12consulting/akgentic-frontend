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
      'restore',
      'importSkills',
    ]);
    api.listSkills.and.resolveTo([]);
    api.listMemories.and.resolveTo([]);
    TestBed.configureTestingModule({
      providers: [LibraryService, { provide: LibraryApiService, useValue: api }],
    });
    service = TestBed.inject(LibraryService);
  });

  it('keeps the memories an agent deleted apart, the last one first', async () => {
    const kept = makeMemory({ id: 'kept' });
    const first = makeMemory({ id: 'first', deleted_at: '2026-12-03T10:00:00Z' });
    // Later, and before the other one as text.
    const last = makeMemory({ id: 'last', deleted_at: '2026-12-03T10:00:00.500000Z' });
    api.listMemories.and.resolveTo([first, kept, last]);

    await service.loadMemories();

    expect(service.memories()).toEqual({ status: 'ready', records: [kept] });
    expect(service.deletedMemories()).toEqual([last, first]);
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

  describe('importing skills', () => {
    const file = new Blob(['x']);

    it('returns the result, and reads the list again without waiting for it', async () => {
      const result = { imported: ['Reporting'], skipped: [] };
      api.importSkills.and.resolveTo(result);
      api.listSkills.and.returnValue(new Promise<never>(() => undefined));

      expect(await service.importSkills(file, true)).toBe(result);
      expect(api.importSkills).toHaveBeenCalledOnceWith(file, true);
      expect(api.listSkills).toHaveBeenCalledTimes(1);
    });

    it('reads the list again after a failure too, and rejects with it', async () => {
      const failure = new HttpError('m', 500, {});
      api.importSkills.and.rejectWith(failure);

      await expectAsync(service.importSkills(file, false)).toBeRejectedWith(failure);
      expect(api.listSkills).toHaveBeenCalledTimes(1);
    });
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

    it('takes out a record that a reload finds deleted or unknown', async () => {
      const deleted = makeMemory({ id: 'a', deleted_at: '2026-12-03T10:00:00Z' });
      api.get.and.resolveTo(deleted);
      service.openMemory(a);
      expect(await service.reload('memories', 'a')).toBe(deleted);
      expect(service.memories().records).toEqual([b]);
      expect(service.deletedMemories()).toEqual([deleted]);
      expect(service.opened()).toBeNull();

      api.get.and.rejectWith(new HttpError('m', 404, {}));
      expect(await service.reload('memories', 'b')).toBeNull();
      expect(service.memories().records).toEqual([]);
    });

    it('drops a deleted record, and closes it if it was opened again', async () => {
      api.delete.and.resolveTo();
      service.openMemory(b);
      expect(await service.remove('memories', 'a')).toBeTrue();
      expect(service.memories().records).toEqual([b]);
      expect(service.opened()).not.toBeNull();

      await service.remove('memories', 'b');
      expect(service.opened()).toBeNull();
    });

    it('drops a record the server no longer has, and keeps it on another failure', async () => {
      api.delete.and.rejectWith(new HttpError('m', 404, {}));
      expect(await service.remove('memories', 'a')).toBeTrue();
      expect(service.memories().records).toEqual([b]);

      api.delete.and.rejectWith(new HttpError('m', 500, {}));
      expect(await service.remove('memories', 'b')).toBeFalse();
      expect(service.memories().records).toEqual([b]);
    });

    it('refreshes the open record, and opens none', async () => {
      const current = makeMemory({ id: 'a', version: 4 });
      api.get.and.resolveTo(current);
      await service.reload('memories', 'a');
      expect(service.opened()).toBeNull();

      service.openMemory(b);
      await service.reload('memories', 'a');
      expect(service.opened()).toEqual({ kind: 'memories', record: b });

      service.openMemory(a);
      await service.reload('memories', 'a');
      expect(service.opened()).toEqual({ kind: 'memories', record: current });
    });

    describe('restoring', () => {
      const deleted = makeMemory({ id: 'a', version: 3, deleted_at: '2026-12-03T10:00:00Z' });

      it('brings a deleted memory back from its own version', async () => {
        api.listMemories.and.resolveTo([deleted, b]);
        await service.loadMemories();
        const restored = makeMemory({ id: 'a', version: 4 });
        api.restore.and.resolveTo(restored as never);
        await service.restore('memories', deleted, 3);

        expect(api.restore).toHaveBeenCalledOnceWith('memories', 'a', {
          version: 3,
          expected_version: 3,
        });
        expect(service.memories().records).toEqual([restored, b]);
        expect(service.deletedMemories()).toEqual([]);
      });

      it('shows the restored skill in the detail, with its content', async () => {
        const skill = makeSkill({ version: 5, content: 'now' });
        const restored = makeSkill({ version: 6, content: 'before' });
        api.get.and.resolveTo(skill);
        api.restore.and.resolveTo(restored as never);
        await service.openSkill(skill);
        await service.restore('skills', skill, 2);

        expect(service.opened()).toEqual({
          kind: 'skills',
          record: restored,
          status: 'ready',
          content: 'before',
        });
      });

      it('reads a record that changed again, sends nothing more, and rejects', async () => {
        const current = makeMemory({ id: 'a', version: 7 });
        const conflict = new HttpError('m', 409, {});
        api.restore.and.rejectWith(conflict);
        api.get.and.resolveTo(current);
        service.openMemory(a);
        await expectAsync(service.restore('memories', a, 1)).toBeRejectedWith(conflict);

        expect(service.memories().records).toEqual([current, b]);
        expect(service.opened()?.record).toBe(current);
        expect(api.restore).toHaveBeenCalledTimes(1);

        api.get.and.rejectWith(new Error('down'));
        await expectAsync(service.restore('memories', a, 1)).toBeRejectedWith(conflict);
        expect(service.opened()?.record).toBe(current);
      });

      it('drops a record that no longer exists, and rejects', async () => {
        api.restore.and.rejectWith(new HttpError('m', 404, {}));
        service.openMemory(a);
        await expectAsync(service.restore('memories', a, 1)).toBeRejected();

        expect(service.memories().records).toEqual([b]);
        expect(service.opened()).toBeNull();
      });
    });
  });
});
