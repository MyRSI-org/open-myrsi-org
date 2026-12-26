import React, { useMemo, useState } from 'react';
import type { FleetHullModel } from '../../../../types';
import type { ClaimLevel } from '../../../../lib/fleet/claim';
import { ActionButton, ChoiceCard, MonoLabel, Select, Switch, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useFleetRead } from '../useFleetRead';
import { berthLabel, landBerths, landCatalog } from '../fleetReads';
import { modelLine, RUNG, rungSentence, shortName } from '../fleetModel';
import { useFleetAct } from '../useFleetAct';
import { BlockSkeleton, HullImage, Unavailable } from '../shell/states';
import ClaimLadder from '../ladder/ClaimLadder';
import type { FleetShellApi } from '../shell/FleetShell';
import { FLEET_BODY } from '../shell/fleetPages';

/**
 *   1 · Which model MyRSI's catalogue: search, Manufacturer / Size / Role, "{shown} of {all}". 2 · What do you call
 *   it optional; an unnamed hull reads as its model (and owner, to others). 3 · Where does it live the org's berths
 *   as chips, "Somewhere else" dashed. 4 · What may the org do the four rungs as cards with the chosen rung's
 *   sentence; Visible to start (no org default.
 *                            Fleet staff may register an org-owned hull instead: fixed
 *                            at Loan out.
 *
 * Nothing is written until Register. One hull per registration: the v15 bulk loader is retired.
 */
const SHOW_MAX = 60;
const NONE = 'none';

