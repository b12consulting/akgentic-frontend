/**
 * What KIND of thing an actor on the team graph is.
 *
 * The graph's node list is deliberately everything the team contains — the
 * agents, the human, and the tools — because it is the drawing's source and a
 * drawing that omitted the tools would be wrong. Every surface that offers a
 * list of people to READ or TALK TO has to narrow that down, and until now each
 * one spelled the rule out for itself.
 *
 * ONE PREDICATE, because a rule written twice is a rule that drifts. Three
 * separate defects in this codebase have had that exact shape: a provider slug
 * renamed on one surface and not the rewritten one, a seed gate fixed upstream
 * and not downstream, and a team/library filter applied on the teams page but
 * not in the creation dialog that duplicated its list.
 */

import type { TeamContext } from '../../../platform/context/team.interface';
import type { ActorAddress } from '../../../protocol/message.types';

/**
 * The shape these predicates need of a graph node.
 *
 * STRUCTURAL, not `NodeInterface`. This module is pure and is imported by the
 * console as well as by the process feature; typing against the full node would
 * make every caller drag `models/types` in to ask a two-field question, and a
 * spec would have to build a whole node to test a prefix.
 */
export interface ActorNode {
  actorName: string;
  role: string;
  /** Stamped by the graph fold from `isHuman`. Absent reads as false. */
  isUserProxy?: boolean;
  /** Stamped by the graph fold: the team's entry point. Absent reads as false. */
  isEntryPoint?: boolean;
}

/**
 * Whether `actorName` names a TOOL rather than an agent.
 *
 * Tools are prefixed `#` — `#VectorStore`, `#KnowledgeGraphTool`,
 * `#NotificationTool` — where agents are prefixed `@`. The prefix is the
 * protocol's own convention and is what the transcript already keys its
 * notification glyph off, so it is a contract rather than a formatting habit.
 *
 * Takes the NAME and not the node, so a caller holding only a sender string can
 * ask the same question as one holding a graph node, and the two cannot answer
 * it differently. A missing or null name is NOT a tool: an actor we cannot
 * identify is better offered and ignored than silently withheld.
 */
export function isToolActor(actorName: string | null | undefined): boolean {
  return String(actorName ?? '').startsWith(TOOL_ACTOR_PREFIX);
}

/**
 * The mark that tells a tool from an agent on the wire.
 *
 * `actorName` carries it: agents arrive as `@Manager`, tools as `#VectorStore`.
 * It is a display convention rather than a typed field, which is why every
 * question about it is a prefix test and not a `kind === 'tool'` — there is no
 * such field to read. Named once so that stripping it and testing for it cannot
 * disagree about how many characters it is.
 */
const TOOL_ACTOR_PREFIX = '#';

/**
 * The protocol's role for the person, as opposed to an agent.
 *
 * OWNED HERE because it is an actor-KIND fact, and this module is where the
 * other two live. It was previously declared in `graph.selector.ts` and again,
 * privately, in `chat.selector.ts` — the same string written twice in the two
 * folds that classify the same messages. Both now read it from here;
 * `graph.selector.ts` re-exports it so its existing importers are undisturbed.
 */
export const HUMAN_ROLE = 'Human';

/**
 * The same question as `isToolActor`, asked by a caller holding a NODE.
 *
 * Delegates rather than re-testing the prefix. Three copies of that test had
 * accumulated — this module's, the inspector's `tool-actors.ts`, and an inline
 * one in the hierarchy graph — which is exactly the drift this module's opening
 * paragraph warns about, reproduced inside the module that warns about it.
 */
export function isToolNode(node: Pick<ActorNode, 'actorName'>): boolean {
  return isToolActor(node.actorName);
}

/**
 * The entry point's name when the server does not say — an older server,
 * a team record from before `TeamResponse.entry_point`.
 *
 * Read ONLY inside `entryPointName`. Every other surface asks a fold stamp
 * (`Run.seat`, `NodeInterface.isEntryPoint`) or the process-scoped
 * `ENTRY_NAME` stream; `chat-message.model.ts` re-exports it so its existing
 * importers are undisturbed.
 */
export const ENTRY_POINT_NAME = '@Human';

/** What the human rules need of an address. */
type AddressLike = Pick<ActorAddress, 'is_user_proxy' | 'role' | 'name'>;

/**
 * Whether an address is a HUMAN — a user proxy, whatever its catalog role.
 *
 * The flag decides; the role is the fallback for a log recorded before the
 * flag existed. `??`, NEVER `||`: `is_user_proxy: false` is a real answer, and
 * an agent that happens to carry `role: 'Human'` with the flag off is not a
 * person.
 */
