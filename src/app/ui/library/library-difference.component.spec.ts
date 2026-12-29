import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  NuMonacoEditorDiffComponent,
  NuMonacoEditorDiffModel,
  NuMonacoEditorEvent,
} from '@ng-util/monaco-editor';

import { provideTranslateTesting } from '../../../testing/i18n-testing';
import { makeSkill } from '../../../testing/library-builders';
import { LibraryApiService } from '../../core/platform/http/library-api.service';
import { LibraryDifferenceComponent } from './library-difference.component';

/** The real one loads Monaco from its CDN, and outlives the spec. */
@Component({ selector: 'nu-monaco-diff-editor', template: '' })
class StubDiffEditorComponent {
  readonly height = input<string>();
  readonly old = input<NuMonacoEditorDiffModel>();
  readonly new = input<NuMonacoEditorDiffModel>();
  readonly options = input<Record<string, unknown>>();
  readonly event = output<NuMonacoEditorEvent>();
}

describe('LibraryDifferenceComponent', () => {
  let fixture: ComponentFixture<LibraryDifferenceComponent>;
  let api: jasmine.SpyObj<LibraryApiService>;

  const text = (selector: string): string | undefined =>
    (fixture.nativeElement as HTMLElement).querySelector(selector)?.textContent?.trim();
  const editor = (): StubDiffEditorComponent | undefined =>
    fixture.debugElement.query(By.directive(StubDiffEditorComponent))?.componentInstance;

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(LibraryDifferenceComponent);
    fixture.componentRef.setInput('mine', { description: 'Mine', content: 'same' });
    fixture.componentRef.setInput('sharedId', 'all');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    api = jasmine.createSpyObj<LibraryApiService>('LibraryApiService', ['get']);
    api.get.and.resolveTo(makeSkill({ description: 'Shared', content: 'same' }));
    TestBed.configureTestingModule({
      imports: [LibraryDifferenceComponent],
      providers: [provideTranslateTesting(), { provide: LibraryApiService, useValue: api }],
    });
    TestBed.overrideComponent(LibraryDifferenceComponent, {
      remove: { imports: [NuMonacoEditorDiffComponent] },
      add: { imports: [StubDiffEditorComponent] },
    });
  });

  it("compares the user's version with the shared one, the description included", async () => {
    await render();
    expect(api.get).toHaveBeenCalledOnceWith('skills', 'all');
    expect(editor()!.old()).toEqual({ code: 'Mine\n\nsame' });
    expect(editor()!.new()).toEqual({ code: 'Shared\n\nsame' });
    expect(editor()!.options()).toEqual(jasmine.objectContaining({ readOnly: true }));
    expect(text('.difference__notice')).toBe('library.outdated.legend');
  });

  it('starts the editor only when the shared skill is there', async () => {
    api.get.and.returnValue(new Promise(() => undefined));
    await render();
    expect(editor()).toBeUndefined();
    expect(text('[role="status"]')).toBe('library.loading');
  });

  it('says that the shared skill could not be read', async () => {
    api.get.and.rejectWith(new Error('down'));
    await render();
    expect(editor()).toBeUndefined();
    expect(text('[role="alert"]')).toBe('library.outdated.error');
  });

  it('says that the editor could not be loaded', async () => {
    await render();
    editor()!.event.emit({ type: 'init' });
    fixture.detectChanges();
    expect(editor()).toBeDefined();

    editor()!.event.emit({ type: 'load-error' });
    fixture.detectChanges();
    expect(editor()).toBeUndefined();
    expect(text('[role="alert"]')).toBe('library.outdated.error');
  });
});
