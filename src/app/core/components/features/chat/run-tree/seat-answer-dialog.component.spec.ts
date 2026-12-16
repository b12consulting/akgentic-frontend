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
} from '../../../../services/process/selectors/run-graph.selector';
import { SelectionService } from '../../../../services/process/ui-state/selection.service';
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

  async function open(seat: { agent_id: string; name: string } = SEAT): Promise<void> {
    selection.openSeat(seat);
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
    expect(text(dialog().querySelector('.p-dialog-title'))).toBe('Answer as @HumanSupport');
    const [q1, q2] = entries();
    expect(entries().length).toBe(2);
    expect(text(q1.querySelector('.seat-question-content'))).toBe('content of Q1');
    expect(text(q1.querySelector('.seat-answer markdown'))).toBe('content of R1');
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
    expect(await firstValueFrom(selection.seat$)).not.toBeNull();
  });

  it('an entry already answered from here is not posted again, even typed into anew', async () => {
    await open();
    (await typeAnswer('yes')).click();
    await settle();
    const send = await typeAnswer('yes again');
    expect(send.disabled).toBeTrue();
    send.click();
    await fixture.componentInstance.send(fixture.componentInstance.entries()[1]);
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
    expect(dialog().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('yes');
    expect(send.disabled).toBeFalse();
  });

  it('a blank draft cannot be sent', async () => {
    await open();
    const send = await typeAnswer('   ');
    expect(send.disabled).toBeTrue();
    send.click();
    expect(api.processHumanInput).not.toHaveBeenCalled();
  });

  it('Hide answered hides the answered entries, and is off again on the next opening', async () => {
    await open();
    fixture.componentInstance.hideAnswered.set(true);
    await settle();
    expect(entries().length).toBe(1);
    expect(entries()[0].querySelector('textarea')).not.toBeNull();
    dialog().querySelector<HTMLButtonElement>('.p-dialog-close-button')!.click();
    await settle();
    await open();
    expect(fixture.componentInstance.hideAnswered()).toBeFalse();
    expect(entries().length).toBe(2);
  });

  it('an answer landing in the log turns its entry answered', async () => {
    await open();
    graph$.next(runGraphFold([...LOG, B.sent('R2', SEAT, B.MANAGER, 'Q2', 7)], B.ENTRY));
    await settle();
    expect(dialog().querySelector('textarea')).toBeNull();
    expect(text(entries()[1].querySelector('.seat-answer markdown'))).toBe('content of R2');

    // Every question answered, then hidden: the list is empty, but it is not "no questions".
    fixture.componentInstance.hideAnswered.set(true);
    await settle();
    expect(entries()).toEqual([]);
    expect(dialog().querySelector('.seat-empty')).toBeNull();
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
