/// <reference types="vite/client" />
import React from 'react';
import BootSplash from './components/shared/BootSplash';
import { preloadable } from './lib/preloadable';

// One organisation: every address of this server is its dashboard, its public page or its sign-in.
const DashboardApp = preloadable(() => import('./DashboardApp'), { fallback: <BootSplash cold />, reload: true });

// A preview of the screen parts, for development only: a production build leaves it out.
const KitPreview = import.meta.env.DEV
    ? preloadable(() => import('./components/shared/ui/surface/KitPreview'), { fallback: <div className="min-h-dvh bg-ground" />, reload: true })
    : null;

export default function App() {
    if (KitPreview && window.location.pathname === '/__kit') return <KitPreview />;
    return <DashboardApp subdomain="org" />;
}
