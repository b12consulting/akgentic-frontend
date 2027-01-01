import { ComponentFixture, TestBed } from '@angular/core/testing';

import { provideTranslateTesting, setTestTranslations } from '../../../testing/i18n-testing';
import { makeMemory, makeSkill } from '../../../testing/library-builders';
import { providePrimeNGTesting } from '../../../testing/primeng-testing';
import { HttpError, NetworkError } from '../../core/platform/http/fetch.service';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { MemoryRecord, SHARED_OWNER } from '../../core/protocol/library.interface';
import { LibraryService } from '../../core/services/library/library.service';
import { LibraryFormTarget, LibraryRecordFormComponent } from './library-record-form.component';

/** The real template and state, over a stubbed API. */
describe('LibraryRecordFormComponent', () => {
  const NEW_SKILL: LibraryFormTarget = { kind: 'skills', record: null };
  const NEW_MEMORY: LibraryFormTarget = { kind: 'memories', record: null };
  const EVERYWHERE = { scope_id: '', metadata: [] };
  const CLIENT = { scope_id: '', metadata: [{ key: 'client', value: 'acme' }] };

  let fixture: ComponentFixture<LibraryRecordFormComponent>;
  let api: jasmine.SpyObj<LibraryApiService>;
  let library: LibraryService;
  let saved: jasmine.Spy;
  let cancelled: jasmine.Spy;

  const find = <T extends HTMLElement>(selector: string): T | null =>
    document.querySelector<T>(`.record-form ${selector}`);
  const control = (name: string): HTMLButtonElement => find(`[data-test="${name}"]`)!;
  const field = (name: string): HTMLInputElement => find(`#library-form-${name}`)!;
  const lines = (): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>('.record-form__line'));
  const failure = (): string | undefined => find('[data-test="failure"]')?.textContent?.trim();
  const options = (id: string): string[] =>
    Array.from(document.querySelectorAll<HTMLOptionElement>(`#${id} option`)).map(
      (option) => option.value,
    );

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function render(target: LibraryFormTarget, isAdmin = false): Promise<void> {
    fixture = TestBed.createComponent(LibraryRecordFormComponent);
    fixture.componentRef.setInput('target', target);
    fixture.componentRef.setInput('isAdmin', isAdmin);
    fixture.componentInstance.saved.subscribe(saved);
    fixture.componentInstance.cancelled.subscribe(cancelled);
    await settle();
  }

  async function type(input: HTMLInputElement, value: string): Promise<void> {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  }

  async function click(element: HTMLElement): Promise<void> {
    element.click();
    await settle();
  }

  async function addLine(key: string, value: string): Promise<void> {
    await click(control('add-metadata'));
    const [keyInput, valueInput] = Array.from(lines().at(-1)!.querySelectorAll('input'));
    await type(keyInput, key);
    await type(valueInput, value);
  }

  async function fillSkill(): Promise<void> {
    await type(field('name'), ' Reporting ');
    await type(field('description'), ' Weekly ');
    await type(field('content'), '\n# Steps\n');
  }

  beforeEach(() => {
    api = jasmine.createSpyObj<LibraryApiService>('LibraryApiService', [
      'listSkills',
      'listMemories',
      'get',
      'create',
      'update',
    ]);
    api.listSkills.and.resolveTo([]);
    api.listMemories.and.resolveTo([]);
    api.create.and.resolveTo(makeMemory() as never);
    api.update.and.resolveTo(makeMemory() as never);
    saved = jasmine.createSpy('saved');
    cancelled = jasmine.createSpy('cancelled');
    TestBed.configureTestingModule({
      imports: [LibraryRecordFormComponent],
      providers: [
        provideTranslateTesting(),
        providePrimeNGTesting(),
        LibraryService,
        { provide: LibraryApiService, useValue: api },
      ],
    });
    library = TestBed.inject(LibraryService);
  });

  describe('what is sent', () => {
    it('creates a skill, trimmed except its content', async () => {
      await render(NEW_SKILL);
      await fillSkill();
      await type(field('scope'), ' billing ');
      await addLine(' client ', ' acme ');
      await addLine('case', '42');
      await addLine(' ', '');
      await click(control('save'));

      expect(api.create).toHaveBeenCalledOnceWith('skills', {
        name: 'Reporting',
        description: 'Weekly',
        content: '\n# Steps\n',
        scope: {
          scope_id: 'billing',
          metadata: [
            { key: 'client', value: 'acme' },
            { key: 'case', value: '42' },
          ],
        },
      });
      expect(saved).toHaveBeenCalledTimes(1);
    });

    it('creates a memory, with a blank tag as null', async () => {
      await render(NEW_MEMORY);
      await type(field('text'), ' Short answers ');
      await type(field('tag'), '  ');
      await click(control('save'));

      expect(api.create).toHaveBeenCalledOnceWith('memories', {
        text: 'Short answers',
        tag: null,
        scope: EVERYWHERE,
      });
    });

    it('updates a skill with the version it was filled from', async () => {
      const scope = { scope_id: 'billing', metadata: CLIENT.metadata };
      await render({ kind: 'skills', record: makeSkill({ content: 'c', scope, version: 7 }) });
      await type(field('name'), 'Renamed');
      await click(control('save'));

      expect(api.update).toHaveBeenCalledOnceWith('skills', 'skill-1', {
        name: 'Renamed',
        description: 'Writes the weekly report',
        content: 'c',
        scope,
        expected_version: 7,
      });
    });

    it('updates a memory with the version it was filled from', async () => {
      await render({ kind: 'memories', record: makeMemory({ tag: 'style', version: 3 }) });
      await click(control('save'));

      expect(api.update).toHaveBeenCalledOnceWith('memories', 'memory-1', {
        text: 'Prefers short answers',
        tag: 'style',
        scope: EVERYWHERE,
        expected_version: 3,
      });
    });

    it('trims a metadata value only if the user changed it', async () => {
      const metadata = [
        { key: 'client', value: ' acme ' },
        { key: 'site', value: '  ' },
        { key: 'case', value: '42' },
      ];
      const scope = { scope_id: '', metadata };
      await render({ kind: 'memories', record: makeMemory({ scope }) });
      await type(field('text'), 'typed');
      await type(lines()[2].querySelectorAll('input')[1], ' 43 ');
      await click(control('save'));

      expect(api.update.calls.mostRecent().args[2].scope.metadata).toEqual([
        metadata[0],
        metadata[1],
        { key: 'case', value: '43' },
      ]);
    });

    it('sends nothing twice, and locks the form meanwhile', async () => {
      api.create.and.returnValue(new Promise<never>(() => undefined));
      await render(NEW_MEMORY);
      await type(field('text'), 'x');

      const form = document.querySelector<HTMLFormElement>('.record-form')!;
      form.dispatchEvent(new Event('submit'));
      form.dispatchEvent(new Event('submit'));
      await settle();

      expect(api.create).toHaveBeenCalledTimes(1);
      expect(control('save').disabled).toBeTrue();
      expect(control('cancel').disabled).toBeTrue();
      expect(field('text').matches(':disabled')).toBeTrue();
    });

    it('does not report a save that ends after the user left', async () => {
      let answer!: () => void;
      api.create.and.returnValue(new Promise((resolve) => (answer = resolve as never)));
      await render(NEW_MEMORY);
      await type(field('text'), 'x');
      const saving = fixture.componentInstance.save();
      fixture.destroy();
      answer();

      await expectAsync(saving).toBeResolved();
      expect(saved).not.toHaveBeenCalled();
    });
  });

  describe('what cannot be saved', () => {
    it('a blank name, description or content', async () => {
      await render(NEW_SKILL);
      expect(control('save').disabled).toBeTrue();
      await fillSkill();
      expect(control('save').disabled).toBeFalse();

      for (const name of ['name', 'description', 'content']) {
        const { value } = field(name);
        await type(field(name), ' \n');
        expect(control('save').disabled).withContext(name).toBeTrue();
        await type(field(name), value);
      }
    });

    it('a memory over 300 characters, counted as the server does', async () => {
      setTestTranslations({
        library: { form: { size: '<<{{ size }}/{{ max }}>>', tooLong: '!!{{ size }}/{{ max }}!!' } },
      });
      await render(NEW_MEMORY);
      await type(field('text'), ` ${'x'.repeat(299)}\u{1F600} `);
      expect(field('size').textContent?.trim()).toBe('<<300/300>>');
      expect(control('save').disabled).toBeFalse();

      const tooLong = `${'x'.repeat(300)}\u{1F600}`;
      await type(field('text'), tooLong);
      expect(field('size').textContent?.trim()).toBe('!!301/300!!');
      expect(control('save').disabled).toBeTrue();
      expect(field('text').value).toBe(tooLong);
      expect(field('text').hasAttribute('maxlength')).toBeFalse();
    });

    it('a content over 20,000 characters, its outer blanks included', async () => {
      await render(NEW_SKILL);
      await fillSkill();
      await type(field('content'), `${'x'.repeat(19_999)}\n`);
      expect(control('save').disabled).toBeFalse();

      await type(field('content'), `${'x'.repeat(20_000)}\n`);
      expect(control('save').disabled).toBeTrue();
      expect(field('size').textContent?.trim()).toBe('library.form.tooLong');
    });

    it('a metadata line with only a key or only a value', async () => {
      await render(NEW_MEMORY);
      await type(field('text'), 'x');
      await addLine('client', ' ');
      expect(control('save').disabled).toBeTrue();
      expect(control('line-error')).not.toBeNull();

      await click(lines()[0].querySelector('button')!);
      await addLine('', 'acme');
      expect(control('save').disabled).toBeTrue();

      await click(lines()[0].querySelector('button')!);
      expect(control('save').disabled).toBeFalse();
    });
  });

  describe('sharing', () => {
    it('is offered to an administrator for a new skill only', async () => {
      const cases: [LibraryFormTarget, boolean, boolean][] = [
        [NEW_SKILL, true, true],
        [NEW_SKILL, false, false],
        [NEW_MEMORY, true, false],
        [{ kind: 'skills', record: makeSkill() }, true, false],
      ];
      for (const [target, isAdmin, offered] of cases) {
        await render(target, isAdmin);
        expect(control('share') !== null)
          .withContext(`${target.kind} ${target.record?.id} ${isAdmin}`)
          .toBe(offered);
        fixture.destroy();
      }
    });

    it('is sent when on, and then takes no metadata', async () => {
      await render(NEW_SKILL, true);
      await fillSkill();
      await click(control('share'));
      expect(control('add-metadata').disabled).toBeTrue();
      await click(control('save'));

      expect(api.create).toHaveBeenCalledOnceWith(
        'skills',
        jasmine.objectContaining({ shared: true, scope: EVERYWHERE }),
      );
    });

    it('cannot be turned on while there is metadata, which stays', async () => {
      await render(NEW_SKILL, true);
      await addLine('client', 'acme');
      expect(control('share').disabled).toBeTrue();
      expect(lines().length).toBe(1);

      await click(lines()[0].querySelector('button')!);
      expect(control('share').disabled).toBeFalse();
    });

    it('takes no metadata on an existing shared skill', async () => {
      await render({ kind: 'skills', record: makeSkill({ owner: SHARED_OWNER }) }, true);
      expect(control('add-metadata').disabled).toBeTrue();
    });
  });

  it('moves the focus to "Add metadata" when a line is removed', async () => {
    await render({ kind: 'memories', record: makeMemory({ scope: CLIENT }) });
    const remove = lines()[0].querySelector('button')!;
    remove.focus();
    await click(remove);
    expect(document.activeElement).toBe(control('add-metadata'));
  });

  it('suggests the conditions in use in both lists, and the values of the typed key', async () => {
    api.listSkills.and.resolveTo([makeSkill({ scope: { ...CLIENT, scope_id: 'billing' } })]);
    api.listMemories.and.resolveTo([
      makeMemory({ scope: { scope_id: 'support', metadata: [{ key: 'case', value: '42' }] } }),
    ]);
    await Promise.all([library.loadSkills(), library.loadMemories()]);
    await render(NEW_MEMORY);
    await addLine('case', '');

    expect(options('library-form-scopes')).toEqual(['billing', 'support']);
    expect(options('library-form-keys')).toEqual(['client', 'case']);
    expect(options('library-form-values-0')).toEqual(['42']);
    expect(lines()[0].querySelectorAll('input')[1].getAttribute('list')).toBe(
      'library-form-values-0',
    );
  });

  it('closes on Cancel, not on Escape or a click outside', async () => {
    await render(NEW_MEMORY);
    expect(document.querySelector('.p-dialog-close-button')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    document
      .querySelector('.p-dialog-mask')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await settle();
    await settle();
    expect(field('text')).not.toBeNull();
    expect(cancelled).not.toHaveBeenCalled();

    await click(control('cancel'));
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('names its dialog', async () => {
    await render(NEW_MEMORY);
    const titleId = document.querySelector('[role="dialog"]')!.getAttribute('aria-labelledby')!;
    expect(document.getElementById(titleId)?.textContent?.trim()).toBe('library.newMemory');
  });

  describe('when a save fails', () => {
    const cases: [string, Error, string][] = [
      ['409', new HttpError('m', 409, {}), 'library.form.conflict'],
      ['422', new HttpError('m', 422, { detail: 'Name taken' }), 'Name taken'],
      ['422 with a list', new HttpError('m', 422, { detail: [{}] }), 'library.form.failed'],
      ['422 with a blank', new HttpError('m', 422, { detail: ' ' }), 'library.form.failed'],
      ['422 without a body', new HttpError('m', 422, null), 'library.form.failed'],
      ['403', new HttpError('m', 403, { detail: 'x' }), 'library.form.forbidden'],
      ['404', new HttpError('m', 404, { detail: 'x' }), 'library.form.gone'],
      ['500', new HttpError('m', 500, { detail: 'x' }), 'library.form.failed'],
      ['network', new NetworkError('m'), 'library.form.failed'],
    ];
    for (const [name, error, message] of cases) {
      it(`says why and keeps what was typed: ${name}`, async () => {
        api.update.and.rejectWith(error);
        await render({ kind: 'memories', record: makeMemory() });
        await type(field('text'), 'typed');
        await click(control('save'));

        expect(failure()).toBe(message);
        expect(field('text').value).toBe('typed');
        expect(control('reload') !== null).toBe(name === '409');
        expect(control('save').disabled).toBeFalse();
        expect(saved).not.toHaveBeenCalled();
      });
    }

    it('shows the text of the server as text', async () => {
      api.create.and.rejectWith(new HttpError('m', 422, { detail: '<b>x</b>' }));
      await render(NEW_MEMORY);
      await type(field('text'), 'typed');
      await click(control('save'));

      expect(failure()).toBe('<b>x</b>');
      expect(control('failure').querySelector('b')).toBeNull();
    });
  });

  describe('after a 409', () => {
    beforeEach(async () => {
      api.update.and.rejectWith(new HttpError('m', 409, {}));
      await render({ kind: 'memories', record: makeMemory({ version: 1, scope: CLIENT }) });
      await type(field('text'), 'typed');
      await click(control('save'));
    });

    it('sends nothing until the user reloads, then saves with the new version', async () => {
      expect(api.update).toHaveBeenCalledTimes(1);
      expect(api.get).not.toHaveBeenCalled();

      api.get.and.resolveTo(makeMemory({ version: 5, text: 'current' }));
      await click(control('reload'));
      expect(field('text').value).toBe('current');
      expect(document.activeElement).toBe(field('text'));
      expect(lines()).toEqual([]);
      expect(failure()).toBeUndefined();
      expect(control('reload')).toBeNull();
      expect(api.update).toHaveBeenCalledTimes(1);

      api.update.and.resolveTo(makeMemory() as never);
      await click(control('save'));
      expect(api.update.calls.mostRecent().args).toEqual([
        'memories',
        'memory-1',
        { text: 'current', tag: null, scope: EVERYWHERE, expected_version: 5 },
      ]);
    });

    it('keeps what was typed when the reload fails, and offers it again', async () => {
      api.get.and.rejectWith(new NetworkError('m'));
      await click(control('reload'));

      expect(failure()).toBe('library.form.reloadFailed');
      expect(field('text').value).toBe('typed');
      expect(control('reload').disabled).toBeFalse();
      expect(document.activeElement).toBe(field('text'));
    });

    const lost: [string, () => Promise<MemoryRecord>, string][] = [
      [
        'an agent deleted from one that no longer exists',
        () => Promise.resolve(makeMemory({ deleted_at: '2026-12-03T10:00:00Z' })),
        'library.form.deletedByAgent',
      ],
      [
        'that no longer exists from one an agent deleted',
        () => Promise.reject(new HttpError('m', 404, {})),
        'library.form.gone',
      ],
    ];
    for (const [name, answer, message] of lost) {
      it(`tells a memory ${name}`, async () => {
        api.get.and.callFake(answer as never);
        await click(control('reload'));

        expect(failure()).toBe(message);
        expect(field('text').value).toBe('typed');
        expect(control('reload')).toBeNull();
      });
    }
  });
});
