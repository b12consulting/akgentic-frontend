import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { provideMarkdown } from 'ngx-markdown';
import { BehaviorSubject } from 'rxjs';

import { provideTranslateTesting, setTestTranslations } from '../../../testing/i18n-testing';
import { makeMemory, makeSkill } from '../../../testing/library-builders';
import { providePrimeNGTesting } from '../../../testing/primeng-testing';
import { AuthService } from '../../core/platform/auth/auth.service';
import { HttpError } from '../../core/platform/http/fetch.service';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { LibraryScope, SHARED_OWNER, SkillRecord } from '../../core/protocol/library.interface';
import { LibraryService } from '../../core/services/library/library.service';
import { ViewService } from '../console/view.service';
import { LibraryComponent } from './library.component';

/** The real template and state, over a stubbed API. */
describe('LibraryComponent', () => {
  let fixture: ComponentFixture<LibraryComponent>;
  let api: jasmine.SpyObj<LibraryApiService>;
  let isRailCollapsed$: BehaviorSubject<boolean>;
  let toggleRail: jasmine.Spy;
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

  async function click(element: HTMLElement): Promise<void> {
    element.click();
    await settle();
  }

  beforeEach(() => {
    api = jasmine.createSpyObj<LibraryApiService>('LibraryApiService', [
      'listSkills',
      'listMemories',
      'get',
      'create',
      'update',
      'delete',
    ]);
    api.listSkills.and.resolveTo([makeSkill()]);
    api.listMemories.and.resolveTo([makeMemory({ tag: 'style' })]);
    isRailCollapsed$ = new BehaviorSubject(false);
    currentUser$ = new BehaviorSubject({ user_id: 'u-1' });
    toggleRail = jasmine.createSpy('toggleRail');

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
      ],
    });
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

  it('does not list a memory an agent deleted', async () => {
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
    await click(host().querySelector<HTMLElement>('.library__retry')!);
    expect(rows().length).toBe(1);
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

    it('offers Edit and Delete on a personal record, and nothing else', async () => {
      await render();
      await openTab(1);
      await click(rows()[0]);
      const names = Array.from(detail()!.querySelectorAll('button')).map(
        (button) => button.dataset['test'],
      );
      expect(names).toEqual(['edit', 'delete']);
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
        ['support', '2', 'Refund', 'Refund acme'],
        ['library.filter.noScope', '1', 'Notes'],
      ]);

      await choose('grouping', 'library.filter.metadata');
      expect(groups()).toEqual([
        ['customer: acme', '1', 'Refund acme'],
        ['customer: acme › case: 42', '1', 'Refund case'],
        ['library.filter.noMetadata', '2', 'Notes', 'Refund'],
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
      expect(filterNames()).toEqual(['scope', 'metadata', 'grouping']);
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

  it('shows a created record first, and clears what would hide it', async () => {
    api.listMemories.and.resolveTo([
      makeMemory(),
      makeMemory({
        id: 'scoped',
        text: 'Short too',
        scope: { scope_id: 'support', metadata: [] },
      }),
    ]);
    api.create.and.resolveTo(makeMemory({ id: 'new', text: 'Created' }) as never);
    await render();
    await openTab(1);
    await search('short');
    await choose('grouping', 'library.filter.metadata');
    await choose('scope', 'support');
    expect(titles()).toEqual(['Short too']);
    await click(control('create'));
    await type(field('text'), 'Created');
    await click(control('save'));
    // The select takes its new value one turn later.
    await settle();

    expect(field('text')).toBeNull();
    expect(groups()).toEqual([
      ['library.filter.noMetadata', '3', 'Created', 'Prefers short answers', 'Short too'],
    ]);
    expect(chosen('scope')).toBe('library.filter.all');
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

  it('offers the way back to a collapsed rail, and only then', async () => {
    await render();
    expect(host().querySelector('app-icon-button')).toBeNull();

    isRailCollapsed$.next(true);
    await settle();
    await click(host().querySelector<HTMLElement>('app-icon-button button')!);
    expect(toggleRail).toHaveBeenCalledTimes(1);
  });
});
