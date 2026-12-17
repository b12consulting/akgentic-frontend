import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { AkgentService } from '../../akgent.service';
import { NodeInterface } from '../models/types';
import { SelectionService } from './selection.service';

/** What the user clicked: a seat opens its questions; any other node is selected. */
describe('SelectionService', () => {
  let akgent: jasmine.SpyObj<AkgentService>;
  let service: SelectionService;

  function node(name: string, actorName: string, isUserProxy: boolean): NodeInterface {
    return {
      name,
      actorName,
      role: '',
      parentId: '',
      squadId: '',
      symbol: '',
      category: 0,
      isUserProxy,
      isEntryPoint: false,
      description: '',
    };
  }

  beforeEach(() => {
    akgent = jasmine.createSpyObj<AkgentService>('AkgentService', ['select']);
    TestBed.configureTestingModule({
      providers: [SelectionService, { provide: AkgentService, useValue: akgent }],
    });
    service = TestBed.inject(SelectionService);
  });

  it('opens a seat with no question waiting and does not select it as an agent', async () => {
    service.handleSelection(node('support-id', '@Support', true));
    expect(await firstValueFrom(service.seat$)).toEqual({
      agent_id: 'support-id',
      name: '@Support',
    });
    expect(akgent.select).not.toHaveBeenCalled();
  });

  it('selects an agent node and opens no seat', async () => {
    service.handleSelection(node('manager-id', '@Manager', false));
    expect(akgent.select).toHaveBeenCalledOnceWith('manager-id', '@Manager');
    expect(await firstValueFrom(service.seat$)).toBeNull();
  });

  it('closeSeat shuts the dialog', async () => {
    service.openSeat({ agent_id: 'support-id', name: '@Support' });
    service.closeSeat();
    expect(await firstValueFrom(service.seat$)).toBeNull();
  });
});
