import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useNotification } from '../../contexts/NotificationContext';
import { REFUSED_WORDS, SAID_WORDS, type Said } from '../../lib/myrsiLink/words';
import type { AllyDesk } from '../../lib/myrsiAlly/types';
import { pausedWords } from '../views/alliances/shared/allyWords';
import type { LinkCardState, LinkListing, LinkRefusedFor, LinkState } from '../../lib/selfHostLink';
import { ActionButton, Banner, Chip, Field, MonoLabel, Panel, ReadFailed, refusalWords, Switch, TextInput } from '../shared/ui';

type Which = 'members' | 'orgs' | 'directory';
type AllyWhich = 'allies' | 'requests';
interface Connection {
    address: string; account: string | null; switches: Record<Which, boolean>; said: { what: Said; at: number } | null;
    card: LinkCardState | null; reason: LinkRefusedFor | null; owed: 'change' | 'off' | 'leave' | null; nextAt: number; sentAt: number | null; dueIn: number;
}
interface View {
    mayChange: boolean; on?: boolean; kept?: boolean; address?: string | null; connection?: Connection;
    offer?: 'first' | 'leaving' | 'stopped' | 'key' | 'gone' | null; preview?: LinkState | null; allies?: AllyDesk | null;
}
type Busy = Which | AllyWhich | 'connect' | 'send' | 'leave' | null;
type Act = (which: Exclude<Busy, null>, action: string, payload: Record<string, unknown>, failed: string, done?: (v: View & { gone?: boolean }) => string | null) => Promise<boolean>;

const HEAD = 'flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2';
const BODY = 'text-[12.5px] leading-[1.55] text-mute';

/** Another address than the one it was connected with: the server moved, or this is a copy of it. */
const isElsewhere = (v: View): boolean => v.connection !== undefined && v.connection.address !== v.address;
/** When to look again while myrsi.org has something to confirm: a little after the next message, and never every few seconds. */
const lookAgainIn = (v: View | null): number | null =>
    (v?.connection?.owed && (!v.offer || v.offer === 'leaving') && !isElsewhere(v) ? Math.min(3_600_000, Math.max(30_000, v.connection.dueIn + 5_000)) : null);

/** This server on myrsi.org: whether it says that it exists, and what else it says. For the Admin role alone: the server says who that is. */
export default function MyrsiLink() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:roles') ? <Card /> : null;
}

function Card() {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const call = useCallback((action: string, payload: Record<string, unknown>) => callRef.current(action, payload) as Promise<unknown>, []);
    const [view, setView] = useState<View | null>(null);
    const [unread, setUnread] = useState(false);
    const [busy, setBusy] = useState<Busy>(null);
    const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
    const liveRef = useRef(true);
    const read = useCallback(() => call('admin:myrsi_link', {}).then((v) => { if (liveRef.current && v) { setView(v as View); setUnread(false); } }, () => { if (liveRef.current) setUnread(true); }), [call]);
    useEffect(() => {
        liveRef.current = true;
        void read();
        return () => { liveRef.current = false; };
    }, [read]);
    const [looks, setLooks] = useState(0);
    useEffect(() => {
        const wait = lookAgainIn(view);
        if (wait === null || busy !== null) return;
        let live = true;
        const look = () => {
            if (document.visibilityState !== 'visible') return;
            // A look that fails leaves what is shown, and the next one is as far away again
            void call('admin:myrsi_link', {}).then((v) => { if (live && v) setView(v as View); }, () => undefined).then(() => { if (live) setLooks((n) => n + 1); });
        };
        const timer = setTimeout(look, wait);
        document.addEventListener('visibilitychange', look);
        return () => { live = false; clearTimeout(timer); document.removeEventListener('visibilitychange', look); };
    }, [view, busy, looks, call]);

    const act: Act = async (which, action, payload, failed, done) => {
        setBusy(which);
        setSaid(null);
        try {
            const next = await call(action, payload) as View & { gone?: boolean };
            setView(next);
            const words = done?.(next) ?? null;
            if (words !== null) setSaid({ ok: true, words });
            return true;
        } catch (e) {
            setSaid({ ok: false, words: refusalWords(e, failed) });
            return false;
        } finally {
            setBusy(null);
        }
    };

    if (unread) return <ReadFailed what="the connection to myrsi.org" onRetry={read} />;
    if (!view?.mayChange) return null;
    return (
        <section aria-label="myrsi.org" className="flex flex-col gap-3" data-testid="myrsi-link">
            <MonoLabel as="h2" size="xs" tone="accent" className={HEAD}>myrsi.org</MonoLabel>
            <Panel padding="md"><div className="flex flex-col gap-4">
                {!view.on ? <Off kept={view.kept === true} />
                    : view.offer ? <Offer view={view} busy={busy} act={act} />
                        : view.connection && isElsewhere(view) ? <Elsewhere view={view} c={view.connection} busy={busy} act={act} />
                            : view.connection && <Connected view={view} c={view.connection} preview={view.preview ?? null} busy={busy} act={act} onRetry={read} />}
                {said !== null && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'text-[12.5px] leading-[1.5] text-ok' : 'text-[12.5px] leading-[1.5] text-risk'}>{said.words}</p>}
            </div></Panel>
        </section>
    );
}

