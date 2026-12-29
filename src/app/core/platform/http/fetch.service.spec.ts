import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NOTIFICATION_PORT, NotificationPort } from '../notification/notification.port';

import { AuthService } from '../auth/auth.service';
import { ConfigService } from '../config/config.service';
import {
  FetchFailure,
  FetchService,
  HttpError,
  NetworkError,
} from './fetch.service';

/** Build a minimal `Response`-like object usable by `FetchService.fetch`. */
function makeResponse({
  ok = true,
  status = 200,
  statusText = 'OK',
  contentLength = null,
  jsonValue,
  textValue,
  throwOnJson = false,
}: {
  ok?: boolean;
  status?: number;
  statusText?: string;
  contentLength?: string | null;
  jsonValue?: unknown;
  textValue?: string;
  throwOnJson?: boolean;
}): Response {
  const headers = new Headers();
  if (contentLength !== null) {
    headers.set('content-length', contentLength);
  }
  const resp: Partial<Response> = {
    ok,
    status,
    statusText,
    headers,
    clone: function clone(): Response {
      return makeResponse({
        ok,
        status,
        statusText,
        contentLength,
        jsonValue,
        textValue,
        throwOnJson,
      });
    } as Response['clone'],
    json: async (): Promise<unknown> => {
      if (throwOnJson) {
        throw new SyntaxError('not JSON');
      }
      return jsonValue;
    },
    text: async (): Promise<string> => textValue ?? '',
  };
  return resp as Response;
}

/** A bodyless 401, the answer for a request on an absent or expired session. */
function unauthorized(): Response {
  return makeResponse({
    ok: false,
    status: 401,
    statusText: 'Unauthorized',
    textValue: '',
    throwOnJson: true,
  });
}

/** Await a call expected to reject, and hand back what it rejected with. */
async function failureOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (err) {
    return err;
  }
  throw new Error('expected the call to reject');
}

