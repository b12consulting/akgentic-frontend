import { inject, Injectable } from '@angular/core';
import { combineLatest, map, Observable, shareReplay } from 'rxjs';

import { isHuman, isSeat } from './actor-kind';
import { buildPreview } from './chat-message.model';
import { ENTRY_NAME } from './entry-name';
import {
  ActorAddress,
  AkgenticMessage,
  EventMessage,
  HandledMessage,
  isEventMessage,
  isHandledMessage,
  isProcessedMessage,
  isReceivedMessage,
  isRunSummaryEvent,
  isSentMessage,
  isToolCallEvent,
  isToolReturnEvent,
  ProcessedMessage,
  ReceivedMessage,
  RunSummaryEvent,
  SentMessage,
  ToolCallEvent,
  ToolReturnEvent,
} from '../../../protocol/message.types';
import { MessageLogService } from '../event/message-log.service';

/**
 * The run graph (Epic 55, ADR-037 §D1): the log folded into the runs it
 * describes, each keyed by `(message_id, agent_id)` and parented through
 * `parent_id`.
 *
 * The tree is already on the wire. `Message.init()` stamps `parent_id` with the
 * id of the message the emitting agent is handling, on every `SentMessage`,
 * `EventMessage` and `HandledMessage` it emits, and a run's id IS the id of the
 * message it handles. So every event names its run by key and nothing here
 * searches for "the agent's currently open run".
 *
 * Two id spaces meet on the log and only one of them is used: the INNER
 * `BaseMessage.id`. A `SentMessage` envelope's own `id` names nothing a run or a
 * `parent_id` ever refers to; keying on it leaves every child an orphan, which
 * renders as a flat list rather than failing (Trap 1).
 *
 * The message id alone is not a run key either: `Team.send` delivers one
 * message instance to every supervisor, so one id can open several runs.
 */

/** Opaque run key. Build it with `runKey`, never by hand. */
export type RunKey = string;

/** A UUID never contains `|`, so the pair cannot collide. */
export function runKey(messageId: string, agentId: string): RunKey {
  return `${messageId}|${agentId}`;
}

/** One thing a run did, in log order. */
export type RunStep =
  | { kind: 'received'; at: Date }
  | {
      kind: 'tool';
      at: Date;
      tool_call_id: string;
      tool_name: string;
      /** What it was called with: a one-line preview of the JSON
       *  arguments, `''` when there were none. The
       *  preview, not the payload — a fold must not hold every argument. */
      arguments_preview: string;
      done: boolean;
      success: boolean | null;
    }
  | { kind: 'absorbed'; at: Date; message_id: string }
  | {
      kind: 'sent';
      at: Date;
      message_id: string;
      recipient: ActorAddress;
      /** Stamped by the fold: the recipient is the team's entry point (a human
       *  that is not a seat, against the fold's `entryName`). Read it; never
       *  compare `recipient.name` to a constant downstream. */
      to_entry_point: boolean;
    }
  | { kind: 'processed'; at: Date };

export interface Run {
  key: RunKey;
  /** The trigger's inner id. */
  message_id: string;
  /** The agent handling it (`ReceivedMessage.sender`). */
  agent: ActorAddress;
  /** Always `=== message_id`; kept as the ADR names it. */
  trigger_id: string;
  /** `(trigger.parent_id, trigger.sender.agent_id)`; `null` when unresolvable.
   *  May name a key absent from `runs` — the helpers treat that as unresolved. */
  parent_key: RunKey | null;
  start: Date;
  end: Date | null;
  steps: readonly RunStep[];
  /** Stored lifecycle only. A human seat's `waiting | answered` is read through
   *  `runStatus`, because `answered` is decided by a `sent` step that lands
   *  after the seat's run has already closed. */
  status: 'running' | 'done';
  /** Stamped at open from `isSeat(agent, entryName)`: the run is a human
   *  SEAT's — a user proxy that is not the team's entry point. Read through
   *  `isHumanSeat`. */
  seat: boolean;
  /** The run's own summary, when its agent published one (`RunSummaryEvent`).
   *  Absent for an agent that publishes none. */
  summary?: RunSummary;
}

