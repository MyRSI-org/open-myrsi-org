import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useNotification } from '../../contexts/NotificationContext';
import { ActionButton, Field, MonoLabel, Panel, refusalWords, TextInput } from '../shared/ui';

interface Site { closed: boolean; message: string; since: string | null }
interface Account { accountId: number; name: string; stored: number; booked: number; seenAt: string }
type Call = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

/** Close the site, sign everyone out, and put a balance right that no longer matches its ledger. For the Admin role. */
export default function Upkeep() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:roles') ? <Cards /> : null;
}

function Cards() {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const call = useCallback<Call>((action, payload) => callRef.current(action, payload) as Promise<unknown>, []);
    const [site, setSite] = useState<Site | null>(null);
    useEffect(() => {
        let live = true;
        // Anyone but the Admin role is refused here, and nothing below is drawn for them.
        void call('admin:site_state', {}).then((s) => { if (live && s) setSite(s as Site); }, () => undefined);
        return () => { live = false; };
    }, [call]);
    if (site === null) return null;
    return (
        <>
            <SiteCard site={site} onSite={setSite} call={call} />
            <BalanceCard call={call} />
        </>
    );
}

const HEAD = 'flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2';
const Said = ({ said }: { said: { ok: boolean; words: string } | null }) => said && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'text-[12.5px] text-ok' : 'text-[12.5px] text-risk'}>{said.words}</p>;

function SiteCard({ site, onSite, call }: { site: Site; onSite: (s: Site) => void; call: Call }) {
    const { confirm } = useNotification();
    const fmt = useFormatDate();
    const [message, setMessage] = useState(site.message);
    const [busy, setBusy] = useState<'site' | 'out' | null>(null);
    const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
    const act = async (which: 'site' | 'out', run: () => Promise<void>, failed: string) => {
        setBusy(which);
        setSaid(null);
        try { await run(); } catch (e) { setSaid({ ok: false, words: refusalWords(e, failed) }); } finally { setBusy(null); }
    };
    const close = async () => {
        if (!site.closed && !(await confirm({ title: 'Close the site', message: 'Everyone but the Admin role sees your message instead of the site until you open it again.', confirmText: 'Close the site', variant: 'danger' }))) return;
        await act('site', async () => { onSite(await call('admin:close_site', { message }) as Site); }, 'The site was not closed. Try again.');
    };
    const signOut = async () => {
        if (!(await confirm({ title: 'Sign everyone out', message: 'Everyone has to sign in again, you too.', confirmText: 'Sign everyone out', variant: 'danger' }))) return;
        await act('out', async () => { await call('admin:sign_everyone_out', {}); setSaid({ ok: true, words: 'Everyone is signed out.' }); }, 'Nobody was signed out. Try again.');
    };
    return (
        <section aria-label="Maintenance" className="flex flex-col gap-3" data-testid="site-state">
            <MonoLabel as="h2" size="xs" tone="accent" className={HEAD}>Maintenance</MonoLabel>
            <Panel padding="md" tone={site.closed ? 'warn' : 'default'}><div className="flex flex-col gap-4">
                <p className="text-[13px] leading-[1.5] text-ink-2">{site.closed ? `The site is closed${site.since === null ? '' : ` since ${fmt(site.since)}`}. Only the Admin role gets in.` : 'The site is open.'}</p>
                <Field label="Message" hint="Shown on the page everyone else sees. It may stay empty.">
                    <TextInput value={message} maxLength={400} onChange={(e) => { setMessage(e.target.value); }} />
                </Field>
                <Said said={said} />
                <div className="flex flex-wrap gap-2.5">
                    {site.closed && <ActionButton size="sm" className="max-md:min-h-11" loading={busy === 'site'} disabled={busy !== null} onClick={() => { void act('site', async () => { onSite(await call('admin:open_site', {}) as Site); }, 'The site was not opened. Try again.'); }}>Open the site</ActionButton>}
                    {(!site.closed || message.trim() !== site.message) && <ActionButton variant={site.closed ? 'ghost' : 'danger'} size="sm" className="max-md:min-h-11" loading={busy === 'site'} disabled={busy !== null} onClick={() => { void close(); }}>{site.closed ? 'Save the message' : 'Close the site'}</ActionButton>}
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'out'} disabled={busy !== null} onClick={() => { void signOut(); }}>Sign everyone out</ActionButton>
                </div>
            </div></Panel>
        </section>
    );
}

const money = (n: number) => n.toLocaleString('en-GB');
function BalanceCard({ call }: { call: Call }) {
    const [read, setRead] = useState<{ accounts: Account[]; total: number } | null>(null);
    const [unread, setUnread] = useState(false);
    const [busy, setBusy] = useState<number | null>(null);
    const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
    const load = useCallback(() => call('admin:drifted_accounts', {}).then((r) => { setRead(r as { accounts: Account[]; total: number }); setUnread(false); }, () => { setUnread(true); }), [call]);
    useEffect(() => { void load(); }, [load]);
    const repair = async (a: Account) => {
        setBusy(a.accountId);
        setSaid(null);
        try {
            await call('admin:repair_balance', { accountId: a.accountId, stored: a.stored, booked: a.booked });
            setSaid({ ok: true, words: `${a.name} now matches its ledger.` });
        } catch (e) {
            setSaid({ ok: false, words: refusalWords(e, 'The balance was not changed. Try again.') });
        } finally {
            setBusy(null);
            await load();
        }
    };
    return (
        <section aria-label="Treasury check" className="flex flex-col gap-3" data-testid="treasury-check">
            <MonoLabel as="h2" size="xs" tone="accent" className={HEAD}>Treasury check</MonoLabel>
            <Panel padding="md"><div className="flex flex-col gap-3">
                {read === null ? <p className="text-[12.5px] text-mute">{unread ? 'The check could not be read. Reload the page to try again.' : 'Loading'}</p>
                    : read.total === 0 ? <p className="text-[13px] leading-[1.5] text-ink-2">Every balance matches its ledger, as of the last nightly check.</p> : (
                        <>
                            <p className="text-[13px] leading-[1.5] text-ink-2">{read.total === 1 ? 'One balance does not match its ledger.' : `${read.total} balances do not match their ledgers.`} Putting one right changes the balance only, never the ledger.</p>
                            <ul className="flex flex-col">
                                {read.accounts.map((a) => (
                                    <li key={a.accountId} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line-2 py-2.5 last:border-b-0">
                                        <span className="min-w-[130px] flex-1 text-[13.5px] font-semibold text-ink">{a.name}</span>
                                        <span className="text-[12.5px] tabular-nums text-ink-2">{`Shows ${money(a.stored)}, ledger ${money(a.booked)}`}</span>
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === a.accountId} disabled={busy !== null} onClick={() => { void repair(a); }}>Use the ledger</ActionButton>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                <Said said={said} />
            </div></Panel>
        </section>
    );
}
