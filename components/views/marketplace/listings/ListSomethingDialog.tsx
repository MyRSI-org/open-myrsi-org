import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn, switchOn } from '../../../../lib/modules';
import { SELL_AS_ORG } from '../../../../lib/marketplace';
import type { MarketplaceCategory, PlatformLocation } from '../../../../types';
import { ActionButton, BackedBadge, ChoiceCard, Field, Modal, Segmented, Select, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { draftsToInput, type ConsiderationDraft } from '../considerationDrafts';
import BarterLegsField from './BarterLegsField';
import { AccountField, BuildFields, PlaceField, StockPicker } from './OrgListingFields';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import {
    BACKED_OF, DESCRIPTION_MAX, DIRECTION_WORDS, EXPIRY_DAYS, LOCATION_MAX, PRICE_WORDS, TITLE_MAX, WHAT_WORDS,
    categoriesFor, draftProblem, expiryWords, goodsOrService, isSource, memberListingPayload, orgDraftProblem, orgListingPayload,
    orgWhatChoices, priceChoices, sellerChoices, whatChoices,
    type Direction, type ExpiryChoice, type MemberListingDraft, type OrgListingDraft, type PickLine, type PriceChoice,
    type SellerSide, type WhatChoice,
} from './listSomethingModel';

/**
 * List something (Marketplace 1d). Who is selling: Me, or the org for a member whose role holds `marketplace:sell_as_org`
 * (never the Client role, by role id) while the org trades as itself (listSomethingModel.ts). As Me: goods on the member's
 * own word or a service, through `create_listing`. As the org: from the warehouse, from the armoury or something we build,
 * each only where its writer would take it from this member, and a service or goods described; the stock picked with on
 * hand, held and free (a blocked line says why); a build's terms; the account it pays into (the org's default pre-filled)
 * and the catalogue place. Then selling or wanted (goods and a service only: a source sells), the title, the category, the
 * words, how many, the price and how it is counted, who can see it, when it ends, and while the org takes part-trade the
 * goods they would take, each On trust. The form says how the listing will show it (the backed badge). Publish writes it on
 * sale; the new listing opens.
 */
const errWords = (err: unknown): string | undefined => (err instanceof Error && err.message ? err.message : undefined);
const EXPIRY_CHOICES: readonly ExpiryChoice[] = ['never', ...EXPIRY_DAYS.map((d) => `${d}` as ExpiryChoice)];

export default function ListSomethingDialog({ open, onClose, onListed }: { open: boolean; onClose: () => void; onListed: (listingId: string) => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction, orgMeta } = useData();
    const { currentUser, hasPermission } = useAuth();
    // 1d: the org's seller card names the org, as its listings will.
    const ownOrgName = useOwnOrgName();
    const { addToast } = useNotification();
    const features = orgMeta?.features;
    const barterOn = switchOn(features, 'marketplace', 'barter_enabled');
    const sellers = sellerChoices({
        maySellAsOrg: hasPermission(SELL_AS_ORG),
        orgSelling: switchOn(features, 'marketplace', 'org_selling'),
        isClient: isClientTier(currentUser, orgMeta),
    });
    const orgChoices = orgWhatChoices({
        warehouse: hasPermission('warehouse:manage') && moduleOn(features, 'warehouse'),
        armoury: hasPermission('qm:manage') && moduleOn(features, 'quartermaster'),
        build: hasPermission('blueprint:manage') && moduleOn(features, 'blueprints'),
    });
    const marketRow = (features?.marketplace ?? {}) as { default_account_id?: unknown };
    const defaultAccountId = typeof marketRow.default_account_id === 'number' ? marketRow.default_account_id : null;

    const [categories, setCategories] = useState<MarketplaceCategory[] | null>(null);
    useEffect(() => {
        if (!open || categories !== null) return undefined;
        let gone = false;
        rpcAction('marketplace:get_categories', {}).then(
            (rows: unknown) => { if (!gone) setCategories(Array.isArray(rows) ? rows as MarketplaceCategory[] : []); },
            () => { if (!gone) setCategories(null); },
        );
        return () => { gone = true; };
    }, [open, categories, rpcAction]);

    const [sideChoice, setSideChoice] = useState<SellerSide>('me');
    const side: SellerSide = sellers.includes(sideChoice) ? sideChoice : 'me';
    const [whatChoice, setWhatChoice] = useState<WhatChoice>('goods');
    const offered = side === 'org' ? orgChoices : whatChoices('me');
    const what: WhatChoice = offered.includes(whatChoice) ? whatChoice : 'goods';
    const kindOf = goodsOrService(what);
    const source = isSource(what);
    const [direction, setDirection] = useState<Direction>('out');
    const [title, setTitle] = useState('');
    const [categoryId, setCategoryId] = useState<number | null>(null);
    const [description, setDescription] = useState('');
    const [quantity, setQuantity] = useState(1);
    const [price, setPrice] = useState('');
    const [priceType, setPriceType] = useState<PriceChoice>('per_unit');
    const [location, setLocation] = useState('');
    const [expiry, setExpiry] = useState<ExpiryChoice>('14');
    const [legs, setLegs] = useState<ConsiderationDraft[]>([]);
    // The org's own.
    const [line, setLine] = useState<PickLine | null>(null);
    const [blueprintId, setBlueprintId] = useState<number | null>(null);
    const [leadTimeDays, setLeadTimeDays] = useState('');
    const [buildCapacity, setBuildCapacity] = useState('');
    const [suppliesNote, setSuppliesNote] = useState('');
    const [accountId, setAccountId] = useState<number | null>(null);
    const [place, setPlace] = useState<PlatformLocation | null>(null);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const pickable = useMemo(() => categoriesFor(categories ?? [], kindOf), [categories, kindOf]);
    const legInputs = draftsToInput(legs);
    const memberDraft: MemberListingDraft = { what: kindOf, direction, title, categoryId, description, quantity, price, priceType, location, reach: 'internal', expiry, legs: legInputs };
    const orgDraft: OrgListingDraft = {
        what, direction: source ? 'out' : direction, title, categoryId, description, quantity, price, priceType,
        placeId: place?.id ?? null, reach: 'internal', expiry, legs: legInputs, line: line ? { id: line.id, free: line.free } : null,
        blueprintId, leadTimeDays, buildCapacity, suppliesNote, accountId,
    };
    const problem = side === 'org' ? orgDraftProblem(orgDraft) : draftProblem(memberDraft);
    const dirty = title !== '' || description !== '' || price !== '' || location !== '' || legs.length > 0 || line !== null || blueprintId !== null
        || quantity !== 1 || categoryId !== null || place !== null || accountId !== null || leadTimeDays !== '' || buildCapacity !== '' || suppliesNote !== ''
        || sideChoice !== 'me' || whatChoice !== 'goods' || direction !== 'out' || expiry !== '14';

    const chooseWhat = (w: WhatChoice) => {
        if (w === what) return;
        if (goodsOrService(w) !== kindOf) {
            setCategoryId(null);
            setPriceType(goodsOrService(w) === 'goods' ? 'per_unit' : 'fixed');
        }
        setWhatChoice(w);
        setLine(null);
        setBlueprintId(null);
    };
    const chooseSide = (s: SellerSide) => {
        setSideChoice(s);
        // The org opens on its first source; Me never keeps one.
        if (s === 'org' && what === 'goods') chooseWhat(orgChoices[0] ?? 'goods');
        if (s === 'me' && source) chooseWhat('goods');
    };
    const pickLine = (l: PickLine) => {
        setLine(l);
        setQuantity(l.free);
        if (title.trim() === '') setTitle(l.name);
    };
    const reset = () => {
        setSideChoice('me'); setWhatChoice('goods'); setDirection('out'); setTitle(''); setCategoryId(null); setDescription(''); setQuantity(1);
        setPrice(''); setPriceType('per_unit'); setLocation(''); setExpiry('14'); setLegs([]); setLine(null);
        setBlueprintId(null); setLeadTimeDays(''); setBuildCapacity(''); setSuppliesNote(''); setAccountId(null); setPlace(null); setTried(false); setRefusal(null);
    };
    const close = () => { if (!busy) { reset(); onClose(); } };
    const publish = async (e?: React.FormEvent) => {
        e?.preventDefault();
        setTried(true);
        if (busy || problem !== null) return;
        setBusy(true);
        setRefusal(null);
        try {
            const made = (side === 'org'
                ? await rpcAction('marketplace:create_org_listing', orgListingPayload(orgDraft, barterOn, Date.now()))
                : await rpcAction('marketplace:create_listing', memberListingPayload(memberDraft, barterOn, Date.now()))) as { id?: unknown } | null;
            addToast('Listed', null, '', { variant: 'success' });
            reset();
            if (made && typeof made.id === 'string') onListed(made.id);
            else onClose();
        } catch (err) {
            setRefusal(refusalWords(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={close}
            size="wide"
            title="List something"
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { void publish(e); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="list-publish">Publish</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="list-something" data-seller={side}>
                {sellers.length > 1 && (
                    <ChoiceCard
                        name="list-seller"
                        legend="Who is selling"
                        legendStyle="label"
                        options={sellers.map((s) => ({ value: s, title: s === 'me' ? 'Me' : ownOrgName, sentence: s === 'me' ? 'My goods, my reputation' : 'Org goods, org money', icon: s === 'me' ? 'fa-user' : 'fa-building' }))}
                        value={side}
                        onChange={chooseSide}
                    />
                )}

                <div className="flex flex-col gap-2.5">
                    <ChoiceCard
                        name="list-what"
                        legend={side === 'org' ? 'What are you selling' : 'What are you listing'}
                        legendStyle="label"
                        variant="chip"
                        options={offered.map((w) => ({ value: w, title: WHAT_WORDS[w].title, icon: WHAT_WORDS[w].icon, dashed: w === 'goods' }))}
                        value={what}
                        onChange={chooseWhat}
                    />
                    <p className="flex items-center gap-2 text-[12px] text-mute" data-testid="list-backed">
                        <span>The listing shows it as</span>
                        <BackedBadge kind={BACKED_OF[what]} boxed />
                    </p>
                </div>

                {side === 'org' && (what === 'stock' || what === 'armoury') && (
                    <StockPicker key={what} source={what} value={line?.id ?? null} onPick={pickLine} />
                )}
                {side === 'org' && what === 'build' && (
                    <BuildFields
                        blueprintId={blueprintId}
                        onBlueprint={(b) => { setBlueprintId(b?.id ?? null); if (b && title.trim() === '') setTitle(b.itemName); }}
                        leadTimeDays={leadTimeDays}
                        onLead={setLeadTimeDays}
                        capacity={buildCapacity}
                        onCapacity={setBuildCapacity}
                        note={suppliesNote}
                        onNote={setSuppliesNote}
                    />
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                    {!source && (
                        <Field label={kindOf === 'goods' ? 'Selling or wanted' : 'Offering or wanted'} control={false}>
                            <Segmented
                                label={kindOf === 'goods' ? 'Selling or wanted' : 'Offering or wanted'}
                                options={[{ value: 'out', label: DIRECTION_WORDS[kindOf].out }, { value: 'in', label: DIRECTION_WORDS[kindOf].in }]}
                                value={direction}
                                onChange={(v) => setDirection(v === 'in' ? 'in' : 'out')}
                            />
                        </Field>
                    )}
                    <Field label="Category" required error={tried && categoryId === null ? 'Choose a category.' : null} hint={categories === null ? "Couldn't read the categories." : undefined}>
                        <Select value={categoryId === null ? '' : String(categoryId)} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setCategoryId(ev.target.value === '' ? null : Number(ev.target.value))} data-testid="list-category">
                            <option value="">Choose one</option>
                            {pickable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </Select>
                    </Field>
                </div>

                <Field label="Title" required error={tried && title.trim().length < 3 ? 'Give it a title of at least 3 characters.' : null}>
                    <TextInput value={title} maxLength={TITLE_MAX} placeholder={what === 'build' ? 'Arclight pistol, built to order' : kindOf === 'goods' ? 'Quantanium, refined' : 'Salvage recovery by the hour'} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setTitle(ev.target.value)} data-testid="list-title" />
                </Field>
                <Field label="Description" aside={`${description.length} of ${DESCRIPTION_MAX.toLocaleString('en-GB')}`}>
                    <TextArea value={description} rows={3} maxLength={DESCRIPTION_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setDescription(ev.target.value)} data-capture="classified" />
                </Field>

                <div className="grid gap-4 sm:grid-cols-3">
                    {kindOf === 'goods' && (
                        <Field label="How many" required hint={side === 'org' && line !== null ? `At most ${line.free.toLocaleString('en-GB')}` : undefined}>
                            <TextInput type="number" inputMode="numeric" min={1} className="font-mono tabular-nums" value={String(quantity)} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setQuantity(Math.max(0, Math.floor(Number(ev.target.value)) || 0))} data-testid="list-quantity" />
                        </Field>
                    )}
                    <Field label="Price, aUEC">
                        <TextInput type="number" inputMode="numeric" min={0} className="font-mono tabular-nums" value={price} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setPrice(ev.target.value)} data-testid="list-price" />
                    </Field>
                    <Field label="Counted">
                        <Select value={priceType} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setPriceType(ev.target.value as PriceChoice)}>
                            {priceChoices(kindOf).map((p) => <option key={p} value={p}>{PRICE_WORDS[p]}</option>)}
                        </Select>
                    </Field>
                </div>

                {side === 'org' && (
                    <div className="grid gap-4 sm:grid-cols-2" data-testid="org-money-and-place">
                        <AccountField mayReadAccounts={hasPermission('finance:view')} defaultId={defaultAccountId} value={accountId} onChange={setAccountId} />
                        <PlaceField place={place} onPlace={setPlace} />
                    </div>
                )}

                <div className={side === 'me' ? 'grid gap-4 sm:grid-cols-2' : 'grid gap-4'}>
                    {side === 'me' && (
                        <Field label="Where">
                            <TextInput value={location} maxLength={LOCATION_MAX} placeholder="Port Olisar" onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setLocation(ev.target.value)} />
                        </Field>
                    )}
                    <Field label="Ends">
                        <Select value={expiry} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setExpiry(ev.target.value as ExpiryChoice)}>
                            {EXPIRY_CHOICES.map((c) => <option key={c} value={c}>{expiryWords(c)}</option>)}
                        </Select>
                    </Field>
                </div>

                {barterOn && <BarterLegsField legend="Goods you would take" drafts={legs} onChange={setLegs} />}

                {tried && problem !== null && <p role="alert" className="text-[12.5px] text-risk" data-testid="list-problem">{problem}</p>}
            </div>
        </Modal>
    );
}
