import React, { useEffect, useMemo, useState } from 'react';
import { useFormatDate } from '../../contexts/AuthContext';
import { ActionButton } from '../shared/ui';
import { ASKABLE_VIEWS, type AskTarget } from '../../lib/accessAsks';
import HeldAsk from '../views/home/HeldAsk';
import { heldRowModel } from '../views/home/heldRowModel';
import { useHeldAccess } from '../views/home/useHeldAccess';
import { clearHeldCard, useHeldCardFact } from './heldCardStore';

/**
 * A link to a page the member cannot open, drawn at the top of the page they stay on in place of the refusal's toast. No pop-up. The tray
 * row's model and states (components/views/home/heldRowModel.ts), key `view:<view>`; its two reads go once, when it is drawn. It goes when
 * the member moves to another page or closes it. Mounted in DashboardApp's page area for a member only (never a Client).
 */
function Card({ target, inset }: { target: AskTarget; inset: boolean }) {
    const fmt = useFormatDate();
    const targets = useMemo(() => [target], [target]);
    const held = useHeldAccess(targets, true);
    const [now] = useState(() => Date.now());
    return (
        <section aria-label={`You don't have access to ${target.word}.`} data-held-card={target.key} className={`${inset ? 'mx-4 mt-4' : ''} mb-4 flex flex-col gap-3 rounded-xl border border-line bg-panel px-[18px] py-[15px]`}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <h2 className="m-0 text-[14px] font-semibold leading-[1.35] text-accent">{`You don't have access to ${target.word}.`}</h2>
                <ActionButton variant="ghost" size="sm" className="min-h-11" onClick={clearHeldCard}>Close</ActionButton>
            </div>
            <HeldAsk target={target} model={heldRowModel(target, held.holders, held.asks, now)} onMoved={held.reread} timeZone={fmt.prefs.timezone} />
        </section>
    );
}

export default function HeldCard({ activeView, inset = false }: { activeView: string; /** A full-screen page has no padding of its own. */ inset?: boolean }) {
    const fact = useHeldCardFact();
    const here = fact !== null && fact.on === activeView;
    // The card belongs to the page the member stayed on: moving away drops it.
    useEffect(() => {
        if (fact !== null && fact.on !== activeView) clearHeldCard();
    }, [fact, activeView]);
    if (!here || !Object.prototype.hasOwnProperty.call(ASKABLE_VIEWS, fact.view)) return null;
    return <Card key={fact.view} target={ASKABLE_VIEWS[fact.view]} inset={inset} />;
}
