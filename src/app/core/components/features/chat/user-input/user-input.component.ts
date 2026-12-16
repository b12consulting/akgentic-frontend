import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Input,
  OnInit,
  ViewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { Observable, of } from 'rxjs';

import { MessageService } from 'primeng/api';
import { SelectModule } from 'primeng/select';
import { MultiSelectModule } from 'primeng/multiselect';
import { TextareaModule } from 'primeng/textarea';
import { TranslatePipe } from '@ngx-translate/core';
import { MentionDirective, MentionModule } from 'angular-mentions';

import { TokenCountPipe } from '../../../../shared/pipes/token-count.pipe';
import { UsdCostPipe } from '../../../../shared/pipes/usd-cost.pipe';

import { makeAgentNameUserFriendly } from '../../../../shared/util/util';
import {
  commandArgsHint,
  completesAfterName,
  descriptionSummary,
  optionCompletion,
  positionalCompletion,
  resolveCommand,
  valueCompletion,
} from '../../../../shared/util/command-completion';
import { ConfigService } from '../../../../platform/config/config.service';

import { ApiService } from '../../../../platform/http/api.service';
import { FetchFailure } from '../../../../platform/http/fetch.service';
import { ChatService } from '../../../../services/process/selectors/chat.selector';
import { ContextService } from '../../../../platform/context/context.service';
import { GraphDataService } from '../../../../services/process/selectors/graph.selector';
import { IngestionService } from '../../../../services/process/event/ingestion.service';

import {
  TeamTokenTotals,
  TokenUsageSelector,
} from '../../../../services/process/selectors/token-usage.selector';

import {
  defaultRecipientName,
  isHumanNode,
} from '../../../../services/process/selectors/actor-kind';
import { CommandArg, CommandDescriptor } from '../../../../protocol/message.types';
import { NodeInterface } from '../../../../services/process/models/types';

/**
 * MATCH ANYWHERE IN THE NAME, not just at the front.
 *
 * `angular-mentions` filters with `startsWith`, which is the wrong end for
 * these two lists. A command is named for its FAMILY first — `get_graph`,
 * `search_graph`, `get_planning_task`, `search_planning` — so typing the thing
 * you are looking for (`graph`, `planning`) matches nothing, and you have to
 * already know the prefix to find the command that would have told you it. The
 * agent list has the same shape wherever a deployment prefixes its names.
 *
 * Substring, not fuzzy: a fuzzy matcher would reorder the list by score, and
 * both of these lists are deliberately ordered — the `/` list by tool family
 * (`disableSort: true` right below), the `@` list by the roster. Keeping the
 * order and narrowing it is the behaviour a reader can predict.
 *
 * Shared by both triggers so the two cannot drift into answering the same
 * keystroke differently.
 */
function matchesAnywhere(
  searchString: string,
  items: readonly { name?: string }[] = [],
): unknown[] {
  const needle = (searchString ?? '').toLowerCase();
  if (needle === '') return [...items];
  return items.filter((item) =>
    (item.name ?? '').toLowerCase().includes(needle),
  );
}

/**
 * MATCH AT THE FRONT ONLY — for the option and value lists, unlike the two
 * above.
 *
 * The option list opens on a typed SPACE, and Enter with an open, non-empty
 * list selects instead of sending. A substring match would keep the list open
 * — and Enter captured — for any first word of the free text that merely
 * contains an option's letters (`de` matches `mode`); a prefix match narrows
 * that to words that begin like an option, which is the edge the specs pin.
 * These lists are short and their names are the words the user is typing, so
 * the substring rationale above does not apply.
 */
function matchesPrefix(
  searchString: string,
  items: readonly { name?: string }[] = [],
): unknown[] {
  const needle = (searchString ?? '').toLowerCase();
  return items.filter((item) => (item.name ?? '').toLowerCase().startsWith(needle));
}

/**
 * The commands the `/` list may offer: `_`-prefixed commands (e.g.
 * `_expand_media_refs`) are internal, not user-invocable. Shared by the list
 * and by option completion, so a command that cannot be picked cannot be
 * completed either.
 */
function userCommands(descriptors: readonly CommandDescriptor[]): CommandDescriptor[] {
  return descriptors.filter((d) => !d.name.startsWith('_'));
}

/**
 * A row of the option list. `name` stays the bare option name — it is the
 * `labelKey` and the filter key — and `kind` is what tells the shared item
 * template to render it as `name=`.
 */