export default function RegisterPage({ shell }: { shell: FleetShellApi }) {
    const { currentUser } = useAuth();
    const catalog = useFleetRead('fleet_catalog', landCatalog);
    const berths = useFleetRead('fleet_berths', landBerths);
    const { act, busy } = useFleetAct();
    const [shipId, setShipId] = useState<number | null>(null);
    const [name, setName] = useState('');
    const [berth, setBerth] = useState<string | null>(NONE);
    const [claim, setClaim] = useState<ClaimLevel>('visible');
    const [orgOwned, setOrgOwned] = useState(false);
    const [search, setSearch] = useState('');
    const [maker, setMaker] = useState('');
    const [size, setSize] = useState('');
    const [role, setRole] = useState('');
    const [ladder, setLadder] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const staff = shell.has('fleet:manage');

    const models: FleetHullModel[] = useMemo(() => (catalog.state.status === 'ok' && catalog.state.data.status === 'ok' ? catalog.state.data.rows : []), [catalog.state]);
    const catalogMeta = catalog.state.status === 'ok' && catalog.state.data.status === 'ok' ? catalog.state.data.catalogMeta : null;
    const saturated = catalogMeta?.saturated === true;
    // An empty catalogue (read fine, no rows): nothing to pick, so no filters and no Register; the line names who fixes it.
    const noCatalogue = catalog.state.status === 'ok' && catalog.state.data.status === 'ok' && models.length === 0;
    const options = useMemo(() => {
        const uniq = (pick: (m: FleetHullModel) => string | null) => [...new Set(models.map(pick).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b));
        return { makers: uniq((m) => m.manufacturer), sizes: uniq((m) => m.size), roles: uniq((m) => m.role) };
    }, [models]);
    const matches = useMemo(() => {
        const term = search.trim().toLowerCase();
        return models.filter((m) => {
            if (maker && m.manufacturer !== maker) return false;
            if (size && m.size !== size) return false;
            if (role && m.role !== role) return false;
            return !term || `${m.manufacturer} ${m.name}`.toLowerCase().includes(term);
        });
    }, [models, search, maker, size, role]);
    const chosen = models.find((m) => m.id === shipId) ?? null;
    const label = name.trim() || chosen?.name || 'it';
    const unnamedAs = chosen ? `${chosen.name} (${shortName(currentUser?.name)})` : null;

    const berthRows = berths.state.status === 'ok' && berths.state.data.berths.status === 'ok' ? berths.state.data.berths.rows : null;

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!chosen) {
            setError('Pick a model from the catalogue.');
            return;
        }
        setError(null);
        const res = await act<{ userShipId: number }>('register', 'fleet:register_hull', {
            shipId: chosen.id,
            customName: name.trim() || null,
            berthId: berth && berth !== NONE ? Number(berth) : null,
            ...(orgOwned ? { orgOwned: true } : { claimLevel: claim }),
        }, `Registered ${name.trim() || chosen.name}`);
        if (res && typeof res.userShipId === 'number') shell.open(null, res.userShipId);
    };

    return (
        <form onSubmit={(e) => { void submit(e); }} className="flex-1 min-h-0 flex flex-col" data-testid="register-page" noValidate>
            <div className={`flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] ${FLEET_BODY}`} data-fleet-body="">
                {/* 1 · Which model */}
                <section aria-labelledby="reg-model" className="flex flex-col min-h-0 lg:border-r border-line-2">
                    <div className="px-4 pt-5 pb-3 md:px-6 flex flex-col gap-3 border-b border-line-2">
                        <MonoLabel as="h2" id="reg-model" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">1 · Which model</MonoLabel>
                        {!noCatalogue && <>
                        <div className="relative">
                            <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-faint" aria-hidden="true" />
                            <TextInput type="search" aria-label="Search the catalogue" placeholder="Search the catalogue" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 pr-24" />
                            {catalog.state.status === 'ok' && (
                                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint" data-testid="catalog-count">
                                    {matches.length} of {models.length}
                                </span>
                            )}
                        </div>
                        <div className="grid grid-cols-[1.5fr_1fr_1fr] gap-2">
                            <Select aria-label="Manufacturer" value={maker} onChange={(e) => setMaker(e.target.value)}>
                                <option value="">Manufacturer</option>
                                {options.makers.map((m) => <option key={m} value={m}>{m}</option>)}
                            </Select>
                            <Select aria-label="Size" value={size} onChange={(e) => setSize(e.target.value)}>
                                <option value="">Size</option>
                                {options.sizes.map((m) => <option key={m} value={m}>{m}</option>)}
                            </Select>
                            <Select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
                                <option value="">Role</option>
                                {options.roles.map((m) => <option key={m} value={m}>{m}</option>)}
                            </Select>
                        </div>
                        </>}
                    </div>
                    <div className="flex-1 min-h-0 lg:overflow-y-auto max-lg:max-h-[46vh] max-lg:overflow-y-auto">
                        {catalog.state.status === 'loading' ? (
                            <BlockSkeleton rows={5} label="Loading the catalogue" className="p-6" />
                        ) : catalog.state.status !== 'ok' || catalog.state.data.status !== 'ok' ? (
                            <Unavailable what="the catalogue" onRetry={catalog.reload} className="px-6 py-4" />
                        ) : models.length === 0 ? (
                            <p className="px-6 py-6 text-[13px] text-mute" data-testid="catalog-empty">Ask an admin to sync the ship catalogue.</p>
                        ) : matches.length === 0 ? (
                            <p className="px-6 py-6 text-[13px] text-mute">No model matches.</p>
                        ) : (
                            <ul aria-label="Models" className="flex flex-col">
                                {matches.slice(0, SHOW_MAX).map((m) => {
                                    const on = m.id === shipId;
                                    return (
                                        <li key={m.id}>
                                            <button
                                                type="button"
                                                aria-pressed={on}
                                                onClick={() => { setShipId(on ? null : m.id); setError(null); }}
                                                data-model={m.id}
                                                className={cx(
                                                    'relative w-full flex items-center gap-3.5 px-4 md:px-6 py-3 text-left border-b border-line-2 transition-colors duration-150',
                                                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line',
                                                    on ? 'bg-accent-soft' : 'hover:bg-panel-2',
                                                )}
                                            >
                                                {on && <span aria-hidden="true" className="absolute left-0 inset-y-0 w-[3px] bg-accent" />}
                                                <HullImage src={m.imageUrl} alt="" className="w-[60px] h-[38px] shrink-0" />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate text-[14px] font-semibold text-ink">{m.name}</span>
                                                    <span className="block truncate text-[12px] text-dim">{modelLine(m, { size: true, cargo: true }).replace(`${m.manufacturer} ${m.name}`, m.manufacturer)}</span>
                                                </span>
                                                <i aria-hidden="true" className={cx('fa-solid fa-circle-check text-[16px] text-accent transition-[opacity,scale] duration-150', on ? 'opacity-100 scale-100' : 'opacity-0 scale-75')} />
                                            </button>
                                        </li>
                                    );
                                })}
                                {matches.length > SHOW_MAX && (
                                    <li className="px-6 py-3 text-[12.5px] text-mute">{matches.length - SHOW_MAX} more match. Narrow the search.</li>
                                )}
                            </ul>
                        )}
                        {saturated && catalogMeta && <p className="px-6 py-3 text-[12px] text-mute" data-testid="catalog-capped">The catalogue shows its first {catalogMeta.cap.toLocaleString('en-GB')} models.</p>}
                    </div>
                </section>

                {/* 2 – 4 */}
                <div className="lg:overflow-y-auto flex flex-col">
                    <section aria-labelledby="reg-name" className="px-4 py-5 md:px-6 border-b border-line-2">
                        <label htmlFor="reg-name-input" id="reg-name" className="block mb-2.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-faint">2 · What do you call it</label>
                        <TextInput id="reg-name-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={chosen?.name ?? 'Its name'} className="text-[16px] font-bold" aria-describedby="reg-name-hint" />
                        <p id="reg-name-hint" className="mt-2 text-[12.5px] text-mute">Optional.{unnamedAs && <> Unnamed, it shows as <span className="italic">{unnamedAs}</span>.</>}</p>
                    </section>
                    <section className="px-4 py-5 md:px-6 border-b border-line-2">
                        {berths.state.status === 'loading' ? <BlockSkeleton rows={1} label="Loading the berths" /> : berthRows === null ? (
                            <>
                                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">3 · Where does it live</MonoLabel>
                                <Unavailable what="the berths" onRetry={berths.reload} className="mt-2" />
                            </>
                        ) : (
                            <ChoiceCard
                                name="register-berth"
                                legend="3 · Where does it live"
                                legendStyle="label"
                                variant="chip"
                                chipCase="sentence"
                                value={berth}
                                onChange={setBerth}
                                options={[
                                    ...berthRows.map((b) => ({ value: String(b.id), title: berthLabel(b) })),
                                    { value: NONE, title: 'Somewhere else', dashed: true },
                                ]}
                            />
                        )}
                    </section>
                    <section className="px-4 py-5 md:px-6 flex flex-col gap-3.5">
                        {staff && (
                            <Switch label="Owned by the org" checked={orgOwned} onChange={setOrgOwned} data-testid="register-org-owned" />
                        )}
                        {!orgOwned && (
                            <>
                                <ChoiceCard
                                    name="register-claim"
                                    legend="4 · What may the org do with it"
                                    legendStyle="label"
                                    columns={4}
                                    density="compact"
                                    value={claim}
                                    onChange={setClaim}
                                    options={(['private', 'visible', 'pledged', 'loanable'] as const).map((l) => ({ value: l, title: RUNG[l].label, icon: RUNG[l].icon }))}
                                />
                                <p className="rounded-lg border-l-2 border-accent bg-accent-soft px-4 py-3 text-[13px] leading-[1.55] text-ink" data-testid="register-claim-line" aria-live="polite">
                                    <span key={claim} className="sf-enter block"><span className="font-semibold">{RUNG[claim].label}.</span> {rungSentence(claim, label)}</span>
                                </p>
                                <button type="button" onClick={() => setLadder(true)} className="self-start text-[12.5px] font-medium text-accent hover:underline rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11">
                                    What each claim level means
                                </button>
                            </>
                        )}
                    </section>
                </div>
            </div>
            <div className="sticky bottom-0 shrink-0 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 px-4 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] md:px-6 border-t border-line-2 bg-chrome/95 backdrop-blur-sm">
                {error && <p role="alert" className="mr-auto inline-flex items-center gap-2 text-[12.5px] text-risk"><i className="fa-solid fa-circle-exclamation text-[11px]" aria-hidden="true" />{error}</p>}
                <ActionButton type="button" variant="ghost" className="max-md:min-h-11" onClick={() => shell.open(shell.has('fleet:manage_own') ? 'hangar' : null)}>Cancel</ActionButton>
                {!noCatalogue && (
                    <ActionButton type="submit" variant="primary" className="max-md:min-h-11" loading={busy === 'register'} data-testid="register-submit">
                        Register {name.trim() || chosen?.name || 'a hull'}
                    </ActionButton>
                )}
            </div>
            <ClaimLadder open={ladder} onClose={() => setLadder(false)} current={orgOwned ? 'loanable' : claim} />
        </form>
    );
}
