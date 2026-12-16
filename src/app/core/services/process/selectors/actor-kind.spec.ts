import {
  defaultRecipientName,
  ENTRY_POINT_NAME,
  entryPointName,
  HUMAN_ROLE,
  isAddressableAgent,
  isHuman,
  isHumanNode,
  isSeat,
  isSeatNode,
  isToolActor,
  isToolNode,
  toolLabel,
} from './actor-kind';

describe('isToolActor', () => {
  it('recognises the tool prefix', () => {
    expect(isToolActor('#VectorStore')).toBeTrue();
    expect(isToolActor('#KnowledgeGraphTool')).toBeTrue();
    expect(isToolActor('#NotificationTool')).toBeTrue();
  });

  it('leaves agents and the human alone', () => {
    expect(isToolActor('@Generalist')).toBeFalse();
    expect(isToolActor('@Human')).toBeFalse();
    expect(isToolActor('@Expert-Analyst-BATCH-1')).toBeFalse();
  });

  it('treats an unidentifiable actor as NOT a tool', () => {
    // Deliberate: an actor we cannot name is better offered and ignored than
    // silently withheld from a list the user is choosing from.
    expect(isToolActor(null)).toBeFalse();
    expect(isToolActor(undefined)).toBeFalse();
    expect(isToolActor('')).toBeFalse();
  });

  it('does not match a hash that is not the prefix', () => {
    expect(isToolActor('@Agent#1')).toBeFalse();
  });
});

/**
 * The '#'-prefix rule and the human role, on their own.
 *
 * MOVED HERE WITH THE CODE. These assertions used to live beside a second copy
 * of the predicates under `console/inspector/team-panel/tool-actors.ts`; they
 * are what keeps the inspector's member list, the Member dropdown and the
 * hierarchy graph filtering the SAME actors, so they belong to the one module
 * all of them now ask.
 */
describe('tool actors (moved from the inspector)', () => {
  describe('isToolNode', () => {
    it('recognises the canonical Knowledge Graph actor', () => {
      // The exact name the backend emits (KG_ACTOR_NAME); if this stops being a
      // tool the graph pane gains a member that cannot speak.
      expect(isToolNode({ actorName: '#KnowledgeGraphTool' })).toBe(true);
    });

    it('does not treat an ordinary agent name as a tool', () => {
      expect(isToolNode({ actorName: 'Manager-Supervisor-0' })).toBe(false);
    });

    it('does not treat a name containing a later # as a tool', () => {
      // The marker is a PREFIX. A '#' anywhere else is part of the name.
      expect(isToolNode({ actorName: 'Agent#2' })).toBe(false);
    });

    it('survives a missing actorName rather than throwing', () => {
      // `actorName` is typed `string` but arrives off the wire. A throw here
      // would empty the whole member list over one malformed frame.
      const undefinedName = { actorName: undefined } as unknown as {
        actorName: string;
      };
      const nullName = { actorName: null } as unknown as { actorName: string };
      expect(isToolNode(undefinedName)).toBe(false);
      expect(isToolNode(nullName)).toBe(false);
    });
  });

  describe('toolLabel', () => {
    it('strips the marker prefix', () => {
      expect(toolLabel({ actorName: '#KnowledgeGraphTool' })).toBe(
        'KnowledgeGraphTool',
      );
    });

    it('strips exactly one #, so a tool named "#odd" keeps its own hash', () => {
      expect(toolLabel({ actorName: '##odd' })).toBe('#odd');
    });

    it('returns a non-tool name unchanged', () => {
      expect(toolLabel({ actorName: 'Researcher' })).toBe('Researcher');
    });

    it('returns the empty string for a missing actorName', () => {
      const missing = { actorName: undefined } as unknown as {
        actorName: string;
      };
      expect(toolLabel(missing)).toBe('');
    });
  });

  describe('isHumanNode', () => {
    it("reads the graph fold's isUserProxy stamp", () => {
      expect(isHumanNode({ isUserProxy: true })).toBe(true);
    });

    it('rejects a node stamped as no user proxy', () => {
      expect(isHumanNode({ isUserProxy: false })).toBe(false);
    });

    it('rejects a node with no stamp at all', () => {
      expect(isHumanNode({})).toBe(false);
    });

    it('ignores the role: a Human-role node stamped false is not a human', () => {
      const node = { role: HUMAN_ROLE, isUserProxy: false };
      expect(isHumanNode(node)).toBe(false);
    });
  });

  describe('isSeatNode', () => {
    it('is a user proxy that is not the entry point', () => {
      expect(isSeatNode({ isUserProxy: true, isEntryPoint: false })).toBe(true);
      expect(isSeatNode({ isUserProxy: true })).toBe(true);
    });

    it('is not the entry point', () => {
      expect(isSeatNode({ isUserProxy: true, isEntryPoint: true })).toBe(false);
    });

    it('is not an agent', () => {
      expect(isSeatNode({ isUserProxy: false, isEntryPoint: false })).toBe(false);
      expect(isSeatNode({})).toBe(false);
    });
  });
});

