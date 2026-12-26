import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import apiService from '../../../../../services/apiService';
import { moduleOn } from '../../../../../lib/modules';
import type { CredentialAlliance, IntelFeedRow } from '../../../../../lib/intelReads';
import type { SecurityClearance } from '../../../../../types';
import { ActionButton, Banner, CopyValue, Field, MonoLabel, Panel, Select, Switch, TextInput } from '../../../../shared/ui';
import { useIntelTime } from '../../../intel/useIntelTime';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import ConsolePage from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import type { ConsolePageRenderProps } from '../registry/types';
import { allianceWords, feedPullState, fingerprintOf, hostOf, landAlliance, landKeys, type ApiKeyRow, type FeedPullTone } from './feedsKeysModel';

/**
 * Connections › Feeds and keys (the 12-05 deferrals' surface pass). Two cards, each read on its own so one refusal never
 * blanks the page, each a list whose rows say once what the credential is, who it is with and its state.
 *   - Feeds we pull (intel:manage, Intelligence on): the `intel_feeds` subset (no key column). A row: the feed's name,
 *     its alliance (the partner by name) or, for one added by hand, its host, and the scheduled pull's last record. Its
 *     three switches and inbound ceiling (`intel:update_feed`), its key replaced WRITE-ONLY (set or replace, never shown
 *     back, encrypted at rest), Pull now (`intel:sync_feeds`), and Delete at any time (a feed whose intel is on file is
 *     retired, its intel kept; an alliance's feed ends that alliance's sharing both ways, lib/db/intelSources.ts). Add a
 *     feed opens its form; the key goes in a password field emptied once sent.
 *   - Keys we issue (admin:config:api): `api:list_keys` (label, dates and a six-digit fingerprint of the key's hash that tells
 *     two keys apart; no key material, not even a prefix). A key added by hand is revoked here; an alliance's key has no
 *     Revoke (the server refuses it, ALLIANCE_KEY) and says it ends with the alliance. New key shows a minted key ONCE until
 *     Done. Under the list, this org's feed address (the origin a partner pastes; their sync adds /api/intel/feed) and the
 *     outbound ceiling (`admin:get/update_intel_sharing_config`). This card stays while Intelligence is off.
 * A card the viewer may not use is absent; a card whose read failed says so in its place with Try again.
 */

type Read<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T };

const errWords = (err: unknown, fallback: string): string =>
    err instanceof Error && err.message ? err.message.replace(/\s*\(ref: [^)]*\)\s*$/, '') : fallback;

function landFeeds(raw: unknown): IntelFeedRow[] | null {
    const rows = (raw as { intelFeeds?: unknown } | null)?.intelFeeds;
    return Array.isArray(rows) ? rows as IntelFeedRow[] : null;
}

function CeilingSelect({ id, value, levels, onChange, disabled }: { id: string; value: number; levels: readonly SecurityClearance[]; onChange: (n: number) => void; disabled?: boolean }) {
    const known = levels.some((l) => l.level === value);
    return (
        <Select id={id} value={String(value)} onChange={(e) => onChange(Number(e.target.value))} disabled={disabled}>
            {!known && <option value={String(value)}>{`Level ${value}`}</option>}
            {[...levels].sort((a, b) => a.level - b.level).map((l) => <option key={l.id} value={String(l.level)}>{l.name}</option>)}
        </Select>
    );
}

function Unreadable({ what, onRetry, testId }: { what: string; onRetry: () => void; testId: string }) {
    return (
        <div className="px-6 py-4">
            <Banner tone="warn" title={`Couldn’t read ${what}.`} data-testid={testId} action={<ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>} />
        </div>
    );
}

/** The provenance chip, the alliance a key was minted for or a feed is fed by (the partner by name). */
function AllianceChip({ alliance, testId }: { alliance: CredentialAlliance; testId: string }) {
    return (
        <span data-testid={testId} className="rounded-full border border-line px-2 py-[1px] text-[11px] font-medium text-accent">
            {allianceWords(alliance)}
        </span>
    );
}