/** What a run said of itself at its end. */
export interface RunSummary {
  run_summary: string;
  thread_summary: string;
}

export interface RunMessage {
  /** Inner `BaseMessage.id`. */
  id: string;
  /** `SentMessage.sender` (the outer one, as `classifyMessage` reads it). */
  sender: ActorAddress;
  recipient: ActorAddress;
  /** Inner `message.parent_id`. */
  parent_id: string | null;
  /** The envelope timestamp: send time. */
  timestamp: Date;
  content: string | null;
  absorbed_by: RunKey | null;
  /** Stamped by the fold: the sender is the team's entry point — "you" —
   *  against the fold's `entryName`. Read it; never compare `sender.name`. */
  from_entry_point: boolean;
}

export interface RunGraph {
  messages: ReadonlyMap<string, RunMessage>;
  /** Insertion order is start order. */
  runs: ReadonlyMap<RunKey, Run>;
}

/** A fresh empty graph. The fold starts from its own, so a caller that casts
 *  `EMPTY_RUN_GRAPH` and writes into its maps cannot reach a later fold. */
export function emptyRunGraph(): RunGraph {
  return { messages: new Map(), runs: new Map() };
}

/** A placeholder for a view that has not received a graph yet. Never a fold's
 *  seed (see `emptyRunGraph`). */
export const EMPTY_RUN_GRAPH: RunGraph = Object.freeze(emptyRunGraph());

export type RunStatus = 'running' | 'done' | 'waiting' | 'answered';

export interface MessageChip {
  recipient: ActorAddress;
  count: number;
}

// ---------------------------------------------------------------------------
// Copy-on-write primitives. Only the touched map is copied.
// ---------------------------------------------------------------------------

function withRun(graph: RunGraph, run: Run): RunGraph {
  const runs = new Map(graph.runs);
  runs.set(run.key, run);
  return { ...graph, runs };
}

function withMessage(graph: RunGraph, message: RunMessage): RunGraph {
  const messages = new Map(graph.messages);
  messages.set(message.id, message);
  return { ...graph, messages };
}

function appendStep(run: Run, step: RunStep): Run {
  return { ...run, steps: [...run.steps, step] };
}

function runOf(
  graph: RunGraph,
  messageId: string | null | undefined,
  agentId: string | undefined,
): Run | undefined {
  if (!messageId || !agentId) return undefined;
  return graph.runs.get(runKey(messageId, agentId));
}

/** The run's parent key, read from its RECORDED trigger — never from the
 *  `ReceivedMessage`'s own `parent_id`, which is the run's own trigger id
 *  (`on_receive` sets `_current_message` before it notifies). `null` for an
 *  unknown trigger (a replay that starts mid-conversation) or a root send. */
function parentKeyOf(graph: RunGraph, messageId: string): RunKey | null {
  const trigger = graph.messages.get(messageId);
  if (!trigger?.parent_id || !trigger.sender?.agent_id) return null;
  return runKey(trigger.parent_id, trigger.sender.agent_id);
}

// ---------------------------------------------------------------------------
// Transitions. Each returns `graph` itself when its target is unknown.
// ---------------------------------------------------------------------------

/** Record the inner message (first record wins: one inner id can be sent to
 *  several supervisors) and append a `sent` step to the sending run, stamped
 *  with whether its recipient is the entry point. */
function applySent(graph: RunGraph, msg: SentMessage, entryName: string): RunGraph {
  const inner = msg.message;
  const senderId = msg.sender?.agent_id;
  if (!inner?.id || !senderId || !msg.recipient) return graph;
  const at = new Date(msg.timestamp);
  let next = graph;
  if (!graph.messages.has(inner.id)) {
    next = withMessage(graph, {
      id: inner.id,
      sender: msg.sender,
      recipient: msg.recipient,
      parent_id: inner.parent_id ?? null,
      timestamp: at,
      content: inner.content ?? null,
      absorbed_by: null,
      from_entry_point: isHuman(msg.sender) && !isSeat(msg.sender, entryName),
    });
  }
  const run = runOf(next, inner.parent_id, senderId);
  if (run === undefined) return next;
  return withRun(
    next,
    appendStep(run, {
      kind: 'sent',
      at,
      message_id: inner.id,
      recipient: msg.recipient,
      to_entry_point: isHuman(msg.recipient) && !isSeat(msg.recipient, entryName),
    }),
  );
}