function Off({ kept }: { kept: boolean }) {
    return (
        <div className={`flex flex-col gap-2 ${BODY}`}>
            <p>Off. Nothing is sent. To connect this server, set MYRSI_LINK to on in the server&apos;s settings and restart.</p>
            {kept && <p className="text-ink-2">Still connected: myrsi.org stops showing this server after 30 days and deletes it after 90. To remove it now, switch the setting on and press Disconnect.</p>}
        </div>
    );
}

// ── Not connected ──────────────────────────────────────────────────────────────────────────────────────────────────────

const WHY: Readonly<Record<'leaving' | 'stopped' | 'key' | 'gone', { title: string; words: string }>> = {
    leaving: { title: 'Off here. myrsi.org has not confirmed yet', words: 'This server keeps trying. You can also press Remove on your myrsi.org account.' },
    stopped: { title: 'myrsi.org does not know this server any more', words: 'Nothing is sent. Connect again with a new code.' },
    key: { title: 'The saved key cannot be opened', words: 'Nothing is sent. Put the old SECRETS_ENCRYPTION_KEY back, or connect again with a new code.' },
    gone: { title: 'This server has to be connected again', words: 'Nothing is sent. Connect again with a new code.' },
};

function Offer({ view, busy, act }: { view: View; busy: Busy; act: Act }) {
    const why = view.offer === 'first' || !view.offer ? null : WHY[view.offer];
    const leaving = view.offer === 'leaving', elsewhere = isElsewhere(view);
    const said = leaving && view.connection?.said && view.connection.said.what !== 'ok' ? SAID_WORDS[view.connection.said.what] : null;
    // A leave that is owed goes by itself, but not from another address
    const mayLeave = why !== null && (!leaving || elsewhere);
    return (
        <>
            {why && (
                <Banner tone="warn" variant="boxed" title={why.title}>
                    {said !== null && <>{said} </>}
                    {leaving && elsewhere ? <>Connected as <span className="break-words">{view.connection?.address}</span>. {COPY} If you moved, press Disconnect again, or Remove on your myrsi.org account.</> : why.words}
                </Banner>
            )}
            {view.address ? (
                <>
                    <div className={`flex flex-col gap-2 ${BODY}`}>
                        <p>Connecting sends this server&apos;s address, <span className="break-words text-ink-2">{view.address}</span>. Nothing else is sent until you switch it on.</p>
                        <p>On myrsi.org, open Self-hosted servers and press Generate code. A code works for 30 minutes.</p>
                    </div>
                    <CodeForm busy={busy} act={act}>{mayLeave && <Disconnect view={view} busy={busy} act={act} />}</CodeForm>
                </>
            ) : (
                <>
                    <p className={BODY}>{APP_URL}</p>
                    {mayLeave && <div><Disconnect view={view} busy={busy} act={act} /></div>}
                </>
            )}
        </>
    );
}