describe('FetchService', () => {
  let service: FetchService;
  let notificationsSpy: jasmine.SpyObj<NotificationPort>;
  let authSpy: jasmine.SpyObj<AuthService>;
  let config: { hideLogin: boolean };
  let originalFetch: typeof fetch;

  beforeEach(() => {
    notificationsSpy = jasmine.createSpyObj<NotificationPort>('NotificationPort', [
      'notify',
      'dismiss',
      'clear',
    ]);
    authSpy = jasmine.createSpyObj<AuthService>('AuthService', [
      'sessionExpired',
      'probeSession',
    ]);
    authSpy.probeSession.and.resolveTo('unknown');
    config = { hideLogin: false };

    TestBed.configureTestingModule({
      providers: [
        FetchService,
        { provide: NOTIFICATION_PORT, useValue: notificationsSpy },
        { provide: ConfigService, useValue: config },
        { provide: AuthService, useValue: authSpy },
      ],
    });

    service = TestBed.inject(FetchService);
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('responseType: default JSON behaviour (existing callers unaffected)', () => {
    it('calls response.json() when responseType is omitted', async () => {
      const payload = { foo: 'bar' };
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.resolveTo(makeResponse({ jsonValue: payload }));

      const result = await service.fetch({ url: 'https://x/api' });

      expect(result).toEqual(payload);
    });

    it('calls response.json() when responseType is explicitly "json"', async () => {
      const payload = { a: 1 };
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.resolveTo(makeResponse({ jsonValue: payload }));

      const result = await service.fetch({
        url: 'https://x/api',
        responseType: 'json',
      });

      expect(result).toEqual(payload);
    });
  });

  describe('responseType: "text"', () => {
    it('calls response.text() and returns the raw string, not JSON', async () => {
      const yamlText = 'namespace: foo\nname: My NS\n';
      // Response body would NOT parse as JSON — confirms we never call .json()
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          textValue: yamlText,
          throwOnJson: true,
        })
      );

      const result = await service.fetch({
        url: 'https://x/admin/catalog/namespace/foo/export',
        responseType: 'text',
      });

      expect(result).toBe(yamlText);
    });

    it('preserves the non-OK error path (notification fired) even with text body', async () => {
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          textValue: 'boom',
          throwOnJson: true,
        })
      );

      // Non-OK responses now throw HttpError (Story 11.3) — the toast still
      // fires as a side-effect before the throw.
      await expectAsync(
        service.fetch({
          url: 'https://x/admin/catalog/namespace/foo/export',
          responseType: 'text',
        })
      ).toBeRejected();

      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      const call = notificationsSpy.notify.calls.first().args[0];
      expect(call.severity).toBe('error');
    });

    it('returns undefined on 204 No Content even in text mode', async () => {
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          status: 204,
          statusText: 'No Content',
          contentLength: '0',
          textValue: '',
        })
      );

      const result = await service.fetch({
        url: 'https://x/admin/catalog/namespace/foo/export',
        responseType: 'text',
      });

      expect(result).toBeUndefined();
    });
  });

  describe('responseType: "blob"', () => {
    const request = { url: 'https://x/api/export', responseType: 'blob' as const };

    it('returns the file as it is', async () => {
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.resolveTo(new Response(new Blob(['not json'], { type: 'text/plain' })));

      const result = await service.fetch(request);

      expect(result).toBeInstanceOf(Blob);
      expect(await result.text()).toBe('not json');
    });

    it('toasts and throws on an error, as the other types do', async () => {
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.resolveTo(new Response('{"detail":"no"}', { status: 403 }));

      const err = (await failureOf(service.fetch(request))) as HttpError;

      expect(err.status).toBe(403);
      expect(err.body).toEqual({ detail: 'no' });
      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
    });

    it('returns undefined on an empty answer', async () => {
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.resolveTo(new Response(null, { status: 204 }));

      expect(await service.fetch(request)).toBeUndefined();
    });
  });

  describe('credentials: include injection', () => {
    it('injects credentials: "include" when hideLogin is false (default behaviour preserved)', async () => {
      const fetchSpy = jasmine
        .createSpy('fetch')
        .and.resolveTo(makeResponse({ jsonValue: {} }));
      globalThis.fetch = fetchSpy;

      await service.fetch({ url: 'https://x/api' });

      const opts = fetchSpy.calls.first().args[1] as RequestInit;
      expect(opts.credentials).toBe('include');
    });
  });

  // --- Story 11.3 — HttpError thrown on non-OK ---------------------------

  describe('HttpError on non-OK (Story 11.3)', () => {
    it('throws an HttpError with status and parsed JSON body on 422', async () => {
      const errBody = {
        namespace: 'foo',
        ok: false,
        global_errors: ['bad'],
        entry_issues: [],
      };
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          jsonValue: errBody,
          textValue: JSON.stringify(errBody),
        }),
      );

      let caught: unknown = null;
      try {
        await service.fetch({ url: 'https://x/admin/catalog/namespace/import' });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeTruthy();
      expect(caught instanceof HttpError).toBeTrue();
      const httpErr = caught as HttpError;
      expect(httpErr.status).toBe(422);
      expect(httpErr.body).toEqual(errBody);
      expect(httpErr.name).toBe('HttpError');
      // `.message` must still match the existing notification text shape,
      // so existing Error-catching callers keep receiving the same string.
      expect(httpErr.message).toContain('Request failed');
    });

    it('throws HttpError on 500 with raw-text body when JSON parse fails', async () => {
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          textValue: 'boom',
          throwOnJson: true,
        }),
      );

      let caught: unknown = null;
      try {
        await service.fetch({ url: 'https://x/api' });
      } catch (err) {
        caught = err;
      }

      expect(caught instanceof HttpError).toBeTrue();
      const httpErr = caught as HttpError;
      expect(httpErr.status).toBe(500);
      expect(httpErr.body).toBe('boom');
    });

    it('HttpError preserves the existing `.message` shape for backwards-compat', async () => {
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          jsonValue: { detail: 'Nope' },
          textValue: JSON.stringify({ detail: 'Nope' }),
        }),
      );

      await expectAsync(service.fetch({ url: 'https://x/api' })).toBeRejected();

      // The surface the notification uses must still be the same shape
      // ("Request failed: ...\n\n<detail>") so existing callers' catch-on-
      // Error branches see the same message.
      const toastArgs = notificationsSpy.notify.calls.first().args[0];
      expect(toastArgs.summary as string).toContain('Request failed');
      expect(toastArgs.summary as string).toContain('Nope');
    });

    it('a 401 the probe confirms as expired goes to login, raises no toast, and still throws HttpError 401', async () => {
      authSpy.probeSession.and.resolveTo('expired');
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(unauthorized());

      const caught = await failureOf(service.fetch({ url: 'https://x/api' }));

      expect(authSpy.probeSession).toHaveBeenCalledTimes(1);
      expect(authSpy.sessionExpired).toHaveBeenCalledTimes(1);
      expect(notificationsSpy.notify).not.toHaveBeenCalled();
      expect(caught instanceof HttpError).toBeTrue();
      expect((caught as HttpError).status).toBe(401);
    });

    it('the HttpError is also a FetchFailure, and still carries status + body', async () => {
      const errBody = { detail: 'Nope' };
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
        makeResponse({
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          jsonValue: errBody,
          textValue: JSON.stringify(errBody),
        }),
      );

      let caught: unknown = null;
      try {
        await service.fetch({ url: 'https://x/api' });
      } catch (err) {
        caught = err;
      }

      // The base type is what `restoreBeforeSend` narrows on, so the relation
      // must hold on an instance FetchService actually produced — a hand-built
      // object would not prove the prototype chain survived down-levelling.
      expect(caught instanceof FetchFailure).toBeTrue();
      expect(caught instanceof HttpError).toBeTrue();
      expect(caught instanceof NetworkError).toBeFalse();
      expect((caught as HttpError).status).toBe(422);
      expect((caught as HttpError).body).toEqual(errBody);
    });
  });

  // --- Story 63-2 — a 401 is checked against the session before it toasts ---

  describe('a 401 is a session question first', () => {
    it('a 401 on a session the probe finds valid toasts, stays signed in, and throws HttpError 401', async () => {
      authSpy.probeSession.and.resolveTo('valid');
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(unauthorized());

      const caught = await failureOf(service.fetch({ url: 'https://x/api' }));

      expect(authSpy.probeSession).toHaveBeenCalledTimes(1);
      expect(authSpy.sessionExpired).not.toHaveBeenCalled();
      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      expect(notificationsSpy.notify.calls.first().args[0].severity).toBe('error');
      expect((caught as HttpError).status).toBe(401);
    });

    it('a 401 the probe cannot judge toasts and stays signed in', async () => {
      authSpy.probeSession.and.resolveTo('unknown');
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(unauthorized());

      const caught = await failureOf(service.fetch({ url: 'https://x/api' }));

      expect(authSpy.probeSession).toHaveBeenCalledTimes(1);
      expect(authSpy.sessionExpired).not.toHaveBeenCalled();
      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      expect((caught as HttpError).status).toBe(401);
    });

    it('a silent request on an expired session still goes to login', async () => {
      authSpy.probeSession.and.resolveTo('expired');
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(unauthorized());

      const caught = await failureOf(service.fetch({ url: 'https://x/api', silent: true }));

      expect(authSpy.sessionExpired).toHaveBeenCalledTimes(1);
      expect(notificationsSpy.notify).not.toHaveBeenCalled();
      expect((caught as HttpError).status).toBe(401);
    });

    for (const [status, statusText] of [
      [403, 'Forbidden'],
      [500, 'Internal Server Error'],
    ] as const) {
      it(`a ${status} toasts as before and asks nothing of the session`, async () => {
        globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(
          makeResponse({ ok: false, status, statusText, textValue: '', throwOnJson: true }),
        );

        const caught = await failureOf(service.fetch({ url: 'https://x/api' }));

        expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
        expect(authSpy.probeSession).not.toHaveBeenCalled();
        expect(authSpy.sessionExpired).not.toHaveBeenCalled();
        expect((caught as HttpError).status).toBe(status);
      });
    }

    it('a request that never landed toasts as before and asks nothing of the session', async () => {
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.rejectWith(new TypeError('Failed to fetch'));

      const caught = await failureOf(service.fetch({ url: 'https://x/api' }));

      expect(caught instanceof NetworkError).toBeTrue();
      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      expect(authSpy.probeSession).not.toHaveBeenCalled();
      expect(authSpy.sessionExpired).not.toHaveBeenCalled();
    });

    it('with the login page hidden a 401 toasts as before and asks nothing of the session', async () => {
      config.hideLogin = true;
      authSpy.probeSession.and.resolveTo('expired');
      globalThis.fetch = jasmine.createSpy('fetch').and.resolveTo(unauthorized());

      const caught = await failureOf(service.fetch({ url: 'https://x/api' }));

      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      expect(authSpy.probeSession).not.toHaveBeenCalled();
      expect(authSpy.sessionExpired).not.toHaveBeenCalled();
      expect((caught as HttpError).status).toBe(401);
    });
  });

  // --- Story 33-5 (ADR-026) — NetworkError thrown on a transport failure ---

  describe('NetworkError on a transport failure (Story 33-5)', () => {
    /** The shape `globalThis.fetch` rejects with when it never reached the
     *  server: a plain TypeError, as the platform emits. */
    function transportFailure(): Error {
      return new TypeError('Failed to fetch');
    }

    it('rejects with a NetworkError and toasts exactly once', async () => {
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.rejectWith(transportFailure());

      let caught: unknown = null;
      try {
        await service.fetch({ url: 'https://x/api' });
      } catch (err) {
        caught = err;
      }

      expect(caught instanceof NetworkError).toBeTrue();
      expect((caught as NetworkError).name).toBe('NetworkError');
      expect((caught as Error).message).toBe(
        'Server unreachable. Check your connection.',
      );
      // FetchService stays the single place that tells the user a request
      // failed — a caller adding its own toast would double up.
      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      expect(notificationsSpy.notify.calls.first().args[0].severity).toBe('error');
    });

    it('the NetworkError is a FetchFailure and an Error, has no status, and keeps the cause', async () => {
      const reason = transportFailure();
      globalThis.fetch = jasmine.createSpy('fetch').and.rejectWith(reason);

      let caught: unknown = null;
      try {
        await service.fetch({ url: 'https://x/api' });
      } catch (err) {
        caught = err;
      }

      expect(caught instanceof FetchFailure).toBeTrue();
      expect(caught instanceof Error).toBeTrue();
      // Deliberately status-free: an HttpError with `status: 0` would mis-route
      // the callers that branch on the value (422 / 401 / other).
      expect(caught instanceof HttpError).toBeFalse();
      expect('status' in (caught as object)).toBeFalse();
      expect((caught as NetworkError & { status?: unknown }).status).toBeUndefined();
      // An abort or a CORS rejection stays debuggable behind the generic text.
      expect((caught as Error).cause).toBe(reason);
    });

    it('uses a caller-supplied errorMessage verbatim as both the toast and the NetworkError message', async () => {
      globalThis.fetch = jasmine
        .createSpy('fetch')
        .and.rejectWith(transportFailure());

      let caught: unknown = null;
      try {
        await service.fetch({
          url: 'https://x/api',
          errorMessage: 'Could not reach the catalog',
        });
      } catch (err) {
        caught = err;
      }

      expect((caught as Error).message).toBe('Could not reach the catalog');
      expect(notificationsSpy.notify).toHaveBeenCalledTimes(1);
      expect(notificationsSpy.notify.calls.first().args[0].summary).toBe(
        'Could not reach the catalog',
      );
    });
  });
});

