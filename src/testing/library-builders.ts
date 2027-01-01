import { MemoryRecord, SkillRecord } from '../app/core/protocol/library.interface';

const BASE = {
  owner: 'u-1',
  scope: { scope_id: '', metadata: [] },
  author: { user_id: 'u-1', team_id: null, agent: null },
  version: 1,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-02T10:00:00Z',
};

export function makeSkill(overrides: Partial<SkillRecord> = {}): SkillRecord {
  return {
    ...BASE,
    id: 'skill-1',
    name: 'Reporting',
    description: 'Writes the weekly report',
    content: '',
    based_on: null,
    ...overrides,
  };
}

export function makeMemory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    ...BASE,
    id: 'memory-1',
    text: 'Prefers short answers',
    tag: null,
    deleted_at: null,
    ...overrides,
  };
}
