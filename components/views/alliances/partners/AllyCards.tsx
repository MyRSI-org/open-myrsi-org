import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { ActionButton, Banner, Chip, Fact, Field, MonoLabel, Switch, TextArea, TypedPhraseField, refusalWords, useTypedPhrase } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { formatRelativeTime, formatUserDate } from '../../../../lib/time';
import type { AllyChannels, AllyDesk, AllyMessage, AllyNote } from '../../../../lib/myrsiAlly/types';
import { AllianceCard, AllianceSkeleton, AllianceUnavailable, ConfirmInPlace } from '../shared/allianceParts';
import LevelSelect from '../shared/LevelSelect';
import { useLinkRead } from '../shared/useLinkRead';
import { heldWords, pausedWords, type Ally } from '../shared/allyWords';
import NameForm from './NameForm';

/** What is of an org on myrsi.org alone. `act` runs one act and reads again. */
export interface Act { busy: string | null; act: (key: string, action: string, payload: Record<string, unknown>, said?: string) => Promise<boolean> }

export function RequestMessage({ p }: { p: Ally }) {
    return (
        <figure className="flex gap-3 rounded-[11px] border border-accent-line bg-accent-soft px-4 py-3.5" data-testid="ally-request-message">
            <i className="fa-solid fa-quote-left mt-[3px] text-[12px] text-accent" aria-hidden="true" />
            <div className="min-w-0 flex-1">
                {p.ally.message
                    ? <blockquote className="whitespace-pre-line break-words font-serif text-[15px] leading-[1.6] text-ink">{p.ally.message}</blockquote>
                    : <p className="text-[13px] text-mute">No message</p>}
                <MonoLabel as="figcaption" size="xs" tone="dim" className="mt-2.5">{`Sent by ${p.ally.asked === 'them' ? 'their org' : 'your org'} · ${formatUserDate(p.createdAt)}`}</MonoLabel>
            </div>
        </figure>
    );
}

export function RequestCard({ p, act, signs }: { p: Ally; act: Act; signs: boolean }) {
    const theirs = p.ally.asked === 'them';
    if (theirs && !signs) return null;
    return (
        <AllianceCard title={theirs ? 'Decision' : 'Request'} icon={theirs ? 'fa-handshake-simple' : 'fa-paper-plane'} data-testid="ally-request">
            <div className="flex flex-col gap-2 px-4 py-3.5">
                {theirs ? (
                    <>
                        <ActionButton variant="primary" className="w-full justify-start max-md:min-h-11" icon={<i className="fa-solid fa-handshake-simple" aria-hidden="true" />} loading={act.busy === 'yes'} disabled={act.busy !== null} onClick={() => { void act.act('yes', 'alliance:answer_org', { partnerId: p.id, yes: true }, 'Accepted as an alliance.'); }} data-act="accept-org">Accept</ActionButton>
                        <ConfirmInPlace label="Decline" ask="Decline request?" busy={act.busy === 'no'} onConfirm={() => { void act.act('no', 'alliance:answer_org', { partnerId: p.id, yes: false }, 'Request declined.'); }} />
                        <p className="text-[11px] leading-[1.5] text-mute">Accepting turns on joint operations. Nothing else is shared.</p>
                    </>
                ) : (
                    <>
                        <p className="text-[13px] text-ink-2">{p.ally.waiting ? 'Not sent yet' : 'Awaiting their answer'}</p>
                        {signs && <ConfirmInPlace label="Withdraw" ask="Withdraw request?" busy={act.busy === 'end'} onConfirm={() => { void act.act('end', 'alliance:end_partner', { partnerId: p.id }, 'Request withdrawn.'); }} />}
                    </>
                )}
            </div>
        </AllianceCard>
    );
}

/** What stops anything from passing, and the way on. */
export function HoldBanners({ p, desk, act, signs }: { p: Ally; desk: AllyDesk; act: Act; signs: boolean }) {
    const paused = pausedWords(desk);
    if (p.status !== 'Active') return null;
    return (
        <>
            {paused !== null && <Banner tone="warn" variant="boxed" role={undefined} title={paused} data-testid="ally-paused" />}
            {p.ally.held !== null && (
                <Banner
                    tone="warn" variant="boxed" role={undefined} title={`On hold. ${heldWords(p.ally.held)}`} data-testid="ally-hold"
                    action={signs ? <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={act.busy === 'resume'} disabled={act.busy !== null || desk.paused === 'replaces'} onClick={() => { void act.act('resume', 'alliance:resume_org', { partnerId: p.id }, 'Resumed.'); }} data-act="resume-org">Resume</ActionButton> : undefined}
                >
                    Nothing is sent until resumed.
                </Banner>
            )}
            {p.alert && <Banner tone="warn" variant="boxed" role={undefined} title={<span className="wrap-anywhere">{p.alert}</span>} data-testid="partner-alert" />}
        </>
    );
}

