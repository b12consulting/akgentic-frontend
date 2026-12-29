import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideMarkdown } from 'ngx-markdown';
import { BehaviorSubject } from 'rxjs';

import { provideTranslateTesting } from '../../../testing/i18n-testing';
import { makeMemory, makeSkill } from '../../../testing/library-builders';
import { providePrimeNGTesting } from '../../../testing/primeng-testing';
import { AuthService } from '../../core/platform/auth/auth.service';
import { HttpError } from '../../core/platform/http/fetch.service';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { SHARED_OWNER, SkillRecord } from '../../core/protocol/library.interface';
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

  it('shows a created record first, and clears the search that would hide it', async () => {
    api.create.and.resolveTo(makeMemory({ id: 'new', text: 'Created' }) as never);
    await render();
    await openTab(1);
    await search('short');
    await click(control('create'));
    await type(field('text'), 'Created');
    await click(control('save'));

    expect(field('text')).toBeNull();
    expect(rows().map((row) => row.querySelector('.library__row-title')?.textContent)).toEqual([
      'Created',
      'Prefers short answers',
    ]);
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
