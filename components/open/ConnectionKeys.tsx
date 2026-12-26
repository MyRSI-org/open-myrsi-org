import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { useNotification } from '../../contexts/NotificationContext';
import { ActionButton, Field, MonoLabel, Panel, refusalWords, TextInput } from '../shared/ui';

type ServiceId = 'discord' | 'livekit' | 'starcomms' | 'gemini' | 'uex';
type KeyState = 'server' | 'saved' | 'unreadable' | 'none';
interface KeyField { name: string; state: KeyState; locked: boolean; value: string | null }
interface Read { mayChange: boolean; services?: Record<ServiceId, KeyField[]> }
interface Test { ok: boolean; words: string }

const SERVICES: Readonly<Record<ServiceId, { title: string; from: string; fields: Readonly<Record<string, { label: string; hint?: string }>>; remove?: { button: string; ask: string } }>> = {
    discord: {
        title: 'Discord keys', from: 'From your app in the Discord Developer Portal.',
        fields: {
            clientId: { label: 'Client ID' }, clientSecret: { label: 'Client secret', hint: 'Everyone signs in with this pair. It is tried before it is saved.' },
            botToken: { label: 'Bot token' }, guildId: { label: 'Server ID', hint: 'In Discord, right-click your server and choose Copy Server ID.' },
        },
        remove: { button: 'Remove the bot', ask: 'The bot token and the server ID are removed. Posts and role updates stop. Signing in keeps working.' },
    },
    livekit: {
        title: 'LiveKit keys', from: 'From your project in LiveKit, under Settings, then Keys.',
        fields: { url: { label: 'Server URL' }, apiKey: { label: 'API key' }, apiSecret: { label: 'API secret' } },
        remove: { button: 'Remove the keys', ask: 'Nobody can join a LiveKit net until new keys are saved.' },
    },
    starcomms: {
        title: 'Star Comms keys', from: 'From your own Star Comms.',
        fields: { baseUrl: { label: 'Shard Base URL' }, apiKey: { label: 'Owner API Key' } },
        remove: { button: 'Remove the keys', ask: 'Star Comms is no longer shown here until new keys are saved.' },
    },
    gemini: {
        title: 'Gemini key', from: 'From Google AI Studio.', fields: { apiKey: { label: 'API key' } },
        remove: { button: 'Remove the key', ask: 'Summaries and drafts stop until a new key is saved.' },
    },
    uex: {
        title: 'UEX key', from: 'Free, from uexcorp.space. Items, commodities and places need it.', fields: { apiKey: { label: 'API key' } },
        remove: { button: 'Remove the key', ask: 'Items, commodities and places cannot be fetched until a new key is saved. What was fetched stays.' },
    },
};
const HELD: Readonly<Record<KeyState, string>> = {
    server: "Set in the server's settings", saved: 'Saved', unreadable: 'Saved, but it cannot be read. Enter it again', none: 'Not set',
};
const SHOWN = new Set(['clientId', 'guildId', 'url', 'baseUrl']);

/** The keys of one or more services, for the Admin role alone: the server says who that is, and never says what a saved key is. */
export default function ConnectionKeys({ services, onChanged }: { services: readonly ServiceId[]; onChanged?: () => void }) {
    const { hasPermission } = useAuth();
    return hasPermission('admin:config:roles') ? <Cards services={services} onChanged={onChanged} /> : null;
}

function Cards({ services, onChanged }: { services: readonly ServiceId[]; onChanged?: () => void }) {
    const { rpcAction } = useData();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const call = useCallback((action: string, payload: Record<string, unknown>) => callRef.current(action, payload) as Promise<unknown>, []);
    const [read, setRead] = useState<Read | null>(null);
    const [unread, setUnread] = useState(false);
    useEffect(() => {
        let live = true;
        void call('admin:connection_keys', {}).then((raw) => { if (live && raw) setRead(raw as Read); }, () => { if (live) setUnread(true); });
        return () => { live = false; };
    }, [call]);
    if (unread) return <p className="text-[12.5px] text-mute">The keys could not be read. Reload the page to try again.</p>;
    if (!read?.mayChange || !read.services) return null;
    const known = read.services;
    return services.map((id) => <Card key={id} id={id} fields={known[id]} call={call} onRead={setRead} onChanged={onChanged} />);
}

