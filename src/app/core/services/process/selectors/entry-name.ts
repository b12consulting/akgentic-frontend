import { InjectionToken } from '@angular/core';
import { Observable } from 'rxjs';

/**
 * The open team's entry-point name, as a process-scoped stream.
 *
 * Provided by `PROCESS_PROVIDERS` as
 * `currentTeam$ → entryPointName → distinctUntilChanged`, so it emits
 * `ENTRY_POINT_NAME` until the team list arrives (or forever, on a server that
 * does not send `TeamResponse.entry_point`) and then the team's own name — and
 * nothing more on a team-list refresh that leaves that name unchanged.
 *
 * WHO READS IT. The three folds that classify actors — `RunGraphService`,
 * `GraphDataService`, `ChatService` — combine it with `log$` and STAMP the
 * answer on what they build (`Run.seat`, `NodeInterface.isUserProxy` /
 * `isEntryPoint`, the chat rule). Everything downstream reads those stamps. A
 * component that needs the entry point and holds no node or run injects this.
 *
 * It EMITS AT SUBSCRIPTION (`currentTeam$` is replayed), which `combineLatest`
 * relies on; a spec that provides it must do the same (`of('@Human')`).
 *
 * Declared here rather than in `actor-kind.ts`, which stays pure and
 * Angular-free.
 */
export const ENTRY_NAME = new InjectionToken<Observable<string>>('ENTRY_NAME');
