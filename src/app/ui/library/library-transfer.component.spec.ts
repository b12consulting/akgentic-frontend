import { ComponentFixture, TestBed } from '@angular/core/testing';

import { provideTranslateTesting, setTestTranslations } from '../../../testing/i18n-testing';
import { makeSkill } from '../../../testing/library-builders';
import { providePrimeNGTesting } from '../../../testing/primeng-testing';
import { HttpError, NetworkError } from '../../core/platform/http/fetch.service';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { NOTIFICATION_PORT } from '../../core/platform/notification/notification.port';
import { SkillImportResult } from '../../core/protocol/library.interface';
import { LibraryService } from '../../core/services/library/library.service';
import { LibraryTransferComponent } from './library-transfer.component';

/** The real template and state, over a stubbed API. */
describe('LibraryTransferComponent', () => {
  let fixture: ComponentFixture<LibraryTransferComponent>;
  let api: jasmine.SpyObj<LibraryApiService>;
  let notify: jasmine.Spy;
  let imported: jasmine.Spy;

  const control = <T extends HTMLElement = HTMLButtonElement>(name: string): T | null =>
    document.querySelector<T>(`[data-test="${name}"]`);
  const text = (name: string): string | undefined => control(name)?.textContent?.trim();
  const items = (name: string): string[] =>
    Array.from(control(name)?.querySelectorAll('li') ?? [], (item) =>
      item.textContent!.replace(/\s+/g, ' ').trim(),
    );
  const fileInput = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('#library-import-file')!;

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function render(isAdmin = false): Promise<void> {
    fixture = TestBed.createComponent(LibraryTransferComponent);
    fixture.componentRef.setInput('isAdmin', isAdmin);
    fixture.componentInstance.imported.subscribe(imported);
    await settle();
  }

  async function click(name: string): Promise<void> {
    control(name)!.click();
    await settle();
  }

  async function choose(content = 'x'): Promise<File> {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'skills.json', { type: 'application/json' }));
    fileInput().files = transfer.files;
    fileInput().dispatchEvent(new Event('change'));
    await settle();
    return fileInput().files![0];
  }

  async function openWithFile(isAdmin = false): Promise<File> {
    await render(isAdmin);
    await click('import');
    return choose();
  }

  beforeEach(() => {
    api = jasmine.createSpyObj<LibraryApiService>('LibraryApiService', [
      'listSkills',
      'exportSkills',
      'importSkills',
    ]);
    api.listSkills.and.resolveTo([]);
    api.importSkills.and.resolveTo({ imported: ['Reporting'], skipped: [] });
    notify = jasmine.createSpy('notify');
    imported = jasmine.createSpy('imported');
    TestBed.configureTestingModule({
      imports: [LibraryTransferComponent],
      providers: [
        provideTranslateTesting(),
        providePrimeNGTesting(),
        LibraryService,
        { provide: LibraryApiService, useValue: api },
        { provide: NOTIFICATION_PORT, useValue: { notify } },
      ],
    });
  });

  describe('export', () => {
    const file = new Blob(['x']);
    let download: jasmine.Spy;
    let createUrl: jasmine.Spy;

    beforeEach(() => {
      // Chrome would download the file.
      download = spyOn(HTMLAnchorElement.prototype, 'click');
      createUrl = spyOn(URL, 'createObjectURL').and.returnValue('blob:x');
      api.exportSkills.and.resolveTo(file);
    });

    it('saves the file of the server, and says nothing', async () => {
      api.listSkills.and.resolveTo([makeSkill()]);
      await TestBed.inject(LibraryService).loadSkills();
      await render();
      await click('export');

      expect(createUrl).toHaveBeenCalledOnceWith(file);
      expect(download).toHaveBeenCalledTimes(1);
      const link = download.calls.first().object as HTMLAnchorElement;
      expect(link.download).toBe('skills.json');
      expect(link.href).toBe('blob:x');
      expect(notify).not.toHaveBeenCalled();
    });

    it('says that the skills with a metadata condition are not in the file', async () => {
      const scope = { scope_id: '', metadata: [{ key: 'client', value: 'acme' }] };
      api.listSkills.and.resolveTo([makeSkill(), makeSkill({ id: 'b', scope })]);
      await TestBed.inject(LibraryService).loadSkills();
      await render();
      await click('export');

      expect(download).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledOnceWith({
        severity: 'info',
        summary: 'library.export.incomplete',
      });
    });

    it('says nothing on a 401', async () => {
      api.exportSkills.and.rejectWith(new HttpError('m', 401, {}));
      await render();
      await click('export');

      expect(api.exportSkills).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
    });

    const failures: [string, () => Promise<Blob | undefined>, string][] = [
      ['a 403', () => Promise.reject(new HttpError('m', 403, {})), 'library.form.forbidden'],
      ['a 404', () => Promise.reject(new HttpError('m', 404, {})), 'library.export.failed'],
      ['a 500', () => Promise.reject(new HttpError('m', 500, {})), 'library.export.failed'],
      ['no answer', () => Promise.resolve(undefined), 'library.export.failed'],
      ['an empty file', () => Promise.resolve(new Blob([])), 'library.export.failed'],
    ];
    for (const [name, answer, summary] of failures) {
      it(`saves nothing on ${name}, and says why`, async () => {
        api.exportSkills.and.callFake(answer);
        await render();
        await click('export');

        expect(download).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledOnceWith({ severity: 'error', summary });
      });
    }

    it('sends one request for two clicks, and another one later', async () => {
      await render();
      control('export')!.click();
      await click('export');
      expect(api.exportSkills).toHaveBeenCalledTimes(1);

      await click('export');
      expect(api.exportSkills).toHaveBeenCalledTimes(2);
    });

    it('sends no second request when the user leaves the tab and comes back', async () => {
      api.exportSkills.and.returnValue(new Promise<never>(() => undefined));
      await render();
      await click('export');
      fixture.destroy();
      await render();
      await click('export');

      expect(api.exportSkills).toHaveBeenCalledTimes(1);
    });
  });

  describe('before an import', () => {
    it('says what it will do, and sends nothing until it is confirmed', async () => {
      const file = await openWithFile();

      expect(items('import-notes')).toEqual([
        'library.import.toYou',
        'library.import.skips',
        'library.import.hides',
      ]);
      expect(control('import-share')).toBeNull();
      expect(api.importSkills).not.toHaveBeenCalled();

      await click('import-confirm');
      expect(api.importSkills).toHaveBeenCalledOnceWith(file, false);
    });

    it('lets an administrator import for all users, and says so', async () => {
      const file = await openWithFile(true);
      expect(control<HTMLInputElement>('import-share')!.checked).toBeFalse();
      expect(items('import-notes')[0]).toBe('library.import.toYou');

      await click('import-share');
      expect(items('import-notes')[0]).toBe('library.import.toAll');

      await click('import-confirm');
      expect(api.importSkills).toHaveBeenCalledOnceWith(file, true);
    });

    it('cannot be confirmed without a file, or with an empty one', async () => {
      await render();
      await click('import');
      expect(control('import-confirm')!.disabled).toBeTrue();
      expect(control('import-empty')).toBeNull();

      await choose('');
      expect(control('import-confirm')!.disabled).toBeTrue();
      expect(text('import-empty')).toBe('library.import.empty');

      await fixture.componentInstance.importSkills();
      expect(api.importSkills).not.toHaveBeenCalled();
    });

    it('forgets the file when another one is about to be chosen', async () => {
      await openWithFile();
      // The picker itself needs a person's click.
      fileInput().addEventListener('click', (event) => event.preventDefault());
      fileInput().click();
      await settle();

      expect(fileInput().value).toBe('');
      expect(control('import-confirm')!.disabled).toBeTrue();
    });

    it('starts afresh each time it opens, and gives the focus back', async () => {
      api.importSkills.and.rejectWith(new HttpError('m', 500, {}));
      await openWithFile(true);
      await click('import-share');
      await click('import-confirm');
      expect(control('import-failure')).not.toBeNull();
      await click('import-cancel');
      expect(fileInput()).toBeNull();
      expect(document.activeElement).toBe(control('import'));

      await click('import');
      expect(fileInput().value).toBe('');
      expect(control<HTMLInputElement>('import-share')!.checked).toBeFalse();
      expect(control('import-failure')).toBeNull();
      expect(control('import-confirm')!.disabled).toBeTrue();
    });
  });

  it('sends one import for two clicks, and cannot be closed meanwhile', async () => {
    api.importSkills.and.returnValue(new Promise<never>(() => undefined));
    await openWithFile(true);
    control('import-confirm')!.focus();
    await click('import-confirm');
    await click('import-confirm');

    expect(api.importSkills).toHaveBeenCalledTimes(1);
    expect(control('import-cancel')!.disabled).toBeTrue();
    expect(fileInput().matches(':disabled')).toBeTrue();
    expect(control('import-share')!.matches(':disabled')).toBeTrue();
    expect(document.activeElement).toBe(control('import-confirm'));
    // Without it, PrimeNG ignores Escape too.
    expect(document.querySelector('.p-dialog-close-button')).toBeNull();
  });

  describe('after an import', () => {
    async function importing(result: SkillImportResult): Promise<void> {
      api.importSkills.and.resolveTo(result);
      await openWithFile();
      await click('import-confirm');
    }

    it('shows what was imported, and what was skipped and why, as text', async () => {
      setTestTranslations({
        library: { import: { summary: '<<{{ imported }}/{{ skipped }}>>' } },
      });
      await importing({
        imported: ['Reporting', 'Refund', 'Refund'],
        skipped: [{ name: '<b>Notes</b>', reason: '<img src="data:,"> taken' }],
      });

      expect(text('import-summary')).toBe('<<3/1>>');
      expect(items('imported')).toEqual(['Reporting', 'Refund', 'Refund']);
      expect(items('skipped')).toEqual(['<b>Notes</b> <img src="data:,"> taken']);
      expect(control('skipped')!.querySelector('b, img')).toBeNull();
      expect(imported).toHaveBeenCalledTimes(1);
      expect(api.listSkills).toHaveBeenCalledTimes(1);
    });

    it('shows a result with skipped skills only, and does not report an import', async () => {
      await importing({ imported: [], skipped: [{ name: 'Notes', reason: 'taken' }] });

      expect(text('import-summary')).toBe('library.import.summary');
      expect(control('imported')).toBeNull();
      expect(items('skipped')).toEqual(['Notes taken']);
      expect(imported).not.toHaveBeenCalled();
      expect(api.listSkills).toHaveBeenCalledTimes(1);
    });

    it('says that the file has no skills', async () => {
      await importing({ imported: [], skipped: [] });

      expect(text('import-summary')).toBe('library.import.none');
      expect(control('imported')).toBeNull();
      expect(control('skipped')).toBeNull();
    });

    it('moves the focus to the summary, then back to the button', async () => {
      await importing({ imported: ['Reporting'], skipped: [] });
      expect(document.activeElement).toBe(control('import-summary'));
      expect(control('import-confirm')).toBeNull();
      expect(control('import-cancel')).toBeNull();

      await click('import-close');
      expect(control('import-summary')).toBeNull();
      expect(document.activeElement).toBe(control('import'));

      await click('import');
      expect(control('import-summary')).toBeNull();
      expect(control('import-confirm')!.disabled).toBeTrue();
    });

    it('reports nothing once the user has left', async () => {
      let answer!: (result: SkillImportResult) => void;
      api.importSkills.and.returnValue(new Promise((resolve) => (answer = resolve)));
      await openWithFile();
      const sent = fixture.componentInstance.importSkills();
      fixture.destroy();
      answer({ imported: ['Reporting'], skipped: [] });

      await expectAsync(sent).toBeResolved();
      expect(imported).not.toHaveBeenCalled();
    });
  });

  describe('a failed import', () => {
    const failures: [string, Error, string][] = [
      ['a 403', new HttpError('m', 403, {}), 'library.form.forbidden'],
      ['a 404', new HttpError('m', 404, {}), 'library.import.failed'],
      ['a 409', new HttpError('m', 409, {}), 'library.import.failed'],
      ['a 413', new HttpError('m', 413, ''), 'library.import.tooBig'],
      ['a 422', new HttpError('m', 422, { detail: '<b>Line 3</b>' }), '<b>Line 3</b>'],
      ['a 422 without a text', new HttpError('m', 422, { detail: [] }), 'library.import.failed'],
      ['a 500', new HttpError('m', 500, {}), 'library.import.failed'],
      ['an unreachable server', new NetworkError('m'), 'library.import.failed'],
    ];
    for (const [name, err, message] of failures) {
      it(`says why on ${name}, keeps the file and reads the list again`, async () => {
        api.importSkills.and.rejectWith(err);
        const file = await openWithFile();
        await click('import-confirm');

        expect(text('import-failure')).toBe(message);
        expect(notify).not.toHaveBeenCalled();
        expect(imported).not.toHaveBeenCalled();
        expect(api.listSkills).toHaveBeenCalledTimes(1);

        api.importSkills.and.resolveTo({ imported: ['Reporting'], skipped: [] });
        await click('import-confirm');
        expect(api.importSkills.calls.mostRecent().args).toEqual([file, false]);
        expect(items('imported')).toEqual(['Reporting']);
      });
    }
  });
});
