import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { ActionButton, MonoLabel, Panel, refusalWords } from '../shared/ui';

interface State { mayChange: boolean; oldKeySet: boolean }
interface Result { rewritten: number; current: number; failed: number; done: boolean }

/** Where the keys are changed, and 15.8's "Rotate Encryption Key". Only for the Admin role: the server says who that is. */
export default function SavedKeys() {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:roles') ? <Card /> : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function wordsFor(r: Result): string {
    if (r.done) return `${r.rewritten === 0 ? 'All keys already use the new one.' : `${plural(r.rewritten, 'key', 'keys')} re-encrypted.`} Empty SECRETS_ENCRYPTION_KEY_PREVIOUS and restart the server.`;
    const left = r.failed > 0 ? `${plural(r.failed, 'saved key', 'saved keys')} couldn't be re-encrypted and ${r.failed === 1 ? 'is' : 'are'} unchanged.` : "Some saved keys couldn't be read.";
    return `${left} Keep the previous key and try again. If it fails again, re-enter the key on its own page.`;
}

function Card() {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const [state, setState] = useState<State | null>(null);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
    useEffect(() => {
        let live = true;
        void callRef.current('admin:saved_keys', {}).then((raw: unknown) => { if (live) setState(raw as State); }, () => undefined);
        return () => { live = false; };
    }, []);
    if (!state?.mayChange) return null;

    const run = async () => {
        setBusy(true);
        setSaid(null);
        try {
            const r = await callRef.current('admin:rewrite_saved_keys', {}) as Result;
            setSaid({ ok: r.done, words: wordsFor(r) });
        } catch (e) {
            setSaid({ ok: false, words: refusalWords(e, 'Keys not re-encrypted. Keep the previous key and try again.') });
        } finally {
            setBusy(false);
        }
    };
    return (
        <section aria-label="Saved keys" className="flex flex-col gap-3" data-testid="saved-keys">
            <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Saved keys</MonoLabel>
            <Panel padding="md"><div className="flex flex-col gap-3 text-[12.5px] leading-[1.5] text-mute">
                <p>Discord, voice and AI keys are under Connections, the UEX key is above. Keys in the server&apos;s settings override saved ones.</p>
                {state.oldKeySet
                    ? <p className="text-ink-2">The previous encryption key is still set. Re-encrypt the saved keys with the new one, then remove it.</p>
                    : <p>To change SECRETS_ENCRYPTION_KEY, move its value to SECRETS_ENCRYPTION_KEY_PREVIOUS, set a new one and restart. Then re-encrypt the saved keys here.</p>}
                {said !== null && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'text-ok' : 'text-risk'}>{said.words}</p>}
                {state.oldKeySet && (
                    <div>
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy} onClick={() => { void run(); }}>Re-encrypt keys</ActionButton>
                    </div>
                )}
            </div></Panel>
        </section>
    );
}
