import { CategoryService } from '../../category.service';
import { SentMessage } from '../../../protocol/message.types';
import {
  addr,
  HUMAN,
  HUMAN_SUPPORT,
  MANAGER,
  OPERATOR,
  processed,
  received,
  sent,
  started,
} from '../../../../../testing/run-log-builders';
import { chatFold } from './chat.selector';
import { graphFold } from './graph.selector';
import { runGraphFold, runKey, runStatus } from './run-graph.selector';
import { isEntryPointRun } from './trace-summary';

/**
 * The three folds that classify actors, side by side (Epic 66).
 *
 * Each fold takes the team's entry point as an ARGUMENT and stamps its answer
 * on what it builds. Two shapes the old name/role rules got wrong:
 *
 *  - a seat with a CUSTOM catalog role (`HumanSupport`), recognised only by
 *    `is_user_proxy` — the role rule called it an agent;
 *  - an entry point that is NOT `@Human` — the name rule called `@Human` the
 *    entry point regardless.
 *
 * Every fold is proven on both, so a fold that ignores its `entryName` (or
 * reads the role) goes red here rather than in a live team.
 */

/** A question: a `SentMessage` whose inner message the graph fold reads as one
 *  (`display_type: 'other'`). */
function question(
  id: string,
  from: Parameters<typeof sent>[1],
  to: Parameters<typeof sent>[2],
  parentId: string,
  t: number,
): SentMessage {
  const msg = sent(id, from, to, parentId, t);
  return { ...msg, message: { ...msg.message, display_type: 'other' } };
}

function nodeOf(state: ReturnType<typeof graphFold>, agentId: string) {
  const node = state.nodes.find((n) => n.name === agentId);
  if (node === undefined) throw new Error(`no node ${agentId}`);
  return node;
}

describe('a seat with a custom catalog role (HumanSupport)', () => {
  const ENTRY = '@Human';
  const ASKED = [
    started(HUMAN, 0),
    started(MANAGER, 0, HUMAN),
    started(HUMAN_SUPPORT, 0),
    sent('U1', HUMAN, MANAGER, null, 1),
    received('U1', MANAGER, 2),
    question('Q1', MANAGER, HUMAN_SUPPORT, 'U1', 3),
    received('Q1', HUMAN_SUPPORT, 4),
    processed('Q1', HUMAN_SUPPORT, 4),
  ];
  const ANSWERED = [...ASKED, sent('A1', HUMAN_SUPPORT, MANAGER, 'Q1', 5)];
  const seatRun = runKey('Q1', HUMAN_SUPPORT.agent_id);

  it('run graph: stamps the seat run a seat, waiting, then answered', () => {
    const asked = runGraphFold(ASKED, ENTRY);
    expect(asked.runs.get(seatRun)?.seat).toBeTrue();
    expect(runStatus(asked, seatRun)).toBe('waiting');
    expect(isEntryPointRun(asked.runs.get(seatRun)!)).toBeFalse();

    expect(runStatus(runGraphFold(ANSWERED, ENTRY), seatRun)).toBe('answered');
  });

  it("graph fold: stamps the seat node a user proxy, not the entry point, and records the question on the asker", () => {
    const g = graphFold(ASKED, new CategoryService(), ENTRY);
    const seat = nodeOf(g, HUMAN_SUPPORT.agent_id);
    expect(seat.isUserProxy).toBeTrue();
    expect(seat.isEntryPoint).toBeFalse();
    expect(seat.symbol).toBe('circle');
    const asker = nodeOf(g, MANAGER.agent_id);
    expect(asker.humanRequests?.map((m) => m.message.id)).toEqual(['Q1']);

    // The seat's answer clears it.
    const after = graphFold(ANSWERED, new CategoryService(), ENTRY);
    expect(nodeOf(after, MANAGER.agent_id).humanRequests).toEqual([]);
  });

  it('chat fold: classifies the question to the seat as rule 3', () => {
    const chat = chatFold(ASKED, ENTRY);
    const q = chat.messages.find((m) => m.message_id === 'Q1');
    expect(q?.rule).toBe(3);
    expect(q?.to_entry_point).toBeFalse();
  });
});

