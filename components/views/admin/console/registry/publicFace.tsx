import React from 'react';
import { consolePageCode } from './consolePageCode';
import type { ConsolePageRenderProps } from './types';
import Identity from '../publicFace/IdentityPage';
import Sounds from '../publicFace/SoundsPage';
import LinkPreview from '../publicFace/LinkPreviewPage';

/**
 * Branding. Identity is where the org says who it is, once, for everyone; each other tab is one audience and only its own
 * settings: Public page (visitors), Other orgs (the Directory, /orgs and partners' Relations), Clients (the terms and their
 * invite), Sounds (what members hear) and Link preview. The Public page and Clients load on their own (the door's preview,
 * the terms editor), as the tabs did: each names its own `preload`, so the registry's load of the page takes its code too and
 * it is drawn in one go (lib/preloadable.tsx).
 */
const PublicPage = consolePageCode(() => import('../publicFace/PublicPagePage'));
const Clients = consolePageCode(() => import('../publicFace/ClientsPage'));

export function IdentityPage(props: ConsolePageRenderProps) {
    return <Identity {...props} />;
}

export function SoundsPage(props: ConsolePageRenderProps) {
    return <Sounds {...props} />;
}

export function LinkPreviewPage(props: ConsolePageRenderProps) {
    return <LinkPreview {...props} />;
}

export function PublicPagePage(props: ConsolePageRenderProps) {
    return <PublicPage {...props} />;
}
PublicPagePage.preload = PublicPage.preload;

export function ClientsPage(props: ConsolePageRenderProps) {
    return <Clients {...props} />;
}
ClientsPage.preload = Clients.preload;
