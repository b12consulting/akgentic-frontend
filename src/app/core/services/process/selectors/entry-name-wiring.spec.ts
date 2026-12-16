import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { CategoryService } from '../../category.service';
import { MessageLogService } from '../event/message-log.service';
import {
  HUMAN,
  MANAGER,
  OPERATOR,
  received,
  sent,
  started,
} from '../../../../../testing/run-log-builders';
import { ChatService, ChatState } from './chat.selector';
import { ENTRY_NAME } from './entry-name';
import { GraphDataService, GraphState } from './graph.selector';
import { RunGraph, RunGraphService, runKey } from './run-graph.selector';
import { RunTreeService, RunTreeState } from './run-tree-items';

/**
 * The SERVICES feed the folds the team's entry point (Epic 66).
 *
 * The pure folds are proven against a non-`@Human` entry point in
 * `human-seat-folds.spec.ts`. These prove the wiring above them: each service
 * reads `ENTRY_NAME` and re-folds when it changes. A service that hard-codes
 * the name, or folds `log$` alone, passes every spec that provides
 * `of('@Human')` — so here the stream starts at `@Human` and moves to
 * `@Operator`, as it does when the team list arrives from a server that names
 * a different entry point.
 */
describe('ENTRY_NAME reaches every classifying fold', () => {
  const LOG = [
    started(OPERATOR, 0),
    started(MANAGER, 0, OPERATOR),
    started(HUMAN, 0),
    sent('U1', OPERATOR, MANAGER, null, 1),
    received('U1', MANAGER, 2),
    sent('Q1', MANAGER, HUMAN, 'U1', 3),
    received('Q1', HUMAN, 4),
  ];

  let entryName$: BehaviorSubject<string>;

  beforeEach(() => {
    entryName$ = new BehaviorSubject('@Human');
    TestBed.configureTestingModule({
      providers: [
        { provide: ENTRY_NAME, useValue: entryName$ },
        MessageLogService,
        CategoryService,
        GraphDataService,
        ChatService,
        RunGraphService,
        RunTreeService,
      ],
    });
    TestBed.inject(MessageLogService).appendAll(LOG);
  });

  it('RunGraphService re-stamps the seat runs', () => {
    let graph: RunGraph | undefined;
    const sub = TestBed.inject(RunGraphService).graph$.subscribe((g) => (graph = g));
    const humanRun = runKey('Q1', HUMAN.agent_id);
    // Against @Human, @Human is the entry point, not a seat.
    expect(graph!.runs.get(humanRun)?.seat).toBeFalse();

    entryName$.next('@Operator');
    sub.unsubscribe();
    expect(graph!.runs.get(humanRun)?.seat).toBeTrue();
  });

  it('GraphDataService re-stamps the entry-point node', () => {
    let graph: GraphState | undefined;
    const sub = TestBed.inject(GraphDataService).graph$.subscribe((g) => (graph = g));
    const operator = () => graph!.nodes.find((n) => n.name === OPERATOR.agent_id)!;
    expect(operator().isEntryPoint).toBeFalse();

    entryName$.next('@Operator');
    sub.unsubscribe();
    expect(operator().isEntryPoint).toBeTrue();
  });

  it("ChatService re-classifies the entry point's turn", () => {
    let chat: ChatState | undefined;
    const sub = TestBed.inject(ChatService).chat$.subscribe((c) => (chat = c));
    const rule = () => chat!.messages.find((m) => m.message_id === 'U1')?.rule;
    // Against @Human, @Operator is a seat: its turn to an agent is rule 4.
    expect(rule()).toBe(4);

    entryName$.next('@Operator');
    sub.unsubscribe();
    expect(rule()).toBe(1);
  });

  it('RunTreeService emits ONE paired state per entry-name change', () => {
    // `zip` pairs `chat$` with the run graph by emission count: both must
    // re-fold on the name, once each, or the transcript pairs one name's chat
    // with the other's graph (or stalls).
    const states: RunTreeState[] = [];
    const sub = TestBed.inject(RunTreeService).state$.subscribe((s) => states.push(s));
    expect(states.length).toBe(1);

    entryName$.next('@Operator');
    sub.unsubscribe();
    expect(states.length).toBe(2);
    expect(states[1].graph.runs.get(runKey('Q1', HUMAN.agent_id))?.seat).toBeTrue();
  });
});
