import React, { useMemo, useState } from 'react';
import type { HydratedOperation, MemberChipData } from '../../../../types';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, FilterBar, Field, MemberChip, MonoLabel, Pager, SkeletonRows, TextInput, usePagedRows, usePageSize } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { grouped } from '../../../shared/ui/surface/filterKit';
import Panel from '../../../shared/ui/surface/Panel';
import AwardIcon from '../../../common/AwardIcon';
import CitationField from '../../../modals/CitationField';
import { ReputationStepper, RibbonPreview, RibbonSwatches } from '../../../common/AwardRibbon';
import { ribbonText } from '../../../common/awardRibbonSkin';
import {
    AWARD_ISSUE_CAP, AWARD_WORDS, awardNameOf, reputationValueFromText, type AwardRibbon, type IssueAwardsResult, type OpAwardCatalogueRow, type OperationAwards,
} from '../../../../lib/awards';
import { citationProblem } from '../../../../lib/commendations';
import { OPS_GLANCE, OPS_SEARCH_AT, useHeadingRef } from '../opsLists';
import { DebriefPanel, QuietLine } from './debriefParts';
import { announceDetailChanged, refusalWords } from './debriefClient';
import { seatLogStateOf } from './debriefModel';
import type { AwardsRead } from './useOperationAwards';
import {
    AWARD_COPY, AWARDS_PANEL_ID, awardRecipients, citationOffered, draftValue, elementsOf, flewIsKnown, holdersOf, issuedLines, issuedTotal, issuedWords, issueWords, nominatedByWords, runningLine,
    type AwardDraft, type AwardRecipient,
} from './awardsModel';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const FIELD_LABEL = 'tracking-[0.14em]';
const PICKER_ID = 'debrief-awards-who';
const FIRST_VALUE = '5';

type IssueMode = 'nominated' | 'all' | 'element';

/** The chip's person, from the operation's own roster (a chip with only an id resolves through the roster the viewer holds). */
const personOn = (op: HydratedOperation, id: number): MemberChipData | null => {
    const p = op.participants.find((x) => x.userId === id);
    return p?.user ? { id, name: p.user.name, avatarUrl: p.user.avatarUrl } : null;
};

/**
 * AWARDS & REPUTATION: beside the ledger, in place, no dialog. Make a commendation (name, ribbon, what it is worth) or reuse one
 * from the org's catalogue, pick who it goes to, press Issue. The caller draws this only for a holder of admin:award:commendation
 * on the host's concluded operation (DebriefPhase), and an ally's guests are never offered. A person presses Issue: nothing here
 * awards on its own. Once the debrief has locked it is the list of what was issued.
 */
export default function AwardsPanel({ operation, read }: { operation: HydratedOperation; read: AwardsRead }) {
    return (
        <section aria-labelledby={AWARDS_PANEL_ID} className="@container/awards flex min-w-0 flex-col gap-3.5" data-testid="awards-panel">
            <MonoLabel as="h3" id={AWARDS_PANEL_ID} tabIndex={-1} size="xs" weight="bold" tone="accent" className="tracking-[0.18em] outline-hidden">Awards &amp; reputation</MonoLabel>
            {read.status === 'ok'
                ? <AwardsBody key={operation.id} operation={operation} data={read.data} />
                : (
                    <Panel padding="sm" data-testid="awards-not-read">
                        {read.status === 'unavailable'
                            ? <QuietLine icon="fa-circle-exclamation">{AWARD_COPY.unavailable}</QuietLine>
                            : (
                                // The card holds its bars' height (three 12px rows) from its first frame: a quick answer never grows an empty card.
                                <div className="min-h-15">
                                    <SkeletonRows rows={3} ragged label={AWARD_COPY.reading} delay={SKELETON_DELAY_MS} />
                                </div>
                            )}
                    </Panel>
                )}
        </section>
    );
}

