import { inject, Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

import { HttpError } from '../../platform/http/fetch.service';
import { LibraryApiService } from '../../platform/http/library-api.service';

/**
 * Whether this server has a library at all.
 *
 * A 404 on the list of skills is the normal answer of a server without one, so
 * the question is silent and its answer is kept for the session. Any other
 * failure says nothing about the library: the console offers the page, which
 * shows the error, and the next caller asks again. That matters with login on,
 * where the rail's first question can go out before the session exists.
 */
@Injectable({ providedIn: 'root' })
export class LibraryAvailabilityService {
  private readonly api = inject(LibraryApiService);
  private readonly availableSubject = new BehaviorSubject(false);
  private answer: Promise<boolean> | null = null;

  /** False until the first answer. */
  readonly available$ = this.availableSubject.asObservable();

  /** Ask once, and share the answer. Never rejects. */
  check(): Promise<boolean> {
    this.answer ??= this.ask();
    return this.answer;
  }

  private async ask(): Promise<boolean> {
    let available = true;
    try {
      await this.api.listSkills();
    } catch (err) {
      available = !(err instanceof HttpError && err.status === 404);
      if (available) {
        this.answer = null;
      }
    }
    this.availableSubject.next(available);
    return available;
  }
}
