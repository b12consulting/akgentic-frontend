import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  NuMonacoEditorDiffComponent,
  NuMonacoEditorDiffModel,
  NuMonacoEditorEvent,
} from '@ng-util/monaco-editor';
import { TranslateService } from '@ngx-translate/core';
import { provideMarkdown } from 'ngx-markdown';
import { BehaviorSubject } from 'rxjs';

import { provideTranslateTesting, setTestTranslations } from '../../../testing/i18n-testing';
import { makeMemory, makeSkill } from '../../../testing/library-builders';
import { providePrimeNGTesting } from '../../../testing/primeng-testing';
import { AuthService } from '../../core/platform/auth/auth.service';
import { HttpError } from '../../core/platform/http/fetch.service';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { NOTIFICATION_PORT } from '../../core/platform/notification/notification.port';
import {
  LibraryScope,
  MemoryRecord,
  SHARED_OWNER,
  SkillRecord,
} from '../../core/protocol/library.interface';
import { LibraryService } from '../../core/services/library/library.service';
import { ViewService } from '../console/view.service';
import { LibraryDifferenceComponent } from './library-difference.component';
import { LibraryComponent } from './library.component';

/** The real one loads Monaco from its CDN, and outlives the spec. */
@Component({ selector: 'nu-monaco-diff-editor', template: '' })
class StubDiffEditorComponent {
  readonly height = input<string>();
  readonly old = input<NuMonacoEditorDiffModel>();
  readonly new = input<NuMonacoEditorDiffModel>();
  readonly options = input<unknown>();
  readonly event = output<NuMonacoEditorEvent>();
}