describe('an entry point that is not @Human (@Operator), beside a @Human seat', () => {
  const ENTRY = '@Operator';
  // `@Human` keeps the role fallback (no flag): it is a user proxy, and with
  // this team's entry point it is a SEAT.
  const LOG = [
    started(OPERATOR, 0),
    started(MANAGER, 0, OPERATOR),
    started(HUMAN, 0),
    sent('U1', OPERATOR, MANAGER, null, 1),
    received('U1', MANAGER, 2),
    question('Q1', MANAGER, HUMAN, 'U1', 3),
    received('Q1', HUMAN, 4),
    processed('Q1', HUMAN, 4),
    sent('R1', MANAGER, OPERATOR, 'U1', 5),
    received('R1', OPERATOR, 6),
    processed('R1', OPERATOR, 6),
  ];

  it('run graph: @Operator is the entry point, @Human a seat', () => {
    const g = runGraphFold(LOG, ENTRY);
    const entryRun = g.runs.get(runKey('R1', OPERATOR.agent_id))!;
    const seatRun = g.runs.get(runKey('Q1', HUMAN.agent_id))!;
    expect(entryRun.seat).toBeFalse();
    expect(isEntryPointRun(entryRun)).toBeTrue();
    expect(seatRun.seat).toBeTrue();
    expect(runStatus(g, seatRun.key)).toBe('waiting');

    // The `sent` steps and messages carry the same stamp.
    const steps = g.runs.get(runKey('U1', MANAGER.agent_id))!.steps;
    const toEntry = steps.flatMap((s) =>
      s.kind === 'sent' ? [[s.message_id, s.to_entry_point] as const] : [],
    );
    expect(toEntry).toEqual([
      ['Q1', false],
      ['R1', true],
    ]);
    expect(g.messages.get('U1')?.from_entry_point).toBeTrue();
    expect(g.messages.get('Q1')?.from_entry_point).toBeFalse();
  });

  it('graph fold: @Operator is stamped the entry point, @Human a seat with a question', () => {
    const g = graphFold(LOG, new CategoryService(), ENTRY);
    const operator = nodeOf(g, OPERATOR.agent_id);
    const human = nodeOf(g, HUMAN.agent_id);
    expect(operator.isUserProxy).toBeTrue();
    expect(operator.isEntryPoint).toBeTrue();
    expect(human.isUserProxy).toBeTrue();
    expect(human.isEntryPoint).toBeFalse();
    expect(nodeOf(g, MANAGER.agent_id).humanRequests?.map((m) => m.message.id)).toEqual([
      'Q1',
    ]);
  });

  it("chat fold: @Operator's turns are rules 1 and 2, a question to @Human rule 3", () => {
    const rules = chatFold(LOG, ENTRY).messages.map((m) => [m.message_id, m.rule]);
    expect(rules).toEqual([
      ['U1', 1],
      ['Q1', 3],
      ['R1', 2],
    ]);
  });
});

describe('an agent whose role is Human but whose flag says otherwise', () => {
  // `??`, not `||`: the flag is the answer when present.
  const NOT_HUMAN = addr('@Human', 'Human', 'not-human-id', false);
  const LOG = [
    started(NOT_HUMAN, 0),
    started(MANAGER, 0),
    question('Q1', MANAGER, NOT_HUMAN, 'U0', 1),
    received('Q1', NOT_HUMAN, 2),
  ];

  it('is classified as an agent by all three folds', () => {
    const g = graphFold(LOG, new CategoryService(), '@Operator');
    expect(nodeOf(g, NOT_HUMAN.agent_id).isUserProxy).toBeFalse();
    expect(nodeOf(g, MANAGER.agent_id).humanRequests).toBeUndefined();
    expect(runGraphFold(LOG, '@Operator').runs.get(runKey('Q1', NOT_HUMAN.agent_id))?.seat)
      .toBeFalse();
    expect(chatFold(LOG, '@Operator').messages[0].rule).toBe(4);
  });
});
