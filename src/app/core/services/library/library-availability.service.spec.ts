import { TestBed } from '@angular/core/testing';

import { ConfigService } from '../../platform/config/config.service';
import { FetchService, HttpError, NetworkError } from '../../platform/http/fetch.service';
import { LibraryAvailabilityService } from './library-availability.service';

/** Over the real `LibraryApiService`, so `silent` is checked where it is read. */
describe('LibraryAvailabilityService', () => {
  let service: LibraryAvailabilityService;
  let fetchSpy: jasmine.Spy;
  let shown: boolean[];

  beforeEach(() => {
    fetchSpy = jasmine.createSpy('fetch').and.resolveTo([]);
    TestBed.configureTestingModule({
      providers: [
        { provide: FetchService, useValue: { fetch: fetchSpy } },
        { provide: ConfigService, useValue: { api: '' } },
      ],
    });
    service = TestBed.inject(LibraryAvailabilityService);
    shown = [];
    service.available$.subscribe((available) => shown.push(available));
  });

  it('is unavailable until the first answer', async () => {
    const check = service.check();
    expect(shown).toEqual([false]);

    expect(await check).toBeTrue();
    expect(shown).toEqual([false, true]);
  });

  it('asks once, silently, for every caller', async () => {
    await Promise.all([service.check(), service.check()]);
    await service.check();

    expect(fetchSpy).toHaveBeenCalledOnceWith({ url: '/library/skills', silent: true });
  });

  it('keeps a 404 for the session', async () => {
    fetchSpy.and.rejectWith(new HttpError('Not Found', 404, null));

    expect(await service.check()).toBeFalse();
    expect(await service.check()).toBeFalse();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(shown).not.toContain(true);
  });

  for (const [name, error] of [
    ['a 401', new HttpError('Unauthorized', 401, null)],
    ['a 403', new HttpError('Forbidden', 403, null)],
    ['a 500', new HttpError('Server Error', 500, null)],
    ['a network failure', new NetworkError('unreachable')],
  ] as const) {
    it(`offers the library after ${name}, and asks again`, async () => {
      fetchSpy.and.rejectWith(error);
      expect(await service.check()).toBeTrue();
      expect(shown.at(-1)).toBeTrue();

      fetchSpy.and.rejectWith(new HttpError('Not Found', 404, null));
      expect(await service.check()).toBeFalse();
      expect(shown.at(-1)).toBeFalse();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  }
});