function CodeForm({ button = 'Connect', busy, act, onDone, children }: { button?: string; busy: Busy; act: Act; onDone?: () => void; children?: React.ReactNode }) {
    const [code, setCode] = useState('');
    const connect = async () => {
        if (!(await act('connect', 'admin:connect_myrsi', { code }, 'Not connected. Try again.', (v) => (v.offer ? null : 'Connected.')))) return;
        setCode('');
        onDone?.();
    };
    return (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
            <Field label="Code" hint="Only use a code you generated yourself. With another person's code, this server is theirs on myrsi.org.">
                <TextInput value={code} maxLength={200} autoComplete="off" spellCheck={false} data-capture="secret" onChange={(e) => { setCode(e.target.value); }} />
            </Field>
            <div className="flex flex-wrap gap-2.5">
                <ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={busy === 'connect'} disabled={busy !== null || code.trim() === ''}>{button}</ActionButton>
                {children}
            </div>
        </form>
    );
}

const APP_URL = 'APP_URL has to be the https address people open, without a port or a path. Set it and restart.';

const howMany = (n: number | null): string => (n === null ? 'every alliance' : n === 1 ? 'the alliance' : `the ${n.toLocaleString('en-GB')} alliances`);

function Disconnect({ view, busy, act }: { view: View; busy: Busy; act: Act }) {
    const { confirm } = useNotification();
    // Null: they could not be read, and there may be some
    const live = view.allies === null ? null : view.allies?.live ?? 0;
    const leave = async () => {
        if (!(await confirm({ title: 'Disconnect from myrsi.org?', message: live !== 0 ? `This ends ${howMany(live)} on myrsi.org, and myrsi.org deletes this server's data. To change the address, use Connect again.` : "myrsi.org deletes this server's data. Connecting again needs a new code.", confirmText: 'Disconnect', variant: 'danger' }))) return;
        await act('leave', 'admin:disconnect_myrsi', {}, 'Not disconnected. Try again.', (v) => {
            if (v.gone) return "Disconnected. myrsi.org has deleted this server's data.";
            return v.kept ? null : 'Disconnected here. myrsi.org could not be told: press Remove on your myrsi.org account too.';
        });
    };
    return <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'leave'} disabled={busy !== null} onClick={() => { void leave(); }}>Disconnect</ActionButton>;
}

// ── Connected, at another address ──────────────────────────────────────────────────────────────────────────────────────

const COPY = 'If this is a copy of your server, change nothing here. Disconnect would take the real one off myrsi.org.';

function Elsewhere({ view, c, busy, act }: { view: View; c: Connection; busy: Busy; act: Act }) {
    return (
        <>
            <Banner tone="warn" variant="boxed" title="This server's address changed">Connected as <span className="break-words">{c.address}</span>. Nothing is sent from another address. {COPY} If you moved, connect again with a new code.</Banner>
            {view.address ? <CodeForm button="Connect again" busy={busy} act={act}><Disconnect view={view} busy={busy} act={act} /></CodeForm>
                : <><p className={BODY}>{APP_URL}</p><div><Disconnect view={view} busy={busy} act={act} /></div></>}
        </>
    );
}

// ── Connected ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const SWITCHES: readonly { which: Which; label: string; hint: string }[] = [
    { which: 'members', label: 'Count our members', hint: 'Adds one number, without clients, to the total of all self-hosted servers. While few servers take part, yours can be guessed.' },
    { which: 'orgs', label: 'Show our card on the public list of orgs', hint: 'Public on myrsi.org.' },
    { which: 'directory', label: 'Show our card to orgs looking for allies', hint: 'In the Alliances directory on myrsi.org.' },
];

