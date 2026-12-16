import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideMarkdown } from 'ngx-markdown';
import { BehaviorSubject, firstValueFrom } from 'rxjs';

import en from '../../../../platform/i18n/locales/en.json';
import * as B from '../../../../../../testing/run-log-builders';
import {
  provideTranslateTesting,
  setTestTranslations,
} from '../../../../../../testing/i18n-testing';
import { ContextService } from '../../../../platform/context/context.service';
import { ApiService } from '../../../../platform/http/api.service';
import { AkgenticMessage } from '../../../../protocol/message.types';
import { AkgentService } from '../../../../services/akgent.service';
import {
  RunGraph,
  runGraphFold,
  RunGraphService,
  runKey,
} from '../../../../services/process/selectors/run-graph.selector';
import { GraphDataService } from '../../../../services/process/selectors/graph.selector';
import {
  SeatRequest,
  SelectionService,
} from '../../../../services/process/ui-state/selection.service';
import { SeatAnswerDialogComponent } from './seat-answer-dialog.component';

const SEAT = B.HUMAN_SUPPORT;
/** @Manager asks the seat Q1, then Q2; the seat answers Q1 with R1. */
const LOG: AkgenticMessage[] = [
  B.received('U1', B.MANAGER, 1),
  B.sent('Q1', B.MANAGER, SEAT, 'U1', 2),
  B.received('Q1', SEAT, 3),
  B.sent('Q2', B.MANAGER, SEAT, 'U1', 4),
  B.received('Q2', SEAT, 5),
  B.sent('R1', SEAT, B.MANAGER, 'Q1', 6),
];

