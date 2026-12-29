import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import {
  AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
} from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { TextareaModule } from 'primeng/textarea';

import { HttpError } from '../../core/platform/http/fetch.service';
import {
  LibraryScope,
  MemoryRecord,
  SHARED_OWNER,
  SkillRecord,
} from '../../core/protocol/library.interface';
import { conditionsInUse } from '../../core/services/library/library-conditions';
import { LibraryService } from '../../core/services/library/library.service';

/** What the form is open on. A `null` record is a creation. */
export type LibraryFormTarget =
  | { readonly kind: 'skills'; readonly record: SkillRecord | null }
  | { readonly kind: 'memories'; readonly record: MemoryRecord | null };

type MetadataLine = FormGroup<{ key: FormControl<string>; value: FormControl<string> }>;

/** Why a request failed: a key of ours, or the server's own text. */
type Failure = { readonly key: string } | { readonly text: string };

const MAX_TEXT = 300;
const MAX_CONTENT = 20_000;

/** In code points, as the server counts. */
function sizeOf(text: string): number {
  return [...text].length;
}

function notBlank(control: AbstractControl<string>): ValidationErrors | null {
  return control.value.trim() === '' ? { blank: true } : null;
}

function atMost(max: number, sent: (value: string) => string): ValidatorFn {
  return (control: AbstractControl<string>) =>
    sizeOf(sent(control.value)) > max ? { tooLong: true } : null;
}

/** A line with neither a key nor a value is ignored, so it is valid. */
function wholeLine(line: AbstractControl<{ key: string; value: string }>): ValidationErrors | null {
  const { key, value } = line.value;
  return (key.trim() === '') === (value.trim() === '') ? null : { incomplete: true };
}

function textControl(...validators: ValidatorFn[]): FormControl<string> {
  return new FormControl('', { nonNullable: true, validators });
}

/** A `422` is a rule of the server's, which only its own text explains. */
function failureOf(err: unknown, otherwise: string): Failure {
  if (!(err instanceof HttpError)) return { key: otherwise };
  switch (err.status) {
    case 403:
      return { key: 'library.form.forbidden' };
    case 404:
      return { key: 'library.form.gone' };
    case 409:
      return { key: 'library.form.conflict' };
    case 422: {
      const detail = (err.body as { detail?: unknown } | null | undefined)?.detail;
      // FastAPI's own validation errors put a list there.
      return typeof detail === 'string' && detail.trim() !== ''
        ? { text: detail }
        : { key: otherwise };
    }
    default:
      return { key: otherwise };
  }
}

/**
 * Creates or edits one skill or one memory, in a dialog of its own.
 *
 * Only a save or Cancel closes it: a failure keeps everything the user typed.
 * The host creates one instance per opening.
 */