/** A card's head: its title in the accent, its acts on the right. */
function CardHead({ title, children }: { title: string; children?: React.ReactNode }) {
    return (
        <div className="flex flex-wrap items-center gap-3">
            <MonoLabel as="h2" size="md" tone="accent">{title}</MonoLabel>
            {children != null && <span className="ml-auto flex flex-wrap gap-2">{children}</span>}
        </div>
    );
}

const PULL_TONE: Readonly<Record<FeedPullTone, string>> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', mute: 'text-mute' };
const ROW_NOTE = 'px-6 py-4 text-[12.5px] text-mute';

/* ── Feeds we pull ─────────────────────────────────────────────────────────────────────────────────────────────── */

function FeedRow({ feed, levels, onChanged, onDeleted }: { feed: IntelFeedRow; levels: readonly SecurityClearance[]; onChanged: () => void; onDeleted: (feed: IntelFeedRow) => void }) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const { rel } = useIntelTime();
    const feedAlliance = landAlliance(feed.alliance);
    const state = feedPullState(feed, rel);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [replacing, setReplacing] = useState(false);
    const [key, setKey] = useState('');

    const change = async (updates: Record<string, unknown>) => {
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('intel:update_feed', { feedId: feed.id, updates });
            onChanged();
            return true;
        } catch (err) {
            setRefusal(errWords(err, 'The feed was not changed. Try again.'));
            return false;
        } finally {
            setBusy(false);
        }
    };
    const replaceKey = async (e: React.FormEvent) => {
        e.preventDefault();
        if (key.trim() === '' || busy) return;
        const sent = key;
        setKey('');
        if (await change({ apiKey: sent })) {
            setReplacing(false);
            addToast('Key replaced', null, '', { variant: 'success', description: `${feed.label} is read with the new key from its next pull.` });
        }
    };
    const remove = async () => {
        // An alliance's feed goes with its sharing (both keys, both feeds, both agreements withdrawn): the partner stops reading ours too.
        const message = feedAlliance
            ? `Sharing with ${feedAlliance.partnerName ?? 'this partner'} is withdrawn both ways, and each side signs again to resume it. The intelligence it brought in stays on file.`
            : 'Nothing more is pulled from it. The intelligence it brought in stays on file.';
        const ok = await confirm({ title: `Delete ${feed.label}?`, message, confirmText: 'Delete feed', variant: 'danger' });
        if (!ok) return;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('intel:delete_feed', { feedId: feed.id });
            onDeleted(feed);
        } catch (err) {
            setRefusal(errWords(err, 'The feed was not deleted. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="flex flex-col gap-3 px-6 py-4" data-testid="feed-row" data-feed={feed.id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="text-[13.5px] font-semibold text-ink">{feed.label}</span>
                {feedAlliance
                    ? <AllianceChip alliance={feedAlliance} testId="feed-alliance" />
                    : <span className="min-w-0 break-all font-mono text-[11px] text-mute" data-testid="feed-host">{hostOf(feed.url)}</span>}
                <span className={`text-[12px] ${PULL_TONE[state.tone]}`} data-testid="feed-state" data-tone={state.tone}>{state.word}</span>
                {!replacing && (
                    <span className="ml-auto flex gap-2">
                        <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => setReplacing(true)}>Replace key</ActionButton>
                        <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => { void remove(); }} disabled={busy}>Delete feed</ActionButton>
                    </span>
                )}
            </div>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                    <Switch label="Reports" checked={feed.syncReports} disabled={busy} onChange={(v) => { void change({ syncReports: v }); }} />
                    <Switch label="Advisories" checked={feed.syncWarrants} disabled={busy} onChange={(v) => { void change({ syncWarrants: v }); }} />
                    <Switch label="Bulletins" checked={feed.syncBulletins} disabled={busy} onChange={(v) => { void change({ syncBulletins: v }); }} />
                </div>
                <Field label="Takes in up to" id={`feed-ceiling-${feed.id}`} className="w-[220px] max-w-full">
                    <CeilingSelect id={`feed-ceiling-${feed.id}`} value={feed.inboundMaxClearance} levels={levels} disabled={busy} onChange={(n) => { void change({ inboundMaxClearance: n }); }} />
                </Field>
            </div>
            {replacing && (
                <form onSubmit={replaceKey} aria-label={`Replace the key for ${feed.label}`} className="flex flex-wrap items-end gap-3">
                    <Field label="New partner key" id={`feed-key-${feed.id}`} className="min-w-[220px] flex-1 max-w-[460px]">
                        <TextInput type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
                    </Field>
                    <ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={busy} disabled={key.trim() === ''}>Save key</ActionButton>
                    <ActionButton type="button" size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => { setKey(''); setReplacing(false); }}>Cancel</ActionButton>
                </form>
            )}
            {refusal && <p role="alert" className="text-[12px] text-risk">{refusal}</p>}
        </li>
    );
}