function AwardsBody({ operation, data }: { operation: HydratedOperation; data: OperationAwards }) {
    const { clientRoleId } = useMembers();
    const { currentUser } = useAuth();
    if (!data.open) {
        return (
            <>
                <p className="text-[12px] text-dim" data-testid="awards-locked">{AWARD_COPY.locked}</p>
                <Issued operation={operation} data={data} />
            </>
        );
    }
    // A Client is never offered, by the role id: a role that cannot be placed offers nobody, and says so rather than "none flew".
    // The one pressing is never offered either, so a viewer who cannot be placed offers nobody too.
    if (typeof clientRoleId !== 'number' || !currentUser) {
        return <Panel padding="sm" data-testid="awards-not-read"><QuietLine icon="fa-circle-exclamation">{AWARD_COPY.unavailable}</QuietLine></Panel>;
    }
    return <AwardsForm operation={operation} data={data} clientRoleId={clientRoleId} meId={currentUser.id} />;
}

function AwardsForm({ operation, data, clientRoleId, meId }: { operation: HydratedOperation; data: OperationAwards; clientRoleId: number; meId: number }) {
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const [name, setName] = useState('');
    const [ribbon, setRibbon] = useState<AwardRibbon>('accent');
    const [valueText, setValueText] = useState(FIRST_VALUE);
    const [catalogue, setCatalogue] = useState(false);
    const [picked, setPicked] = useState<OpAwardCatalogueRow | null>(null);
    const [typed, setTyped] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [dropping, setDropping] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ tone: 'ok' | 'risk'; text: string } | null>(null);

    const recipients = useMemo(() => awardRecipients(operation, data.nominations, clientRoleId, meId), [operation, data.nominations, clientRoleId, meId]);
    const nominatedIds = useMemo(() => recipients.filter((r) => r.nominations.length > 0).map((r) => r.userId), [recipients]);
    const flewIds = useMemo(() => recipients.filter((r) => r.flew).map((r) => r.userId), [recipients]);
    const nominatedKey = nominatedIds.join(',');
    const reading = seatLogStateOf(operation) === 'reading';
    // Nominated start selected, as drawn. Seeded once per set of nominations (previous-value sync during render), so a re-read
    // never takes a choice back, and a nomination that has closed or been dropped leaves the selection with it.
    const [seed, setSeed] = useState<string | null>(null);
    const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set<number>());
    const [mode, setMode] = useState<IssueMode | null>(null);
    if (!reading && seed !== nominatedKey) {
        setSeed(nominatedKey);
        setSelected(seed === null ? new Set(nominatedIds) : new Set([...selected].filter((id) => recipients.some((r) => r.userId === id))));
        if (seed === null && nominatedIds.length > 0) setMode('nominated');
    }

    const draft: AwardDraft = picked
        ? { kind: 'pick', row: picked }
        : { kind: 'make', name, ribbon, value: reputationValueFromText(valueText), catalogue };
    const value = draftValue(draft);
    const holders = holdersOf(draft, data.awards);
    const citation = typed ?? citationOffered(data, selected);
    const issueTo = recipients.filter((r) => selected.has(r.userId) && !holders.has(r.userId));
    const running = runningLine(issueTo.length, value);
    const pressTotal = (value ?? 0) * issueTo.length;

    const toggle = (ids: readonly number[], on: boolean) => {
        setSelected((was) => {
            const next = new Set(was);
            for (const id of ids) {
                if (on) next.add(id);
                else next.delete(id);
            }
            return next;
        });
    };

    const pick = (row: OpAwardCatalogueRow) => {
        setPicked((was) => (was?.id === row.id ? null : row));
        setNotice(null);
    };

    /** The press's refusal in the server's words, before the server is asked; null when it would go. */
    const problem = (): string | null => {
        if (!picked) {
            try { awardNameOf(name); } catch (e) { return (e as Error).message; }
            if (value === null) return AWARD_WORDS.value;
        }
        if (issueTo.length === 0) return AWARD_WORDS.pickMembers;
        return citationProblem(citation);
    };

    const issue = async () => {
        const stop = problem();
        if (stop) {
            setNotice({ tone: 'risk', text: stop });
            return;
        }
        setBusy(true);
        setNotice(null);
        const sum = { awarded: 0, already: 0, skipped: 0, nominationsLeftOpen: false };
        try {
            const ids = issueTo.map((r) => r.userId);
            // One press of the server takes at most 100 members; a made award finds its own row on the next.
            for (let i = 0; i < ids.length; i += AWARD_ISSUE_CAP) {
                const memberIds = ids.slice(i, i + AWARD_ISSUE_CAP);
                const nominationIds = data.nominations.filter((n) => memberIds.includes(n.memberId)).map((n) => n.id);
                const r = await rpcAction('operation:issue_awards', {
                    operationId: operation.id,
                    ...(picked ? { commendationId: picked.id } : { make: { name, ribbon, value, catalogue } }),
                    memberIds,
                    citation,
                    nominationIds,
                }) as IssueAwardsResult;
                sum.awarded += r.awarded;
                sum.already += r.already;
                sum.skipped += r.skipped;
                sum.nominationsLeftOpen = sum.nominationsLeftOpen || r.nominationsLeftOpen;
            }
            setNotice({ tone: 'ok', text: issuedWords(sum) });
            setName('');
            setPicked(null);
            setTyped(null);
            setCatalogue(false);
            setValueText(FIRST_VALUE);
            setRibbon('accent');
            setSelected(new Set());
            setMode(null);
        } catch (e) {
            setNotice({ tone: 'risk', text: sum.awarded > 0 ? `${issuedWords(sum)} ${refusalWords(e)}` : refusalWords(e) });
        } finally {
            setBusy(false);
            announceDetailChanged(operation.id);
        }
    };

    const drop = async (r: AwardRecipient) => {
        const ok = await confirm({ title: `Drop the nomination of ${r.name}?`, message: 'It cannot be made again once the operation has closed.', confirmText: 'Drop', variant: 'warning' });
        if (!ok) return;
        setDropping(String(r.userId));
        setNotice(null);
        try {
            for (const n of r.nominations) await rpcAction('operation:drop_nomination', { operationId: operation.id, nominationId: n.id });
            toggle([r.userId], false);
        } catch (e) {
            setNotice({ tone: 'risk', text: refusalWords(e) });
        } finally {
            setDropping(null);
            announceDetailChanged(operation.id);
        }
    };

    const preview = picked ? picked.name : name.trim() || 'New award';
    return (
        <>
            <MakeCard
                data={data}
                preview={preview}
                ribbon={picked ? picked.ribbon : ribbon}
                picked={picked}
                name={name}
                valueText={valueText}
                catalogue={catalogue}
                busy={busy}
                onName={setName}
                onRibbon={setRibbon}
                onValue={setValueText}
                onCatalogue={setCatalogue}
                onPick={pick}
            />
            <DebriefPanel title="Issue to" data-testid="awards-issue-to">
                {reading ? <SkeletonRows rows={4} bar="h-9" label={AWARD_COPY.reading} delay={SKELETON_DELAY_MS} /> : (
                    <Picker
                        operation={operation}
                        rows={recipients}
                        selected={selected}
                        holders={holders}
                        mode={mode}
                        nominatedIds={nominatedIds}
                        flewIds={flewIds}
                        busy={busy}
                        dropping={dropping}
                        onMode={(next) => {
                            setMode(next);
                            if (next === 'nominated') setSelected(new Set(nominatedIds));
                            if (next === 'all') setSelected(new Set(flewIds));
                        }}
                        onToggle={toggle}
                        onDrop={(r) => { void drop(r); }}
                    />
                )}
                <div className="mt-[15px]">
                    <CitationField
                        value={citation}
                        onChange={setTyped}
                        disabled={busy}
                        hint={data.citationPrefill === null ? AWARD_WORDS.citationShows : undefined}
                    />
                </div>
                <div className="mt-[15px] flex flex-wrap items-center gap-x-3 gap-y-3 border-t border-line-2 pt-[15px]">
                    <div className="min-w-0" data-testid="awards-running">
                        <MonoLabel as="div" size="sm" weight="bold" tone="accent" className="tabular-nums">{running.selected}</MonoLabel>
                        <MonoLabel as="div" size="xs" tone="faint" className="mt-[7px] tabular-nums">{running.each}</MonoLabel>
                    </div>
                    <span className="flex-1" aria-hidden="true" />
                    <ActionButton icon={<i className="fa-solid fa-medal" />} loading={busy} onClick={() => { void issue(); }} data-testid="awards-issue" className="max-sm:w-full">
                        {issueWords(issueTo.length)}
                    </ActionButton>
                </div>
                {notice && <p role={notice.tone === 'risk' ? 'alert' : 'status'} className={cx('mt-2.5 text-[12px] leading-snug', notice.tone === 'risk' ? 'text-risk' : 'text-ok')} data-testid="awards-notice">{notice.text}</p>}
            </DebriefPanel>
            {data.awards.length > 0 && <Issued operation={operation} data={data} />}
            <WhereItGoes total={issuedTotal(data.awards) + pressTotal} />
        </>
    );
}