/** Open run `(message_id, sender)`, stamping `seat`. A duplicate for an open
 *  key never resets the run. */
function applyReceived(
  graph: RunGraph,
  msg: ReceivedMessage,
  entryName: string,
): RunGraph {
  const agent = msg.sender;
  if (!agent?.agent_id || !msg.message_id) return graph;
  const key = runKey(msg.message_id, agent.agent_id);
  if (graph.runs.has(key)) return graph;
  const at = new Date(msg.timestamp);
  return withRun(graph, {
    key,
    message_id: msg.message_id,
    agent,
    trigger_id: msg.message_id,
    parent_key: parentKeyOf(graph, msg.message_id),
    start: at,
    end: null,
    steps: [{ kind: 'received', at }],
    status: 'running',
    seat: isSeat(agent, entryName),
  });
}

/** Close run `(message_id, sender)`. The error path emits the same event, so a
 *  failed run closes like any other. */
function applyProcessed(graph: RunGraph, msg: ProcessedMessage): RunGraph {
  const run = runOf(graph, msg.message_id, msg.sender?.agent_id);
  if (run === undefined || run.status === 'done') return graph;
  const at = new Date(msg.timestamp);
  return withRun(graph, {
    ...appendStep(run, { kind: 'processed', at }),
    status: 'done',
    end: at,
  });
}

/** A message pulled into a running run (`consume_mailbox`). A join, not a
 *  re-parent: the message keeps its place and the absorbing run gains a step.
 *  The inner message's class is never read, so a cancel is ordinary (Trap 4). */
function applyHandled(graph: RunGraph, msg: HandledMessage): RunGraph {
  const run = runOf(graph, msg.parent_id, msg.sender?.agent_id);
  const absorbed = msg.message_id
    ? graph.messages.get(msg.message_id)
    : undefined;
  if (run === undefined || absorbed === undefined) return graph;
  const next = withMessage(graph, { ...absorbed, absorbed_by: run.key });
  return withRun(
    next,
    appendStep(run, {
      kind: 'absorbed',
      at: new Date(msg.timestamp),
      message_id: absorbed.id,
    }),
  );
}

/** A tool call's arguments preview length: long enough for the step's
 *  supporting line and its "Show raw". */
export const TOOL_ARGUMENTS_PREVIEW_LENGTH = 160;

/** A call's arguments as one line, through `buildPreview`. An empty
 *  object is no arguments at all: the step then shows its name alone. */
export function toolArgumentsPreview(argumentsJson: string | null | undefined): string {
  const json = (argumentsJson ?? '').trim();
  if (json === '' || json === '{}' || json === 'null') return '';
  return buildPreview(json, TOOL_ARGUMENTS_PREVIEW_LENGTH);
}

function applyToolCall(
  graph: RunGraph,
  msg: EventMessage,
  event: ToolCallEvent,
): RunGraph {
  const run = runOf(graph, msg.parent_id, msg.sender?.agent_id);
  if (run === undefined) return graph;
  return withRun(
    graph,
    appendStep(run, {
      kind: 'tool',
      at: new Date(msg.timestamp),
      tool_call_id: event.tool_call_id,
      tool_name: event.tool_name,
      arguments_preview: toolArgumentsPreview(event.arguments),
      done: false,
      success: null,
    }),
  );
}

/** A return names its run by key, so one landing after `ProcessedMessage`
 *  still marks its step on the closed run (Trap 2). */
