import { SHARED_OWNER, SkillSummary } from '../../protocol/library.interface';
import { pathKey } from './library-filters';

/**
 * The shared skill that changed since this personal version of it, or `null`.
 * It has the same name and the same conditions.
 */
export function newerShared(
  { owner, name, scope, based_on }: SkillSummary,
  skills: readonly SkillSummary[],
): SkillSummary | null {
  if (owner === SHARED_OWNER || based_on === null) return null;
  return (
    skills.find(
      (skill) =>
        skill.owner === SHARED_OWNER &&
        skill.version > based_on &&
        skill.name === name &&
        skill.scope.scope_id === scope.scope_id &&
        pathKey(skill.scope.metadata) === pathKey(scope.metadata),
    ) ?? null
  );
}
