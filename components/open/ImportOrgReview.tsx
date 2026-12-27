import React, { useId, useState } from 'react';
import { useFormatDate } from '../../contexts/AuthContext';
import type { CountLine, ImportCheck, ImportFile, ImportHolder, LossLine } from '../../lib/orgImport/state';
import { ActionButton, Banner, Field, MonoLabel, TextInput } from '../shared/ui';

const num = (n: number): string => n.toLocaleString('en-GB');
/** "v15 values" stays as it is. */
const capital = (s: string): string => (/^v\d/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1));
export const CHECK = 'mt-0.5 size-4 flex-none accent-accent cursor-pointer outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const ROW = 'flex min-h-11 cursor-pointer items-start gap-3 border-b border-line-2 py-2.5 last:border-b-0 md:min-h-0';

/** What an org looks at first. The rest is behind Show all. */
const FIRST = ['users', 'units', 'operations', 'service_requests', 'user_ships', 'wiki_pages', 'intel_subjects', 'intel_reports', 'academy_courses', 'government_motions', 'treasury_ledger_entries', 'quartermaster_inventory'];
const FEW = 6;

export function Part({ title, aside, children }: { title: string; aside?: string; children: React.ReactNode }) {
    const id = useId();
    return (
        <section aria-labelledby={id} className="flex flex-col gap-2 border-t border-line-2 pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <MonoLabel as="h4" id={id} size="sm" tone="accent">{title}</MonoLabel>
                {aside !== undefined && <span className="text-[12px] tabular-nums text-mute">{aside}</span>}
            </div>
            {children}
        </section>
    );
}

function More({ open, all, what, onToggle }: { open: boolean; all: number; what: string; onToggle: () => void }) {
    return <div><ActionButton variant="link" size="sm" className="max-md:min-h-11" aria-expanded={open} aria-label={open ? `Show less, ${what}` : `Show all ${all}, ${what}`} onClick={onToggle}>{open ? 'Show less' : `Show all ${all}`}</ActionButton></div>;
}

/** What came or comes, by kind. */
export function Counts({ counts, pictures = 0 }: { counts: CountLine[]; pictures?: number }) {
    const [open, setOpen] = useState(false);
    const all = pictures > 0 ? [...counts, { table: 'pictures', what: 'pictures', n: pictures }] : counts;
    const first = [...FIRST, 'pictures'].flatMap((t) => all.filter((c) => c.table === t));
    const shown = open || first.length === 0 ? [...first, ...all.filter((c) => !first.includes(c))] : first;
    return (
        <>
            <dl className="grid gap-x-8 sm:grid-cols-2">
                {shown.map((c) => (
                    <div key={c.table} className="flex items-baseline justify-between gap-4 border-b border-line-2 py-1.5 text-[13px]">
                        <dt className="min-w-0 break-words text-ink-2">{capital(c.what)}</dt><dd className="tabular-nums text-ink">{num(c.n)}</dd>
                    </div>
                ))}
            </dl>
            {all.length > first.length && first.length > 0 && <More open={open} all={all.length} what="included" onToggle={() => { setOpen(!open); }} />}
        </>
    );
}

