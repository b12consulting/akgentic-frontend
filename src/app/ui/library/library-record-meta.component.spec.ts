import { ComponentFixture, TestBed } from '@angular/core/testing';

import { provideTranslateTesting } from '../../../testing/i18n-testing';
import { makeMemory } from '../../../testing/library-builders';
import { MemoryRecord } from '../../core/protocol/library.interface';
import { LibraryRecordMetaComponent } from './library-record-meta.component';

describe('LibraryRecordMetaComponent', () => {
  let fixture: ComponentFixture<LibraryRecordMetaComponent>;

  function render(overrides: Partial<MemoryRecord> = {}): void {
    TestBed.configureTestingModule({
      imports: [LibraryRecordMetaComponent],
      providers: [provideTranslateTesting()],
    });
    fixture = TestBed.createComponent(LibraryRecordMetaComponent);
    fixture.componentRef.setInput('record', makeMemory(overrides));
    fixture.componentRef.setInput('currentUserId', 'u-1');
    fixture.detectChanges();
  }

  const texts = (name: string): string[] =>
    Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        `[data-test="${name}"]`,
      ),
      // `innerText` keeps the parts of a chip apart, as the layout does.
      (el) => el.innerText.replace(/\s+/g, ' ').trim(),
    );

  it('says whether the record is personal or shared', () => {
    render();
    expect(texts('owner')).toEqual(['library.personal']);

    fixture.componentRef.setInput('record', makeMemory({ owner: '_shared' }));
    fixture.detectChanges();
    expect(texts('owner')).toEqual(['library.shared']);
  });

  it('says a record without conditions applies everywhere', () => {
    render();
    expect(texts('condition')).toEqual(['library.everywhere']);
  });

  it('shows the scope id and each metadata pair, in order', () => {
    render({
      scope: {
        scope_id: 'billing',
        metadata: [
          { key: 'client', value: 'acme' },
          { key: 'area', value: 'tax' },
        ],
      },
    });
    expect(texts('condition')).toEqual(['billing', 'client acme', 'area tax']);
  });

  it('shows a metadata condition alone', () => {
    render({ scope: { scope_id: '', metadata: [{ key: 'client', value: 'acme' }] } });
    expect(texts('condition')).toEqual(['client acme']);
  });

  it('tells a scope from a metadata condition by its icon and its shape', () => {
    render({ scope: { scope_id: 'billing', metadata: [{ key: 'client', value: 'acme' }] } });
    const [scope, metadata] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('[data-test="condition"]'),
    );

    // The name is what a screen reader hears before the id.
    const scopeIcon = scope.querySelector('.pi-user')!;
    expect(scopeIcon.getAttribute('role')).toBe('img');
    expect(scopeIcon.getAttribute('aria-label')).toBe('library.scope');
    expect(metadata.querySelector('.pi-tag')!.getAttribute('aria-hidden')).toBe('true');

    expect(getComputedStyle(metadata).borderRadius).toBe('5px');
    expect(getComputedStyle(scope).borderRadius).not.toBe('5px');
    expect(scope.querySelector('.meta__value')?.textContent).toBe('billing');
    expect(metadata.querySelector('.meta__value')?.textContent).toBe('acme');
  });

  it('names the current user "You"', () => {
    render();
    expect(texts('author')).toEqual(['library.you']);
  });

  it('names another person by their id', () => {
    render({ author: { user_id: 'u-2', team_id: null, agent: null } });
    expect(texts('author')).toEqual(['u-2']);
  });

  it("names the agent, not the user it works for", () => {
    render({ author: { user_id: 'u-1', team_id: 't-1', agent: '@Writer' } });
    expect(texts('author')).toEqual(['@Writer']);
  });

  it('shows the last change, not the creation', () => {
    render({ created_at: '2020-01-01T12:00:00Z', updated_at: '2026-06-15T12:00:00Z' });
    expect(texts('updated')[0]).toContain('6/15/26');
  });
});
