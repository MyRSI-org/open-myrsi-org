import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { switchOn } from '../../../../lib/modules';
import { isClientTier } from '../../../../lib/clientTier';
import { MARKETPLACE_WORDS } from '../../../../lib/marketplace';
import type { ListingView } from '../../../../lib/marketplaceReads';
import type { MarketplaceCategory } from '../../../../types';
import { ActionButton, BackedBadge, Fact, Modal, OrgActorMark, PageBar, RatingDial, StatusChip, refusalWords } from '../../../shared/ui';
import { MARKETPLACE_NAV } from '../../../../lib/moduleNav';
import ListingEditSection, { type ListingPatch } from './ListingEditSection';
import { MarketCard, MarketSkeleton, MarketUnavailable, TraderMark } from '../shared/marketParts';
import {
    cancelledWords, count, deliveredDetail, deliveredWords, expiryWords, listedWords, listingGlyph, listingTypeWord, priceWords, replyWords, uec,
} from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import { backingOf, editRowOf, endsHintOf, isMine, landListing, lineShares, listingActs, orgEditRowOf, statusWord, type Backing, type ListingActs } from './listingModel';
import ListingSaleDialog from './ListingSaleDialog';
import MakeOfferDialog from './MakeOfferDialog';
import { holdDrawnRelation } from '../../../../lib/support/drawnRelation';
import { READER_DRAWN_TIE } from '../../../../lib/support/screenReach';
import ReportListingDialog from './ReportListingDialog';
import PageBody from '../../../shared/ui/surface/PageBody';

/**
 * The kit PageBar (Marketplace › the title, crumbs only), then the listing; what it is, who lists it (the org as itself in
 * the actor mark, a member through MemberChip, a member of another org as the guest label), the price (the unit over the
 * total), what backs it (a record, or somebody's word; never alike, listingModel.ts; on hand and held for our own listing
 * only, everyone else the net free figure), the words in the agreed serif, what they will take (aUEC, then each part-trade
 * good On trust), who you are dealing with (the rating dial never without its count, delivered, the typical reply,
 * cancellations as a count, and their Trading record), then Report, Ask a question and Make an offer, each hidden where the
 * viewer may not; once the viewer's own offer on it is waiting (`myOffer`), a question goes to that offer's conversation and
 * the offer is opened, never a second one written. The owner of a member listing edits it in the page (ListingEditSection:
 * each field saves itself, its own column alone, and the listing is read again without a loading state) and deletes it, each
 * with marketplace:list. The owner takes it off sale and puts it back on sale with when it ends; a delete refused because
 * contracts or reports name it offers Take off sale in its place. The org's own listing is edited, taken off sale and put
 * back on sale the same way by a member who may act for the org (back on sale only while the org trades as itself). Unseen is
 * the server's ONE 404, said in its words; a read that failed is Unavailable with Try again.
 */
const IN_USE = MARKETPLACE_WORDS.LISTING_IN_USE.words;
/** The in-use refusal on a listing already off sale: the same reason, without asking for what is done. */
export const IN_USE_OFF_SALE = 'Contracts or reports name this listing, so it stays on record. It is already off sale.';
const formRowOf = (l: ListingView, via: ListingActs['via']) => (via === 'org' ? orgEditRowOf(l) : via === 'member' ? editRowOf(l) : null);
const writerOf = (via: ListingActs['via']) => (via === 'org' ? 'marketplace:update_org_listing' : 'marketplace:update_listing');
type Load = { state: 'loading' } | { state: 'ready'; listing: ListingView } | { state: 'gone' } | { state: 'failed' };
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};
const errWords = (err: unknown): string | undefined => (err instanceof Error && err.message ? err.message : undefined);

