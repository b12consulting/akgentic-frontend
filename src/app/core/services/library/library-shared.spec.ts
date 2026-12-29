import { makeSkill } from '../../../../testing/library-builders';
import { LibraryScope, SHARED_OWNER, SkillRecord } from '../../protocol/library.interface';
import { newerShared } from './library-shared';

describe('newerShared', () => {
  const scope: LibraryScope = {
    scope_id: 'support',
    metadata: [
      { key: 'customer', value: 'acme' },
      { key: 'case', value: '42' },
    ],
  };
  const mine = makeSkill({ id: 'mine', scope, based_on: 2, version: 9 });
  const shared = (overrides: Partial<SkillRecord> = {}): SkillRecord =>
    makeSkill({ id: 'all', owner: SHARED_OWNER, scope, version: 3, ...overrides });

  it('finds the shared skill once its version is greater', () => {
    const newer = shared();
    expect(newerShared(mine, [mine, newer])).toBe(newer);
    expect(newerShared(mine, [mine, shared({ version: 2 })])).toBeNull();
  });

  it('never finds one for a skill that is not based on a shared one', () => {
    expect(newerShared({ ...mine, based_on: null }, [shared()])).toBeNull();
  });

  it('wants the same name and the same conditions, in the same order', () => {
    const others = [
      shared({ name: 'Other' }),
      shared({ scope: { ...scope, scope_id: 'billing' } }),
      shared({ scope: { ...scope, metadata: [...scope.metadata].reverse() } }),
      shared({ scope: { ...scope, metadata: scope.metadata.slice(0, 1) } }),
      shared({ owner: 'u-1' }),
    ];
    expect(newerShared(mine, others)).toBeNull();
  });

  it('does not compare a shared skill with itself', () => {
    const itself = shared({ based_on: 1 });
    expect(newerShared(itself, [itself])).toBeNull();
  });
});
