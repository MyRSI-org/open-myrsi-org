import React, { useEffect, useState } from 'react';
import { ActionButton, Chip, Modal, MonoLabel, SkeletonRows, StepRail } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { ReadFailed } from '../ReadFailed';
import { wordsOf } from '../peopleOpsClient';
import { ApplySheet } from '../openings/ApplySheet';
import type { ApplyPolicyView, ClientOpeningView, OpeningsRead } from '../openings/openingsModel';
import { seatsAndCloses } from '../openings/openingsModel';
import {
    applicantState, holderWords, mayApplyAgain, ordinal, railOf, reapplyDate, type MyApplicationView,
} from './applicantModel';

/**
 * The applicant's card on the Client's own account page, over `hr:my_application`: the four things (the org's stages on
 * a rail with theirs marked, who holds it, the queue place as a real number or nothing, the decline line with "You may
 * apply again from <date>"), "Waiting on capacity" when the org is full, and Withdraw (`hr:withdraw_request`). Nothing
 * else of the file is drawn. With no application, or once they may apply again, Apply to join opens the org's external
 * openings (`people_openings`, the Client's audience) and the general path where the model allows (5b's signed-in half),
 * each through the one apply form.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface ApplicantCardProps {
    application: MyApplicationView | null;
    orgName: string;
    now: number;
    act: Act;
    loadOpenings: () => Promise<OpeningsRead>;
    confirm: (o: { title: string; message: string; confirmText: string; variant?: 'danger' }) => Promise<boolean>;
    onToast: (words: string, tone: 'success' | 'error') => void;
    /** No RSI handle on the account: the form says to add it first. */
    noHandle?: boolean;
    /** The card re-reads its application after a write. */
    onChanged: () => void;
}

export function ApplicantCard({ application: a, orgName, now, act, loadOpenings, confirm, onToast, noHandle = false, onChanged }: ApplicantCardProps) {
    const [choosing, setChoosing] = useState(false);
    const withdraw = async () => {
        if (!a) return;
        const ok = await confirm({ title: 'Withdraw your application?', message: 'It closes now. You may apply again later.', confirmText: 'Withdraw', variant: 'danger' });
        if (!ok) return;
        try {
            await act('hr:withdraw_request', { caseId: a.id });
            onToast('Application withdrawn.', 'success');
            onChanged();
        } catch (err) {
            onToast(wordsOf(err, "That wasn't withdrawn. Try again."), 'error');
        }
    };

    const apply = (
        <ClientApply open={choosing} orgName={orgName} act={act} load={loadOpenings} noHandle={noHandle} onClose={() => setChoosing(false)} onDone={() => { setChoosing(false); onToast('Application sent.', 'success'); onChanged(); }} />
    );
    if (!a) {
        return (
            <>
                <p className="mt-2.5 text-[12.5px] leading-[1.6] text-mute text-pretty">Apply to join {orgName} as a member.</p>
                <ActionButton className="mt-3 w-full" variant="ghost" onClick={() => setChoosing(true)} data-testid="apply-to-join">Apply to join</ActionButton>
                {apply}
            </>
        );
    }

    const state = applicantState(a);
    const rail = railOf(a);
    const holder = holderWords(a);
    const open = state === 'open' || state === 'on_hold';
    const waiting = a.reapplyAfter && Date.parse(a.reapplyAfter) > now ? a.reapplyAfter : null;
    return (
        <div className="mt-3 flex flex-col gap-3" data-testid="applicant-card">
            <div>
                {holder && <p className="text-[15px] font-semibold leading-snug text-ink" data-testid="applicant-holder">{holder}</p>}
                {!holder && state !== 'declined' && <p className="text-[15px] font-semibold leading-snug text-ink" data-testid="applicant-outcome">{a.status}</p>}
                {rail ? (
                    <StepRail variant="passage" className="mt-3" steps={rail.steps} current={rail.current} done={rail.done} label="Your application's stages" data-testid="applicant-rail" />
                ) : (
                    open && a.stage && <MonoLabel as="p" size="xs" tone="mute" className="mt-1.5" data-testid="applicant-stage">{a.stage}</MonoLabel>
                )}
                {state === 'on_hold' && <p className="mt-2 text-xs text-mute">On hold.</p>}
            </div>
            {open && a.queuePlace !== null && (
                <p className="text-[13px] text-ink-2" data-testid="applicant-queue"><span className="font-semibold tabular-nums">{ordinal(a.queuePlace)}</span> in the queue</p>
            )}
            {open && a.waitingOnCapacity === true && (
                <p className="flex items-start gap-2 text-xs leading-[1.5] text-mute" data-testid="applicant-capacity">
                    <i className="fa-solid fa-hourglass-half text-[11px] mt-[3px] text-warn" aria-hidden="true" />
                    Waiting on capacity. The organisation is full for now; your place holds.
                </p>
            )}
            {state === 'declined' && (
                // 6b: the decline is its own panel, with no rail (they never reached the stages past their own).
                <div className="overflow-hidden rounded-xl border border-risk/40 bg-risk/5" data-testid="applicant-declined">
                    <p className="flex items-center gap-2 border-b border-risk/30 px-3.5 py-2.5">
                        <i className="fa-solid fa-circle-xmark text-[12px] text-risk" aria-hidden="true" />
                        <MonoLabel size="xs" tone="ink" weight="bold">Not this time</MonoLabel>
                    </p>
                    <div className="flex flex-col gap-3 px-3.5 py-3">
                        {a.declinedLine && (
                            <p className="rounded-r-lg border-l-2 border-risk bg-well px-3 py-2.5 text-[13px] leading-[1.6] text-ink text-pretty whitespace-pre-line" data-testid="applicant-declined-line">{a.declinedLine}</p>
                        )}
                        {waiting && <Chip tone="neutral" size="sm" boxed className="self-start" data-testid="applicant-reapply">You may apply again from {reapplyDate(waiting)}</Chip>}
                    </div>
                </div>
            )}
            {open && (
                <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" onClick={() => { void withdraw(); }} data-testid="applicant-withdraw">Withdraw</ActionButton>
            )}
            {mayApplyAgain(a, now) && (
                <>
                    <ActionButton className="w-full" variant="ghost" onClick={() => setChoosing(true)} data-testid="apply-to-join">Apply again</ActionButton>
                    {apply}
                </>
            )}
        </div>
    );
}

