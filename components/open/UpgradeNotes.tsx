import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { ActionButton, MonoLabel, Panel, refusalWords } from '../shared/ui';

/** What the upgrade changed or left to do, for the admins, on the console's Home and on Data & maintenance until one puts it away. */
export default function UpgradeNotes() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:features') ? <Notes /> : null;
}

function Notes() {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const [notes, setNotes] = useState<string[]>([]);
    const [unread, setUnread] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let live = true;
        void (async () => {
            try {
                const raw = await callRef.current('admin:upgrade_notes', {}) as { notes?: unknown } | undefined;
                if (live && Array.isArray(raw?.notes)) setNotes(raw.notes.filter((n): n is string => typeof n === 'string'));
            } catch {
                if (live) setUnread(true);
            }
        })();
        return () => { live = false; };
    }, []);

    if (unread) return <p className="text-[12.5px] text-mute" data-testid="upgrade-notes-unread">The notes from the upgrade could not be read. Reload the page to try again.</p>;
    if (notes.length === 0) return null;
    const putAway = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            await callRef.current('admin:put_upgrade_notes_away', {});
            setNotes([]);
        } catch (e) {
            setRefusal(refusalWords(e, 'That was not saved. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Panel as="section" padding="md" aria-label="Notes from the upgrade" data-testid="upgrade-notes"><div className="flex flex-col gap-3">
            <MonoLabel as="h2" size="xs" tone="accent">Notes from the upgrade</MonoLabel>
            <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-[1.5] text-ink-2">
                {notes.map((n) => <li key={n} className="break-words">{n}</li>)}
            </ul>
            {refusal !== null && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
            <div>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy} onClick={() => { void putAway(); }}>Put away for everyone</ActionButton>
            </div>
        </div></Panel>
    );
}