/** The real template and state, over a stubbed API. */
describe('LibraryComponent', () => {
  let fixture: ComponentFixture<LibraryComponent>;
  let api: jasmine.SpyObj<LibraryApiService>;
  let isRailCollapsed$: BehaviorSubject<boolean>;
  let toggleRail: jasmine.Spy;
  let notify: jasmine.Spy;
  let currentUser$: BehaviorSubject<{ user_id: string; roles?: string[] }>;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const rows = (): HTMLButtonElement[] => Array.from(host().querySelectorAll('.library__row'));
  /** Page and dialog alike, wherever PrimeNG attached the dialog. */
  const detail = (): HTMLElement | null => document.querySelector('.library__detail');
  const control = (name: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!;
  const field = (name: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(`#library-form-${name}`)!;
  const confirmDialog = (): HTMLElement | null => document.querySelector('.p-confirmdialog');
  const confirmButton = (name: 'accept' | 'reject'): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`.p-confirmdialog-${name}-button`)!;
  const emptyTitle = (): string | undefined =>
    host().querySelector('.empty-title')?.textContent?.trim();

  const titles = (): string[] =>
    rows().map((row) => row.querySelector('.library__row-title')!.textContent!);
  /** Each group as its title, its count and the titles of its rows. */
  const groups = (): string[][] =>
    Array.from(host().querySelectorAll('.library__list'), (list) => [
      ...Array.from(
        list.previousElementSibling?.matches('h2') ? list.previousElementSibling.children : [],
        (part) => part.textContent!.trim(),
      ),
      ...Array.from(list.querySelectorAll('.library__row-title'), (title) => title.textContent!),
    ]);
  const filterNames = (): string[] =>
    Array.from(
      host().querySelectorAll('app-library-filter'),
      (el) => el.getAttribute('data-filter')!,
    );
  const filter = (name: string): HTMLElement => document.getElementById(`library-filter-${name}`)!;
  const chosen = (name: string): string => filter(name).textContent!.trim();
  /** The choices of an open filter. One that is closing has let go of its panel. */
  const options = (name: string): HTMLElement[] =>
    Array.from(
      document
        .getElementById(filter(name).getAttribute('aria-controls')!)!
        .querySelectorAll<HTMLElement>('li[role="option"]'),
    );
  const optionTexts = (name: string): string[][] =>
    options(name).map((option) =>
      Array.from(option.querySelectorAll('.option > span'), (part) => part.textContent!),
    );

  async function choose(name: string, label: string): Promise<void> {
    await click(filter(name));
    await click(options(name)[optionTexts(name).findIndex(([text]) => text === label)]);
  }

  async function press(target: HTMLElement, code: string): Promise<void> {
    target.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
    await settle();
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(LibraryComponent);
    await settle();
  }

  async function openTab(index: number): Promise<void> {
    host().querySelectorAll<HTMLElement>('p-tab')[index].click();
    await settle();
  }

  async function search(query: string): Promise<void> {
    await type(host().querySelector<HTMLInputElement>('app-search-box input')!, query);
  }

  async function type(input: HTMLInputElement, value: string): Promise<void> {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  }

  /** With the focus, as a person's click gives it. */
  async function use(element: HTMLElement): Promise<void> {
    element.focus();
    await click(element);
  }

  async function click(element: HTMLElement): Promise<void> {
    element.click();
    await settle();
  }

  beforeEach(async () => {
    api = jasmine.createSpyObj<LibraryApiService>('LibraryApiService', [
      'listSkills',
      'listMemories',
      'get',
      'create',
      'update',
      'delete',
      'listVersions',
      'restore',
      'importSkills',
    ]);
    api.listSkills.and.resolveTo([makeSkill()]);
    api.listMemories.and.resolveTo([makeMemory({ tag: 'style' })]);
    isRailCollapsed$ = new BehaviorSubject(false);
    currentUser$ = new BehaviorSubject({ user_id: 'u-1' });
    toggleRail = jasmine.createSpy('toggleRail');
    notify = jasmine.createSpy('notify');

    TestBed.configureTestingModule({
      imports: [LibraryComponent],
      providers: [
        provideTranslateTesting(),
        providePrimeNGTesting(),
        provideMarkdown(),
        LibraryService,
        { provide: LibraryApiService, useValue: api },
        { provide: AuthService, useValue: { currentUser$ } },
        { provide: ViewService, useValue: { isRailCollapsed$, toggleRail } },
        { provide: NOTIFICATION_PORT, useValue: { notify } },
      ],
    });
    TestBed.overrideComponent(LibraryDifferenceComponent, {
      remove: { imports: [NuMonacoEditorDiffComponent] },
      add: { imports: [StubDiffEditorComponent] },
    });
    // The template has a `@defer` block.
    await TestBed.compileComponents();
  });

  it('shows the skills first, then the memories in their own tab', async () => {
    await render();
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('Reporting');
    expect(rows()[0].textContent).toContain('Writes the weekly report');
    expect(rows()[0].textContent).toContain('library.personal');
    expect(rows()[0].textContent).toContain('library.you');

    await openTab(1);
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('Prefers short answers');
    expect(rows()[0].textContent).toContain('style');
    expect(rows()[0].textContent).toContain('library.everywhere');
  });

  it('does not list a memory an agent deleted with the others', async () => {
    api.listMemories.and.resolveTo([
      makeMemory({ id: 'gone', deleted_at: '2026-12-03T10:00:00Z' }),
    ]);
    await render();
    await openTab(1);

    expect(rows()).toEqual([]);
    expect(emptyTitle()).toBe('library.emptyMemories');
  });

  it('says it is loading before the first answer', async () => {
    api.listSkills.and.returnValue(new Promise(() => undefined));
    await render();

    expect(host().querySelector('[role="status"]')?.textContent?.trim()).toBe('library.loading');
    expect(emptyTitle()).toBeUndefined();
  });

  it('tells an empty tab from a search without a match, with no request', async () => {
    api.listSkills.and.resolveTo([]);
    await render();
    expect(emptyTitle()).toBe('library.emptySkills');

    await openTab(1);
    await search('zzz');
    expect(emptyTitle()).toBe('library.noMatch');

    await search(' SHORT ');
    expect(rows().length).toBe(1);
    expect(api.listMemories).toHaveBeenCalledTimes(1);
  });

  it('labels its search box for the library', async () => {
    await render();
    expect(host().querySelector('app-search-box input')?.getAttribute('aria-label')).toBe(
      'library.search',
    );
  });

  it('offers a retry on a failed tab, and leaves the other alone', async () => {
    api.listSkills.and.rejectWith(new Error('down'));
    await render();
    expect(emptyTitle()).toBe('library.error');

    await openTab(1);
    expect(rows().length).toBe(1);

    await openTab(0);
    api.listSkills.and.resolveTo([makeSkill()]);
    await click(host().querySelector<HTMLElement>('.library__retry')!);
    expect(rows().length).toBe(1);
    expect(api.listMemories).toHaveBeenCalledTimes(1);
  });

  it('retries the memories from their own tab', async () => {
    api.listMemories.and.rejectWith(new Error('down'));
    await render();
    await openTab(1);
    expect(emptyTitle()).toBe('library.error');

    api.listMemories.and.resolveTo([makeMemory()]);
    await use(host().querySelector<HTMLElement>('.library__retry')!);
    expect(rows().length).toBe(1);
    expect(document.activeElement).toBe(tab());
    expect(api.listSkills).toHaveBeenCalledTimes(1);
  });

  it('opens a memory without a request, and closes it', async () => {
    await render();
    await openTab(1);
    await click(rows()[0]);

    expect(detail()?.textContent).toContain('Prefers short answers');
    expect(api.get).not.toHaveBeenCalled();

    await click(document.querySelector<HTMLElement>('.p-dialog-close-button')!);
    expect(detail()).toBeNull();
  });

  it('names the detail after the open skill', async () => {
    api.get.and.resolveTo(makeSkill());
    await render();
    await click(rows()[0]);

    const titleId = document.querySelector('[role="dialog"]')!.getAttribute('aria-labelledby')!;
    expect(document.getElementById(titleId)?.textContent?.trim()).toBe('Reporting');
  });

  it('fetches a skill and renders its content as sanitised markdown', async () => {
    const content = [
      '**bold**',
      '<script>window.__library = 1</script>',
      '<img src="data:," onerror="window.__library = 1">',
    ].join('\n\n');
    api.get.and.resolveTo(makeSkill({ content }));
    await render();
    await click(rows()[0]);
    await settle();

    expect(api.get).toHaveBeenCalledOnceWith('skills', 'skill-1');
    const markdown = detail()!.querySelector('markdown')!;
    expect(markdown.querySelector('strong')?.textContent).toBe('bold');
    expect(markdown.querySelector('script')).toBeNull();
    // The image itself proves the markup was read, and lost its handler.
    expect(markdown.querySelector('img')).not.toBeNull();
    expect(markdown.querySelector('[onerror]')).toBeNull();
  });

  it('interpolates every other text', async () => {
    api.listSkills.and.resolveTo([makeSkill({ name: '<b>x</b>', description: '<i>y</i>' })]);
    await render();

    expect(rows()[0].querySelector('b, i')).toBeNull();
    expect(rows()[0].textContent).toContain('<b>x</b>');
  });

  it('says inside the detail that a skill could not be read', async () => {
    api.get.and.rejectWith(new Error('down'));
    await render();
    await click(rows()[0]);

    expect(detail()!.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'library.detailError',
    );
    expect(rows().length).toBe(1);
  });

  it('shows the last skill opened, whichever answer lands last', async () => {
    const answers = new Map<string, (skill: SkillRecord) => void>();
    api.listSkills.and.resolveTo([
      makeSkill({ id: 'a', name: 'A' }),
      makeSkill({ id: 'b', name: 'B' }),
    ]);
    api.get.and.callFake(((_kind: string, id: string) =>
      new Promise((resolve) => answers.set(id, resolve))) as never);
    await render();
    await click(rows()[0]);
    await click(rows()[1]);

    answers.get('b')!(makeSkill({ id: 'b', name: 'B', content: 'content of b' }));
    await settle();
    answers.get('a')!(makeSkill({ id: 'a', name: 'A', content: 'content of a' }));
    await settle();

    expect(detail()?.textContent).toContain('content of b');
    expect(detail()?.textContent).not.toContain('content of a');
  });

  it('puts the controls before the text, so that a long skill opens at its start', async () => {
    api.get.and.resolveTo(makeSkill({ content: 'text' }));
    await render();
    await click(rows()[0]);

    // The dialog focuses the first control, and scrolls to it.
    const position = control('edit').compareDocumentPosition(detail()!.querySelector('markdown')!);
    expect(position).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  describe('who may write', () => {
    const SHARED = makeSkill({ owner: SHARED_OWNER, content: 'text' });

    it('offers a user nothing on a shared skill, and no sharing', async () => {
      api.listSkills.and.resolveTo([SHARED]);
      api.get.and.resolveTo(SHARED);
      await render();
      await click(rows()[0]);
      expect(detail()!.querySelector('button')).toBeNull();

      await click(document.querySelector<HTMLElement>('.p-dialog-close-button')!);
      await click(control('create'));
      expect(field('name')).not.toBeNull();
      expect(control('share')).toBeNull();
    });

    it('offers an administrator both, once the role arrives', async () => {
      api.listSkills.and.resolveTo([SHARED]);
      api.get.and.resolveTo(SHARED);
      await render();
      await click(rows()[0]);
      expect(control('edit')).toBeNull();

      currentUser$.next({ user_id: 'u-1', roles: ['admin'] });
      await settle();
      expect(control('delete')).not.toBeNull();
      expect(control('edit')).not.toBeNull();

      await click(document.querySelector<HTMLElement>('.p-dialog-close-button')!);
      await click(control('create'));
      expect(control('share')).not.toBeNull();
      await click(control('cancel'));

      await openTab(1);
      await click(control('create'));
      expect(field('text')).not.toBeNull();
      expect(control('share')).toBeNull();
    });

    it('offers Edit, Delete and, from version 2, Versions on a personal record', async () => {
      const names = (): (string | undefined)[] =>
        Array.from(detail()!.querySelectorAll('button'), (button) => button.dataset['test']);
      api.listMemories.and.resolveTo([
        makeMemory({ id: 'm1', updated_at: '2026-12-05T10:00:00Z' }),
        makeMemory({ id: 'm2', version: 2 }),
      ]);
      await render();
      await openTab(1);
      await click(rows()[0]);
      expect(names()).toEqual(['edit', 'delete']);
      await click(rows()[1]);
      expect(names()).toEqual(['edit', 'versions', 'delete']);
    });

    it('offers the versions of a shared skill to an administrator only', async () => {
      const shared = makeSkill({ owner: SHARED_OWNER, version: 3 });
      api.listSkills.and.resolveTo([shared]);
      api.get.and.resolveTo(shared);
      await render();
      await click(rows()[0]);
      expect(control('versions')).toBeNull();

      currentUser$.next({ user_id: 'u-1', roles: ['admin'] });
      await settle();
      expect(control('versions')).not.toBeNull();
    });

    it('offers Edit on a skill only once its content is there', async () => {
      let answer!: (skill: SkillRecord) => void;
      api.get.and.returnValue(new Promise<never>((resolve) => (answer = resolve as never)));
      await render();
      await click(rows()[0]);
      expect(control('delete')).not.toBeNull();
      expect(control('edit')).toBeNull();

      answer(makeSkill({ content: 'text' }));
      await settle();
      expect(control('edit')).not.toBeNull();
    });
  });

  it('offers to create in an empty tab and in a failed one', async () => {
    api.listSkills.and.resolveTo([]);
    api.listMemories.and.rejectWith(new Error('down'));
    await render();
    expect(control('create').textContent).toContain('library.newSkill');
    await openTab(1);
    expect(control('create').textContent).toContain('library.newMemory');
  });

  it('offers to import and export on the skills only, whatever the list shows', async () => {
    const offered = (): boolean[] => ['import', 'export'].map((name) => control(name) !== null);
    api.listSkills.and.resolveTo([]);
    await render();
    expect(emptyTitle()).toBe('library.emptySkills');
    expect(offered()).toEqual([true, true]);
    await openTab(1);
    expect(offered()).toEqual([false, false]);

    fixture.destroy();
    api.listSkills.and.rejectWith(new Error('down'));
    await render();
    expect(emptyTitle()).toBe('library.error');
    expect(offered()).toEqual([true, true]);
  });

  it('lets an administrator only import for all users', async () => {
    await render();
    await click(control('import'));
    expect(control('import-share')).toBeNull();

    currentUser$.next({ user_id: 'u-1', roles: ['admin'] });
    await settle();
    expect(control('import-share')).not.toBeNull();
  });

  describe('after an import', () => {
    async function importFile(): Promise<void> {
      await render();
      await choose('grouping', 'library.filter.noGroup');
      await choose('owner', 'library.personal');
      await search('report');
      await click(control('import'));
      const chosenFile = new DataTransfer();
      chosenFile.items.add(new File(['x'], 'skills.json'));
      const input = document.querySelector<HTMLInputElement>('#library-import-file')!;
      input.files = chosenFile.files;
      input.dispatchEvent(new Event('change'));
      await settle();
      const added = makeSkill({ id: 'new', name: 'Added', description: 'd', owner: SHARED_OWNER });
      api.listSkills.and.resolveTo([makeSkill(), added]);
      await click(control('import-confirm'));
      // The select takes its new value one turn later.
      await settle();
    }
    const query = (): string =>
      host().querySelector<HTMLInputElement>('app-search-box input')!.value;

    it('shows the new skills, and clears what would hide them but not the grouping', async () => {
      api.importSkills.and.resolveTo({ imported: ['Added'], skipped: [] });
      await importFile();

      expect(titles()).toContain('Added');
      expect(query()).toBe('');
      expect(chosen('owner')).toBe('library.filter.everyone');
      expect(chosen('grouping')).toBe('library.filter.noGroup');
    });

    it('leaves the view as it was when every skill was skipped', async () => {
      api.importSkills.and.resolveTo({
        imported: [],
        skipped: [{ name: 'Reporting', reason: 'taken' }],
      });
      await importFile();

      expect(titles()).toEqual(['Reporting']);
      expect(query()).toBe('report');
      expect(chosen('owner')).toBe('library.personal');
      expect(chosen('grouping')).toBe('library.filter.noGroup');
    });
  });

  describe('grouping and filtering', () => {
    const at = (scope_id: string, metadata: LibraryScope['metadata'] = []): LibraryScope => ({
      scope_id,
      metadata,
    });
    const ACME = { key: 'customer', value: 'acme' };
    const CASE_42 = { key: 'case', value: '42' };

    beforeEach(() => {
      api.listSkills.and.resolveTo([
        makeSkill({ id: 's1', name: 'Notes' }),
        makeSkill({ id: 's2', name: 'Refund', scope: at('support'), owner: SHARED_OWNER }),
        makeSkill({ id: 's3', name: 'Refund acme', scope: at('support', [ACME]) }),
        makeSkill({ id: 's4', name: 'Refund case', scope: at('billing', [ACME, CASE_42]) }),
      ]);
      api.listMemories.and.resolveTo([
        makeMemory({ id: 'm1', text: 'English' }),
        makeMemory({ id: 'm2', text: 'Case', scope: at('support', [ACME, CASE_42]) }),
      ]);
    });

    it('groups by scope at first, then by metadata, then not at all', async () => {
      await render();
      expect(groups()).toEqual([
        ['billing', '1', 'Refund case'],
        ['support', '2', 'Refund acme', 'Refund'],
        ['library.filter.noScope', '1', 'Notes'],
      ]);

      await choose('grouping', 'library.filter.metadata');
      expect(groups()).toEqual([
        ['customer: acme', '1', 'Refund acme'],
        ['customer: acme › case: 42', '1', 'Refund case'],
        ['library.filter.noMetadata', '2', 'Refund', 'Notes'],
      ]);

      await choose('grouping', 'library.filter.noGroup');
      expect(groups()).toEqual([['Notes', 'Refund', 'Refund acme', 'Refund case']]);
    });

    it('combines the filters with the search, then clears them and nothing else', async () => {
      await render();
      expect(control('clear-filters')).toBeNull();
      await search('refund');
      await choose('grouping', 'library.filter.noGroup');
      await choose('metadata', 'customer: acme');
      expect(titles()).toEqual(['Refund acme', 'Refund case']);
      await choose('scope', 'support');
      expect(titles()).toEqual(['Refund acme']);
      await choose('owner', 'library.shared');
      expect(titles()).toEqual([]);
      expect(emptyTitle()).toBe('library.noMatch');

      await click(control('clear-filters'));
      expect(groups()).toEqual([['Refund', 'Refund acme', 'Refund case']]);
      expect(chosen('owner')).toBe('library.filter.everyone');
      expect(chosen('scope')).toBe('library.filter.all');
      expect(chosen('metadata')).toBe('library.filter.all');
      expect(control('clear-filters')).toBeNull();
      expect(api.listSkills).toHaveBeenCalledTimes(1);
      expect(api.listMemories).toHaveBeenCalledTimes(1);
    });

    it('keeps the focus in the filters when "Clear filters" goes away', async () => {
      await render();
      await choose('metadata', 'customer: acme');
      control('clear-filters').focus();
      await click(control('clear-filters'));

      expect(control('clear-filters')).toBeNull();
      expect(document.activeElement).toBe(filter('scope'));
    });

    it('keeps the records without a scope, and those without metadata', async () => {
      await render();
      await choose('scope', 'library.filter.noScope');
      expect(titles()).toEqual(['Notes']);
      await choose('scope', 'library.filter.all');
      await choose('metadata', 'library.filter.noMetadata');
      expect(titles()).toEqual(['Refund', 'Notes']);
    });

    it('counts the records of the tab, whatever the search and the other filters', async () => {
      await render();
      await search('zzz');
      await choose('owner', 'library.shared');
      await click(filter('scope'));
      expect(optionTexts('scope')).toEqual([
        ['library.filter.all', '4'],
        ['billing', '1'],
        ['support', '2'],
        ['library.filter.noScope', '1'],
      ]);
      await click(filter('metadata'));
      expect(optionTexts('metadata')).toEqual([
        ['library.filter.all', '4'],
        ['customer: acme', '2'],
        ['customer: acme › case: 42', '1'],
        ['library.filter.noMetadata', '2'],
      ]);
    });

    it('clears the filters on a tab change, and keeps the grouping and the search', async () => {
      await render();
      await search('case');
      await choose('grouping', 'library.filter.metadata');
      await choose('scope', 'billing');
      await openTab(1);

      expect(groups()).toEqual([['customer: acme › case: 42', '1', 'Case']]);
      expect(chosen('scope')).toBe('library.filter.all');
      expect(host().querySelector<HTMLInputElement>('app-search-box input')!.value).toBe('case');
    });

    it('offers no "who" on the memories', async () => {
      await render();
      expect(filterNames()).toEqual(['owner', 'scope', 'metadata', 'grouping']);
      await openTab(1);
      expect(filterNames()).toEqual(['scope', 'metadata', 'tag', 'grouping']);
    });

    describe('by tag', () => {
      beforeEach(async () => {
        api.listMemories.and.resolveTo([
          makeMemory({ id: 'm1', text: 'English', tag: 'style' }),
          makeMemory({ id: 'm2', text: 'Short', tag: 'style' }),
          makeMemory({ id: 'm3', text: 'Case', tag: 'billing', scope: at('support') }),
          makeMemory({ id: 'm4', text: 'Shorter' }),
        ]);
        await render();
        await openTab(1);
      });

      it('combines with the search, and is cleared with the other filters', async () => {
        await search('short');
        await choose('tag', 'style');
        expect(titles()).toEqual(['Short']);
        await click(filter('tag'));
        expect(optionTexts('tag')).toEqual([
          ['library.filter.all', '4'],
          ['billing', '1'],
          ['style', '2'],
          ['library.filter.noTag', '1'],
        ]);
        await click(filter('tag'));

        await click(control('clear-filters'));
        expect(titles()).toEqual(['Short', 'Shorter']);
        expect(chosen('tag')).toBe('library.filter.all');
        expect(control('clear-filters')).toBeNull();
        expect(api.listMemories).toHaveBeenCalledTimes(1);
      });

      it('keeps the memories without a tag', async () => {
        await choose('tag', 'library.filter.noTag');
        expect(titles()).toEqual(['Shorter']);
      });

      it('has its own tint when active', async () => {
        await choose('scope', 'support');
        await choose('metadata', 'library.filter.noMetadata');
        await choose('tag', 'billing');
        const tints = Array.from(
          host().querySelectorAll('app-library-filter'),
          (el) => getComputedStyle(el).backgroundColor,
        );
        // Scope, metadata, tag, and "Group by", which has none.
        expect(new Set(tints).size).toBe(4);
      });

      it('is cleared by a change of tab', async () => {
        await choose('tag', 'style');
        await openTab(0);
        expect(control('clear-filters')).toBeNull();
        expect(rows().length).toBe(4);
        await openTab(1);
        expect(chosen('tag')).toBe('library.filter.all');
        expect(rows().length).toBe(4);
      });

      it('stays on a tag whose last memory was deleted', async () => {
        api.delete.and.resolveTo();
        await choose('tag', 'billing');
        await click(rows()[0]);
        await click(control('delete'));
        await click(confirmButton('accept'));

        expect(emptyTitle()).toBe('library.noMatch');
        expect(chosen('tag')).toBe('billing');
        await click(filter('tag'));
        expect(optionTexts('tag')).toContain(['billing', '0']);
      });
    });

    async function expectAnEmptyChoice(): Promise<void> {
      expect(rows()).toEqual([]);
      expect(emptyTitle()).toBe('library.noMatch');
      expect(chosen('scope')).toBe('support');
      await click(filter('scope'));
      expect(optionTexts('scope')).toContain(['support', '0']);
    }

    it('keeps a filter whose last record was deleted', async () => {
      api.delete.and.resolveTo();
      await render();
      await openTab(1);
      await choose('scope', 'support');
      await click(rows()[0]);
      await click(control('delete'));
      await click(confirmButton('accept'));

      await expectAnEmptyChoice();
    });

    it('keeps a filter whose last record was edited', async () => {
      api.update.and.resolveTo(makeMemory({ id: 'm2', scope: at('web') }) as never);
      await render();
      await openTab(1);
      await choose('scope', 'support');
      await click(rows()[0]);
      await click(control('edit'));
      await click(control('save'));

      await expectAnEmptyChoice();
    });

    it('is used with the keyboard alone, and says which filter it is', async () => {
      await render();
      const scope = filter('scope');
      scope.focus();
      await press(scope, 'ArrowDown');
      await press(scope, 'ArrowDown');
      await press(scope, 'Enter');

      expect(titles()).toEqual(['Refund case']);
      const [label, itself] = scope.getAttribute('aria-labelledby')!.split(' ');
      expect(document.getElementById(label)!.textContent!.trim()).toBe('library.scope');
      expect(document.getElementById(itself)).toBe(scope);
      expect(scope.getAttribute('aria-label')).toBe('billing');
    });

    it('opens from its visible label too', async () => {
      await render();
      await click(document.getElementById('library-filter-scope-label')!);
      expect(filter('scope').getAttribute('aria-expanded')).toBe('true');
    });

    it('searches a long list of choices, and only a long one', async () => {
      const searchField = (): HTMLInputElement | null =>
        document.querySelector('input[role="searchbox"]');
      api.listSkills.and.resolveTo(
        Array.from({ length: 9 }, (_, i) => makeSkill({ id: `${i}`, scope: at(`team ${i}`) })),
      );
      await render();
      await click(filter('metadata'));
      expect(searchField()).toBeNull();
      await click(filter('metadata'));

      await click(filter('scope'));
      expect(searchField()!.getAttribute('aria-label')).toBe('library.filter.find');
      await type(searchField()!, 'team 7');
      expect(optionTexts('scope')).toEqual([['team 7', '1']]);
    });

    it('follows a change of language', async () => {
      setTestTranslations({ library: { filter: { all: '<<all>>', noScope: '<<none>>' } } }, 'fr');
      await render();
      TestBed.inject(TranslateService).use('fr');
      await settle();

      expect(chosen('scope')).toBe('<<all>>');
      await click(filter('scope'));
      expect(optionTexts('scope').at(-1)).toEqual(['<<none>>', '1']);
    });
  });

  it('shows a created record first among its conditions, and clears what would hide it', async () => {
    api.listMemories.and.resolveTo([
      makeMemory(),
      makeMemory({
        id: 'scoped',
        text: 'Short too',
        tag: 'style',
        scope: { scope_id: 'support', metadata: [] },
      }),
    ]);
    api.create.and.resolveTo(
      makeMemory({ id: 'new', text: 'Created', updated_at: '2026-12-05T10:00:00Z' }) as never,
    );
    await render();
    await openTab(1);
    await search('short');
    await choose('grouping', 'library.filter.metadata');
    await choose('scope', 'support');
    await choose('tag', 'style');
    expect(titles()).toEqual(['Short too']);
    await click(control('create'));
    await type(field('text'), 'Created');
    await click(control('save'));
    // The select takes its new value one turn later.
    await settle();

    expect(field('text')).toBeNull();
    expect(groups()).toEqual([
      ['library.filter.noMetadata', '3', 'Short too', 'Created', 'Prefers short answers'],
    ]);
    expect(chosen('scope')).toBe('library.filter.all');
    expect(chosen('tag')).toBe('library.filter.all');
    expect(host().querySelector<HTMLInputElement>('app-search-box input')!.value).toBe('');
    expect(api.listMemories).toHaveBeenCalledTimes(1);
  });

  it('edits an open skill in the form alone, and shows the answer in its row', async () => {
    api.get.and.resolveTo(makeSkill({ content: 'text', version: 4 }));
    api.update.and.resolveTo(makeSkill({ name: 'From the server' }) as never);
    await render();
    await search('report');
    await click(rows()[0]);
    await click(control('edit'));
    expect(detail()).toBeNull();
    expect(field('content').value).toBe('text');

    await click(control('save'));
    expect(api.update.calls.mostRecent().args[2].expected_version).toBe(4);
    expect(field('content')).toBeNull();
    expect(rows()[0].textContent).toContain('From the server');
    expect(host().querySelector<HTMLInputElement>('app-search-box input')!.value).toBe('report');
  });

  it('leaves everything as it was on Cancel', async () => {
    await render();
    await click(control('create'));
    await click(control('cancel'));

    expect(field('name')).toBeNull();
    expect(rows().length).toBe(1);
    expect(api.create).not.toHaveBeenCalled();
  });

  describe('deleting', () => {
    async function askToDelete(): Promise<void> {
      await render();
      await openTab(1);
      await click(rows()[0]);
      await click(control('delete'));
    }

    it('asks first, with the focus on Cancel, and cancelling sends nothing', async () => {
      await askToDelete();
      expect(confirmDialog()!.textContent).toContain('library.delete.message');
      // PrimeNG moves the focus on a timer of its own.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(document.activeElement).toBe(confirmButton('reject'));

      await click(confirmButton('reject'));
      expect(confirmDialog()).toBeNull();
      expect(detail()).not.toBeNull();
      expect(api.delete).not.toHaveBeenCalled();
    });

    it('closes the detail at once, and drops the row when the server has answered', async () => {
      let answer!: () => void;
      api.delete.and.returnValue(new Promise((resolve) => (answer = resolve)));
      await askToDelete();
      await click(confirmButton('accept'));
      expect(api.delete).toHaveBeenCalledOnceWith('memories', 'memory-1');
      expect(detail()).toBeNull();
      expect(rows().length).toBe(1);

      answer();
      await settle();
      expect(rows()).toEqual([]);
    });

    it('drops the row on a 404, and keeps it on another failure', async () => {
      api.delete.and.rejectWith(new HttpError('m', 500, {}));
      await askToDelete();
      await click(confirmButton('accept'));
      expect(rows().length).toBe(1);

      api.delete.and.rejectWith(new HttpError('m', 404, {}));
      await click(rows()[0]);
      await click(control('delete'));
      await click(confirmButton('accept'));
      expect(rows()).toEqual([]);
    });

    it('says that all users lose a shared skill', async () => {
      const shared = makeSkill({ owner: SHARED_OWNER });
      currentUser$.next({ user_id: 'u-1', roles: ['admin'] });
      api.listSkills.and.resolveTo([shared]);
      api.get.and.resolveTo(shared);
      await render();
      await click(rows()[0]);
      await click(control('delete'));

      expect(confirmDialog()!.textContent).toContain('library.delete.sharedMessage');
    });
  });

  const told = (): { severity: string; summary: string }[] =>
    notify.calls.allArgs().map(([request]) => request);
  const refused = (key: string): { severity: string; summary: string }[] => [
    { severity: 'error', summary: key },
  ];
  const title = (): HTMLElement => document.querySelector<HTMLElement>('.p-dialog-title')!;
  const tab = (): HTMLElement => host().querySelector<HTMLElement>('[data-p-active="true"]')!;

  describe('versions', () => {
    const versions = (): HTMLDetailsElement[] =>
      Array.from(document.querySelectorAll<HTMLDetailsElement>('[data-test="version"]'));
    const restoreButton = (index: number): HTMLButtonElement =>
      versions()[index].querySelector('button')!;
    const CURRENT = makeSkill({ version: 4, content: 'text of 4' });

    beforeEach(() => {
      api.listSkills.and.resolveTo([CURRENT]);
      api.get.and.resolveTo(CURRENT);
      api.listVersions.and.resolveTo([
        makeSkill({
          version: 3,
          name: 'Third',
          description: 'As it was',
          content: '<b>3</b>',
          author: { user_id: 'u-1', team_id: 't', agent: '@Writer' },
        }),
        makeSkill({ version: 1, content: 'text of 1' }),
      ] as never);
      setTestTranslations({ library: { versions: { number: '<<{{ number }}>>' } } });
    });

    async function openVersions(): Promise<void> {
      await render();
      await click(rows()[0]);
      await click(control('versions'));
    }

    async function restore(index = 0): Promise<void> {
      versions()[index].open = true;
      await use(restoreButton(index));
    }

    it('replaces the text with the earlier versions, and brings it back', async () => {
      await openVersions();
      expect(api.listVersions).toHaveBeenCalledOnceWith('skills', 'skill-1');
      expect(versions().map((el) => el.querySelector('summary > span')!.textContent!.trim())).toEqual(
        ['<<3>>', '<<1>>'],
      );
      expect(versions()[0].querySelector('summary')!.textContent).toContain('@Writer');
      expect(detail()!.querySelector('markdown')).toBeNull();
      expect(control('versions').getAttribute('aria-pressed')).toBe('true');

      await click(control('versions'));
      expect(versions()).toEqual([]);
      expect(detail()!.querySelector('markdown')).not.toBeNull();
      expect(control('versions').getAttribute('aria-pressed')).toBe('false');
    });

    it('shows as text all that comes back, after its button', async () => {
      await openVersions();
      const [version] = versions();
      for (const text of ['Third', 'As it was', '<b>3</b>']) {
        expect(version.textContent).toContain(text);
      }
      expect(version.querySelector('b')).toBeNull();
      expect(restoreButton(0).compareDocumentPosition(version.querySelector('p')!)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it('shows the text and the tag of a memory, and leaves out a deletion', async () => {
      api.listMemories.and.resolveTo([makeMemory({ version: 4 })]);
      api.listVersions.and.resolveTo([
        makeMemory({ version: 3, deleted_at: '2026-12-03T10:00:00Z' }),
        makeMemory({ version: 2, text: 'Before', tag: 'old tag' }),
      ] as never);
      await render();
      await openTab(1);
      await click(rows()[0]);
      await click(control('versions'));

      expect(versions().length).toBe(1);
      expect(versions()[0].textContent).toContain('Before');
      expect(versions()[0].textContent).toContain('old tag');
    });

    it('says in their place that they are loading, or could not be read', async () => {
      let fail!: (err: Error) => void;
      api.listVersions.and.returnValue(new Promise((_, reject) => (fail = reject)));
      await openVersions();
      expect(detail()!.querySelector('[role="status"]')!.textContent!.trim()).toBe(
        'library.loading',
      );

      fail(new Error('down'));
      await settle();
      expect(detail()!.querySelector('[role="alert"]')!.textContent!.trim()).toBe(
        'library.versions.error',
      );
      expect(notify).not.toHaveBeenCalled();
    });

    it('restores a version at once, and shows it with the view unchanged', async () => {
      api.restore.and.resolveTo(
        makeSkill({ version: 5, name: 'Reporting again', content: 'text of 1' }) as never,
      );
      await render();
      await search('report');
      await choose('owner', 'library.personal');
      await choose('grouping', 'library.filter.metadata');
      await click(rows()[0]);
      await click(control('versions'));
      await restore(1);

      expect(api.restore).toHaveBeenCalledOnceWith('skills', 'skill-1', {
        version: 1,
        expected_version: 4,
      });
      expect(confirmDialog()).toBeNull();
      expect(versions()).toEqual([]);
      expect(detail()!.querySelector('markdown')!.textContent).toContain('text of 1');
      expect(document.activeElement).toBe(title());
      expect(title().textContent!.trim()).toBe('Reporting again');
      expect(titles()).toEqual(['Reporting again']);
      expect(chosen('owner')).toBe('library.personal');
      expect(chosen('grouping')).toBe('library.filter.metadata');
      expect(host().querySelector<HTMLInputElement>('app-search-box input')!.value).toBe('report');
      expect(notify).not.toHaveBeenCalled();
    });

    it('sends one restore for two clicks', async () => {
      let answer!: (skill: SkillRecord) => void;
      api.restore.and.returnValue(new Promise<never>((resolve) => (answer = resolve as never)));
      await openVersions();
      await restore();
      await restore(1);
      expect(api.restore).toHaveBeenCalledTimes(1);
      // A disabled button would have lost it.
      expect(document.activeElement).toBe(restoreButton(1));

      answer(makeSkill({ version: 5 }));
      await settle();
      expect(versions()).toEqual([]);
    });

    it('leaves the versions of another record open when a restore ends late', async () => {
      const other = makeSkill({ id: 'other', name: 'Other', version: 2 });
      api.listSkills.and.resolveTo([CURRENT, other]);
      let answer!: (skill: SkillRecord) => void;
      api.restore.and.returnValue(new Promise<never>((resolve) => (answer = resolve as never)));
      await openVersions();
      await restore();
      api.get.and.resolveTo(other);
      await click(rows().find((row) => row.textContent!.includes('Other'))!);
      await click(control('versions'));

      answer(makeSkill({ version: 5 }));
      await settle();
      expect(title().textContent!.trim()).toBe('Other');
      expect(versions().length).toBe(2);
    });

    it('reads everything again on a 409, and sends nothing until the next click', async () => {
      api.restore.and.rejectWith(new HttpError('m', 409, {}));
      await openVersions();
      api.get.and.resolveTo(makeSkill({ version: 6, name: 'Changed' }));
      let answer!: (versions: SkillRecord[]) => void;
      api.listVersions.and.returnValue(new Promise<never>((resolve) => (answer = resolve as never)));
      await restore();

      expect(told()).toEqual(refused('library.form.conflict'));
      expect(api.restore).toHaveBeenCalledTimes(1);
      expect(title().textContent!.trim()).toBe('Changed');
      // The old list stays meanwhile, with the focus.
      expect(versions().length).toBe(2);
      expect(document.activeElement).toBe(restoreButton(0));

      answer([makeSkill({ version: 5 }), makeSkill({ version: 3 }), makeSkill({ version: 1 })]);
      await settle();
      expect(versions().length).toBe(3);
      await restore();
      expect(api.restore.calls.mostRecent().args[2]).toEqual({ version: 5, expected_version: 6 });
    });

    it('takes a record that no longer exists out, and closes the detail', async () => {
      api.restore.and.rejectWith(new HttpError('m', 404, {}));
      await openVersions();
      await restore();

      expect(told()).toEqual(refused('library.form.gone'));
      expect(detail()).toBeNull();
      expect(rows()).toEqual([]);
      expect(document.activeElement).toBe(tab());
    });

    it('says nothing on a 401', async () => {
      api.restore.and.rejectWith(new HttpError('m', 401, {}));
      await openVersions();
      await restore();

      expect(api.restore).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
    });

    const others: [string, unknown, string][] = [
      ['a 422', new HttpError('m', 422, { detail: 'Name <b>taken</b>' }), 'Name <b>taken</b>'],
      ['a 403', new HttpError('m', 403, {}), 'library.form.forbidden'],
      ['a 500', new HttpError('m', 500, {}), 'library.restoreFailed'],
      ['no answer', new Error('down'), 'library.restoreFailed'],
    ];
    for (const [name, err, reason] of others) {
      it(`changes nothing on ${name}, and says why`, async () => {
        api.restore.and.rejectWith(err);
        await openVersions();
        await restore();

        expect(told()).toEqual(refused(reason));
        expect(versions().length).toBe(2);
        expect(titles()).toEqual(['Reporting']);
        expect(api.listVersions).toHaveBeenCalledTimes(1);
      });
    }
  });

  describe('memories an agent deleted', () => {
    const DELETED = makeMemory({
      id: 'gone',
      text: 'Gone',
      tag: 'lost',
      version: 3,
      scope: { scope_id: 'billing', metadata: [] },
      author: { user_id: 'u-1', team_id: 't', agent: '@Writer' },
      deleted_at: '2026-12-03T10:00:00Z',
    });
    const LAST = { ...DELETED, id: 'last', text: 'Gone last', deleted_at: '2026-12-04T10:00:00Z' };

    const section = (): HTMLDetailsElement | null => host().querySelector('.library__deleted');
    const deletedTexts = (): string[] =>
      Array.from(section()!.querySelectorAll('.library__memory-text'), (el) => el.textContent!);
    const action = (name: string, index = 0): HTMLElement =>
      section()!.querySelectorAll<HTMLElement>(`[data-test="${name}"]`)[index];

    async function open(memories: MemoryRecord[]): Promise<void> {
      api.listMemories.and.resolveTo(memories);
      await render();
      await openTab(1);
    }

    /** Its controls take no focus while it is closed. */
    function unfold(): void {
      section()!.open = true;
    }

    it('ends the tab with them, closed, whatever the list shows', async () => {
      await open([makeMemory(), DELETED, LAST]);
      expect(section()!.open).toBeFalse();
      expect(section()!.querySelector('summary')!.textContent).toMatch(
        /library\.deleted\.title\s*2/,
      );
      expect(deletedTexts()).toEqual(['Gone last', 'Gone']);
      for (const text of ['lost', 'billing', '@Writer']) {
        expect(section()!.querySelector('li')!.textContent).toContain(text);
      }

      await search('zzz');
      expect(emptyTitle()).toBe('library.noMatch');
      expect(deletedTexts().length).toBe(2);
      await openTab(0);
      expect(section()).toBeNull();
    });

    it('is there in an empty tab, and absent when there are none', async () => {
      await open([DELETED]);
      expect(emptyTitle()).toBe('library.emptyMemories');
      expect(section()).not.toBeNull();

      fixture.destroy();
      await open([makeMemory()]);
      expect(section()).toBeNull();
    });

    it('counts them in no choice and no group', async () => {
      await open([makeMemory(), DELETED]);
      expect(groups()[0]).toEqual(['library.filter.noScope', '1', 'Prefers short answers']);
      await click(filter('scope'));
      expect(optionTexts('scope')).toEqual([
        ['library.filter.all', '1'],
        ['library.filter.noScope', '1'],
      ]);
      await click(filter('tag'));
      expect(optionTexts('tag')).toEqual([
        ['library.filter.all', '1'],
        ['library.filter.noTag', '1'],
      ]);
    });

    it('restores one into the list, and clears what would hide it', async () => {
      api.restore.and.resolveTo({ ...DELETED, version: 4, deleted_at: null } as never);
      await open([makeMemory(), DELETED, LAST]);
      await choose('grouping', 'library.filter.noGroup');
      await choose('scope', 'library.filter.noScope');
      await choose('tag', 'library.filter.noTag');
      expect(deletedTexts()).toEqual(['Gone last', 'Gone']);
      await search('short');
      unfold();
      await use(action('restore-deleted', 1));
      await settle();

      expect(api.restore).toHaveBeenCalledOnceWith('memories', 'gone', {
        version: 3,
        expected_version: 3,
      });
      expect(titles().sort()).toEqual(['Gone', 'Prefers short answers']);
      expect(deletedTexts()).toEqual(['Gone last']);
      expect(chosen('scope')).toBe('library.filter.all');
      expect(chosen('tag')).toBe('library.filter.all');
      expect(chosen('grouping')).toBe('library.filter.noGroup');
      expect(document.activeElement).toBe(section()!.querySelector('summary'));
    });

    it('moves the focus to the tab when the section goes away', async () => {
      api.restore.and.resolveTo({ ...DELETED, deleted_at: null } as never);
      await open([DELETED]);
      unfold();
      await use(action('restore-deleted'));

      expect(section()).toBeNull();
      expect(document.activeElement).toBe(tab());
    });

    it('keeps it, the search and the filters when it cannot be restored', async () => {
      api.restore.and.rejectWith(new HttpError('m', 422, { detail: 'It exists again.' }));
      await open([makeMemory(), DELETED]);
      await search('short');
      unfold();
      await use(action('restore-deleted'));

      expect(told()).toEqual(refused('It exists again.'));
      expect(deletedTexts()).toEqual(['Gone']);
      expect(host().querySelector<HTMLInputElement>('app-search-box input')!.value).toBe('short');
      expect(document.activeElement).toBe(action('restore-deleted'));
    });

    it('sends one restore for two clicks', async () => {
      api.restore.and.returnValue(new Promise(() => undefined));
      await open([DELETED]);
      await click(action('restore-deleted'));
      await click(action('restore-deleted'));
      expect(api.restore).toHaveBeenCalledTimes(1);
    });

    it('deletes one for good after a confirmation, once the server has answered', async () => {
      let answer!: () => void;
      api.delete.and.returnValue(new Promise((resolve) => (answer = resolve)));
      await open([DELETED, LAST]);
      unfold();
      await use(action('delete-for-good'));
      expect(confirmDialog()!.textContent).toContain('library.delete.message');
      await use(confirmButton('reject'));
      expect(api.delete).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(action('delete-for-good'));

      await use(action('delete-for-good'));
      await use(confirmButton('accept'));
      expect(api.delete).toHaveBeenCalledOnceWith('memories', 'last');
      expect(deletedTexts().length).toBe(2);

      answer();
      await settle();
      expect(deletedTexts()).toEqual(['Gone']);
      expect(document.activeElement).toBe(section()!.querySelector('summary'));
    });
  });

  describe('a shared skill that changed', () => {
    const SHARED = makeSkill({
      id: 'all',
      owner: SHARED_OWNER,
      version: 3,
      content: 'shared text',
      updated_at: '2026-12-01T10:00:00Z',
    });
    const MINE = makeSkill({ id: 'mine', based_on: 2, content: 'my text' });

    let shared: () => Promise<SkillRecord>;
    const editor = (): HTMLElement | null =>
      detail()!.querySelector<HTMLElement>('nu-monaco-diff-editor');

    beforeEach(() => {
      shared = () => Promise.resolve(SHARED);
      api.listSkills.and.resolveTo([MINE, SHARED]);
      api.get.and.callFake(((_kind: string, id: string) =>
        id === 'all' ? shared() : Promise.resolve(MINE)) as never);
      api.delete.and.resolveTo();
    });

    async function openMine(): Promise<void> {
      await render();
      await click(rows()[0]);
    }

    async function confirmReturn(): Promise<void> {
      await use(control('return'));
      await use(confirmButton('accept'));
    }

    /** The deferred block and the shared skill arrive after the click. */
    async function compare(): Promise<void> {
      await click(control('compare'));
      while (!detail()!.querySelector('nu-monaco-diff-editor, [role="alert"]')) {
        await new Promise((resolve) => setTimeout(resolve));
        await settle();
      }
    }

    it('warns on the row and in the detail of the personal version only', async () => {
      await openMine();
      const warned = rows().map((row) => row.querySelector('[data-test="outdated"]'));
      expect(warned[0]!.textContent!.trim()).toBe('library.outdated.warning');
      expect(warned[0]!.querySelector('.pi')).not.toBeNull();
      expect(warned[1]).toBeNull();
      const warning = control('outdated-detail');
      expect(warning.textContent!.trim()).toBe('library.outdated.warning');
      expect(warning.querySelector('.pi')).not.toBeNull();
    });

    it('does not warn without a shared version it is based on', async () => {
      api.listSkills.and.resolveTo([{ ...MINE, based_on: null }, SHARED]);
      api.get.and.resolveTo({ ...MINE, based_on: null });
      await openMine();
      expect(host().querySelector('[data-test="outdated"]')).toBeNull();
      expect(control('outdated-detail')).toBeNull();
      expect(control('return')).toBeNull();
    });

    it('still warns when a filter hides the shared skill', async () => {
      await render();
      await choose('owner', 'library.personal');
      expect(rows().length).toBe(1);
      expect(rows()[0].querySelector('[data-test="outdated"]')).not.toBeNull();
    });

    it('replaces the text with the difference, and brings it back', async () => {
      await openMine();
      await compare();
      expect(editor()).not.toBeNull();
      expect(detail()!.querySelector('markdown')).toBeNull();
      expect(control('compare').getAttribute('aria-pressed')).toBe('true');

      await click(control('compare'));
      expect(editor()).toBeNull();
      expect(detail()!.querySelector('markdown')).not.toBeNull();
    });

    it('still returns to the shared skill when the comparison failed', async () => {
      shared = () => Promise.reject(new Error('down'));
      await openMine();
      await compare();
      expect(detail()!.querySelector('[role="alert"]')!.textContent!.trim()).toBe(
        'library.outdated.error',
      );

      shared = () => Promise.resolve(SHARED);
      await confirmReturn();
      expect(api.delete).toHaveBeenCalledOnceWith('skills', 'mine');
    });

    it('asks, deletes the personal version and shows the shared skill', async () => {
      await openMine();
      await use(control('return'));
      expect(confirmDialog()!.textContent).toContain('library.outdated.returnMessage');
      await use(confirmButton('reject'));
      expect(api.delete).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(control('return'));

      await confirmReturn();
      expect(api.delete).toHaveBeenCalledOnceWith('skills', 'mine');
      expect(rows().length).toBe(1);
      expect(detail()!.textContent).toContain('shared text');
      expect(control('return')).toBeNull();
      expect(document.activeElement).toBe(title());
      expect(notify).not.toHaveBeenCalled();
    });

    it('deletes nothing when the shared skill no longer exists', async () => {
      shared = () => Promise.reject(new HttpError('m', 404, {}));
      await openMine();
      await confirmReturn();

      expect(api.delete).not.toHaveBeenCalled();
      expect(told()).toEqual(refused('library.outdated.gone'));
      expect(detail()!.textContent).toContain('my text');
      expect(rows().length).toBe(1);
    });

    const moved: [string, Partial<SkillRecord>][] = [
      ['another name', { name: 'Renamed' }],
      ['other conditions', { scope: { scope_id: 'billing', metadata: [] } }],
    ];
    for (const [name, change] of moved) {
      it(`deletes nothing when the shared skill now has ${name}`, async () => {
        shared = () => Promise.resolve({ ...SHARED, ...change, version: 4 });
        await openMine();
        await confirmReturn();

        expect(api.delete).not.toHaveBeenCalled();
        expect(told()).toEqual(refused('library.outdated.gone'));
        expect(detail()!.textContent).toContain('my text');
      });
    }

    it('deletes nothing when the shared skill cannot be read', async () => {
      shared = () => Promise.reject(new Error('down'));
      await openMine();
      await confirmReturn();

      expect(api.delete).not.toHaveBeenCalled();
      expect(told()).toEqual(refused('library.outdated.unreadable'));
      expect(detail()!.textContent).toContain('my text');
    });

    it('deletes nothing on a 401, and says nothing', async () => {
      shared = () => Promise.reject(new HttpError('m', 401, {}));
      await openMine();
      await confirmReturn();

      expect(api.get).toHaveBeenCalledWith('skills', 'all');
      expect(api.delete).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it('keeps the personal version when it cannot be deleted', async () => {
      api.delete.and.rejectWith(new HttpError('m', 500, {}));
      await openMine();
      await confirmReturn();

      expect(rows().length).toBe(2);
      expect(detail()!.textContent).toContain('my text');
      // The API's own toast has told the user.
      expect(notify).not.toHaveBeenCalled();
    });
  });

  it('offers the way back to a collapsed rail, and only then', async () => {
    await render();
    expect(host().querySelector('app-icon-button')).toBeNull();

    isRailCollapsed$.next(true);
    await settle();
    await click(host().querySelector<HTMLElement>('app-icon-button button')!);
    expect(toggleRail).toHaveBeenCalledTimes(1);
  });
});