const SHARED = [
    { key: 'reports', theirs: 'reports', label: 'Intelligence reports', hint: undefined }, { key: 'warrants', theirs: 'advisories', label: 'Advisories', hint: undefined }, { key: 'bulletins', theirs: 'bulletins', label: 'Bulletins', hint: 'Only bulletins posted with Share with allies.' },
    { key: 'places', theirs: 'places', label: 'Locations in bulletins', hint: undefined }, { key: 'operations', theirs: 'operations', label: 'Joint operations', hint: undefined },
] as const;

/** Both halves of the agreement: ours to change, theirs to read. */
export function AllySharing({ p, act, signs, orgCeiling }: { p: Ally; act: Act; signs: boolean; orgCeiling: number }) {
    const { securityClearances } = useMembers();
    const ours: AllyChannels = { reports: p.channels.reports === true, warrants: p.channels.warrants === true, bulletins: p.channels.bulletins === true, operations: p.channels.operations === true, places: p.ally.places };
    const theirs = p.ally.theirs;
    const levelWords = (level: number): string => { const name = (securityClearances ?? []).find((c) => c.level === level)?.name?.trim(); return name ? `${level} · ${name}` : `Level ${level}`; };
    const theirName = (level: number): string | null => theirs?.levels.find((l) => l.n === level)?.name ?? null;
    const change = (key: string, patch: Record<string, unknown>) => { void act.act(key, 'alliance:change_partner', { partnerId: p.id, ...patch }); };
    return (
        <AllianceCard title="Sharing" icon="fa-right-left" aside={p.ally.waiting ? 'Not sent yet' : undefined} data-testid="ally-sharing">
            <section className="flex flex-col gap-3 border-b border-line-2 px-4 py-4" aria-label="Outgoing" data-testid="ally-outgoing">
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.12em]">Outgoing</MonoLabel>
                {signs
                    ? SHARED.map((c) => <Switch key={c.key} label={c.label} hint={c.hint} checked={ours[c.key]} disabled={act.busy !== null || (c.key === 'places' && !ours.bulletins)} onChange={(on) => change(c.key, { channels: { ...ours, [c.key]: on } })} data-testid={`ally-${c.key}`} />)
                    : <dl className="flex flex-col gap-2">{SHARED.map((c) => <Shared key={c.key} label={c.label} on={ours[c.key]} />)}</dl>}
                {signs
                    ? <LevelSelect label="Classification limit" hint={p.outboundMaxClearance > orgCeiling ? `Org limit is level ${orgCeiling}.` : undefined} value={p.outboundMaxClearance} busy={act.busy !== null} onChange={(v) => change('out', { outboundMaxClearance: v })} />
                    : <Fact label="Classification limit">{levelWords(p.outboundMaxClearance)}</Fact>}
                {theirs !== null && p.outboundMaxClearance > 0 && <Fact label="Their name for this level" data-testid="ally-level-names">{theirName(p.outboundMaxClearance) ?? 'None'}</Fact>}
                {p.ally.cut && <p className="text-[12.5px] text-warn">Only the newest 2,000 records are shared.</p>}
            </section>
            <section className="flex flex-col gap-3 px-4 py-4" aria-label="Incoming" data-testid="ally-incoming">
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.12em]">Incoming</MonoLabel>
                {theirs === null ? <p className="text-[12.5px] text-mute">Not received yet</p> : (
                    <dl className="flex flex-col gap-2">
                        {SHARED.map((c) => <Shared key={c.key} label={c.label} on={theirs[c.theirs]} />)}
                        <Fact term layout="row" label="Classification limit">{theirName(theirs.upTo) ? `${theirs.upTo} · ${theirName(theirs.upTo)}` : `Level ${theirs.upTo}`}</Fact>
                    </dl>
                )}
                {signs
                    ? <LevelSelect label="Accept up to" value={p.inboundMaxClearance} busy={act.busy !== null} onChange={(v) => change('in', { inboundMaxClearance: v })} />
                    : <Fact label="Accept up to">{levelWords(p.inboundMaxClearance)}</Fact>}
            </section>
        </AllianceCard>
    );
}

const Shared = ({ label, on }: { label: string; on: boolean }) => <Fact term layout="row" label={label} tone={on ? 'ok' : 'mute'}>{on ? 'Shared' : 'Not shared'}</Fact>;

