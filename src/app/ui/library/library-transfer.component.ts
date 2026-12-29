import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';

import { HttpError } from '../../core/platform/http/fetch.service';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import {
  NOTIFICATION_PORT,
  NotificationLevel,
} from '../../core/platform/notification/notification.port';
import { SkillImportResult } from '../../core/protocol/library.interface';
import { LibraryService } from '../../core/services/library/library.service';
import { Failure, failureOf, isUnauthorized } from './library-failure';

/** Fixed: another origin cannot read the name the server gives. */
const FILE_NAME = 'skills.json';

function save(file: Blob): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = FILE_NAME;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href));
}

/**
 * Moves skills from one server to another, as a file the page never reads.
 *
 * The import dialog stays open until the user has seen the result, or why there
 * is none.
 */
@Component({
  selector: 'app-library-transfer',
  imports: [ButtonModule, DialogModule, TranslatePipe],
  templateUrl: './library-transfer.component.html',
  styleUrl: './library-transfer.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryTransferComponent {
  private readonly api = inject(LibraryApiService);
  private readonly library = inject(LibraryService);
  private readonly notifications = inject(NOTIFICATION_PORT);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  readonly isAdmin = input.required<boolean>();

  /** At least one skill was imported. */
  readonly imported = output<void>();

  readonly importing = signal(false);
  readonly file = signal<File | null>(null);
  readonly share = signal(false);
  /** A request is in flight. */
  readonly busy = signal(false);
  readonly failure = signal<Failure | null>(null);
  readonly result = signal<SkillImportResult | null>(null);

  readonly isEmpty = computed(() => this.file()?.size === 0);

  private readonly importButton =
    viewChild.required<ElementRef<HTMLButtonElement>>('importButton');
  private readonly summary = viewChild<ElementRef<HTMLElement>>('summary');

  async exportSkills(): Promise<void> {
    if (this.library.exporting) return;
    this.library.exporting = true;
    try {
      const file = await this.api.exportSkills();
      if (!file?.size) {
        this.notify('error', 'library.export.failed');
        return;
      }
      save(file);
      if (this.library.skills().records.some(({ scope }) => scope.metadata.length > 0)) {
        this.notify('info', 'library.export.incomplete');
      }
    } catch (err) {
      if (isUnauthorized(err)) return;
      const forbidden = err instanceof HttpError && err.status === 403;
      this.notify('error', forbidden ? 'library.form.forbidden' : 'library.export.failed');
    } finally {
      this.library.exporting = false;
    }
  }

  open(): void {
    this.choose(null);
    this.share.set(false);
    this.result.set(null);
    this.importing.set(true);
  }

  close(): void {
    this.importing.set(false);
    this.importButton().nativeElement.focus();
  }

  choose(file: File | null): void {
    this.file.set(file);
    this.failure.set(null);
  }

  async importSkills(): Promise<void> {
    const file = this.file();
    // The button stays enabled during a request, or it would lose the focus.
    if (this.busy() || !file?.size) return;
    this.busy.set(true);
    this.failure.set(null);
    try {
      const result = await this.library.importSkills(file, this.share());
      // The user may have left the page meanwhile.
      if (this.destroyRef.destroyed) return;
      this.result.set(result);
      afterNextRender(() => this.summary()?.nativeElement.focus(), { injector: this.injector });
      if (result.imported.length > 0) {
        this.imported.emit();
      }
    } catch (err) {
      const otherwise = 'library.import.failed';
      // `failureOf` words these two for one record.
      const general = err instanceof HttpError && [404, 409].includes(err.status);
      this.failure.set(general ? { key: otherwise } : failureOf(err, otherwise));
    } finally {
      this.busy.set(false);
    }
  }

  private notify(severity: NotificationLevel, key: string): void {
    this.notifications.notify({ severity, summary: this.translate.instant(key) });
  }
}