function applyToolReturn(
  graph: RunGraph,
  msg: EventMessage,
  event: ToolReturnEvent,
): RunGraph {
  const run = runOf(graph, msg.parent_id, msg.sender?.agent_id);
  if (run === undefined) return graph;
  const idx = run.steps.findIndex(
    (s) => s.kind === 'tool' && s.tool_call_id === event.tool_call_id,
  );
  if (idx < 0) return graph;
  const step = run.steps[idx];
  if (step.kind !== 'tool') return graph;
  const steps = [...run.steps];
  // A frame without `success` is "not reported", never `undefined`.
  steps[idx] = { ...step, done: true, success: event.success ?? null };
  return withRun(graph, { ...run, steps });
}

/** A run's summary names its run by key, like a tool return, so one landing
 *  after `ProcessedMessage` still lands on the closed run. */
function applyRunSummary(
  graph: RunGraph,
  msg: EventMessage,
  event: RunSummaryEvent,
): RunGraph {
  const run = runOf(graph, msg.parent_id, msg.sender?.agent_id);
  if (run === undefined) return graph;
  return withRun(graph, {
    ...run,
    summary: {
      run_summary: event.run_summary ?? '',
      thread_summary: event.thread_summary ?? '',
    },
  });
}

function applyEvent(graph: RunGraph, msg: EventMessage): RunGraph {
  const inner: { __model__?: string } | null | undefined = msg.event;
  if (isToolCallEvent(inner)) return applyToolCall(graph, msg, inner);
  if (isRunSummaryEvent(inner)) return applyRunSummary(graph, msg, inner);
  if (isToolReturnEvent(inner)) return applyToolReturn(graph, msg, inner);
  return graph;
}

/** Pure per-message transition. Returns `graph` itself for every other
 *  message type and for every transition whose target is unknown. Never
 *  throws: a throw inside `map(runGraphFold)` would end `graph$` for the rest
 *  of the session. `entryName` is the team's entry point, which the fold
 *  stamps (`Run.seat`, the `sent` step's `to_entry_point`). */
export function runGraphStep(
  graph: RunGraph,
  msg: AkgenticMessage,
  entryName: string,
): RunGraph {
  if (!msg?.__model__) return graph;
  if (isSentMessage(msg)) return applySent(graph, msg, entryName);
  if (isProcessedMessage(msg)) return applyProcessed(graph, msg);
  if (isReceivedMessage(msg)) return applyReceived(graph, msg, entryName);
  if (isHandledMessage(msg)) return applyHandled(graph, msg);
  if (isEventMessage(msg)) return applyEvent(graph, msg);
  return graph;
}

/** Pure fold over the full log: no timers, no `Date.now()`, no DOM.
 *  `new Date(msg.timestamp)` is deterministic given the log. `entryName` is
 *  REQUIRED, with no default (see `chatFold`). */
export function runGraphFold(log: AkgenticMessage[], entryName: string): RunGraph {
  return log.reduce((g, m) => runGraphStep(g, m, entryName), emptyRunGraph());
}

// ---------------------------------------------------------------------------
// The per-graph index. A graph is never written after it is built (every
// transition copies), so an index cached on the graph object cannot go stale,
// and each emission pays for it once rather than once per message or link.
// ---------------------------------------------------------------------------

interface RunIndex {
  byMessage: ReadonlyMap<string, readonly Run[]>;
  children: ReadonlyMap<RunKey, readonly RunKey[]>;
}

const INDEX = new WeakMap<RunGraph, RunIndex>();

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function runIndex(graph: RunGraph): RunIndex {
  const cached = INDEX.get(graph);
  if (cached !== undefined) return cached;
  const byMessage = new Map<string, Run[]>();
  const children = new Map<RunKey, RunKey[]>();
  for (const run of graph.runs.values()) {
    push(byMessage, run.message_id, run);
    if (run.parent_key !== null && graph.runs.has(run.parent_key)) {
      push(children, run.parent_key, run.key);
    }
  }
  const index = { byMessage, children };
  INDEX.set(graph, index);
  return index;
}

