import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';

import { LibraryAvailabilityService } from '../../core/services/library/library-availability.service';

/** Sends a visit to a server without a library to the home page. */
export const libraryGuard: CanActivateFn = async () => {
  const home = inject(Router).createUrlTree(['']);
  return (await inject(LibraryAvailabilityService).check()) || home;
};
