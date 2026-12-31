import { AppRouter } from './app/AppRouter';
import { useDocumentPrefs } from './lib/prefs';

export default function App() {
  useDocumentPrefs();

  /* The entrance gate lives inside the router (see `RootLayout`): the
     book's rooms open under the cover, while the standalone tools — the
     owner's door and the moderation console — are reachable by deep link
     with no cover and no inert shell in the way. */
  return <AppRouter />;
}