function Card({ id, fields, call, onRead, onChanged }: {
    id: ServiceId; fields: readonly KeyField[]; call: (action: string, payload: Record<string, unknown>) => Promise<unknown>; onRead: (r: Read) => void; onChanged?: () => void;
}) {
    const { confirm } = useNotification();
    const service = SERVICES[id];
    const [typed, setTyped] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null);
    const [said, setSaid] = useState<Test | null>(null);
    const values = Object.fromEntries(Object.entries(typed).filter(([, v]) => v.trim() !== ''));
    const open = fields.some((f) => !f.locked);
    const anything = fields.some((f) => f.state !== 'none');
    const removable = service.remove !== undefined && fields.some((f) => !f.locked && f.state !== 'none' && (id !== 'discord' || f.name === 'botToken' || f.name === 'guildId'));

    const act = async (which: 'save' | 'test' | 'remove', run: () => Promise<void>, failed: string) => {
        setBusy(which);
        setSaid(null);
        try { await run(); } catch (e) { setSaid({ ok: false, words: refusalWords(e, failed) }); } finally { setBusy(null); }
    };
    const save = () => act('save', async () => {
        const r = await call('admin:save_connection_keys', { service: id, values }) as { keys: Read; test: Test };
        setTyped({});
        onRead(r.keys);
        setSaid({ ok: r.test.ok, words: `Saved. ${r.test.words}` });
        onChanged?.();
    }, 'The keys were not saved. Try again.');
    const test = () => act('test', async () => { setSaid(await call('admin:test_connection_keys', { service: id }) as Test); }, 'It could not be checked. Try again.');
    const remove = async () => {
        if (!service.remove || !(await confirm({ title: service.remove.button, message: service.remove.ask, confirmText: 'Remove', variant: 'danger' }))) return;
        await act('remove', async () => {
            onRead(await call('admin:clear_connection_keys', { service: id }) as Read);
            setTyped({});
            setSaid({ ok: true, words: 'Removed.' });
            onChanged?.();
        }, 'It was not removed. Try again.');
    };

    return (
        <section aria-label={service.title} className="flex flex-col gap-3" data-testid={`keys-${id}`}>
            <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">{service.title}</MonoLabel>
            <Panel padding="md">
                <form className="flex flex-col gap-4" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                    <p className="text-[12.5px] leading-[1.5] text-mute">{service.from}</p>
                    {fields.map((f) => {
                        const words = service.fields[f.name];
                        if (f.locked) {
                            return (
                                <div key={f.name} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5" data-testid={`key-${id}-${f.name}`}>
                                    <span className="min-w-[110px] text-[13px] font-semibold text-ink">{words.label}</span>
                                    <span className="min-w-0 break-all text-[12.5px] text-mute">{f.state === 'none' ? "Set the pair in the server's settings" : HELD[f.state]}{f.value !== null && <span className="ml-2 font-mono text-ink-2">{f.value}</span>}</span>
                                </div>
                            );
                        }
                        return (
                            <Field key={f.name} label={words.label} hint={words.hint} aside={HELD[f.state]} data-testid={`key-${id}-${f.name}`}>
                                <TextInput
                                    type={SHOWN.has(f.name) ? 'text' : 'password'} autoComplete={SHOWN.has(f.name) ? 'off' : 'new-password'} spellCheck={false} data-capture="secret"
                                    value={typed[f.name] ?? ''} placeholder={f.value ?? (f.state === 'none' ? '' : 'Leave empty to keep it')}
                                    onChange={(e) => { const { value } = e.target; setTyped((t) => ({ ...t, [f.name]: value })); }}
                                />
                            </Field>
                        );
                    })}
                    {said !== null && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'text-[12.5px] text-ok' : 'text-[12.5px] text-risk'}>{said.words}</p>}
                    <div className="flex flex-wrap gap-2.5">
                        {open && <ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={busy === 'save'} disabled={busy !== null || Object.keys(values).length === 0}>Save</ActionButton>}
                        {anything && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === 'test'} disabled={busy !== null} onClick={() => { void test(); }}>Check</ActionButton>}
                        {removable && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" loading={busy === 'remove'} disabled={busy !== null} onClick={() => { void remove(); }}>{service.remove?.button}</ActionButton>}
                    </div>
                </form>
            </Panel>
        </section>
    );
}