/** Only the minute between two messages is waited for: no fault, and nothing to do. */
const waitsAMinute = (c: Connection): boolean => c.said?.what === 'ok' || c.said?.what === 'slow_down';
function owedWords(c: Connection): string {
    if (waitsAMinute(c)) return 'Sending in about a minute.';
    if (c.owed === 'off') return 'Off here. myrsi.org has not confirmed yet. This server keeps trying. You can also press Remove on your myrsi.org account.';
    return 'myrsi.org has not confirmed yet. This server keeps trying.';
}

/** Alliances with orgs on myrsi.org: whether there may be any, and whether others may ask. */
function Allies({ allies, busy, act, onRetry }: { allies: AllyDesk | null | undefined; busy: Busy; act: Act; onRetry: () => unknown }) {
    const flip = (which: AllyWhich, on: boolean) => { void act(which, 'admin:switch_myrsi', { which, on }, 'Nothing was changed. Try again.'); };
    const paused = allies ? pausedWords(allies) : null;
    return (
        <div className="flex flex-col gap-3 border-t border-line-2 pt-4" data-testid="myrsi-allies">
            <MonoLabel as="h3" size="xs" tone="accent">Alliances</MonoLabel>
            {!allies ? <ReadFailed what="alliances" onRetry={onRetry} />
                : allies.state === 'update' ? <p className="text-[12.5px] leading-[1.5] text-warn">The database needs an update. Run update-16.1.sql in the Supabase SQL Editor.</p> : (
                    <>
                        <Switch label="Alliances with orgs on myrsi.org" hint="Messages, invitations and shared records pass through myrsi.org." checked={allies.state === 'on'} disabled={busy !== null || (allies.state === 'on' && allies.live > 0)} onChange={(on) => flip('allies', on)} />
                        {allies.state === 'on' && allies.live > 0 && <p className="text-[12.5px] text-mute">{allies.live.toLocaleString('en-GB')} active or requested. End them in Alliances first to switch this off.</p>}
                        {allies.state === 'on' && <Switch label="Requests from other orgs" checked={allies.takesRequests} disabled={busy !== null} onChange={(on) => flip('requests', on)} />}
                        {paused !== null && <p className="text-[12.5px] leading-[1.5] text-warn">{paused}</p>}
                        {allies.held > 0 && <p className="text-[12.5px] leading-[1.5] text-warn">{allies.held.toLocaleString('en-GB')} on hold. Resume in Alliances.</p>}
                    </>
                )}
        </div>
    );
}

function Connected({ view, c, preview, busy, act, onRetry }: { view: View; c: Connection; preview: LinkState | null; busy: Busy; act: Act; onRetry: () => unknown }) {
    const fmt = useFormatDate();
    const when = (ms: number) => fmt(new Date(ms).toISOString());
    const [again, setAgain] = useState(false);
    const twice = view.allies?.paused === 'two_copies' || view.allies?.paused === 'unknown';
    const listed = c.switches.orgs || c.switches.directory;
    return (
        <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] leading-[1.5] text-ink-2">
                <Chip size="sm" tone="ok">Connected</Chip>
                <p>{c.account === null ? 'To a myrsi.org account.' : <>Account <strong className="break-words text-ink">{c.account}</strong>.</>} Not yours? Disconnect.</p>
            </div>
            <div className="flex flex-col gap-3">
                {SWITCHES.map((s) => (
                    <Switch
                        key={s.which} label={s.label} hint={s.hint} checked={c.switches[s.which]} disabled={busy !== null}
                        onChange={(on) => { void act(s.which, 'admin:switch_myrsi', { which: s.which, on }, 'Nothing was changed. Try again.'); }}
                    />
                ))}
            </div>
            <Allies allies={view.allies} busy={busy} act={act} onRetry={onRetry} />
            <Sent address={c.address} preview={preview} onRetry={onRetry} />
            <div className={`flex flex-col gap-1.5 ${BODY}`} aria-live="polite">
                {c.owed !== null && <p className={waitsAMinute(c) ? 'text-ink-2' : 'text-warn'}>{owedWords(c)}</p>}
                <p>{c.sentAt === null ? 'Nothing sent yet.' : `Last sent ${when(c.sentAt)}.`}{c.owed === null && c.said?.what === 'ok' && ` Next at ${when(c.nextAt)}.`}</p>
                {c.said !== null && c.said.what !== 'ok' && !(c.owed !== null && c.said.what === 'slow_down') && <p className="text-warn">{SAID_WORDS[c.said.what]}{c.owed === null && ' This server tries again.'}</p>}
                {listed && c.card !== null && <p>{cardWords(c.card, c.reason)}</p>}
            </div>
            <div className="flex flex-wrap gap-2.5">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'send'} disabled={busy !== null} onClick={() => { void act('send', 'admin:send_myrsi', {}, 'Nothing was sent. Try again.'); }}>Send now</ActionButton>
                {!again && !twice && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy !== null} onClick={() => setAgain(true)} data-act="connect-again">Connect again</ActionButton>}
                <Disconnect view={view} busy={busy} act={act} />
            </div>
            {(again || twice) && <CodeForm button="Connect again" busy={busy} act={act} onDone={() => setAgain(false)} />}
        </>
    );
}

