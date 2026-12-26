import React, { useId, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useGovernment } from '../../../../../contexts/GovernmentContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { useWatchSubset } from '../../../../../contexts/useWatchSubset';
import { JUSTICE_UNREAD_WORDS, JUSTICE_WORDS, type JusticeMode } from '../../../../../lib/justice';
import type { GovJusticeSetup } from '../../../../../lib/justiceReads';
import { ActionButton, Banner, Modal, MonoLabel, Setting } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { useDeliberatePick } from '../../../../shared/ui/surface/useDeliberatePick';
import { BlockSkeleton, Unavailable } from '../../../government/shell/states';
import { refusalWords } from '../structure/structureModel';
import { useConsoleRead } from '../shell/useConsoleRead';
import { MODE_FOOT, MODE_ROWS, REMOVAL_SWITCH, SHOW_TRIAL_WORDS, landJusticeSetup, modeTitle, moveLines } from './justiceModeModel';

/**
 * The Justice mode, the one thing Government's nested slot holds. Drawn by ModuleSetting only while Government is on and
 * only for gov:admin (the write's permission, hide never grey). It reads `gov_justice_setup` (gov:admin) and draws ONLY
 * that answer: a skeleton while it reads, Unavailable when it could not (never "Off"). The three modes are 24q's rows (a
 * native radio group: how a case is decided, the offices it creates, what it demands); choosing one asks first (the move's
 * consequence in the server's facts) and only then writes `gov:set_justice_mode`, every refusal said in the server's words
 * in the confirm. Under a hearing mode, the removal switch is the kit's compact Setting (its own confirm).
 */
