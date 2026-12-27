import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useNotification } from '../../contexts/NotificationContext';
import { holdTab } from '../../lib/heldTab';
import type { ImportedOrg, ImportState } from '../../lib/orgImport/state';
import { ActionButton, Banner, Field, MonoLabel, Panel, ReadFailed, SkeletonRows, TextArea, refusalWords } from '../shared/ui';
import { onUpload, sendFile, stopUpload, uploadNow, type Call, type Sending } from './importOrgSend';
import ImportOrgReview, { Counts, Losses, OrgFacts, Part, type Press } from './ImportOrgReview';
import ImportOrgRunning from './ImportOrgRunning';

const HEAD = 'flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2';
const BODY = 'text-[12.5px] leading-[1.55] text-mute';
const LOOK_MS = 2_000;
/** 100 MB of records, and the 25 MB of pictures an org has at myrsi.org at most, as they stand in a file. */
const LARGEST = 160_000_000;
/** What the database needs for a file at its height, the waiting records and the org's own together: measured with proof/import/large.mjs. */
const ROOM = 2.2;
const FREE_PLAN = 500_000_000;
/** How long the finished import says what to do with the file and the old org. */
const REMIND_MS = 30 * 86_400_000;

const size = (bytes: number): string => `${(bytes / 1e6).toLocaleString('en-GB', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;

/** An org's export from myrsi.org into a new server. For the Admin role alone: the server says who that is. */
export default function ImportOrg() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:roles') ? <Card /> : null;
}

function Card() {
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const call = useCallback<Call>((action, payload) => callRef.current(action, payload) as Promise<unknown>, []);
    const [state, setState] = useState<ImportState | null>(null);
    /** The upload count this state was read after. */
    const [readAt, setReadAt] = useState<number | null>(null);
    const [pressed, setPressed] = useState<(Press & { digest: string }) | null>(null);
    const [unread, setUnread] = useState(false);
    const [refused, setRefused] = useState(false);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
    const [wrong, setWrong] = useState<string | null>(null);
    const upload = useSyncExternalStore(onUpload, uploadNow);
    const sending = upload.now;

    const look = useCallback(async () => {
        const at = uploadNow().ended;
        try {
            let s = await call('admin:import_state', {}) as ImportState;
            // The text is asked for where it is shown
            if (!s.there && s.ready && s.used === null && s.imported === null) s = await call('admin:import_state', { text: true }) as ImportState;
            setState(s);
            setReadAt(at);
            setUnread(false);
        } catch (e) {
            if ((e as { status?: number }).status === 403) setRefused(true); else setUnread(true);
        }
    }, [call]);
    // At first, and whenever an upload has ended
    const { ended } = upload;
    useEffect(() => { void Promise.resolve().then(look); }, [ended, look]);
    const checking = state?.busy === 'checking';
    useEffect(() => {
        if (!checking) return;
        const timer = setInterval(() => { void look(); }, LOOK_MS);
        return () => clearInterval(timer);
    }, [checking, look]);

    const act = async (action: string, payload: Record<string, unknown>, failed: string, done?: (s: ImportState) => string | null) => {
        setBusy(true);
        setSaid(null);
        setWrong(null);
        try {
            const s = await call(action, payload) as ImportState;
            const words = done?.(s) ?? null;
            if (words !== null) setSaid({ ok: true, words });
            // An answer without the text to paste leaves the card without its first step
            if (!s.there) await look(); else setState(s);
        } catch (e) {
            const words = refusalWords(e, failed);
            if ((e as { code?: string }).code === 'IMPORT_ADDRESS') setWrong(words);
            else { setSaid({ ok: false, words }); await look(); }
        } finally {
            setBusy(false);
        }
    };
    const ran = async () => {
        setBusy(true);
        setSaid(null);
        try {
            const s = await call('admin:import_state', { wait: true }) as ImportState;
            if (s.there) setState(s); else setSaid({ ok: false, words: 'Not found in the database. Run the query, then try again.' });
        } catch (e) {
            setSaid({ ok: false, words: refusalWords(e, 'No answer from the server. Try again.') });
        } finally {
            setBusy(false);
        }
    };
    const choose = async (file: File) => {
        setSaid(null);
        if (file.size > LARGEST) { setSaid({ ok: false, words: `This file is ${size(file.size)}. The limit is 100 MB of records, not counting pictures.` }); return; }
        const has = state?.databaseBytes ?? 0, needs = has + file.size * ROOM;
        if (has > 0 && needs > FREE_PLAN && !(await confirm({ title: 'Database size', message: `The import needs up to ${size(needs)} in total. The database is at ${size(has)} now. Supabase's free plan is limited to 500 MB.`, confirmText: 'Upload', variant: 'warning' }))) return;
        void sendFile(file, call);
    };
    const again = async () => {
        if (!(await confirm({ title: 'Start over?', message: 'Removes the uploaded file from this server.', confirmText: 'Start over', variant: 'danger' }))) return;
        stopUpload();
        await act('admin:import_start_over', {}, 'File not removed. Try again.');
    };
    const close = async () => {
        if (!(await confirm({ title: 'Close the import?', message: 'Removes the uploaded file and the import functions from the database.', confirmText: 'Close import', variant: 'danger' }))) return;
        stopUpload();
        await act('admin:import_close', {}, 'Import not closed. Try again.', () => 'Import closed.');
    };
    const run = async (p: Press) => {
        const file = state?.file;
        if (!file?.checked) return;
        const all = file.checked.holders.length, n = p.ticks.length;
        const roles = all === 0 ? '' : ` ${n === 0 ? 'No one else keeps' : n === 1 ? '1 other person keeps' : `${n} other people keep`} a sensitive role.`;
        if (!(await confirm({ title: `Import ${file.org.name}?`, message: `The site closes during the import and everyone has to sign in again. You become Admin.${roles} This can't be undone.`, confirmText: 'Import', variant: 'danger' }))) return;
        setPressed({ ...p, digest: file.checked.digest });
        // The site may be closed before the answer is here
        const letGo = holdTab();
        await act('admin:import_run', { digest: file.checked.digest, address: p.address, ticks: p.ticks, ...(p.notMe ? { notMe: true } : {}) }, 'No answer from the server. Try again.');
        setTimeout(letGo, LOOK_MS);
    };

    if (refused) return null;
    const over = (s: ImportState) => { setState(s); if (!s.there) void look(); };
    const stage = (): { key: string; title: string; body: React.ReactNode; open?: boolean } => {
        if (sending !== null) return { key: sending.is === 'checking' ? 'checking' : 'sending', title: sending.is === 'checking' ? 'Check' : 'Upload', body: <Upload s={sending} /> };
        if (state === null || readAt !== ended) return { key: 'loading', title: 'Import', body: unread ? <ReadFailed what="the import" onRetry={look} /> : <SkeletonRows rows={2} label="Loading import" /> };
        if (state.busy === 'checking') return { key: 'checking', title: 'Check', body: <p role="status" className="text-[13px] text-ink-2">Checking the file</p> };
        if (state.busy !== null) return { key: 'running', title: 'Import', body: <ImportOrgRunning step={state.busy} call={call} onOver={over} /> };
        if (state.imported !== null) return { key: 'imported', title: state.imported.name, body: <Imported org={state.imported} /> };
        const trouble = upload.failed ?? state.failed?.words ?? null;
        const failed = trouble !== null && <Banner tone="risk" variant="boxed" title={upload.failed !== null ? 'Upload failed' : 'Not imported'}>{trouble}</Banner>;
        if (!state.there) return { key: 'paste', title: 'Database access', body: <>{failed}<Paste text={state.text ?? ''} busy={busy} onRan={() => { void ran(); }} /></> };
        const file = state.file;
        const startOver = <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void again(); }}>Start over</ActionButton>;
        if (state.used !== null) return { key: 'used', title: file?.org.name ?? 'Server in use', open: true, body: <>{trouble !== state.used && failed}<p className={BODY}>{state.used}</p><div className="flex flex-wrap gap-2.5"><ActionButton size="sm" className="max-md:min-h-11" loading={busy} onClick={() => { if (file?.whole) void act('admin:import_check', {}, 'Check not started. Try again.'); else void look(); }}>Check again</ActionButton>{file !== null && startOver}</div></> };
        if (file === null) return { key: 'choose', title: 'Export file', open: true, body: <>{failed}<p className={BODY}>Export files from manage.myrsi.org, up to 90 days old. Update game data first: ships missing from it are left out.</p><div><Choose busy={busy} onFile={(f) => { void choose(f); }} /></div></> };
        if (!file.whole) return { key: 'part', title: file.org.name, open: true, body: <>{failed}<OrgFacts org={file.org} /><p className="text-[13px] text-ink-2">Upload incomplete. Choose the same file again.</p><div className="flex flex-wrap gap-2.5"><Choose busy={busy} onFile={(f) => { void choose(f); }} />{startOver}</div></> };
        if (file.checked === null) return { key: 'unchecked', title: file.org.name, open: true, body: <>{failed}<OrgFacts org={file.org} /><div className="flex flex-wrap gap-2.5"><ActionButton size="sm" className="max-md:min-h-11" loading={busy} onClick={() => { void act('admin:import_check', {}, 'Check not started. Try again.'); }}>Check</ActionButton>{startOver}</div></> };
        return { key: 'review', title: file.org.name, open: true, body: <>{failed}<ImportOrgReview key={file.checked.digest} file={file} checked={file.checked} busy={busy} wrong={wrong} before={pressed?.digest === file.checked.digest ? pressed : null} onPress={(p) => { void run(p); }} /><div className="flex flex-wrap gap-2.5 border-t border-line-2 pt-4"><ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void act('admin:import_check', {}, 'Check not started. Try again.'); }}>Check again</ActionButton>{startOver}</div></> };
    };
    const heading = <MonoLabel as="h2" size="xs" tone="accent" className={HEAD}>Org import</MonoLabel>;
    // Nothing to do here on a server in use, unless the way in is open: one line for whoever looks for it
    const never = state === null || state.busy !== null || state.imported !== null || (state.there && state.used !== null) ? null
        : state.used !== null ? `${state.used} To start clean, use a new Supabase project.` : !state.ready ? 'This release cannot import an org. Update the server first.' : null;
    if (never !== null) return <section aria-label="Org import" className="flex flex-col gap-3" data-testid="import-org">{heading}<p className={BODY}>{never}</p></section>;
    const now = stage();
    return (
        <section aria-label="Org import" className="flex flex-col gap-3" data-testid="import-org">
            {heading}
            <Panel padding="md"><div className="flex flex-col gap-4">
                <Title stage={now.key}>{now.title}</Title>
                {now.body}
                {said !== null && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'text-[12.5px] leading-[1.5] text-ok' : 'text-[12.5px] leading-[1.5] text-risk'}>{said.words}</p>}
                {now.open && <Open until={state?.closesAt ?? null} busy={busy} onClose={() => { void close(); }} />}
            </div></Panel>
        </section>
    );
}

