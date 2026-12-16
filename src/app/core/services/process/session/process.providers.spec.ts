import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Observable } from 'rxjs';

import { ContextService } from '../../../platform/context/context.service';
import { TeamContext } from '../../../platform/context/team.interface';
import { AkgentService } from '../../akgent.service';
import { SELECTED_AGENT_ID } from '../event/selected-agent';
import { ENTRY_NAME } from '../selectors/entry-name';
import { PROCESS_PROVIDERS } from './process.providers';

describe('PROCESS_PROVIDERS — the selection stream (Epic 56)', () => {
  it('binds SELECTED_AGENT_ID to the root AkgentService selection', () => {
    // Providers resolve lazily, so only the token and its root dependency are
    // constructed here — none of the team stack's own dependencies.
    TestBed.configureTestingModule({ providers: [...PROCESS_PROVIDERS] });
    const selected$: Observable<string | null> = TestBed.inject(SELECTED_AGENT_ID);
    const akgents = TestBed.inject(AkgentService);
    const seen: (string | null)[] = [];
    const sub = selected$.subscribe((id) => seen.push(id));

    akgents.select('agent-uuid-1', '@Researcher');
    akgents.unselect();
    sub.unsubscribe();

    // The first `null` is the BehaviorSubject's current value on subscribe.
    expect(seen).toEqual([null, 'agent-uuid-1', null]);
  });
});

describe('PROCESS_PROVIDERS — the entry-point name (Epic 66)', () => {
  function team(overrides: Partial<TeamContext> = {}): TeamContext {
    return {
      team_id: 'team-1',
      name: 'Team',
      status: 'running',
      created_at: '2026-12-16T10:00:00Z',
      updated_at: '2026-12-16T10:00:00Z',
      config_name: 'Team',
      ...overrides,
    };
  }

  let currentTeam$: BehaviorSubject<TeamContext | null>;
  let seen: string[];

  beforeEach(() => {
    currentTeam$ = new BehaviorSubject<TeamContext | null>(null);
    TestBed.configureTestingModule({
      providers: [
        ...PROCESS_PROVIDERS,
        { provide: ContextService, useValue: { currentTeam$ } },
      ],
    });
    seen = [];
  });

  function watch(): () => void {
    const sub = TestBed.inject(ENTRY_NAME).subscribe((name) => seen.push(name));
    return () => sub.unsubscribe();
  }

  it('emits @Human at once, before the team list has arrived', () => {
    const stop = watch();
    stop();
    expect(seen).toEqual(['@Human']);
  });

  it("emits @Human for a team without entry_point, then the team's own name", () => {
    const stop = watch();
    currentTeam$.next(team());
    currentTeam$.next(team({ entry_point: { name: '@Operator', role: 'Operator' } }));
    stop();
    // `null` and a team without the field both name @Human: one emission.
    expect(seen).toEqual(['@Human', '@Operator']);
  });

  it('does not re-emit on a team-list refresh that keeps the same entry point', () => {
    const stop = watch();
    const entry_point = { name: '@Operator', role: 'Operator' };
    currentTeam$.next(team({ entry_point }));
    // A refresh builds a NEW team object (status flipped, description set),
    // which `currentTeam$` emits — the name under it has not changed.
    currentTeam$.next(team({ entry_point: { ...entry_point }, status: 'stopped' }));
    currentTeam$.next(team({ entry_point: { ...entry_point }, description: 'refreshed' }));
    stop();
    expect(seen).toEqual(['@Human', '@Operator']);
  });
});
