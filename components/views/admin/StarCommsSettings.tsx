import React, { useCallback, useEffect, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { StarCommsConfigSummary, StarCommsStatus } from '../../../types';
import { STAR_COMMS_FAILURE_COPY, rosterFailureCopy } from '../tools/starCommsCopy';

const TOAST_OK = 'bg-emerald-500/10 text-emerald-400 border-emerald-500/50';
const TOAST_ERR = 'bg-red-500/10 text-red-400 border-red-500/50';
const INPUT = 'w-full bg-slate-900/60 text-white px-3 py-2 rounded-lg border border-slate-700 outline-hidden placeholder:text-slate-600 font-mono text-sm focus:ring-1 focus:ring-amber-500/50 focus:border-amber-500/40 disabled:opacity-50';
const LABEL = 'block text-[10px] text-slate-500 uppercase font-black mb-1.5 tracking-widest';

const PROBLEM_COPY: Record<NonNullable<StarCommsConfigSummary['problem']>, string> = {
    env_incomplete: 'Only one of STARCOMMS_BASE_URL and STARCOMMS_API_KEY is set in this server’s .env file. Set both, or neither, and restart.',
    env_invalid: 'The Star Comms values in this server’s .env file aren’t valid. The address must be public https, and the key must start with scok_.',
    read_failed: 'Couldn’t read the saved settings just now. Reload the page to try again.',
    malformed: 'The saved settings are incomplete. Enter the address and key again.',
    decrypt_failed: 'The saved key can’t be decrypted, usually because SECRETS_ENCRYPTION_KEY changed. Enter the address and key again.',
};

function describe(status: StarCommsStatus): { ok: boolean; text: string } {
    if (status.state === 'unconfigured') return { ok: false, text: 'No shard key is saved yet.' };
    if (status.state === 'unavailable') return { ok: false, text: STAR_COMMS_FAILURE_COPY[status.reason] };
    const nets = `${status.nets.length} ${status.nets.length === 1 ? 'net' : 'nets'}`;
    if (!status.operators) return { ok: true, text: `Connected: ${nets}. ${rosterFailureCopy(status.rosterReason)}` };
    const count = status.operators.length;
    return { ok: true, text: `Connected: ${nets}, ${count} ${count === 1 ? 'operator' : 'operators'} online.` };
}

/**
 * The shard address and Owner key, shown under the Star Comms toggle. The key only ever travels
 * TO the server: this component is told whether one is saved, and clears its own copy on save.
 */
const StarCommsSettings: React.FC = () => {
    const { rpcAction } = useData();
    const { hasPermission } = useAuth();
    const { addToast, confirm } = useNotification();
    const [summary, setSummary] = useState<StarCommsConfigSummary | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [baseUrl, setBaseUrl] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [busy, setBusy] = useState<'save' | 'remove' | 'test' | null>(null);
    const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);

    const show = useCallback((next: StarCommsConfigSummary) => {
        setSummary(next);
        setBaseUrl(next.baseUrl ?? '');
        setApiKey('');
    }, []);

    useEffect(() => {
        let current = true;
        rpcAction('admin:get_starcomms_config', {})
            .then((next: StarCommsConfigSummary) => { if (current) show(next); })
            .catch(() => { if (current) setLoadFailed(true); });
        return () => { current = false; };
    }, [rpcAction, show]);

    const run = async (kind: 'save' | 'remove', action: string, payload: Record<string, unknown>, done: string) => {
        setBusy(kind);
        setTest(null);
        try {
            show(await rpcAction(action, payload));
            addToast(done, <i className="fa-solid fa-check"></i>, TOAST_OK);
        } catch (err) {
            addToast(kind === 'save' ? 'Not Saved' : 'Not Removed', <i className="fa-solid fa-xmark"></i>, TOAST_ERR, {
                description: err instanceof Error ? err.message : 'Try again in a moment.',
            });
        } finally {
            setBusy(null);
        }
    };

    const save = (e: React.FormEvent) => {
        e.preventDefault();
        void run('save', 'admin:update_starcomms_config', { baseUrl: baseUrl.trim(), apiKey: apiKey.trim() }, 'Star Comms Saved');
    };

    const remove = async () => {
        const ok = await confirm({
            title: 'Remove Star Comms key?',
            message: 'The shard address and key are deleted from this server. The key still works at Star Comms until you revoke it there.',
            confirmText: 'Remove',
            variant: 'danger',
        });
        if (ok) await run('remove', 'admin:clear_starcomms_config', {}, 'Star Comms Key Removed');
    };

    const testConnection = async () => {
        setBusy('test');
        setTest(null);
        try {
            setTest(describe(await rpcAction('starcomms:status', {})));
        } catch (err) {
            setTest({ ok: false, text: err instanceof Error ? err.message : 'The test couldn’t run. Try again in a moment.' });
        } finally {
            setBusy(null);
        }
    };

    if (loadFailed) return <p className="text-xs text-red-300">Couldn’t load the Star Comms settings. Reload the page to try again.</p>;
    if (!summary) return <p className="text-xs text-slate-500">Loading settings…</p>;

    const envManaged = summary.source === 'env';
    const locked = !summary.canEdit || busy !== null;
    // The test runs on what is SAVED, so it must not sit beside an edit and appear to approve it.
    const unsaved = apiKey !== '' || baseUrl !== (summary.baseUrl ?? '');
    const edit = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => { set(e.target.value); setTest(null); };

    return (
        <form onSubmit={save} className="space-y-4" autoComplete="off">
            <p className="text-xs text-slate-400 leading-relaxed">
                Create an <strong className="text-slate-200">Owner API key</strong> in Star Comms: the shard control panel on Windows, or the desktop client’s <strong className="text-slate-200">Advanced API Integration</strong> settings.
                Give it <code className="text-amber-300">read:status</code> and <code className="text-amber-300">read:roster</code>. Add <code className="text-amber-300">write:operation</code>, <code className="text-amber-300">write:acars</code> and <code className="text-amber-300">write:assignments</code> if radio managers should control the shard from here. Keys expire, so note the date.
            </p>

            {summary.problem && (
                <p role="alert" className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">{PROBLEM_COPY[summary.problem]}</p>
            )}
            {envManaged && !summary.problem && (
                <p className="text-xs text-slate-300 bg-slate-900/60 border border-slate-700 rounded-lg px-3 py-2">Set in this server’s .env file. Change it there and restart.</p>
            )}
            {!envManaged && !summary.canEdit && (
                <p className="text-xs text-slate-300 bg-slate-900/60 border border-slate-700 rounded-lg px-3 py-2">Only an Admin can change the shard address and key.</p>
            )}

            <div>
                <label htmlFor="starcomms-url" className={LABEL}>Shard address</label>
                <input id="starcomms-url" type="url" value={baseUrl} onChange={edit(setBaseUrl)} disabled={locked} placeholder="https://shard.example.org" className={INPUT} />
                <p className="text-[10px] text-slate-500 mt-1">Must be a public https address. A self-hosted shard on plain http won’t work, because the key would travel unencrypted.</p>
            </div>

            {!envManaged && (
                <div>
                    <label htmlFor="starcomms-key" className={LABEL}>
                        Owner API key {summary.hasKey && <span className="text-emerald-400 normal-case tracking-normal font-bold">(saved)</span>}
                    </label>
                    <input id="starcomms-key" type="password" value={apiKey} onChange={edit(setApiKey)} disabled={locked} autoComplete="new-password" spellCheck={false} placeholder={summary.hasKey ? 'Enter a key to replace the saved one' : 'scok_…'} className={INPUT} />
                    <p className="text-[10px] text-slate-500 mt-1">Stored encrypted and never shown again. The address and key are saved together, so changing either one needs the key.</p>
                </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
                {summary.canEdit && (
                    <button type="submit" disabled={locked || !baseUrl.trim() || !apiKey.trim()} className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-bold uppercase tracking-widest disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                        {busy === 'save' ? 'Saving…' : 'Save'}
                    </button>
                )}
                {summary.hasKey && hasPermission('radio:manage') && (
                    <button type="button" onClick={testConnection} disabled={busy !== null || unsaved} title={unsaved ? 'Save first, then test' : undefined} className="px-4 py-2 border border-slate-600 text-slate-200 hover:border-amber-500/50 rounded-lg text-xs font-bold uppercase tracking-widest disabled:opacity-50 transition-colors">
                        {busy === 'test' ? 'Testing…' : 'Test connection'}
                    </button>
                )}
                {summary.canEdit && summary.source === 'settings' && (
                    <button type="button" onClick={remove} disabled={busy !== null} className="px-3 py-2 text-red-300 hover:text-red-200 text-xs font-bold uppercase tracking-widest disabled:opacity-50 transition-colors">
                        {busy === 'remove' ? 'Removing…' : 'Remove key'}
                    </button>
                )}
            </div>
            <p role="status" className={`text-xs ${test ? '' : 'sr-only'} ${test?.ok ? 'text-emerald-300' : 'text-amber-200'}`}>{test?.text}</p>
        </form>
    );
};

export default StarCommsSettings;