function AddFeedForm({ onAdded, onClose }: { onAdded: () => void; onClose: () => void }) {
    const { rpcAction } = useData();
    const [label, setLabel] = useState('');
    const [url, setUrl] = useState('');
    const [key, setKey] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const ready = label.trim() !== '' && url.trim() !== '' && key.trim() !== '';
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        setRefusal(null);
        const sent = key.trim();
        setKey('');
        try {
            await rpcAction('intel:add_feed', { label: label.trim(), url: url.trim(), apiKey: sent });
            setLabel('');
            setUrl('');
            onAdded();
            onClose();
        } catch (err) {
            setRefusal(errWords(err, 'The feed was not added. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <form onSubmit={submit} aria-label="Add a partner feed" className="flex flex-col gap-3 border-t border-line-2 px-6 py-4" data-testid="feed-add">
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name" id="feed-add-label"><TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} /></Field>
                <Field label="Feed address" id="feed-add-url"><TextInput type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
            </div>
            <Field label="Their key" id="feed-add-key" className="max-w-[460px]">
                <TextInput type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
            </Field>
            <div className="flex gap-2">
                <ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={busy} disabled={!ready}>Add feed</ActionButton>
                <ActionButton type="button" size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => { setKey(''); onClose(); }}>Cancel</ActionButton>
            </div>
            {refusal && <p role="alert" className="text-[12px] text-risk">{refusal}</p>}
        </form>
    );
}

type SyncResult = { totalReports?: number; totalWarrants?: number; totalBulletins?: number; feedResults?: Array<{ label?: string; status?: string; message?: string }> };

function FeedsCard({ levels, onAllianceFeedDeleted }: { levels: readonly SecurityClearance[]; onAllianceFeedDeleted: () => void }) {
    const { rpcAction } = useData();
    const [read, setRead] = useState<Read<IntelFeedRow[]>>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    const [syncing, setSyncing] = useState(false);
    const [adding, setAdding] = useState(false);
    const [synced, setSynced] = useState<{ line: string; problems: string[] } | null>(null);
    const reread = useCallback(() => setNonce((n) => n + 1), []);
    useEffect(() => {
        let live = true;
        apiService.getStateSubset('intel_feeds')
            .then((raw: unknown) => {
                const rows = landFeeds(raw);
                if (!rows) throw new Error('not the feeds');
                if (live) setRead({ status: 'ready', data: rows });
            })
            .catch(() => { if (live) setRead({ status: 'error' }); });
        return () => { live = false; };
    }, [nonce]);

    const deleted = useCallback((feed: IntelFeedRow) => {
        reread();
        // The pair's keys went with an alliance's feed: the keys card reads again.
        if (landAlliance(feed.alliance)) onAllianceFeedDeleted();
    }, [reread, onAllianceFeedDeleted]);

    const sync = async () => {
        setSyncing(true);
        setSynced(null);
        try {
            const r = (await rpcAction('intel:sync_feeds', { force: true })) as SyncResult;
            const problems = (r.feedResults ?? []).filter((f) => f.status === 'error' || f.status === 'warning').map((f) => `${f.label ?? 'A feed'}: ${f.message ?? 'did not answer.'}`);
            setSynced({ line: `Pulled ${r.totalReports ?? 0} reports, ${r.totalWarrants ?? 0} advisories and ${r.totalBulletins ?? 0} bulletins.`, problems });
            reread();
        } catch (err) {
            setSynced({ line: errWords(err, 'The feeds were not pulled. Try again.'), problems: [] });
        } finally {
            setSyncing(false);
        }
    };

    const head = (
        <CardHead title="Feeds we pull">
            {read.status === 'ready' && read.data.length > 0 && (
                <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" loading={syncing} onClick={() => { void sync(); }} icon={<i className="fa-solid fa-rotate text-[11px]" aria-hidden="true" />}>Pull now</ActionButton>
            )}
            {read.status !== 'loading' && !adding && (
                <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => setAdding(true)} icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />}>Add a feed</ActionButton>
            )}
        </CardHead>
    );

    return (
        <Panel as="section" aria-label="Feeds we pull" padding="none" header={head} data-testid="feeds-half">
            {read.status === 'loading' && <ConsoleSkeleton rows={3} label="Reading the feeds" delay={SKELETON_DELAY_MS} className="px-6 py-4" />}
            {read.status === 'error' && <Unreadable what="the feeds" onRetry={reread} testId="feeds-unreadable" />}
            {read.status === 'ready' && read.data.length === 0 && !adding && <p className={ROW_NOTE} data-testid="feeds-none">No feeds yet.</p>}
            {read.status === 'ready' && read.data.length > 0 && (
                <ul className="divide-y divide-line-2">{read.data.map((f) => <FeedRow key={f.id} feed={f} levels={levels} onChanged={reread} onDeleted={deleted} />)}</ul>
            )}
            {synced && (
                <div role="status" className="border-t border-line-2 px-6 py-3 text-[12.5px] text-ink-2" data-testid="feeds-synced">
                    <p>{synced.line}</p>
                    {synced.problems.map((p) => <p key={p} className="text-warn">{p}</p>)}
                </div>
            )}
            {adding && <AddFeedForm onAdded={reread} onClose={() => setAdding(false)} />}
        </Panel>
    );
}

