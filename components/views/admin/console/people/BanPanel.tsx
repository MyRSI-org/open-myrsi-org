import React, { useId, useMemo, useState } from 'react';
import { useHoldsInput } from '../../../../shared/ui/surface/heldInput';
import type { OrgBan, User } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { toChipData } from '../../../../../lib/memberChip';
import { ActionButton, Banner, MemberAvatar, MonoLabel, TextArea, TextInput, TypedPhraseField, useTypedPhrase } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import {
    BAN_LENGTHS, CONFIRM_MATCH, MAX_BAN_REASON, confirmWordOf, firstWord, matchesSearch, type BanLength,
} from './peopleModel';
import { refusalWords } from './refusal';
import MemberPickEmpty from '../../../../shared/MemberPickEmpty';
import { rosterUnread } from '../../../../shared/rosterUnread';

/**
 * Issue a ban — 1i's panel, the friction on the way in. One panel for the Bans page (beside the lists) and a member's
 * or client's record (in a dialog), so the same words are said wherever a ban is placed.
 *
 * Under the SEAL hazard band: who, HOW LONG as five radio chips, the REASON "shown to {name}", what happens the
 * moment you confirm in TRUE words — they are locked out at once (the gate reads the ban on every request), their
 * record stays as it is, they can appeal once — the two rules the server enforces said BEFORE the button, and the
 * handle typed to arm it. The server re-checks everything and its refusal is shown in its own words. MyRSI records
 * the act with the officer's name (`authz.org_ban.placed`).
 */
export interface BanTarget {
    id: number;
    name: string;
    rsiHandle: string;
}

export interface BanPanelProps {
    /** The person; null asks "who" first (the Bans page's Issue a ban). */
    target: BanTarget | null;
    /** People already banned, left out of the picker (re-banning supersedes, and is not offered). */
    bannedIds?: ReadonlySet<number>;
    /** The ban as the server placed it, and who it was placed on (the panel's own choice, for the page's words). */
    onDone: (ban: OrgBan, target: BanTarget) => void;
    onCancel: () => void;
    /**
     * The owed removal this ban carries out (`sanction_actions`, from a People Ops finding or a court judgment). Only a
     * PERMANENT ban carries one out (the server refuses a lockout with one), so the length is fixed.
     */
    sanctionId?: string;
    className?: string;
}

// 1i's chips: five on one row in the 400 px panel (11.5 px, 8 px sides); 44 px targets on touch.
const RADIO = 'inline-flex items-center justify-center rounded-[7px] border px-2 min-h-8 max-md:min-h-11 max-md:px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-[background-color,border-color,color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const RADIO_ON = 'border-risk bg-risk text-ground';
const RADIO_OFF = 'border-line bg-panel text-ink-2 hover:border-line-strong hover:text-ink';
const PICK = 'w-full flex items-center gap-3 rounded-lg px-2.5 min-h-11 text-left hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';
const PICKER_MAX = 6;
/** The one length that carries out a removal. */
const PERMANENT = BAN_LENGTHS.find((l) => l.hours === null) ?? BAN_LENGTHS[BAN_LENGTHS.length - 1];

