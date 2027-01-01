/**
 * The `/library` API: the skills and memories agents load for a user.
 *
 * Fields are `snake_case` and dates are ISO strings, as on the wire.
 */
export type LibraryKind = 'skills' | 'memories';

/** The `owner` of a record every user can read. */
export const SHARED_OWNER = '_shared';

/** Where a record applies. An empty scope applies everywhere. */
export interface LibraryScope {
  /** `''` = no condition. */
  scope_id: string;
  /** `[]` = no condition. The order matters. */
  metadata: { key: string; value: string }[];
}

export interface LibraryAuthor {
  user_id: string;
  team_id: string | null;
  /** `null` = written by a person. */
  agent: string | null;
}

interface LibraryRecordBase {
  id: string;
  owner: string;
  scope: LibraryScope;
  author: LibraryAuthor;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface MemoryRecord extends LibraryRecordBase {
  text: string;
  tag: string | null;
  /** Set when an agent deleted the memory. The user can still restore it. */
  deleted_at: string | null;
}

export interface SkillRecord extends LibraryRecordBase {
  name: string;
  description: string;
  content: string;
  /** The version of the shared skill this one was copied from, if any. */
  based_on: number | null;
}

/** What the list of skills returns: everything but the content. */
export type SkillSummary = Omit<SkillRecord, 'content'>;

/** The full record of each kind. */
export interface LibraryRecords {
  skills: SkillRecord;
  memories: MemoryRecord;
}

type SkillFields = Pick<SkillRecord, 'name' | 'description' | 'content' | 'scope'>;
type MemoryFields = Pick<MemoryRecord, 'text' | 'tag' | 'scope'>;

/** The body of a creation. Only a skill can be shared. */
export interface LibraryCreates {
  skills: SkillFields & { shared?: boolean };
  memories: MemoryFields;
}

/** The body of an update. A stale `expected_version` is answered by a 409. */
export interface LibraryUpdates {
  skills: SkillFields & { expected_version: number };
  memories: MemoryFields & { expected_version: number };
}

export interface LibraryRestore {
  version: number;
  expected_version: number;
}

export interface SkillImportResult {
  imported: string[];
  skipped: { name: string; reason: string }[];
}