/** Every run `messageId` triggered, one per recipient, in start order. */
export function runsOf(graph: RunGraph, messageId: string): readonly Run[] {
  return runIndex(graph).byMessage.get(messageId) ?? [];
}

/** The runs whose resolved parent is `key`, in start order. */
export function childKeys(graph: RunGraph, key: RunKey): readonly RunKey[] {
  return runIndex(graph).children.get(key) ?? [];
}

// ---------------------------------------------------------------------------
// Derived helpers. All pure; all take the graph explicitly.
// ---------------------------------------------------------------------------

function resolvedParent(graph: RunGraph, run: Run): Run | undefined {
  return run.parent_key === null ? undefined : graph.runs.get(run.parent_key);
}

/** Parent first, root last, excluding `key`. Stops at a `null` or unresolved
 *  parent; a visited set guards against a cycle. */
export function ancestors(graph: RunGraph, key: RunKey): RunKey[] {
  const out: RunKey[] = [];
  const visited = new Set<RunKey>([key]);
  let run = graph.runs.get(key);
  while (run !== undefined) {
    const parent = resolvedParent(graph, run);
    if (parent === undefined || visited.has(parent.key)) break;
    visited.add(parent.key);
    out.push(parent.key);
    run = parent;
  }
  return out;
}

/** Every run whose ancestor chain contains `key`, in `runs` insertion order,
 *  excluding `key`. The child index is the graph's, built once, so a view
 *  calling this per card or per link stays linear in the subtree. */