/* ── Keys we issue, the feed address and the outbound ceiling ──────────────────────────────────────────────────── */

/** The address a partner reads this org's feed at: this org's own origin (the partner's sync adds /api/intel/feed). */
const feedAddress = (): string => (typeof window === 'undefined' ? '' : window.location.origin);

function KeyRow({ k, onRevoke }: { k: ApiKeyRow; onRevoke: (k: ApiKeyRow) => void }) {
    const { rel, when } = useIntelTime();
    const dates = [k.createdAt ? `Made ${when(k.createdAt)}` : null, k.lastUsedAt ? `Last used ${rel(k.lastUsedAt)}` : 'Never used'].filter(Boolean).join(' · ');
    return (
        <li data-testid="key-row" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-6 py-3.5">
            <span className="text-[13.5px] font-semibold text-ink">{k.label}</span>
            {k.alliance && <AllianceChip alliance={k.alliance} testId="key-alliance" />}
            <span className="text-[12px] text-mute">
                {k.fingerprint && <><span className="font-mono text-ink-2" data-testid="key-fingerprint">{`Key ${k.fingerprint}`}</span>{' · '}</>}
                {dates}
            </span>
            {/* An alliance's key ends with its alliance (the server refuses a revoke here, ALLIANCE_KEY): no Revoke to press. */}
            {k.alliance
                ? <span className="ml-auto text-[12px] text-mute" data-testid="key-ends">Ends with the alliance</span>
                : <ActionButton size="sm" variant="ghost" className="ml-auto max-md:min-h-11" onClick={() => onRevoke(k)}>Revoke</ActionButton>}
        </li>
    );
}

