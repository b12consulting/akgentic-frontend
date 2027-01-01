import { Routes } from '@angular/router';
import { AuthGuard } from './core/platform/auth/auth.guard';
import { HomeComponent } from './ui/home/home.component';
import { LibraryComponent } from './ui/library/library.component';
import { libraryGuard } from './ui/library/library.guard';
import { LoginComponent } from './ui/login/login.component';
import { ProcessComponent } from './ui/process/process.component';
import { LibraryService } from './core/services/library/library.service';
import { PROCESS_PROVIDERS } from './core/services/process/session/process.providers';

/**
 * The app's routes. Epic 56 changed none of the paths: `''` stays
 * `HomeComponent` — that IS the management view the console rail deliberately
 * does not try to replace — and `login` still renders outside the chrome.
 *
 * The `title` values are translation KEYS, not copy. A plain string here
 * would go straight to the browser tab untranslated, because the router sets
 * the title synchronously off this property with no binding and no pipe in the
 * way. `TranslatedTitleStrategy` (registered in `app.config.ts`) is what makes
 * a key work — including re-resolving the tab when the user switches language,
 * which is not a navigation and so would otherwise be missed.
 *
 * Consequence worth knowing before adding a route: a `title` whose key is not
 * in `en.json` renders as the key itself in the tab. The locale-parity spec
 * catches an en/fr mismatch; it cannot catch a key nobody defined.
 */
export const routes: Routes = [
  {
    path: '',
    component: HomeComponent,
    title: 'title.home',
    canActivate: [AuthGuard],
  },
  {
    path: 'process/:id',
    component: ProcessComponent,
    title: 'title.process',
    canActivate: [AuthGuard],
    providers: PROCESS_PROVIDERS,
  },
  {
    path: 'library',
    component: LibraryComponent,
    title: 'title.library',
    // `AuthGuard` first: both run at once and the first in the list wins, so an
    // expired session goes to login whatever the library answered.
    canActivate: [AuthGuard, libraryGuard],
    providers: [LibraryService],
  },
  { path: 'login', component: LoginComponent, title: 'title.login' },
];
