import { LibraryScope, MemoryRecord, SkillSummary } from '../../protocol/library.interface';

/** The skills whose name, description or conditions contain the query. */
export function searchSkills(
  skills: readonly SkillSummary[],
  query: string,
): readonly SkillSummary[] {
  return skills.filter((skill) =>
    matches([skill.name, skill.description, ...scopeTexts(skill.scope)], query),
  );
}

/** The memories whose text, tag or conditions contain the query. */
export function searchMemories(
  memories: readonly MemoryRecord[],
  query: string,
): readonly MemoryRecord[] {
  return memories.filter((memory) =>
    matches([memory.text, memory.tag ?? '', ...scopeTexts(memory.scope)], query),
  );
}

function scopeTexts(scope: LibraryScope): string[] {
  return [scope.scope_id, ...scope.metadata.flatMap(({ key, value }) => [key, value])];
}

function matches(texts: readonly string[], query: string): boolean {
  const wanted = query.trim().toLowerCase();
  return texts.some((text) => text.toLowerCase().includes(wanted));
}
