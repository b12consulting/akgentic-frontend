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
import { TranslatePipe } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { DialogModule } from 'primeng/dialog';
import { TabsModule } from 'primeng/tabs';
import { map } from 'rxjs';

import { EmptyStateComponent } from '../../core/components/primitives/empty-state/empty-state.component';
import { IconButtonComponent } from '../../core/components/primitives/icon-button/icon-button.component';
import { SearchBoxComponent } from '../../core/components/primitives/search-box/search-box.component';
import { AuthService } from '../../core/platform/auth/auth.service';
import { LibraryKind, MemoryRecord, SkillSummary } from '../../core/protocol/library.interface';
import { searchMemories, searchSkills } from '../../core/services/library/library-search';
import { LibraryList, LibraryService } from '../../core/services/library/library.service';
import { ViewService } from '../console/view.service';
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
 * The library page: the skills and memories agents load for the user.
 *
 * Read-only. The text comes from agents, so it is interpolated, and a skill's
 * content goes through `<markdown>`, which sanitises it.
 */
@Component({
  selector: 'app-library',
  imports: [
    AsyncPipe,
    DialogModule,
    EmptyStateComponent,
    IconButtonComponent,
    LibraryRecordMetaComponent,
    MarkdownModule,
    SearchBoxComponent,
    TabsModule,
    TranslatePipe,
  ],
  templateUrl: './library.component.html',
  styleUrl: './library.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryComponent implements OnInit {
  readonly library = inject(LibraryService);
  readonly viewService: ViewService = inject(ViewService);

  readonly currentUserId = toSignal(
    inject(AuthService).currentUser$.pipe(map((user): string | null => user?.user_id ?? null)),
    { initialValue: null },
  );

  /** The type is the one `p-tabs` emits. */
  readonly activeTab = signal<string | number | undefined>('skills');
  readonly query = signal('');

  readonly tabs = computed<readonly LibraryTab[]>(() => [this.skillsTab(), this.memoriesTab()]);

  ngOnInit(): void {
    this.library.load();
  }

  onDetailVisibleChange(visible: boolean): void {
    if (!visible) {
      this.library.close();
    }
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
