import {
  buildInspectorTeam,
  inspectorTeamsEqual,
  MAX_MEMBER_DEPTH,
  waitingBySeat,
} from './team-members.selector';
import { NodeInterface } from '../../../process/models/types';
import { HUMAN_ROLE } from '../../../process/selectors/graph.selector';
import { runGraphFold, waitingSeatRuns } from '../../../process/selectors/run-graph.selector';
import {
  ENTRY,
  HUMAN_SUPPORT,
  MANAGER,
  processed,
  received,
  sent,
} from '../../../../../../testing/run-log-builders';

/** A graph node with only the fields this selector reads spelled out. */
function node(overrides: Partial<NodeInterface> & { name: string }): NodeInterface {
  return {
    role: 'Assistant',
    actorName: overrides.name,
    parentId: '',
    squadId: 's1',
    symbol: 'roundRect',
    category: 0,
    isUserProxy: false,
    isEntryPoint: false,
    description: '',
    ...overrides,
  };
}

/**
 * The Team panel's derivation.
 *
 * Pure functions, no `TestBed` — the hierarchy rules are the thing under test
 * and a component harness would only put a render between the assertion and the
 * behaviour. The guards asserted here came from the deleted
 * `TreeComponent.buildTree`; with that component gone this is the only
 * parent/child derivation left in the inspector, so these specs are no longer
 * pinning an agreement between two panes — they are pinning the rules
 * themselves.
 */
