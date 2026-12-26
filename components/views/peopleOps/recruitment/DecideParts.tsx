import React, { useId } from 'react';
import { ActionButton, Field, MonoLabel, Select, SkeletonRows, TextArea } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { cx } from '../../../shared/ui/surface/cx';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { OUTCOME_REASON_MAX, OUTCOME_SHOWN_MAX } from '../../../../lib/peopleOps';
import { SPONSOR_NOT_CARRIED_WORDS, acceptUnchangedWords, type CaseDecideFacts } from '../../../../lib/hireFollowUps';
import { ReadFailed } from '../ReadFailed';
import {
    acceptAppliedWords, acceptConfirmWords, acceptMissedWords, keyedLabels, offeredLists, placementNames, placementOffered,
    type AcceptAnswer, type AcceptSubject, type PlacementChoice, type PlacementLists, type PlacementPerms,
} from './decideModel';

/**
 * The accept's and the decline's form parts, the same on the case file's Decide box and in Recruitment's dialogs: the two
 * choices as a real radio group; Accept's seat line, its placement (each part only for the permission that sets it; the
 * Clearance only up to the ceiling the Decide facts carry, and none while they are not read), the org's onboarding
 * read-only, the sponsor, the position an internal move leaves and the confirm line naming exactly what happens; Decline's
 * reason, the line they read and the date they may apply again; and, after an accept, what it did, what it found already so,
 * and each part it did not do, in words. `ids` prefixes every test id (the dialog's `accept-dialog`, the case file's
 * `case-decide`).
 */

export type { PickedItem, PlacementLists } from './decideModel';
export interface HeldPositionItem { id: number; name: string }

/** The Decide box's facts as read: still reading, read (null when the read carries none), or failed. */
export type DecideRead = { status: 'loading' } | { status: 'ready'; facts: CaseDecideFacts | null } | { status: 'failed' };

const count = (n: number, max: number) => `${n.toLocaleString('en-GB')} / ${max.toLocaleString('en-GB')}`;
const FOCUS_WITHIN = 'has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-line';

// ── The choice ─────────────────────────────────────────────────────────────────────

export type DecideChoice = 'accept' | 'decline';
const CHOICES: ReadonlyArray<{ value: DecideChoice; title: string; line: string; icon: string }> = [
    { value: 'accept', title: 'Accept', line: 'They join as a member.', icon: 'fa-user-check' },
    { value: 'decline', title: 'Decline', line: 'It closes. You write the line they read.', icon: 'fa-user-xmark' },
];

/** Accept or Decline: a native radio group (arrows move the choice), each a card with an icon and one plain line. */
export function DecideChoiceGroup({ value, onChange, labelledBy, ids, internal }: { value: DecideChoice | null; onChange: (v: DecideChoice) => void; labelledBy: string; ids: string; internal?: boolean }) {
    const nameId = useId();
    return (
        <div role="radiogroup" aria-labelledby={labelledBy} className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid={`${ids}-choice`}>
            {CHOICES.map((c) => {
                const checked = value === c.value;
                const line = c.value === 'accept' && internal ? 'They move into the opening.' : c.line;
                return (
                    <label
                        key={c.value}
                        data-choice={c.value}
                        data-checked={checked || undefined}
                        className={cx(
                            'flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors',
                            checked ? (c.value === 'accept' ? 'border-ok/60 bg-ok/8' : 'border-risk/60 bg-risk/5') : 'border-line-strong bg-panel-2 hover:border-accent-line',
                            FOCUS_WITHIN,
                        )}
                    >
                        <input type="radio" name={nameId} value={c.value} checked={checked} onChange={() => onChange(c.value)} className="sr-only" data-testid={`${ids}-choice-${c.value}`} />
                        <i className={cx('fa-solid mt-0.5 text-[15px]', c.icon, c.value === 'accept' ? 'text-ok' : 'text-risk')} aria-hidden="true" />
                        <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-[13.5px] font-semibold text-ink">{c.title}</span>
                            <span className="text-[12px] leading-[1.45] text-mute">{line}</span>
                        </span>
                    </label>
                );
            })}
        </div>
    );
}

// ── Accept ─────────────────────────────────────────────────────────────────────────

export interface AcceptFieldsProps {
    ids: string;
    /** The applicant's name as the confirm line says it (their first name, or their display name). */
    name: string;
    subject: AcceptSubject;
    /** The seat line (recruitmentModel capacityWords). */
    capacity: string;
    positions: readonly HeldPositionItem[];
    vacate: string;
    onVacate: (v: string) => void;
    perms: PlacementPerms;
    /** The org's units, ranks and clearance levels; the levels are offered only up to the facts' ceiling (offeredLists). */
    lists: PlacementLists;
    placement: PlacementChoice;
    onPlacement: (p: PlacementChoice) => void;
    /** The Decide box's facts as read; null where this screen does not read them (then neither the onboarding nor the sponsor is said). */
    decide: DecideRead | null;
    onRetryDecide?: () => void;
    /** Opens the org's onboarding settings (hr:admin's); absent, no link. */
    onChangeOnboarding?: () => void;
    now: number;
}