function BackingPanel({ backing, listing, ownOrgName }: { backing: Backing; listing: ListingView; ownOrgName: string }) {
    if (backing.kind === 'record') {
        const line = backing.line;
        return (
            <div className="flex flex-col gap-3 rounded-[11px] border border-ok/30 bg-ok/5 px-4 py-3.5" data-testid="listing-backing" data-backing="record">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
                    <i aria-hidden="true" className={`fa-solid ${backing.source === 'stock' ? 'fa-warehouse' : 'fa-boxes-stacked'} text-[15px] text-ok`} />
                    <div className="min-w-0 flex-1 basis-[220px]">
                        <p className="text-[13px] font-semibold text-ink">{backing.source === 'stock' ? 'Backed by real stock' : 'Backed by the armoury'}</p>
                        <p className="mt-1 text-[12px] leading-snug text-mute">
                            {line ? `${line.bay ?? 'The bay is not named'}. What is on the shelf now, less what accepted contracts hold.` : 'Read from the org\'s own record, less what accepted contracts hold.'}
                        </p>
                    </div>
                    <div className="text-right" data-testid="listing-free">
                        <p className="font-mono text-[17px] font-bold tabular-nums text-ok">{backing.free !== null ? count(backing.free) : 'Not counted'}</p>
                        <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-dim">Available</p>
                    </div>
                    {line && (
                        <>
                            <span aria-hidden="true" className="hidden h-9 w-px bg-ok/20 sm:block" />
                            <div className="text-right" data-testid="listing-held">
                                <p className="font-mono text-[17px] font-bold tabular-nums text-accent">{count(line.held)}</p>
                                <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-dim">Already held</p>
                            </div>
                            <div className="text-right" data-testid="listing-on-hand">
                                <p className="font-mono text-[17px] font-bold tabular-nums text-ink-2">{count(line.onHand)}</p>
                                <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-dim">On hand</p>
                            </div>
                        </>
                    )}
                </div>
                {line && line.onHand > 0 && (() => {
                    const share = lineShares(line);
                    return (
                        <div className="flex h-2 overflow-hidden rounded-full bg-well" role="img" aria-label={`${count(line.free)} free, ${count(line.held)} held, of ${count(line.onHand)} on hand`}>
                            <span className="h-full bg-ok/70" style={{ width: `${share.free * 100}%` }} />
                            <span className="sf-hatch-commit h-full" style={{ width: `${share.held * 100}%` }} />
                        </div>
                    );
                })()}
            </div>
        );
    }
    if (backing.kind === 'build') {
        return (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[11px] border border-accent/30 bg-accent-soft px-4 py-3.5" data-testid="listing-backing" data-backing="build">
                <i aria-hidden="true" className="fa-solid fa-hammer text-[15px] text-accent" />
                <div className="min-w-0 flex-1 basis-[220px]">
                    <p className="text-[13px] font-semibold text-ink">Built to order</p>
                    {/* The seller's own words cross orgs: marked, so a report's picture leaves them out. */}
                    <p className="mt-1 text-[12px] leading-snug text-mute">
                        {backing.buyerSuppliesNote
                            ? <>The buyer supplies: <span data-capture="classified" data-testid="listing-buyer-supplies">{backing.buyerSuppliesNote}</span></>
                            : 'Each stage is built when the offer is accepted.'}
                    </p>
                </div>
                <dl className="flex gap-5 text-right">
                    <div><dt className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">Lead time</dt><dd className="font-mono text-[14px] font-semibold tabular-nums text-ink">{backing.leadTimeDays !== null ? `${backing.leadTimeDays}d` : 'Not set'}</dd></div>
                    <div><dt className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">At once</dt><dd className="font-mono text-[14px] font-semibold tabular-nums text-ink">{backing.buildCapacity !== null ? count(backing.buildCapacity) : 'Not set'}</dd></div>
                </dl>
            </div>
        );
    }
    if (backing.kind === 'service') {
        return (
            <div className="flex items-center gap-3.5 rounded-[11px] border border-line bg-panel px-4 py-3.5" data-testid="listing-backing" data-backing="service">
                <i aria-hidden="true" className="fa-solid fa-handshake text-[14px] text-dim" />
                <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-semibold text-ink">{backing.wanted ? 'A service wanted' : 'A service'}</p>
                    <p className="mt-1 text-[12px] text-mute">On the word of whoever listed it. Nothing in the app records it.</p>
                </div>
                <BackedBadge kind="service" boxed />
            </div>
        );
    }
    return (
        <div className="flex items-center gap-3.5 rounded-[11px] border border-line bg-panel px-4 py-3.5" data-testid="listing-backing" data-backing="word">
            <i aria-hidden="true" className="fa-solid fa-user text-[14px] text-dim" />
            <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] font-semibold text-ink">
                    <TraderMark face={listing.seller} ownOrgName={ownOrgName} link="none" />
                    <span>{backing.quantity !== null ? `${backing.wanted ? 'wants' : 'says they have'} ${count(backing.quantity)}` : backing.wanted ? 'wants this' : 'says they have this'}</span>
                </p>
                <p className="mt-1 text-[12px] text-mute">
                    {backing.wanted ? 'Not linked to any stock record.' : 'Not linked to any stock record. The quantity is what they typed.'}
                    {backing.left !== null && backing.quantity !== null && backing.left !== backing.quantity ? ` ${count(backing.left)} still on offer.` : ''}
                </p>
            </div>
            <BackedBadge kind="word" boxed />
        </div>
    );
}

