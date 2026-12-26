import React from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useWikiPageDetail } from '../../../hooks/useWikiPageDetail';
import { wikiOpen } from '../../../lib/moduleNav';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { inFirstDays } from './startHereModel';

/**
 * The member home's one Start here line (Wiki Redesign 1j "Where it appears"): in a member's first 14 days, while the Wiki
 * is open to them and its home names a Start here page they may read (`wikiHomeConfig` leaves the key out otherwise), one
 * line opens that path; it goes once they mark the path complete or the days pass, and then for good. The days run from
 * when they joined (the tenure start an admin set, else the member row's creation: the member chip's "member since"). The
 * path's own read (`wiki_page`) is made only inside those days and only when a Start here is named; a read that fails
 * draws nothing (a door, never a claim).
 */

export default function StartHereLine({ now }: { now: number }) {
    const { currentUser } = useAuth();
    const { wikiHomeConfig } = useConfig();
    const gate = useViewGateContext();
    const { openWiki } = useNavActions();
    const pageId = wikiHomeConfig?.startHerePageId || null;
    const since = currentUser?.tenureStartDate || currentUser?.createdAt;
    const shown = pageId !== null && wikiOpen(gate) && inFirstDays(since, now);
    const detail = useWikiPageDetail(shown ? pageId : null);
    const page = shown && detail.status === 'ready' ? detail.page : null;
    if (!page || page.template !== 'onboarding' || !page.path || page.path.complete) return null;
    const steps = page.path.steps.length;
    const minutes = page.path.steps.reduce((n, s) => n + s.minutes, 0);
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] border border-accent-line bg-accent-soft px-4 py-3" data-testid="home-start-here">
            <i className="fa-solid fa-route text-[13px] text-accent" aria-hidden="true" />
            <p className="m-0 min-w-0 flex-1 basis-[14rem] text-[13px] leading-snug text-ink-2">
                New here? Start with <b className="font-semibold text-ink">{page.title}</b>
                {steps > 0 ? `: ${steps} ${steps === 1 ? 'step' : 'steps'}, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` : '.'}
            </p>
            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => openWiki('home', { page: page.id })}>
                Start here
            </ActionButton>
        </div>
    );
}