function cardWords(card: LinkCardState, reason: LinkRefusedFor | null): string {
    switch (card) {
        case 'none': return 'No card on myrsi.org.';
        case 'waiting': return 'Your card is awaiting review on myrsi.org. The one approved before stays up until then.';
        case 'shown': return 'Your card is shown.';
        case 'refused': return `Your card was not accepted${reason === null ? '' : ` because of ${REFUSED_WORDS[reason]}`}. Change it in Branding, then press Send now.`;
    }
}

const Line = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[140px_minmax(0,1fr)]"><dt className="text-mute">{label}</dt><dd className="min-w-0 break-words text-ink-2">{children}</dd></div>
);

/** What goes out, field by field, as the server that sends it built it. */
function Sent({ address, preview, onRetry }: { address: string; preview: LinkState | null; onRetry: () => unknown }) {
    return (
        <div className="flex flex-col gap-2.5 rounded-[10px] border border-line-2 px-4 py-3.5 text-[12.5px] leading-[1.5]" data-testid="myrsi-sent">
            <MonoLabel as="h3" size="xs" tone="accent">What is sent</MonoLabel>
            {preview === null ? <ReadFailed words="Couldn't load what is sent. Nothing is sent until it can be read." onRetry={onRetry} /> : (
                <dl className="flex flex-col gap-1.5">
                    <Line label="This server">{address}</Line>
                    <Line label="Members">{preview.members === null ? 'Not sent' : preview.members.toLocaleString('en-GB')}</Line>
                    {preview.listing ? <Listing listing={preview.listing} /> : <Line label="Card">{preview.orgs || preview.directory ? 'Not sent. Add a name in Branding.' : 'Not sent'}</Line>}
                </dl>
            )}
            <p className="text-mute">Sent every eight hours, with changes made in Branding.</p>
        </div>
    );
}

function Listing({ listing: l }: { listing: LinkListing }) {
    return (
        <>
            <Line label="Name">{l.name}</Line>
            <Line label="About">{l.description ?? 'None'}</Line>
            <Line label="Focus">{l.focusAreas.join(', ') || 'None'}</Line>
            <Line label="Recruiting">{l.recruitment ?? 'None'}</Line>
            <Line label="RSI org">{l.rsiOrgId ?? 'None'}</Line>
            <Line label="Discord invite">{l.discordInvite ?? 'None'}</Line>
            <Line label="Picture">{l.picture === null ? 'None. Only a logo uploaded here is sent.' : <img src={`data:image/webp;base64,${l.picture}`} alt="Your logo as it is sent" className="size-12 rounded-md object-contain" />}</Line>
        </>
    );
}
