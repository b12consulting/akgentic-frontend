import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { TextareaModule } from 'primeng/textarea';
import { ToggleSwitchModule } from 'primeng/toggleswitch';

import { ContextService } from '../../../../platform/context/context.service';
import { ApiService } from '../../../../platform/http/api.service';
import {
  EMPTY_RUN_GRAPH,
  RunGraphService,
  SeatEntry,
  seatThread,
} from '../../../../services/process/selectors/run-graph.selector';
import { SelectionService } from '../../../../services/process/ui-state/selection.service';

/**
 * "Answer as @X": every question sent to the seat `SelectionService.seat$`
 * holds, oldest first, each with its answer once given and a text area while
 * it waits. ONE dialog, mounted once by `ProcessComponent`; the Team tab, the
 * Hierarchy graph and the run tree's Answer all open it through the service.
 *
 * Send posts the entry's `messageId`, the question's INNER id (ADR-037 §D4).
 * A failed answer keeps its text; nothing is shown optimistically — an entry
 * turns answered when the seat's reply lands on the log.
 */
@Component({
  selector: 'app-seat-answer-dialog',
  standalone: true,
  imports: [
    DatePipe,
    FormsModule,
    DialogModule,
    TextareaModule,
    ButtonModule,
    ToggleSwitchModule,
    MarkdownModule,
    TranslatePipe,
  ],
  templateUrl: './seat-answer-dialog.component.html',
  styleUrl: './seat-answer-dialog.component.scss',
})
export class SeatAnswerDialogComponent {
  private readonly selection = inject(SelectionService);
  private readonly api = inject(ApiService);
  private readonly context = inject(ContextService);
  private readonly graph = toSignal(inject(RunGraphService).graph$, {
    initialValue: EMPTY_RUN_GRAPH,
  });

  readonly seat = toSignal(this.selection.seat$, { initialValue: null });
  readonly hideAnswered = signal(false);
  readonly entries = computed(() => {
    const seat = this.seat();
    const all = seat === null ? [] : seatThread(this.graph(), seat.agent_id);
    return this.hideAnswered() ? all.filter((e) => e.status === 'waiting') : all;
  });

  /** Drafts keyed by `messageId`. */
  drafts: Record<string, string> = {};
  /** Ids in flight or posted: Send stays disabled until the answer lands. */
  readonly posted = new Set<string>();

  canSend(entry: SeatEntry): boolean {
    return !!this.drafts[entry.messageId]?.trim() && !this.posted.has(entry.messageId);
  }

  async send(entry: SeatEntry): Promise<void> {
    if (!this.canSend(entry)) return;
    const id = entry.messageId;
    this.posted.add(id);
    try {
      await this.api.processHumanInput(
        this.context.currentProcessId$.value,
        this.drafts[id].trim(),
        id,
      );
      this.drafts[id] = '';
    } catch (error) {
      this.posted.delete(id);
      console.error('Failed to answer the seat:', error);
    }
  }

  onVisibleChange(visible: boolean): void {
    if (visible) return;
    this.drafts = {};
    this.posted.clear();
    this.hideAnswered.set(false);
    this.selection.closeSeat();
  }
}