export function descendants(graph: RunGraph, key: RunKey): RunKey[] {
  // The visited set is the cycle guard; the queue only ever grows.
  const found = new Set<RunKey>([key]);
  const queue = [key];
  for (let i = 0; i < queue.length; i++) {
    for (const child of childKeys(graph, queue[i])) {
      if (found.has(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  if (found.size === 1) return [];
  return [...graph.runs.keys()].filter((k) => k !== key && found.has(k));
}

/** A human seat's run: the fold's `seat` stamp, never re-derived here. */
export function isHumanSeat(run: Run): boolean {
  return run.seat;
}

/**
 * Whether `run` opens a trace: its trigger was written by a human (`isHuman`,
 * never the entry point's name — Send-as and multi-human teams, Trap 3), UNLESS it
 * is a human seat answering the question put to it. A seat is answered inside
 * the tree (ADR-037 §D4), so its reply continues the asker's trace rather than
 * starting one; the entry point's reply to a question (case 4) is not a seat
 * run and does open its own.
 */
function opensTrace(graph: RunGraph, run: Run, parent: Run | undefined): boolean {
  const trigger = graph.messages.get(run.message_id);
  if (!trigger?.sender || !isHuman(trigger.sender)) return false;
  return parent === undefined || !isHumanSeat(parent);
}

/** Walk up from `key` to the run that opens its trace. Fail-open: a run whose
 *  parent is `null` or unresolved is its own root (ADR-037 §D3). */
export function traceRootOf(graph: RunGraph, key: RunKey): RunKey {
  const visited = new Set<RunKey>();
  let current = key;
  let run = graph.runs.get(key);
  while (run !== undefined && !visited.has(run.key)) {
    visited.add(run.key);
    current = run.key;
    const parent = resolvedParent(graph, run);
    if (parent === undefined || opensTrace(graph, run, parent)) return current;
    run = parent;
  }
  return current;
}

function absorbedAt(graph: RunGraph, messageId: string): Date | null {
  const key = graph.messages.get(messageId)?.absorbed_by;
  const run = key ? graph.runs.get(key) : undefined;
  const step = run?.steps.find(
    (s) => s.kind === 'absorbed' && s.message_id === messageId,
  );
  return step?.at ?? null;
}

/** When a recipient first took the message up: the earliest start among its
 *  runs, else the moment a running run absorbed it, else `null`. */
export function pickedUpAt(graph: RunGraph, messageId: string): Date | null {
  let earliest: Date | null = null;
  for (const run of runsOf(graph, messageId)) {
    if (earliest === null || run.start.getTime() < earliest.getTime()) {
      earliest = run.start;
    }
  }
  return earliest ?? absorbedAt(graph, messageId);
}

/** The run's `sent` steps grouped by recipient, in first-send order. */
export function messageChips(graph: RunGraph, key: RunKey): MessageChip[] {
  const chips = new Map<string, MessageChip>();
  for (const step of graph.runs.get(key)?.steps ?? []) {
    if (step.kind !== 'sent') continue;
    const id = step.recipient.agent_id;
    const chip = chips.get(id);
    chips.set(
      id,
      chip ? { ...chip, count: chip.count + 1 } : { recipient: step.recipient, count: 1 },
    );
  }
  return [...chips.values()];
}

/** Done having sent nothing. Human runs (the entry point, a seat) are
 *  never silent: a seat that has not answered yet is `waiting`. */
export function silent(graph: RunGraph, key: RunKey): boolean {
  const run = graph.runs.get(key);
  if (run === undefined || run.status !== 'done') return false;
  if (isHuman(run.agent)) return false;
  return !run.steps.some((s) => s.kind === 'sent');
}

/** A seat's run closes at once, so its status is read from its steps: it is
 *  `answered` once the seat has sent a reply parented on it. Every other run
 *  reports its stored status. `null` for an unknown key. */
export function runStatus(graph: RunGraph, key: RunKey): RunStatus | null {
  const run = graph.runs.get(key);
  if (run === undefined) return null;
  if (!isHumanSeat(run)) return run.status;
  return run.steps.some((s) => s.kind === 'sent') ? 'answered' : 'waiting';
}

/** Every seat run still waiting for its answer, in `runs` insertion order —
 *  start order, oldest first. The entry point's runs and every agent run are
 *  not seat runs, so they never appear. The Team tab's badge counts it and the
 *  seat cards count it per seat: one list, so the two cannot disagree. */
export function waitingSeatRuns(graph: RunGraph): Run[] {
  return [...graph.runs.values()].filter(
    (r) => r.seat && runStatus(graph, r.key) === 'waiting',
  );
}

/** One question sent to a seat, and its answer once given. */
export interface SeatEntry {
  key: RunKey;
  /** The question's INNER id — a seat run's `message_id` (ADR-037 §D4) — the
   *  key the answer is posted under. Never an envelope id, never a run key. */
  messageId: string;
  /** `null` when a replay started after the question was asked. */
  question: RunMessage | null;
  status: 'waiting' | 'answered';
  /** The seat's reply: the message of the run's `sent` step; `null` while waiting. */
  answer: RunMessage | null;
}

/** Every question sent to one seat, oldest first, for the seat's dialog. The
 *  status is `runStatus`'s, the one waiting rule the badge reads too. */
export function seatThread(graph: RunGraph, seatId: string): SeatEntry[] {
  return [...graph.runs.values()]
    .filter((r) => r.seat && r.agent.agent_id === seatId)
    .map((r): SeatEntry => {
      const sent = r.steps.find((s) => s.kind === 'sent');
      return {
        key: r.key,
        messageId: r.message_id,
        question: graph.messages.get(r.message_id) ?? null,
        status: runStatus(graph, r.key) === 'answered' ? 'answered' : 'waiting',
        answer: sent ? (graph.messages.get(sent.message_id) ?? null) : null,
      };
    });
}

/**
 * RunGraphService — Epic 55 (ADR-037 §D10). A projection over
 * `MessageLogService.log$`, in the shape of `ChatService.chat$`: it re-folds
 * the whole log on each emission and holds no state of its own.
 */
@Injectable()
export class RunGraphService {
  private readonly log: MessageLogService = inject(MessageLogService);

  /** Composed exactly as `ChatService.chat$` is — see there for why. */
  readonly graph$: Observable<RunGraph> = combineLatest([
    this.log.log$,
    inject(ENTRY_NAME),
  ]).pipe(
    map(([log, entryName]) => runGraphFold(log, entryName)),
    shareReplay(1),
  );
}
