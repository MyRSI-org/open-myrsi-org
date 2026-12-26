import React from 'react';
import { useOrgFace } from './orgFaceModel';

/**
 * The foot of the client's app (direction A): the org's name and its tagline (its own words, in the reading face), its Terms
 * of Service (a page every Client may open: CLIENT_EXTRA_VIEWS), and the platform's mark. The client shell draws it under
 * every client page, a bar that stays at the foot of the window. One line; on a phone the tagline and the mark step aside,
 * and a long name gives way before Terms. It meets the screen's foot, so it clears the home indicator and the phone's radio
 * dock line (`--dock-line-h`), which <main> no longer reserves under it. The face is read again as the page changes (`page`),
 * as each page read it when it drew its own foot: a failed read heals on the next page.
 */
const ClientFooter: React.FC<{ page: string; onTerms?: () => void }> = ({ page, onTerms }) => {
    const face = useOrgFace(page);
    return (
        <footer className="shrink-0 border-t border-line bg-chrome pb-[calc(var(--dock-line-h)+var(--shell-inset-bottom))]" data-testid="client-footer">
            <div className="flex h-10 items-center gap-4 px-4 md:px-6 lg:px-8">
                <div className="flex min-w-0 flex-1 items-baseline gap-x-3">
                    <span className="min-w-0 truncate text-note font-semibold text-ink">{face.name}</span>
                    {face.tagline && <span className="min-w-0 truncate font-serif text-note text-mute max-sm:hidden">{face.tagline}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-5 text-note text-dim">
                    {onTerms && (
                        <button type="button" onClick={onTerms} className="rounded underline-offset-2 hover:text-ink hover:underline">
                            Terms of Service
                        </button>
                    )}
                    <span className="max-sm:hidden">Powered by MyRSI</span>
                </div>
            </div>
        </footer>
    );
};

export default ClientFooter;