type OptionItem = CommandArg & { kind: 'option' };

/** A row of the value list: one of an option's `choices`. */
interface ValueItem {
  name: string;
  kind: 'value';
}

/** The part of `MentionDirective` its typings keep private: the open list. */
interface SearchListHost {
  updateSearchList(): void;
  searchList?: { items: unknown[]; activeIndex: number; readonly activeItem: unknown };
}

/**
 * What the space and `=` triggers may offer for the current text, or null for
 * each one that must stay unregistered. See `command-completion.ts`.
 */
interface Completion {
  command: string | null;
  options: CommandArg[] | null;
  value: CommandArg | null;
  positional: CommandArg | null;
}

/**
 * Story 33-3: the submit lifecycle, as ONE value. `'restarting'` and
 * `'sending'` are separate phases because the control renders them
 * differently — a single boolean cannot say which one is in progress.
 */
type SubmitPhase = 'idle' | 'restarting' | 'sending';

@Component({
  selector: 'app-user-input',
  imports: [
    CommonModule,
    FormsModule,
    TextareaModule,
    SelectModule,
    MultiSelectModule,
    MentionModule,
    TranslatePipe,
    TokenCountPipe,
    UsdCostPipe,
  ],
  templateUrl: './user-input.component.html',
  styleUrl: './user-input.component.scss',
})
export class ProcessUserInputComponent implements OnInit, AfterViewInit {
  @Input() processId!: string;

  apiService: ApiService = inject(ApiService);
  chatService: ChatService = inject(ChatService);
  contextService: ContextService = inject(ContextService);
  graphDataService: GraphDataService = inject(GraphDataService);
  ingestionService: IngestionService = inject(IngestionService);
  private config = inject(ConfigService);
  private messageService: MessageService = inject(MessageService);
  userInput: string = '';
  userInputEnterKeySubmit: boolean = this.config.userInputEnterKeySubmit;

  /**
   * The team's running token cost, for the line beside the send button.
   *
   * OPTIONAL injection, and the reason is a real seam rather than defensiveness.
   * `TokenUsageSelector` is scoped to the `process/:id` route
   * (never `providedIn: 'root'`, because a root instance would carry one team's
   * totals into the next), and in the running app this composer is always
   * mounted inside that injector. It is NOT always mounted inside it in tests:
   * `RunTreePanelComponent`'s spec builds the panel — and therefore this child —
   * in a bare TestBed, where a required injection would throw.
   *
   * Re-providing the selector here instead would compile and would be WRONG: it
   * would build a second one over a second `IngestionService` and report zeros
   * forever while the real totals climbed. Falling back to an explicit
   * all-zeros stream keeps the "no data" case exactly what the selector's own
   * contract says it is — zeros, never undefined — so the template needs no
   * null check and the line simply stays hidden.
   */
  private readonly tokenUsage = inject(TokenUsageSelector, { optional: true });
  readonly teamTotals$: Observable<TeamTokenTotals> =
    this.tokenUsage?.teamTotals$ ??
    of({ totalSent: 0, totalReceived: 0, totalCacheRead: 0, totalCacheWrite: 0, totalCostUsd: 0 });

  /**
   * Story 33-3 (revises 33-1): where this submit is. Written ONLY in
   * `sendMessage()`, and returned to `'idle'` by the single `finally` there —
   * so its lifetime is the whole submit, restore *and* dispatch, rather than
   * just the restore. It both rejects a re-entrant submit (never queues it) and
   * drives the control's transient busy state, and because those two readings
   * come from one value they cannot disagree.
   */
  phase: SubmitPhase = 'idle';
  /**
   * Submit-control accessible-name KEY while the phase is `'restarting'`.
   * It was a visible label until the control became a circular glyph; the state
   * still has to be announced, so it moved to `aria-label`/`title` rather than
   * being dropped.
   */
  readonly restoreLabelKey: string = 'chat.input.restarting';

  /**
   * The one predicate the re-entrancy guard, the send button's `[disabled]` and
   * its spinner all share. A second boolean here would reintroduce
   * exactly the "two flags that must never disagree" defect story 33-3 removes.
   */
  get busy(): boolean {
    return this.phase !== 'idle';
  }

  // Mention configuration
  mentionItems: { name: string; actorName: string; agentId: string }[] = [];