/** What somebody who signs may do with it. */
export function AllyActions({ p, act, onGone, onAskAgain }: { p: Ally; act: Act; onGone: () => void; onAskAgain: () => void }) {
    const [ending, setEnding] = useState(false);
    const [takeBack, setTakeBack] = useState(true);
    const typed = useTypedPhrase(p.name);
    const close = () => { setEnding(false); setTakeBack(true); typed.reset(); };
    const end = () => { void typed.act(async () => { if (await act.act('end', 'alliance:end_partner', { partnerId: p.id, takeBack }, 'Alliance ended.')) close(); }); };
    const forget = () => { void act.act('forget', 'alliance:forget_partner', { partnerId: p.id }, 'Deleted.').then((ok) => { if (ok) onGone(); }); };
    return (
        <AllianceCard title="Actions" icon="fa-signature" data-testid="ally-line">
            <div className="flex flex-col gap-4 px-4 py-4">
                <NameForm p={p} act={act} />
                {p.status === 'Active' && !ending && <ActionButton variant="danger" className="w-full justify-start max-md:min-h-11" icon={<i className="fa-solid fa-link-slash" aria-hidden="true" />} disabled={act.busy !== null} onClick={() => setEnding(true)} data-act="end-ally">End alliance</ActionButton>}
                {p.status === 'Active' && ending && (
                    <div className="flex flex-col gap-2.5 overflow-hidden rounded-[9px] border border-risk/35" data-testid="end-ally">
                        <div aria-hidden="true" className="sf-tape sf-tape-risk h-1.5" />
                        <p className="px-3 text-[11.5px] leading-[1.45] text-ink-2">Sharing and joint operations end, both ways.</p>
                        <label className="flex cursor-pointer items-start gap-2.5 px-3 max-md:min-h-11">
                            <input type="checkbox" checked={takeBack} disabled={act.busy !== null} onChange={(e) => setTakeBack(e.target.checked)} className="mt-0.5 size-4 flex-none cursor-pointer accent-accent" />
                            <span className="min-w-0">
                                <span className="block text-[12.5px] font-medium text-ink">Take back shared intelligence</span>
                                <span className="mt-0.5 block text-[11.5px] leading-[1.45] text-mute">Their server is asked to close it. We can&apos;t confirm that it does.</span>
                            </span>
                        </label>
                        <TypedPhraseField state={typed} mark className="px-3" inputTestId="end-ally-typed" />
                        <div className="flex flex-wrap gap-2 px-3 pb-3">
                            {typed.armed && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" loading={act.busy === 'end' || typed.running} disabled={act.busy !== null} onClick={end} data-act="end-ally-yes">End alliance</ActionButton>}
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={act.busy !== null} onClick={close}>Cancel</ActionButton>
                        </div>
                    </div>
                )}
                {p.status === 'Dissolved' && (
                    <div className="flex flex-wrap items-center gap-2">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={act.busy !== null} onClick={onAskAgain}>New request</ActionButton>
                        <ConfirmInPlace label="Delete" ask="Their intelligence is kept." variant="danger" busy={act.busy === 'forget'} onConfirm={forget} />
                    </div>
                )}
            </div>
        </AllianceCard>
    );
}

// ── The conversation and the notes ─────────────────────────────────────────────────────────────────────────────────────

const SENT: Readonly<Record<string, string>> = Object.freeze({ waiting: 'Not sent yet', refused: 'Not delivered' });
const MESSAGE_MAX = 4000, NOTE_MAX = 2000;

export function TalkCards({ p, onChanged }: { p: Ally; onChanged: () => void }) {
    const read = useLinkRead<{ messages: AllyMessage[]; notes: AllyNote[] }>(`link_partner_talk&id=${p.id}`, 'linkTalk');
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const run = async (key: string, action: string, payload: Record<string, unknown>): Promise<boolean> => {
        setBusy(key);
        try {
            await rpcAction(action, { partnerId: p.id, ...payload });
            return true;
        } catch (e) {
            addToast('Not done', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
            return false;
        } finally {
            setBusy(null);
            read.reload();
            onChanged();
        }
    };
    const failed = read.status === 'unavailable' || read.status === 'gone';
    // The read is newest first; a conversation reads oldest at the top
    const messages = [...(read.data?.messages ?? [])].reverse();
    return (
        <>
            <AllianceCard title="Conversation" icon="fa-comments" data-testid="ally-messages">
                {read.status === 'loading' && <AllianceSkeleton rows={3} label="Loading messages" />}
                {failed && <AllianceUnavailable what="messages" onRetry={read.reload} />}
                {read.data && (
                    <>
                        {messages.length === 0 ? <p className="px-4 py-3.5 text-[12.5px] text-mute">No messages</p> : (
                            <ol className="flex flex-col gap-2.5 px-4 py-3.5" data-capture="classified">
                                {messages.map((m) => (
                                    <li key={m.id} data-message={m.ours ? 'ours' : 'theirs'} className={cx('flex max-w-[92%] flex-col gap-1.5 rounded-[10px] border px-3.5 py-2.5', m.ours ? 'self-end border-accent-line bg-accent-soft/50' : 'self-start border-line bg-ground')}>
                                        <MonoLabel as="div" size="xs" tone="dim" className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                            <span className="font-semibold text-ink-2">{m.by}</span>
                                            <span>{`· ${formatRelativeTime(m.at)}`}</span>
                                            {m.sent && SENT[m.sent] && <span className="text-warn">{`· ${SENT[m.sent]}`}</span>}
                                        </MonoLabel>
                                        <p className="whitespace-pre-line break-words text-[12.5px] leading-[1.55] text-ink">{m.body}</p>
                                    </li>
                                ))}
                            </ol>
                        )}
                        {p.ally.unread > 0 && (
                            <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-2.5">
                                <span className="text-[12.5px] text-warn">{p.ally.unread.toLocaleString('en-GB')} unread</span>
                                <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11" loading={busy === 'read'} disabled={busy !== null} onClick={() => { void run('read', 'alliance:read_messages', {}); }} data-act="read-messages">Mark as read</ActionButton>
                            </div>
                        )}
                        {p.status === 'Active' && (
                            <Composer label="Message as your org" button="Send" note="Both orgs keep a copy" max={MESSAGE_MAX} busy={busy === 'say'} off={busy !== null} onSend={(text) => run('say', 'alliance:say_to_org', { text })} />
                        )}
                    </>
                )}
            </AllianceCard>
            <AllianceCard title={<span className="inline-flex flex-wrap items-center gap-2.5">Notes<Chip size="sm" tone="risk" className="shrink-0 gap-1.5"><i className="fa-solid fa-eye-slash" aria-hidden="true" />Internal</Chip></span>} icon="fa-note-sticky" data-testid="ally-notes">
                {read.status === 'loading' && <AllianceSkeleton rows={2} label="Loading notes" />}
                {failed && <AllianceUnavailable what="notes" onRetry={read.reload} />}
                {read.data && (
                    <>
                        {read.data.notes.length === 0 ? <p className="px-4 py-3.5 text-[12.5px] text-mute">No notes</p> : (
                            <ul className="flex flex-col" data-capture="classified">
                                {read.data.notes.map((n) => (
                                    <li key={n.id} className="border-b border-line-2 px-4 py-3 last:border-b-0">
                                        <MonoLabel as="div" size="xs" tone="dim" className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                            <span className="font-semibold text-ink-2">{n.by}</span>
                                            <span>{`· ${formatRelativeTime(n.at)}`}</span>
                                            <ConfirmInPlace label="Delete" ask="Delete this note?" busy={busy === `drop${n.id}`} onConfirm={() => { void run(`drop${n.id}`, 'alliance:drop_ally_note', { noteId: n.id }); }} className="ml-auto font-sans normal-case tracking-normal" />
                                        </MonoLabel>
                                        <p className="mt-1 whitespace-pre-line break-words text-[12.5px] leading-[1.55] text-ink">{n.body}</p>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <Composer label="Add a note" button="Add" max={NOTE_MAX} busy={busy === 'note'} off={busy !== null} onSend={(text) => run('note', 'alliance:add_ally_note', { text })} />
                    </>
                )}
            </AllianceCard>
        </>
    );
}

function Composer({ label, button, note, max, busy, off, onSend }: { label: string; button: string; note?: string; max: number; busy: boolean; off: boolean; onSend: (text: string) => Promise<boolean> }) {
    const [text, setText] = useState('');
    const send = async () => { if (text.trim() !== '' && !off && await onSend(text)) setText(''); };
    return (
        <form className="flex flex-col gap-2 border-t border-line-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <Field label={label}>
                <TextArea rows={2} value={text} maxLength={max} readOnly={busy} aria-busy={busy || undefined} onChange={(e) => setText(e.target.value)} />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
                {note && <MonoLabel size="xs" tone="faint">{note}</MonoLabel>}
                <ActionButton variant="primary" size="sm" type="submit" className="ml-auto" loading={busy} disabled={off || text.trim() === ''}>{button}</ActionButton>
            </div>
        </form>
    );
}
