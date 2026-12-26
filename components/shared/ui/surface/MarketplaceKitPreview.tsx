import React from 'react';
import MonoLabel from './MonoLabel';
import BackedBadge from './BackedBadge';
import { BACKED_BADGE, type BackedBadgeKind } from './marketplaceMeasure';
import RatingDial from './RatingDial';
import OrgActorMark from './OrgActorMark';

/**
 * The backed badge in each kind, bare (a row's Backed by cell) and boxed (a listing, a stage); the rating dial with its
 * count, at both sizes, with none rated and with a count the read could not give; the org-as-actor mark inline and as a tile,
 * and two example rows side by side (the org selling from stock, a member on his word). Nothing here reads state or
 * represents a real organization or person.
 */

const KINDS = Object.keys(BACKED_BADGE) as BackedBadgeKind[];

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-9">
            <MonoLabel as="h3" size="sm" tone="accent" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

function ExampleRow({ seller, qty, unit, total, backed }: { seller: React.ReactNode; qty: string; unit: string; total: string; backed: BackedBadgeKind }) {
    return (
        <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto] items-center gap-3 border-b border-line-2 px-4 py-3 md:grid-cols-[minmax(0,1.5fr)_150px_100px_120px_96px]">
            <div className="min-w-0">
                <p className="truncate text-[12.5px] font-semibold text-ink">Quantanium, refined</p>
                <p className="mt-1 font-mono text-[9.5px] uppercase text-faint">Commodity</p>
            </div>
            <div className="min-w-0">{seller}</div>
            <span className="hidden text-right font-mono text-[12px] tabular-nums text-ink-2 md:block">{qty}</span>
            <div className="hidden text-right md:block">
                <p className="font-mono text-[12.5px] font-semibold tabular-nums text-ink">{unit}</p>
                <p className="mt-1 font-mono text-[9px] uppercase tabular-nums text-faint">{total}</p>
            </div>
            <div className="flex justify-end"><BackedBadge kind={backed} /></div>
        </div>
    );
}

export default function MarketplaceKitPreview() {
    return (
        <div id="kit-marketplace" className="mx-auto w-full max-w-[1480px] px-4 py-10 sm:px-6 lg:px-8" data-testid="marketplace-kit">
            <MonoLabel as="h2" size="md" tone="ink" weight="bold" className="mb-6">Marketplace: backed or not, the rating dial, the org as actor</MonoLabel>

            <Block title="Backed badge: a record in green, a build in the accent, somebody's word in grey; never a padlock">
                <div className="flex max-w-[720px] flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                        {KINDS.map((k) => <BackedBadge key={k} kind={k} />)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {KINDS.map((k) => <BackedBadge key={k} kind={k} boxed />)}
                    </div>
                </div>
            </Block>

            <Block title="Rating dial: never without the count behind it">
                <div className="grid max-w-[720px] gap-6 sm:grid-cols-2">
                    <RatingDial mean={4.8} count={31} detail="Trading since Mar 2025" />
                    <RatingDial mean={5} count={1} detail="Trading since Oct 2026" />
                    <RatingDial mean={4.8} count={31} size={28} />
                    <RatingDial mean={null} count={0} />
                    <RatingDial mean={4.2} count={null} />
                </div>
            </Block>

            <Block title="Org as actor (1o, 1b, 1c): the org trading as itself, never a member; shared with Alliances">
                <div className="flex max-w-[720px] flex-col gap-5">
                    <div className="flex flex-wrap items-center gap-6">
                        <OrgActorMark name="Example Rescue Co" />
                        <OrgActorMark name="Example Rescue Co" density="tile" />
                        <OrgActorMark name="Example Rescue Co" density="tile" sub="Org goods, org money" />
                    </div>
                    <div className="overflow-hidden rounded-[11px] border border-line bg-panel">
                        <ExampleRow seller={<OrgActorMark name="Example Rescue Co" />} qty="480 SCU" unit="88 / SCU" total="42,240 total" backed="stock" />
                        <ExampleRow seller={<span className="truncate text-[12px] text-ink-2">Example Member</span>} qty="96 SCU" unit="92 / SCU" total="8,832 total" backed="word" />
                    </div>
                </div>
            </Block>
        </div>
    );
}
