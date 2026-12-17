import { ComponentFixture, TestBed, fakeAsync, flush, flushMicrotasks, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { MentionDirective } from 'angular-mentions';
import { MessageService } from 'primeng/api';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';

import { ProcessUserInputComponent } from './user-input.component';
import { ApiService } from '../../../../platform/http/api.service';
import { ConfigService } from '../../../../platform/config/config.service';
import { HttpError, NetworkError } from '../../../../platform/http/fetch.service';
import { ChatService } from '../../../../services/process/selectors/chat.selector';
import { ContextService } from '../../../../platform/context/context.service';
import { GraphDataService } from '../../../../services/process/selectors/graph.selector';
import { IngestionService } from '../../../../services/process/event/ingestion.service';
import {
  TeamTokenTotals,
  TokenUsageSelector,
} from '../../../../services/process/selectors/token-usage.selector';
import {
  ActorAddress,
  CommandArg,
  CommandDescriptor,
} from '../../../../protocol/message.types';
import { NodeInterface } from '../../../../services/process/models/types';
import { makeAgentNameUserFriendly } from '../../../../shared/util/util';

import {
  provideTranslateTesting,
  setTestTranslations,
} from '../../../../../../testing/i18n-testing';

function makeAddress(overrides: Partial<ActorAddress> = {}): ActorAddress {
  return {
    __actor_address__: true,
    name: '@Agent',
    role: 'Worker',
    agent_id: 'agent-1',
    squad_id: 'squad-1',
    ...overrides,
  };
}

function makeNode(overrides: Partial<NodeInterface> = {}): NodeInterface {
  return {
    name: 'agent-uuid-1',
    role: 'Worker',
    actorName: '@Worker',
    parentId: 'parent-1',
    squadId: 'squad-1',
    symbol: 'circle',
    category: 0,
    isUserProxy: false,
    isEntryPoint: false,
    description: '',
    ...overrides,
  };
}

describe('ProcessUserInputComponent', () => {
  let component: ProcessUserInputComponent;
  let fixture: ComponentFixture<ProcessUserInputComponent>;
  let apiServiceSpy: jasmine.SpyObj<ApiService>;
  let chatServiceMock: any;
  // Story 33-1: the stub counts reads of `currentTeamRunning$` through a getter
  // so AC #8 ("run state consulted once") is directly assertable, and carries
  // the `restoreTeamAndAwait` double the restore-then-send path calls.
  let runningSubject: BehaviorSubject<boolean>;
  let runStateReads: number;
  let contextServiceStub: {
    readonly currentTeamRunning$: BehaviorSubject<boolean>;
    restoreTeamAndAwait: jasmine.Spy<
      (teamId: string, timeoutMs?: number) => Promise<void>
    >;
  };
  let messageServiceSpy: jasmine.SpyObj<MessageService>;
  let ingestionInitSpy: jasmine.Spy;
  let nodesSubject: BehaviorSubject<NodeInterface[]>;
  // Story 17-3: the service now exposes a `commands` PerAgentStore keyed by
  // agent_id. The stub holds a plain agent_id → descriptors map and a
  // `snapshot(id)` reader matching the real store's synchronous getter shape.
  let commandsById: Record<string, CommandDescriptor[]>;
  // The composer's token line reads the team-scoped TokenUsageSelector. The
  // double is a bare subject so a spec can put the team at zero (a team that
  // has not run) or at real figures without going through the ingestion stack.
  let teamTotals$: BehaviorSubject<TeamTokenTotals>;

  beforeEach(async () => {
    apiServiceSpy = jasmine.createSpyObj('ApiService', ['sendMessage', 'sendMessageFromTo']);
    apiServiceSpy.sendMessage.and.returnValue(Promise.resolve());
    apiServiceSpy.sendMessageFromTo.and.returnValue(Promise.resolve());

    chatServiceMock = {
      messages$: new BehaviorSubject<any[]>([]),
      loadingProcess$: new BehaviorSubject<boolean>(false),
      // Story 19-1 (ADR-016 §Decision 1): just-sent side channel.
      emitJustSent: jasmine.createSpy('emitJustSent'),
    };

    // sendMessage() reads currentTeamRunning$.value once to decide whether a
    // restore is needed (Story 33-1). Default to running=true so the restore
    // branch does not fire in the routing tests.
    runningSubject = new BehaviorSubject<boolean>(true);
    runStateReads = 0;
    contextServiceStub = {
      get currentTeamRunning$(): BehaviorSubject<boolean> {
        runStateReads++;
        return runningSubject;
      },
      restoreTeamAndAwait: jasmine
        .createSpy('restoreTeamAndAwait')
        .and.returnValue(Promise.resolve()),
    };

    messageServiceSpy = jasmine.createSpyObj('MessageService', ['add', 'clear']);

    nodesSubject = new BehaviorSubject<NodeInterface[]>([]);

    teamTotals$ = new BehaviorSubject<TeamTokenTotals>({
      totalSent: 0,
      totalReceived: 0,
      totalCacheRead: 0,
      totalCacheWrite: 0,
      totalCostUsd: 0,
    });

    const graphDataService = {
      nodes$: nodesSubject,
    };

    commandsById = {};
    // Story 33-1 AC #11: `init` exists on the double purely so the spec can
    // prove the restore-then-send path never re-runs ingestion.
    ingestionInitSpy = jasmine.createSpy('init');
    const ingestionServiceStub = {
      init: ingestionInitSpy,
      commands: {
        snapshot: (id: string): CommandDescriptor[] | undefined =>
          commandsById[id],
      },
    };

    await TestBed.configureTestingModule({
      imports: [FormsModule, ProcessUserInputComponent],
      providers: [
        provideTranslateTesting(),
        { provide: ApiService, useValue: apiServiceSpy },
        { provide: ChatService, useValue: chatServiceMock },
        { provide: ContextService, useValue: contextServiceStub },
        { provide: GraphDataService, useValue: graphDataService },
        { provide: IngestionService, useValue: ingestionServiceStub },
        { provide: MessageService, useValue: messageServiceSpy },
        { provide: TokenUsageSelector, useValue: { teamTotals$ } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ProcessUserInputComponent);
    component = fixture.componentInstance;
    component.processId = 'test-team-id';
    fixture.detectChanges();
  });

  /** A restore double the spec releases by hand, so "before"/"after the
   *  restore resolves" is observable rather than inferred. */
  function deferredRestore(): { release: () => void } {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    contextServiceStub.restoreTeamAndAwait.and.returnValue(pending);
    return { release };
  }

  function timeoutError(): Error {
    // Shape of the rxjs `timeout(ms)` rejection: an Error named TimeoutError,
    // NOT an HttpError — so nothing else in the app has toasted it.
    const err = new Error('Timeout has occurred');
    err.name = 'TimeoutError';
    return err;
  }

  /**
   * The send control. It is a plain `<button>` since the console redesign
   * turned it into a 34px circle, so `disabled` is the DOM property rather than
   * a PrimeNG input — every existing `submitButton().disabled` assertion below
   * still reads the same thing about the same control.
   */
  function submitButton(): HTMLButtonElement {
    return fixture.nativeElement.querySelector('.send-button');
  }

  /** The key behind the send control's accessible name. With the no-op loader
   *  the key is echoed, so this is the label assertion without pinning copy. */
  function sendLabelKey(): string | null {
    return submitButton().getAttribute('aria-label');
  }

  /** The busy affordance the PrimeNG `[loading]` input used to render. */
  function sendShowsSpinner(): boolean {
    return fixture.nativeElement.querySelector('.send-button .send-spinner') !== null;
  }

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('renders send as a glyph-only control that still has an accessible name', () => {
    // The labelled p-button became a circle, which is the one restyle that can
    // silently delete a control's name. The glyph and the name are asserted
    // together because either alone would pass while the control was unusable
    // to anything that is not a pointer.
    expect(submitButton()).toBeTruthy();
    expect(submitButton().querySelector('.send-glyph')).not.toBeNull();
    expect(sendLabelKey()).toBe('chat.input.send');
    expect(submitButton().getAttribute('title')).toBe('chat.input.send');
  });

  describe('dropdown population from nodes$', () => {
    it('should populate dropdown with @-named agents minus @Human', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Manager' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Developer' }),
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
      ]);

      expect(component.dropdownAgents.length).toBe(2);
      expect(component.dropdownAgents.map(a => a.value)).toEqual(['@Manager', '@Developer']);
      expect(component.dropdownAgents.map(a => a.value)).not.toContain('@Human');
    });

    it('should populate mentionItems with same filter as dropdown', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Manager' }),
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
      ]);

      expect(component.mentionItems.length).toBe(1);
      expect(component.mentionItems[0].actorName).toBe('@Manager');
    });

    it('should remove fired agent from selectedAgents when nodes$ emits updated list', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager' }),
        makeNode({ name: 'dev-1', actorName: '@Developer' }),
      ]);

      component.selectedAgents = ['@Manager', '@Developer'];

      // Fire @Developer by emitting nodes without it
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager' }),
      ]);

      expect(component.selectedAgents).toEqual(['@Manager']);
    });

    it('should exclude nodes without @ prefix from dropdown', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager' }),
        makeNode({ name: 'sys-1', actorName: 'system-process' }),
      ]);

      expect(component.dropdownAgents.length).toBe(1);
      expect(component.dropdownAgents[0].value).toBe('@Manager');
    });
  });

  describe('sendMessage()', () => {
    it('should not send when input is empty', async () => {
      component.userInput = '';
      await component.sendMessage();
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
    });

    it('should not send when input is whitespace only', async () => {
      component.userInput = '   ';
      await component.sendMessage();
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
    });

    it('should broadcast when no agents selected (default)', async () => {
      component.userInput = 'hello everyone';
      component.selectedAgents = [];

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id',
        'hello everyone',
      );
    });

    it('should send to single selected agent via dropdown', async () => {
      component.selectedAgents = ['@Manager'];
      component.userInput = 'hello manager';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id',
        'hello manager',
        '@Manager',
      );
    });

    it('should send to multiple selected agents via dropdown', async () => {
      component.selectedAgents = ['@Manager', '@Developer'];
      component.userInput = 'hello team';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(2);
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledWith(
        'test-team-id',
        'hello team',
        '@Manager',
      );
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledWith(
        'test-team-id',
        'hello team',
        '@Developer',
      );
    });

    it('should clear userInput after sending', async () => {
      component.userInput = 'will be cleared';
      component.selectedAgents = [];
      await component.sendMessage();
      expect(component.userInput).toBe('');
    });

    it('should persist dropdown selection across multiple sends', async () => {
      component.selectedAgents = ['@Manager'];
      component.userInput = 'first message';

      await component.sendMessage();

      expect(component.selectedAgents).toEqual(['@Manager']);

      component.userInput = 'second message';
      apiServiceSpy.sendMessage.calls.reset();
      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id',
        'second message',
        '@Manager',
      );
      expect(component.selectedAgents).toEqual(['@Manager']);
    });

    it('@mention text in input should NOT affect API call target', async () => {
      // Populate mentionItems so there IS an agent name in the text
      component.mentionItems = [
        { name: 'Manager [Manager]', actorName: '@Manager', agentId: 'mgr-1' },
      ];
      // No dropdown selection
      component.selectedAgents = [];
      component.userInput = 'hey Manager [Manager] do this';

      await component.sendMessage();

      // Should broadcast, NOT route to @Manager -- text matching is removed
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id',
        'hey Manager [Manager] do this',
      );
    });
  });

  describe('Send-to echo indicator (Story 4-11)', () => {
    it('should hide the indicator when no agent is selected (broadcast case)', () => {
      component.selectedAgents = [];
      fixture.detectChanges();

      const indicator = fixture.nativeElement.querySelector('.reply-indicator');
      expect(indicator).toBeNull();
    });

    // T3. The recipients are a PARAMETER of this string, and the key-echoing
    // test loader substitutes nothing — so an assertion that the names reached
    // the indicator would pass on an empty indicator. These two register a
    // synthetic template so the parameter is what is actually being read.
    // `<< >>` marks it as not-the-shipped-copy.
    it('should render the indicator with a single-agent label when one is selected', () => {
      setTestTranslations({ chat: { input: { sendToPrefix: '<<to:{{agents}}>>' } } });
      component.selectedAgents = ['@Manager'];
      fixture.detectChanges();

      const indicator = fixture.nativeElement.querySelector('.reply-indicator');
      expect(indicator).toBeTruthy();
      expect(indicator.textContent).toContain('<<to:');
      expect(indicator.textContent).toContain('Manager');
    });

    it('should render the indicator with a comma-joined label when multiple are selected', () => {
      setTestTranslations({ chat: { input: { sendToPrefix: '<<to:{{agents}}>>' } } });
      component.selectedAgents = ['@Manager', '@Developer'];
      fixture.detectChanges();

      expect(component.selectedAgentsDisplay).toContain('Manager');
      expect(component.selectedAgentsDisplay).toContain('Developer');
      expect(component.selectedAgentsDisplay).toContain(',');

      const indicator = fixture.nativeElement.querySelector('.reply-indicator');
      expect(indicator).toBeTruthy();
      // The joined list reached the template through the parameter, not by the
      // component building a sentence around it.
      expect(indicator.textContent).toContain('<<to:@Manager, @Developer>>');
    });

    it('clearSendTo() should empty selectedAgents', () => {
      component.selectedAgents = ['@Manager', '@Developer'];
      component.clearSendTo();
      expect(component.selectedAgents).toEqual([]);
    });

    it('the `×` button in the indicator should clear selectedAgents', () => {
      component.selectedAgents = ['@Manager'];
      fixture.detectChanges();

      const closeBtn = fixture.nativeElement.querySelector(
        '.reply-indicator .reply-indicator-close',
      );
      expect(closeBtn).toBeTruthy();
      closeBtn.click();
      fixture.detectChanges();

      expect(component.selectedAgents).toEqual([]);
      const indicatorAfter = fixture.nativeElement.querySelector('.reply-indicator');
      expect(indicatorAfter).toBeNull();
    });

    it('component should NOT expose legacy reply-context API', () => {
      // Retired by Story 4-11 — these fields/methods are gone.
      expect((component as any).replyContext).toBeUndefined();
      expect((component as any).replyContextDisplayName).toBeUndefined();
      expect((component as any).clearReplyContext).toBeUndefined();
    });
  });

  describe('"Send as" dropdown population (Story 7-1)', () => {
    it('initializes humanAgents / humanAgentOptions / selectedSender to defaults', () => {
      expect(component.humanAgents).toEqual([]);
      expect(component.humanAgentOptions).toEqual([]);
      expect(component.selectedSender).toBeNull();
    });

    it('populates humanAgents with every user-proxy node (Story 7-3)', () => {
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
      ]);

      // Story 7-3: @Human is now INCLUDED alongside other human-role nodes.
      expect(component.humanAgents.length).toBe(3);
      expect(component.humanAgents.map((n) => n.actorName)).toEqual([
        '@Support',
        '@Operator',
        '@Human',
      ]);
      expect(component.humanAgentOptions.map((o) => o.value)).toEqual([
        '@Support',
        '@Operator',
        '@Human',
      ]);
      // Labels come from makeAgentNameUserFriendly (passes @Support through
      // as-is since there is no '-' role segment).
      expect(component.humanAgentOptions[0].label).toBe('@Support');
    });

    it('includes the entry-point @Human, a user proxy (Story 7-3)', () => {
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);

      // Story 7-3 (AC #1, AC #2): the @Human entry point is a first-class
      // selectable sender. The filter reads the isUserProxy stamp only.
      expect(component.humanAgents.length).toBe(2);
      expect(component.humanAgents.map((n) => n.actorName)).toContain('@Human');
      expect(component.humanAgents.map((n) => n.actorName)).toContain('@Support');
      expect(component.humanAgentOptions.map((o) => o.value)).toContain('@Human');
      // AC #2: label for @Human uses the friendly helper, not a hard-coded string.
      const humanOpt = component.humanAgentOptions.find((o) => o.value === '@Human');
      expect(humanOpt).toBeTruthy();
      expect(humanOpt!.label).toBe(makeAgentNameUserFriendly('@Human'));
    });

    it('offers a custom-role seat in Send as; Send to drops only the entry point (Epic 66)', () => {
      nodesSubject.next([
        makeNode({
          name: 'op-1',
          actorName: '@Operator',
          role: 'Operator',
          isUserProxy: true,
          isEntryPoint: true,
        }),
        makeNode({
          name: 'hs-1',
          actorName: '@HumanSupport',
          role: 'HumanSupport',
          isUserProxy: true,
        }),
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Manager' }),
      ]);

      // Send as: every user-proxy node, whatever its catalog role.
      expect(component.humanAgentOptions.map((o) => o.value)).toEqual([
        '@Operator',
        '@HumanSupport',
      ]);
      // Send to / mentions: everybody but the node stamped the entry point —
      // the seat is somebody the user can address.
      expect(component.dropdownAgents.map((o) => o.value)).toEqual([
        '@HumanSupport',
        '@Manager',
      ]);
      expect(component.mentionItems.map((m) => m.actorName)).toEqual([
        '@HumanSupport',
        '@Manager',
      ]);
    });

    it('excludes nodes that are not user proxies', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Manager' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);

      expect(component.humanAgents.length).toBe(0);
      expect(component.humanAgentOptions.length).toBe(0);
    });
  });

  /**
   * DISABLED, NOT ABSENT — the deliberate change, and the reason it is worth a
   * describe block of its own.
   *
   * The threshold itself is Story 7-3's and is unchanged: a team with fewer
   * than two humans has nothing to choose between. What changed is what that
   * means on screen. The control used to be gated out of the DOM, so the
   * composer had a different SHAPE on a single-human deployment — the settings
   * sat in different places for a reason the user could not see, and "can I
   * send as somebody else here?" had no answer at all. The pill now always
   * renders and reports whether it is available.
   */
  describe('showSendAs / showSendTo — the pills can be switched off', () => {
    const humans = () => [
      makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
      makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
    ];

    function render(flags: { sendAs: boolean; sendTo: boolean }): void {
      const config = TestBed.inject(ConfigService);
      spyOnProperty(config, 'showSendAs').and.returnValue(flags.sendAs);
      spyOnProperty(config, 'showSendTo').and.returnValue(flags.sendTo);
      nodesSubject.next(humans());
      fixture.detectChanges();
    }

    const pills = () => fixture.nativeElement.querySelectorAll('.composer-pill');
    const sendAs = () => fixture.nativeElement.querySelector('p-select');
    const sendTo = () => fixture.nativeElement.querySelector('p-multiselect');

    it('shows both by default', () => {
      render({ sendAs: true, sendTo: true });

      expect(pills().length).toBe(2);
      expect(sendAs()).not.toBeNull();
      expect(sendTo()).not.toBeNull();
    });

    it('drops only "Send as" when it is switched off', () => {
      render({ sendAs: false, sendTo: true });

      expect(pills().length).toBe(1);
      expect(sendAs()).toBeNull();
      expect(sendTo()).not.toBeNull();
    });

    it('drops only "Send to" when it is switched off', () => {
      render({ sendAs: true, sendTo: false });

      expect(pills().length).toBe(1);
      expect(sendAs()).not.toBeNull();
      expect(sendTo()).toBeNull();
    });

    it('keeps the send button with both switched off', () => {
      render({ sendAs: false, sendTo: false });

      expect(pills().length).toBe(0);
      expect(submitButton()).not.toBeNull();
    });
  });

  describe('"Send as" availability (Story 7-1, restyled)', () => {
    function sendAsPill(): HTMLElement {
      return fixture.nativeElement.querySelector('.composer-pill');
    }

    it('renders but is unavailable when there are no humans at all', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
      ]);
      fixture.detectChanges();

      expect(component.canChooseSender).toBeFalse();
      expect(sendAsPill()).not.toBeNull();
      expect(sendAsPill().classList).toContain('composer-pill--disabled');
    });

    it('renders but is unavailable for a solo @Human (Story 7-3)', () => {
      // Story 7-3: humans INCLUDE @Human, so one of them is nothing to choose
      // between — the entry point is already the sender.
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
      ]);
      fixture.detectChanges();

      expect(component.canChooseSender).toBeFalse();
      expect(sendAsPill().classList).toContain('composer-pill--disabled');
    });

    it('the composer keeps its shape either way', () => {
      // The whole point of disabling rather than removing: the row's controls
      // must not move between deployments.
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
      ]);
      fixture.detectChanges();
      const soloShape = Array.from(
        fixture.nativeElement.querySelector('.button-group').children,
      ).map((node) => (node as HTMLElement).className);

      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);
      fixture.detectChanges();
      const multiShape = Array.from(
        fixture.nativeElement.querySelector('.button-group').children,
      ).map((node) => (node as HTMLElement).className.replace(' composer-pill--disabled', ''));

      expect(multiShape).toEqual(soloShape.map((c) => c.replace(' composer-pill--disabled', '')));
    });

    it('becomes available at 2 humans INCLUDING @Human (Story 7-3)', () => {
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);
      fixture.detectChanges();

      expect(component.canChooseSender).toBeTrue();
      expect(sendAsPill().classList).not.toContain('composer-pill--disabled');
      expect(fixture.nativeElement.querySelector('p-select')).not.toBeNull();
      expect(component.humanAgentOptions.length).toBe(2);
      expect(component.humanAgentOptions.map((o) => o.value)).toContain('@Human');
      expect(component.humanAgentOptions.map((o) => o.value)).toContain('@Support');
    });

    it('picking an option sets selectedSender to the option value', () => {
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
      ]);
      fixture.detectChanges();

      component.selectedSender = '@Support';
      fixture.detectChanges();

      expect(component.selectedSender).toBe('@Support');
    });

  });

  describe('"Send as" routing (Story 7-2)', () => {
    beforeEach(() => {
      // 2 non-entry-point humans so the dropdown would be visible
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
    });

    it('Priority 1: sender + recipients -> sendMessageFromTo per recipient (AC #1)', async () => {
      component.selectedSender = '@Support';
      component.selectedAgents = ['@Manager', '@Developer'];
      component.userInput = 'hello';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledTimes(2);
      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledWith(
        'test-team-id', '@Support', '@Manager', 'hello',
      );
      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledWith(
        'test-team-id', '@Support', '@Developer', 'hello',
      );
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('');
    });

    it('Priority 2: sender, no recipient, non-empty dropdownAgents -> first dropdown agent (AC #2)', async () => {
      // Override the beforeEach roster with workers only so dropdownAgents[0]
      // is @Manager (the "typical supervisor" case from AC #2). The current
      // dropdown filter (Story 3-1) excludes only the entry-point @Human; any
      // other @-prefixed node — including humans like @Support — would
      // otherwise land in dropdownAgents and shadow the worker at index 0.
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
      // selectedSender is set AFTER the emission, so the clear-on-count-drop
      // logic (which runs inside the nodes$ subscription) doesn't see it.
      component.selectedSender = '@Support';
      component.selectedAgents = [];
      component.userInput = 'first-agent auto-target';

      // sanity-check the expected first entry.
      expect(component.dropdownAgents[0].value).toBe('@Manager');

      await component.sendMessage();

      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledOnceWith(
        'test-team-id', '@Support', '@Manager', 'first-agent auto-target',
      );
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('');
    });

    it('Priority 2 edge case: sender, no recipient, empty dropdownAgents -> no send, input preserved (AC #3)', async () => {
      // Emit a roster with 2 humans but NO worker agents in the Send-to dropdown.
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
      ]);
      // Force the edge case by emptying dropdownAgents directly:
      component.dropdownAgents = [];
      component.selectedSender = '@Support';
      component.selectedAgents = [];
      component.userInput = 'orphan sender';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('orphan sender');
    });

    it('Priority 3: no sender + recipients -> sendMessage per recipient (AC #4, Story 3-1 preserved)', async () => {
      component.selectedSender = null;
      component.selectedAgents = ['@Manager', '@Developer'];
      component.userInput = 'hello team';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(2);
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledWith(
        'test-team-id', 'hello team', '@Manager',
      );
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledWith(
        'test-team-id', 'hello team', '@Developer',
      );
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(component.userInput).toBe('');
    });

    it('Priority 4: no sender + no recipient -> broadcast (AC #5, Story 3-1 preserved)', async () => {
      component.selectedSender = null;
      component.selectedAgents = [];
      component.userInput = 'broadcast hello';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'broadcast hello',
      );
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(component.userInput).toBe('');
    });

    it('empty input guard runs first across all priorities (AC #6)', async () => {
      component.selectedSender = '@Support';
      component.selectedAgents = ['@Manager'];
      component.userInput = '   '; // whitespace only

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(component.userInput).toBe('   ');
    });

    it('Priority 1: @Human as sender routes via sendMessageFromTo (Story 7-3)', async () => {
      component.selectedSender = '@Human';
      component.selectedAgents = ['@Manager'];
      component.userInput = 'hello from human';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledOnceWith(
        'test-team-id', '@Human', '@Manager', 'hello from human',
      );
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('');
    });

    it('Priority 2: @Human as sender with no recipient auto-targets first dropdown agent (Story 7-3)', async () => {
      component.selectedSender = '@Human';
      component.selectedAgents = [];
      component.userInput = 'auto-target from @Human';

      await component.sendMessage();

      const firstDropdownAgent = component.dropdownAgents[0]?.value;
      expect(firstDropdownAgent).toBeTruthy();
      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledOnceWith(
        'test-team-id', '@Human', firstDropdownAgent!, 'auto-target from @Human',
      );
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('');
    });
  });

  describe('"Send as" dynamic state (Story 7-2)', () => {
    it('clears selectedSender when the selected sender is fired (AC #7)', () => {
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'thi-1', actorName: '@Third', role: 'Human', isUserProxy: true }),
      ]);
      component.selectedSender = '@Support';

      // Fire @Support by emitting a roster without it (count stays >= 2).
      nodesSubject.next([
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'thi-1', actorName: '@Third', role: 'Human', isUserProxy: true }),
      ]);

      expect(component.selectedSender).toBeNull();
      expect(component.humanAgents.length).toBe(2);
    });

    it('clears selectedSender when human count drops below 2 (AC #8)', () => {
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
      ]);
      component.selectedSender = '@Support';

      // Drop to 1 non-entry-point human.
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);

      expect(component.selectedSender).toBeNull();
      expect(component.humanAgents.length).toBe(1);
    });

    it('preserves selectedSender when the selection still exists and count >= 2', () => {
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'thi-1', actorName: '@Third', role: 'Human', isUserProxy: true }),
      ]);
      component.selectedSender = '@Support';

      // Fire an unrelated human -> @Support stays selected.
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
      ]);

      expect(component.selectedSender).toBe('@Support');
    });

    it('does not resurrect a cleared selectedSender when count recovers', () => {
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
      ]);
      component.selectedSender = '@Support';

      // Drop below 2 -> selection cleared.
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);
      expect(component.selectedSender).toBeNull();

      // Recover to 2 humans -> selection STAYS null (user must repick).
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
      ]);
      expect(component.selectedSender).toBeNull();
    });

    it('clears selectedSender === "@Human" when @Human disappears from the roster (Story 7-3)', () => {
      // Initial: @Human + @Support both present, selectedSender = @Human
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);
      component.selectedSender = '@Human';

      // Defensive case: @Human somehow removed (leaving only non-entry humans).
      // The clear-on-fire predicate fires because @Human is no longer in humanAgents.
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
      ]);

      expect(component.selectedSender).toBeNull();
      expect(component.humanAgents.length).toBe(2);
    });
  });

  describe('"Send as" layout and panel positioning (Story 7-3)', () => {
    beforeEach(() => {
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
      ]);
      fixture.detectChanges();
    });

    /**
     * AC #14 REVISED: the Send-as panel is NOT appended to the body.
     *
     * The requirement it served — the panel must not open off the bottom of the
     * screen — is unchanged. Its stated reasoning was not: "PrimeNG already
     * flips a body-appended overlay above its trigger when there is no room
     * below, which is every time for a composer pinned to the bottom". That is
     * only true when the list is TALL. `DomHandler.alignOverlay` flips on
     * whether the panel fits, so "Send to" with six agents flipped and
     * "Send as" with two did not — it opened downward off the end of the page,
     * which is the defect AC #14 existed to prevent.
     *
     * PrimeNG offers no way to force a side, and a panel in `<body>` is
     * positioned in page coordinates where no rule of ours can reach it. So the
     * control keeps its overlay in place and the stylesheet positions it above
     * the pill. Un-appending is safe for THIS pill specifically: the clipping
     * risk is `.composer-pill--grow`'s `overflow: hidden`, and that is the
     * other one.
     */
    it('keeps the Send-as overlay in place so it can be positioned above (AC #14, revised)', () => {
      const dropdown = fixture.nativeElement.querySelector('p-select');
      expect(dropdown).not.toBeNull();
      expect(dropdown.getAttribute('appendTo')).toBeNull();
    });

    // UPDATED, deliberately. This asserted `[panelStyleClass]="send-as-panel-up"`,
    // a manual `translateY(calc(-100% - 2.5rem))` lift from Story 7-3. PrimeNG
    // already flips a body-appended overlay above its trigger when there is no
    // room below — which is every time, for a composer pinned to the bottom of
    // the viewport — so the lift had become a SECOND offset stacked on the
    // built-in one, and its 2.5rem was calibrated to a trigger height the
    // console redesign changed. The requirement it served (the panel must not
    // open off the bottom of the screen) is unchanged; the mechanism is now
    // PrimeNG's, so what is asserted is that we no longer override it.
    it('leaves the Send-as overlay to PrimeNG rather than lifting it by hand', () => {
      const dropdown = fixture.nativeElement.querySelector('p-select');
      expect(dropdown).not.toBeNull();

      const panelClass =
        dropdown.getAttribute('ng-reflect-panel-style-class') ||
        dropdown.getAttribute('panelStyleClass');
      expect(panelClass ?? '').not.toContain('send-as-panel-up');
    });

    it('renders p-multiSelect with appendTo="body" too — it was the one that clipped', () => {
      // "Send to" had NO appendTo at all, so its overlay rendered in place
      // inside a composer at the bottom of the viewport and opened downward
      // into nothing. Same treatment as its neighbour, for the same reason.
      const multi = fixture.nativeElement.querySelector('p-multiSelect');
      expect(multi).not.toBeNull();
      expect(multi.getAttribute('appendTo')).toBe('body');
    });

    it('holds the glyph, the setting name and its control in ONE pill (AC #15, restyled)', () => {
      // Story 7-3's `margin-left: auto` is GONE, deliberately: the console
      // redesign gives the control row one `.composer-spacer` instead of an
      // alignment rule per cluster. What replaced the label-beside-a-control
      // pair is a single object — the mock's pill — so the assertion is that
      // all three parts are INSIDE it, not merely adjacent to each other.
      const pill = fixture.nativeElement.querySelector('.composer-pill');
      expect(pill).not.toBeNull();
      expect(pill.querySelector('.composer-pill__glyph')).not.toBeNull();
      expect(pill.querySelector('.composer-pill__label')).not.toBeNull();
      expect(pill.querySelector('p-select')).not.toBeNull();
      expect(window.getComputedStyle(pill).display).toBe('flex');
    });

    it('gives the pill the frame, and the library control none of its own', () => {
      // The frame moved out one level on purpose: a bordered PrimeNG trigger
      // inside a bordered pill is two outlines, and every rule that styled the
      // trigger depended on a library-internal class name surviving the next
      // major version.
      const pill = fixture.nativeElement.querySelector('.composer-pill');
      expect(window.getComputedStyle(pill).borderTopWidth).toBe('1px');

      const trigger = pill.querySelector('.p-select');
      expect(trigger).withContext('PrimeNG rendered its trigger').not.toBeNull();
      expect(window.getComputedStyle(trigger!).borderTopWidth).toBe('0px');
    });

    it('separates the message settings from the send cluster with ONE spacer', () => {
      const row = fixture.nativeElement.querySelector('.button-group');
      const spacer = row.querySelector('.composer-spacer');
      expect(spacer).not.toBeNull();
      expect(window.getComputedStyle(spacer).flexGrow).toBe('1');

      // Order matters as much as existence: the spacer has to sit BETWEEN the
      // settings and the send button, or it pushes the wrong things apart. The
      // settings are now the two pills, so the last of THOSE is the boundary —
      // `p-multiSelect` is no longer a direct child of the row.
      const children = Array.from(row.children) as HTMLElement[];
      const pills = children.filter((node) =>
        node.classList.contains('composer-pill'),
      );
      expect(pills.length).toBe(2);

      expect(children.indexOf(spacer)).toBeGreaterThan(
        children.indexOf(pills[pills.length - 1]),
      );
      expect(children.indexOf(spacer)).toBeLessThan(
        children.indexOf(row.querySelector('.send-button')),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Story 15-1 (ADR-013) — `/` slash-command mention
  // -------------------------------------------------------------------------

  function mkDescriptor(
    name: string,
    overrides: Partial<CommandDescriptor> = {},
  ): CommandDescriptor {
    return {
      name,
      description: `${name} description`,
      args: [],
      tool_card: 'TeamTool',
      ...overrides,
    };
  }

  describe('slash-command mention (Story 15-1)', () => {
    const HIRE = mkDescriptor('hire_member', {
      description: 'Hire a new team member',
      args: [
        { name: 'role', type: 'string', required: true },
        { name: 'name', type: 'string', required: false },
      ],
    });
    const ROSTER = mkDescriptor('roster', {
      description: 'List the current team roster',
    });

    it('AC-3: with exactly one Send-to recipient, commandItems are that agent\'s commands (keyed by agent_id)', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
      // Seed under the node's agent_id (`name`), NOT the friendly actor name.
      commandsById['mgr-1'] = [HIRE, ROSTER];
      component.selectedAgents = ['@Manager'];

      expect(component.commandItems.map((c) => c.name)).toEqual([
        'hire_member',
        'roster',
      ]);
    });

    it('hides internal `_`-prefixed commands from the / list', () => {
      const INTERNAL = mkDescriptor('_expand_media_refs', {
        description: 'Expand glob tokens into binary image content',
        args: [{ name: 'prompt', type: 'string', required: true }],
      });
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
      ]);
      commandsById['mgr-1'] = [INTERNAL, HIRE, ROSTER];
      component.selectedAgents = ['@Manager'];

      // `_expand_media_refs` is internal — only user commands remain.
      expect(component.commandItems.map((c) => c.name)).toEqual([
        'hire_member',
        'roster',
      ]);
    });

    it('AC-3: with zero recipients, defaults to the supervisor (child of @Human entry point)', () => {
      nodesSubject.next([
        makeNode({ name: 'human-1', actorName: '@Human', role: 'Human', isUserProxy: true, isEntryPoint: true }),
        makeNode({
          name: 'mgr-1',
          actorName: '@Manager',
          role: 'Worker',
          parentId: 'human-1',
        }),
        makeNode({
          name: 'dev-1',
          actorName: '@Developer',
          role: 'Worker',
          parentId: 'mgr-1',
        }),
      ]);
      commandsById['mgr-1'] = [HIRE];
      commandsById['dev-1'] = [ROSTER];
      component.selectedAgents = [];

      // Supervisor = the agent whose parent is @Human → @Manager (agent_id mgr-1).
      expect(component.commandItems.map((c) => c.name)).toEqual(['hire_member']);
    });

    it('AC-2: name-reuse non-bleed — same display name, different agent_ids resolve correctly', () => {
      // Two nodes have shared the display name '@Manager' history but the LIVE
      // roster carries the re-hired one (agent_id mgr-new). The list must be the
      // resolved node's agent_id list, never a stale name-keyed entry.
      nodesSubject.next([
        makeNode({ name: 'mgr-new', actorName: '@Manager', role: 'Worker' }),
      ]);
      // The fired agent (mgr-old) still has a seeded entry; the re-hired one a
      // different list. The resolved target's agent_id is mgr-new.
      commandsById['mgr-old'] = [HIRE];
      commandsById['mgr-new'] = [ROSTER];
      component.selectedAgents = ['@Manager'];

      // Correct agent's commands (mgr-new → roster), no bleed from mgr-old.
      expect(component.commandItems.map((c) => c.name)).toEqual(['roster']);
    });

    it('AC-4: with multiple Send-to recipients, the / list is empty', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
      commandsById['mgr-1'] = [HIRE];
      commandsById['dev-1'] = [ROSTER];
      component.selectedAgents = ['@Manager', '@Developer'];

      expect(component.commandItems).toEqual([]);
    });

    it('AC-6: no CommandsAnnouncedEvent for the target → empty / list', () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
      ]);
      // commands store is empty (no event arrived yet).
      component.selectedAgents = ['@Manager'];

      expect(component.commandItems).toEqual([]);
    });

    it('selectCommand inserts `/${name} ` (leading slash, trailing space, no send)', () => {
      const text = component.selectCommand({ name: 'hire_member' });
      expect(text).toBe('/hire_member ');
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
    });

    it('AC-5: `/command args` text is sent verbatim via the existing send path', async () => {
      component.selectedAgents = ['@Manager'];
      component.userInput = '/hire_member Developer "Alice"';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id',
        '/hire_member Developer "Alice"',
        '@Manager',
      );
    });

    it('commandArgsHint renders required in <> and optional in [] in order', () => {
      expect(component.commandArgsHint(HIRE.args)).toBe('<role> [name]');
      expect(component.commandArgsHint(ROSTER.args)).toBe('');
    });

    it('AC-7: mentionConfig still exposes the unchanged @ trigger alongside /', () => {
      const triggers = component.mentionConfig.mentions.map((m) => m.triggerChar);
      expect(triggers).toContain('@');
      expect(triggers).toContain('/');
      const at = component.mentionConfig.mentions.find((m) => m.triggerChar === '@');
      expect(at!.mentionSelect).toBe(component.selectAgent);
      expect(at!.allowSpace).toBeTrue();
    });

    /**
     * THE CONFIG OBJECT MUST NOT CHURN.
     *
     * `[mentionConfig]` is an Angular input, so the directive's `ngOnChanges`
     * fires on a new object IDENTITY — and `addConfig` ends by calling
     * `updateSearchList()` when the open dropdown's trigger matches. A getter
     * that rebuilt every change-detection pass therefore rebuilt the open
     * list's items and reset its scroll on every pass; scrolling the dropdown
     * is itself zone activity, so it triggered the pass that undid it. The list
     * flickered and could not reach its end.
     *
     * Asserted as reference equality rather than deep equality on purpose: the
     * contents were never wrong, and a `toEqual` here would have passed
     * throughout the bug.
     */
    describe('mentionConfig identity', () => {
      it('hands back the SAME object while nothing it depends on has changed', () => {
        component.userInput = '';
        expect(component.mentionConfig).toBe(component.mentionConfig);
      });

      it('rebuilds when the armed state changes, and not otherwise', () => {
        component.userInput = '';
        const armed = component.mentionConfig;

        component.userInput = 'a sentence';
        const disarmed = component.mentionConfig;
        expect(disarmed).not.toBe(armed);

        component.userInput = 'a sentence, still';
        expect(component.mentionConfig)
          .withContext('still disarmed — nothing to rebuild for')
          .toBe(disarmed);
      });
    });

    /**
     * A `/` OPENS THE COMMAND LIST ONLY AS THE FIRST CHARACTER.
     *
     * `angular-mentions` has no notion of position — it opens on any occurrence
     * of a trigger char — so a URL or an ordinary `and/or` popped the command
     * menu mid-sentence. There is no config flag for it, so the entry is
     * withheld from the config when it must not fire, and these specs pin both
     * halves: that it is there when it should be, and gone when it should not.
     */
    describe('the / trigger is armed only at the start of a message', () => {
      function triggers(): (string | undefined)[] {
        return component.mentionConfig.mentions.map((m) => m.triggerChar);
      }

      it('is armed on an empty message — the next character lands at position 0', () => {
        component.userInput = '';
        expect(triggers()).toContain('/');
      });

      it('stays armed while the command name is being typed', () => {
        // Or the list would shut on the first keystroke after the slash.
        component.userInput = '/cle';
        expect(triggers()).toContain('/');
      });

      it('is disarmed mid-sentence, so a URL cannot open it', () => {
        component.userInput = 'see http://example.com';
        expect(triggers()).not.toContain('/');
      });

      it('is disarmed once the user is into the arguments', () => {
        // A later slash there is part of what they are writing.
        component.userInput = '/switch_model gpt-5';
        expect(triggers()).not.toContain('/');
      });

      it('never disarms the @ trigger, which is for mid-sentence use', () => {
        component.userInput = 'ask @Exp';
        expect(triggers()).toContain('@');
      });
    });

    it('AC-7: selectAgent behavior is unchanged (inserts friendly name + space)', () => {
      expect(component.selectAgent({ name: 'Manager [Manager]' })).toBe(
        'Manager [Manager] ',
      );
    });

    // Story 15-3 (AC-4) — tool-family ordering: commands order by `tool_card`
    // then `name`, so each tool family is contiguous and alphabetical within
    // it, and the `/` mentionConfig entry opts out of angular-mentions' own
    // label sort (`disableSort: true`) so the selector's order survives.
    it('AC-4: orders commandItems by tool_card then name (tool families contiguous)', () => {
      // Deliberately interleave two tool families AND list them out of order so
      // a naive global-name sort would NOT reproduce the grouped result.
      const PLAN_BREAKDOWN = mkDescriptor('breakdown', {
        tool_card: 'PlanningTool',
      });
      const PLAN_AUDIT = mkDescriptor('audit', { tool_card: 'PlanningTool' });
      const TEAM_HIRE = mkDescriptor('hire_member', { tool_card: 'TeamTool' });
      const TEAM_ROSTER = mkDescriptor('roster', { tool_card: 'TeamTool' });

      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
      ]);
      // Stored order: TeamTool first, PlanningTool names reversed — neither
      // tool-grouped nor globally alphabetical. Seeded under agent_id mgr-1.
      commandsById['mgr-1'] = [
        TEAM_ROSTER,
        PLAN_BREAKDOWN,
        TEAM_HIRE,
        PLAN_AUDIT,
      ];
      component.selectedAgents = ['@Manager'];

      // PlanningTool family (audit, breakdown) before TeamTool family
      // (hire_member, roster); alphabetical within each family.
      expect(component.commandItems.map((c) => c.name)).toEqual([
        'audit',
        'breakdown',
        'hire_member',
        'roster',
      ]);
    });

    it('AC-4: the `/` mentionConfig entry sets disableSort === true', () => {
      const slash = component.mentionConfig.mentions.find(
        (m) => m.triggerChar === '/',
      );
      expect(slash).toBeTruthy();
      expect((slash as any).disableSort).toBeTrue();
    });
  });

  // -------------------------------------------------------------------------
  // Story 15-4 — option (space) and value (`=`) completion
  // -------------------------------------------------------------------------

  describe('option and value completion (Story 15-4)', () => {
    function opt(name: string, extra: Partial<CommandArg> = {}): CommandArg {
      return { name, type: 'string', required: false, keyword_only: true, ...extra };
    }

    const MODES = ['vector', 'keyword', 'hybrid'];
    const SEARCH_GRAPH = mkDescriptor('search_graph', {
      tool_card: 'KnowledgeGraphTool',
      args: [
        opt('mode', { choices: MODES, description: 'How to match' }),
        opt('top_k', { type: 'integer' }),
        { name: 'query', type: 'string', required: true, rest_of_line: true },
      ],
    });
    const SEARCH_PLANNING = mkDescriptor('search_planning', {
      tool_card: 'PlanningTool',
      args: [
        opt('mode', { choices: MODES }),
        opt('status', { choices: ['pending', 'done'] }),
        opt('owner'),
        { name: 'query', type: 'string', required: false, rest_of_line: true },
      ],
    });
    const ROSTER = mkDescriptor('roster');
    // An older backend: none of the new fields, not even as `false`.
    const HIRE = mkDescriptor('hire_member', {
      args: [
        { name: 'role', type: 'string', required: true },
        { name: 'name', type: 'string', required: false },
      ],
    });
    // Internal, so it is not a known command even though it has options.
    const INTERNAL = mkDescriptor('_internal', { args: [opt('flag')] });
    const MODELS = ['openai:gpt-6-luna', 'openai:gpt-6-astra'];
    const SWITCH_MODEL = mkDescriptor('switch_model', {
      args: [{ name: 'model', type: 'string', required: true, choices: MODELS }],
    });

    beforeEach(() => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
      commandsById['mgr-1'] = [SEARCH_GRAPH, SEARCH_PLANNING, ROSTER, HIRE, INTERNAL, SWITCH_MODEL];
      component.selectedAgents = ['@Manager'];
    });

    /** Set the text as the composer would see it; the caret defaults to the end. */
    function typed(text: string, caret: number = text.length): void {
      component.userInput = text;
      component.caret = caret;
    }

    function triggers(): (string | undefined)[] {
      return component.mentionConfig.mentions.map((m) => m.triggerChar);
    }

    function entry(triggerChar: string): any {
      return component.mentionConfig.mentions.find((m) => m.triggerChar === triggerChar);
    }

    // ----- 7.1: the trigger list for every armed and disarmed case -----

    describe('arming, through mentionConfig', () => {
      const cases: {
        name: string;
        text: string;
        caret?: number;
        space: boolean;
        equals: boolean;
      }[] = [
        { name: 'a bare known command', text: '/search_planning', space: true, equals: false },
        {
          name: 'after a complete option',
          text: '/search_planning status=pending',
          space: true,
          equals: false,
        },
        {
          name: 'after a quoted value with a space',
          text: '/search_planning owner="Alice Smith"',
          space: true,
          equals: false,
        },
        {
          name: 'a trailing space after the command',
          text: '/search_planning ',
          space: true,
          equals: false,
        },
        {
          name: 'a trailing space after a value',
          text: '/search_planning status=pending ',
          space: true,
          equals: false,
        },
        { name: 'an option with choices before the caret', text: '/search_graph mode', space: false, equals: true },
        { name: 'the empty input', text: '', space: false, equals: false },
        { name: 'a non-command message', text: 'hello', space: false, equals: false },
        { name: 'an @ mention', text: 'ask @Man', space: false, equals: false },
        { name: 'a partial command name', text: '/search_plan', space: false, equals: false },
        { name: 'a command with no options', text: '/roster', space: false, equals: false },
        { name: 'an internal command', text: '/_internal', space: false, equals: false },
        { name: 'text has started', text: '/search_planning deploy', space: false, equals: false },
        {
          name: 'a later `=` once text has started',
          text: '/search_planning deploy mode=x',
          space: false,
          equals: false,
        },
        { name: 'an unknown option', text: '/search_planning bogus=1', space: false, equals: false },
        { name: 'an empty value', text: '/search_planning status=', space: false, equals: false },
        { name: 'an unclosed quote', text: '/search_planning owner="Alice', space: false, equals: false },
        { name: 'an @ mention in a value', text: '/search_planning owner=@Ali', space: false, equals: false },
        {
          name: 'a duplicate option',
          text: '/search_planning status=a status=b',
          space: false,
          equals: false,
        },
        {
          name: 'every option already used',
          text: '/search_graph mode=vector top_k=3',
          space: false,
          equals: false,
        },
        {
          name: 'a caret before the end',
          text: '/search_planning status=pending',
          caret: 5,
          space: false,
          equals: false,
        },
        { name: 'an option with no choices', text: '/search_graph top_k', space: false, equals: false },
        {
          name: 'an option already used, as the value word',
          text: '/search_graph mode=vector mode',
          space: false,
          equals: false,
        },
        { name: 'not an option name', text: '/search_graph mod', space: false, equals: false },
        { name: 'a space after the option word', text: '/search_graph mode ', space: false, equals: false },
        { name: 'a mid-text caret on the option word', text: '/search_graph mode', caret: 5, space: false, equals: false },
        { name: 'an option word in a non-command message', text: 'hello mode', space: false, equals: false },
      ];

      for (const c of cases) {
        it(`${c.name}: ${JSON.stringify(c.text)}`, () => {
          typed(c.text, c.caret);
          const present = triggers();
          expect(present.includes(' '))
            .withContext('space (option) trigger')
            .toBe(c.space);
          expect(present.includes('='))
            .withContext('= (value) trigger')
            .toBe(c.equals);
          // The `@` trigger is never withheld.
          expect(present).toContain('@');
        });
      }

      it('with several Send-to recipients there is no single target, so nothing arms', () => {
        component.selectedAgents = ['@Manager', '@Developer'];
        typed('/search_planning');
        expect(triggers()).not.toContain(' ');
        typed('/search_graph mode');
        expect(triggers()).not.toContain('=');
      });

      it('the space entry is a sorted-off, prefix-filtered list that closes on a space', () => {
        typed('/search_graph');
        const space = entry(' ');
        expect(space.mentionSelect).toBe(component.selectOption);
        expect(space.allowSpace).toBeFalse();
        expect(space.disableSort).toBeTrue();
        expect(space.dropUp).toBeTrue();
        expect(space.maxItems).toBe(-1);
        // Prefix, not substring: `de` would match `mode` anywhere.
        expect(space.mentionFilter('mo', space.items).map((i: any) => i.name)).toEqual(['mode']);
        expect(space.mentionFilter('de', space.items)).toEqual([]);
        expect(space.mentionFilter('', space.items).length).toBe(2);
      });

      it('the = entry offers the choices in declared order, prefix-filtered', () => {
        typed('/search_graph mode');
        const equals = entry('=');
        expect(equals.mentionSelect).toBe(component.selectValue);
        expect(equals.allowSpace).toBeFalse();
        expect(equals.disableSort).toBeTrue();
        expect(equals.items).toEqual(MODES.map((name) => ({ name, kind: 'value' })));
        expect(equals.mentionFilter('k', equals.items).map((i: any) => i.name)).toEqual([
          'keyword',
        ]);
        expect(equals.mentionFilter('or', equals.items)).toEqual([]);
      });
    });

    // ----- 7.2: an event without the new fields behaves exactly as today -----

    describe('a descriptor without the new fields', () => {
      for (const text of ['/hire_member', '/hire_member ', '/hire_member Developer']) {
        it(`arms neither trigger for ${JSON.stringify(text)}`, () => {
          typed(text);
          expect(triggers()).not.toContain(' ');
          expect(triggers()).not.toContain('=');
        });
      }

      it('renders the same hint as before', () => {
        expect(component.commandArgsHint(HIRE.args)).toBe('<role> [name]');
      });

      it('still gets a trailing space from selectCommand', () => {
        expect(component.selectCommand(HIRE)).toBe('/hire_member ');
      });
    });

    // ----- 7.3: option rows -----

    it('option rows are the UNUSED options in declared order, carrying description and choices', () => {
      typed('/search_planning status=done');
      const items = entry(' ').items;
      expect(items.map((i: any) => i.name)).toEqual(['mode', 'owner']);
      expect(items[0]).toEqual(
        jasmine.objectContaining({ name: 'mode', kind: 'option', choices: MODES }),
      );

      typed('/search_graph');
      expect(entry(' ').items[0]).toEqual(
        jasmine.objectContaining({ name: 'mode', description: 'How to match', choices: MODES }),
      );
    });

    it('renders the new hint for an options-then-text command', () => {
      expect(component.commandArgsHint(SEARCH_GRAPH.args)).toBe('[mode=] [top_k=] <query…>');
    });

    // ----- 7.4 / 7.5: what each select inserts -----

    describe('selection', () => {
      function directive(): MentionDirective {
        return fixture.debugElement
          .query(By.directive(MentionDirective))
          .injector.get(MentionDirective);
      }

      it('an option without choices inserts ` name=` and opens nothing', fakeAsync(() => {
        const startSearch = spyOn(directive(), 'startSearch');
        expect(component.selectOption({ ...opt('top_k'), kind: 'option' })).toBe(' top_k=');
        tick(0);
        expect(startSearch).not.toHaveBeenCalled();
      }));

      it('an option with choices inserts ` name`, then DEFERS startSearch(=)', fakeAsync(() => {
        const startSearch = spyOn(directive(), 'startSearch');
        expect(
          component.selectOption({ ...opt('mode', { choices: MODES }), kind: 'option' }),
        ).toBe(' mode');
        // Not synchronously: the directive has not inserted ` mode` yet, and
        // the `=` entry is not registered until change detection has run.
        expect(startSearch).not.toHaveBeenCalled();
        tick(0);
        expect(startSearch).toHaveBeenCalledOnceWith('=');
      }));

      it('a deferred value list does nothing once the component is gone', fakeAsync(() => {
        const startSearch = spyOn(directive(), 'startSearch');
        component.selectOption({ ...opt('mode', { choices: MODES }), kind: 'option' });
        fixture.destroy();
        expect(() => tick(0)).not.toThrow();
        expect(startSearch).not.toHaveBeenCalled();
      }));

      it('a value inserts `=value`, then DEFERS startSearch(space)', fakeAsync(() => {
        const startSearch = spyOn(directive(), 'startSearch');
        expect(component.selectValue({ name: 'vector', kind: 'value' })).toBe('=vector');
        expect(startSearch).not.toHaveBeenCalled();
        tick(0);
        expect(startSearch).toHaveBeenCalledOnceWith(' ');
      }));

      it('selectCommand inserts `/name` for a command with options, then DEFERS startSearch(space)', fakeAsync(() => {
        const startSearch = spyOn(directive(), 'startSearch');
        expect(component.selectCommand(SEARCH_PLANNING)).toBe('/search_planning');
        expect(startSearch).not.toHaveBeenCalled();
        tick(0);
        expect(startSearch).toHaveBeenCalledOnceWith(' ');
      }));

      it('selectCommand keeps `/name ` for every other command and opens nothing', fakeAsync(() => {
        const startSearch = spyOn(directive(), 'startSearch');
        expect(component.selectCommand(ROSTER)).toBe('/roster ');
        expect(component.selectCommand({ name: 'hire_member' })).toBe('/hire_member ');
        tick(0);
        expect(startSearch).not.toHaveBeenCalled();
      }));
    });

    // ----- 7.6: identity -----

    describe('mentionConfig identity', () => {
      it('is the same reference across reads while the key is stable', () => {
        typed('/search_graph');
        expect(component.mentionConfig).toBe(component.mentionConfig);
      });

      it('rebuilds once when the space-armed state flips', () => {
        typed('/search_grap');
        const before = component.mentionConfig;
        typed('/search_graph');
        const armed = component.mentionConfig;
        expect(armed).not.toBe(before);
        expect(component.mentionConfig).toBe(armed);
      });

      it('does not rebuild while a disarmed text keeps changing', () => {
        typed('/search_planning d');
        const disarmed = component.mentionConfig;
        typed('/search_planning de');
        expect(component.mentionConfig).toBe(disarmed);
        typed('/search_planning deploy the service');
        expect(component.mentionConfig).toBe(disarmed);
      });

      it('rebuilds when the value-armed option appears', () => {
        typed('/search_graph mo');
        const before = component.mentionConfig;
        typed('/search_graph mode');
        expect(component.mentionConfig).not.toBe(before);
        expect(triggers()).toContain('=');
      });
    });

    // ----- 7.7 / 7.8: the real directive, real key events -----

    describe('in the DOM', () => {
      function textarea(): HTMLTextAreaElement {
        return fixture.nativeElement.querySelector('textarea');
      }

      /** The open list's row names, or null while no list is shown. */
      function openRows(): string[] | null {
        const list: HTMLElement | null = fixture.nativeElement.querySelector('mention-list ul');
        if (!list || list.hidden) return null;
        return Array.from(list.querySelectorAll('.mention-item-name')).map((el) =>
          (el.textContent ?? '').trim(),
        );
      }

      /** Put `text` in the field as an edit would: caret at the end, an `input` event. */
      function setText(text: string): void {
        const el = textarea();
        el.value = text;
        el.setSelectionRange(text.length, text.length);
        el.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      }

      /** One typed character: the keydown the directive decides on, then the insert. */
      function type(chars: string): void {
        for (const ch of chars) {
          textarea().dispatchEvent(
            new KeyboardEvent('keydown', {
              key: ch,
              keyCode: ch.toUpperCase().charCodeAt(0),
              bubbles: true,
              cancelable: true,
            }),
          );
          setText(textarea().value + ch);
        }
      }

      function pressEnter(): KeyboardEvent {
        const event = new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        });
        textarea().dispatchEvent(event);
        fixture.detectChanges();
        return event;
      }

      beforeEach(() => {
        component.userInputEnterKeySubmit = true;
        fixture.detectChanges();
        textarea().focus();
      });

      it('Enter with the option list open selects the option and does not send', fakeAsync(() => {
        setText('/search_graph');
        type(' ');
        expect(openRows()).toEqual(['mode=', 'top_k=']);
        const firstRow: HTMLElement = fixture.nativeElement.querySelector('mention-list li');
        expect(firstRow.textContent).toContain('vector | keyword | hybrid');
        expect(firstRow.textContent).toContain('How to match');

        type('mo');
        const enter = pressEnter();

        expect(enter.defaultPrevented).toBeTrue();
        expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
        expect(textarea().value).toBe('/search_graph mode');

        // The deferred startSearch types the `=` and opens the value list.
        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/search_graph mode=');
        expect(component.userInput).toBe('/search_graph mode=');
        expect(openRows()).toEqual(MODES);
        // ngModel writes the resynced text back in a microtask, which a browser
        // runs before the next key; fakeAsync holds it until told to.
        flushMicrotasks();

        // Enter selects a value too…
        pressEnter();
        expect(textarea().value).toBe('/search_graph mode=vector');
        expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();

        // …and the deferred startSearch types the space and offers the rest.
        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/search_graph mode=vector ');
        expect(component.userInput).toBe('/search_graph mode=vector ');
        expect(openRows()).toEqual(['top_k=']);
        flush();
      }));

      it('the last value types its space and opens nothing once every option is used', fakeAsync(() => {
        setText('/search_graph top_k=3');
        type(' ');
        expect(openRows()).toEqual(['mode=']);

        pressEnter();
        tick(0);
        fixture.detectChanges();
        expect(openRows()).toEqual(MODES);
        flushMicrotasks();

        pressEnter();
        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/search_graph top_k=3 mode=vector ');
        expect(openRows()).toBeNull();
        expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
        flush();
      }));

      it('opens the value list even when change detection has not run since the select', fakeAsync(() => {
        // The app runs with `eventCoalescing`, which defers the change
        // detection after the select's keydown to a timeout queued AFTER
        // selectOption's own. The deferred startSearch must therefore not rely
        // on that pass having registered the `=` entry: no detectChanges here.
        setText('/search_graph');
        type(' ');
        type('mo');
        textarea().dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }),
        );
        expect(textarea().value).toBe('/search_graph mode');

        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/search_graph mode=');
        expect(component.userInput).toBe('/search_graph mode=');
        expect(openRows()).toEqual(MODES);
        flush();
      }));

      it('Ctrl+Enter with the option list open sends and closes the list', fakeAsync(() => {
        setText('/search_planning status=pending');
        type(' ');
        expect(openRows()).not.toBeNull();

        textarea().dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            keyCode: 13,
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        fixture.detectChanges();

        expect(openRows()).toBeNull();
        expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
          'test-team-id',
          '/search_planning status=pending ',
          '@Manager',
        );
        flush();
      }));

      it('Enter sends as usual once the typed text matches no option', fakeAsync(() => {
        setText('/search_graph');
        type(' ');
        expect(openRows()).not.toBeNull();
        // `d` begins no option, so the filtered list is empty and hidden.
        type('deploy');
        expect(openRows()).toBeNull();

        pressEnter();
        expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
          'test-team-id',
          '/search_graph deploy',
          '@Manager',
        );
        flush();
      }));

      it('selecting a command with options types its space and opens the options', fakeAsync(() => {
        setText('');
        type('/search_p');
        expect(openRows()).toEqual(['search_planning']);

        pressEnter();
        expect(textarea().value).toBe('/search_planning');
        expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();

        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/search_planning ');
        expect(component.userInput).toBe('/search_planning ');
        expect(openRows()).toEqual(['mode=', 'status=', 'owner=']);
        flush();
      }));

      it('a row arrowed to and then filtered away leaves the first row selected', fakeAsync(() => {
        setText('');
        type('/');
        const down = (): void => {
          textarea().dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true }),
          );
          fixture.detectChanges();
        };
        down();
        down();
        down();

        type('swi');
        expect(openRows()).toEqual(['switch_model']);
        const active: HTMLElement | null = fixture.nativeElement.querySelector('mention-list li.active');
        expect(active?.textContent).toContain('switch_model');

        pressEnter();
        expect(textarea().value).toBe('/switch_model');
        flush();
      }));

      it('a selected row that survives the filter stays selected', fakeAsync(() => {
        setText('');
        type('/s');
        const rows = openRows() ?? [];
        const target = rows.indexOf('switch_model');
        expect(target).toBeGreaterThan(0);
        for (let i = 0; i < target; i++) {
          textarea().dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true }),
          );
          fixture.detectChanges();
        }

        type('w');
        const active: HTMLElement | null = fixture.nativeElement.querySelector('mention-list li.active');
        expect(active?.textContent).toContain('switch_model');
        flush();
      }));

      it('selecting a command whose argument has choices opens them, and a pick types its space', fakeAsync(() => {
        setText('');
        type('/swi');
        expect(openRows()).toEqual(['switch_model']);

        pressEnter();
        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/switch_model ');
        expect(openRows()).toEqual(MODELS);
        flushMicrotasks();

        pressEnter();
        tick(0);
        fixture.detectChanges();
        expect(textarea().value).toBe('/switch_model openai:gpt-6-luna ');
        expect(openRows()).toBeNull();
        expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
        flush();
      }));

      it('selecting a command without options inserts `/name ` and its programmatic space opens nothing', fakeAsync(() => {
        setText('');
        type('/ros');
        expect(openRows()).toEqual(['roster']);

        pressEnter();
        expect(textarea().value).toBe('/roster ');
        expect(openRows()).toBeNull();
        expect(triggers()).not.toContain(' ');
        flush();
      }));
    });
  });

  // -------------------------------------------------------------------------
  // Story 19-1 (ADR-016 §Decision 1) — just-sent signal emission
  // -------------------------------------------------------------------------
  describe('just-sent signal (Story 19-1)', () => {
    beforeEach(() => {
      // Pin the send-origin key so assertions are deterministic.
      spyOn<any>(component, 'nextJustSentKey').and.returnValue('1700000000000');
      nodesSubject.next([
        makeNode({ name: 'sup-1', actorName: '@Support', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'ops-1', actorName: '@Operator', role: 'Human', isUserProxy: true }),
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
    });

    it('emits once on Priority 1 (sender + recipients) with the send-origin key', async () => {
      component.selectedSender = '@Support';
      component.selectedAgents = ['@Manager', '@Developer'];
      component.userInput = 'hello';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).toHaveBeenCalledOnceWith('1700000000000');
      // Routing is unchanged — one call per recipient.
      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledTimes(2);
    });

    it('emits once on Priority 2 (sender, no recipient -> first dropdown agent)', async () => {
      nodesSubject.next([
        makeNode({ name: 'mgr-1', actorName: '@Manager', role: 'Worker' }),
        makeNode({ name: 'dev-1', actorName: '@Developer', role: 'Worker' }),
      ]);
      component.selectedSender = '@Support';
      component.selectedAgents = [];
      component.userInput = 'auto-target';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).toHaveBeenCalledOnceWith('1700000000000');
      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledTimes(1);
    });

    it('emits once on Priority 3 (default sender + recipients)', async () => {
      component.selectedSender = null;
      component.selectedAgents = ['@Manager', '@Developer'];
      component.userInput = 'hello team';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).toHaveBeenCalledOnceWith('1700000000000');
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(2);
    });

    it('emits once on Priority 4 (broadcast)', async () => {
      component.selectedSender = null;
      component.selectedAgents = [];
      component.userInput = 'broadcast';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).toHaveBeenCalledOnceWith('1700000000000');
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'broadcast',
      );
    });

    // Story 33-1 replaced the team-stopped early return with restore-then-send:
    // a stopped team now restarts and the key is emitted after the dispatch.
    it('emits once on a stopped team, after the restore resolves', async () => {
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'restore then send';

      await component.sendMessage();

      expect(contextServiceStub.restoreTeamAndAwait).toHaveBeenCalledOnceWith(
        'test-team-id',
      );
      expect(chatServiceMock.emitJustSent).toHaveBeenCalledOnceWith('1700000000000');
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'restore then send',
      );
    });

    it('does NOT emit on the empty/whitespace input guard', async () => {
      component.selectedAgents = [];
      component.userInput = '   ';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();
    });

    it('does NOT emit on the no-candidate-recipient guard (Priority 2 edge)', async () => {
      component.dropdownAgents = [];
      component.selectedSender = '@Support';
      component.selectedAgents = [];
      component.userInput = 'orphan';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(component.userInput).toBe('orphan');
    });
  });

  // -------------------------------------------------------------------------
  // Story 33-1 (ADR-024 §2) — restore-then-send on a stopped team
  // -------------------------------------------------------------------------
  describe('restore-then-send (Story 33-1)', () => {
    // `deferredRestore`, `timeoutError` and `submitButton` are shared with the
    // Story 33-3 block below and live in the outer scope.

    // --- AC #5 — the submit gate no longer depends on run state -----------

    it('(AC5) submit control is ENABLED with a stopped team and non-empty text', () => {
      runningSubject.next(false);
      component.userInput = 'typed while stopped';
      fixture.detectChanges();

      expect(submitButton().disabled).toBeFalsy();
    });

    it('(AC5) submit control stays DISABLED with empty text, stopped or running', () => {
      runningSubject.next(false);
      component.userInput = '';
      fixture.detectChanges();
      expect(submitButton().disabled).toBeTruthy();

      runningSubject.next(true);
      fixture.detectChanges();
      expect(submitButton().disabled).toBeTruthy();
    });

    it('(AC5) sendMessage() still returns early on empty/whitespace text with a stopped team', async () => {
      runningSubject.next(false);
      component.userInput = '   ';

      await component.sendMessage();

      expect(contextServiceStub.restoreTeamAndAwait).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('   ');
    });

    // --- AC #6 — restore BEFORE send, once each ---------------------------

    it('(AC6) stopped team: restoreTeamAndAwait resolves BEFORE any send, once each', async () => {
      const { release } = deferredRestore();
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'hello stopped team';

      const pending = component.sendMessage();

      expect(contextServiceStub.restoreTeamAndAwait).toHaveBeenCalledOnceWith(
        'test-team-id',
      );
      // The dispatch has NOT happened while the restore is in flight.
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();

      release();
      await pending;

      expect(contextServiceStub.restoreTeamAndAwait).toHaveBeenCalledTimes(1);
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'hello stopped team',
      );
      expect(component.userInput).toBe('');
    });

    // --- AC #7 — running team is untouched --------------------------------

    it('(AC7) running team: sends with NO restore call', async () => {
      runningSubject.next(true);
      component.selectedAgents = [];
      component.userInput = 'hello running team';

      await component.sendMessage();

      expect(contextServiceStub.restoreTeamAndAwait).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'hello running team',
      );
    });

    // --- AC #8 — run state read once, never re-used as a send gate --------

    it('(AC8) run state is consulted exactly once per submit', async () => {
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'count the reads';

      runStateReads = 0;
      await component.sendMessage();

      expect(runStateReads).toBe(1);
    });

    it('(AC8) dispatches even when the restore resolves without the flag flipping', async () => {
      // The double resolves but leaves currentTeamRunning$ at false — the shape
      // a re-read of the captured/live value as a send gate would swallow.
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'no stale gate';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'no stale gate',
      );
      expect(runningSubject.value).toBeFalse();
    });

    // --- AC #9 — busy state and re-entry ----------------------------------

    it('(AC9) shows the restarting busy state while restoring, then reverts', async () => {
      const { release } = deferredRestore();
      runningSubject.next(false);
      component.userInput = 'busy while restoring';

      const pending = component.sendMessage();
      fixture.detectChanges();

      expect(component.phase).toBe('restarting');
      expect(sendLabelKey()).toBe('chat.input.restarting');
      expect(sendShowsSpinner()).toBeTrue();
      expect(submitButton().disabled).toBeTruthy();

      // The state is TRANSIENT, and only the rendered control proves it: release
      // the restore, drain the send, and the button must be back to its plain
      // send name with no spinner. Leaving the restore un-released would also abandon a pending
      // promise for the rest of the run.
      release();
      await pending;
      fixture.detectChanges();

      expect(component.phase).toBe('idle');
      expect(sendLabelKey()).toBe('chat.input.send');
      expect(sendShowsSpinner()).toBeFalse();
    });

    it('(AC9) a second submit during an in-flight restore is rejected, not queued', async () => {
      const { release } = deferredRestore();
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'only once';

      const first = component.sendMessage();
      await component.sendMessage();

      expect(contextServiceStub.restoreTeamAndAwait).toHaveBeenCalledTimes(1);
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      // userInput survives the whole restore window untouched.
      expect(component.userInput).toBe('only once');

      release();
      await first;

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(contextServiceStub.restoreTeamAndAwait).toHaveBeenCalledTimes(1);
    });

    // Story 33-3 AC #8, success path: the phase returns to idle after a
    // restore-then-send that worked, and the next submit is accepted.
    it('(33-3 AC8) a successful restore-then-send ends idle and accepts the next submit', async () => {
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'clears busy';

      await component.sendMessage();

      expect(component.phase).toBe('idle');
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);

      component.userInput = 'and again';
      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(2);
      expect(component.phase).toBe('idle');
    });

    // --- AC #10 — failure and timeout -------------------------------------

    it('(AC10) a timed-out restore issues no send, preserves userInput, clears busy, and toasts', async () => {
      contextServiceStub.restoreTeamAndAwait.and.returnValue(
        Promise.reject(timeoutError()),
      );
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'kept verbatim';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(component.userInput).toBe('kept verbatim');
      expect(component.phase).toBe('idle');
      expect(messageServiceSpy.add).toHaveBeenCalledTimes(1);
      expect(messageServiceSpy.add.calls.mostRecent().args[0].severity).toBe(
        'error',
      );
      // Keyless: app.component.html mounts a single keyless <p-toast>, and
      // PrimeNG drops a message whose key does not match the mount's.
      expect(messageServiceSpy.add.calls.mostRecent().args[0].key).toBeUndefined();
    });

    it('(AC10) an HTTP failure issues no send and does NOT raise a second toast', async () => {
      contextServiceStub.restoreTeamAndAwait.and.returnValue(
        Promise.reject(new HttpError('Restore failed', 500, null)),
      );
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'http failed';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('http failed');
      expect(component.phase).toBe('idle');
      // FetchService already toasted this one — a second toast would double up.
      expect(messageServiceSpy.add).not.toHaveBeenCalled();
    });

    // Story 33-5 (ADR-026 §3): the third branch of the guard. Before this story
    // an unreachable server did not reject at all — `FetchService` returned
    // `undefined`, the restore read as SUCCESS, and the user waited out the full
    // poll window to be told the team "did not come back up in time". Now it
    // rejects with a `NetworkError`, and the guard must stay silent about it:
    // `FetchService` raised the "Server unreachable" toast already.
    it('(33-5) an unreachable server issues no send and does NOT raise a second toast', async () => {
      contextServiceStub.restoreTeamAndAwait.and.returnValue(
        Promise.reject(
          new NetworkError('Server unreachable. Check your connection.', {
            cause: new TypeError('Failed to fetch'),
          }),
        ),
      );
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'network down';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(component.userInput).toBe('network down');
      expect(component.phase).toBe('idle');
      // The narrowing is on `FetchFailure`, not `HttpError` — a `NetworkError`
      // is not an `HttpError`, so a guard still written against the subclass
      // would double-toast right here.
      expect(messageServiceSpy.add).not.toHaveBeenCalled();
    });

    it('(AC10) a retry after a failed restore is accepted', async () => {
      contextServiceStub.restoreTeamAndAwait.and.returnValue(
        Promise.reject(timeoutError()),
      );
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'retry me';

      await component.sendMessage();

      contextServiceStub.restoreTeamAndAwait.and.returnValue(Promise.resolve());
      await component.sendMessage();

      expect(contextServiceStub.restoreTeamAndAwait).toHaveBeenCalledTimes(2);
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'retry me',
      );
    });

    // --- AC #11 — no ingestion re-init ------------------------------------

    it('(AC11) a stopped-team restore-then-send never invokes ingestionService.init', async () => {
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'no re-init';

      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(ingestionInitSpy).not.toHaveBeenCalled();
    });

    // --- AC #12 — justSentKey captured after the restore ------------------

    it('(AC12) captures the send-origin key only AFTER the restore resolves', async () => {
      const keySpy = spyOn<any>(component, 'nextJustSentKey').and.returnValue(
        '1700000000000',
      );
      const { release } = deferredRestore();
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'fresh key';

      const pending = component.sendMessage();

      expect(keySpy).not.toHaveBeenCalled();

      release();
      await pending;

      expect(keySpy).toHaveBeenCalledTimes(1);
      expect(chatServiceMock.emitJustSent).toHaveBeenCalledOnceWith('1700000000000');
    });

    it('(AC12) emits nothing on the failed-restore path', async () => {
      spyOn<any>(component, 'nextJustSentKey').and.returnValue('1700000000000');
      contextServiceStub.restoreTeamAndAwait.and.returnValue(
        Promise.reject(timeoutError()),
      );
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'never emitted';

      await component.sendMessage();

      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Story 33-3 (FR10-FR13) — ONE submit-phase state closes the double-send
  // window. Story 33-1's `restoring` flag was cleared when the RESTORE settled,
  // not when the SUBMIT completed, so for the whole of the awaited POST loop the
  // guard was open and the input still populated: a second click or Enter press
  // re-sent the same message.
  // -------------------------------------------------------------------------
  describe('submit phase (Story 33-3)', () => {
    /** A dispatch double the spec releases by hand, so "during the dispatch" —
     *  the window this story closes — is observable rather than inferred. */
    function deferredSend(): { release: () => void } {
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      apiServiceSpy.sendMessage.and.returnValue(pending);
      return { release };
    }

    /** One macrotask drains every pending microtask, so these specs never
     *  depend on counting the `await` ticks inside `sendMessage()`. */
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    function textareaEl() {
      return fixture.debugElement.query(By.css('textarea'));
    }

    // --- AC #5 — the decisive regression: the window is shut ---------------

    it('(AC5) a second submit while the dispatch is in flight sends nothing extra', async () => {
      const { release } = deferredSend();
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'exactly once';

      const first = component.sendMessage();
      await flush();

      // Restore done, dispatch pending — the window story 33-1 left open. The
      // phase says so, which `restoring` could not: it read false here.
      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(component.phase).toBe('sending');

      // NEVER await the re-entrant submit: `and.returnValue` hands out the SAME
      // pending promise on every call, so a submit that slipped past the guard
      // would await it and hang the run instead of reddening the assertion.
      void component.sendMessage();
      await flush();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      // `emitJustSent` follows the awaited POST, so mid-window it has not fired
      // yet — with or without the guard. The discriminating count is after the
      // release: a re-entrant submit that got through emits a second time.
      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();

      release();
      await first;

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(chatServiceMock.emitJustSent).toHaveBeenCalledTimes(1);
      expect(component.phase).toBe('idle');
    });

    // --- AC #6 — the same assertion driven through the keyboard -----------

    it('(AC6) Enter while the dispatch is in flight sends nothing extra, and the control reads disabled', async () => {
      const { release } = deferredSend();
      runningSubject.next(false);
      component.selectedAgents = [];
      // The config default is false; the keyboard path only exists when on.
      component.userInputEnterKeySubmit = true;
      component.userInput = 'once via keyboard';

      const first = component.sendMessage();
      await flush();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(component.phase).toBe('sending');

      // The DOM gate covers the click affordance...
      fixture.detectChanges();
      expect(submitButton().disabled).toBeTruthy();

      // ...and only the TS early return covers the key: `[disabled]` does not
      // gate `(keydown.enter)`, which invokes sendMessage() directly.
      textareaEl().triggerEventHandler('keydown.enter', {});
      await flush();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);

      release();
      await first;

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(chatServiceMock.emitJustSent).toHaveBeenCalledTimes(1);
    });

    // --- AC #2 / #9 — ONE derived predicate, and only one state -----------

    it('(AC2) a non-idle phase rejects the submit outright: no restore, no send, no emit, input intact', async () => {
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'not this time';
      component.phase = 'sending';

      await component.sendMessage();

      expect(component.busy).toBeTrue();
      expect(contextServiceStub.restoreTeamAndAwait).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();
      expect(component.userInput).toBe('not this time');
    });

    it('(AC9) the component carries no second busy flag beside the phase', () => {
      // `restoring` is gone, not kept alongside a new `sending`: two flags that
      // must never disagree is the invariant this story exists to delete, and
      // reintroducing either one turns this red.
      expect('restoring' in component).toBeFalse();
      expect('sending' in component).toBeFalse();
      // `busy` is derived, never stored.
      expect(Object.prototype.hasOwnProperty.call(component, 'busy')).toBeFalse();
      expect(component.phase).toBe('idle');
      expect(component.busy).toBeFalse();
    });

    // --- AC #3 — the two busy phases are distinguishable -------------------

    it('(AC3) the restarting phase renders the restart label, a spinner and a disabled control', async () => {
      const { release } = deferredRestore();
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'restarting look';

      const pending = component.sendMessage();
      fixture.detectChanges();

      expect(component.phase).toBe('restarting');
      expect(sendLabelKey()).toBe('chat.input.restarting');
      expect(sendShowsSpinner()).toBeTrue();
      expect(submitButton().disabled).toBeTruthy();

      release();
      await pending;
    });

    it('(AC3) the sending phase renders the send name, a spinner and a disabled control', async () => {
      const { release } = deferredSend();
      runningSubject.next(true);
      component.selectedAgents = [];
      component.userInput = 'sending look';

      const pending = component.sendMessage();
      await flush();
      fixture.detectChanges();

      expect(component.phase).toBe('sending');
      expect(sendLabelKey()).toBe('chat.input.send');
      expect(sendShowsSpinner()).toBeTrue();
      expect(submitButton().disabled).toBeTruthy();

      release();
      await pending;
    });

    it('(AC3) the idle phase with text renders the send name, no spinner, enabled', () => {
      component.userInput = 'at rest';
      fixture.detectChanges();

      expect(component.phase).toBe('idle');
      expect(sendLabelKey()).toBe('chat.input.send');
      expect(sendShowsSpinner()).toBeFalse();
      expect(submitButton().disabled).toBeFalsy();
    });

    // --- AC #8 — every exit path ends idle, and the next submit is taken ---

    it('(AC8) the empty/whitespace guard never leaves idle and the next submit is accepted', async () => {
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = '   ';

      await component.sendMessage();

      expect(component.phase).toBe('idle');
      expect(contextServiceStub.restoreTeamAndAwait).not.toHaveBeenCalled();
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('   ');

      component.userInput = 'real text';
      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(1);
      expect(component.phase).toBe('idle');
    });

    it('(AC8) a rejected restore ends idle with the input preserved, and the retry is accepted', async () => {
      contextServiceStub.restoreTeamAndAwait.and.returnValue(
        Promise.reject(timeoutError()),
      );
      runningSubject.next(false);
      component.selectedAgents = [];
      component.userInput = 'survives the failure';

      await component.sendMessage();

      expect(component.phase).toBe('idle');
      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(component.userInput).toBe('survives the failure');

      contextServiceStub.restoreTeamAndAwait.and.returnValue(Promise.resolve());
      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledOnceWith(
        'test-team-id', 'survives the failure',
      );
      expect(component.phase).toBe('idle');
    });

    it('(AC8) a dispatch that finds no candidate recipient ends idle with the input preserved', async () => {
      // Priority-2 edge: a sender is chosen, nothing to send it to.
      runningSubject.next(true);
      component.dropdownAgents = [];
      component.selectedSender = '@Support';
      component.selectedAgents = [];
      component.userInput = 'orphan';

      await component.sendMessage();

      expect(component.phase).toBe('idle');
      expect(apiServiceSpy.sendMessageFromTo).not.toHaveBeenCalled();
      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();
      expect(component.userInput).toBe('orphan');

      // A recipient appears: the very next submit goes through.
      component.dropdownAgents = [{ label: 'Worker', value: '@Worker' }];
      await component.sendMessage();

      expect(apiServiceSpy.sendMessageFromTo).toHaveBeenCalledOnceWith(
        'test-team-id', '@Support', '@Worker', 'orphan',
      );
      expect(component.phase).toBe('idle');
    });

    // The exit path only a `finally` covers: the POST REJECTS rather than
    // returning. AC #8's four paths all leave the try by `return`, so a
    // trailing `this.phase = 'idle'` on the success path would still satisfy
    // them for the throw — and would strand the control non-idle forever,
    // spinner up and input dead, until a page reload. Story 33-5 makes a
    // network failure throw here by default, so this is the shape that matters.
    it('(AC8) a rejected dispatch ends idle, and the retry is accepted', async () => {
      const failure = new Error('network down');
      apiServiceSpy.sendMessage.and.returnValue(Promise.reject(failure));
      runningSubject.next(true);
      component.selectedAgents = [];
      component.userInput = 'sent into a hole';

      await expectAsync(component.sendMessage()).toBeRejectedWith(failure);

      expect(component.phase).toBe('idle');
      expect(component.busy).toBeFalse();
      expect(chatServiceMock.emitJustSent).not.toHaveBeenCalled();
      // The text is NOT cleared: `this.userInput = ''` never ran.
      expect(component.userInput).toBe('sent into a hole');

      // The control is live again, and the retry actually dispatches.
      fixture.detectChanges();
      expect(submitButton().disabled).toBeFalsy();

      apiServiceSpy.sendMessage.and.returnValue(Promise.resolve());
      await component.sendMessage();

      expect(apiServiceSpy.sendMessage).toHaveBeenCalledTimes(2);
      expect(chatServiceMock.emitJustSent).toHaveBeenCalledTimes(1);
      expect(component.phase).toBe('idle');
    });
  });

  // -------------------------------------------------------------------------
  // Console redesign (B3) — the composer's resting state, its cost line and
  // its helper line. These are the three things the restyle ADDED; the submit
  // lifecycle above is unchanged and is what proves nothing was lost.
  // -------------------------------------------------------------------------
  describe('composer field', () => {
    function textarea(): HTMLTextAreaElement {
      return fixture.nativeElement.querySelector('textarea');
    }

    it('rests at a single row', () => {
      // Four rows reserved four empty lines of furniture on every screen, and
      // `autoResize` grew the field anyway — so the four were never a capacity.
      expect(textarea().getAttribute('rows')).toBe('1');
    });

    it('caps its growth at the composer token, with nothing left inline', () => {
      // The 400px cap used to be an inline `[style]` binding, which is the one
      // channel a CSS custom property cannot travel through. Both halves are
      // asserted: that the inline value is gone, and that the stylesheet cap
      // actually resolves — a `var()` naming a token nobody defined computes to
      // `none`, which is an uncapped field that still looks correct in review.
      const cap = getComputedStyle(document.documentElement)
        .getPropertyValue('--akg-composer-max-height')
        .trim();
      expect(cap).toBe('180px');
      expect(textarea().style.maxHeight).toBe('');
      expect(getComputedStyle(textarea()).maxHeight).toBe(cap);
    });

    it('labels the field with a placeholder rather than a float label', () => {
      // A float label inside a one-row composer sits on top of the first line
      // of what you are typing.
      expect(textarea().getAttribute('placeholder')).toBe('chat.input.placeholder');
      expect(fixture.nativeElement.querySelector('p-floatlabel')).toBeNull();
    });

    it('still routes all three submit keystrokes at one row', () => {
      // The row count is presentation; the keyboard contract is behaviour, and
      // it is the thing a restyle can quietly drop.
      const el = fixture.debugElement.query(By.css('textarea'));
      component.userInputEnterKeySubmit = true;
      component.userInput = 'via keyboard';

      el.triggerEventHandler('keydown.enter', {});
      el.triggerEventHandler('keydown.meta.enter', {});
      el.triggerEventHandler('keydown.control.enter', {});

      // One dispatch, not three: the re-entrancy guard owns that. What matters
      // here is that every handler is still bound to the field.
      expect(apiServiceSpy.sendMessage).toHaveBeenCalled();
    });
  });

  describe('token line', () => {
    function tokenLine(): HTMLElement | null {
      return fixture.nativeElement.querySelector('.token-line');
    }

    it('is absent while the team has spent nothing', () => {
      // All-zero IS the empty state — `teamTotals$` never emits undefined — so
      // without this gate a freshly opened team advertises "0 in, 0 out", which
      // is a measurement of nothing dressed as a measurement.
      expect(tokenLine()).toBeNull();
    });

    it('renders both totals, compacted, once anything has been spent', () => {
      // A deliberately synthetic template: the assertion has to prove that BOTH
      // parameters were threaded, which the no-op loader cannot show (it echoes
      // the key with nothing substituted), and registering the shipped English
      // would pin the copy through the back door.
      setTestTranslations({ chat: { input: { tokenLine: '<<{{in}}|{{out}}>>' } } });
      teamTotals$.next({
        totalSent: 24_900,
        totalReceived: 252,
        totalCacheRead: 0,
        totalCacheWrite: 0,
        totalCostUsd: 0,
      });
      fixture.detectChanges();

      // 24.9k / 252 is TokenCountPipe's output, not a raw number: the line is
      // 11px in the corner of a control row and has no room for six digits.
      expect(tokenLine()!.textContent!.trim()).toBe('<<24.9k|252>>');
    });

    it('appears when only one side of the ledger has moved', () => {
      teamTotals$.next({
        totalSent: 0,
        totalReceived: 7,
        totalCacheRead: 0,
        totalCacheWrite: 0,
        totalCostUsd: 0,
      });
      fixture.detectChanges();

      expect(tokenLine()).not.toBeNull();
    });

    it('explains itself on hover rather than in the row', () => {
      teamTotals$.next({
        totalSent: 10,
        totalReceived: 10,
        totalCacheRead: 0,
        totalCacheWrite: 0,
        totalCostUsd: 0,
      });
      fixture.detectChanges();

      expect(tokenLine()!.getAttribute('title')).toBe('chat.input.tokenLineTitle');
    });

    describe('estimated cost (Epic 57)', () => {
      function pushTotals(totalCostUsd: number): void {
        teamTotals$.next({
          totalSent: 1_200,
          totalReceived: 300,
          totalCacheRead: 0,
          totalCacheWrite: 0,
          totalCostUsd,
        });
        fixture.detectChanges();
      }

      function text(): string {
        return tokenLine()!.textContent!.replace(/\s+/g, ' ').trim();
      }

      beforeEach(() => {
        setTestTranslations({ chat: { input: { tokenLine: '<<{{in}}|{{out}}>>' } } });
      });

      it('AC 8 appends " · {cost}" when the team cost is > 0, titled as an estimate', () => {
        pushTotals(0.25);

        expect(text()).toBe('<<1.2k|300>> · $0.25');
        expect(tokenLine()!.querySelector('span')!.getAttribute('title')).toBe(
          'inspector.estimatedCost',
        );
      });

      it('AC 8 reads exactly as before at 0 — no separator, no $', () => {
        pushTotals(0);

        expect(text()).toBe('<<1.2k|300>>');
      });

      it('AC 11 a cost-only change re-renders (OnPush)', () => {
        pushTotals(0.25);
        pushTotals(1234.5);

        expect(text()).toBe('<<1.2k|300>> · $1,234.50');
      });

      it('AC 12 a sub-cent total shows <$0.01', () => {
        pushTotals(0.004);

        expect(text()).toBe('<<1.2k|300>> · <$0.01');
      });

      it('AC 7 the figure is written the same way in French', () => {
        setTestTranslations({ chat: { input: { tokenLine: '<<{{in}}|{{out}}>>' } } }, 'fr');
        TestBed.inject(TranslateService).use('fr');
        pushTotals(1234.5);

        expect(text()).toBe('<<1.2k|300>> · $1,234.50');
      });
    });

    it('renders at all with NO team-scoped TokenUsageSelector in the injector', async () => {
      // The composer is a child of RunTreePanelComponent, which specs mount in a
      // bare TestBed outside ProcessComponent's provider array. A required
      // injection would take that whole suite down; re-providing the selector
      // here would be worse, because it would build a second, permanently empty
      // one over a second IngestionService and report zeros forever.
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [FormsModule, ProcessUserInputComponent],
        providers: [
          provideTranslateTesting(),
          { provide: ApiService, useValue: apiServiceSpy },
          { provide: ChatService, useValue: chatServiceMock },
          { provide: ContextService, useValue: contextServiceStub },
          { provide: GraphDataService, useValue: { nodes$: nodesSubject } },
          {
            provide: IngestionService,
            useValue: { commands: { snapshot: () => undefined } },
          },
          { provide: MessageService, useValue: messageServiceSpy },
        ],
      }).compileComponents();

      const bare = TestBed.createComponent(ProcessUserInputComponent);
      bare.componentInstance.processId = 'test-team-id';
      bare.detectChanges();

      expect(bare.nativeElement.querySelector('.send-button')).not.toBeNull();
      expect(bare.nativeElement.querySelector('.token-line')).toBeNull();
    });
  });

  describe('helper line', () => {
    function helper(): HTMLElement | null {
      return fixture.nativeElement.querySelector('.composer-helper');
    }

    it('names the Enter key only where Enter actually submits', () => {
      // The flag genuinely turns Enter-to-send off, so a fixed string would be
      // a lie on those deployments — and it would be the kind of lie a user
      // discovers by losing a message.
      component.userInputEnterKeySubmit = true;
      fixture.detectChanges();
      expect(helper()!.textContent!.trim()).toBe('chat.input.helperEnter');

      component.userInputEnterKeySubmit = false;
      fixture.detectChanges();
      expect(helper()!.textContent!.trim()).toBe('chat.input.helperModifier');
    });

    it('reads the same field the keydown binding does', () => {
      // Not `configService.userInputEnterKeySubmit` directly: the hint and the
      // behaviour have to come from one value, or a spec that overrides one can
      // leave the other saying the opposite.
      component.userInputEnterKeySubmit = false;
      fixture.detectChanges();
      component.userInput = 'plain enter';

      fixture.debugElement.query(By.css('textarea')).triggerEventHandler('keydown.enter', {});

      expect(apiServiceSpy.sendMessage).not.toHaveBeenCalled();
      expect(helper()!.textContent!.trim()).toBe('chat.input.helperModifier');
    });

    it('sits outside the composer card', () => {
      // Inside, a line of 10.5px text competes with the placeholder for the
      // same glance; the card is the thing you type into, not a legend.
      expect(
        fixture.nativeElement.querySelector('.input-container .composer-helper'),
      ).toBeNull();
      expect(helper()).not.toBeNull();
    });
  });

});