export function AcceptFields(p: AcceptFieldsProps) {
    const { ids, subject, perms, placement } = p;
    const facts = p.decide?.status === 'ready' ? p.decide.facts : null;
    // A level the viewer may not grant is never offered (the server refuses the whole accept for one): hidden, not greyed.
    const lists = offeredLists(p.lists, facts);
    const joining = placementOffered(subject);
    const placeUnitRank = joining && perms.unitRank && (lists.units.length > 0 || lists.ranks.length > 0);
    const placeClearance = joining && perms.clearance && lists.clearances.length > 0;
    const vacateName = subject.internal && p.vacate ? p.positions.find((x) => String(x.id) === p.vacate)?.name ?? null : null;
    const confirm = acceptConfirmWords({ name: p.name, subject, vacateName, placed: placementNames(lists, placement, perms), decide: facts, now: p.now });
    const set = (k: keyof PlacementChoice) => (e: React.ChangeEvent<HTMLSelectElement>) => p.onPlacement({ ...placement, [k]: e.target.value });
    return (
        <div className="flex flex-col gap-4">
            <p className="text-[12.5px] text-ink-2" data-testid={`${ids}-capacity`}>{p.capacity}</p>

            {subject.internal && (
                <div className="flex flex-col gap-1.5" data-testid={`${ids}-backfill`}>
                    {p.positions.length > 0 ? (
                        <Field label="The position they leave" hint="It falls vacant. You are asked next whether to advertise it; nothing is published for you.">
                            <Select value={p.vacate} onChange={(e) => p.onVacate(e.target.value)} data-testid={`${ids}-vacate`}>
                                <option value="">They keep every position</option>
                                {p.positions.map((x) => <option key={x.id} value={String(x.id)}>{x.name}</option>)}
                            </Select>
                        </Field>
                    ) : (
                        <p className="text-[12.5px] text-mute">They hold no position, so none falls vacant and there is no backfill to ask about.</p>
                    )}
                </div>
            )}

            {(placeUnitRank || placeClearance) && (
                <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0" data-testid={`${ids}-place`}>
                    <MonoLabel as="legend" size="sm" tone="dim" weight="semibold" className="mb-1">Place them</MonoLabel>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {placeUnitRank && (
                            <Field label="Unit">
                                <Select value={placement.unitId} onChange={set('unitId')} data-testid={`${ids}-unit`}>
                                    <option value="">Not yet</option>
                                    {lists.units.map((x) => <option key={x.id} value={String(x.id)}>{x.name}</option>)}
                                </Select>
                            </Field>
                        )}
                        {placeUnitRank && (
                            <Field label="Rank">
                                <Select value={placement.rankId} onChange={set('rankId')} data-testid={`${ids}-rank`}>
                                    <option value="">Not yet</option>
                                    {lists.ranks.map((x) => <option key={x.id} value={String(x.id)}>{x.name}</option>)}
                                </Select>
                            </Field>
                        )}
                        {placeClearance && (
                            <Field label="Clearance">
                                <Select value={placement.clearanceId} onChange={set('clearanceId')} data-testid={`${ids}-clearance`}>
                                    <option value="">Not yet</option>
                                    {lists.clearances.map((x) => <option key={x.id} value={String(x.id)}>{x.name}</option>)}
                                </Select>
                            </Field>
                        )}
                    </div>
                    <p className="text-[12px] text-mute">Leave any blank to set it later on their record.</p>
                </fieldset>
            )}

            {joining && p.decide && <OnboardingFacts ids={ids} decide={p.decide} onRetry={p.onRetryDecide} onChange={p.onChangeOnboarding} />}
            {!subject.internal && p.decide?.status === 'ready' && <SponsorLine ids={ids} facts={p.decide.facts} />}

            <p className="rounded-lg bg-well px-3.5 py-3 text-[13px] leading-[1.5] text-ink" data-testid={`${ids}-confirm`} aria-live="polite">
                {confirm.lead}
                {confirm.sponsorCarried && facts?.sponsor ? (
                    <>
                        {', with '}
                        <MemberChip userId={facts.sponsor.userId} person={{ id: facts.sponsor.userId, name: facts.sponsor.name }} density="inline" shift={null} />
                        {' as sponsor.'}
                    </>
                ) : '.'}
                {confirm.rest.map((s) => ` ${s}`).join('')}
            </p>
        </div>
    );
}