  /**
   * ADR-013: live snapshot of the graph nodes — used to derive the
   * supervisor / entry-point default target for the main chat (Task 2.1).
   */
  private nodes: NodeInterface[] = [];
  // Dropdown configuration
  dropdownAgents: { label: string; value: string }[] = [];
  selectedAgents: string[] = [];
  // "Send as" human selector state (Story 7-1)
  humanAgents: NodeInterface[] = [];
  humanAgentOptions: { label: string; value: string }[] = [];
  selectedSender: string | null = null;
  /**
   * The last built mention config, with the identity of what it was built from.
   *
   * Keyed on references rather than contents: every part of the key is either a
   * primitive or an array the producer replaces wholesale, so `===` is both
   * cheap enough for a getter read on every change-detection pass and accurate.
   * See `buildMentionConfig` for why the reference must not churn.
   */
  private mentionConfigCache: {
    key: readonly unknown[];
    value: ReturnType<ProcessUserInputComponent['buildMentionConfig']>;
  } | null = null;

  private destroyRef = inject(DestroyRef);
  private cdr = inject(ChangeDetectorRef);

  /**
   * Where the caret was at the last input, key release or click — null until
   * the user has touched the field, which reads as "at the end".
   *
   * Tracked rather than read from the DOM inside `mentionConfig`, so the getter
   * stays a pure function of component state. `keyup` and `click` matter, not
   * only `input`: change detection after an arrow key's `keydown` runs BEFORE
   * the caret moves, so without them Left-arrow then Space would open the
   * option list in the middle of the text.
   */
  caret: number | null = null;

  /** The directive behind `[mentionConfig]`, for `startSearch('=')`. */
  @ViewChild(MentionDirective) private mention?: MentionDirective;
  @ViewChild('composer') private composer?: ElementRef<HTMLTextAreaElement>;

  ngAfterViewInit(): void {
    this.keepSelectionWhileFiltering();
  }

  /**
   * KEEP A ROW SELECTED WHILE TYPING FILTERS THE LIST.
   *
   * `angular-mentions` swaps in the filtered rows without touching
   * `activeIndex`, so arrowing down to the fifth command and then typing `/sw`
   * left an index past the one remaining row: nothing highlighted, and Enter
   * handed `undefined` to the select callback. Wrapping `updateSearchList`
   * re-points the index after every filter — at the row that was selected when
   * it survived the filter, else at the first.
   *
   * `searchList` is private in the library's typings, hence the narrow cast.
   */
  private keepSelectionWhileFiltering(): void {
    const directive = this.mention as unknown as SearchListHost | undefined;
    if (!directive) return;
    const update = directive.updateSearchList.bind(directive);
    directive.updateSearchList = () => {
      const selected = directive.searchList?.activeItem;
      update();
      const list = directive.searchList;
      if (list) list.activeIndex = Math.max(0, list.items.indexOf(selected));
    };
  }

  ngOnInit() {
    // Subscribe to nodes to populate mention items and dropdown agents
    this.graphDataService.nodes$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((nodes) => {
        this.nodes = nodes;
        // Send-to / mention list: every `@` actor but the entry point, read
        // from the graph fold's stamp (never a name comparison).
        const agents = nodes.filter(
          (n) => n.actorName.startsWith('@') && !n.isEntryPoint,
        );

        this.mentionItems = agents.map((node) => ({
          name: makeAgentNameUserFriendly(node.actorName),
          actorName: node.actorName,
          agentId: node.name,
        }));

        this.dropdownAgents = agents.map((node) => ({
          label: makeAgentNameUserFriendly(node.actorName),
          value: node.actorName,
        }));

        // Remove fired agents from selection
        this.selectedAgents = this.selectedAgents.filter((a) =>
          agents.some((n) => n.actorName === a),
        );

        // "Send as" human selector (Story 7-1, revised Story 7-3): populate
        // humanAgents / humanAgentOptions from the same emission. Visibility is
        // template-driven by humanAgents.length > 1. Routing wiring is
        // Story 7-2. Story 7-3 made the entry point a first-class selectable
        // sender (ADR-007 Revision 2026-04-15, FR2 amendment). Every user-proxy
        // node, whatever its catalog role (a `HumanSupport` seat included).
        this.humanAgents = nodes.filter(isHumanNode);
        this.humanAgentOptions = this.humanAgents.map((n) => ({
          label: makeAgentNameUserFriendly(n.actorName),
          value: n.actorName,
        }));

        // NFR1 / Story 7-2: keep selectedSender coherent with the live roster.
        // Clear the selection when the chosen sender is fired, OR when the
        // non-entry-point human count drops below 2 (dropdown hidden — selection
        // would be invisible and stale).
        if (
          this.selectedSender !== null &&
          (this.humanAgents.length < 2 ||
            !this.humanAgents.some((n) => n.actorName === this.selectedSender))
        ) {
          this.selectedSender = null;
        }
      });
  }