/** The step's name. When a step takes the place of the one somebody was in, the keyboard goes on from here. */
function Title({ stage, children }: { stage: string; children: string }) {
    const ref = useRef<HTMLHeadingElement>(null);
    const wasRef = useRef(stage);
    useEffect(() => {
        if (wasRef.current === stage) return;
        const first = wasRef.current === 'loading';
        wasRef.current = stage;
        if (!first && (document.activeElement === null || document.activeElement === document.body)) ref.current?.focus({ preventScroll: true });
    }, [stage]);
    return <h3 ref={ref} tabIndex={-1} className="min-w-0 break-words text-[15px] font-semibold text-ink outline-hidden">{children}</h3>;
}

function Open({ until, busy, onClose }: { until: string | null; busy: boolean; onClose: () => void }) {
    const fmt = useFormatDate();
    return (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line-2 pt-4">
            <p className={BODY}>{until === null ? '' : `Import open until ${fmt(until)}`}</p>
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={onClose}>Close import</ActionButton>
        </div>
    );
}

function Paste({ text, busy, onRan }: { text: string; busy: boolean; onRan: () => void }) {
    const areaRef = useRef<HTMLTextAreaElement>(null);
    const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
    const copy = async () => {
        try { await navigator.clipboard.writeText(text); setCopied('yes'); } catch { areaRef.current?.focus(); areaRef.current?.select(); setCopied('no'); }
    };
    return (
        <>
            <p className={BODY}>Run this query once in Supabase, under SQL Editor. Supabase may show a warning: run it anyway. The import stays open for 48 hours.</p>
            <Field label="Query">
                <TextArea ref={areaRef} readOnly value={text} rows={5} spellCheck={false} className="font-mono" />
            </Field>
            <div className="flex flex-wrap items-center gap-2.5">
                <ActionButton size="sm" className="max-md:min-h-11" disabled={text === ''} onClick={() => { void copy(); }}>{copied === 'yes' ? 'Copied' : 'Copy'}</ActionButton>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy} onClick={onRan}>Continue</ActionButton>
                <span role="status" className="text-[12.5px] text-mute">{copied === 'yes' ? <span className="sr-only">Copied</span> : copied === 'no' ? 'Copy the selected text.' : ''}</span>
            </div>
        </>
    );
}

