import React, { useId, useState } from 'react';
import { useData } from '../../../../../contexts/DataContext';
import { refusalText } from '../../../../../lib/voiceDock';
import type { TenantWritableDiscordKey } from '../../../../../lib/discordConfigKeys';
import type { BotChecklist, DiscordBotRead, DiscordBotTurnOff, DiscordBotTurnOn, DiscordConfig, GuildChannelSummary } from '../../../../../types';
import { ActionButton, Banner, CopyValue, MonoLabel, Select, Switch } from '../../../../shared/ui';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleRead } from '../shell/useConsoleRead';
import { landBotRead } from './connectionsModel';

/**
 * Connections › Discord › Commands and voice (not drawn, built at the page's density): the bot's one switch, Check again, what its roles hold in the server, the way to re-invite it, the
 * log channel, the op category, Keep op channels and the mandate. Mounted only for admin:config:discord, the permission every write here sits on. Off by default. With no bot token and
 * nothing on: the portal line and nothing to press. A row that is on keeps On and Turn off whatever can be read, because its commands answer from the row alone. A read that failed says
 * so, never "off". A refused act reads the panel again and keeps its words: a refusal can have changed the row, and the acts' last read can throw with the row already written. Re-invite
 * draws once a row names the application, on or off, beside the button a refusal's words name.
 */

const CHECKLIST_WORDS: ReadonlyArray<{ key: keyof BotChecklist; word: string }> = [
    { key: 'send', word: 'Send messages' },
    { key: 'react', word: 'Add reactions' },
    { key: 'connect', word: 'Connect' },
    { key: 'move', word: 'Move members' },
    { key: 'manageChannels', word: 'Manage channels' },
];

const ROW = 'flex flex-wrap items-start gap-x-6 gap-y-2.5 border-b border-line-2 py-3.5';
const ROW_TEXT = 'min-w-0 flex-1 basis-[240px]';
const ROW_TITLE = 'text-[13.5px] font-semibold leading-[1.3] text-ink';
const ROW_HINT = 'mt-1 text-[12px] leading-[1.45] text-mute text-pretty';
const BUTTON_TOUCH = 'max-md:min-h-11';

/** What went wrong with the bot since it was turned on, in words, with the way back. Lane B's worker sets both. */
const STATE_WORDS: Readonly<Partial<Record<NonNullable<DiscordBotRead['state']>, string>>> = {
    url_lost: 'Discord dropped this server’s address, so commands aren’t reaching it. Check again puts it back.',
    token_rejected: `Discord refused the bot token. Save a new one under Discord keys, then check again.`,
};

/** On, with a token or guild id that cannot be read: the route decides on the row and the finish needs only the interaction's own token, so nothing here has stopped them. */
const UNREADABLE_WORDS = `The bot’s token or server can’t be read here. Its commands keep answering until you turn it off. Enter them again under Discord keys.`;

interface BotSectionProps {
    /** The channels the bot can post to, from the page's own check. */
    channels: readonly GuildChannelSummary[];
    categories: ReadonlyArray<{ id: string; name: string }>;
    cfg: Partial<DiscordConfig>;
    onSave: (key: TenantWritableDiscordKey, value: string) => Promise<void>;
}

