import { makeMemory, makeSkill } from '../../../../testing/library-builders';
import { searchMemories, searchSkills } from './library-search';

describe('library search', () => {
  const scope = { scope_id: 'Billing', metadata: [{ key: 'Client', value: 'Acme' }] };
  const skill = makeSkill({ id: 'hit', name: 'Reporting', description: 'Weekly summary', scope });
  const memory = makeMemory({ id: 'hit', text: 'Prefers tables', tag: 'Style', scope });
  const skills = [skill, makeSkill({ id: 'other', name: 'x', description: 'x' })];
  const memories = [memory, makeMemory({ id: 'other', text: 'x' })];

  for (const query of ['report', 'weekly', 'billing', 'client', 'acme', '  REPORTING ']) {
    it(`finds a skill by "${query}"`, () => {
      expect(searchSkills(skills, query)).toEqual([skill]);
    });
  }

  for (const query of ['tables', 'style', 'billing', 'client', 'acme', '  PREFERS ']) {
    it(`finds a memory by "${query}"`, () => {
      expect(searchMemories(memories, query)).toEqual([memory]);
    });
  }

  it('keeps everything on a blank query, and nothing without a match', () => {
    expect(searchSkills(skills, '  ')).toEqual(skills);
    expect(searchMemories(memories, '')).toEqual(memories);
    expect(searchSkills(skills, 'zzz')).toEqual([]);
    expect(searchMemories(memories, 'zzz')).toEqual([]);
  });
});
