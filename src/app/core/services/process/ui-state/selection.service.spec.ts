import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { ContextService } from '../../../platform/context/context.service';
import { ApiService } from '../../../platform/http/api.service';
import { SentMessage } from '../../../protocol/message.types';
import { AkgentService } from '../../akgent.service';
import { HUMAN_SUPPORT, MANAGER, sent } from '../../../../../testing/run-log-builders';
import { SelectionService } from './selection.service';

/**
 * The pop-up answer: the graph's Answer dialog sends a seat's reply through
 * `onSave`. The server resolves the question by its INNER id — the same id
 * the run-tree dialog answers with — and 404s on the envelope id.
 */
describe('SelectionService.onSave', () => {
  let api: jasmine.SpyObj<ApiService>;
  let service: SelectionService;

  beforeEach(() => {
    api = jasmine.createSpyObj<ApiService>('ApiService', ['processHumanInput']);
    api.processHumanInput.and.resolveTo();
    TestBed.configureTestingModule({
      providers: [
        SelectionService,
        { provide: ApiService, useValue: api },
        {
          provide: ContextService,
          useValue: { currentProcessId$: new BehaviorSubject<string>('team-1') },
        },
        { provide: AkgentService, useValue: jasmine.createSpyObj('AkgentService', ['select']) },
      ],
    });
    service = TestBed.inject(SelectionService);
  });

  it('answers with the inner message id, never the envelope id', async () => {
    const question: SentMessage = sent('Q1', MANAGER, HUMAN_SUPPORT, 'U1', 3);
    // The two id spaces differ, so a send on the wrong one cannot pass.
    expect(question.id).not.toBe(question.message.id);

    await service.onSave('Yes, refund it.', question);

    expect(api.processHumanInput).toHaveBeenCalledOnceWith(
      'team-1',
      'Yes, refund it.',
      'Q1',
    );
  });

  it('closes the dialog once the answer is sent', async () => {
    service.modalVisible$.next(true);
    await service.onSave('ok', sent('Q1', MANAGER, HUMAN_SUPPORT, 'U1', 3));
    expect(service.modalVisible$.value).toBeFalse();
  });
});