describe('buildInspectorTeam', () => {
  describe('hierarchy', () => {
    it('gives a supervisor depth 0 and its two workers depth 1', () => {
      const view = buildInspectorTeam([
        node({ name: 'boss', actorName: 'Manager-Supervisor-0' }),
        node({ name: 'w1', actorName: 'Alpha-Worker-0', parentId: 'boss' }),
        node({ name: 'w2', actorName: 'Beta-Worker-0', parentId: 'boss' }),
      ]);

      expect(view.members.map((m) => m.depth)).toEqual([0, 1, 1]);
      expect(view.members.map((m) => m.kind)).toEqual([
        'supervisor',
        'worker',
        'worker',
      ]);
    });

    it('flattens depth-first, so a member follows the supervisor it reports to', () => {
      // Breadth-first would put both supervisors above both workers and the
      // indent would then be the ONLY thing saying who reports to whom.
      const view = buildInspectorTeam([
        node({ name: 'a', actorName: 'A' }),
        node({ name: 'b', actorName: 'B' }),
        node({ name: 'a1', actorName: 'A1', parentId: 'a' }),
        node({ name: 'b1', actorName: 'B1', parentId: 'b' }),
      ]);

      expect(view.members.map((m) => m.id)).toEqual(['a', 'a1', 'b', 'b1']);
    });

    it('kind is structural: a node with children supervises, one without works', () => {
      // Nothing here reads `role`. A team whose copy calls everyone "Assistant"
      // must still render one supervisor and one worker.
      const view = buildInspectorTeam([
        node({ name: 'p', actorName: 'P', role: 'Assistant' }),
        node({ name: 'c', actorName: 'C', role: 'Assistant', parentId: 'p' }),
      ]);

      expect(view.members.map((m) => m.kind)).toEqual(['supervisor', 'worker']);
      expect(view.members.map((m) => m.roleKey)).toEqual([
        'inspector.role.supervisor',
        'inspector.role.worker',
      ]);
    });

    it('treats a self-parenting node as a root instead of looping', () => {
      // `buildTree`'s `parentId !== n.name` guard. Without it the node becomes
      // its own child and the flatten never returns.
      const view = buildInspectorTeam([
        node({ name: 'loop', actorName: 'Loop', parentId: 'loop' }),
      ]);

      expect(view.members.map((m) => m.id)).toEqual(['loop']);
      expect(view.members[0].depth).toBe(0);
    });

    it('treats an orphan — a parentId naming an absent node — as a root', () => {
      // Happens routinely: `applyStopMessage` splices a stopped supervisor out
      // while its children are still running. They must stay visible.
      const view = buildInspectorTeam([
        node({ name: 'child', actorName: 'Child', parentId: 'ghost' }),
      ]);

      expect(view.members.map((m) => m.id)).toEqual(['child']);
      expect(view.members[0].depth).toBe(0);
    });

    it('renders a mutual-parent cycle as no members rather than recursing forever', () => {
      // Neither node qualifies as a root, so neither is reachable — the same
      // empty result `buildTree` produces, arrived at the same way.
      const view = buildInspectorTeam([
        node({ name: 'x', actorName: 'X', parentId: 'y' }),
        node({ name: 'y', actorName: 'Y', parentId: 'x' }),
      ]);

      expect(view.members).toEqual([]);
    });

    it('caps a six-deep chain at the maximum indent', () => {
      // Beyond the cap the indent has stopped meaning "one level deeper" and
      // started meaning "this pane is too narrow".
      const chain: NodeInterface[] = [];
      for (let i = 0; i < 6; i++) {
        chain.push(
          node({
            name: `n${i}`,
            actorName: `N${i}`,
            parentId: i === 0 ? '' : `n${i - 1}`,
          }),
        );
      }

      const view = buildInspectorTeam(chain);

      expect(view.members.map((m) => m.depth)).toEqual([0, 1, 2, 3, 3, 3]);
      expect(MAX_MEMBER_DEPTH).toBe(3);
    });
  });

  describe('human seats', () => {
    it('places a seat under the agent that hired it, as a seat', () => {
      const view = buildInspectorTeam([
        node({ name: 'boss', actorName: '@Manager' }),
        node({ name: 'seat', actorName: '@Support', isUserProxy: true, isEntryPoint: false, parentId: 'boss' }),
      ]);

      expect(view.members.map((m) => [m.id, m.depth, m.kind])).toEqual([
        ['boss', 0, 'supervisor'],
        ['seat', 1, 'seat'],
      ]);
      expect(view.members[1].roleKey).toBe('inspector.role.seat');
    });

    it('a seat with a child stays a seat, and the child sits under it', () => {
      const view = buildInspectorTeam([
        node({ name: 'boss', actorName: '@Manager' }),
        node({ name: 'seat', actorName: '@Support', isUserProxy: true, parentId: 'boss' }),
        node({ name: 'helper', actorName: '@Helper', parentId: 'seat' }),
      ]);

      expect(view.members.map((m) => [m.id, m.depth, m.kind])).toEqual([
        ['boss', 0, 'supervisor'],
        ['seat', 1, 'seat'],
        ['helper', 2, 'worker'],
      ]);
    });
  });

  describe('partitioning', () => {
    it('extracts the human node and keeps it out of the member list', () => {
      const view = buildInspectorTeam([
        node({ name: 'me', actorName: 'Human-Proxy-0', role: HUMAN_ROLE, isUserProxy: true, isEntryPoint: true, category: 2 }),
        node({ name: 'a', actorName: 'Agent-Worker-0' }),
      ]);

      expect(view.human?.id).toBe('me');
      expect(view.humanTeam).toBe(2);
      expect(view.members.map((m) => m.id)).toEqual(['a']);
    });

    it('promotes an agent parented to the human to a top-level member', () => {
      // The human is rendered as its own card above the list, so hanging its
      // children off it would indent every member under a card they cannot see.
      const view = buildInspectorTeam([
        node({ name: 'me', actorName: 'Human-Proxy-0', role: HUMAN_ROLE, isUserProxy: true, isEntryPoint: true }),
        node({ name: 'a', actorName: 'Agent-Worker-0', parentId: 'me' }),
      ]);

      expect(view.members.map((m) => m.depth)).toEqual([0]);
    });

    it('keeps the entry point alone on the human card and a seat in the members', () => {
      const view = buildInspectorTeam([
        node({ name: 'me', actorName: '@Human', isUserProxy: true, isEntryPoint: true }),
        node({ name: 'boss', actorName: '@Manager' }),
        node({ name: 's1', actorName: '@Support', isUserProxy: true, parentId: 'boss' }),
        node({ name: 's2', actorName: '@Legal', isUserProxy: true, parentId: 'boss' }),
      ]);

      expect(view.human?.id).toBe('me');
      expect(view.members.map((m) => m.id)).toEqual(['boss', 's1', 's2']);
    });

    it('does not put a seat on the human card, even when it comes first', () => {
      // "First human wins" applied to every user proxy would hand the card to
      // whichever seat the log announced before the entry point.
      const view = buildInspectorTeam([
        node({ name: 'seat', actorName: '@Support', isUserProxy: true }),
        node({ name: 'me', actorName: '@Operator', isUserProxy: true, isEntryPoint: true }),
      ]);

      expect(view.human?.id).toBe('me');
      expect(view.members.map((m) => m.id)).toEqual(['seat']);
    });

    it("labels the human card with the entry point's own name", () => {
      const view = buildInspectorTeam([
        node({ name: 'op', actorName: '@Operator', isUserProxy: true, isEntryPoint: true }),
      ]);

      expect(view.human?.label).toBe('@Operator');
    });

    it('reports no human and no team when the graph has none yet', () => {
      const view = buildInspectorTeam([node({ name: 'a', actorName: 'A' })]);

      expect(view.human).toBeNull();
      expect(view.humanTeam).toBeNull();
    });

    it('routes #-prefixed actors to tools only, de-duped in first-seen order', () => {
      const view = buildInspectorTeam([
        node({ name: 't1', actorName: '#KnowledgeGraphTool' }),
        node({ name: 'a', actorName: 'Agent-Worker-0' }),
        node({ name: 't2', actorName: '#VectorStore' }),
        // Same tool, second actor instance — one chip, not two.
        node({ name: 't3', actorName: '#KnowledgeGraphTool' }),
      ]);

      expect(view.tools).toEqual(['KnowledgeGraphTool', 'VectorStore']);
      expect(view.members.map((m) => m.id)).toEqual(['a']);
    });

    it('shows a workspace tool by its leaf, keeping two workspaces that share one', () => {
      const view = buildInspectorTeam([
        node({ name: 'w1', actorName: '#Workspace-anonymous/_meta/folder-Documents' }),
        node({ name: 'p', actorName: '#PlanningTool' }),
        // Another workspace with the same leaf: a different tool, so a second
        // chip, not folded into the first by its display name.
        node({ name: 'w2', actorName: '#Workspace-_shared/_id/folder-Documents' }),
      ]);

      expect(view.tools).toEqual([
        'Workspace/folder-Documents',
        'PlanningTool',
        'Workspace/folder-Documents',
      ]);
    });

    it('does not let a tool actor become a parent of an agent', () => {
      // Tools are removed before the tree is built, so an agent pointing at one
      // is an orphan and stays visible at depth 0.
      const view = buildInspectorTeam([
        node({ name: 't', actorName: '#Tool' }),
        node({ name: 'a', actorName: 'A', parentId: 't' }),
      ]);

      expect(view.members.map((m) => m.depth)).toEqual([0]);
    });

    it('returns an entirely empty view for an empty graph', () => {
      const view = buildInspectorTeam([]);

      expect(view).toEqual({
        human: null,
        humanTeam: null,
        members: [],
        tools: [],
      });
    });
  });

  describe('member fields', () => {
    it('renders the friendly label and its initial rather than the raw actor name', () => {
      const view = buildInspectorTeam([
        node({ name: 'n', actorName: 'researcher-analyst-batch-1' }),
      ]);

      expect(view.members[0].label).toBe('researcher [Analyst]');
      expect(view.members[0].initial).toBe('R');
    });

    it('takes the initial from the name, never from the @ an addressable agent leads with', () => {
      const view = buildInspectorTeam([node({ name: 'n', actorName: '@Manager' })]);

      expect(view.members[0].label).toBe('@Manager');
      expect(view.members[0].initial).toBe('M');
    });

    /**
     * ACTIVE MEANS WORKING, which is what the dot's two titles always said.
     *
     * It used to mean "on the team": `active` was hardcoded true on the
     * reasoning that `applyStopMessage` splices a stopped agent out of
     * `nodes$`, so being in the array is being alive. True about the array,
     * wrong about the word — every dot was lit, and a list where nothing is
     * ever idle tells you nothing. `node.thinking` carries the real window now.
     */
    it('marks the node that is working, and only it', () => {
      const view = buildInspectorTeam([
        node({ name: 'a', actorName: 'A', thinking: true }),
        node({ name: 'b', actorName: 'B' }),
      ]);

      expect(view.members.find((m) => m.id === 'a')?.active).toBeTrue();
      expect(view.members.find((m) => m.id === 'b')?.active).toBeFalse();
    });

    it('does not read an error as activity', () => {
      // `errorMessage` says the agent failed, not that it is busy. Deriving a
      // status from it is fabricating one out of a field that means something
      // else — the trap the previous hardcoded `true` was avoiding by refusing
      // to derive anything at all.
      const view = buildInspectorTeam([
        node({ name: 'b', actorName: 'B', errorMessage: 'boom' }),
      ]);

      expect(view.members[0].active).toBeFalse();
    });

    it('carries each member its waiting count, defaulting to 0', () => {
      const view = buildInspectorTeam(
        [
          node({ name: 'me', actorName: '@Human', isUserProxy: true, isEntryPoint: true }),
          node({ name: 'boss', actorName: '@Manager' }),
          node({ name: 'seat', actorName: '@Support', isUserProxy: true, parentId: 'boss' }),
        ],
        undefined,
        new Map([['seat', 2], ['me', 5]]),
      );

      expect(view.members.find((m) => m.id === 'seat')?.waiting).toBe(2);
      expect(view.members.find((m) => m.id === 'boss')?.waiting).toBe(0);
      // The human card waits on nothing, whatever the map says.
      expect(view.human?.waiting).toBe(0);
      // No map at all: everyone is 0.
      const bare = buildInspectorTeam([node({ name: 'a', actorName: 'A' })]);
      expect(bare.members[0].waiting).toBe(0);
    });

    it('carries a described node\'s description through verbatim', () => {
      const view = buildInspectorTeam([
        node({ name: 'a', actorName: 'A', description: '  Braking system x Urban commute ' }),
      ]);

      // Copied unchanged: no trim, no translation.
      expect(view.members[0].description).toBe('  Braking system x Urban commute ');
    });

    it('gives an undescribed node an empty description', () => {
      const view = buildInspectorTeam([node({ name: 'a', actorName: 'A' })]);

      expect(view.members[0].description).toBe('');
    });

    it('gives the human a neutral role key rather than a structural one', () => {
      const view = buildInspectorTeam([
        node({ name: 'me', actorName: 'Human-Proxy-0', role: HUMAN_ROLE, isUserProxy: true, isEntryPoint: true }),
      ]);

      expect(view.human?.roleKey).toBe('inspector.role.member');
    });
  });
});

