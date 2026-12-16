import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

import { InspectorMember } from '../../../../services/console/inspector/team-panel/team-members.selector';

/**
 * One member of the team, as a row in the inspector.
 *
 * A BUTTON, not a div. The mock draws these cards as inert `<div>`s even though
 * the inspector has a Member tab whose entire purpose is to show one member in
 * detail — so the card is the obvious way in and the prototype leaves it
 * unwired and unreachable from the keyboard. The row emits its agent_id and
 * lets whoever mounts the panel decide what "select" means.
 *
 * `selected` means "show this member in the Member tab", as it has since Epic
 * 56. The card decides nothing about what that means — the host routes it. A
 * human SEAT never emits it: the Member tab lists agents only, so a seat's card
 * is not a control.
 *
 * `reply` means "answer this seat's waiting question". It is offered only
 * while the member has one (`waiting > 0`), by a button BESIDE the card, never
 * inside it. The host decides which question and opens the dialog.
 *
 * Everything rendered here is pre-derived by `buildInspectorTeam`: the label,
 * the monogram, the role KEY and the depth. The card decides nothing about who
 * a member is, which is what keeps this list and the team graph in agreement.
 */
@Component({
  selector: 'app-member-card',
  standalone: true,
  imports: [NgTemplateOutlet, TranslatePipe],
  templateUrl: './member-card.component.html',
  styleUrl: './member-card.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MemberCardComponent {
  @Input({ required: true }) member!: InspectorMember;

  /** Emits the member's agent_id. The card was activated. */
  @Output() selected = new EventEmitter<string>();

  /** Emits the member's agent_id. Its Reply was pressed. */
  @Output() reply = new EventEmitter<string>();

  onSelect(): void {
    this.selected.emit(this.member.id);
  }

  onReply(): void {
    this.reply.emit(this.member.id);
  }

  /** Both keys spelled out, so the i18n audit sees each one referenced. */
  get waitingKey(): string {
    return this.member.waiting === 1
      ? 'inspector.questionsWaitingOne'
      : 'inspector.questionsWaitingMany';
  }
}
