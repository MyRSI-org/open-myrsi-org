import React, { useState } from 'react';
import { ActionButton, Banner, ChoiceCard, Modal, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { FinanceBooks, FinanceBlock, RoleDetails, RolePermissionsPreview } from '../../../../types';
import { withViewTransition } from '../../../../lib/motion';
import type { FinanceRead } from '../useFinanceRead';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { refusalWords } from '../../admin/console/people/refusal';
import { PRESET_WORDS, presetGrants, presetSteps, readingSetLine, type Preset } from './accountsModel';
import RulePanel from './RulePanel';
import { previewRefusal, saveRefusal, type Refusal } from './booksRefusal';

/**
 * 1m — who sees the money. Three presets: Open books gives the Member set finance:view; Summary only and Officers only
 * take it away, and differ by one server-side switch (`finance:set_books_summary`; presetSteps says what a move writes and
 * in what order). A holder of admin:config:roles changes it through the roles editor's own three actions: the set as it
 * stands (its version), the preview of the change (who it reaches, by name) and the save at THAT read's version, so a set
 * that moved between the read and the preview is stale before Switch is offered, and a stale save, a change that leaves
 * nobody holding a permission or one above the viewer's own set is refused in the roles editor's own words. A move between
 * the two that hold no finance:view changes no permission: its preview asks who on the Member set does not read the
 * ledger, by name. Anyone else reads the card with no control. HOLDERS RIGHT NOW are exact head counts; the other sets
 * that read the ledger are named.
 */
const ok = <T,>(b: FinanceBlock<T>): T | null => (b.state === 'ok' ? b.data : null);

/** What a change means, counted from the preview. Who it reaches differs by what they had and what they will have. */
function reachWords(from: Preset, to: Preset, count: number): string {
    const n = count.toLocaleString('en-GB');
    const verb = (one: string, many: string) => `${n} ${count === 1 ? one : many}`;
    if (to === 'open_books') return `${verb('member gains', 'members gain')} ledger access.`;
    if (from === 'open_books') return to === 'summary_only' ? `${verb('member loses', 'members lose')} ledger access and ${count === 1 ? 'keeps' : 'keep'} totals.` : `${verb('member loses', 'members lose')} ledger access.`;
    return to === 'summary_only' ? `${verb('member gains', 'members gain')} access to totals.` : `${verb('member loses', 'members lose')} access to totals.`;
}

const HOLDER_ROWS: ReadonlyArray<{ key: keyof FinanceBooks['holders']; words: string }> = [
    { key: 'view', words: 'can read the ledger' },
    { key: 'deposit', words: 'can record a deposit' },
    { key: 'approve', words: 'can confirm money moved' },
    { key: 'manage', words: 'can adjust, reverse and settle' },
];


type Change =
    | { stage: 'reading'; to: Preset }
    | { stage: 'ready'; to: Preset; from: Preset; roleId: number; grants: string[]; baseVersion: string; count: number; names: string[]; more: number; refusal: Refusal | null }
    | { stage: 'failed'; to: Preset; message: string };

export default function WhoSeesTheMoney({ books, onSaved }: { books: FinanceRead<FinanceBooks>; onSaved: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [change, setChange] = useState<Change | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<Refusal | null>(null);
    // The preset just saved, drawn at once (the selection moves inside a view transition) while the read still says
    // what it said when the save went: the re-read landing (a new preset) retires it.
    const [switched, setSwitched] = useState<{ to: Preset; over: Preset | null } | null>(null);

    const read = books.read;
    const data = read.status === 'ok' ? read.data : null;
    const member = data ? ok(data.memberSet) : null;
    const readPreset = member?.preset ?? null;

    const panel = (body: React.ReactNode) => (
        <RulePanel id="who-sees" icon="fa-eye" title="Ledger visibility" enter={1}>{body}</RulePanel>
    );
    if (read.status === 'loading') return panel(<BlockSkeleton rows={4} label="Loading ledger visibility" />);
    if (read.status === 'error' || !data) return panel(<Unavailable what="ledger visibility" onRetry={books.retry} />);

    const others = ok(data.otherReadingSets);
    const current: Preset | null = switched && switched.over === readPreset ? switched.to : readPreset;

    const ask = async (to: Preset) => {
        if (!member || to === current) return;
        setSaveError(null);
        setChange({ stage: 'reading', to });
        try {
            const from = current ?? member.preset;
            const details = await rpcAction('admin:get_role_details', { roleId: member.roleId }) as RoleDetails;
            const grants = presetGrants(details.role.permissions, to);
            // A move that changes no permission is previewed as if the set gained the ledger: the answer is who it holds
            // that does not read the ledger, the very people the switch reaches. That preview is never saved.
            const reachOnly = !presetSteps(from, to).includes('set');
            const preview = await rpcAction('admin:preview_role_permissions', { roleId: member.roleId, permissionNames: reachOnly ? presetGrants(grants, 'open_books') : grants }) as RolePermissionsPreview;
            const effect = preview.effects.find((e) => e.permission === 'finance:view');
            setChange({
                stage: 'ready',
                to,
                from,
                roleId: member.roleId,
                grants,
                // The version of the set the grants were built from, never the preview's.
                baseVersion: details.baseVersion,
                count: effect?.affectedCount ?? preview.affected.count,
                names: preview.affected.members.map((m) => m.label),
                more: preview.affected.more,
                refusal: reachOnly ? null : previewRefusal(details, preview, to),
            });
        } catch (err) {
            setChange({ stage: 'failed', to, message: refusalWords(err, 'Try again.') });
        }
    };

    const save = async () => {
        if (!change || change.stage !== 'ready' || change.refusal || saving) return;
        setSaving(true);
        setSaveError(null);
        let setWritten = false;
        try {
            for (const step of presetSteps(change.from, change.to)) {
                if (step === 'set') {
                    await rpcAction('admin:update_role_permissions', { roleId: change.roleId, permissionNames: change.grants, baseVersion: change.baseVersion });
                    setWritten = true;
                } else if (step === 'summary_on') {
                    await rpcAction('finance:set_books_summary', { on: true });
                } else if (setWritten) {
                    // Open books is already true: a switch left on means nothing while the Member set holds finance:view,
                    // and every later move to Officers only turns it off first. So this tidy-up never fails the save.
                    await rpcAction('finance:set_books_summary', { on: false }).catch(() => undefined);
                } else {
                    await rpcAction('finance:set_books_summary', { on: false });
                }
            }
            addToast('Saved', null, '', { variant: 'success', description: PRESET_WORDS[change.to].title });
            const to = change.to;
            withViewTransition(() => {
                setSwitched({ to, over: readPreset });
                setChange(null);
            });
            onSaved();
        } catch (err) {
            // Part-way, the Member set already lost the ledger and the summary did not switch on: Officers only, said so,
            // and the card reads the truth again.
            if (setWritten) {
                setSaveError({ words: "Members no longer have ledger access, but the summary wasn't enabled. Reload and switch again.", stale: true });
                onSaved();
            } else {
                setSaveError(saveRefusal(err));
            }
        } finally {
            setSaving(false);
        }
    };

    const refusal = change?.stage === 'ready' ? change.refusal : null;
    const stale = refusal?.stale === true || saveError?.stale === true;
    const presets: Preset[] = ['open_books', 'summary_only', 'officers_only'];
    return panel(
        <div data-who-sees="" className="min-w-0">
            <div className="grid grid-cols-1 gap-5 @4xl/fin:grid-cols-[minmax(0,1fr)_300px] @4xl/fin:gap-7">
                <div className="min-w-0">
                    {!member ? (
                        <Unavailable what="visibility" onRetry={books.retry} />
                    ) : data.mayChange ? (
                        <ChoiceCard<Preset>
                            name="books-preset"
                            legend="Ledger visibility"
                            hideLegend
                            columns={1}
                            value={current}
                            onChange={(p) => { void ask(p); }}
                            options={presets.map((p) => ({
                                value: p,
                                title: PRESET_WORDS[p].title,
                                sentence: PRESET_WORDS[p].sentence,
                                consequence: PRESET_WORDS[p].consequence || undefined,
                                badge: p === current ? 'Today' : undefined,
                            }))}
                        />
                    ) : (
                        <ul className="flex flex-col gap-3" data-testid="books-readonly">
                            {presets.map((p) => (
                                <li key={p} className={cx('rounded-xl border p-4 transition-[border-color,background-color] duration-200', p === current ? 'border-accent bg-accent-soft' : 'border-line bg-panel-2')}>
                                    <p className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                                        {PRESET_WORDS[p].title}
                                        {p === current && <span className="rounded-full border border-accent-line px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-accent">Today</span>}
                                    </p>
                                    <p className="mt-1.5 text-[12.5px] leading-[1.5] text-ink-2">{PRESET_WORDS[p].sentence}</p>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                <aside aria-label="Holders right now" className="min-w-0 rounded-xl border border-line bg-panel-2 px-4 py-4">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Holders right now</MonoLabel>
                    <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3.5 gap-y-2" data-testid="books-holders">
                        {HOLDER_ROWS.map((r) => {
                            const n = ok(data.holders[r.key]);
                            return (
                                <React.Fragment key={r.key}>
                                    <dt className="text-right font-mono text-[15px] font-bold tabular-nums text-ink">{n === null ? <i className="fa-solid fa-circle-exclamation text-[11px] text-warn" aria-hidden="true" /> : n.toLocaleString('en-GB')}</dt>
                                    <dd className="text-[12.5px] text-ink-2">{n === null ? `Couldn't count who ${r.words}` : r.words}</dd>
                                </React.Fragment>
                            );
                        })}
                    </dl>
                    {others && others.length > 0 && (
                        <div className="mt-4 border-t border-line-2 pt-3.5" data-testid="books-others">
                            <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Also reading the ledger</MonoLabel>
                            <ul className="mt-2 flex flex-col gap-1 text-[12.5px] text-ink-2">
                                {others.map((s) => <li key={s.roleId}>{readingSetLine(s)}</li>)}
                            </ul>
                        </div>
                    )}
                </aside>
            </div>

            {change && (
                <Modal
                    open
                    onClose={() => { if (!saving) { setChange(null); setSaveError(null); } }}
                    size="confirm"
                    title={`Switch to ${PRESET_WORDS[change.to].title.toLowerCase()}?`}
                    footer={(
                        <div className="flex w-full flex-wrap items-center justify-end gap-2">
                            <ActionButton variant="ghost" className="max-md:min-h-11" onClick={() => { setChange(null); setSaveError(null); }}>Cancel</ActionButton>
                            {change.stage === 'ready' && !refusal && !stale && (
                                <ActionButton variant="primary" className="max-md:min-h-11" loading={saving} onClick={() => { void save(); }} data-testid="books-save">Switch</ActionButton>
                            )}
                            {stale && (
                                <ActionButton variant="primary" className="max-md:min-h-11" onClick={() => { setSaveError(null); void ask(change.to); }} data-testid="books-reread">Reload</ActionButton>
                            )}
                        </div>
                    )}
                    data-testid="books-confirm"
                >
                    {change.stage === 'reading' && <BlockSkeleton rows={3} label="Loading affected members" />}
                    {change.stage === 'failed' && <Banner tone="risk" variant="boxed" title="Couldn't load affected members" role="alert">{change.message}</Banner>}
                    {change.stage === 'ready' && (
                        <div className="flex flex-col gap-3.5">
                            {refusal ? (
                                <Banner tone="warn" variant="boxed" title={refusal.stale ? 'Settings changed' : 'Not available'} role="alert" data-testid="books-refusal">{refusal.words}</Banner>
                            ) : (
                                <>
                                    <p className="text-[14px] font-semibold text-ink" data-testid="books-reach">{reachWords(change.from, change.to, change.count)}</p>
                                    {change.names.length > 0 && (
                                        <p className="text-[12.5px] leading-[1.55] text-ink-2">
                                            {change.names.join(', ')}{change.more > 0 ? ` and ${change.more.toLocaleString('en-GB')} more` : ''}
                                        </p>
                                    )}
                                    {PRESET_WORDS[change.to].consequence && <p className="text-[12.5px] text-mute">{PRESET_WORDS[change.to].consequence}</p>}
                                </>
                            )}
                            {saveError && <Banner tone="risk" variant="boxed" title="Not saved" role="alert" data-testid="books-save-error">{saveError.words}</Banner>}
                        </div>
                    )}
                </Modal>
            )}
        </div>,
    );
}