describe('SeatAnswerDialogComponent', () => {
  let fixture: ComponentFixture<SeatAnswerDialogComponent>;
  let graph$: BehaviorSubject<RunGraph>;
  let api: jasmine.SpyObj<ApiService>;
  let selection: SelectionService;

  beforeEach(async () => {
    graph$ = new BehaviorSubject(runGraphFold(LOG, B.ENTRY));
    api = jasmine.createSpyObj<ApiService>('ApiService', ['processHumanInput']);
    api.processHumanInput.and.resolveTo();
    await TestBed.configureTestingModule({
      imports: [SeatAnswerDialogComponent, NoopAnimationsModule],
      providers: [
        provideMarkdown(),
        provideTranslateTesting(),
        SelectionService,
        { provide: AkgentService, useValue: jasmine.createSpyObj('AkgentService', ['select']) },
        { provide: RunGraphService, useValue: { graph$ } },
        { provide: GraphDataService, useValue: { nodes$: new BehaviorSubject([]) } },
        { provide: ApiService, useValue: api },
        { provide: ContextService, useValue: { currentProcessId$: new BehaviorSubject('team-1') } },
      ],
    }).compileComponents();
    setTestTranslations(en);
    selection = TestBed.inject(SelectionService);
    fixture = TestBed.createComponent(SeatAnswerDialogComponent);
  });

  afterEach(() => {
    selection.closeSeat();
    fixture.detectChanges();
  });

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function open(seat: SeatRequest = SEAT): Promise<void> {
    selection.openSeat(seat);
    await settle();
  }

  async function showAnswered(): Promise<void> {
    fixture.componentInstance.hideAnswered.set(false);
    await settle();
  }

  function dialog(): HTMLElement {
    const el = document.querySelector<HTMLElement>('.p-dialog');
    if (el === null) throw new Error('no dialog');
    return el;
  }

  function entries(): HTMLElement[] {
    return Array.from(dialog().querySelectorAll<HTMLElement>('.seat-entry'));
  }

  function text(node: Element | null): string {
    return (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  /** Types into the one waiting entry (Q2) and returns its Send button. */
  async function typeAnswer(value: string): Promise<HTMLButtonElement> {
    const area = dialog().querySelector<HTMLTextAreaElement>('textarea')!;
    area.value = value;
    area.dispatchEvent(new Event('input'));
    await settle();
    return dialog().querySelector<HTMLButtonElement>('.seat-send')!;
  }

  it('lists one entry per question, oldest first; an answered one shows its answer and no text area', async () => {
    await open();
    await showAnswered();
    expect(text(dialog().querySelector('.p-dialog-title'))).toBe('Answer as @HumanSupport');
    const [q1, q2] = entries();
    expect(entries().length).toBe(2);
    expect(text(q1.querySelector('.seat-question-content'))).toBe('content of Q1');
    expect(text(q1.querySelector('.seat-avatar'))).toBe('M');
    expect(text(q1.querySelector('.seat-answer markdown'))).toBe('content of R1');
    // A bubble on the right: it ends where the entry ends, and is narrower.
    const [entry, answer] = [q1, q1.querySelector('.seat-answer')!].map((e) =>
      e.getBoundingClientRect(),
    );
    expect(answer.right).toBeCloseTo(entry.right, 0);
    expect(answer.width).toBeLessThan(entry.width);
    expect(q1.querySelector('textarea')).toBeNull();
    expect(text(q2.querySelector('.seat-question-content'))).toBe('content of Q2');
    expect(q2.querySelector('textarea')).not.toBeNull();
  });

  it("Send posts that entry's inner id, clears its draft and stays disabled until the answer lands", async () => {
    await open();
    const send = await typeAnswer('  yes  ');
    send.click();
    await settle();
    expect(api.processHumanInput).toHaveBeenCalledOnceWith('team-1', 'yes', 'Q2');
    expect(fixture.componentInstance.drafts['Q2']).toBe('');
    expect(send.disabled).toBeTrue();
    expect(dialog().querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBeTrue();
    expect(await firstValueFrom(selection.seat$)).not.toBeNull();
  });

  it('an entry already answered from here is not posted again, even typed into anew', async () => {
    await open();
    (await typeAnswer('yes')).click();
    await settle();
    const send = await typeAnswer('yes again');
    expect(send.disabled).toBeTrue();
    send.click();
    await fixture.componentInstance.send(fixture.componentInstance.entries()[0]);
    expect(api.processHumanInput).toHaveBeenCalledTimes(1);
  });

  it('a failed answer keeps the dialog open with the typed text, and Send enabled again', async () => {
    api.processHumanInput.and.rejectWith(new Error('boom'));
    spyOn(console, 'error');
    await open();
    const send = await typeAnswer('yes');
    send.click();
    await settle();
    expect(console.error).toHaveBeenCalled();
    expect(await firstValueFrom(selection.seat$)).not.toBeNull();
    const area = dialog().querySelector<HTMLTextAreaElement>('textarea')!;
    expect(area.value).toBe('yes');
    expect(area.disabled).toBeFalse();
    expect(send.disabled).toBeFalse();
  });

  it('a blank draft cannot be sent', async () => {
    await open();
    const send = await typeAnswer('   ');
    expect(send.disabled).toBeTrue();
    send.click();
    expect(api.processHumanInput).not.toHaveBeenCalled();
  });

  it('Hide answered is on at each opening and counts the answered entries it hides', async () => {
    await open();
    expect(entries().length).toBe(1);
    expect(entries()[0].querySelector('textarea')).not.toBeNull();
    expect(text(dialog().querySelector('.seat-hidden-count'))).toBe('(1 hidden)');
    await showAnswered();
    expect(entries().length).toBe(2);
    expect(dialog().querySelector('.seat-hidden-count')).toBeNull();
    dialog().querySelector<HTMLButtonElement>('.p-dialog-close-button')!.click();
    await settle();
    await open();
    expect(fixture.componentInstance.hideAnswered()).toBeTrue();
    expect(entries().length).toBe(1);
  });

  it('an answer landing in the log turns its entry answered', async () => {
    await open();
    await showAnswered();
    graph$.next(runGraphFold([...LOG, B.sent('R2', SEAT, B.MANAGER, 'Q2', 7)], B.ENTRY));
    await settle();
    expect(dialog().querySelector('textarea')).toBeNull();
    expect(text(entries()[1].querySelector('.seat-answer markdown'))).toBe('content of R2');

    // Every question answered, then hidden: the list is empty, but it is not "no questions".
    fixture.componentInstance.hideAnswered.set(true);
    await settle();
    expect(entries()).toEqual([]);
    expect(dialog().querySelector('.seat-empty')).toBeNull();
    expect(text(dialog().querySelector('.seat-hidden-count'))).toBe('(2 hidden)');
  });

  it('opens on the last question, with the switch pinned on top', async () => {
    const asked = Array.from({ length: 15 }, (_, i) => [
      B.sent(`Q${i}`, B.MANAGER, SEAT, 'U1', 2 * i + 2),
      B.received(`Q${i}`, SEAT, 2 * i + 3),
    ]).flat();
    graph$.next(runGraphFold([B.received('U1', B.MANAGER, 1), ...asked], B.ENTRY));
    await open();
    const list = dialog().querySelector('.seat-list')!.getBoundingClientRect();
    const rows = entries().map((e) => e.getBoundingClientRect());
    expect(rows[0].top).toBeLessThan(list.top);
    expect(rows[rows.length - 1].bottom).toBeLessThanOrEqual(list.bottom + 1);
    const bar = dialog().querySelector('.seat-hide-answered')!.getBoundingClientRect();
    expect(bar.bottom).toBeLessThanOrEqual(list.top + 1);
  });

  it('rings the picked question and gives its text box the cursor; none when none is picked', async () => {
    graph$.next(
      runGraphFold([...LOG, B.sent('Q3', B.MANAGER, SEAT, 'U1', 7), B.received('Q3', SEAT, 8)], B.ENTRY),
    );
    await open({ ...SEAT, question: runKey('Q3', SEAT.agent_id) });
    const ringed = dialog().querySelectorAll('.seat-focused');
    expect(ringed.length).toBe(1);
    expect(text(ringed[0].querySelector('.seat-question-content'))).toBe('content of Q3');
    // The dialog calls this on `onShow`, after its enter transition, which a test never ends.
    fixture.componentInstance.focusAnswer();
    expect(document.activeElement).toBe(ringed[0].querySelector('textarea'));

    selection.closeSeat();
    await settle();
    await open();
    expect(dialog().querySelector('.seat-focused')).toBeNull();
  });

  it('closing calls closeSeat', async () => {
    await open();
    dialog().querySelector<HTMLButtonElement>('.p-dialog-close-button')!.click();
    await settle();
    expect(await firstValueFrom(selection.seat$)).toBeNull();
  });

  it('a seat with no questions shows the empty line', async () => {
    await open(B.OPERATOR);
    expect(entries()).toEqual([]);
    expect(text(dialog().querySelector('.seat-empty'))).toBe('No questions yet.');
  });
});