// The latch lives in the REAL AuthService, so the burst is driven through it:
// every URL answers 401, the API calls and the /auth/me probes alike.
describe('FetchService over the real AuthService — a burst of 401s', () => {
  let notificationsSpy: jasmine.SpyObj<NotificationPort>;
  let router: jasmine.SpyObj<Router>;
  let fetchSpy: jasmine.Spy;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    notificationsSpy = jasmine.createSpyObj<NotificationPort>('NotificationPort', [
      'notify',
      'dismiss',
      'clear',
    ]);
    router = jasmine.createSpyObj<Router>('Router', ['navigate']);
    router.navigate.and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [
        FetchService,
        AuthService,
        { provide: NOTIFICATION_PORT, useValue: notificationsSpy },
        { provide: ConfigService, useValue: { api: 'https://x', hideLogin: false } },
        { provide: Router, useValue: router },
      ],
    });
    originalFetch = globalThis.fetch;
    fetchSpy = jasmine.createSpy('fetch').and.callFake(async () => unauthorized());
    globalThis.fetch = fetchSpy;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('parallel 401s on an expired session navigate to login once and toast nothing', async () => {
    const service = TestBed.inject(FetchService);

    const results = await Promise.allSettled([
      service.fetch({ url: 'https://x/a' }),
      service.fetch({ url: 'https://x/b' }),
      service.fetch({ url: 'https://x/c' }),
    ]);

    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
    for (const r of results) {
      const reason = (r as PromiseRejectedResult).reason;
      expect(reason instanceof HttpError).toBeTrue();
      expect((reason as HttpError).status).toBe(401);
    }
    // Every 401 is confirmed before the latch is reached: three probes, one navigation.
    const probes = fetchSpy.calls.allArgs().filter(([url]) => url === 'https://x/auth/me');
    expect(probes.length).toBe(3);
    expect(router.navigate).toHaveBeenCalledOnceWith(['/login']);
    expect(notificationsSpy.notify).not.toHaveBeenCalled();
  });
});
