import { LibraryScope } from '../../protocol/library.interface';

/** The conditions in use, each once and with its exact case. */
export interface ConditionsInUse {
  readonly scopeIds: readonly string[];
  /** The values of each metadata key. */
  readonly metadata: ReadonlyMap<string, readonly string[]>;
}

export function conditionsInUse(scopes: readonly LibraryScope[]): ConditionsInUse {
  const metadata = new Map<string, string[]>();
  for (const { key, value } of scopes.flatMap((scope) => scope.metadata)) {
    const values = metadata.get(key) ?? [];
    metadata.set(key, values.includes(value) ? values : [...values, value]);
  }
  const scopeIds = scopes.map((scope) => scope.scope_id).filter((id) => id !== '');
  return { scopeIds: [...new Set(scopeIds)], metadata };
}
