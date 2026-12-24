import { render } from 'preact';
import './styles/index.css';
import { App } from './App.tsx';
import { onRefused, onSessionExpired } from './lib/api.ts';
import { confirmDiscard } from './lib/leave.ts';
import { type Route, route, startRouter } from './lib/router.ts';
import { recheckPerson } from './lib/session.ts';
import { hasUnsavedChanges, initPreferences, promptLogin } from './lib/store.ts';

initPreferences();
onSessionExpired(promptLogin);
onRefused(recheckPerson);

/** Going to another part of the settings leaves the form as it is. */
const isSameForm = (next: Route) => {
  const now = route.value;
  return next.page === 'settings' && now.page === 'settings' && next.siteId === now.siteId;
};
startRouter((next) => (hasUnsavedChanges() && !isSameForm(next) ? confirmDiscard() : true));

addEventListener('beforeunload', (event) => {
  if (hasUnsavedChanges()) event.preventDefault();
});

// The script of an add-on imports them from this file, see host.ts.
export * from './host.ts';

render(<App />, document.getElementById('app')!);