export function isHuman(a: Pick<AddressLike, 'is_user_proxy' | 'role'>): boolean {
  return a.is_user_proxy ?? a.role === HUMAN_ROLE; // role: logs recorded before the flag
}

/**
 * Whether an address is a human SEAT — a human that is not the entry point.
 *
 * "The entry point" for an address is `isHuman(a) && !isSeat(a, entryName)`;
 * there is deliberately no fourth helper.
 */
export function isSeat(a: AddressLike, entryName: string): boolean {
  return isHuman(a) && a.name !== entryName;
}

/**
 * The team's entry-point name: what the server says, or `ENTRY_POINT_NAME`
 * when it says nothing (no team yet, an older server, an explicit `null`).
 * THE ONE FALLBACK.
 */
export function entryPointName(team: Pick<TeamContext, 'entry_point'> | null): string {
  return team?.entry_point?.name ?? ENTRY_POINT_NAME; // older server
}

/**
 * `true` for a user-proxy node — a human seat or the entry point, not an agent.
 *
 * Reads the graph fold's STAMP, never the role: the fold classified the
 * node's sender with `isHuman` when it built it, so a seat with a custom
 * catalog role (`HumanSupport`) answers `true` here and an agent that merely
 * carries `role: 'Human'` with the flag off answers `false`.
 */
export function isHumanNode(node: Pick<ActorNode, 'isUserProxy'>): boolean {
  return node.isUserProxy === true;
}

/**
 * `true` for a human SEAT node — a user proxy that is not the entry point.
 * Reads the two stamps the graph fold wrote.
 */
export function isSeatNode(node: Pick<ActorNode, 'isUserProxy' | 'isEntryPoint'>): boolean {
  return node.isUserProxy === true && node.isEntryPoint !== true;
}

/**
 * Whether this node is somebody the user can READ or TALK TO.
 *
 * The graph's node list is everything the team contains, and every surface that
 * offers a list of PEOPLE narrows it the same way: no tools, and not the user
 * themselves. Stated once, as one predicate, because the two exclusions had
 * started being applied in different combinations — the sub-agent reader's
 * left-hand column (since removed, Epic 55) dropped the tools and kept the
 * human, offering the person reading it their own transcript.
 */
export function isAddressableAgent(
  node: Pick<ActorNode, 'actorName' | 'isUserProxy'>,
): boolean {
  return !isToolNode(node) && !isHumanNode(node);
}

/**
 * The label a tool chip carries: the actor name with its marker prefix removed.
 *
 * Exactly ONE prefix character comes off. It is a marker, not padding, so
 * `'##odd'` is a tool whose name legitimately begins with '#'; stripping
 * greedily would silently rename it. A node that is not a tool is returned
 * unchanged rather than throwing — callers filter first, and a defensive throw
 * would turn a data oddity into a blank pane.
 */
export function toolLabel(node: Pick<ActorNode, 'actorName'>): string {
  const name = String(node.actorName ?? '');
  return name.startsWith(TOOL_ACTOR_PREFIX) ? name.slice(1) : name;
}

/**
 * The agent a message goes to when the user names nobody.
 *
 * The composer's "Send to" field is optional: leave it empty and the message
 * routes to the team's entry supervisor — the agent whose parent is the
 * entry-point node — falling back to the first agent when that link is absent.
 *
 * SHARED, because two surfaces now ask it and they must not disagree. The
 * composer asks in order to route; the transcript asks in order to decide
 * whether a turn's recipient is worth NAMING — a recipient the user did not
 * choose is not news, and labelling every turn with it trains the reader to
 * stop seeing the label on the turns that matter. If the two definitions ever
 * drift, the transcript starts captioning ordinary turns and falls silent on
 * deliberate ones, which is precisely backwards.
 *
 * Returns the ACTOR NAME (`@Manager`), the same key the composer routes on.
 *
 * The entry node is the one the graph fold STAMPED `isEntryPoint` — no name is
 * compared here, so a team whose entry point is not `@Human` routes the same.
 */
export function defaultRecipientName(
  nodes: readonly {
    actorName: string;
    name: string;
    parentId?: string;
    isEntryPoint?: boolean;
  }[],
): string | null {
  const candidates = nodes.filter(
    (n) => n.actorName.startsWith('@') && n.isEntryPoint !== true,
  );
  if (candidates.length === 0) return null;

  const entry = nodes.find((n) => n.isEntryPoint === true);
  const child = entry
    ? candidates.find((n) => n.parentId === entry.name)
    : undefined;

  return (child ?? candidates[0]).actorName;
}