/** The org's onboarding, read-only: the probation length and the checklist; "Change the org's onboarding" for hr:admin. */
function OnboardingFacts({ ids, decide, onRetry, onChange }: { ids: string; decide: DecideRead; onRetry?: () => void; onChange?: () => void }) {
    if (decide.status === 'loading') return <SkeletonRows rows={2} bar="h-5 rounded" label="Reading their onboarding" delay={SKELETON_DELAY_MS} />;
    if (decide.status === 'failed') return <ReadFailed what="their onboarding" onRetry={onRetry} density="line" />;
    const f = decide.facts;
    if (!f || !f.opensTrack) return null;
    return (
        <section aria-labelledby={`${ids}-onboarding-title`} className="flex flex-col gap-2" data-testid={`${ids}-onboarding`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <MonoLabel as="h4" id={`${ids}-onboarding-title`} size="sm" tone="dim" weight="semibold">Their onboarding</MonoLabel>
                <span className="text-[12px] text-mute">Set by the org</span>
                {onChange && <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" onClick={onChange} data-testid={`${ids}-change-onboarding`}>Change the org's onboarding</ActionButton>}
            </div>
            <dl className="grid grid-cols-1 gap-2 text-[12.5px] sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-6">
                <dt className="text-mute">Probation</dt>
                <dd className="font-semibold text-ink" data-testid={`${ids}-probation`}>{f.probationDays !== null ? `${f.probationDays.toLocaleString('en-GB')} ${f.probationDays === 1 ? 'day' : 'days'}` : 'Not set'}</dd>
                <dt className="text-mute">{`Checklist · ${f.checklist.length.toLocaleString('en-GB')}`}</dt>
                <dd className="min-w-0">
                    {f.checklist.length === 0 ? <span className="text-mute">No checklist set.</span> : (
                        <ul className="flex flex-col gap-1" data-testid={`${ids}-checklist`}>
                            {keyedLabels(f.checklist).map((x) => <li key={x.key} className="text-ink-2">{x.label}</li>)}
                        </ul>
                    )}
                </dd>
            </dl>
        </section>
    );
}

/** The sponsor named when they applied, read-only: the chip, or "No sponsor named."; one not carried says why. */
export function SponsorLine({ ids, facts }: { ids: string; facts: CaseDecideFacts | null }) {
    const s = facts?.sponsor ?? null;
    return (
        <div className="flex flex-col gap-1" data-testid={`${ids}-sponsor`}>
            <MonoLabel as="span" size="sm" tone="dim" weight="semibold">Sponsor</MonoLabel>
            {s ? (
                <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink">
                    <MemberChip userId={s.userId} person={{ id: s.userId, name: s.name }} density="inline" shift={null} />
                    <span className="text-mute">· named when they applied</span>
                </span>
            ) : <span className="text-[13px] text-mute">No sponsor named.</span>}
            {s && !s.carried && s.notCarried && <span className="text-[12.5px] text-warn">{SPONSOR_NOT_CARRIED_WORDS[s.notCarried]}</span>}
        </div>
    );
}

// ── Decline ────────────────────────────────────────────────────────────────────────

export interface DeclineFieldsProps {
    ids: string;
    reason: string;
    onReason: (v: string) => void;
    shown: string;
    onShown: (v: string) => void;
    /** The reapply line (recruitmentModel cooldownWords). */
    cooldown: string;
}

export function DeclineFields({ ids, reason, onReason, shown, onShown, cooldown }: DeclineFieldsProps) {
    return (
        <div className="flex flex-col gap-3">
            <Field label="Reason, staff only" required aside={count(reason.length, OUTCOME_REASON_MAX)}>
                <TextArea rows={3} value={reason} maxLength={OUTCOME_REASON_MAX} onChange={(e) => onReason(e.target.value)} data-testid={`${ids}-reason`} />
            </Field>
            <Field label="The line they read" hint="Optional. Without one they read only that it was declined." aside={count(shown.length, OUTCOME_SHOWN_MAX)}>
                <TextArea rows={2} value={shown} maxLength={OUTCOME_SHOWN_MAX} onChange={(e) => onShown(e.target.value)} data-testid={`${ids}-shown`} />
            </Field>
            <p className="text-[12.5px] text-ink-2" data-testid={`${ids}-cooldown`}>{cooldown}</p>
        </div>
    );
}

// ── After an accept ────────────────────────────────────────────────────────────────

/** What the accept did, and each part it did not do in plain words (never a toast alone). */
export function AcceptOutcome({ ids, answer, names, sponsorName }: {
    ids: string; answer: AcceptAnswer; names: { unit: string | null; rank: string | null; clearance: string | null }; sponsorName: string | null;
}) {
    const applied = acceptAppliedWords(answer, names);
    const same = acceptUnchangedWords(answer.unchanged, names);
    const missed = acceptMissedWords(answer);
    return (
        <div className="flex flex-col gap-2" data-testid={`${ids}-result`}>
            {applied.map((w) => <p key={w} className="text-[13px] text-ink">{w}</p>)}
            {same.map((w) => <p key={w} className="text-[13px] text-ink-2" data-testid={`${ids}-result-unchanged`}>{w}</p>)}
            {answer.sponsorUserId !== null && (
                <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink" data-testid={`${ids}-result-sponsor`}>
                    <MemberChip userId={answer.sponsorUserId} person={sponsorName ? { id: answer.sponsorUserId, name: sponsorName } : null} density="inline" shift={null} />
                    <span>is their sponsor. They have been told.</span>
                </p>
            )}
            {missed.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-lg border border-warn/40 bg-warn/7 px-3.5 py-3" role="status" data-testid={`${ids}-not-applied`}>
                    <span className="text-[13px] font-semibold text-ink">Not done. Do these by hand:</span>
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-[12.5px] text-ink-2">
                        {missed.map((w) => <li key={w}>{w}</li>)}
                    </ul>
                </div>
            )}
        </div>
    );
}