// ── Make one, or reuse one ───────────────────────────────────────────────────────────────────────

function MakeCard({ data, preview, ribbon, picked, name, valueText, catalogue, busy, onName, onRibbon, onValue, onCatalogue, onPick }: {
    data: OperationAwards;
    preview: string;
    ribbon: AwardRibbon;
    picked: OpAwardCatalogueRow | null;
    name: string;
    valueText: string;
    catalogue: boolean;
    busy: boolean;
    onName: (v: string) => void;
    onRibbon: (v: AwardRibbon) => void;
    onValue: (v: string) => void;
    onCatalogue: (v: boolean) => void;
    onPick: (row: OpAwardCatalogueRow) => void;
}) {
    const [allShown, setAllShown] = useState(false);
    const chips = allShown ? data.catalogue : data.catalogue.slice(0, OPS_GLANCE);
    return (
        <Panel tone="accent" padding="sm" data-testid="awards-make">
            <div className="flex flex-col items-center gap-[18px] @min-[26rem]/awards:flex-row @min-[26rem]/awards:items-start">
                <RibbonPreview name={preview} ribbon={ribbon} icon={picked?.icon} imageUrl={picked?.imageUrl} />
                {picked ? (
                    <div className="flex w-full min-w-0 flex-1 flex-col gap-2" data-testid="awards-picked">
                        <MonoLabel size="xs" tone="faint" weight="bold" className={FIELD_LABEL}>From the catalogue</MonoLabel>
                        <p className="text-[14px] font-semibold text-ink break-words">{picked.name}</p>
                        {picked.description && <p className="text-[12px] leading-relaxed text-mute">{picked.description}</p>}
                        <p className="font-mono text-[12px] font-bold tabular-nums text-accent">+{grouped(picked.reputationValue)} member rep</p>
                        <button type="button" onClick={() => onPick(picked)} className={cx('self-start font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-accent hover:text-accent-hover rounded-sm', FOCUS)}>
                            Make a new one
                        </button>
                    </div>
                ) : (
                    <div className="flex w-full min-w-0 flex-1 flex-col gap-[13px]">
                        <Field label="Award name">
                            <TextInput value={name} onChange={(e) => onName(e.target.value)} disabled={busy} placeholder="Held the Screen" data-testid="award-name" />
                        </Field>
                        <div className="flex flex-wrap gap-x-[14px] gap-y-3">
                            <div className="min-w-[140px] flex-1">
                                <MonoLabel as="div" size="xs" tone="faint" weight="bold" className={cx(FIELD_LABEL, 'mb-[9px]')}>Ribbon</MonoLabel>
                                <RibbonSwatches value={ribbon} onChange={onRibbon} disabled={busy} />
                            </div>
                            <div className="w-[124px] flex-none max-sm:w-[156px]">
                                <MonoLabel as="div" size="xs" tone="faint" weight="bold" className={cx(FIELD_LABEL, 'mb-[9px]')}>Member rep</MonoLabel>
                                <ReputationStepper value={valueText} onChange={onValue} disabled={busy} />
                            </div>
                        </div>
                        <div role="group" aria-label="Where this award lives" className="flex flex-wrap gap-[7px]">
                            <ScopeChip on={!catalogue} onPress={() => onCatalogue(false)} testId="award-this-op">This op only</ScopeChip>
                            {/* Its own permission: drawn only for a catalogue holder, hidden for anyone else. */}
                            {data.mayCatalogue && <ScopeChip on={catalogue} onPress={() => onCatalogue(true)} testId="award-catalogue">Add to org catalogue</ScopeChip>}
                        </div>
                    </div>
                )}
            </div>
            {data.catalogue.length > 0 && (
                <div className="mt-[15px] border-t border-accent-line pt-[15px]" data-testid="awards-catalogue">
                    <MonoLabel as="div" size="xs" tone="faint" weight="bold" className={FIELD_LABEL}>Or reuse from the org&apos;s catalogue</MonoLabel>
                    <ul className="mt-[11px] flex flex-wrap gap-[7px]">
                        {chips.map((c) => (
                            <li key={c.id} className="min-w-0 max-w-full">
                                <button
                                    type="button"
                                    aria-pressed={picked?.id === c.id}
                                    onClick={() => onPick(c)}
                                    className={cx(
                                        'flex min-w-0 max-w-full items-center gap-2 rounded-[7px] border bg-ground px-2.5 py-[9px] text-[11px] font-medium text-ink-2 max-sm:min-h-11 motion-safe:transition-colors duration-150 hover:border-accent-line',
                                        picked?.id === c.id ? 'border-accent' : 'border-line',
                                        FOCUS,
                                    )}
                                >
                                    <AwardIcon imageUrl={c.imageUrl} icon={c.icon} fallbackIcon="fa-solid fa-medal" className={cx('max-h-3.5 max-w-3.5 text-[10px]', ribbonText(c.ribbon))} />
                                    <span className="min-w-0 truncate">{c.name}</span>
                                    <span className="flex-none font-mono text-[9px] tabular-nums text-dim">+{grouped(c.reputationValue)}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {data.catalogue.length > OPS_GLANCE && (
                        <button type="button" aria-expanded={allShown} onClick={() => setAllShown((v) => !v)} className={cx('mt-[11px] font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-accent hover:text-accent-hover rounded-sm', FOCUS)}>
                            {allShown ? 'Show fewer' : `All ${grouped(data.catalogue.length)} →`}
                        </button>
                    )}
                </div>
            )}
        </Panel>
    );
}

function ScopeChip({ on, onPress, testId, children }: { on: boolean; onPress: () => void; testId: string; children: React.ReactNode }) {
    return (
        <button
            type="button"
            aria-pressed={on}
            onClick={onPress}
            data-testid={testId}
            className={cx(
                'rounded-md border px-[9px] py-2 font-mono text-[9px] uppercase tracking-[0.1em] max-sm:min-h-11 motion-safe:transition-colors duration-150',
                on ? 'border-accent bg-accent font-bold text-on-accent' : 'border-line font-semibold text-mute hover:text-ink-2',
                FOCUS,
            )}
        >
            {children}
        </button>
    );
}

// ── Who it goes to ───────────────────────────────────────────────────────────────────────────────

function Picker({ operation, rows, selected, holders, mode, nominatedIds, flewIds, busy, dropping, onMode, onToggle, onDrop }: {
    operation: HydratedOperation;
    rows: readonly AwardRecipient[];
    selected: ReadonlySet<number>;
    holders: ReadonlySet<number>;
    mode: IssueMode | null;
    nominatedIds: readonly number[];
    flewIds: readonly number[];
    busy: boolean;
    dropping: string | null;
    onMode: (next: IssueMode) => void;
    onToggle: (ids: readonly number[], on: boolean) => void;
    onDrop: (row: AwardRecipient) => void;
}) {
    const [whole, setWhole] = useState(false);
    const [term, setTerm] = useState('');
    const [pageSize, setPageSize] = usePageSize('ops.awards');
    const t = term.trim().toLowerCase();
    const shown = useMemo(() => (t ? rows.filter((r) => r.name.toLowerCase().includes(t)) : rows), [rows, t]);
    const paged = usePagedRows(shown as AwardRecipient[], pageSize, t);
    const headRef = useHeadingRef(PICKER_ID);
    const elements = useMemo(() => elementsOf(rows), [rows]);
    const known = flewIsKnown(operation);
    if (rows.length === 0) return <QuietLine>{AWARD_COPY.nobodyToOffer}</QuietLine>;
    return (
        <div id={PICKER_ID} tabIndex={-1} className="outline-hidden">
            <div role="group" aria-label="Issue to" className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
                {nominatedIds.length > 0 && <PresetLink on={mode === 'nominated'} onPress={() => onMode('nominated')} testId="awards-preset-nominated">Nominated ({grouped(nominatedIds.length)})</PresetLink>}
                {/* The seat log could not vouch for who flew: this is the roster, and it says so. */}
                <PresetLink on={mode === 'all'} onPress={() => onMode('all')} testId="awards-preset-all">{known ? 'All who flew' : 'Everyone on the roster'} ({grouped(flewIds.length)})</PresetLink>
                {elements.length > 0 && <PresetLink on={mode === 'element'} onPress={() => onMode('element')} testId="awards-preset-element">By element</PresetLink>}
            </div>
            {mode === 'element' && (
                <ul className="mt-3 flex flex-wrap gap-[7px]" data-testid="awards-elements">
                    {elements.map((e) => {
                        const all = e.memberIds.every((id) => selected.has(id));
                        return (
                            <li key={e.element}>
                                <ScopeChip on={all} onPress={() => onToggle(e.memberIds, !all)} testId={`awards-element-${e.element}`}>{e.element} ({grouped(e.memberIds.length)})</ScopeChip>
                            </li>
                        );
                    })}
                </ul>
            )}
            {whole && (rows.length > OPS_SEARCH_AT || term !== '') && (
                <FilterBar
                    label="Find a member to award"
                    className="mt-3"
                    search={{ value: term, onChange: setTerm, placeholder: 'Name', label: 'Find a member' }}
                    count={{ shown: shown.length, total: rows.length, noun: 'members', nounOne: 'member', narrowedOnly: true }}
                    onClearAll={() => setTerm('')}
                />
            )}
            {shown.length === 0 ? <p className="mt-3 text-[12.5px] text-dim">Nobody matches.</p> : (
                <ul key={whole ? paged.page : 'glance'} className="mt-3.5 grid grid-cols-1 gap-2 @min-[26rem]/awards:grid-cols-2 motion-safe:animate-rise" aria-label="Members">
                    {(whole ? paged.rows : rows.slice(0, OPS_GLANCE)).map((r) => (
                        <RecipientRow
                            key={r.userId}
                            row={r}
                            on={selected.has(r.userId) && !holders.has(r.userId)}
                            holds={holders.has(r.userId)}
                            busy={busy}
                            dropping={dropping === String(r.userId)}
                            onToggle={(on) => onToggle([r.userId], on)}
                            onDrop={() => onDrop(r)}
                        />
                    ))}
                </ul>
            )}
            {/* Pass 1l: six, nominated first, then the rest on a press. A pick further down is still counted in the running line. */}
            {rows.length > OPS_GLANCE && (
                <button
                    type="button"
                    aria-expanded={whole}
                    onClick={() => setWhole((v) => !v)}
                    data-testid="awards-more"
                    className={cx('mt-3 rounded-sm font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-accent hover:text-accent-hover max-sm:min-h-11', FOCUS)}
                >
                    {whole ? 'Show fewer' : `+ ${grouped(rows.length - OPS_GLANCE)} more`}
                </button>
            )}
            {whole && shown.length > 0 && paged.pages > 1 && (
                <Pager
                    page={paged.page}
                    pages={paged.pages}
                    total={paged.total}
                    noun="members"
                    nounOne="member"
                    onPage={paged.setPage}
                    size={pageSize}
                    onSize={setPageSize}
                    focusRef={headRef}
                    label="Members to award, pages"
                    className="mt-3"
                />
            )}
        </div>
    );
}

function PresetLink({ on, onPress, testId, children }: { on: boolean; onPress: () => void; testId: string; children: React.ReactNode }) {
    return (
        <button
            type="button"
            aria-pressed={on}
            onClick={onPress}
            data-testid={testId}
            className={cx('rounded-sm py-1 font-mono text-[9.5px] font-medium uppercase tracking-[0.1em] tabular-nums max-sm:min-h-11 motion-safe:transition-colors duration-150', on ? 'text-accent' : 'text-dim hover:text-ink-2', FOCUS)}
        >
            {children}
        </button>
    );
}

function RecipientRow({ row, on, holds, busy, dropping, onToggle, onDrop }: {
    row: AwardRecipient;
    on: boolean;
    holds: boolean;
    busy: boolean;
    dropping: boolean;
    onToggle: (on: boolean) => void;
    onDrop: () => void;
}) {
    const { memberById } = useMembers();
    const nominated = row.nominations.length > 0;
    return (
        <li
            data-testid="award-recipient"
            data-member={row.userId}
            onClick={holds || busy ? undefined : () => onToggle(!on)}
            className={cx(
                'flex min-w-0 items-center gap-2.5 rounded-[9px] border px-3 py-[11px] motion-safe:transition-colors duration-150',
                !holds && 'cursor-pointer',
                on ? 'border-accent-line bg-accent-soft' : 'border-line bg-ground hover:border-line-strong',
            )}
        >
            {holds ? (
                <i className="fa-solid fa-circle-check flex-none text-[13px] text-ok" aria-hidden="true" />
            ) : (
                <label className="-m-1.5 grid flex-none cursor-pointer place-items-center p-1.5 max-sm:min-h-11 max-sm:min-w-11" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" className="peer sr-only" checked={on} disabled={busy} onChange={(e) => onToggle(e.target.checked)} aria-label={`Award ${row.name}`} />
                    <i className={cx(on ? 'fa-solid fa-square-check text-accent' : 'fa-regular fa-square text-faint', 'rounded-[3px] text-[13px] peer-focus-visible:outline-solid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-line')} aria-hidden="true" />
                </label>
            )}
            <span className="min-w-0 flex-1">
                <MemberChip userId={row.userId} person={{ id: row.userId, name: row.name, avatarUrl: row.avatarUrl }} density="inline" link="none" peek={false} className="min-w-0" />
                <span className={cx('mt-1 block truncate font-mono text-[9px] uppercase tracking-[0.04em]', nominated ? 'text-accent' : 'text-dim')}>
                    {holds ? 'Holds this award' : nominated ? nominatedByWords(row, (id) => memberById.get(id)?.name ?? null) : row.where || 'No seat'}
                </span>
                {row.nominations.map((n) => <span key={n.id} className="mt-1 block text-[11px] leading-snug text-mute break-words">{n.why}</span>)}
            </span>
            {row.nominations.length > 0 && (
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDrop(); }}
                    disabled={busy || dropping}
                    aria-label={`Drop the nomination of ${row.name}`}
                    data-testid="award-drop"
                    className={cx('flex-none self-start rounded-sm font-mono text-[9px] uppercase tracking-[0.1em] text-dim hover:text-risk max-sm:min-h-11 max-sm:px-2', FOCUS)}
                >
                    Drop
                </button>
            )}
        </li>
    );
}

// ── What was issued, and where reputation goes ───────────────────────────────────────────────────

function Issued({ operation, data }: { operation: HydratedOperation; data: OperationAwards }) {
    const lines = issuedLines(data.awards);
    return (
        <DebriefPanel title="Issued from this operation" data-testid="awards-issued">
            {lines.length === 0 ? <QuietLine>{AWARD_COPY.noneIssued}</QuietLine> : (
                <ul className="flex flex-col gap-3">
                    {lines.map((l) => (
                        <li key={l.key} className="flex min-w-0 items-start gap-2.5">
                            <i className={cx('fa-solid fa-medal mt-[3px] flex-none text-[12px]', ribbonText(l.ribbon))} aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <p className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] font-semibold text-ink">
                                    <span className="min-w-0 break-words">{l.name}</span>
                                    <span className="font-mono text-[10px] font-bold tabular-nums text-accent">+{grouped(l.value)}</span>
                                </p>
                                <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                                    {l.memberIds.map((id) => <li key={id} className="min-w-0"><MemberChip userId={id} person={personOn(operation, id)} density="inline" /></li>)}
                                    {l.gone > 0 && <li className="text-[12px] text-dim">{l.gone === 1 ? '1 member has left' : `${grouped(l.gone)} members have left`}</li>}
                                </ul>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </DebriefPanel>
    );
}

function WhereItGoes({ total }: { total: number }) {
    return (
        <DebriefPanel title="Where reputation goes" data-testid="awards-where">
            <div className="flex flex-wrap gap-3">
                <div className="min-w-[190px] flex-1 rounded-[10px] border border-ok/28 bg-ok/5 px-3.5 py-[13px]">
                    <MonoLabel as="div" size="xs" tone="ok" weight="bold" className="tracking-[0.12em]">Member reputation · internal</MonoLabel>
                    <div className="mt-[11px] flex items-baseline gap-2">
                        <span className="font-mono text-[20px] font-bold leading-none tabular-nums text-ok" data-testid="awards-where-total">+{grouped(total)}</span>
                        <MonoLabel size="xs" tone="faint">This op</MonoLabel>
                    </div>
                    <p className="mt-2.5 text-[11px] leading-normal text-mute text-pretty">Only the member sees their total.</p>
                </div>
                <div className="min-w-[190px] flex-1 rounded-[10px] border border-line bg-ground px-3.5 py-[13px]">
                    <MonoLabel as="div" size="xs" tone="dim" weight="bold" className="tracking-[0.12em]">Client reputation · public</MonoLabel>
                    <div className="mt-[11px] font-mono text-[15px] font-bold leading-[20px] text-mute">Unchanged</div>
                    <p className="mt-2.5 text-[11px] leading-normal text-mute text-pretty">Only clients rating real service requests move this.</p>
                </div>
            </div>
        </DebriefPanel>
    );
}

// ── 9g's rail ────────────────────────────────────────────────────────────────────────────────────

/**
 * NOMINATED DURING THE OP: who command named on the wall and why, and the way to the panel. For the award holder alone, as the
 * panel is: `operation:get_awards` is theirs. Nothing to act on and nothing issued on a locked debrief draws nothing.
 */
export function NominatedRail({ operation, read, onIssue }: { operation: HydratedOperation; read: AwardsRead; onIssue: () => void }) {
    const { currentUser } = useAuth();
    if (read.status === 'off') return null;
    if (read.status !== 'ok') {
        return (
            <DebriefPanel title="Nominated during the op" dense data-testid="nominated-rail">
                {read.status === 'unavailable'
                    ? <QuietLine icon="fa-circle-exclamation">{AWARD_COPY.unavailable}</QuietLine>
                    : <SkeletonRows rows={2} ragged label={AWARD_COPY.reading} delay={SKELETON_DELAY_MS} />}
            </DebriefPanel>
        );
    }
    const { data } = read;
    if (!data.open && data.awards.length === 0) return null;
    // Once locked nothing can be issued or dropped, so nothing is shown as waiting. The holder's own nomination is not theirs to act on, or to read: the nominated are told nothing.
    const waiting = data.open ? data.nominations.filter((n) => n.memberId !== currentUser?.id) : [];
    return (
        <Panel tone="accent" padding="none" as="section" aria-label="Nominated during the op" data-testid="nominated-rail">
            <div className="px-[17px] py-4">
                <MonoLabel as="h2" size="xs" weight="bold" tone="accent" className="tracking-[0.18em]">Nominated during the op</MonoLabel>
                {waiting.length === 0 ? (
                    data.open && <p className="mt-[13px] text-[12px] text-mute" data-testid="nominated-none">{AWARD_COPY.noNominations}</p>
                ) : (
                    <ul className="mt-[13px] flex flex-col gap-[9px]">
                        {waiting.map((n) => (
                            <li key={n.id} className="flex min-w-0 items-center gap-2.5 rounded-[9px] border border-line bg-ground px-3 py-[11px]" data-testid="nominated-row">
                                <i className="fa-solid fa-medal flex-none text-[12px] text-accent" aria-hidden="true" />
                                <div className="min-w-0 flex-1">
                                    <MemberChip userId={n.memberId} person={personOn(operation, n.memberId)} density="inline" className="min-w-0" />
                                    <p className="mt-1.5 font-mono text-[9px] leading-[1.4] text-mute break-words">{n.why}</p>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
                <ActionButton icon={<i className="fa-solid fa-medal" />} onClick={onIssue} className="mt-[13px] w-full" data-testid="issue-awards-pay">
                    {!data.open ? 'See the awards' : operation.tracksUec ? 'Issue awards & pay' : 'Issue awards'}
                </ActionButton>
            </div>
        </Panel>
    );
}
