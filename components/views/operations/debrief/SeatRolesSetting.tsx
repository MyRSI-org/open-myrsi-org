import React, { useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { pickOperationsConfig, useOperationsConfig } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import Segmented from '../../../shared/ui/surface/Segmented';
import { cx } from '../../../shared/ui/surface/cx';
import {
    DEFAULT_ROLE_TENTHS, HULL_ALLOWANCE_PERCENT_MAX, ROLE_TENTHS_MAX, ROLE_TENTHS_MIN, SEAT_ROLES_MAX, weightWords,
    type SeatRoleWeight,
} from '../../../../lib/operations/splitBasis';
import { refusalWords } from './debriefClient';

/** The Modules page's own gate, and admin:update_operations_config's. */
const SETTER = 'admin:config:features';
/** The allowance offered when it is turned on. */
const OFFERED_PERCENT = 10;
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const ICON_BUTTON = cx('shrink-0 size-8 rounded-md text-dim hover:text-ink hover:bg-ghost', FOCUS);

type RoleDraft = { key: string; label: string; weight: string };
/** What the screen knows of the two settings; null in either is "couldn't read it" (stored out of its shape). */
type Known = { roles: SeatRoleWeight[] | null; percent: number | null };

let drafted = 0;
const newKey = () => `new-${++drafted}`;
const weightText = (tenths: number) => (tenths / 10).toFixed(1);

/**
 * A typed weight in tenths of ×1 ("1.5" is 15). Anything that is not a whole tenth goes to the server as typed (a
 * fraction, or null for no number) and comes back refused in the server's own words: never rounded or clamped here.
 */
function tenthsOf(text: string): number | null {
    const t = text.trim().replace(/^[×x]\s*/i, '').replace(',', '.');
    const n = t === '' ? NaN : Number(t);
    if (!Number.isFinite(n)) return null;
    const tenths = Math.round(n * 10);
    return Math.abs(n * 10 - tenths) < 1e-9 ? tenths : n * 10;
}

/** A typed percentage, sent as typed: null for no number, so the server refuses it in its words (never 0, which is off). */
function percentOf(text: string): number | null {
    const t = text.trim().replace(/%$/, '').trim();
    const n = t === '' ? NaN : Number(t);
    return Number.isFinite(n) ? n : null;
}

/**
 * Admin Console › Modules › Operations: the seat roles and the hull allowance, beside the debrief window. For
 * admin:config:features holders only (hidden otherwise: admin:update_operations_config is theirs). One save sends what
 * changed, the list whole (its order kept) and the allowance, and the server cleans and checks them; a refusal is the
 * server's own sentence (OPERATIONS_CONFIG_WORDS), never a rule restated here.
 *
 * What it says the settings are NOW is only what it knows, as the debrief window: the bundle carries them for
 * operations:view holders, so for them a bundle without them means the org never set any (no roles, the allowance off);
 * a list or an allowance the server left out was stored out of its shape and is said to be unread, never drawn as an
 * empty list or Off; an admin who is not sent them is told nothing of them, and offered no list to overwrite unseen.
 */
export default function SeatRolesSetting() {
    const { hasPermission } = useAuth();
    if (typeof hasPermission !== 'function' || !hasPermission(SETTER)) return null;
    return <SeatRolesForm sent={hasPermission('operations:view')} />;
}

function SeatRolesForm({ sent }: { sent: boolean }) {
    const { rpcAction, refreshMainState } = useData();
    const config = useOperationsConfig();
    const { addToast } = useNotification();
    const [saved, setSaved] = useState<Known | null>(null);
    const [rows, setRows] = useState<RoleDraft[] | null>(null);
    const [allowance, setAllowance] = useState<{ on: boolean; percent: string } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const known: Known | null = config
        ? { roles: config.seatRoles ?? null, percent: config.hullAllowancePercent ?? null }
        : saved ?? (sent ? { roles: [], percent: 0 } : null);

    // Nested-setting heads are dim, as the debrief window's and Justice's beside them: a nest row, not a card header.
    const head = (text: string) => <MonoLabel as="h4" size="xs" weight="bold" tone="dim" className="tracking-[0.16em]">{text}</MonoLabel>;

    if (!known) {
        return (
            <div data-testid="seat-roles" aria-label="Seat roles and hull allowance">
                {head('Seat roles and hull allowance')}
                <p className="mt-1.5 text-[12px] leading-[1.5] text-mute" role="status">Couldn&apos;t read the seat roles or the hull allowance.</p>
            </div>
        );
    }

    const shown: RoleDraft[] = rows ?? (known.roles ?? []).map((r, i) => ({ key: `kept-${i}`, label: r.label, weight: weightText(r.tenths) }));
    const shownAllowance = allowance ?? (known.percent === null ? null : { on: known.percent > 0, percent: String(known.percent > 0 ? known.percent : OFFERED_PERCENT) });

    const sendRoles = rows?.map((r) => ({ label: r.label, tenths: tenthsOf(r.weight) }));
    const rolesChanged = sendRoles !== undefined
        && JSON.stringify(sendRoles.map((r) => [r.label.trim(), r.tenths])) !== JSON.stringify(known.roles?.map((r) => [r.label, r.tenths]) ?? null);
    const sendPercent = allowance === null ? undefined : allowance.on ? percentOf(allowance.percent) : 0;
    const allowanceChanged = sendPercent !== undefined && sendPercent !== known.percent;
    const changed = rolesChanged || allowanceChanged;

    const edit = (next: RoleDraft[]) => { setRows(next); setError(null); };
    const setRow = (key: string, patch: Partial<RoleDraft>) => edit(shown.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    const move = (from: number, to: number) => {
        const next = [...shown];
        const [row] = next.splice(from, 1);
        if (row) next.splice(to, 0, row);
        edit(next);
    };
    const setOn = (on: boolean) => {
        setAllowance({ on, percent: shownAllowance?.percent ?? String(OFFERED_PERCENT) });
        setError(null);
    };

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (saving || !changed) return;
        const payload: Record<string, unknown> = {};
        if (rolesChanged) payload.seatRoles = sendRoles;
        if (allowanceChanged) payload.hullAllowancePercent = sendPercent;
        setSaving(true);
        setError(null);
        try {
            const back = pickOperationsConfig(await rpcAction('admin:update_operations_config', payload));
            if (back) setSaved({ roles: back.seatRoles ?? null, percent: back.hullAllowancePercent ?? null });
            await refreshMainState();
            setRows(null);
            setAllowance(null);
            addToast('Seat roles and allowance saved', null, '', { variant: 'success', description: 'Operations whose debrief is still open split on them from now on. A locked debrief keeps its split.' });
        } catch (err) {
            setError(refusalWords(err));
        } finally {
            setSaving(false);
        }
    };

    const nameOf = (r: RoleDraft, i: number) => r.label.trim() || `seat role ${i + 1}`;

    return (
        <form onSubmit={save} data-testid="seat-roles" aria-label="Seat roles and hull allowance" className="flex flex-col gap-5 max-w-[520px]">
            <section aria-label="Seat roles">
                {head('Seat roles')}
                <p className="mt-1.5 text-[12px] leading-[1.5] text-mute">
                    Under By role weight, each member&apos;s share follows the weight of their seat&apos;s role. A role not on the list weighs {weightWords(DEFAULT_ROLE_TENTHS)}.
                </p>
                {rows === null && known.roles === null && (
                    <p className="mt-1 text-[12px] leading-[1.5] text-ink-2" role="status" data-testid="seat-roles-unread">
                        Couldn&apos;t read the seat roles. Saving a list replaces them.
                    </p>
                )}
                {shown.length === 0 && known.roles !== null && (
                    <p className="mt-2 text-[12px] leading-[1.5] text-dim" data-testid="seat-roles-none">No seat roles yet. Every member weighs {weightWords(DEFAULT_ROLE_TENTHS)}.</p>
                )}
                {shown.length > 0 && (
                    <ol className="mt-3 flex flex-col gap-2" data-testid="seat-roles-list">
                        {shown.map((r, i) => (
                            <li key={r.key} className="flex items-center gap-2" data-testid="seat-role-row">
                                <TextInput
                                    value={r.label}
                                    onChange={(ev) => setRow(r.key, { label: ev.target.value })}
                                    placeholder="Pilot"
                                    aria-label={`Seat role ${i + 1}`}
                                    autoComplete="off"
                                    className="py-2"
                                />
                                <span className="shrink-0 flex items-center gap-1">
                                    <span className="text-[13px] text-mute" aria-hidden="true">×</span>
                                    <span className="w-16">
                                        <TextInput
                                            value={r.weight}
                                            onChange={(ev) => setRow(r.key, { weight: ev.target.value })}
                                            inputMode="decimal"
                                            aria-label={`Weight of ${nameOf(r, i)}`}
                                            autoComplete="off"
                                            className="py-2 tabular-nums"
                                        />
                                    </span>
                                </span>
                                <span className="shrink-0 flex items-center">
                                    {i > 0 && (
                                        <button type="button" className={ICON_BUTTON} onClick={() => move(i, i - 1)} aria-label={`Move ${nameOf(r, i)} up`}>
                                            <i className="fa-solid fa-arrow-up text-[11px]" aria-hidden="true" />
                                        </button>
                                    )}
                                    {i < shown.length - 1 && (
                                        <button type="button" className={ICON_BUTTON} onClick={() => move(i, i + 1)} aria-label={`Move ${nameOf(r, i)} down`}>
                                            <i className="fa-solid fa-arrow-down text-[11px]" aria-hidden="true" />
                                        </button>
                                    )}
                                    <button type="button" className={cx(ICON_BUTTON, 'hover:text-risk')} onClick={() => edit(shown.filter((x) => x.key !== r.key))} aria-label={`Remove ${nameOf(r, i)}`}>
                                        <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                    </button>
                                </span>
                            </li>
                        ))}
                    </ol>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                    {shown.length < SEAT_ROLES_MAX && (
                        <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => edit([...shown, { key: newKey(), label: '', weight: weightText(DEFAULT_ROLE_TENTHS) }])}>
                            Add a role
                        </ActionButton>
                    )}
                    <span className="text-[11.5px] text-dim">
                        {weightWords(ROLE_TENTHS_MIN)} to {weightWords(ROLE_TENTHS_MAX)} · at most {SEAT_ROLES_MAX} roles
                    </span>
                </div>
            </section>

            <section aria-label="Hull allowance">
                {head('Hull allowance')}
                <p className="mt-1.5 text-[12px] leading-[1.5] text-mute">
                    Ship owners take a share of the pool for each hull they bring, off the top before the split. All hulls together never take more than half, and Custom shares never take it.
                </p>
                {shownAllowance === null && (
                    <p className="mt-1 text-[12px] leading-[1.5] text-ink-2" role="status" data-testid="hull-allowance-unread">
                        Couldn&apos;t read the hull allowance. Choosing one replaces it.
                    </p>
                )}
                <Segmented
                    className="mt-3"
                    size="sm"
                    label="Hull allowance"
                    options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'A share per hull' }]}
                    value={shownAllowance === null ? '' : shownAllowance.on ? 'on' : 'off'}
                    onChange={(v) => setOn(v === 'on')}
                />
                {shownAllowance?.on && (
                    <Field label="Percent per hull" hint={`Up to ${HULL_ALLOWANCE_PERCENT_MAX}%.`} className="mt-3">
                        <div className="flex items-center gap-1.5">
                            <div className="w-20">
                                <TextInput
                                    type="text"
                                    inputMode="numeric"
                                    autoComplete="off"
                                    value={shownAllowance.percent}
                                    onChange={(ev) => { setAllowance({ on: true, percent: ev.target.value }); setError(null); }}
                                    className="py-2 tabular-nums"
                                />
                            </div>
                            <span className="text-[13px] text-mute" aria-hidden="true">%</span>
                        </div>
                    </Field>
                )}
            </section>

            <div className="flex flex-wrap items-center gap-3">
                <ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={saving} disabled={!changed}>Save</ActionButton>
                {error && <p role="alert" className="text-[12px] leading-[1.5] text-risk" data-testid="seat-roles-refusal">{error}</p>}
            </div>
        </form>
    );
}