/** What does not come, or comes changed, and why. */
export function Losses({ lines, what }: { lines: LossLine[]; what: string }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <ul className="flex flex-col">
                {(open ? lines : lines.slice(0, FEW)).map((l) => (
                    <li key={`${l.what} ${l.why}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-line-2 py-1.5 text-[13px]">
                        <span className="text-ink"><span className="tabular-nums">{num(l.n)}</span> {l.what}</span><span className="min-w-0 break-words text-[12.5px] text-mute">{capital(l.why)}</span>
                    </li>
                ))}
            </ul>
            {lines.length > FEW && <More open={open} all={lines.length} what={what} onToggle={() => { setOpen(!open); }} />}
        </>
    );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[130px_minmax(0,1fr)]"><dt className="text-mute">{label}</dt><dd className="min-w-0 break-words text-ink-2">{children}</dd></div>
);

/** Whose the file is, as its sealed header says. */
export function OrgFacts({ org }: { org: ImportFile['org'] }) {
    const fmt = useFormatDate();
    return (
        <dl className="flex flex-col gap-1.5 text-[13px] leading-[1.5]">
            <Fact label="Address">{org.address}</Fact>
            <Fact label="Exported">{fmt(org.exportedAt)}</Fact>
            {org.createdAt !== null && <Fact label="Founded">{fmt.date(org.createdAt)}</Fact>}
            {org.members !== null && <Fact label="Members">{num(org.members)}</Fact>}
        </dl>
    );
}

/** What a selection undoes. */
const standing = (h: ImportHolder): string[] => [...(h.banned ? ['Banned'] : []), ...(h.suspended ? ['Suspended'] : []), ...(h.left ? ['Left the org'] : [])];
const barred = (h: ImportHolder): boolean => standing(h).length > 0;

function Holders({ holders, ticks, onTick, disabled }: { holders: ImportHolder[]; ticks: ReadonlySet<number>; onTick: (id: number, on: boolean) => void; disabled: boolean }) {
    const roles = [...new Set(holders.map((h) => h.role))];
    return (
        <Part title="Sensitive roles" aside={`${ticks.size} of ${holders.length} selected`}>
            <p className="text-[12.5px] leading-[1.5] text-mute">Selected people keep their role. Everyone else listed becomes a Member without clearance, office or command.</p>
            {holders.some(barred) && <p className="text-[12.5px] leading-[1.5] text-warn">Selecting someone also lifts their ban or suspension and restores them to the org.</p>}
            <div className="flex flex-col gap-4 pt-1">
                {roles.map((role) => (
                    <fieldset key={role} className="min-w-0" disabled={disabled}>
                        <legend className="pb-1 text-[13px] font-semibold text-ink">{role}</legend>
                        {holders.filter((h) => h.role === role).map((h) => (
                            <label key={h.id} className={ROW}>
                                <input type="checkbox" className={CHECK} checked={ticks.has(h.id)} onChange={(e) => { onTick(h.id, e.target.checked); }} />
                                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                                    <span className="min-w-0 break-words text-[13px] text-ink">{h.name}</span>
                                    <span className="min-w-0 break-words text-[12.5px] text-mute">{[h.handle, h.clearance === null ? null : `Clearance: ${h.clearance}`, ...standing(h)].filter((x) => x !== null).join(' · ')}</span>
                                </span>
                            </label>
                        ))}
                    </fieldset>
                ))}
            </div>
        </Part>
    );
}

export interface Press { address: string; ticks: number[]; notMe: boolean }

/** The whole file as checked: what comes, what does not, who keeps which rights, and the one press. `before`: what a try that failed had selected. */
export default function ImportOrgReview({ file, checked, busy, wrong, before, onPress }: {
    file: ImportFile; checked: ImportCheck; busy: boolean; wrong: string | null; before: Press | null; onPress: (p: Press) => void;
}) {
    const [ticks, setTicks] = useState<ReadonlySet<number>>(() => new Set(before?.ticks));
    const [notMe, setNotMe] = useState(before?.notMe ?? false);
    const [address, setAddress] = useState('');
    const tick = (id: number, on: boolean) => { setTicks((was) => { const next = new Set(was); if (on) next.add(id); else next.delete(id); return next; }); };
    const out = checked.left.filter((l) => l.out), changed = checked.left.filter((l) => !l.out);
    const kept = checked.holders.filter((h) => ticks.has(h.id));
    const slug = file.org.address.split('.')[0];
    return (
        <>
            <OrgFacts org={file.org} />
            {checked.you.confirm && (
                <Banner tone="risk" variant="boxed" title="You were not a member of this org">
                    <label className="flex cursor-pointer items-start gap-3 py-1 text-ink-2 max-md:min-h-11">
                        <input type="checkbox" className={CHECK} checked={notMe} disabled={busy} onChange={(e) => { setNotMe(e.target.checked); }} />
                        <span>This is the right file</span>
                    </label>
                </Banner>
            )}
            {checked.notes.length > 0 && (
                <ul className="flex list-disc flex-col gap-1 pl-4 text-[12.5px] leading-[1.5] text-ink-2 marker:text-warn" aria-label="Notes">
                    {checked.notes.map((n) => <li key={n}>{n}</li>)}
                </ul>
            )}
            <Part title="Included"><Counts counts={checked.comes} pictures={checked.pictures} /></Part>
            {out.length > 0 && <Part title="Not included"><Losses lines={out} what="not included" /></Part>}
            <Part title="Not in any export">
                <ul className="flex list-disc flex-col gap-1 pl-4 text-[12.5px] leading-[1.5] text-ink-2 marker:text-faint">{checked.stays.map((s) => <li key={s}>{s}</li>)}</ul>
            </Part>
            {changed.length > 0 && <Part title="Changed"><Losses lines={changed} what="changed" /></Part>}
            {checked.feeds.length > 0 && (
                <Part title="Intelligence feeds to re-add">
                    <ul className="flex flex-col text-[13px]" data-capture="secret">
                        {checked.feeds.map((f) => <li key={`${f.label} ${f.url}`} className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-line-2 py-1.5"><span className="min-w-0 break-words text-ink">{f.label}</span><span className="min-w-0 break-all text-[12.5px] text-mute">{f.url}</span></li>)}
                    </ul>
                </Part>
            )}
            {checked.holders.length > 0 && <Holders holders={checked.holders} ticks={ticks} onTick={tick} disabled={busy} />}
            <Part title="Import">
                <dl className="flex flex-col gap-1.5 text-[13px] leading-[1.5]">
                    <Fact label="Admin">{checked.you.name === null ? 'You' : `${checked.you.name} (you)`}</Fact>
                    {checked.holders.length > 0 && <Fact label="Roles kept">{kept.length === 0 ? 'None selected' : kept.map((h) => `${h.name} (${h.role})`).join(', ')}</Fact>}
                    {kept.some(barred) && <Fact label="Restored">{kept.filter(barred).map((h) => `${h.name} (${standing(h).join(', ').toLowerCase()})`).join(', ')}</Fact>}
                    <Fact label="Site">Closed during the import. Everyone has to sign in again.</Fact>
                    <Fact label="This server">Starting roles, ranks and members are replaced. This can&apos;t be undone.</Fact>
                </dl>
                <form
                    className="flex flex-col gap-3 pt-2" onSubmit={(e) => { e.preventDefault(); onPress({ address, ticks: [...ticks], notMe }); }}
                >
                    <Field label="Org address" hint={`Type ${slug} to confirm.`} error={wrong ?? undefined}>
                        <TextInput value={address} maxLength={200} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} onChange={(e) => { setAddress(e.target.value); }} />
                    </Field>
                    <div><ActionButton type="submit" size="sm" className="max-md:min-h-11" loading={busy} disabled={busy || address.trim() === '' || (checked.you.confirm && !notMe)}>Import</ActionButton></div>
                </form>
            </Part>
        </>
    );
}
