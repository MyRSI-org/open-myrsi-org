import { useSyncExternalStore } from 'react';
import { documentGround, GROUND_ATTR, type Ground } from '../lib/ground';

// The ground the document's body wears now (lib/ground.ts documentGround), for a colour that is data drawn in code and fitted for
// the ground at paint time (lib/orgTheme.ts fitColourForGround: a service type's icon). The body's attribute is the one truth:
// TenantSurface writes the member's choice or the org's there, and the server and the body script before it. A change of ground
// re-renders the reader as the body changes, so the fitted colour moves with the page.
function subscribe(listener: () => void): () => void {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) return () => undefined;
    const observer = new MutationObserver(listener);
    observer.observe(document.body, { attributes: true, attributeFilter: [GROUND_ATTR] });
    return () => observer.disconnect();
}

const readClient = (): Ground => documentGround();
const readServer = (): Ground => 'dark';

/** 'light' while <body> wears the light ground, else 'dark'. */
export function useDocumentGround(): Ground {
    return useSyncExternalStore(subscribe, readClient, readServer);
}
