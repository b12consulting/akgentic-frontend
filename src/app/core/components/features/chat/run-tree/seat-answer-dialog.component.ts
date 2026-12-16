import { DatePipe } from '@angular/common';
import { Component, computed, ElementRef, inject, signal, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { TextareaModule } from 'primeng/textarea';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { map } from 'rxjs';

import { ContextService } from '../../../../platform/context/context.service';
import { ApiService } from '../../../../platform/http/api.service';
import { CategoryService } from '../../../../services/category.service';
import { agentColours, NO_AGENT_COLOURS } from '../../../../services/process/selectors/agent-colour';
import { GraphDataService } from '../../../../services/process/selectors/graph.selector';
import {
  EMPTY_RUN_GRAPH,
  RunGraphService,
  SeatEntry,
  seatThread,
} from '../../../../services/process/selectors/run-graph.selector';
import { SelectionService } from '../../../../services/process/ui-state/selection.service';
import { actorInitial } from '../../../../shared/util/util';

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

  private readonly categories = inject(CategoryService);

  /** The asker's mark: the transcript's initial, in the agent's own colour. */
  readonly initial = actorInitial;
  readonly colours = toSignal(
    inject(GraphDataService).nodes$.pipe(
      map((nodes) => agentColours(nodes, this.categories.COLORS)),
    ),
    { initialValue: NO_AGENT_COLOURS },
  );

  readonly seat = toSignal(this.selection.seat$, { initialValue: null });
  readonly hideAnswered = signal(true);
  private readonly thread = computed(() => {
    const seat = this.seat();
    return seat === null ? [] : seatThread(this.graph(), seat.agent_id);
  });
  readonly entries = computed(() =>
    this.hideAnswered() ? this.thread().filter((e) => e.status === 'waiting') : this.thread(),
  );
  readonly hiddenCount = computed(() => this.thread().length - this.entries().length);
  /** The question picked with Answer in the run tree; none from the card or the graph. */
  readonly focused = computed(() => this.seat()?.question);
  private readonly draftAreas = viewChildren('draft', { read: ElementRef });

  /** Once the dialog is up, the focused question's text box takes the cursor. */
  focusAnswer(): void {
    const area = this.draftAreas().find((a) => a.nativeElement.closest('.seat-focused'));
    area?.nativeElement.focus();
  }

  /** Drafts keyed by `messageId`. */
  drafts: Record<string, string> = {};
  /** Ids in flight or posted: the text box and Send stay disabled until the answer lands. */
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
    this.hideAnswered.set(true);
    this.selection.closeSeat();
  }
}