function KeysCard({ levels, outerNonce }: { levels: readonly SecurityClearance[]; outerNonce: number }) {
    const { rpcAction } = useData();
    const address = feedAddress();
    const { confirm } = useNotification();
    const [keys, setKeys] = useState<Read<ApiKeyRow[]>>({ status: 'loading' });
    const [ceiling, setCeiling] = useState<Read<number>>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    const [making, setMaking] = useState(false);
    const [label, setLabel] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [minted, setMinted] = useState<{ label: string; key: string; fingerprint: string | null } | null>(null);
    const reread = useCallback(() => setNonce((n) => n + 1), []);

    useEffect(() => {
        let live = true;
        rpcAction('api:list_keys', {})
            .then((raw: unknown) => {
                const rows = landKeys(raw);
                if (!rows) throw new Error('not the keys');
                if (live) setKeys({ status: 'ready', data: rows });
            })
            .catch(() => { if (live) setKeys({ status: 'error' }); });
        rpcAction('admin:get_intel_sharing_config', {})
            .then((raw: unknown) => {
                const n = (raw as { maxShareableClearance?: unknown } | null)?.maxShareableClearance;
                if (live) setCeiling({ status: 'ready', data: typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0 });
            })
            .catch(() => { if (live) setCeiling({ status: 'error' }); });
        return () => { live = false; };
    }, [nonce, outerNonce, rpcAction]);

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        if (label.trim() === '' || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            const r = (await rpcAction('api:create_key', { label: label.trim() })) as { label?: unknown; rawKey?: unknown; fingerprint?: unknown };
            if (typeof r?.rawKey !== 'string') throw new Error('The key was not created. Try again.');
            setMinted({ label: typeof r.label === 'string' ? r.label : label.trim(), key: r.rawKey, fingerprint: fingerprintOf(r.fingerprint) });
            setLabel('');
            setMaking(false);
            reread();
        } catch (err) {
            setRefusal(errWords(err, 'The key was not created. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    const revoke = async (k: ApiKeyRow) => {
        // Twin labels are told apart by the fingerprint the row draws, so the dialog names it too.
        const which = k.fingerprint ? `Key ${k.fingerprint}. ` : '';
        const ok = await confirm({ title: `Revoke ${k.label}?`, message: `${which}Whoever reads your feed with it is refused from now on. This cannot be undone.`, confirmText: 'Revoke key', variant: 'danger' });
        if (!ok) return;
        setRefusal(null);
        try {
            await rpcAction('api:delete_key', { keyId: k.id });
            reread();
        } catch (err) {
            setRefusal(errWords(err, 'The key was not revoked. Try again.'));
        }
    };
    const saveCeiling = async (n: number) => {
        setRefusal(null);
        try {
            await rpcAction('admin:update_intel_sharing_config', { config: { maxShareableClearance: n } });
            setCeiling({ status: 'ready', data: n });
        } catch (err) {
            setRefusal(errWords(err, 'The ceiling was not changed. Try again.'));
        }
    };

    const head = (
        <CardHead title="Keys we issue">
            {!making && (
                <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => setMaking(true)} icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />}>New key</ActionButton>
            )}
        </CardHead>
    );

    return (
        <Panel as="section" aria-label="Keys we issue" padding="none" header={head} data-testid="keys-half">
            {minted && (
                <div className="flex flex-col gap-2 border-b border-line-2 bg-accent/5 px-6 py-4" data-testid="key-minted">
                    <div data-capture="secret"><CopyValue label="New key" value={minted.key} tone="accent" /></div>
                    {minted.fingerprint && <span className="font-mono text-[11px] text-ink-2" data-testid="minted-fingerprint">{`Key ${minted.fingerprint}`}</span>}
                    <p className="text-[12px] text-ink-2">{`Copy the key for ${minted.label} now and send it to them with your feed address. Once you close this, it cannot be shown again.`}</p>
                    <div><ActionButton size="sm" onClick={() => setMinted(null)}>Done</ActionButton></div>
                </div>
            )}
            {keys.status === 'loading' && <ConsoleSkeleton rows={3} label="Reading the keys" delay={SKELETON_DELAY_MS} className="px-6 py-4" />}
            {keys.status === 'error' && <Unreadable what="the keys" onRetry={reread} testId="keys-unreadable" />}
            {keys.status === 'ready' && keys.data.length === 0 && <p className={ROW_NOTE} data-testid="keys-none">No keys issued.</p>}
            {keys.status === 'ready' && keys.data.length > 0 && (
                <ul className="divide-y divide-line-2">{keys.data.map((k) => <KeyRow key={k.id} k={k} onRevoke={(x) => { void revoke(x); }} />)}</ul>
            )}
            {making && (
                <form onSubmit={create} aria-label="Make a key" className="flex flex-wrap items-end gap-3 border-t border-line-2 px-6 py-4">
                    <Field label="Who is it for?" id="key-label" className="min-w-[220px] flex-1 max-w-[360px]">
                        <TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="The partner’s name" />
                    </Field>
                    <ActionButton type="submit" size="sm" loading={busy} disabled={label.trim() === ''} className="max-md:min-h-11">Make key</ActionButton>
                    <ActionButton type="button" size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => { setLabel(''); setMaking(false); }}>Cancel</ActionButton>
                </form>
            )}
            <div className="grid items-end gap-4 border-t border-line-2 px-6 py-4 sm:grid-cols-2">
                {address !== '' && (
                    <div data-testid="feed-address"><CopyValue label="Your feed address" value={address} className="rounded-[10px]" /></div>
                )}
                {ceiling.status === 'loading' && <ConsoleSkeleton rows={2} label="Reading the sharing ceiling" delay={SKELETON_DELAY_MS} />}
                {ceiling.status === 'error' && (
                    <Banner tone="warn" title="Couldn’t read the sharing ceiling." data-testid="ceiling-unreadable" action={<ActionButton variant="link" size="sm" onClick={reread}>Try again</ActionButton>} />
                )}
                {ceiling.status === 'ready' && (
                    <Field label="Highest level partners may read" id="share-ceiling" hint="Nothing marked above it leaves this org, whichever key reads.">
                        <CeilingSelect id="share-ceiling" value={ceiling.data} levels={levels} onChange={(n) => { void saveCeiling(n); }} />
                    </Field>
                )}
            </div>
            {refusal && <p role="alert" className="px-6 pb-4 text-[12px] text-risk">{refusal}</p>}
        </Panel>
    );
}

export default function FeedsKeysPage({ page }: ConsolePageRenderProps) {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { securityClearances } = useMembers();
    const intelOn = moduleOn(orgMeta?.features, 'intel');
    const feeds = hasPermission('intel:manage');
    const keys = hasPermission('admin:config:api');
    const levels = securityClearances ?? [];
    const [keysNonce, setKeysNonce] = useState(0);
    const allianceFeedDeleted = useCallback(() => setKeysNonce((n) => n + 1), []);
    return (
        <ConsolePage page={page} width="narrow" explainer="The feeds this org pulls, and the keys partners read ours with. No key is ever shown back.">
            <div className="flex flex-col gap-5" data-testid="feeds-keys-page">
                {feeds && intelOn && <FeedsCard levels={levels} onAllianceFeedDeleted={allianceFeedDeleted} />}
                {feeds && !intelOn && (
                    <p className="text-[12.5px] text-mute" data-testid="feeds-off">Feeds are part of Intelligence, which is off. They come back with it.</p>
                )}
                {keys && <KeysCard levels={levels} outerNonce={keysNonce} />}
            </div>
        </ConsolePage>
    );
}
