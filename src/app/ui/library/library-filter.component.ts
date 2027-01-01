import { ChangeDetectionStrategy, Component, input, model, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { Select, SelectModule } from 'primeng/select';

export interface LibraryFilterOption<V> {
  readonly value: V;
  readonly label: string;
  /** Shown beside the label, if there is one. */
  readonly count?: number;
}

/** A label and a select in one control: a filter of the page, or "Group by". */
@Component({
  selector: 'app-library-filter',
  imports: [FormsModule, SelectModule, TranslatePipe],
  templateUrl: './library-filter.component.html',
  styleUrl: './library-filter.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-filter]': 'name()',
    '[class.chosen]': 'value() !== null',
  },
})
export class LibraryFilterComponent<V> {
  /** Unique on the page: the ids and the tint come from it. */
  readonly name = input.required<'owner' | 'scope' | 'metadata' | 'tag' | 'grouping'>();
  readonly labelKey = input.required<string>();
  /** Not `readonly`: `p-select` refuses it. */
  readonly options = input.required<LibraryFilterOption<V>[]>();
  /** `null` = no filter. */
  readonly value = model.required<V>();

  private readonly select = viewChild.required(Select);

  focus(): void {
    this.select().focus();
  }
}