export default function BotSection({ channels, categories, cfg, onSave }: BotSectionProps) {
    const { rpcAction } = useData();
    const { read, retry } = useConsoleRead('discord_bot', landBotRead);
    const [acting, setActing] = useState<'on' | 'off' | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [pasteAddress, setPasteAddress] = useState<string | null>(null);
    const [discordLeft, setDiscordLeft] = useState(false);

    const turnOn = async () => {
        setActing('on');
        setFailed(null);
        setDiscordLeft(false);
        // An address from an earlier press is not this press's answer: a refusal now must not leave it standing.
        setPasteAddress(null);
        try {
            const answer = await rpcAction('comms:bot_turn_on', {}) as DiscordBotTurnOn;
            setPasteAddress(answer.pasteAddress ?? null);
            await retry();
        } catch (e) {
            setFailed(refusalText(e, 'The bot was not turned on. Try again in a moment.'));
            await retry();
        } finally {
            setActing(null);
        }
    };
    const turnOff = async () => {
        setActing('off');
        setFailed(null);
        setPasteAddress(null);
        try {
            const answer = await rpcAction('comms:bot_turn_off', {}) as DiscordBotTurnOff;
            setDiscordLeft(answer.discordLeft === true);
            await retry();
        } catch (e) {
            setFailed(refusalText(e, 'The bot was not turned off. Try again in a moment.'));
            await retry();
        } finally {
            setActing(null);
        }
    };

    const failedLine = failed && <p role="alert" className="basis-full text-[12px] text-risk" data-testid="bot-failed">{failed}</p>;

    const body = (() => {
        if (read.status === 'error') return <><ConsoleUnavailable onRetry={retry} />{failedLine}</>;
        if (read.status === 'loading') return <ConsoleSkeleton rows={3} className="py-3" />;
        const bot = read.data;
        const discordLeftNote = discordLeft && !bot.enabled && (
            <p className="pt-3 text-[12.5px] leading-[1.55] text-mute text-pretty" data-testid="bot-discord-left">
                The bot is off. Discord didn’t finish taking its commands away, so they may still show in your server. Each one only says it can’t be used.
            </p>
        );
        // A row can outlive the token. Off, there is nothing to press; on, the commands still answer, so Turn off stays and Check again, which needs the token, does not.
        if (!bot.configured && !bot.enabled) {
            return (
                <>
                    <p className="py-3 text-[13px] leading-[1.55] text-mute" data-testid="bot-no-token">Commands can be turned on once the bot is in your server. Someone with the Admin role adds its keys below.</p>
                    {failedLine}
                    {discordLeftNote}
                </>
            );
        }
        const stateWords = bot.enabled && !bot.configured ? UNREADABLE_WORDS : bot.enabled && bot.state ? STATE_WORDS[bot.state] : undefined;
        return (
            <>
                {stateWords && <Banner tone="warn" variant="boxed" title="The bot needs a look" className="mt-1.5" data-testid="bot-state">{stateWords}</Banner>}
                <div className={ROW} data-testid="bot-switch">
                    <div className={ROW_TEXT}>
                        <span className={ROW_TITLE}>{bot.enabled ? 'On' : 'Off'}</span>
                        <p className={ROW_HINT}>
                            {bot.enabled
                                ? 'Members can use /onduty, /offduty, /nets, /dispatch and /move in your server. Each reply goes to the member alone, and says only what the app would show them.'
                                : 'Turn it on and members can go on duty, see their nets, claim a request and move someone from Discord. Replies go to the member alone.'}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {bot.enabled ? (
                            <>
                                {bot.configured && <ActionButton variant="ghost" size="sm" onClick={() => { void turnOn(); }} loading={acting === 'on'} className={BUTTON_TOUCH}>Check again</ActionButton>}
                                <ActionButton variant="ghost" size="sm" onClick={() => { void turnOff(); }} loading={acting === 'off'} className={BUTTON_TOUCH}>Turn off</ActionButton>
                            </>
                        ) : (
                            <ActionButton variant="primary" size="sm" onClick={() => { void turnOn(); }} loading={acting === 'on'} className={BUTTON_TOUCH}>Turn on</ActionButton>
                        )}
                    </div>
                    {failedLine}
                </div>

                {pasteAddress && (
                    <Banner tone="warn" variant="boxed" title="Discord wouldn’t take the address from us" className="mt-3" data-testid="bot-paste">
                        <span className="block">Paste this under General Information, Interactions Endpoint URL, in the Discord Developer Portal, then try again here.</span>
                        <CopyValue label="Address" value={pasteAddress} className="mt-2" />
                    </Banner>
                )}
                {discordLeftNote}

                {!(bot.enabled && bot.configured) && bot.inviteHref && (
                    <div className={ROW} data-testid="bot-reinvite">
                        <div className={ROW_TEXT}>
                            <span className={ROW_TITLE}>In your server</span>
                            <p className={ROW_HINT}>Re-inviting the bot adds what’s missing and keeps what it has.</p>
                            <ReinviteLink href={bot.inviteHref} />
                        </div>
                    </div>
                )}

                {bot.enabled && bot.configured && (
                    <>
                        <Checklist bot={bot} />
                        <PickerRow
                            testId="bot-log-channel"
                            title="Log channel"
                            hint="Everyone who can read that channel reads these lines."
                            label="The channel the comms log posts to"
                            none="Not posted"
                            options={channels.map((c) => ({ id: c.id, name: `#${c.name}` }))}
                            value={cfg.commsLogChannelId ?? ''}
                            onSave={(value) => onSave('commsLogChannelId', value)}
                        />
                        <PickerRow
                            testId="bot-op-category"
                            title="Op category"
                            hint="Published operations get a voice channel of their own under this category."
                            label="The category operation channels are made in"
                            none="No channels made"
                            options={categories}
                            value={cfg.opChannelCategoryId ?? ''}
                            onSave={(value) => onSave('opChannelCategoryId', value)}
                        />
                        <KeepOpChannels checked={bot.keepOpChannels} onSaved={retry} />
                    </>
                )}

                <p className="pt-3.5 text-[12.5px] leading-[1.55] text-mute text-pretty" data-testid="bot-mandate">
                    The bot answers these commands, carries out orders from the app and posts where you tell it to. It never carries audio, never reads messages, never acts as a person and never reaches a second server.
                </p>
            </>
        );
    })();

    return (
        <section aria-label="Commands and voice" className="flex flex-col gap-1" data-testid="discord-bot">
            <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Commands and voice</MonoLabel>
            {body}
        </section>
    );
}