export default function JusticeModeSetting() {
    const { rpcAction } = useData();
    const { governmentConfig, refreshGovernment } = useGovernment();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    // Another admin's move reaches the bundle (structure relay); the setting re-reads with it. The bundle is lazy, so the
    // setting follows its signals while drawn (gov:view is the bundle's own read permission).
    useWatchSubset('government', hasPermission('gov:view'));
    const { read, retry } = useConsoleRead('gov_justice_setup', landJusticeSetup, governmentConfig?.justiceMode ?? null);
    const [ask, setAsk] = useState<JusticeMode | null>(null);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const groupId = useId();

    const setup = read.status === 'ok' ? read.data : null;
    const after = async () => {
        await retry();
        await refreshGovernment?.();
    };

    const move = async () => {
        if (!setup || ask === null || ask === setup.mode || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            const res = await rpcAction('gov:set_justice_mode', { mode: ask }) as { createdOffice?: { name?: unknown; seats?: unknown } | null } | null;
            const made = res?.createdOffice;
            addToast(ask === 'off' ? 'Justice is off' : `Justice is a ${modeTitle(ask).toLowerCase()}`, null, '', {
                variant: 'success',
                description: made && typeof made.name === 'string' ? `${made.name} was created. Seat its members from Offices.` : undefined,
            });
            setAsk(null);
            await after();
        } catch (err) {
            setRefusal(refusalWords(err, "The Justice setting wasn't changed. Try again."));
        } finally {
            setBusy(false);
        }
    };

    const setRemoval = async (next: boolean) => {
        if (!setup) return;
        try {
            await rpcAction('gov:set_justice_mode', { mode: setup.mode, hearsRemoval: next });
            await after();
        } catch (err) {
            addToast('Removal from office was not changed', null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
            throw err;
        }
    };

    const cancel = () => { if (!busy) { setAsk(null); setRefusal(null); } };

    return (
        <div className="@container flex flex-col gap-3" data-testid="justice-mode-setting">
            <div>
                {/* Dim on purpose: a setting's label inside the module's card, as moduleSettings draws its own; not the card's header. */}
                <MonoLabel as="h4" size="xs" tone="accent" weight="bold">Justice</MonoLabel>
                <p className="mt-1.5 text-[12px] leading-[1.55] text-mute">How a case is decided, if at all. Off is the default and a good answer.</p>
            </div>
            {read.status === 'loading' && <BlockSkeleton rows={3} label="Reading the Justice setting" />}
            {read.status === 'error' && (
                <Unavailable words={JUSTICE_UNREAD_WORDS.mode} onRetry={() => void retry()} data-testid="justice-mode-unavailable" />
            )}
            {setup && !setup.saved && (
                <p className="text-[12.5px] leading-[1.5] text-ink-2" data-testid="justice-mode-unsaved">{JUSTICE_WORDS.NO_GOVERNMENT.words}</p>
            )}
            {setup && setup.saved && (
                <>
                    <ModeTable name={`justice-mode-${groupId}`} value={setup.mode} disabled={busy} onPick={(m) => { if (m !== setup.mode) { setRefusal(null); setAsk(m); } }} />
                    {setup.mode !== 'off' && (
                        <Setting
                            density="compact"
                            data-testid="justice-removal"
                            name={REMOVAL_SWITCH.label}
                            explainer={REMOVAL_SWITCH.hint}
                            now=""
                            consequence={{ audience: 'Anyone who may bring a case', gains: 'removal from office as a kind of case' }}
                            lands={[]}
                            checked={setup.hearsRemoval}
                            onChange={setRemoval}
                        />
                    )}
                    <div className="grid gap-4 text-[12px] leading-[1.6] text-mute @[600px]:grid-cols-2" data-testid="justice-mode-foot">
                        <div className="flex flex-col gap-1.5">
                            <MonoLabel size="xs" weight="bold" tone="ok" className="block"><i className="fa-solid fa-plug mr-2 text-[10px]" aria-hidden="true" />Built from offices</MonoLabel>
                            <p>{MODE_FOOT.office}</p>
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <MonoLabel size="xs" weight="bold" tone="faint" className="block"><i className="fa-solid fa-arrow-down-short-wide mr-2 text-[10px]" aria-hidden="true" />Turning it off</MonoLabel>
                            <p>{`${MODE_FOOT.off} They are on conduct records and in the record, and a setting never takes them back.`}</p>
                        </div>
                    </div>
                    <p className="text-[12px] leading-[1.6] text-faint" data-testid="justice-show-trial">{SHOW_TRIAL_WORDS}</p>
                </>
            )}
            {setup && ask !== null && ask !== setup.mode && (
                <Modal
                    open
                    onClose={cancel}
                    tone="warn"
                    size="confirm"
                    eyebrow="Takes effect now"
                    title={ask === 'off' ? 'Turn Justice off' : `Make Justice a ${modeTitle(ask).toLowerCase()}`}
                    persistent
                    footer={(
                        <>
                            <ActionButton variant="ghost" onClick={cancel} disabled={busy}>{`Keep it ${modeTitle(setup.mode).toLowerCase()}`}</ActionButton>
                            <ActionButton variant="primary" onClick={() => { void move(); }} loading={busy} data-testid="justice-mode-confirm">
                                {ask === 'off' ? 'Turn it off' : `Make it a ${modeTitle(ask).toLowerCase()}`}
                            </ActionButton>
                        </>
                    )}
                >
                    <div className="flex flex-col gap-2" data-testid="justice-mode-confirm-body">
                        {moveLines(setup, ask).map((line) => <p key={line}>{line}</p>)}
                        {refusal && <Banner tone="risk" variant="boxed" title={refusal} data-testid="justice-mode-refusal" />}
                    </div>
                </Modal>
            )}
        </div>
    );
}

const HEADS = ['Mode', 'How a case is decided', 'Offices it creates', 'What it demands'] as const;
const ROW_GRID = '@[600px]:grid @[600px]:grid-cols-[22px_136px_minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,.85fr)] @[600px]:gap-3';

/**
 * 24q's three rows as ONE native radio group (arrows move, Tab leaves): from a 600px slot the drawn table (the radio, the
 * mode, then its three facts as columns, what it demands headed in risk), narrower each row stacks with its facts named.
 * The chosen row is the server's mode; a pick (Space or a click, never an arrow) asks first and moves nothing by itself.
 */
function ModeTable({ name, value, disabled, onPick }: { name: string; value: GovJusticeSetup['mode']; disabled: boolean; onPick: (m: JusticeMode) => void }) {
    const { group, deliberate } = useDeliberatePick();
    return (
        <fieldset className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel-2 p-0" data-testid="justice-mode-table" {...group}>
            <legend className="sr-only">Justice mode</legend>
            <div aria-hidden="true" className={cx('hidden border-b border-line-2 bg-chrome/50 px-3.5 py-2', ROW_GRID)}>
                <span />
                {HEADS.map((h) => (
                    <MonoLabel key={h} size="xs" weight="bold" tone={h === 'What it demands' ? 'risk' : 'faint'}>{h}</MonoLabel>
                ))}
            </div>
            <div className="divide-y divide-line-2">
                {MODE_ROWS.map((row) => {
                    const checked = row.mode === value;
                    const id = `${name}-${row.mode}`;
                    return (
                        <label
                            key={row.mode}
                            htmlFor={id}
                            data-mode={row.mode}
                            data-checked={checked || undefined}
                            className={cx(
                                'group/mode flex cursor-pointer flex-col gap-2 px-3.5 py-3 transition-colors duration-150 @[600px]:items-center',
                                ROW_GRID,
                                'hover:bg-well data-checked:bg-accent-soft/50',
                                'has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent-line',
                                disabled && 'pointer-events-none',
                            )}
                        >
                            <input id={id} type="radio" name={name} value={row.mode} checked={checked} disabled={disabled} onChange={() => { if (deliberate()) onPick(row.mode); }} className="sr-only" />
                            <span className="flex items-center gap-3 @[600px]:contents">
                                <span aria-hidden="true" className={cx('inline-flex size-4 flex-none rounded-full border transition-[border-width,border-color] duration-150', checked ? 'border-[5px] border-accent' : 'border-line-strong')} />
                                <span className="flex min-w-0 flex-col gap-1">
                                    <span className="text-[13px] font-semibold leading-[1.2] text-ink">{row.title}</span>
                                    <MonoLabel size="xs" tone={row.mode === 'off' ? 'accent' : 'faint'}>{row.tag}</MonoLabel>
                                </span>
                            </span>
                            <Fact label={HEADS[1]} className="text-ink-2">{row.how}</Fact>
                            <Fact label={HEADS[2]}>{row.offices}</Fact>
                            <Fact label={HEADS[3]} risk={row.demands.risk}>
                                {row.demands.lead && <b className="font-semibold text-risk">{`${row.demands.lead} `}</b>}
                                {row.demands.words}
                            </Fact>
                        </label>
                    );
                })}
            </div>
        </fieldset>
    );
}

function Fact({ label, risk = false, className = '', children }: { label: string; risk?: boolean; className?: string; children: React.ReactNode }) {
    return (
        <span className={cx('block pl-7 text-[12px] leading-[1.5] @[600px]:pl-0', risk ? 'text-risk-soft' : 'text-mute', className)}>
            <MonoLabel size="xs" tone={risk ? 'risk' : 'faint'} className="mb-0.5 block @[600px]:hidden">{label}</MonoLabel>
            {children}
        </span>
    );
}
