import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';

import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { MemoryRecord, SkillRecord } from '../../core/protocol/library.interface';
import { OpenedRecord } from '../../core/services/library/library.service';
import { LibraryRecordMetaComponent } from './library-record-meta.component';

/** The earlier versions of the open record, each with what a restore brings back. */
@Component({
  selector: 'app-library-versions',
  imports: [ButtonModule, LibraryRecordMetaComponent, TranslatePipe],
  templateUrl: './library-versions.component.html',
  styleUrl: './library-versions.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryVersionsComponent {
  private readonly api = inject(LibraryApiService);

  readonly opened = input.required<OpenedRecord>();
  readonly currentUserId = input.required<string | null>();

  /** The number of the version to restore. */
  readonly restored = output<number>();

  readonly versions = signal<readonly (SkillRecord | MemoryRecord)[] | 'loading' | 'error'>(
    'loading',
  );

  private readonly currentVersion = computed(() => this.opened().record.version);
  private latest: Promise<unknown> | null = null;

  constructor() {
    // The list on screen stays until the new one is there, which keeps the focus.
    effect(() => {
      this.currentVersion();
      void untracked(() => this.read());
    });
  }

  /** A late answer never replaces a newer one. */
  private async read(): Promise<void> {
    const { kind, record } = this.opened();
    const request = this.api.listVersions(kind, record.id);
    this.latest = request;
    let versions: readonly (SkillRecord | MemoryRecord)[] | 'error';
    try {
      // A deletion by an agent has the text of the version before.
      versions = (await request).filter(
        (version) => !('deleted_at' in version && version.deleted_at),
      );
    } catch {
      versions = 'error';
    }
    if (this.latest === request) this.versions.set(versions);
  }
}