  /**
   * Is there anyone else to send as?
   *
   * The Send-as pill is DISABLED rather than removed below this threshold. It
   * was gated out of the DOM by the same condition, which made the composer a
   * different shape on a single-human deployment than on a multi-human one —
   * the controls sat in different places for a reason the user could not see,
   * and "can I send as somebody else here?" had no answer on screen at all.
   *
   * Two, not one: the entry-point `@Human` is itself a selectable sender
   * (Story 7-3 / ADR-007 Revision 2026-04-15), so a team with one human has
   * nothing to choose BETWEEN, and a control offering a single option that is
   * already in effect is a control with no purpose.
   */
  get canChooseSender(): boolean {
    return this.humanAgents.length > 1;
  }

  /**
   * Whether the deployment shows the "Send as" pill at all. Read through the
   * service on every pass rather than copied into a field, so it is the live
   * config value. Hidden, `selectedSender` is never set and the user sends as
   * themselves.
   */
  get showSendAs(): boolean {
    return this.config.showSendAs;
  }

  /**
   * Whether the deployment shows the "Send to" pill at all. Hidden,
   * `selectedAgents` stays empty and every message takes the default route.
   */
  get showSendTo(): boolean {
    return this.config.showSendTo;
  }

  /**
   * Comma-joined friendly labels of the current dropdown selection, e.g.
   * `@AgentA, @AgentB`. Used by the Send-to echo indicator in the template.
   * Empty string when no agent is selected (broadcast case).
   */
  get selectedAgentsDisplay(): string {
    return this.selectedAgents.map(makeAgentNameUserFriendly).join(', ');
  }

  /**
   * Redundant convenience for clearing the Send-to dropdown selection.
   * The p-multiSelect's own `[showClear]` chip remains the canonical clear
   * control; this method backs the `×` button on the Send-to echo indicator.
   */
  clearSendTo(): void {
    this.selectedAgents = [];
  }

  /**
   * Story 19-1 (ADR-016 §Decision 1) — send-origin key source for the just-sent
   * signal. Wrapped as an overridable method so specs can pin a deterministic
   * value. `apiService.sendMessage*` returns no message id synchronously
   * (Open Question 1), so the panel keys the top-anchor by send time and matches
   * the first user-originated (Rule 1) message at/after this timestamp.
   */
  protected nextJustSentKey(): string {
    return String(Date.now());
  }

  /**
   * Story 33-1 (ADR-024 §2): restore-then-send. A stopped team is restarted
   * first and the typed message is sent afterwards, so a stopped team is no
   * longer a read-only dead end and the user's intent is not lost.
   *
   * Story 33-3: the whole critical section — restore AND dispatch — sits inside
   * one `try`/`finally`, so the guard's lifetime is the submit's by
   * construction. A future `await` added inside that `try` is covered without
   * anyone remembering to widen a flag.
   */
  async sendMessage() {
    // A submit already in flight: reject this one, never queue it. The
    // template's `[disabled]` covers the click affordance, but the keydown
    // handlers call this method directly, so this early return is the only
    // defence on the keyboard path (story 33-3) — do not drop it.
    if (this.busy) {
      return;
    }
    if (!this.userInput || this.userInput.trim() === '') {
      return;
    }
    // The directive ignores a key held with Ctrl/Meta, so a Ctrl+Enter send
    // leaves an open mention list behind; only the button's blur closed it.
    this.mention?.stopSearch();

    try {
      // Run state is consulted ONCE, and solely to decide whether a restore is
      // needed. It is never re-read or re-used as a gate on the dispatch below:
      // after a multi-second restore the captured value is stale by
      // construction, and the live one flips only when the cache refresh lands
      // (issue #235).
      const running = this.contextService.currentTeamRunning$.value;
      if (!running) {
        this.phase = 'restarting';
        if (!(await this.restoreBeforeSend())) {
          return;
        }
      }

      this.phase = 'sending';

      // Capture the send-origin key AFTER any restore and immediately before
      // dispatch — ADR-016 keys the top-anchor by send time, so a key taken
      // before the restore would be stale by the length of the restore. Emitted
      // only when a dispatch actually happens (never on the guards above, never
      // on the no-candidate-recipient guard inside `dispatch`).
      const justSentKey = this.nextJustSentKey();
      if (!(await this.dispatch(justSentKey))) {
        return;
      }

      this.userInput = '';
    } finally {
      // The ONE write back to idle, covering every exit path of both awaits.
      this.phase = 'idle';
    }
  }

