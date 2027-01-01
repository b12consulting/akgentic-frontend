import { HttpError } from '../../core/platform/http/fetch.service';

/** Why a request failed: a key of ours, or the server's own text. */
export type Failure = { readonly key: string } | { readonly text: string };

/** `FetchService` handles a `401`: the page adds no message of its own. */
export function isUnauthorized(err: unknown): boolean {
  return err instanceof HttpError && err.status === 401;
}

/** A `422` is a rule of the server's, which only its own text explains. */
export function failureOf(err: unknown, otherwise: string): Failure {
  if (!(err instanceof HttpError)) return { key: otherwise };
  switch (err.status) {
    case 403:
      return { key: 'library.form.forbidden' };
    case 404:
      return { key: 'library.form.gone' };
    case 409:
      return { key: 'library.form.conflict' };
    case 413:
      return { key: 'library.import.tooBig' };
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
