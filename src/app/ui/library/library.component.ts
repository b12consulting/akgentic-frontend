import { AsyncPipe } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { ConfirmationService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { DialogModule } from 'primeng/dialog';
import { TabsModule } from 'primeng/tabs';
import { map } from 'rxjs';

import { EmptyStateComponent } from '../../core/components/primitives/empty-state/empty-state.component';
import { IconButtonComponent } from '../../core/components/primitives/icon-button/icon-button.component';
import { SearchBoxComponent } from '../../core/components/primitives/search-box/search-box.component';
import { AuthService } from '../../core/platform/auth/auth.service';
import { NOTIFICATION_PORT } from '../../core/platform/notification/notification.port';
import {
  LibraryKind,
  LibraryRecords,
  MemoryRecord,
  SHARED_OWNER,
  SkillSummary,
} from '../../core/protocol/library.interface';
import {
  filterRecords,
  groupRecords,
  LibraryChoice,
  LibraryFilters,
  LibraryGrouping,
  metadataChoices,
  NO_FILTERS,
  ownerChoices,
  scopeChoices,
  tagChoices,
} from '../../core/services/library/library-filters';
import { searchMemories, searchSkills } from '../../core/services/library/library-search';
import { newerShared } from '../../core/services/library/library-shared';
import {
  LibraryList,
  LibraryService,
  OpenedRecord,
} from '../../core/services/library/library.service';
import { ViewService } from '../console/view.service';
import { LibraryDifferenceComponent } from './library-difference.component';
import { Failure, failureOf, isUnauthorized } from './library-failure';
import { LibraryFilterComponent, LibraryFilterOption } from './library-filter.component';
import { LibraryFormTarget, LibraryRecordFormComponent } from './library-record-form.component';
import { LibraryRecordMetaComponent } from './library-record-meta.component';
import { LibraryTransferComponent } from './library-transfer.component';
import { LibraryVersionsComponent } from './library-versions.component';

/** One record of either kind, as the list draws it. */
interface LibraryRow {
  readonly record: SkillSummary | MemoryRecord;
  readonly title: string;
  readonly detail: string | null;
  /** A personal skill whose shared one changed since. */
  readonly outdated: boolean;
  readonly open: () => void;
}

interface LibraryRowGroup {
  /** Empty for the records without the condition. */
  readonly label: string;
  readonly rows: readonly LibraryRow[];
}

interface LibraryTab {
  readonly kind: LibraryKind;
  readonly labelKey: string;
  readonly emptyKey: string;
  readonly state: 'loading' | 'error' | 'empty' | 'no-match' | 'rows';
  readonly groups: readonly LibraryRowGroup[];
  readonly retry: () => void;
}

/** "Nothing here" and "nothing matches" are different answers. */
function tabState(list: LibraryList<unknown>, groups: readonly unknown[]): LibraryTab['state'] {
  if (list.status !== 'ready') return list.status;
  if (list.records.length === 0) return 'empty';
  return groups.length === 0 ? 'no-match' : 'rows';
}

/**
 * The library page: the skills and memories agents load for the user, who can
 * create, edit, restore, import and delete their own. Only an administrator writes a shared
 * skill, which hides the controls here and is enforced by the server.
 *
 * The text comes from agents, so it is interpolated, and a skill's
 * content goes through `<markdown>`, which sanitises it.
 */
@Component({
  selector: 'app-library',
  imports: [
    AsyncPipe,
    ButtonModule,
    ConfirmDialogModule,
    DialogModule,
    EmptyStateComponent,
    IconButtonComponent,
    LibraryDifferenceComponent,
    LibraryFilterComponent,
    LibraryRecordFormComponent,
    LibraryRecordMetaComponent,
    LibraryTransferComponent,
    LibraryVersionsComponent,
    MarkdownModule,
    SearchBoxComponent,
    TabsModule,
    TranslatePipe,
  ],
  templateUrl: './library.component.html',
  styleUrl: './library.component.scss',
  providers: [ConfirmationService],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryComponent implements OnInit {
  readonly library = inject(LibraryService);
  readonly viewService: ViewService = inject(ViewService);

  private readonly auth = inject(AuthService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly notifications = inject(NOTIFICATION_PORT);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly page = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly languageChange = toSignal(this.translate.onLangChange);

  readonly currentUserId = toSignal(
    this.auth.currentUser$.pipe(map((user): string | null => user?.user_id ?? null)),
    { initialValue: null },
  );
  /** Followed, not read once: `/auth/me` can answer after the first render. */
  readonly isAdmin = toSignal(
    this.auth.currentUser$.pipe(
      map((user: { roles?: string[] } | null) => user?.roles?.includes('admin') === true),
    ),
    { initialValue: false },
  );

  /** The type is the one `p-tabs` emits. */
  readonly activeTab = signal<string | number | undefined>('skills');
  readonly query = signal('');
  readonly filters = signal(NO_FILTERS);
  readonly grouping = signal<LibraryGrouping>('scope');
  /** What the form is open on, if it is. */
  readonly form = signal<LibraryFormTarget | null>(null);
  /** Its own signal, so that `view` ignores a new version of the same record. */
  private readonly openedId = computed(() => this.library.opened()?.record.id);
  /** What the detail shows of its record. Another record starts at its text. */
  readonly view = linkedSignal<string | undefined, 'text' | 'versions' | 'difference'>({
    source: this.openedId,
    computation: () => 'text',
  });

  /** The shared skill that changed since the open one, if any. */
  readonly newerShared = computed(() => {
    const opened = this.library.opened();
    return opened?.kind === 'skills'
      ? newerShared(opened.record, this.library.skills().records)
      : null;
  });

  private readonly detailTitle = viewChild<ElementRef<HTMLElement>>('detailTitle');
  private readonly deletedTitle = viewChild<ElementRef<HTMLElement>>('deletedTitle');

  /** A restore, a final deletion or a return is in flight. */
  private busy = false;

  readonly tabs = computed<readonly LibraryTab[]>(() => [this.skillsTab(), this.memoriesTab()]);

  readonly isFiltered = computed(() =>
    Object.values(this.filters()).some((value) => value !== null),
  );

  /** The choices count every record of the open tab, whatever the search. */
  private readonly openRecords = computed<readonly (SkillSummary | MemoryRecord)[]>(() =>
    this.activeTab() === 'memories'
      ? this.library.memories().records
      : this.library.skills().records,
  );

  readonly ownerOptions = computed(() => {
    const labels = {
      personal: this.text('library.personal'),
      shared: this.text('library.shared'),
    };
    return ownerChoices(this.openRecords()).map((choice) => ({
      ...choice,
      label: choice.value ? labels[choice.value] : this.text('library.filter.everyone'),
    }));
  });

  readonly scopeOptions = computed(() =>
    this.named(
      scopeChoices(this.openRecords(), this.filters().scopeId),
      this.text('library.filter.noScope'),
    ),
  );

  readonly metadataOptions = computed(() =>
    this.named(
      metadataChoices(this.openRecords(), this.filters().metadata),
      this.text('library.filter.noMetadata'),
    ),
  );

  /** Of the memories only: a skill has no tag. */
  readonly tagOptions = computed(() =>
    this.named(
      tagChoices(this.library.memories().records, this.filters().tag),
      this.text('library.filter.noTag'),
    ),
  );

  readonly groupingOptions = computed<LibraryFilterOption<LibraryGrouping>[]>(() => [
    { value: 'scope', label: this.text('library.scope') },
    { value: 'metadata', label: this.text('library.filter.metadata') },
    { value: 'none', label: this.text('library.filter.noGroup') },
  ]);

  ngOnInit(): void {
    this.library.load();
  }

  onDetailVisibleChange(visible: boolean): void {
    if (!visible) {
      this.library.close();
    }
  }

  openTab(tab: string | number | undefined): void {
    this.activeTab.set(tab);
    this.clearFilters();
  }

  setFilter(change: Partial<LibraryFilters>): void {
    this.filters.update((filters) => ({ ...filters, ...change }));
  }

  clearFilters(): void {
    this.filters.set(NO_FILTERS);
  }

  create(): void {
    const kind = this.activeTab() === 'memories' ? 'memories' : 'skills';
    this.form.set({ kind, record: null });
  }

  canWrite(opened: OpenedRecord): boolean {
    return opened.record.owner !== SHARED_OWNER || this.isAdmin();
  }

  /** The detail closes first, so the form is never stacked on it. */
  edit(opened: OpenedRecord): void {
    this.library.close();
    this.form.set(
      opened.kind === 'skills'
        ? { kind: opened.kind, record: { ...opened.record, content: opened.content } }
        : { kind: opened.kind, record: opened.record },
    );
  }

  /** A new record is shown, whatever hid it. An edit leaves the view as it was. */
  onSaved(target: LibraryFormTarget): void {
    if (!target.record) {
      this.showAll();
    }
    this.form.set(null);
  }

  toggleView(view: 'versions' | 'difference'): void {
    this.view.update((current) => (current === view ? 'text' : view));
  }

  restoreVersion({ kind, record }: OpenedRecord, version: number): Promise<void> {
    return this.once(async () => {
      const restored = await this.restore(kind, record, version);
      // The user may have opened another record meanwhile.
      if (restored && this.openedId() === record.id) {
        this.view.set('text');
      }
      this.recoverFocus('detail');
    });
  }

  /** The last version of a deleted memory is its text, marked as deleted. */
  restoreDeleted(memory: MemoryRecord): Promise<void> {
    return this.once(async () => {
      if (await this.restore('memories', memory, memory.version)) {
        this.showAll();
      }
      this.recoverFocus('deleted');
    });
  }

  confirmDelete({ kind, record }: OpenedRecord): void {
    this.confirm(
      record.owner === SHARED_OWNER
        ? this.translate.instant('library.delete.sharedMessage')
        : this.translate.instant('library.delete.message'),
      this.translate.instant('common.delete'),
      () => {
        this.library.close();
        void this.library.remove(kind, record.id);
        this.recoverFocus('detail');
      },
    );
  }

  confirmDeleteForGood(memory: MemoryRecord): void {
    this.confirm(
      this.translate.instant('library.delete.message'),
      this.translate.instant('common.delete'),
      () =>
        void this.once(async () => {
          await this.library.remove('memories', memory.id);
          this.recoverFocus('deleted');
        }),
    );
  }

  confirmReturn(record: SkillSummary, shared: SkillSummary): void {
    this.confirm(
      this.translate.instant('library.outdated.returnMessage'),
      this.translate.instant('library.outdated.return'),
      () => void this.once(() => this.returnToShared(record, shared)),
    );
  }

  /**
   * The shared skill is read before anything is deleted: if it is gone, or now has
   * another name or other conditions, the personal version is the only copy left.
   */
  private async returnToShared(record: SkillSummary, shared: SkillSummary): Promise<void> {
    let current: SkillSummary | null;
    try {
      current = await this.library.reload('skills', shared.id);
    } catch (err) {
      if (!isUnauthorized(err)) this.tell({ key: 'library.outdated.unreadable' });
      return;
    }
    if (!current || !newerShared(record, [current])) {
      this.tell({ key: 'library.outdated.gone' });
      return;
    }
    // In one turn, so that the dialog stays. The user may have opened something else.
    if (
      (await this.library.remove('skills', record.id)) &&
      !this.library.opened() &&
      !this.form()
    ) {
      void this.library.openSkill(current);
      this.recoverFocus('detail');
    }
  }

  /** Whether the version is restored. If not, the user is told why. */
  private async restore<K extends LibraryKind>(
    kind: K,
    record: Pick<LibraryRecords[K], 'id' | 'version'>,
    version: number,
  ): Promise<boolean> {
    try {
      await this.library.restore(kind, record, version);
      return true;
    } catch (err) {
      if (!isUnauthorized(err)) this.tell(failureOf(err, 'library.restoreFailed'));
      return false;
    }
  }

  private tell(failure: Failure): void {
    this.notifications.notify({
      severity: 'error',
      summary: 'key' in failure ? this.translate.instant(failure.key) : failure.text,
    });
  }

  /** Ignores a second click. A button disabled meanwhile would lose the focus. */
  private async once(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await action();
    } finally {
      this.busy = false;
    }
  }

  /** Asks before a final deletion, then gives the focus back to the button used. */
  private confirm(message: string, acceptLabel: string, accept: () => void): void {
    if (this.busy) return;
    const opener = document.activeElement as HTMLElement | null;
    this.confirmation.confirm({
      header: this.translate.instant('library.delete.title'),
      // Written as HTML: never a text of the record.
      message,
      acceptLabel,
      acceptButtonProps: { severity: 'danger' },
      rejectLabel: this.translate.instant('common.cancel'),
      rejectButtonProps: { severity: 'secondary' },
      defaultFocus: 'reject',
      accept: () => {
        opener?.focus();
        accept();
      },
      reject: () => opener?.focus(),
    });
  }

  /**
   * When the control in use went away with the focus: to the title of its place,
   * or to the open tab if that is gone too.
   */
  recoverFocus(from: 'detail' | 'deleted'): void {
    // The user may have left the page meanwhile.
    if (this.destroyRef.destroyed) return;
    afterNextRender(
      () => {
        if (document.activeElement !== document.body) return;
        // A closing dialog is still in the page: only the state tells.
        const detail = this.library.opened() ? this.detailTitle() : undefined;
        const title = from === 'detail' ? detail : this.deletedTitle();
        const tab = this.page.nativeElement.querySelector<HTMLElement>(
          '.p-tab[data-p-active="true"]',
        );
        (title?.nativeElement ?? tab)?.focus();
      },
      { injector: this.injector },
    );
  }

  showAll(): void {
    this.query.set('');
    this.clearFilters();
  }

  /** Read in a `computed`, it follows the language, which the rail can change. */
  private text(key: string): string {
    this.languageChange();
    return this.translate.instant(key);
  }

  /** Name the two choices that are not a value of a record. */
  private named<V>(choices: LibraryChoice<V>[], none: string): LibraryFilterOption<V>[] {
    const all = this.text('library.filter.all');
    return choices.map((choice) => ({
      ...choice,
      label: choice.label || (choice.value === null ? all : none),
    }));
  }

  private groups<T extends SkillSummary | MemoryRecord>(
    found: readonly T[],
    toRow: (record: T) => LibraryRow,
  ): readonly LibraryRowGroup[] {
    return groupRecords(filterRecords(found, this.filters()), this.grouping()).map(
      ({ label, records }) => ({ label, rows: records.map(toRow) }),
    );
  }

  private skillsTab(): LibraryTab {
    const list = this.library.skills();
    const groups = this.groups(searchSkills(list.records, this.query()), (record) => ({
      record,
      title: record.name,
      detail: record.description,
      outdated: newerShared(record, list.records) !== null,
      open: () => void this.library.openSkill(record),
    }));
    return {
      kind: 'skills',
      labelKey: 'library.skills',
      emptyKey: 'library.emptySkills',
      state: tabState(list, groups),
      groups,
      retry: () => void this.library.loadSkills(),
    };
  }

  private memoriesTab(): LibraryTab {
    const list = this.library.memories();
    const groups = this.groups(searchMemories(list.records, this.query()), (record) => ({
      record,
      title: record.text,
      detail: record.tag,
      outdated: false,
      open: () => this.library.openMemory(record),
    }));
    return {
      kind: 'memories',
      labelKey: 'library.memories',
      emptyKey: 'library.emptyMemories',
      state: tabState(list, groups),
      groups,
      retry: () => void this.library.loadMemories(),
    };
  }
}