  /**
   * Restart the team and wait for the team cache to report it running, so the
   * send that follows cannot race the backend's "team is not running"
   * rejection. Returns false when the restore failed or timed out — the caller
   * then dispatches nothing and leaves `userInput` untouched so the user can
   * retry.
   *
   * Story 33-5 (ADR-026 §3): the guard narrows on `FetchFailure`, the base type
   * whose meaning is "`FetchService` has already raised its own error toast" —
   * *having been reported*, not *being HTTP*. So an unreachable server
   * (`NetworkError`) and a 5xx (`HttpError`) are both silent here, while an rxjs
   * `TimeoutError` — the restore returned 200 but the team never came up within
   * the window, which nothing else has told the user about — still gets the
   * toast below. Narrowing on the base keeps that correct when a third failure
   * mode is added, instead of silently starting to double-toast.
   *
   * Story 33-3: this method does NO busy-state bookkeeping. It restores,
   * handles its own error, and returns a boolean. The phase belongs to the
   * submit, and a `finally` here would clear it before the dispatch is even
   * awaited — which is precisely the double-send window this story closed.
   */
  private async restoreBeforeSend(): Promise<boolean> {
    try {
      await this.contextService.restoreTeamAndAwait(this.processId);
      return true;
    } catch (err) {
      if (!(err instanceof FetchFailure)) {
        this.messageService.add({
          severity: 'error',
          summary: 'Could not restart the team',
          detail:
            'The team did not come back up in time. Your message was not sent — try again.',
        });
      }
      return false;
    }
  }

  /**
   * The four sender/recipient dispatch priorities (Story 7-2), unchanged.
   * Returns false when no candidate recipient exists (Priority 2 edge case) so
   * the caller preserves `userInput` and emits no just-sent key.
   */
  private async dispatch(justSentKey: string): Promise<boolean> {
    const hasSender = this.selectedSender !== null && this.selectedSender !== '';
    const hasRecipients = this.selectedAgents.length > 0;

    if (hasSender && hasRecipients) {
      // Priority 1: explicit sender + explicit recipients
      for (const recipient of this.selectedAgents) {
        await this.apiService.sendMessageFromTo(
          this.processId, this.selectedSender!, recipient, this.userInput,
        );
      }
      this.chatService.emitJustSent(justSentKey);
    } else if (hasSender && !hasRecipients) {
      // Priority 2: explicit sender, no recipient -> first dropdown agent
      const defaultRecipient = this.dropdownAgents[0]?.value;
      if (!defaultRecipient) {
        // AC #3: no candidate recipient exists -> do not send, preserve input
        return false;
      }
      await this.apiService.sendMessageFromTo(
        this.processId, this.selectedSender!, defaultRecipient, this.userInput,
      );
      this.chatService.emitJustSent(justSentKey);
    } else if (hasRecipients) {
      // Priority 3: default sender + explicit recipients (Story 3-1 preserved)
      for (const agentName of this.selectedAgents) {
        await this.apiService.sendMessage(this.processId, this.userInput, agentName);
      }
      this.chatService.emitJustSent(justSentKey);
    } else {
      // Priority 4: broadcast (Story 3-1 preserved)
      await this.apiService.sendMessage(this.processId, this.userInput);
      this.chatService.emitJustSent(justSentKey);
    }

    return true;
  }

  selectAgent = (item: any) => {
    return `${item.name} `;
  };

  /**
   * ADR-013 §3 — resolve the SINGLE agent the `/` command list targets in the
   * MAIN chat, by raw actor `name` (the Send-to key); `targetedAgentId()` then
   * maps that name to the agent's `agent_id` for the `store.commands` lookup:
   *   - exactly one "Send to" recipient   → that recipient;
   *   - zero recipients                   → supervisor / entry-point default;
   *   - multiple recipients (broadcast)   → null (no single target, AC-4).
   * Returns null when no single target resolves (the `/` list is then empty).
   */
  private resolveTargetedAgent(): string | null {
    if (this.selectedAgents.length > 1) return null;
    if (this.selectedAgents.length === 1) return this.selectedAgents[0];
    return this.defaultSupervisorTarget();
  }