export default function ListingPage({ id }: { id: string }) {
    const { rpcAction, orgMeta } = useData();
    const { currentUser, hasPermission } = useAuth();
    const { openMarketplace } = useNavActions();
    const { addToast } = useNotification();
    const ownOrgName = useOwnOrgName();
    const [load, setLoad] = useState<Load>({ state: 'loading' });
    const [nonce, setNonce] = useState(0);
    const [now] = useState(() => Date.now());

    useEffect(() => {
        let gone = false;
        rpcAction('marketplace:listing', { listingId: id }).then(
            (raw: unknown) => {
                if (gone) return;
                const listing = landListing(raw);
                setLoad(listing ? { state: 'ready', listing } : { state: 'failed' });
            },
            (err: unknown) => { if (!gone) setLoad(statusOf(err) === 404 ? { state: 'gone' } : { state: 'failed' }); },
        );
        return () => { gone = true; };
    }, [rpcAction, id, nonce]);
    const reload = useCallback(() => { setLoad({ state: 'loading' }); setNonce((n) => n + 1); }, []);
    // After an edit's write: the listing read again in place, no loading state (a read that fails leaves the page as it is).
    // Reads are numbered as they start and one lands only when it is newer than the read on the page: two saves close together
    // each read again, and the read that answers late never puts the older row back beside a field's Saved.
    const readsRef = useRef({ started: 0, shown: 0 });
    const refresh = useCallback(() => {
        const r = readsRef.current;
        const n = ++r.started;
        return rpcAction('marketplace:listing', { listingId: id }).then(
            (raw: unknown) => {
                const next = landListing(raw);
                if (!next || n < r.shown) return;
                r.shown = n;
                setLoad({ state: 'ready', listing: next });
            },
            () => undefined,
        );
    }, [rpcAction, id]);
    // The listing is drawn while its read is on screen; a report's picture records it only then.
    const drawn = load.state === 'ready';
    useEffect(() => (drawn ? holdDrawnRelation('listing', id, { tie: READER_DRAWN_TIE, reads: [] }) : undefined), [id, drawn]);

    const [offer, setOffer] = useState<'offer' | 'ask' | null>(null);
    const [reporting, setReporting] = useState(false);
    const [removing, setRemoving] = useState(false);
    // Why the delete did not go through, said in its dialog (a toast is under the backdrop); cleared on the next try.
    const [removeRefusal, setRemoveRefusal] = useState<string | null>(null);
    // The delete was refused because contracts or reports name the listing. Its own flag, set by that refusal and cleared only
    // when the dialog opens again, so a Take off sale that fails in its place never brings Delete back.
    const [inUse, setInUse] = useState(false);
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<{ categories: MarketplaceCategory[] } | null>(null);
    const [sale, setSale] = useState<'off' | 'on' | null>(null);

    const back = () => openMarketplace('listings');
    const listing = load.state === 'ready' ? load.listing : null;
    const crumbs = [{ label: MARKETPLACE_NAV.label, onClick: back }, { label: listing?.title ?? 'A listing' }];

    const viewer = {
        id: currentUser?.id ?? null,
        mayContract: hasPermission('marketplace:contract'),
        mayList: hasPermission('marketplace:list'),
        mayActForOrg: hasPermission('marketplace:sell_as_org') && !isClientTier(currentUser, orgMeta),
        orgSelling: switchOn(orgMeta?.features, 'marketplace', 'org_selling'),
    };
    const startEdit = async () => {
        if (!listing) return;
        try {
            // The edit opens from the listing read (its owner-only block), never v15's get_listing (retired).
            if (!formRowOf(listing, listingActs(listing, viewer).via)) throw new Error();
            const cats = await rpcAction('marketplace:get_categories', {});
            setEditing({ categories: Array.isArray(cats) ? cats as MarketplaceCategory[] : [] });
        } catch (err) {
            addToast(errWords(err) ?? "Couldn't open the listing to edit. Try again.", null, '', { variant: 'error' });
        }
    };
    const remove = async () => {
        if (!listing || busy) return;
        setBusy(true);
        setRemoveRefusal(null);
        try {
            await rpcAction('marketplace:delete_listing', { listingId: listing.id });
            addToast('Listing deleted', null, '', { variant: 'success' });
            setRemoving(false);
            back();
        } catch (err) {
            const words = refusalWords(err, "That didn't go through. Try again.");
            setRemoveRefusal(words);
            if (words === IN_USE) setInUse(true);
        } finally {
            setBusy(false);
        }
    };
    // A delete refused because contracts or reports name the listing offers Take off sale in its place, in the dialog.
    const takeOffInstead = async () => {
        if (!listing || busy) return;
        setBusy(true);
        setRemoveRefusal(null);
        try {
            await rpcAction('marketplace:update_listing', { listingId: listing.id, status: 'closed' });
            setRemoving(false);
            addToast('Taken off sale', null, '', { variant: 'success' });
            void refresh();
        } catch (err) {
            setRemoveRefusal(refusalWords(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };

    if (!listing) {
        return (
            <div className="flex h-full flex-col overflow-hidden bg-ground" data-testid="listing-page">
                <PageBar icon={MARKETPLACE_NAV.icon} crumbs={crumbs} pageGutter />
                <PageBody className="py-5">
                    <div className="rounded-[11px] border border-line bg-panel">
                        {load.state === 'loading' && <MarketSkeleton rows={6} label="Loading the listing" />}
                        {load.state === 'failed' && <MarketUnavailable what="this listing" onRetry={reload} data-testid="listing-unavailable" />}
                        {load.state === 'gone' && <p role="status" className="px-4 py-3.5 text-[13px] text-mute" data-testid="listing-gone">{MARKETPLACE_WORDS.RECORD_GONE.words}</p>}
                    </div>
                </PageBody>
            </div>
        );
    }

    const acts = listingActs(listing, viewer);
    const backing = backingOf(listing);
    const price = priceWords(listing.priceUec, listing.priceType, listing.totalUec);
    const notOnSale = statusWord(listing.status);
    const rec = listing.sellerRecord;
    const isOrg = listing.seller.kind === 'org';
    // The viewer's own member listing: their own record; anyone else's (a seller still named): that seller's, by the listing,
    // only when the read says it will open for this viewer (`recordOpens`, the record read's own gate), never a dead link.
    const ownMember = isMine(listing.seller, listing.scope, currentUser?.id ?? null);
    const openRecord = ownMember
        ? () => openMarketplace('record')
        : rec && listing.recordOpens ? () => openMarketplace(null, { record: { kind: 'seller', id: listing.id } }) : null;
    // The viewer's own offer still waiting here: a question goes to its conversation, and the offer is opened, not a second.
    const waiting = acts.offer ? listing.myOffer : null;
    const openOffer = waiting ? () => openMarketplace(null, { record: { kind: 'contract', id: waiting } }) : null;
    // The owner's edit, in the page: one column per write, then the listing read again before the field says Saved.
    const editRow = editing && acts.edit ? formRowOf(listing, acts.via) : null;
    const sendEdit = (patch: ListingPatch) => rpcAction(writerOf(acts.via), { listingId: listing.id, ...patch }).then(() => refresh());
    const offerTakeOff = inUse && acts.takeOff;

    return (
        <div className="flex h-full flex-col overflow-hidden bg-ground" data-testid="listing-page" data-listing-scope={listing.scope}>
            {/* The body heads the page with the title (its h1), so the bar's last crumb is not a second one. */}
            <PageBar icon={MARKETPLACE_NAV.icon} crumbs={crumbs} heading={false} pageGutter meta={`${listedWords(listing.createdAt, now)} · ${expiryWords(listing.expiresAt, now)}`} />
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar">
                <PageBody className="flex flex-col gap-5 py-5 sf-stagger">
                    <div className="flex flex-wrap items-start gap-4">
                        <span aria-hidden="true" className="flex size-14 shrink-0 items-center justify-center rounded-[13px] border border-line bg-well">
                            <i className={`fa-solid ${listing.backed === 'build' ? 'fa-hammer' : listingGlyph(listing.kind)} text-[22px] ${listing.backed === 'build' ? 'text-accent' : 'text-dim'}`} />
                        </span>
                        <div className="min-w-0 flex-1 basis-[260px]">
                            <h1 className="break-words text-[20px] font-semibold leading-tight text-ink" data-testid="listing-title">{listing.title}</h1>
                            <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                                <span className="rounded-[4px] border border-line-strong px-[7px] py-[5px] font-mono text-[10px] font-bold uppercase leading-none tracking-[0.06em] text-ink-2" data-testid="listing-type">{listingTypeWord(listing.listingType)}</span>
                                {notOnSale && <StatusChip word={notOnSale} size="sm" />}
                                {listing.scope !== 'own' && <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">{listing.scope === 'allied' ? 'From an ally' : 'From the game catalogue'}</span>}
                            </div>
                            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-mute" data-testid="listing-seller">
                                <TraderMark face={listing.seller} ownOrgName={ownOrgName} />
                                {listing.location && <><span aria-hidden="true" className="h-3 w-px bg-line" /><span className="font-mono text-[11px] uppercase tracking-[0.04em]">{listing.location}</span></>}
                            </div>
                        </div>
                        <div className="shrink-0 text-right" data-testid="listing-price">
                            <p className="font-mono text-[22px] font-bold leading-none tabular-nums text-ink">{price.unit}</p>
                            <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.1em] text-dim">{price.under ?? 'aUEC'}</p>
                        </div>
                    </div>

                    {editing && editRow && (
                        <ListingEditSection row={editRow} categories={editing.categories} send={sendEdit} endsHint={endsHintOf(listing.status, acts.putBack)} />
                    )}

                    <BackingPanel backing={backing} listing={listing} ownOrgName={ownOrgName} />

                    {listing.description && !editRow && (
                        <p className="max-w-[640px] whitespace-pre-wrap font-serif text-[15px] leading-[1.65] text-ink" data-capture="classified" data-testid="listing-description">{listing.description}</p>
                    )}

                    <div className="grid gap-4 md:grid-cols-2">
                        <MarketCard title="What they'll take" icon="fa-coins" data-testid="listing-take">
                            <ul className="flex flex-col gap-2.5 px-4 py-3.5">
                                <li className="flex items-center gap-2.5">
                                    <i aria-hidden="true" className="fa-solid fa-coins text-[11px] text-accent" />
                                    <span className="flex-1 text-[12.5px] font-medium text-ink">aUEC</span>
                                    <span className="font-mono text-[12px] tabular-nums text-ink-2">{listing.totalUec !== null && listing.priceType === 'per_unit' ? `${price.unit}, ${uec(listing.totalUec)} total` : price.unit}</span>
                                </li>
                                {listing.considerations.length > 0 && (
                                    <li className="flex flex-col gap-2 border-t border-line-2 pt-2.5">
                                        <span className="flex items-center gap-2.5">
                                            <i aria-hidden="true" className="fa-solid fa-right-left text-[11px] text-dim" />
                                            <span className="flex-1 text-[12.5px] text-ink-2">Or part-trade</span>
                                            <BackedBadge kind="trust" boxed />
                                        </span>
                                        <ul className="flex flex-col gap-1.5" data-capture="classified">
                                            {listing.considerations.map((c) => (
                                                <li key={`${c.componentType}-${c.label}-${c.quantity}-${c.notes ?? ""}`} className="flex items-center gap-2.5 pl-1" data-testid="listing-leg">
                                                    <span aria-hidden="true" className="size-[5px] rounded-full bg-dim" />
                                                    <span className="min-w-0 flex-1 truncate text-[12px] text-mute">{c.notes ? `${c.label}, ${c.notes}` : c.label}</span>
                                                    <span className="font-mono text-[11px] tabular-nums text-dim">{`× ${count(c.quantity)}`}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </li>
                                )}
                            </ul>
                        </MarketCard>

                        <MarketCard title="Who you're dealing with" icon="fa-handshake" data-testid="listing-who">
                            <div className="flex flex-col gap-3.5 px-4 py-3.5">
                                {isOrg
                                    ? <OrgActorMark density="tile" name={listing.seller.kind === 'org' ? (listing.seller.own ? ownOrgName : listing.seller.name) : ''} />
                                    : <TraderMark face={listing.seller} ownOrgName={ownOrgName} />}
                                {rec ? (
                                    <>
                                        <RatingDial mean={rec.rating.mean} count={rec.rating.count} size={28} />
                                        <div className="flex gap-3">
                                            <Fact layout="stat" className="flex-1" figure={deliveredWords(rec)} label={deliveredDetail(rec)} data-testid="listing-delivered" />
                                            <Fact layout="stat" className="flex-1" figure={replyWords(rec)} label="Typical reply" data-testid="listing-reply" />
                                            <Fact layout="stat" className="flex-1" figure={cancelledWords(rec)} label="Cancelled" />
                                        </div>
                                    </>
                                ) : (
                                    <p className="text-[12.5px] text-mute" data-testid="listing-no-record">No trading record: nobody stands behind this listing now.</p>
                                )}
                                {openRecord && (
                                    <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={openRecord} data-testid="listing-trader-record">
                                        {ownMember ? 'Your trading record' : 'Their trading record'}
                                    </ActionButton>
                                )}
                            </div>
                        </MarketCard>
                    </div>

                    {(acts.report || acts.offer || acts.edit || acts.remove || acts.takeOff || acts.putBack) && (
                        <div className="flex flex-wrap items-center gap-2.5 border-t border-line-2 pt-4" data-testid="listing-acts">
                            {acts.report && <ActionButton variant="ghost" size="md" className="max-md:min-h-11" icon={<i className="fa-solid fa-flag" aria-hidden="true" />} onClick={() => setReporting(true)}>Report</ActionButton>}
                            {acts.remove && <ActionButton variant="danger" size="md" className="max-md:min-h-11" icon={<i className="fa-solid fa-trash" aria-hidden="true" />} onClick={() => { setRemoveRefusal(null); setInUse(false); setRemoving(true); }}>Delete</ActionButton>}
                            <span className="flex-1" />
                            {acts.takeOff && <ActionButton variant="ghost" size="md" className="max-md:min-h-11" icon={<i className="fa-solid fa-circle-pause" aria-hidden="true" />} onClick={() => setSale('off')} data-testid="listing-take-off">Take off sale</ActionButton>}
                            {acts.putBack && <ActionButton variant="ghost" size="md" className="max-md:min-h-11" icon={<i className="fa-solid fa-rotate-right" aria-hidden="true" />} onClick={() => setSale('on')} data-testid="listing-put-back">Put back on sale</ActionButton>}
                            {acts.edit && !editRow && <ActionButton variant="ghost" size="md" className="max-md:min-h-11" icon={<i className="fa-solid fa-pen" aria-hidden="true" />} onClick={() => { void startEdit(); }}>Edit</ActionButton>}
                            {editRow && <ActionButton variant="primary" size="md" className="max-md:min-h-11" onClick={() => setEditing(null)} data-testid="listing-edit-done">Done</ActionButton>}
                            {openOffer && <p className="text-[12.5px] text-mute" data-testid="listing-offer-waiting">Your offer on this is waiting.</p>}
                            {acts.offer && <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={() => (openOffer ? openOffer() : setOffer('ask'))} data-testid="listing-ask">Ask a question</ActionButton>}
                            {acts.offer && !openOffer && <ActionButton variant="primary" size="md" className="max-md:min-h-11" onClick={() => setOffer('offer')} data-testid="listing-make-offer">Make an offer</ActionButton>}
                            {openOffer && <ActionButton variant="primary" size="md" className="max-md:min-h-11" onClick={openOffer} data-testid="listing-see-offer">See your offer</ActionButton>}
                        </div>
                    )}
                </PageBody>
            </div>

            {acts.offer && !openOffer && (
                <MakeOfferDialog
                    listing={listing}
                    open={offer !== null}
                    asking={offer === 'ask'}
                    onClose={() => setOffer(null)}
                    onSent={(contractId) => {
                        setOffer(null);
                        if (contractId) openMarketplace(null, { record: { kind: 'contract', id: contractId } });
                        else reload();
                    }}
                />
            )}
            {acts.report && <ReportListingDialog target={{ kind: 'listing', id: listing.id }} title={listing.title} open={reporting} onClose={() => setReporting(false)} />}
            {/* Mounted on the press, so its Ends choices judge the end date against the press, not the page's first draw. */}
            {sale !== null && (acts.takeOff || acts.putBack) && (
                <ListingSaleDialog
                    key={sale}
                    mode={sale}
                    title={listing.title}
                    expiresAt={listing.expiresAt}
                    open
                    onClose={() => setSale(null)}
                    send={(patch) => rpcAction(writerOf(acts.via), { listingId: listing.id, ...patch })}
                    onDone={() => {
                        addToast(sale === 'off' ? 'Taken off sale' : 'Back on sale', null, '', { variant: 'success' });
                        setSale(null);
                        void refresh();
                    }}
                />
            )}
            {acts.remove && (
                <Modal
                    open={removing}
                    onClose={() => { if (!busy) setRemoving(false); }}
                    size="confirm"
                    tone="danger"
                    title="Delete this listing?"
                    consequence={`${listing.title} comes off the Marketplace for good. Contracts already made stand.`}
                    busy={busy}
                    refusal={inUse && listing.status !== 'active' ? IN_USE_OFF_SALE : removeRefusal}
                    footer={(
                        <>
                            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={busy} onClick={() => setRemoving(false)}>Keep it</ActionButton>
                            {offerTakeOff
                                ? <ActionButton variant="primary" size="md" className="max-md:min-h-11" loading={busy} onClick={() => { void takeOffInstead(); }} data-testid="listing-delete-take-off">Take off sale</ActionButton>
                                : !inUse && <ActionButton variant="danger" size="md" className="max-md:min-h-11" loading={busy} onClick={() => { void remove(); }} data-testid="listing-delete-confirm">Delete</ActionButton>}
                        </>
                    )}
                >
                    <span />
                </Modal>
            )}
        </div>
    );
}