describe('inspectorTeamsEqual', () => {
  const nodes = [
    node({ name: 'boss', actorName: 'Manager-Supervisor-0' }),
    node({ name: 'w', actorName: 'Worker-0', parentId: 'boss' }),
    node({ name: 't', actorName: '#Tool' }),
  ];

  it('holds across two builds of the same graph, which is what suppresses repaints', () => {
    // The two views are distinct objects; a reference comparator on the OnPush
    // panel would repaint on every message frame.
    const a = buildInspectorTeam(nodes);
    const b = buildInspectorTeam(nodes);

    expect(a).not.toBe(b);
    expect(inspectorTeamsEqual(a, b)).toBe(true);
  });

  it('fails when a member joins', () => {
    const before = buildInspectorTeam(nodes);
    const after = buildInspectorTeam([
      ...nodes,
      node({ name: 'w2', actorName: 'Worker-1', parentId: 'boss' }),
    ]);

    expect(inspectorTeamsEqual(before, after)).toBe(false);
  });

  it('fails when a worker gains a report and becomes a supervisor', () => {
    const before = buildInspectorTeam(nodes);
    const after = buildInspectorTeam([
      ...nodes,
      node({ name: 'sub', actorName: 'Sub-0', parentId: 'w' }),
    ]);

    expect(inspectorTeamsEqual(before, after)).toBe(false);
  });

  it('fails when a tool arrives', () => {
    const before = buildInspectorTeam(nodes);
    const after = buildInspectorTeam([
      ...nodes,
      node({ name: 't2', actorName: '#VectorStore' }),
    ]);

    expect(inspectorTeamsEqual(before, after)).toBe(false);
  });

  it('fails when only a member\'s waiting count differs', () => {
    const seatNodes = [
      node({ name: 'boss', actorName: '@Manager' }),
      node({ name: 'seat', actorName: '@Support', isUserProxy: true, parentId: 'boss' }),
    ];
    const before = buildInspectorTeam(seatNodes, undefined, new Map());
    const after = buildInspectorTeam(seatNodes, undefined, new Map([['seat', 1]]));

    expect(inspectorTeamsEqual(before, after)).toBe(false);
  });

  it('fails when only a member\'s description differs', () => {
    const before = buildInspectorTeam(nodes);
    const after = buildInspectorTeam([
      nodes[0],
      { ...nodes[1], description: 'Braking system x Urban commute' },
      nodes[2],
    ]);

    expect(inspectorTeamsEqual(before, after)).toBe(false);
  });

  it('fails when the human appears', () => {
    const before = buildInspectorTeam(nodes);
    const after = buildInspectorTeam([
      ...nodes,
      node({ name: 'me', actorName: 'Human-Proxy-0', role: HUMAN_ROLE, isUserProxy: true, isEntryPoint: true }),
    ]);

    expect(inspectorTeamsEqual(before, after)).toBe(false);
  });
});

describe('waitingBySeat', () => {
  it('counts the waiting runs per seat agent_id', () => {
    const g = runGraphFold(
      [
        received('U1', MANAGER, 1),
        sent('Q1', MANAGER, HUMAN_SUPPORT, 'U1', 2),
        received('Q1', HUMAN_SUPPORT, 3),
        processed('Q1', HUMAN_SUPPORT, 4),
        sent('Q2', MANAGER, HUMAN_SUPPORT, 'U1', 5),
        received('Q2', HUMAN_SUPPORT, 6),
        processed('Q2', HUMAN_SUPPORT, 7),
      ],
      ENTRY,
    );

    const counts = waitingBySeat(waitingSeatRuns(g));

    expect(counts.get(HUMAN_SUPPORT.agent_id)).toBe(2);
    expect(counts.size).toBe(1);
  });

  it('is empty for no runs', () => {
    expect(waitingBySeat([]).size).toBe(0);
  });
});
