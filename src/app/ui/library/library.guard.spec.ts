import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { ConfigService } from '../../core/platform/config/config.service';
import { FetchService, HttpError } from '../../core/platform/http/fetch.service';
import { libraryGuard } from './library.guard';

@Component({ template: '' })
class PageComponent {}

describe('libraryGuard', () => {
  let fetchSpy: jasmine.Spy;

  beforeEach(() => {
    fetchSpy = jasmine.createSpy('fetch').and.resolveTo([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', component: PageComponent },
          { path: 'library', component: PageComponent, canActivate: [libraryGuard] },
        ]),
        { provide: FetchService, useValue: { fetch: fetchSpy } },
        { provide: ConfigService, useValue: { api: '' } },
      ],
    });
  });

  async function visit(): Promise<string> {
    await RouterTestingHarness.create('/library');
    return TestBed.inject(Router).url;
  }

  it('opens the page when the server has a library', async () => {
    expect(await visit()).toBe('/library');
  });

  it('lands on the home page on a 404', async () => {
    fetchSpy.and.rejectWith(new HttpError('Not Found', 404, null));
    expect(await visit()).toBe('/');
  });

  it('opens the page on any other failure, which the page then shows', async () => {
    fetchSpy.and.rejectWith(new HttpError('Server Error', 500, null));
    expect(await visit()).toBe('/library');
  });
});