/** The Client's way in: the org's external openings, each with Apply for this, and the general path where allowed. */
function ClientApply({ open, orgName, act, load, noHandle, onClose, onDone }: { open: boolean; orgName: string; act: Act; load: () => Promise<OpeningsRead>; noHandle: boolean; onClose: () => void; onDone: () => void }) {
    const [read, setRead] = useState<{ status: 'loading' | 'ready' | 'error'; rows: ClientOpeningView[]; policy: ApplyPolicyView | null }>({ status: 'loading', rows: [], policy: null });
    const [chosen, setChosen] = useState<{ id: string; title: string } | 'general' | null>(null);
    const [tick, setTick] = useState(0);
    // Read each time the chooser opens (and on Try again); a late answer after it closes is dropped.
    useEffect(() => {
        if (!open) return undefined;
        let live = true;
        load().then(
            (d) => { if (live) setRead({ status: 'ready', rows: d.audience === 'client' ? d.rows : [], policy: d.policy }); },
            () => { if (live) setRead((r) => ({ ...r, status: 'error' })); },
        );
        return () => { live = false; };
    }, [open, load, tick]);
    const fetchOpenings = () => { setRead((r) => ({ ...r, status: 'loading' })); setTick((t) => t + 1); };

    const named = read.policy?.named !== false;
    const rows = named ? read.rows : [];
    const general = read.policy?.general === true;
    return (
        <>
            <Modal open={open && chosen === null} onClose={onClose} size="standard" title={`Apply to join ${orgName}`} data-testid="client-apply"
                footer={<ActionButton variant="ghost" onClick={onClose}>Not now</ActionButton>}
            >
                {read.status === 'loading' && <SkeletonRows rows={3} bar="h-16 rounded-lg" label="Reading the openings" delay={SKELETON_DELAY_MS} />}
                {read.status === 'error' && <ReadFailed what="the openings" onRetry={fetchOpenings} />}
                {read.status === 'ready' && (
                    <div className="flex flex-col gap-3">
                        {rows.length > 0 && (
                            <ul className="flex flex-col gap-2.5 list-none" data-testid="client-openings">
                                {rows.map((o) => {
                                    const facts = seatsAndCloses({ seats: null, closesAt: o.closesAt });
                                    return (
                                        <li key={o.id} className="rounded-lg border border-line-2 bg-well px-3.5 py-3">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="flex-1 min-w-0 text-[14px] font-semibold text-ink">{o.title}</span>
                                                {o.department && <MonoLabel size="xs" tone="faint">{o.department}</MonoLabel>}
                                            </div>
                                            {o.description && <p className="mt-1.5 text-[12.5px] leading-[1.55] text-mute text-pretty">{o.description}</p>}
                                            {(o.commitment || facts.length > 0) && <MonoLabel as="p" size="xs" tone="mute" className="mt-2">{[o.commitment, ...facts].filter(Boolean).join(' · ')}</MonoLabel>}
                                            <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                                {o.readerLabel && <span className="flex-1 min-w-0 text-xs text-mute">Read by {o.readerLabel}</span>}
                                                <ActionButton variant="primary" size="sm" className="ml-auto max-md:min-h-11" onClick={() => setChosen({ id: o.id, title: o.title })} data-testid="client-apply-opening">Apply for this</ActionButton>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {general && (
                            <div className="flex flex-wrap items-center gap-3" data-testid="client-apply-general">
                                <p className="flex-1 min-w-[180px] text-xs leading-[1.55] text-mute">{rows.length > 0 ? 'None of these you? Send a general application and say what you would rather do.' : 'Send a general application and say what you would like to do.'}</p>
                                <ActionButton variant={rows.length > 0 ? 'ghost' : 'primary'} size="sm" className="max-md:min-h-11" onClick={() => setChosen('general')}>Apply without an opening</ActionButton>
                            </div>
                        )}
                        {rows.length === 0 && !general && <p className="text-[13px] text-mute" data-testid="client-apply-none">{orgName} is not taking applications right now.</p>}
                    </div>
                )}
            </Modal>
            <ApplySheet
                open={open && chosen !== null}
                opening={chosen === 'general' || chosen === null ? null : chosen}
                shortfall={null}
                policy={read.policy}
                noHandle={noHandle}
                act={act}
                onClose={() => setChosen(null)}
                onDone={() => { setChosen(null); onDone(); }}
            />
        </>
    );
}
