import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

import {
  MemoryRecord,
  SHARED_OWNER,
  SkillSummary,
} from '../../core/protocol/library.interface';

/**
 * What a skill and a memory have in common: whose it is, where it applies, who
 * wrote it and when it last changed. Drawn on each row and in the detail.
 *
 * Only `<span>`s, because a row is a `<button>`.
 */
@Component({
  selector: 'app-library-record-meta',
  imports: [DatePipe, TranslatePipe],
  templateUrl: './library-record-meta.component.html',
  styleUrl: './library-record-meta.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryRecordMetaComponent {
  readonly record = input.required<SkillSummary | MemoryRecord>();
  readonly currentUserId = input.required<string | null>();

  readonly shared = computed(() => this.record().owner === SHARED_OWNER);

  readonly everywhere = computed(() => {
    const { scope_id, metadata } = this.record().scope;
    return scope_id === '' && metadata.length === 0;
  });

  /** Written by the current user, and not by one of their agents. */
  readonly byCurrentUser = computed(() => {
    const { agent, user_id } = this.record().author;
    return agent === null && user_id === this.currentUserId();
  });
}