  /**
   * ADR-013 §3 — supervisor / entry-point default for the main chat when no
   * "Send to" recipient is selected. Derived from existing graph state (no new
   * backend field): the agent whose parent is the entry-point node.
   * Falls back to the first non-human agent when the parent link is absent,
   * and to null when no candidate agent exists.
   */
  private defaultSupervisorTarget(): string | null {
    // The rule moved to `defaultRecipientName` when the transcript started
    // asking it too — the composer asks in order to ROUTE, the transcript in
    // order to decide whether a recipient is worth naming. Two copies would
    // caption ordinary turns and fall silent on deliberate ones.
    return defaultRecipientName(this.nodes);
  }

  /**
   * Epic 17 (ADR-014 §2 / ADR-013 §3) — resolve the `/` target to its immutable
   * `agent_id`. `resolveTargetedAgent()` still returns an actor `name`; this maps
   * that name → the matching graph node's `name` field (which IS the `agent_id`
   * UUID, the same value placed in `mentionItems[i].agentId`). A name that does
   * not resolve to a live node yields `null` → empty `/` list (acceptable
   * transient, same posture as the just-hired case, ADR-013 §3). Keying by
   * `agent_id` (not the friendly name) is the ADR-013 keying fix: a display-name
   * reused after a fire/re-hire can never serve the wrong agent's commands.
   */
  private targetedAgentId(): string | null {
    const target = this.resolveTargetedAgent();
    if (!target) return null;
    const node = this.nodes.find((n) => n.actorName === target);
    return node ? node.name : null;
  }

  /**
   * ADR-013 / Epic 17 (ADR-014) — the `/` mention candidate list: the resolved
   * targeted agent's command descriptors (read from `store.commands` by
   * `agent_id`), mapped to dropdown items (`name` + `description` + ordered
   * `args`). Empty when no single target resolves (none/ambiguous, AC-4) or no
   * CommandsAnnouncedEvent has arrived yet for it (AC-6).
   */
  get commandItems(): {
    name: string;
    description: string;
    args: CommandDescriptor['args'];
  }[] {
    const agentId = this.targetedAgentId();
    if (!agentId) return [];
    const descriptors = this.ingestionService.commands.snapshot(agentId) ?? [];
    return userCommands(descriptors)
      // `angular-mentions` renders a single flat list with no group headers, so
      // the best we can do is keep tool families adjacent: order by provenance
      // (`tool_card`) then command name. `userCommands` returns a fresh array,
      // so sorting in place does not mutate the stored descriptors.
      .sort(
        (a, b) =>
          a.tool_card.localeCompare(b.tool_card) || a.name.localeCompare(b.name),
      )
      .map((d) => ({
        name: d.name,
        description: d.description,
        args: d.args,
      }));
  }

  /**
   * ADR-013 §2 — multi-trigger `angular-mentions` config. The `@` entry is
   * unchanged (AC-7); the `/` entry lists the targeted agent's commands and
   * inserts `/${name} ` via `selectCommand`. `allowSpace: false` closes the
   * dropdown at the first space (after the command name) so the user types
   * args freely; `maxItems`/`dropUp` mirror the `@` list.
   */
  get mentionConfig() {
    const armed = this.slashCommandsArmed;
    const agentId = this.targetedAgentId();
    const descriptors = agentId
      ? (this.ingestionService.commands.snapshot(agentId) ?? null)
      : null;

    const completion = this.completion(descriptors);

    // The identity of everything the config is built FROM. Cheap reference
    // comparisons: `mentionItems` is replaced wholesale on a roster emission
    // and `snapshot` hands back the stored array, so neither changes without
    // the content changing. The completion parts are PRIMITIVES — the unused
    // options go in as one joined string, never as the fresh array they are
    // computed into — so typing free text after a command rebuilds nothing.
    const key: readonly unknown[] = [
      this.mentionItems,
      armed,
      agentId,
      descriptors,
      completion.options !== null,
      completion.options?.map((a) => a.name).join(' ') ?? '',
      completion.value?.name ?? null,
      completion.positional?.name ?? null,
      completion.command,
    ];
    const cached = this.mentionConfigCache;
    if (cached && cached.key.every((part, i) => part === key[i])) {
      return cached.value;
    }

    const value = this.buildMentionConfig(armed, completion);
    this.mentionConfigCache = { key, value };
    return value;
  }