describe('isHuman', () => {
  it('recognises a user proxy whatever its catalog role', () => {
    expect(isHuman({ is_user_proxy: true, role: 'HumanSupport' })).toBe(true);
  });

  it('falls back on the Human role when the flag is absent (an older log)', () => {
    expect(isHuman({ role: 'Human' })).toBe(true);
  });

  it('takes the flag at its word: false with role Human is NOT a human (??, not ||)', () => {
    expect(isHuman({ is_user_proxy: false, role: 'Human' })).toBe(false);
  });

  it('rejects an agent role with no flag', () => {
    expect(isHuman({ role: 'Manager' })).toBe(false);
  });
});

describe('isSeat', () => {
  const ENTRY = '@Operator';

  it('is a human whose name is not the entry point', () => {
    expect(
      isSeat({ name: '@HumanSupport', role: 'HumanSupport', is_user_proxy: true }, ENTRY),
    ).toBe(true);
    expect(isSeat({ name: '@Human', role: 'Human' }, ENTRY)).toBe(true);
  });

  it('is not the entry point', () => {
    expect(isSeat({ name: '@Operator', role: 'Operator', is_user_proxy: true }, ENTRY)).toBe(
      false,
    );
  });

  it('is never a non-human', () => {
    expect(isSeat({ name: '@Manager', role: 'Manager' }, ENTRY)).toBe(false);
    expect(isSeat({ name: '@Manager', role: 'Human', is_user_proxy: false }, ENTRY)).toBe(
      false,
    );
  });
});

describe('entryPointName', () => {
  it("returns the team's entry point when the server sends it", () => {
    expect(entryPointName({ entry_point: { name: '@Operator', role: 'Operator' } })).toBe(
      '@Operator',
    );
  });

  it('falls back to @Human with no team', () => {
    expect(entryPointName(null)).toBe('@Human');
  });

  it('falls back to @Human when the key is absent (an older server)', () => {
    expect(entryPointName({})).toBe('@Human');
  });

  it('falls back to @Human on an explicit null', () => {
    expect(entryPointName({ entry_point: null })).toBe('@Human');
  });

  it('falls back to the one constant', () => {
    expect(entryPointName(null)).toBe(ENTRY_POINT_NAME);
  });
});

describe('defaultRecipientName', () => {
  const node = (actorName: string, name: string, parentId = '', isEntryPoint = false) => ({
    actorName,
    name,
    parentId,
    isEntryPoint,
  });

  it('routes to the child of the node stamped as the entry point', () => {
    const nodes = [
      node('@Operator', 'op-id', '', true),
      node('@Assistant', 'a-id', 'other'),
      node('@Manager', 'm-id', 'op-id'),
    ];
    expect(defaultRecipientName(nodes)).toBe('@Manager');
  });

  it('never offers the entry point itself, whatever its name', () => {
    expect(defaultRecipientName([node('@Operator', 'op-id', '', true)])).toBeNull();
  });

  it('falls back to the first candidate when no node is stamped the entry point', () => {
    const nodes = [node('@Assistant', 'a-id'), node('@Manager', 'm-id')];
    expect(defaultRecipientName(nodes)).toBe('@Assistant');
  });

  it('does not treat @Human as the entry point by name', () => {
    const nodes = [
      node('@Human', 'h-id'),
      node('@Operator', 'op-id', '', true),
      node('@Manager', 'm-id', 'op-id'),
    ];
    expect(defaultRecipientName(nodes)).toBe('@Manager');
  });
});

/**
 * The narrowing every "list of people" surface applies.
 *
 * It was written to fix the sub-agent reader (since removed, Epic 55): its
 * left-hand column dropped the tools and kept the human, so the person reading
 * it was offered their own transcript beside the agents' — the main chat.
 */
describe('isAddressableAgent', () => {
  it('offers an ordinary agent', () => {
    expect(
      isAddressableAgent({ actorName: '@Manager', isUserProxy: false }),
    ).toBeTrue();
  });

  it('withholds the human, who is not somebody to read', () => {
    expect(
      isAddressableAgent({ actorName: '@Human', isUserProxy: true }),
    ).toBeFalse();
  });

  it('withholds a tool, which is held rather than spoken to', () => {
    expect(
      isAddressableAgent({ actorName: '#VectorStore' }),
    ).toBeFalse();
  });

  it('withholds a user-proxy node whatever its actor name or role is', () => {
    // The stamp, not the name: deployments name the proxy differently
    // (`Human-Proxy-0`) and give seats custom roles (`HumanSupport`).
    expect(
      isAddressableAgent({ actorName: 'Human-Proxy-0', isUserProxy: true }),
    ).toBeFalse();
  });
});
