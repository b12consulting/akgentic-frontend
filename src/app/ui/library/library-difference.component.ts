import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  OnInit,
  signal,
} from '@angular/core';
import {
  NuMonacoEditorDiffComponent,
  NuMonacoEditorDiffModel,
  NuMonacoEditorEvent,
} from '@ng-util/monaco-editor';
import { TranslatePipe } from '@ngx-translate/core';

import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { SkillRecord } from '../../core/protocol/library.interface';

type SkillText = Pick<SkillRecord, 'description' | 'content'>;

function toModel({ description, content }: SkillText): NuMonacoEditorDiffModel {
  return { code: `${description}\n\n${content}` };
}

/**
 * What the shared skill changes in the user's version.
 *
 * Load it in a `@defer` block: it brings the Monaco wrapper.
 */
@Component({
  selector: 'app-library-difference',
  imports: [NuMonacoEditorDiffComponent, TranslatePipe],
  templateUrl: './library-difference.component.html',
  styleUrl: './library-difference.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryDifferenceComponent implements OnInit {
  private readonly api = inject(LibraryApiService);

  readonly mine = input.required<SkillText>();
  readonly sharedId = input.required<string>();

  /** Both texts at once: the editor reads them only when it starts. */
  readonly texts = signal<
    { mine: NuMonacoEditorDiffModel; shared: NuMonacoEditorDiffModel } | 'loading' | 'error'
  >('loading');

  /** One stable object: a new one would start the editor again. */
  readonly options: Record<string, unknown> = {
    theme: 'vs',
    automaticLayout: true,
    readOnly: true,
    renderSideBySide: false,
    diffWordWrap: 'on',
    ignoreTrimWhitespace: false,
    hideUnchangedRegions: { enabled: true },
  };

  async ngOnInit(): Promise<void> {
    try {
      const shared = await this.api.get('skills', this.sharedId());
      this.texts.set({ mine: toModel(this.mine()), shared: toModel(shared) });
    } catch {
      this.texts.set('error');
    }
  }

  /** Monaco comes from a CDN, which may be out of reach. */
  onEditorEvent({ type }: NuMonacoEditorEvent): void {
    if (type === 'load-error') this.texts.set('error');
  }
}
