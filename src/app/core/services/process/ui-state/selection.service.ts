import { inject, Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { AkgentService } from '../../akgent.service';

import { ActorAddress } from '../../../protocol/message.types';
import { NodeInterface } from '../models/types';
import { isSeatNode } from '../selectors/actor-kind';
import { RunKey } from '../selectors/run-graph.selector';

/** A seat to answer as, and the question to answer first when one was picked. */
export type SeatRequest = Pick<ActorAddress, 'agent_id' | 'name'> & { readonly question?: RunKey };

/** One job: what the user clicked. A seat's click opens its questions; any
 *  other node is selected. */
@Injectable()
export class SelectionService {
  private readonly akgentService = inject(AkgentService);
  private readonly seat = new BehaviorSubject<SeatRequest | null>(null);
  /** The seat whose questions the dialog lists; `null` while it is shut. */
  readonly seat$: Observable<SeatRequest | null> = this.seat.asObservable();

  handleSelection(node: NodeInterface): void {
    if (isSeatNode(node)) {
      this.openSeat({ agent_id: node.name, name: node.actorName });
      return;
    }
    this.akgentService.select(node.name, node.actorName);
  }

  openSeat(seat: SeatRequest): void {
    this.seat.next(seat);
  }

  closeSeat(): void {
    this.seat.next(null);
  }
}
