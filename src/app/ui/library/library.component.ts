import { AsyncPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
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
import {
  LibraryKind,
  MemoryRecord,
  SHARED_OWNER,
  SkillSummary,
} from '../../core/protocol/library.interface';
import { searchMemories, searchSkills } from '../../core/services/library/library-search';
import {
  LibraryList,
  LibraryService,
  OpenedRecord,
} from '../../core/services/library/library.service';
import { ViewService } from '../console/view.service';
import { LibraryFormTarget, LibraryRecordFormComponent } from './library-record-form.component';
import { LibraryRecordMetaComponent } from './library-record-meta.component';

/** One record of either kind, as the list draws it. */
interface LibraryRow {
  readonly record: SkillSummary | MemoryRecord;
  readonly title: string;
  readonly detail: string | null;
  readonly open: () => void;
}

interface LibraryTab {
  readonly kind: LibraryKind;
  readonly labelKey: string;
  readonly emptyKey: string;
  readonly state: 'loading' | 'error' | 'empty' | 'no-match' | 'rows';
  readonly rows: readonly LibraryRow[];
  readonly retry: () => void;
}

/** "Nothing here" and "nothing matches your search" are different answers. */
function tabState(list: LibraryList<unknown>, rows: readonly unknown[]): LibraryTab['state'] {
  if (list.status !== 'ready') return list.status;
  if (list.records.length === 0) return 'empty';
  return rows.length === 0 ? 'no-match' : 'rows';
}

/**
 * The library page: the skills and memories agents load for the user, who can
 * create, edit and delete their own. Only an administrator writes a shared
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
    LibraryRecordFormComponent,
    LibraryRecordMetaComponent,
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
  private readonly translate = inject(TranslateService);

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
  /** What the form is open on, if it is. */
  readonly form = signal<LibraryFormTarget | null>(null);

  readonly tabs = computed<readonly LibraryTab[]>(() => [this.skillsTab(), this.memoriesTab()]);

  ngOnInit(): void {
    this.library.load();
  }

  onDetailVisibleChange(visible: boolean): void {
    if (!visible) {
      this.library.close();
    }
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

  onSaved(target: LibraryFormTarget): void {
    if (!target.record) {
      this.query.set('');
    }
    this.form.set(null);
  }

  confirmDelete({ kind, record }: OpenedRecord): void {
    this.confirmation.confirm({
      header: this.translate.instant('library.delete.title'),
      // Written as HTML: never a text of the record.
      message:
        record.owner === SHARED_OWNER
          ? this.translate.instant('library.delete.sharedMessage')
          : this.translate.instant('library.delete.message'),
      acceptLabel: this.translate.instant('common.delete'),
      acceptButtonProps: { severity: 'danger' },
      rejectLabel: this.translate.instant('common.cancel'),
      rejectButtonProps: { severity: 'secondary' },
      defaultFocus: 'reject',
      accept: () => {
        this.library.close();
        void this.library.remove(kind, record.id);
      },
    });
  }

  private skillsTab(): LibraryTab {
    const list = this.library.skills();
    const rows = searchSkills(list.records, this.query()).map((record) => ({
      record,
      title: record.name,
      detail: record.description,
      open: () => void this.library.openSkill(record),
    }));
    return {
      kind: 'skills',
      labelKey: 'library.skills',
      emptyKey: 'library.emptySkills',
      state: tabState(list, rows),
      rows,
      retry: () => void this.library.loadSkills(),
    };
  }

  private memoriesTab(): LibraryTab {
    const list = this.library.memories();
    const rows = searchMemories(list.records, this.query()).map((record) => ({
      record,
      title: record.text,
      detail: record.tag,
      open: () => this.library.openMemory(record),
    }));
    return {
      kind: 'memories',
      labelKey: 'library.memories',
      emptyKey: 'library.emptyMemories',
      state: tabState(list, rows),
      rows,
      retry: () => void this.library.loadMemories(),
    };
  }
}
