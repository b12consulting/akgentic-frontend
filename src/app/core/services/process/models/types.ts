export interface NodeInterface {
  name: string;
  role: string;
  actorName: string;
  parentId: string;
  squadId: string;
  symbol: string;
  category: number;
  /**
   * Stamped by the graph fold from `isHuman(sender)`: this node is a user
   * proxy — a human seat or the entry point — whatever its catalog role.
   * Read through `isHumanNode`, never re-derived from `role`.
   */
  isUserProxy: boolean;
  /**
   * Stamped by the graph fold: this node is the team's entry point (a human
   * that is not a seat, against the fold's `entryName`). Read through
   * `isSeatNode` / `defaultRecipientName`, never by comparing a name.
   */
  isEntryPoint: boolean;
  /**
   * The member's own description: free user text, rendered verbatim, `''`
   * when absent. Read from `StartMessage.config.description` by the graph
   * fold, never from the address (an address repeats in every event).
   */
  description: string;
  itemStyle?: any;
  errorMessage?: string;
  /**
   * IS THIS AGENT WORKING RIGHT NOW?
   *
   * True between the `ReceivedMessage` that hands it a message and the
   * `ProcessedMessage` that says it is done. A field rather than a rendering
   * detail: it used to be readable ONLY as `itemStyle.borderColor === <red>`,
   * and the one surface that needed the fact — the tree, which the redesign
   * deleted — read it by sniffing exactly that string. Every consumer that
   * wanted liveness therefore had to know how the canvas paints it, and the
   * inspector's member list, which replaced the tree, gave up and declared
   * every present agent active.
   *
   * Optional because a node minted by `StartMessage` has done nothing yet;
   * absent reads as false everywhere.
   */
  thinking?: boolean;
}

export interface EdgeInterface {
  source: string;
  target: string;
}
