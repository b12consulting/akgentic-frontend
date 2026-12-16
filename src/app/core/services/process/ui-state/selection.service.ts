import { inject, Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { AkgentService } from '../../akgent.service';
import { ApiService } from '../../../platform/http/api.service';
import { ContextService } from '../../../platform/context/context.service';

import { SentMessage } from '../../../protocol/message.types';
import { ChatMessageInterface, NodeInterface } from '../models/types';

export interface Selectable {
  type: 'tree-node' | 'message' | 'graph-node';
  data: NodeInterface | ChatMessageInterface;
}

@Injectable()
export class SelectionService {
  modalVisible$ = new BehaviorSubject<boolean>(false);
  userRequest$: BehaviorSubject<SentMessage> = new BehaviorSubject<SentMessage>(
    {} as SentMessage
  );

  akgentService: AkgentService = inject(AkgentService);
  apiService: ApiService = inject(ApiService);
  contextService: ContextService = inject(ContextService);

  handleSelection(selection: Selectable): void {
    if (!selection.data) {
      this.clearSelection();
      return;
    }

    if (selection.data.humanRequests) {
      this.handleHumanRequest(selection.data);
    } else {
      this.clearSelection();
    }

    // Use agent_id for selection (primary) or fallback to name
    const agentId = selection.data.name;
    this.akgentService.select(agentId, selection.data.actorName);
  }

  private handleHumanRequest(node: NodeInterface | ChatMessageInterface): void {
    if (!node.humanRequests || node.humanRequests?.length === 0) {
      this.clearSelection();
      this.akgentService.select(node.name, node.actorName);
    } else {
      // For now, only handle the first human request
      this.userRequest$.next(node.humanRequests[0]);
      this.modalVisible$.next(true);
    }
  }

  private clearSelection(): void {
    this.userRequest$.next({} as SentMessage);
    this.modalVisible$.next(false);
  }

  async onSave(userInput: string, message: SentMessage): Promise<void> {
    const teamId = this.contextService.currentProcessId$.value;
    if (!teamId) {
      console.error('Cannot process human input: no team selected');
      return;
    }
    try {
      // The INNER `message.message.id` — the question's own id, which the
      // server's human-input route resolves the question by — never the
      // envelope `message.id`, which names nothing there (404). The run-tree
      // dialog answers with the same inner id.
      await this.apiService.processHumanInput(teamId, userInput, message.message.id);
    } catch (error) {
      console.error('Failed to process human input:', error);
    } finally {
      this.modalVisible$.next(false);
    }
  }
}