@Component({
  selector: 'app-library-record-form',
  imports: [
    ButtonModule,
    DialogModule,
    InputTextModule,
    NgTemplateOutlet,
    ReactiveFormsModule,
    TextareaModule,
    TranslatePipe,
  ],
  templateUrl: './library-record-form.component.html',
  styleUrl: './library-record-form.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryRecordFormComponent implements OnInit {
  private readonly library = inject(LibraryService);
  private readonly destroyRef = inject(DestroyRef);

  readonly target = input.required<LibraryFormTarget>();
  readonly isAdmin = input.required<boolean>();

  readonly saved = output<void>();
  readonly cancelled = output<void>();

  /** The fields of both kinds. Those of the other kind are disabled. */
  readonly form = new FormGroup({
    name: textControl(notBlank),
    description: textControl(notBlank),
    content: textControl(
      notBlank,
      atMost(MAX_CONTENT, (content) => content),
    ),
    text: textControl(
      notBlank,
      atMost(MAX_TEXT, (text) => text.trim()),
    ),
    tag: textControl(),
    scopeId: textControl(),
    metadata: new FormArray<MetadataLine>([]),
  });

  readonly maxText = MAX_TEXT;
  readonly maxContent = MAX_CONTENT;

  readonly share = signal(false);
  /** A request is in flight. */
  readonly busy = signal(false);
  readonly failure = signal<Failure | null>(null);
  /** The record changed since it was read, and was not reloaded yet. */
  readonly stale = signal(false);

  readonly canShare = computed(
    () => this.isAdmin() && this.target().kind === 'skills' && this.target().record === null,
  );
  /** Shared already, or about to be. It cannot take a metadata condition. */
  readonly shared = computed(
    () => this.share() || this.target().record?.owner === SHARED_OWNER,
  );
  readonly titleKey = computed(() => {
    const { kind, record } = this.target();
    if (kind === 'skills') return record ? 'library.editSkill' : 'library.newSkill';
    return record ? 'library.editMemory' : 'library.newMemory';
  });
  readonly suggestions = computed(() => {
    const records = [...this.library.skills().records, ...this.library.memories().records];
    return conditionsInUse(records.map((record) => record.scope));
  });

  /** The version the form was filled from. */
  private version = 0;

  ngOnInit(): void {
    const { kind, record } = this.target();
    const { name, description, content, text, tag } = this.form.controls;
    const unused = kind === 'skills' ? [text, tag] : [name, description, content];
    unused.forEach((control) => control.disable());
    if (record) {
      this.fill(record);
    }
  }

  get textSize(): number {
    return sizeOf(this.form.controls.text.value.trim());
  }

  get contentSize(): number {
    return sizeOf(this.form.controls.content.value);
  }

  valuesFor(line: MetadataLine): readonly string[] {
    return this.suggestions().metadata.get(line.controls.key.value.trim()) ?? [];
  }

  addMetadata(key = '', value = ''): void {
    const line: MetadataLine = new FormGroup(
      { key: textControl(), value: textControl() },
      { validators: wholeLine },
    );
    line.setValue({ key, value });
    this.form.controls.metadata.push(line);
  }

  async save(): Promise<void> {
    if (this.busy() || this.form.invalid) return;
    this.busy.set(true);
    this.failure.set(null);
    this.stale.set(false);
    try {
      await this.send();
    } catch (err) {
      this.stale.set(err instanceof HttpError && err.status === 409);
      this.failure.set(failureOf(err, 'library.form.failed'));
      return;
    } finally {
      this.busy.set(false);
    }
    // The user may have left the page meanwhile.
    if (!this.destroyRef.destroyed) {
      this.saved.emit();
    }
  }

  /** Replace what was typed with the current record. */
  async reload(): Promise<void> {
    const { kind, record } = this.target();
    if (this.busy() || !record) return;
    this.busy.set(true);
    try {
      const current = await this.library.reload(kind, record.id);
      if (current) {
        this.fill(current);
      }
      this.stale.set(false);
      this.failure.set(current ? null : { key: 'library.form.gone' });
    } catch (err) {
      this.failure.set(failureOf(err, 'library.form.reloadFailed'));
    } finally {
      this.busy.set(false);
    }
  }

  private fill(record: SkillRecord | MemoryRecord): void {
    this.version = record.version;
    this.form.patchValue(
      'text' in record
        ? { text: record.text, tag: record.tag ?? '' }
        : { name: record.name, description: record.description, content: record.content },
    );
    this.form.controls.scopeId.setValue(record.scope.scope_id);
    this.form.controls.metadata.clear();
    record.scope.metadata.forEach(({ key, value }) => this.addMetadata(key, value));
  }

  private send(): Promise<void> {
    const { kind, record } = this.target();
    const { name, description, content, text, tag } = this.form.getRawValue();
    const scope = this.scope();
    const expected_version = this.version;

    if (kind === 'skills') {
      const skill = { name: name.trim(), description: description.trim(), content, scope };
      return record
        ? this.library.update(kind, record.id, { ...skill, expected_version })
        : this.library.create(kind, this.share() ? { ...skill, shared: true } : skill);
    }
    const memory = { text: text.trim(), tag: tag.trim() || null, scope };
    return record
      ? this.library.update(kind, record.id, { ...memory, expected_version })
      : this.library.create(kind, memory);
  }

  private scope(): LibraryScope {
    const { scopeId, metadata } = this.form.getRawValue();
    return {
      scope_id: scopeId.trim(),
      metadata: metadata
        .map(({ key, value }) => ({ key: key.trim(), value: value.trim() }))
        .filter(({ key }) => key !== ''),
    };
  }
}