export default function BanPanel({ target: given, bannedIds, onDone, onCancel, sanctionId, className = '' }: BanPanelProps) {
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { allUsers, rosterState } = useMembers();
    const id = useId();
    const [picked, setPicked] = useState<BanTarget | null>(null);
    const [query, setQuery] = useState('');
    const [chosenLength, setChosenLength] = useState<BanLength>(BAN_LENGTHS[1]);
    const length = sanctionId ? PERMANENT : chosenLength;
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    // In a dialog, a reason typed, a length picked or a member picked is held (the typed handle is a confirm phrase).
    useHoldsInput(!busy && (reason.trim() !== '' || chosenLength !== BAN_LENGTHS[1] || (!given && picked !== null)));

    const target = given ?? picked;
    const word = target ? confirmWordOf(target) : '';
    // The kit's typed-phrase part: the handle, matched ignoring case and the space around it (peopleModel).
    const phrase = useTypedPhrase(word, { match: CONFIRM_MATCH });
    const armed = target !== null && reason.trim().length > 0 && phrase.armed && !busy;

    const matches = useMemo<User[]>(() => {
        if (given || !query.trim()) return [];
        return allUsers
            .filter((u) => u.id !== currentUser?.id && !bannedIds?.has(u.id) && matchesSearch(u, query))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, PICKER_MAX);
    }, [given, query, allUsers, currentUser?.id, bannedIds]);

    const pick = (u: User) => {
        setPicked({ id: u.id, name: u.name, rsiHandle: u.rsiHandle ?? '' });
        phrase.reset();
        setRefused(null);
    };

    const place = async () => {
        if (!target || !armed) return;
        await phrase.act(() => send(target));
    };
    const send = async (target: BanTarget) => {
        setBusy(true);
        setRefused(null);
        try {
            const ban = await rpcAction('ban:place', {
                targetUserId: target.id,
                reason: reason.trim(),
                // The expiry is the moment the officer confirms plus the length; the server keeps it as given.
                expiresAt: length.hours === null ? null : new Date(Date.now() + length.hours * 3_600_000).toISOString(),
                ...(sanctionId ? { sanctionId } : {}),
            }) as OrgBan;
            onDone(ban, target);
        } catch (e) {
            // The peer rule, the last-lifter rule, a self-ban: the server's own sentence.
            setRefused(refusalWords(e, 'The ban was not placed. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    const first = target ? firstWord(target.name) : 'them';
    return (
        <section
            aria-labelledby={`${id}-title`}
            // RISE as it arrives (an overlay on the page); the global reduced-motion rule folds it to nothing.
            className={cx('relative rounded-[13px] border border-risk/35 bg-panel overflow-hidden animate-rise', className)}
            data-testid="ban-panel"
        >
            {/* SEAL: the panel's one looping motion, folded still under reduced motion (index.css). */}
            <div aria-hidden="true" className="sf-tape sf-tape-risk h-2 opacity-80" data-testid="ban-hazard-band" />
            <div className="px-4 sm:px-5 pt-4 pb-5 flex flex-col gap-4">
                {/* 1i: the who sits over a rule, apart from what follows. */}
                <div className="-mx-4 sm:-mx-5 px-4 sm:px-5 pb-3.5 border-b border-line-2">
                    <MonoLabel as="p" size="xs" tone="risk" weight="bold">Issue a ban</MonoLabel>
                    <h2 id={`${id}-title`} className="mt-1 text-[16px] font-semibold text-ink">
                        {target ? <>{target.name}{target.rsiHandle && <span className="text-mute font-normal">{` · ${target.rsiHandle}`}</span>}</> : 'Who are you banning?'}
                    </h2>
                </div>

                {!given && (
                    <div className="flex flex-col gap-2">
                        <label htmlFor={`${id}-who`}><MonoLabel size="xs" tone="faint">Who</MonoLabel></label>
                        <TextInput
                            id={`${id}-who`}
                            type="search"
                            placeholder="Name or RSI handle"
                            value={query}
                            onChange={(e) => { setQuery(e.target.value); setPicked(null); phrase.reset(); }}
                            autoComplete="off"
                        />
                        {matches.length > 0 && !picked && (
                            <ul className="flex flex-col gap-0.5" aria-label="People matching">
                                {matches.map((u) => (
                                    <li key={u.id}>
                                        <button type="button" className={PICK} onClick={() => pick(u)}>
                                            <MemberAvatar person={toChipData(u)} size={26} />
                                            <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{u.name}</span>
                                            {u.rsiHandle && <span className="font-mono text-[11px] text-faint">{u.rsiHandle}</span>}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {rosterUnread(rosterState, allUsers.length) ? <MemberPickEmpty testId="ban-unread" /> : query.trim() !== '' && matches.length === 0 && !picked && (
                            <p className="text-[12.5px] text-mute">Nobody by that name who can be banned.</p>
                        )}
                    </div>
                )}

                {target && (
                    <>
                        {sanctionId ? (
                            <p className="rounded-[11px] border border-line bg-well/50 px-4 py-3 text-[12.5px] leading-[1.5] text-ink-2" data-testid="ban-carries-removal">
                                Carries out the recommended removal, so it is permanent: only a permanent ban removes someone.
                            </p>
                        ) : (
                        <div>
                            <MonoLabel as="p" id={`${id}-len`} size="xs" tone="faint">How long</MonoLabel>
                            <div role="radiogroup" aria-labelledby={`${id}-len`} className="mt-2 flex flex-wrap gap-1 max-md:gap-1.5">
                                {BAN_LENGTHS.map((l) => (
                                    <button
                                        key={l.key}
                                        type="button"
                                        role="radio"
                                        aria-checked={length.key === l.key}
                                        onClick={() => setChosenLength(l)}
                                        className={cx(RADIO, length.key === l.key ? RADIO_ON : RADIO_OFF)}
                                    >
                                        {l.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        )}

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={`${id}-reason`}><MonoLabel size="xs" tone="faint">{`Reason · shown to ${first}`}</MonoLabel></label>
                            <TextArea
                                id={`${id}-reason`}
                                rows={3}
                                maxLength={MAX_BAN_REASON}
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                aria-describedby={`${id}-reason-hint`}
                            />
                            <p id={`${id}-reason-hint`} className="text-[12px] leading-[1.5] text-mute">
                                They see this when they try to sign in.
                            </p>
                        </div>

                        <Banner tone="risk" variant="boxed" data-testid="ban-consequences" role={undefined} title="What happens the moment you confirm">
                            <ul className="mt-1 flex flex-col gap-2 text-ink-2">
                                <li className="flex gap-2.5"><i className="fa-solid fa-lock mt-[3px] w-3.5 text-center text-[11px] text-risk" aria-hidden="true" />They&apos;re locked out at once.</li>
                                <li className="flex gap-2.5"><i className="fa-solid fa-folder-open mt-[3px] w-3.5 text-center text-[11px] text-risk" aria-hidden="true" />Their record stays as it is.</li>
                                <li className="flex gap-2.5"><i className="fa-solid fa-scale-balanced mt-[3px] w-3.5 text-center text-[11px] text-risk" aria-hidden="true" />They can appeal once.</li>
                                {length.hours === null && (
                                    <li className="flex gap-2.5"><i className="fa-solid fa-landmark mt-[3px] w-3.5 text-center text-[11px] text-risk" aria-hidden="true" />A permanent ban ends any government seat they hold.</li>
                                )}
                            </ul>
                        </Banner>

                        {/* The server's two refusals, said before the button rather than discovered after it. */}
                        <ul className="flex flex-col gap-1 text-[12px] leading-[1.5] text-mute" data-testid="ban-rules">
                            <li>Members who can manage bans can&apos;t be banned. Take that permission away first.</li>
                            <li>A ban that would leave nobody able to lift bans is refused.</li>
                        </ul>

                        <TypedPhraseField
                            id={`${id}-confirm`}
                            state={phrase}
                            label={target.rsiHandle.trim() ? 'Type the handle to confirm' : 'Type their name to confirm'}
                            mark
                        />

                        {refused !== null && <p role="alert" className="text-[12.5px] leading-[1.5] text-risk">{refused}</p>}

                        <div className="flex flex-wrap items-center gap-2">
                            <ActionButton
                                variant="danger"
                                className="flex-1 justify-center min-h-11"
                                disabled={!armed}
                                loading={busy}
                                onClick={() => { void place(); }}
                            >
                                {`Ban ${target.name} ${length.phrase}`}
                            </ActionButton>
                            <ActionButton variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</ActionButton>
                        </div>
                        <p className="text-[12px] text-mute">MyRSI records this with your name.</p>
                    </>
                )}
                {!target && (
                    <div>
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onCancel}>Cancel</ActionButton>
                    </div>
                )}
            </div>
        </section>
    );
}
