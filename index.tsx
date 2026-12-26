import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/utility/ErrorBoundary';
import { installAvatarFallback } from './lib/avatarFallback';
import { printConsoleBanner } from './lib/consoleBanner';
import { applyMotionChoice, MOTION_STORE } from './lib/motion';

// Handle stale chunk errors after deployments.
// Vite fires this event when a dynamic import (lib/preloadable.tsx) fails to load; held here, the import answers undefined.
// Instead of auto-reloading (which is jarring and can loop on Safari),
// let the error propagate to the ErrorBoundary which gives the user control
// via the "Reinitialize System" button. lib/preloadable.tsx reads that undefined as a
// failed load and tries a drawn page's code once more.
window.addEventListener('vite:preloadError', (e) => {
  e.preventDefault();
});

// The member's own Reduce motion (Settings › Motion) is on <html> before the first paint.
applyMotionChoice();
window.addEventListener('storage', (e) => { if (e.key === MOTION_STORE) applyMotionChoice(); });
installAvatarFallback();
printConsoleBanner();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <ErrorBoundary root>
    <App />
  </ErrorBoundary>
);