function ReinviteLink({ href }: { href: string }) {
    return (
        <ActionButton
            variant="ghost"
            size="sm"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={`mt-2.5 ${BUTTON_TOUCH}`}
            trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[10px]" aria-hidden="true" />}
        >
            Re-invite the bot
        </ActionButton>
    );
}

/** Each one yes or no from the server; a read that failed says so, never a row of "no". */
function Checklist({ bot }: { bot: DiscordBotRead }) {
    return (
        <div className={ROW} data-testid="bot-checklist">
            <div className={ROW_TEXT}>
                <span className={ROW_TITLE}>In your server</span>
                <p className={ROW_HINT}>What the bot’s roles allow. Re-inviting it adds what’s missing and keeps what it has.</p>
                {bot.inviteHref && <ReinviteLink href={bot.inviteHref} />}
            </div>
            {bot.checklist === null ? (
                <p className="min-w-0 flex-1 basis-[240px] text-[13px] leading-[1.5] text-mute" data-testid="bot-checklist-unread">Couldn’t read what the bot can do. Check again in a moment.</p>
            ) : (
                <ul className="flex min-w-0 flex-1 basis-[240px] flex-col gap-1.5">
                    {CHECKLIST_WORDS.map(({ key, word }) => {
                        const yes = bot.checklist?.[key] === true;
                        return (
                            <li key={key} className="flex items-center justify-between gap-3 text-[13px] leading-[1.4]" data-testid={`bot-check-${key}`}>
                                <span className="text-ink-2">{word}</span>
                                <span className={yes ? 'text-mute' : 'font-semibold text-risk'}>
                                    <i className={`fa-solid ${yes ? 'fa-check' : 'fa-xmark'} mr-1.5 text-[11px]`} aria-hidden="true" />
                                    {yes ? 'Yes' : 'No'}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}

function PickerRow({ testId, title, hint, label, none, options, value, onSave }: {
    testId: string;
    title: string;
    hint: string;
    label: string;
    none: string;
    options: ReadonlyArray<{ id: string; name: string }>;
    value: string;
    onSave: (value: string) => Promise<void>;
}) {
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const id = useId();
    const save = async (next: string) => {
        setSaving(true);
        setError(null);
        try {
            await onSave(next);
        } catch (e) {
            setError(refusalText(e, 'It was not changed. Try again.'));
        } finally {
            setSaving(false);
        }
    };
    return (
        <div className={ROW} data-testid={testId}>
            <div className={ROW_TEXT}>
                <label htmlFor={id} className={ROW_TITLE}>{title}</label>
                <p className={ROW_HINT}>{hint}</p>
            </div>
            <div className="w-full min-w-0 flex-1 basis-[240px]">
                <Select id={id} aria-label={label} value={value} onChange={(e) => { void save(e.target.value); }} disabled={saving} className="font-mono">
                    <option value="">{none}</option>
                    {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    {/* A value the bot no longer lists stays visible, so the page never quietly reads as unset. */}
                    {value !== '' && !options.some((o) => o.id === value) && <option value={value}>Not in the bot’s list</option>}
                </Select>
                {error && <p role="alert" className="mt-1.5 text-[12px] text-risk">{error}</p>}
            </div>
        </div>
    );
}

function KeepOpChannels({ checked, onSaved }: { checked: boolean; onSaved: () => Promise<void> }) {
    const { rpcAction } = useData();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const flip = async (next: boolean) => {
        setSaving(true);
        setError(null);
        try {
            await rpcAction('comms:bot_settings', { keepOpChannels: next });
            await onSaved();
        } catch (e) {
            setError(refusalText(e, 'It was not changed. Try again.'));
        } finally {
            setSaving(false);
        }
    };
    return (
        <div className="border-b border-line-2 py-3.5" data-testid="bot-keep-op-channels">
            <Switch
                layout="title"
                label="Keep op channels"
                hint="Don’t offer to remove an operation’s voice channel when it ends."
                checked={checked}
                disabled={saving}
                onChange={(next) => { void flip(next); }}
            />
            {error && <p role="alert" className="mt-1.5 text-[12px] text-risk">{error}</p>}
        </div>
    );
}