  /**
   * Story 15-4 — what a typed space or `=` may complete right now, from the
   * text and the tracked caret. The known commands are the target's
   * user-invocable ones, the same set the `/` list offers.
   */
  private completion(descriptors: readonly CommandDescriptor[] | null): Completion {
    const text = this.userInput ?? '';
    const caret = this.caret ?? text.length;
    const commands = descriptors ? userCommands(descriptors) : [];
    return {
      command: resolveCommand(text, commands)?.name ?? null,
      options: optionCompletion(text, caret, commands),
      value: valueCompletion(text, caret, commands),
      positional: positionalCompletion(text, caret, commands),
    };
  }

  /**
   * A STABLE REFERENCE, and that is the whole point of the cache above it.
   *
   * `[mentionConfig]` is an Angular input, so the directive's `ngOnChanges`
   * fires whenever the object IDENTITY changes — and a getter that builds a
   * fresh object answers every change-detection pass with a new one. The
   * directive's `updateConfig` then re-runs, and `addConfig` ends with:
   *
   *     if (this.activeConfig.triggerChar == config.triggerChar) {
   *       this.activeConfig = config;
   *       this.updateSearchList();
   *     }
   *
   * — so while the dropdown is OPEN, every pass rebuilt its item list and reset
   * the list's scroll. Scrolling the dropdown is itself zone activity, so it
   * triggered the pass that undid it: the list flickered and could never reach
   * its end. `commandItems` compounded it by sorting a fresh array each call.
   *
   * Building only when an input actually changes breaks the loop, and costs
   * nothing else: the config is pure with respect to that key.
   */
  private buildMentionConfig(armed: boolean, completion: Completion) {
    // Story 15-4: the option and value lists share every setting but their
    // trigger, select and items. `allowSpace: false` closes the option list at
    // the first space of the free text; the prefix filter keeps Enter from
    // being captured by a word that merely contains an option's letters.
    const completionEntry = {
      labelKey: 'name',
      allowSpace: false,
      dropUp: true,
      maxItems: -1,
      disableSort: true,
      mentionFilter: matchesPrefix,
    };
    return {
      mentions: [
        {
          triggerChar: '@',
          labelKey: 'name',
          returnTrigger: true,
          allowSpace: true,
          mentionSelect: this.selectAgent,
          dropUp: true,
          // -1 = unlimited (the library default). A positive cap hard-truncates
          // the match list before rendering — items past the cap are absent
          // from the DOM, unreachable by scroll or arrow keys (issue #272).
          // The list itself is height-capped and scrollable (.scrollable-menu).
          maxItems: -1,
          mentionFilter: matchesAnywhere,
          items: this.mentionItems,
        },
        ...(armed
          ? [{
          triggerChar: '/',
          labelKey: 'name',
          allowSpace: false,
          mentionSelect: this.selectCommand,
          dropUp: true,
          // -1 = unlimited, same rationale as the `@` entry above (issue #272):
          // a cap of 10 made every command past the 10th unreachable.
          maxItems: -1,
          // `angular-mentions` re-sorts every list by `labelKey` (here `name`)
          // unless told not to — that would clobber the tool-family ordering
          // `commandItems` builds. Opt out so our `tool_card`-then-name order
          // survives to the dropdown.
          disableSort: true,
          mentionFilter: matchesAnywhere,
          items: this.commandItems,
        }]
          : []),
        // Withheld, not flagged: a registered trigger fires on EVERY matching
        // key, so these two exist only while `command-completion` arms them.
        // One space entry: a command's options, or else the choices of its
        // first positional argument (`/switch_model` and the agent's models).
        ...(completion.options
          ? [{
          ...completionEntry,
          triggerChar: ' ',
          mentionSelect: this.selectOption,
          items: completion.options.map((a): OptionItem => ({ ...a, kind: 'option' })),
        }]
          : completion.positional
            ? [{
            ...completionEntry,
            triggerChar: ' ',
            mentionSelect: this.selectPositional,
            items: (completion.positional.choices ?? []).map(
              (name): ValueItem => ({ name, kind: 'value' }),
            ),
          }]
            : []),
        ...(completion.value
          ? [{
          ...completionEntry,
          triggerChar: '=',
          mentionSelect: this.selectValue,
          items: (completion.value.choices ?? []).map(
            (name): ValueItem => ({ name, kind: 'value' }),
          ),
        }]
          : []),
      ],
    };
  }