function Choose({ busy, onFile }: { busy: boolean; onFile: (f: File) => void }) {
    const inputRef = useRef<HTMLInputElement>(null);
    return (
        <>
            <input
                ref={inputRef} type="file" accept=".ndjson,.jsonl,.json" className="hidden" tabIndex={-1} aria-hidden="true" data-testid="import-file"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }}
            />
            <ActionButton size="sm" className="max-md:min-h-11" disabled={busy} icon={<i className="fa-solid fa-folder-open text-[11px]" aria-hidden="true" />} onClick={() => inputRef.current?.click()}>Choose file</ActionButton>
        </>
    );
}

function Upload({ s }: { s: Sending }) {
    const labelId = useId();
    const share = s.size === 0 ? 0 : Math.min(100, Math.floor((s.sent / s.size) * 100));
    return (
        <>
            {s.org !== null && <OrgFacts org={s.org} />}
            <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
                    <span id={labelId} className="min-w-0 break-all text-ink-2">{s.name}</span>
                    <span className="tabular-nums text-mute">{`${size(s.sent)} of ${size(s.size)}`}</span>
                </div>
                <div role="progressbar" aria-labelledby={labelId} aria-valuemin={0} aria-valuemax={100} aria-valuenow={share} className="h-1.5 overflow-hidden rounded-full bg-well">
                    <div className={`h-full rounded-full transition-[width] duration-300 ${s.is === 'waiting' ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${share}%` }} />
                </div>
            </div>
            <p role="status" className={s.is === 'waiting' ? 'text-[12.5px] text-warn' : 'text-[12.5px] text-mute'}>{s.is === 'waiting' ? 'No answer from the server. Retrying' : s.is === 'checking' ? 'Checking the file' : 'Uploading'}</p>
            {s.is !== 'checking' && <div><ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={stopUpload}>Cancel</ActionButton></div>}
        </>
    );
}

function Imported({ org }: { org: ImportedOrg }) {
    const fmt = useFormatDate();
    const [open, setOpen] = useState(false);
    const [now] = useState(() => Date.now());
    const out = org.left.filter((l) => l.out), changed = org.left.filter((l) => !l.out);
    return (
        <>
            <p className="text-[13px] leading-[1.5] text-ink-2">Imported from {org.address} on {fmt(org.at)}{org.byName === null ? '' : ` by ${org.byName}`}.</p>
            {now - Date.parse(org.at) < REMIND_MS && <p className={BODY}>Delete the export file. Check this server before deleting the org at myrsi.org.</p>}
            <div><ActionButton variant="link" size="sm" className="max-md:min-h-11" aria-expanded={open} onClick={() => { setOpen(!open); }}>{open ? 'Hide details' : 'Details'}</ActionButton></div>
            {open && (
                <>
                    <Part title="Included"><Counts counts={org.counts} /></Part>
                    {out.length > 0 && <Part title="Not included"><Losses lines={out} what="not included" /></Part>}
                    {changed.length > 0 && <Part title="Changed"><Losses lines={changed} what="changed" /></Part>}
                </>
            )}
        </>
    );
}
