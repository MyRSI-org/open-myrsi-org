import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Chip, Field, Modal, Segmented, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import type { AllyDesk, FoundOrg } from '../../../../lib/myrsiAlly/types';
import AllyLinks from '../shared/AllyLinks';
import { many } from '../shared/linkWords';
import { pausedWords } from '../shared/allyWords';

const MESSAGE_MAX = 500;
const NOT_YET: Readonly<Record<Exclude<AllyDesk['state'], 'on'>, string>> = Object.freeze({
    link: 'This server is not connected to myrsi.org. An admin can connect it in Admin console › Connections.',
    off: 'Alliances on myrsi.org are off. An admin can switch them on in Admin console › Connections.',
    update: 'The database needs an update. Run update-16.1.sql in the Supabase SQL Editor.',
});

/** A request to an org on myrsi.org: found by name, or by the invitation it sent. */
export default function AskOrg({ desk, where, onClose, onAsked }: { desk: AllyDesk | null; where: React.ReactNode; onClose: () => void; onAsked: (partnerId: string) => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [by, setBy] = useState<'name' | 'code'>('name');
    const [words, setWords] = useState('');
    const [found, setFound] = useState<{ orgs: FoundOrg[]; after: string | null; words: string } | null>(null);
    const [org, setOrg] = useState<FoundOrg | null>(null);
    const [code, setCode] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState<'find' | 'ask' | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const ready = desk?.state === 'on';
    const chosen = by === 'name' ? org !== null : code.trim() !== '';

    const find = async (after: string | null) => {
        setBusy('find');
        setRefusal(null);
        const asked = after === null ? words.trim() : found?.words ?? '';
        try {
            const got = await rpcAction('alliance:find_orgs', { words: asked, after }) as { orgs: FoundOrg[]; after: string | null };
            setFound({ orgs: after === null ? got.orgs : [...(found?.orgs ?? []), ...got.orgs.filter((o) => !found?.orgs.some((had) => had.id === o.id))], after: got.after, words: asked });
            if (after === null) setOrg(null);
        } catch (e) {
            setRefusal(refusalWords(e, "Couldn't search. Try again."));
        } finally {
            setBusy(null);
        }
    };
    const ask = async () => {
        if (!ready || busy !== null) return;
        // Enter in the search searches
        if (by === 'name' && org === null) { await find(null); return; }
        setBusy('ask');
        setRefusal(null);
        try {
            const made = await rpcAction('alliance:ask_org', { ...(by === 'name' && org ? { orgId: org.id, name: org.name } : { code }), message }) as { partnerId: string };
            addToast('Request sent.', null, '', { variant: 'success' });
            onAsked(made.partnerId);
        } catch (e) {
            setRefusal(refusalWords(e, 'Request not sent. Try again.'));
            setBusy(null);
        }
    };
    const paused = ready && desk ? pausedWords(desk) : null;
    return (
        <Modal
            open
            onClose={onClose}
            title="Add a partner"
            onSubmit={() => { void ask(); }}
            refusal={refusal}
            dirty={message !== '' || code !== ''}
            busy={busy === 'ask'}
            data-testid="ask-org-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" type="button" disabled={busy === 'ask'} onClick={onClose}>Cancel</ActionButton>
                    {ready && <ActionButton variant="primary" type="button" loading={busy === 'ask'} disabled={busy !== null || !chosen} onClick={() => { void ask(); }} data-act="ask-org">Send request</ActionButton>}
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                {where}
                {!ready ? <p className="text-[13px] leading-[1.5] text-ink-2" data-testid="ask-org-not-yet">{NOT_YET[desk === null || desk.state === 'on' ? 'link' : desk.state]}</p> : (
                    <>
                        {paused !== null && <p className="text-[12.5px] leading-[1.5] text-warn">{paused}</p>}
                        <Segmented label="Find by" size="sm" options={[{ value: 'name', label: 'Name' }, { value: 'code', label: 'Invitation' }]} value={by} onChange={(v) => { setBy(v as 'name' | 'code'); setRefusal(null); }} className="self-start" />
                        {by === 'name' ? (
                            <div className="flex flex-col gap-3">
                                <Field label="Org">
                                    <TextInput value={words} maxLength={80} autoComplete="off" spellCheck={false} placeholder="Name or SID" onChange={(e) => setWords(e.target.value)} />
                                </Field>
                                <ActionButton variant="ghost" size="sm" type="button" className="self-start max-md:min-h-11" loading={busy === 'find'} disabled={busy !== null} onClick={() => { void find(null); }} data-act="find-orgs">Search</ActionButton>
                                {found !== null && found.orgs.length === 0 && <p role="status" className="text-[13px] text-mute">No results</p>}
                                {found !== null && found.orgs.length > 0 && (
                                    <div role="radiogroup" aria-label="Orgs on myrsi.org" className="flex max-h-[320px] flex-col overflow-y-auto rounded-lg border border-line">
                                        {found.orgs.map((o) => <Found key={o.id} o={o} on={org?.id === o.id} onPick={() => setOrg(o)} />)}
                                        {found.after !== null && <div className="px-3 py-2"><ActionButton variant="link" size="sm" type="button" className="max-md:min-h-11" disabled={busy !== null} onClick={() => { void find(found.after); }}>More</ActionButton></div>}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <Field label="Invitation code or link">
                                <TextInput value={code} maxLength={300} autoComplete="off" spellCheck={false} data-capture="secret" onChange={(e) => setCode(e.target.value)} />
                            </Field>
                        )}
                        <Field label="Message (optional)">
                            <TextArea value={message} maxLength={MESSAGE_MAX} rows={3} onChange={(e) => setMessage(e.target.value)} />
                        </Field>
                    </>
                )}
            </div>
        </Modal>
    );
}

function Found({ o, on, onPick }: { o: FoundOrg; on: boolean; onPick: () => void }) {
    return (
        <div className={`flex items-start gap-3 border-b border-line-2 px-3 py-2.5 last:border-b-0 ${on ? 'bg-accent-soft' : ''}`} data-testid="found-org">
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 max-md:min-h-11">
                <input type="radio" name="ask-org" checked={on} onChange={onPick} className="mt-1 accent-accent" />
                <span className="min-w-0 flex-1">
                    <span className="block break-words text-[13.5px] font-semibold text-ink">{o.name}</span>
                    <span className="block text-[12px] text-mute">{[o.members !== null ? many(o.members, 'member') : null, o.recruitment, ...o.focus].filter(Boolean).join(' · ')}</span>
                    {o.description && <span className="mt-1 line-clamp-3 block whitespace-pre-line break-words text-[12.5px] leading-[1.5] text-ink-2">{o.description}</span>}
                </span>
            </label>
            <span className="flex shrink-0 flex-col items-end gap-1">
                <AllyLinks links={{ ...(o.rsi ? { rsi: o.rsi } : {}), ...(o.discord ? { discord: o.discord } : {}), ...(o.web ? { web: o.web } : {}) }} className="flex flex-col items-end gap-1" />
                {on && <Chip size="sm" tone="ok">Selected</Chip>}
            </span>
        </div>
    );
}