  /**
   * MAY A `/` OPEN THE COMMAND LIST RIGHT NOW?
   *
   * Only as the FIRST character of the message. `angular-mentions` has no
   * notion of position — `keyHandler` opens the list on any occurrence of a
   * trigger char, with no check on what precedes it — so a URL (`http://…`) or
   * an ordinary `and/or` popped the command menu in the middle of a sentence.
   *
   * There is no config flag for this, so the entry is withheld from the config
   * instead: a trigger that is not registered cannot fire. Empty input is the
   * armed state, because that is exactly when the next character typed lands at
   * position 0.
   *
   * It STAYS armed while the command name is being typed (`/cle…`), or the list
   * would close on the first keystroke after the slash. The space test is what
   * disarms it again: once the user is into the arguments, a later `/` is part
   * of what they are writing, not a new command. `allowSpace: false` already
   * closes the open list at that point — this stops it reopening.
   *
   * The `@` trigger is deliberately NOT restricted: naming an agent
   * mid-sentence is the normal way to write one.
   */
  private get slashCommandsArmed(): boolean {
    const text = this.userInput ?? '';
    return text === '' || (text.startsWith('/') && !text.includes(' '));
  }

  /**
   * ADR-013 §2 — insert `/${name} ` (leading slash + trailing space) for the
   * chosen command so the user keeps typing arguments. Does NOT send; the
   * literal text is sent verbatim on the existing Enter path (AC-5).
   *
   * Story 15-4: for a command that takes options, or whose first positional
   * argument has choices, the space is typed by a deferred `startSearch(' ')`
   * instead, which also opens the list — a space returned here would fire no
   * keydown and open nothing.
   */
  selectCommand = (item: { name: string; args?: readonly CommandArg[] }) => {
    if (!completesAfterName(item.args)) return `/${item.name} `;
    setTimeout(() => this.openList(' '), 0);
    return `/${item.name}`;
  };

  /**
   * Story 15-4 — insert the chosen option after the space that opened the
   * list (the directive replaces from that space, so it is returned too).
   *
   * Without choices: ` name=`, and the user types the value. With choices:
   * ` name` only, and then `startSearch('=')` types the `=` and opens the value
   * list. It must be DEFERRED: called synchronously here it would run before
   * the directive's own insert and corrupt its position. The `=` entry it
   * needs is registered by `openList` itself, not by a pass it waits for.
   */
  selectOption = (item: OptionItem) => {
    if (!item.choices?.length) return ` ${item.name}=`;
    setTimeout(() => this.openList('='), 0);
    return ` ${item.name}`;
  };

  /**
   * Story 15-4 — insert `=value`, replacing from the `=` that opened the list,
   * then a deferred `startSearch(' ')` types the space and re-opens the option
   * list. Once every option is used no space entry is registered, so the space
   * is typed and nothing opens.
   */
  selectValue = (item: ValueItem) => {
    setTimeout(() => this.openList(' '), 0);
    return `=${item.name}`;
  };

  /**
   * Insert a positional choice after the space that opened the list, then type
   * the next space the same way `selectValue` does.
   */
  selectPositional = (item: ValueItem) => {
    setTimeout(() => this.openList(' '), 0);
    return ` ${item.name}`;
  };

  /**
   * Type *trigger* and open its list. `startSearch` opens a list only for a
   * trigger the directive has already registered, so change detection is run
   * first, on the inserted text. The app's `eventCoalescing` defers the pass
   * after the select's keydown to a timeout queued AFTER this one, so it cannot
   * be waited for.
   *
   * `startSearch` writes the trigger straight into the DOM and dispatches no
   * `input` event, so `ngModel` and the caret are resynced by hand — otherwise
   * the text the arming reads would lag the text on screen by one character.
   */
  private openList(trigger: ' ' | '='): void {
    if (this.destroyRef.destroyed) return;
    this.cdr.detectChanges();
    this.mention?.startSearch(trigger);
    const textarea = this.composer?.nativeElement;
    if (!textarea) return;
    this.userInput = textarea.value;
    this.trackCaret(textarea);
  }

  trackCaret(textarea: HTMLTextAreaElement): void {
    this.caret = textarea.selectionStart;
  }

  /** ADR-013 §2 — the args hint for a command row; see `commandArgsHint`. */
  commandArgsHint(args: CommandDescriptor['args']): string {
    return commandArgsHint(args);
  }

  /** The description a row shows; see `descriptionSummary`. */
  descriptionSummary(description: string | null | undefined): string {
    return descriptionSummary(description);
  }
}
