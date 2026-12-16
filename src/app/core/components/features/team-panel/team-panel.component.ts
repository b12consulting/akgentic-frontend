import { AsyncPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  inject,
  Output,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import {
  combineLatest,
  distinctUntilChanged,
  map,
  Observable,
  shareReplay,
} from 'rxjs';

import { GraphDataService } from '../../../services/process/selectors/graph.selector';
import {
  RunGraphService,
  waitingSeatRuns,
} from '../../../services/process/selectors/run-graph.selector';
import {
  buildInspectorTeam,
  inspectorTeamsEqual,
  InspectorTeamView,
  waitingBySeat,
} from '../../../services/console/inspector/team-panel/team-members.selector';
import { EmptyStateComponent } from '../../primitives/empty-state/empty-state.component';
import { MemberCardComponent } from './member-card/member-card.component';
import { ToolChipsComponent } from './member-card/tool-chips.component';
import { TokenUsagePanelComponent } from './token-usage/token-usage-panel.component';
import { TaskBoardComponent } from './task-board/task-board.component';
import { CategoryService } from '../../../services/category.service';
import { agentColours } from '../../../services/process/selectors/agent-colour';

/**
 * The inspector's Team panel: who is on this team, what it can use, what it has
 * spent.
 *
 * BARE `inject(GraphDataService)`. The service is component-scoped on
 * `ProcessComponent` — that scoping is the only thing stopping one team's graph
 * leaking into the next one after a switch — so re-providing it here would give
 * this panel a second, permanently empty instance.
 *
 * The whole view is derived in ONE pass (`buildInspectorTeam`) so the human
 * card, the member list and the tool chips cannot disagree about who is on the
 * team. `nodes$` re-emits on every message frame and the derivation returns a
 * fresh object each time, so a STRUCTURAL comparator is what actually stops an
 * OnPush repaint per frame; a reference one would never suppress anything.
 *
 * `nodes$` is the right source rather than `AgentsByIdService`: it has stopped
 * agents SPLICED OUT (`applyStopMessage`), which is exactly the question this
 * panel answers. `agentsById$` deliberately keeps stopped agents resolvable so
 * old messages still render a name — that is a historical lookup, not a roster.
 *
 * A HUMAN SEAT's waiting questions come from the run graph: `waitingSeatRuns`,
 * counted per seat, the same list the Team tab's badge counts. A seat card
 * reports its id like any other; the host opens the seat's questions.
 * `RunGraphService` is BARE-injected for the same reason `GraphDataService` is:
 * it is process-scoped, and a re-provided one would be permanently empty.
 */
@Component({
  selector: 'app-team-panel',
  standalone: true,
  imports: [
    AsyncPipe,
    TranslatePipe,
    EmptyStateComponent,
    MemberCardComponent,
    ToolChipsComponent,
    TaskBoardComponent,
    TokenUsagePanelComponent,
  ],
  templateUrl: './team-panel.component.html',
  styleUrl: './team-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamPanelComponent {
  private readonly graph = inject(GraphDataService);
  private readonly runGraph = inject(RunGraphService);

  /**
   * A member card was activated, by agent_id.
   *
   * Emitted rather than acted on: what "select a member" means — open the
   * Member tab, focus the member's chat — belongs to whatever mounts the
   * inspector, and this panel has no business knowing which tab strip it is
   * sitting in.
   */
  @Output() memberSelected = new EventEmitter<string>();

  /** The resolved categorical ramp, memoised in the service. `getComputedStyle`
   *  is a layout flush, so it is read per roster emission rather than per row. */
  private readonly categoryService = inject(CategoryService);

  /**
   * ONE COLOUR PER AGENT, from the SAME function the transcript and the
   * hierarchy graph call — see `agent-colour.ts`.
   *
   * Built over the WHOLE node list, before `buildInspectorTeam` partitions it.
   * The lookup applies its own exclusions, and handing it the already-narrowed
   * agent list would make this panel's stop assignment depend on a partition no
   * other surface performs — the two would agree until the day one of them
   * changed, which is the failure this shared function exists to prevent.
   */
  readonly view$: Observable<InspectorTeamView> = combineLatest([
    this.graph.nodes$,
    this.runGraph.graph$,
  ]).pipe(
    map(([nodes, runGraph]) =>
      buildInspectorTeam(
        nodes,
        agentColours(nodes, this.categoryService.COLORS),
        waitingBySeat(waitingSeatRuns(runGraph)),
      ),
    ),
    distinctUntilChanged(inspectorTeamsEqual),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
}
