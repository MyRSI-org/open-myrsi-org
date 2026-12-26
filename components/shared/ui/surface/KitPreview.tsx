import React, { ReactNode, useState } from 'react';
import Surface, { SurfaceKind } from './Surface';
import TopBar, { BrandMark } from './TopBar';
import TabStrip from './TabStrip';
import MonoLabel from './MonoLabel';
import Chip from './Chip';
import StatStrip from './StatStrip';
import SeatBar from './SeatBar';
import Banner from './Banner';
import Panel from './Panel';
import ActionButton from './ActionButton';
import Field, { TextInput, Select, TextArea } from './Field';
import Switch from './Switch';
import Segmented from './Segmented';
import Slider from './Slider';
import ToastHost, { type ToastItem } from './Toast';
import Modal from './Modal';
import Popover from './Popover';
import RowTable, { type Column } from './RowTable';
import StatusChip from './StatusChip';
import Provenance, { GroupProvenance, ProvenanceEmpty } from './Provenance';
import { WithheldSummary, type WithheldInfo } from './Withheld';
import Lease from './Lease';
import Freshness from './Freshness';
import CarrierUnavailable from './CarrierUnavailable';
import Reach from './Reach';
import OwedRow from './OwedRow';
import UpliftNotice from './UpliftNotice';
import Setting from './Setting';
import EraOffer, { EraMark } from './Era';
import VoiceMark from './VoiceMark';
import StateRail from './StateRail';
import PlatformNotice from './PlatformNotice';
import KitPreviewLogistics from './KitPreviewLogistics';
import MoneyKitPreview from './MoneyKitPreview';
import FleetKitPreview from './FleetKitPreview';
import GovernmentKitPreview from './GovernmentKitPreview';
import IntelligenceKitPreview from './IntelligenceKitPreview';
import PeopleOpsKitPreview from './PeopleOpsKitPreview';
import AcademyKitPreview from './AcademyKitPreview';
import MarketplaceKitPreview from './MarketplaceKitPreview';
import KitPreviewNav from './KitPreviewNav';
import SettingFamily from './SettingFamily';
import FilterKitPreview from './FilterKitPreview';
import { accentSurfaceVars } from '../../../../lib/orgTheme';
import { sortForSlot } from '../../../../lib/platformNotices';
import type { PlatformNotice as PlatformNoticeData } from '../../../../types';
import OrgNoticeKitPreview from './OrgNoticeKitPreview';
import DutyKitPreview from './DutyKitPreview';
import { commandKeyWords } from '../../../../lib/readerKeys';

/**
 * DEV-ONLY preview of the Phase 0 primitive kit. Reached at `/__kit` on the apex host
 * when `import.meta.env.DEV` is true; App.tsx keeps the import inside that branch so it
 * is tree-shaken from production.
 *
 * Every figure on this page is EXAMPLE DATA, labelled as such. Nothing here reads
 * state, calls an RPC or represents a real organization.
 *
 * The console and operator columns are nested surface roots inside one landing root —
 * a layout only this preview uses (real apps set data-surface once, at the top). Token
 * resolution follows the nearest ancestor, so each column renders in its own palette.
 */

const Glyph = () => (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 1.5 14 5v6l-6 3.5L2 11V5z" />
        <path d="M8 8v6.5M8 8 2 5M8 8l6-3" />
    </svg>
);

const WarnGlyph = () => (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 2 14.5 13.5h-13z" />
        <path d="M8 6.5v3M8 11.8v.2" />
    </svg>
);

const ArrowGlyph = () => (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 8h10M9 4l4 4-4 4" />
    </svg>
);

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-4">
            <MonoLabel as="h2" size="lg" tone="dim">{title}</MonoLabel>
            {children}
        </section>
    );
}

function Row({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <div className={`flex flex-wrap items-center gap-3 ${className}`.trim()}>{children}</div>;
}

const VIEW_TABS = [
    { key: 'overview', label: 'Overview' },
    { key: 'members', label: 'Members', badge: '412' },
    { key: 'billing', label: 'Billing' },
    { key: 'security', label: 'Security' },
];

const FILTER_PILLS = [
    { key: 'all', label: 'All', badge: '1,204' },
    { key: 'active', label: 'Active', tone: 'ok' as const },
    { key: 'grace', label: 'In grace', tone: 'warn' as const },
    { key: 'locked', label: 'Locked', tone: 'risk' as const },
    { key: 'operator', label: 'Operator', tone: 'accent' as const },
];

function KitColumn({ kind }: { kind: Extract<SurfaceKind, 'console' | 'operator'> }) {
    const [tab, setTab] = useState('overview');
    const [pill, setPill] = useState('all');
    const operator = kind === 'operator';

    return (
        <Surface kind={kind} className="min-w-0">
            <TopBar
                size={operator ? 'sm' : 'lg'}
                brand={<BrandMark size={operator ? 'sm' : 'lg'} icon={<Glyph />} href="#" />}
                left={operator ? <Chip tone="platform" size="sm">Operator</Chip> : <Chip tone="neutral" size="sm">Example Org</Chip>}
                center={
                    <div className="hidden md:flex items-center gap-2 border border-line bg-well rounded-lg px-3 py-[7px] font-mono text-[11px] text-dim">
                        <span>Search (example)</span>
                        <span className="text-faint">{commandKeyWords('K')}</span>
                    </div>
                }
                right={
                    <>
                        <Chip dot tone="ok">Active</Chip>
                        <ActionButton variant="ghost" size="sm">Sign out</ActionButton>
                    </>
                }
            />

            <div className="px-6 py-8 flex flex-col gap-10 max-w-[760px]">
                <div>
                    <MonoLabel size="md" tone="accent">Surface · {kind}</MonoLabel>
                    <h2 className="font-sans font-bold tracking-tight text-[22px] text-ink mt-2">
                        {operator ? 'Operator palette' : 'Server settings palette'}
                    </h2>
                    <p className="text-[12.5px] text-mute mt-1.5">Example data only. Compare the same primitives across both columns.</p>
                </div>

                <Section title="TopBar · BrandMark">
                    <p className="text-[12.5px] text-mute">Rendered above: size {operator ? 'sm (52px)' : 'lg (62px)'} with brand, left, centred search and a right cluster.</p>
                </Section>

                <Section title="TabStrip · tabs">
                    <TabStrip aria-label="Example views" items={VIEW_TABS} value={tab} onChange={setTab} />
                    <p className="font-mono text-[11px] text-dim">selected: {tab}</p>
                </Section>

                <Section title="TabStrip · pills">
                    <TabStrip aria-label="Example filters" variant="pills" items={FILTER_PILLS} value={pill} onChange={setPill} />
                    <p className="font-mono text-[11px] text-dim">selected: {pill}</p>
                </Section>

                <Section title="MonoLabel">
                    <Row>
                        <MonoLabel size="xs">xs label</MonoLabel>
                        <MonoLabel size="sm">sm label</MonoLabel>
                        <MonoLabel size="md">md label</MonoLabel>
                        <MonoLabel size="lg">lg label</MonoLabel>
                    </Row>
                    <Row>
                        <MonoLabel tone="faint">faint</MonoLabel>
                        <MonoLabel tone="mute">mute</MonoLabel>
                        <MonoLabel tone="dim">dim</MonoLabel>
                        <MonoLabel tone="accent">accent</MonoLabel>
                        <MonoLabel tone="ok">ok</MonoLabel>
                        <MonoLabel tone="warn">warn</MonoLabel>
                        <MonoLabel tone="risk">risk</MonoLabel>
                        <MonoLabel tone="ink">ink</MonoLabel>
                    </Row>
                    {/* The weight is ONE utility from the kit; a canvas eyebrow at 700 is `weight="bold"`. */}
                    <Row>
                        <MonoLabel weight="normal" tone="ink">normal 400</MonoLabel>
                        <MonoLabel weight="medium" tone="ink">medium 500 · default</MonoLabel>
                        <MonoLabel weight="semibold" tone="ink">semibold 600</MonoLabel>
                        <MonoLabel weight="bold" tone="ink">bold 700 · eyebrow</MonoLabel>
                    </Row>
                </Section>

                <Section title="Chip">
                    <Row>
                        <Chip tone="neutral">Neutral</Chip>
                        <Chip tone="accent">Accent</Chip>
                        <Chip tone="ok">Ok</Chip>
                        <Chip tone="warn">Warn</Chip>
                        <Chip tone="risk">Risk</Chip>
                        <Chip tone="alert">Alert</Chip>
                        <Chip tone="info">Info</Chip>
                        <Chip tone="platform">Platform</Chip>
                        <Chip tone="solid">Popular</Chip>
                    </Row>
                    <Row>
                        <Chip size="sm" tone="neutral">Small</Chip>
                        <Chip size="sm" tone="accent">Small accent</Chip>
                        <Chip size="sm" tone="solid">Current</Chip>
                    </Row>
                    <Row>
                        <Chip dot tone="ok">Active</Chip>
                        <Chip dot tone="warn">In grace</Chip>
                        <Chip dot tone="risk">Locked</Chip>
                        <Chip dot tone="neutral">Dormant</Chip>
                        <Chip dot tone="accent" size="sm">Small dot</Chip>
                    </Row>
                    {/* The boxed dot: the disc inside the bordered, tinted pill (the door's answering chip; the pulse only on the live one). */}
                    <Row>
                        <Chip dot boxed tone="ok" size="sm" className="[&>span:first-child]:animate-pulse-live">Answering now</Chip>
                        <Chip dot boxed tone="neutral" size="sm">Nobody on duty right now</Chip>
                        <Chip dot boxed tone="warn">In grace</Chip>
                        <Chip dot boxed tone="risk">Locked</Chip>
                        <Chip dot boxed tone="accent">Boxed accent</Chip>
                    </Row>
                </Section>

                <Section title="StatStrip · strip">
                    <StatStrip
                        cells={[
                            { key: 'orgs', label: 'Orgs (example)', value: '1,204', sub: '+12 this week', subTone: 'ok' },
                            { key: 'seats', label: 'Seats in use', value: '412 / 500', tone: 'warn', sub: '88% of cap' },
                            { key: 'locked', label: 'Locked', value: '3', tone: 'risk', sub: 'post-grace' },
                        ]}
                        action={<a href="#">View all</a>}
                    />
                </Section>

                <Section title="SeatBar">
                    <div className="flex flex-col gap-6">
                        <SeatBar label="Internal members (example)" used={412} cap={500} sub="+126 clients · unlimited" />
                        <SeatBar label="Under 70% (example)" used={84} cap={200} size="sm" />
                        <SeatBar label="At cap (example)" used={100} cap={100} size="lg" />
                        <SeatBar label="Over cap (example)" used={530} cap={500} sub="30 over the tier cap" />
                        <SeatBar label="Unlimited (example)" used={1250} cap={Infinity} sub="Enterprise · no seat cap" />
                    </div>
                </Section>

                <Section title="Banner · edge">
                    <div className="flex flex-col gap-3">
                        <Banner tone="warn" title="Grace period ends in 6 days (example)" action={<a href="#">Update payment</a>}>
                            The last renewal failed. The org locks when the grace period ends.
                        </Banner>
                        <Banner tone="risk" title="Organisation locked (example)" action={<a href="#">Extend grace</a>}>
                            Members can sign in but every module is read-only.
                        </Banner>
                        <Banner tone="info" title="Scheduled maintenance (example)">
                            A short window of read-only access on Saturday.
                        </Banner>
                        <Banner tone="ok" title="Subscription active (example)">
                            Billing is current and no action is needed.
                        </Banner>
                    </div>
                </Section>

                <Section title="Banner · boxed">
                    <div className="flex flex-col gap-3">
                        <Banner variant="boxed" tone="warn" icon={<WarnGlyph />} title="Client role drifted (example)">
                            Two of the seven default permissions are missing.
                        </Banner>
                        <Banner variant="boxed" tone="info" icon={<Glyph />} title="Discord connected (example)" action={<a href="#">Manage</a>}>
                            Sign-in and role sync are live.
                        </Banner>
                    </div>
                </Section>

                <Section title="Panel">
                    <div className="flex flex-col gap-4">
                        <Panel
                            as="section"
                            wash="accent"
                            header={
                                <div className="flex items-center justify-between gap-3">
                                    <div>
                                        <MonoLabel size="md">Header · accent wash</MonoLabel>
                                        <div className="font-bold tracking-tight text-[17px] text-ink mt-2">Example panel</div>
                                    </div>
                                    <Chip tone="accent">Standard</Chip>
                                </div>
                            }
                            footer={
                                <>
                                    <ActionButton size="sm">Save</ActionButton>
                                    <ActionButton size="sm" variant="ghost">Cancel</ActionButton>
                                </>
                            }
                        >
                            <p className="text-[12.5px] text-mute leading-[1.55]">Body at the default md padding. The header carries the accent wash; the footer holds the actions.</p>
                        </Panel>
                        <Panel tone="danger" padding="sm">
                            <div className="font-semibold text-[13.5px] text-risk-soft">Danger panel (example)</div>
                            <p className="text-[12.5px] text-mute mt-1.5">Small padding. Delete-org and transfer-ownership live here.</p>
                        </Panel>
                        <Panel tone="ghost" padding="lg">
                            <div className="font-semibold text-[13.5px] text-ink">Ghost panel (example)</div>
                            <p className="text-[12.5px] text-mute mt-1.5">Large padding, chrome fill, subtle border.</p>
                        </Panel>
                    </div>
                </Section>

                <Section title="ActionButton">
                    <Row>
                        <ActionButton>Primary</ActionButton>
                        <ActionButton variant="ghost">Ghost</ActionButton>
                        <ActionButton variant="danger">Danger</ActionButton>
                        <ActionButton variant="link" trailing={<ArrowGlyph />}>Link</ActionButton>
                    </Row>
                    <Row>
                        <ActionButton size="sm" icon={<Glyph />}>Small primary</ActionButton>
                        <ActionButton size="sm" variant="ghost" trailing={<ArrowGlyph />}>Small ghost</ActionButton>
                        <ActionButton size="sm" variant="danger">Small danger</ActionButton>
                    </Row>
                    <Row>
                        <ActionButton loading>Saving</ActionButton>
                        <ActionButton variant="ghost" disabled>Disabled (fixable state only)</ActionButton>
                        <ActionButton variant="ghost" href="#" trailing={<ArrowGlyph />}>Anchor</ActionButton>
                    </Row>
                </Section>
            </div>
        </Surface>
    );
}

interface ExampleRow { id: string; subject: string; kind: string; stage: string; age: number }

const EXAMPLE_ROWS: readonly ExampleRow[] = [
    { id: 'r1', subject: 'Vex Calloway · clearance review (example)', kind: 'Vetting', stage: 'Checks', age: 11 },
    { id: 'r2', subject: 'Mara Quill · transfer to 2nd Flight (example)', kind: 'Transfer', stage: 'Agreed', age: 4 },
    { id: 'r3', subject: 'Conduct · withheld subject (example)', kind: 'Conduct', stage: 'Sealed', age: 2 },
];

const EXAMPLE_COLUMNS: readonly Column<ExampleRow>[] = [
    { key: 'subject', header: 'Subject', width: 'minmax(0,2fr)', render: r => r.subject },
    { key: 'kind', header: 'Kind', width: '110px', hideBelow: 'md', render: r => r.kind },
    { key: 'stage', header: 'Stage', width: '110px', sortable: true, render: r => r.stage },
    { key: 'age', header: 'Age', width: '72px', numeric: true, sortable: true, render: r => `${r.age}d` },
];

/**
 * The promoted primitives, on the console palette, under an accent switcher. The
 * switcher is a typed hex: this file sits inside the colour-literal guard, so no
 * preset swatches live here — type one, and the console column re-tints through the
 * same `accentSurfaceVars` bridge the tenant uses (lib/orgTheme.ts).
 */
function F09Showcase() {
    const [accent, setAccent] = useState('');
    const [seg, setSeg] = useState('unclaimed');
    const [live, setLive] = useState(true);
    const [digest, setDigest] = useState(false);
    const [days, setDays] = useState(30);
    const [modalOpen, setModalOpen] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [expanded, setExpanded] = useState<string | null>(null);
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const [seq, setSeq] = useState(0);

    const vars = accentSurfaceVars(accent, 'dark');
    const accentValid = accent === '' || vars !== null;

    const push = (variant: ToastItem['variant'], message: string, description: string, persistent = false) => {
        const id = `t${seq}`;
        setSeq(n => n + 1);
        setToasts(prev => [...prev, { id, message, description, variant, durationMs: variant === 'warning' ? 8000 : 5000, persistent, createdAt: Date.now() + seq }]);
    };
    const dismiss = (id: string) => setToasts(prev => prev.filter(t => t.id !== id));

    return (
        <Surface kind="console" className="min-w-0" style={vars ?? undefined}>
            <div className="px-6 py-10 flex flex-col gap-10 max-w-[760px]">
                <div>
                    <MonoLabel size="md" tone="accent">F09 · primitives by promotion</MonoLabel>
                    <h2 className="font-sans font-bold tracking-tight text-[22px] text-ink mt-2">Console palette, any accent</h2>
                    <p className="text-[12.5px] text-mute mt-1.5">Example data only. Type an org accent to re-tint every primitive below through the tenant's own bridge.</p>
                </div>

                <Section title="Field · TextInput · Select · TextArea">
                    <Field label="Org accent" hint="A hex, e.g. the demo org's amber. Leave empty for the surface default." error={accentValid ? undefined : 'That is not a colour the bridge can read.'}>
                        <TextInput value={accent} onChange={e => setAccent(e.target.value.trim())} placeholder="#……" inputMode="text" autoComplete="off" spellCheck={false} />
                    </Field>
                    <Field label="Sensitivity" hint="Who may open the case." required>
                        <Select defaultValue="routine">
                            <option value="routine">Routine · any caseworker</option>
                            <option value="restricted">Restricted · named readers only</option>
                            <option value="sealed">Sealed · break-glass logged</option>
                        </Select>
                    </Field>
                    <Field label="Reason" required hint="Breaking a seal needs a reason. It is filed to the log with your name.">
                        <TextArea placeholder="Why the seal is being broken" />
                    </Field>
                </Section>

                <Section title="Switch · live">
                    <Switch label="Alert me when a case ages past 7 days" hint="Applies to cases you own." checked={live} onChange={setLive} consequence="Takes effect now. Nothing to save." />
                    <Switch label="Daily digest instead of live alerts" hint="One message, 08:00 your time." checked={digest} onChange={setDigest} />
                    <Switch label="Auto-create nets from Discord" hint="Needs a bound guild first." checked={false} onChange={() => undefined} disabled />
                </Section>

                <Section title="Segmented · 2–3 views">
                    <Segmented
                        label="Which cases"
                        value={seg}
                        onChange={setSeg}
                        options={[{ value: 'yours', label: 'Yours' }, { value: 'unclaimed', label: 'Unclaimed' }, { value: 'all', label: 'All' }]}
                    />
                    <Segmented size="sm" label="Density" value="house" onChange={() => undefined} options={[{ value: 'house', label: 'House' }, { value: 'compact', label: 'Compact' }]} />
                </Section>

                <Section title="Slider · thresholds only">
                    <Slider label="Probation length" value={days} min={7} max={120} onChange={setDays} unit="days" precise />
                </Section>

                <Section title="Toast · ToastHost">
                    <Row>
                        <ActionButton variant="ghost" size="sm" onClick={() => push('success', 'Request completed', 'Filed to the ledger as JR-4172.')}>ok</ActionButton>
                        <ActionButton variant="ghost" size="sm" onClick={() => push('warning', 'Deposit still unmatched', 'Nothing arrived under that reference in 7 days.')}>warn</ActionButton>
                        <ActionButton variant="ghost" size="sm" onClick={() => push('error', "Couldn't seal the case", 'The server did not answer. Try again.')}>risk · sticky</ActionButton>
                        <ActionButton variant="ghost" size="sm" onClick={() => push('info', 'Nightwatch moved to 21:30 UTC', 'Your seat is unchanged.')}>info</ActionButton>
                    </Row>
                    <p className="text-[12px] text-faint">Hover or focus the stack to pause it. Esc clears it. Risk never auto-dismisses.</p>
                    <ToastHost toasts={toasts} onDismiss={dismiss} />
                </Section>

                <Section title="Modal · on native dialog">
                    <Row>
                        <ActionButton variant="ghost" size="sm" onClick={() => setModalOpen(true)}>Open the standard dialog</ActionButton>
                        <Switch label="Pretend the form is dirty" checked={dirty} onChange={setDirty} />
                    </Row>
                    <Modal
                        open={modalOpen}
                        onClose={() => setModalOpen(false)}
                        title="Extend probation"
                        consequence="The member is told the new date the moment you confirm."
                        eyebrow="Example"
                        dirty={dirty}
                        // A real question. Chrome closes the dialog on a second Esc with no user activation
                        // between, whatever the handler does; after Cancel the kit opens it again, the field as typed.
                        confirmDiscard={() => window.confirm('Discard your changes?')}
                        onSubmit={() => { setModalOpen(false); push('success', 'Probation extended', 'By 30 days, to the next posting cycle.'); }}
                        footer={
                            <>
                                <ActionButton variant="ghost" onClick={() => setModalOpen(false)}>Keep as is</ActionButton>
                                <ActionButton type="submit">Extend 30 days</ActionButton>
                            </>
                        }
                    >
                        <Field label="Reason" required hint="Filed on the record.">
                            <TextInput placeholder="One line" />
                        </Field>
                    </Modal>
                </Section>

                <Section title="Popover · a choice, not a decision">
                    <Popover
                        label="Sensitivity"
                        role="menu"
                        trigger={p => <ActionButton variant="ghost" size="sm" {...p}>Sensitivity ▾</ActionButton>}
                    >
                        <div className="flex flex-col gap-1 min-w-48">
                            {['Routine', 'Restricted', 'Sealed'].map(o => (
                                <button key={o} type="button" role="menuitem" className="text-left text-[12.5px] text-ink rounded-md px-2.5 py-2 hover:bg-panel-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">{o}</button>
                            ))}
                        </div>
                    </Popover>
                </Section>

                <Section title="RowTable · 56px rows, expand in place">
                    <RowTable<ExampleRow>
                        caption="Casework (example)"
                        columns={EXAMPLE_COLUMNS}
                        rows={EXAMPLE_ROWS}
                        rowKey={r => r.id}
                        sort={{ key: 'age', dir: 'desc', label: 'Sorted by age · oldest first' }}
                        onSort={() => undefined}
                        expandedKey={expanded}
                        onExpand={setExpanded}
                        renderExpanded={r => (
                            <div className="flex flex-col gap-3">
                                <p className="text-[12.5px] text-mute">Both flight leads have agreed. Effective at the next posting cycle; the record updates itself. ({r.kind})</p>
                                <Row>
                                    <ActionButton size="sm">Approve</ActionButton>
                                    <ActionButton size="sm" variant="ghost">Open file</ActionButton>
                                </Row>
                            </div>
                        )}
                        total={94}
                        onLoadMore={() => undefined}
                    />
                </Section>
            </div>
        </Surface>
    );
}

/**
 * Session 3 — the kit. Nine components with one owner each. Example data throughout; the
 * timestamps are pinned to a fixed `now` so the visual check is stable.
 */
/**
 * The seven platform notice shapes, as EXAMPLE DATA on the showcase's pinned clock (Sat 19 Sep 2026, 20:15 UTC). Billing
 * is the portal's: drawn apart, never in the slot.
 */
function exampleNotices(now: number): PlatformNoticeData[] {
    const MIN = 60_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const base = (over: Partial<PlatformNoticeData> & Pick<PlatformNoticeData, 'id' | 'kind' | 'title' | 'stillWorks'>): PlatformNoticeData => ({
        content: over.stillWorks, type: null, audience: 'members', createdAt: iso(now - 60 * MIN), expiresAt: null,
        component: null, startsAt: null, endsAt: null, policyPath: null, updatedAt: iso(now - 60 * MIN), ...over,
    });
    const resolvedFrom = now - 26 * 60 * MIN;
    return [
        base({ id: 'kit-release', kind: 'release', component: 'platform', title: 'v16.0 is live', stillWorks: 'What your org turns on is up to your officers.' }),
        base({ id: 'kit-resolved', kind: 'resolved', component: 'voice', title: 'Voice boards are back', stillWorks: 'Discord stopped answering us. Boards said Unavailable until it came back.', startsAt: iso(resolvedFrom), endsAt: iso(resolvedFrom + 134 * MIN), expiresAt: iso(resolvedFrom + 134 * MIN + 24 * 60 * MIN) }),
        base({ id: 'kit-maintenance', kind: 'maintenance', component: 'database', title: 'MyRSI goes offline while we move the database', stillWorks: 'Nothing you’ve filed is lost.', startsAt: '2026-09-20T03:00:00.000Z', endsAt: '2026-09-20T03:40:00.000Z', expiresAt: '2026-09-20T03:40:00.000Z' }),
        base({ id: 'kit-policy', kind: 'policy', component: 'platform', title: 'We’re changing how long we keep voice session logs', content: '90 days becomes 30.', stillWorks: 'Nothing about your org’s records changes.', startsAt: '2026-10-14T00:00:00.000Z', policyPath: '/privacy' }),
        base({ id: 'kit-degraded', kind: 'degraded', component: 'catalogue', title: 'Ship and commodity prices are 3 days old', stillWorks: 'Our catalogue sync is behind. Your own stock figures are fine.' }),
        base({ id: 'kit-incident', kind: 'incident', component: 'voice', title: 'Voice channel occupancy isn’t updating', stillWorks: 'Voice works. Boards show Unavailable until this clears. Moving people between Discord nets won’t work until then.', startsAt: iso(now - 35 * MIN) }),
        base({ id: 'kit-billing', kind: 'billing', audience: 'portal', title: 'Your org is at 412 of 500 members', stillWorks: 'At 500 you can’t add another member until the limit goes up. Nothing switches off, and clients stay unlimited.' }),
    ];
}

/** The same six parts and the same confirm on one row of a list, rows framed by one Panel. Example data only. */
function CompactSettingsSpecimen() {
    const [stores, setStores] = useState(true);
    const [clients, setClients] = useState(false);
    const [kit, setKit] = useState(false);
    const later = (set: (v: boolean) => void) => (next: boolean) => new Promise<void>((resolve) => { window.setTimeout(() => { set(next); resolve(); }, 600); });
    return (
        <Panel padding="none" className="max-w-[820px]">
            <div className="divide-y divide-line-2">
                <Setting
                    density="compact"
                    name="Warehouse"
                    explainer="Tracks what the org owns and where it is stored, with per-unit stock and a request-to-draw flow."
                    now={stores ? '214 stock lines and 9 open draw requests.' : ''}
                    stateNote={stores ? 'in-use' : undefined}
                    consequence={{ count: 61, who: 'everyone holding warehouse:view', what: 'Warehouse' }}
                    lands={[{ label: 'Warehouse', href: '#kit-setting' }]}
                    checked={stores}
                    onChange={later(setStores)}
                >
                    {stores && (
                        <Setting
                            density="compact"
                            name="Can clients see the stock?"
                            explainer="Clients see what is in store and raise a draw request. They never see who drew what."
                            now=""
                            consequence={{ audience: 'Every client', gains: 'the stock list' }}
                            lands={[]}
                            checked={clients}
                            onChange={later(setClients)}
                        />
                    )}
                </Setting>
                <Setting
                    density="compact"
                    name="Quartermaster"
                    explainer="Log the kit your org owns, issue it for operations, record what came back."
                    now=""
                    stateNote="never-on"
                    consequence={{ count: 412, who: 'everyone holding qm:view', what: 'Quartermaster' }}
                    lands={[]}
                    checked={kit}
                    onChange={later(setKit)}
                />
                <Setting
                    density="compact"
                    name="Government"
                    explainer="Elections, offices, legislation, and a tribunal if you want one."
                    now=""
                    consequence={{ count: 412, who: 'everyone holding gov:view', what: 'Government' }}
                    lands={[]}
                    checked={false}
                    onChange={() => undefined}
                    disabled
                />
            </div>
        </Panel>
    );
}

function KitShowcase() {
    // A fixed clock: 2026-09-19 20:15 UTC. Every lease, age and as-of below is relative to it.
    const NOW = Date.UTC(2026, 8, 19, 20, 15);
    const [sellAsOrg, setSellAsOrg] = useState(false);
    const [pagePublic, setPagePublic] = useState(false);
    const [uplift, setUplift] = useState(true);
    const [eraOffered, setEraOffered] = useState(true);
    const [sent, setSent] = useState<string | null>(null);
    // One viewer preference for every dated cell on the page, so a withheld row and its siblings agree.
    const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' as const };
    const notices = exampleNotices(NOW);

    type ContactEntry =
        | { id: string; date: string; text: string; level: string; by: string }
        | { id: string; withheld: WithheldInfo };
    const contactLog: ContactEntry[] = [
        { id: 'c1', date: '2026-09-14T19:02:00Z', text: 'Two Cutlasses shadowed the convoy at Yela, broke off at range', level: 'L2', by: 'Voss' },
        { id: 'c2', withheld: { reason: 'Above your clearance', level: 'L5', date: '2026-09-11T08:40:00Z', grantor: 'Set on your record, through vetting' } },
        { id: 'c3', withheld: { reason: 'Client-identifying marker · no clearance overrides it', date: '2026-09-09T21:10:00Z' } },
        { id: 'c4', date: '2026-09-02T14:30:00Z', text: 'Wreck field picked clean before we arrived. Second time this month', level: 'L1', by: 'Holt' },
    ];
    const contactColumns: Column<ContactEntry>[] = [
        { key: 'date', header: 'Date', width: '96px', render: (e) => ('date' in e ? e.date.slice(0, 10) : '') },
        { key: 'entry', header: 'Entry', width: '2fr', render: (e) => ('text' in e ? e.text : '') },
        { key: 'level', header: 'Level · by', width: '120px', hideBelow: 'md', render: (e) => ('level' in e ? `${e.level} · ${e.by}` : '') },
    ];

    return (
        <Surface kind="console" className="min-w-0">
            <div className="px-6 py-10 flex flex-col gap-10 max-w-[760px]">
                <div>
                    <MonoLabel size="md" tone="accent">Session 3 · the kit</MonoLabel>
                    <h2 className="font-sans font-bold tracking-tight text-[22px] text-ink mt-2">Nine components, one owner each</h2>
                    <p className="text-[12.5px] text-mute mt-1.5">Example data. Every timestamp is relative to a pinned clock (19 Sep 2026, 20:15 UTC).</p>
                </div>

                <Section title="StatusChip · the word decides the hue">
                    <Row>
                        <StatusChip word="Live" dot live />
                        <StatusChip word="As of" />
                        <StatusChip word="Frozen" />
                        <StatusChip word="Unknown" />
                        <StatusChip word="Withheld" />
                        <StatusChip word="Expiring" />
                        <StatusChip word="Lapsed" />
                        <StatusChip word="Action" />
                        <StatusChip word="Resolved" />
                        <StatusChip word="FYI" />
                        <StatusChip word="Recent records only" size="sm" />
                    </Row>
                    <p className="text-[12px] text-mute">A word not in <span className="font-mono text-ink">lib/statusVocabulary.ts</span> renders as Unknown and throws in development.</p>
                </Section>

                <Section title="Provenance · three states, the fourth is silence">
                    <p className="text-[12px] text-mute">A complete server read renders nothing. There is nothing to disclose. Below: a cache read and a capped read.</p>
                    <Provenance scope="cache" counted={200} of={null} what="requests" whose="your" oldest="2026-06-12T00:00:00Z" onSearchServer={() => undefined} />
                    <Provenance scope="partial" counted={5000} of={8412} what="entries" onNarrow={() => undefined} />
                    <ProvenanceEmpty scope="cache" counted={200} of={null} what="requests" onSearchServer={() => undefined} />
                </Section>

                <Section title="Group provenance · four states, never a fifth (Search, 27p)">
                    <p className="text-[12px] text-mute">One line a result group: where it looked. A capped group names its cap; a group not answered yet shimmers. Narrow the window for the phone words.</p>
                    <div className="overflow-hidden rounded-[10px] border border-line">
                        <GroupProvenance headingLevel={3} label="Intelligence" icon="fa-eye" iconClassName="text-alert" count={6} state="server" />
                        <GroupProvenance headingLevel={3} label="Service requests" icon="fa-list-ul" iconClassName="text-info" count={20} truncated cap={20} state="recent" />
                        <GroupProvenance headingLevel={3} label="Wiki" icon="fa-book" iconClassName="text-accent" count={null} state="failed" onRetry={() => undefined} />
                        <GroupProvenance headingLevel={3} label="Listings" icon="fa-store" iconClassName="text-ok" count={null} state="off" />
                        <GroupProvenance headingLevel={3} label="Operations" icon="fa-sitemap" iconClassName="text-warn" count={null} state={null} />
                    </div>
                </Section>

                <Section title="Withheld · keeps its place, keeps its count, explains the mechanism">
                    <RowTable
                        columns={contactColumns}
                        rows={contactLog}
                        rowKey={(e) => e.id}
                        caption="Contact log (example)"
                        withheld={(e) => ('withheld' in e ? e.withheld : null)}
                        prefs={PREFS}
                        total={6}
                        onLoadMore={() => undefined}
                    />
                    <WithheldSummary
                        withheld={2}
                        total={6}
                        what="entries"
                        reasons={[
                            { count: 1, mechanism: 'Above your clearance', how: 'Your clearance is set on your record, through vetting in People Ops.' },
                            { count: 1, mechanism: 'Client-identifying marker', how: 'No clearance overrides it. It is withheld from everyone outside the case. The marker is set by whoever filed the entry.' },
                        ]}
                    />
                </Section>

                <Section title="Lease · never a bare true/false">
                    <Lease what="On duty" endsAt={NOW + (2 * 60 + 46) * 60_000} setBy={{ name: 'you', at: NOW - 167 * 60_000, self: true }} consequence="Dispatch can assign you" onExtend={() => undefined} onClear={() => undefined} now={NOW} />
                    <Lease what="Quartermaster" endsAt={NOW + 6 * 24 * 60 * 60_000} setBy={{ name: 'the May election', at: NOW - 128 * 24 * 60 * 60_000 }} grants="Grants qm:issue until 14 Nov" onExtend={() => undefined} extendLabel="Renew" now={NOW} />
                    <Lease what="TAC-1" endsAt={NOW + 9 * 60_000} setBy={{ name: 'Voss', at: NOW - 51 * 60_000 }} consequence="Net priority holds while you are on it" onExtend={() => undefined} now={NOW} />
                    <Lease what="On duty" endsAt={NOW - 71 * 60_000} setBy={{ name: 'you', at: NOW - 5 * 60 * 60_000, self: true }} lastSeenAt={NOW - 104 * 60_000} onRestart={() => undefined} restartLabel="Go on duty" now={NOW} />
                </Section>

                <Section title="Freshness · a column, not a banner; never zero">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                        <div><MonoLabel size="xs" tone="faint">TAC-1 · our carrier</MonoLabel><div className="mt-1"><Freshness state="live" value="6 on the net" now={NOW} /></div></div>
                        <div><MonoLabel size="xs" tone="faint">High Command · Discord gateway</MonoLabel><div className="mt-1"><Freshness state="as-of" value="4 on the net" at={NOW - 3 * 60_000} source="polled, not streamed" now={NOW} /></div></div>
                        <div><MonoLabel size="xs" tone="faint">Rescue 1 · Discord gateway</MonoLabel><div className="mt-1"><Freshness state="frozen" lastKnown="2 on the net" at={NOW - 27 * 60_000} reason="The worker is down" now={NOW} /></div></div>
                        <div><MonoLabel size="xs" tone="faint">Salvage freq 74.2 · in-game only</MonoLabel><div className="mt-1"><Freshness state="unknown" reason="We cannot see this net" because="It is on the board because a plan references it" now={NOW} /></div></div>
                    </div>
                    <p className="text-[12px] text-mute">When the carrier itself cannot be read, the line where Freshness sits is CarrierUnavailable: the chip and one sentence naming the carrier, and no figure at all.</p>
                    <div><MonoLabel size="xs" tone="faint">Dispatch comms · LiveKit</MonoLabel><div className="mt-1"><CarrierUnavailable sentence="LiveKit may be down or having problems right now." data-testid="kit-carrier-unavailable" /></div></div>
                </Section>

                <Section title="Reach · the count is the confirmation">
                    <Reach
                        total={41}
                        channels={[
                            { key: 'app', label: 'In the app', count: 23 },
                            { key: 'discord', label: 'Discord only', count: 18 },
                            { key: 'push', label: 'Push device', count: 29 },
                        ]}
                        unreachable={{ count: 3, why: 'no push device, not in the guild, not signed in', names: ['R. Halloway', 'T. Okafor', 'M. Lindqvist'] }}
                        note="An EAM ignores quiet hours and cannot be muted. That is why it says so here."
                        send={{ onSend: () => setSent('Sent to 41 (example · nothing was sent)') }}
                        narrow={{ label: 'Narrow to my wing (9)', onNarrow: () => setSent('Narrowed to 9 (example)') }}
                    />
                    {sent && <p className="font-mono text-[11px] text-dim">{sent}</p>}
                </Section>

                <Section title="Owed work · three rows, three kinds">
                    <div className="border border-line rounded-[10px] overflow-hidden divide-y divide-line-2">
                        <OwedRow kind="action" title="Holt's deposit of 2,400,000 aUEC is waiting on an approver" detail="Three people can clear this. Whoever does, it closes for all three." at={NOW - 4 * 60 * 60_000} others={2} onOpen={() => undefined} onDelete={() => undefined} now={NOW} />
                        <OwedRow kind="resolved" title="A kit request for 4 medigel was waiting on a quartermaster" resolvedBy={{ name: 'Mara Voss', after: 'issued it 40 minutes after you were told' }} at={NOW - 26 * 60 * 60_000} onOpen={() => undefined} onDelete={() => undefined} now={NOW} />
                        <OwedRow kind="fyi" title="4 wiki pages were edited in Doctrine" detail="Same source and category within an hour, grouped at read time. Nothing personal is ever grouped." at={NOW - 2 * 60 * 60_000} grouped={4} onOpen={() => undefined} onDelete={() => undefined} now={NOW} />
                    </div>
                    <p className="text-[12px] text-mute">The needs-you rail's dressing: a toned category tile before the text and the open control's word on the right. `hot` fills it with the accent. Both are optional; the bell renders without them.</p>
                    <div className="border border-line rounded-[10px] overflow-hidden divide-y divide-line-2">
                        <OwedRow kind="action" density="compact" title="Medical evac at Daymar. The pickup clock ran out 6 minutes ago" detail="REF-9F4D2E · Critical · you are lead" at={NOW - 26 * 60_000} tile={{ icon: 'fa-kit-medical', tone: 'risk' }} cta={{ label: 'OPEN', hot: true }} onOpen={() => undefined} now={NOW} />
                        <OwedRow kind="action" density="compact" title="Two access requests are waiting on you" detail="Permissions · the oldest is 3 days old" at={NOW - 3 * 24 * 60 * 60_000} others={1} tile={{ icon: 'fa-key', tone: 'info' }} cta={{ label: 'REVIEW' }} onOpen={() => undefined} now={NOW} />
                    </div>
                    <p className="text-[12px] text-mute">The rail variant: no kind line above the title. Tile · title · ONE mono meta line · the word. What the kind line said folds into the meta ("18 people can do this · nobody has yet"), and the row never offers Remove. The bell keeps `house`.</p>
                    <div className="border border-line rounded-[10px] overflow-hidden divide-y divide-line-2">
                        <OwedRow kind="action" variant="rail" density="compact" title="Medical Evac at Daymar · SLA breached 6 minutes ago" detail="REF-9F4D2E · CRITICAL · YOU ARE LEAD" at={NOW - 26 * 60_000} tile={{ icon: 'fa-triangle-exclamation', tone: 'risk' }} cta={{ label: 'OPEN', hot: true }} onOpen={() => undefined} now={NOW} />
                        <OwedRow kind="action" variant="rail" density="compact" title="Ship Recovery waiting on triage for 22 minutes" at={NOW - 22 * 60_000} others={17} tile={{ icon: 'fa-user-clock', tone: 'warn' }} cta={{ label: 'TRIAGE' }} onOpen={() => undefined} now={NOW} />
                        <OwedRow kind="action" variant="rail" density="compact" title="Certification review for Mira Sovik · SAR Pilot II" detail="ACADEMY · AWAITING YOUR VERDICT" at={NOW - 3 * 60 * 60_000} tile={{ icon: 'fa-clipboard-check', tone: 'info' }} cta={{ label: 'REVIEW' }} onOpen={() => undefined} onDelete={() => undefined} now={NOW} />
                    </div>
                </Section>

                <Section title="Uplift notice · changes to you, never blocks, max five">
                    {uplift ? (
                        <UpliftNotice
                            version="16.0"
                            lead="Here's what changed for you."
                            items={[
                                { key: 'duty', tag: 'Duty', icon: 'fa-clock-rotate-left', title: 'You can see when your duty runs out, and top it up', body: 'Going on duty now starts a three-hour shift that you can see and top up. **If you were on duty when v16 arrived, you stayed on.**' },
                                { key: 'fleet', tag: 'Fleet', icon: 'fa-rocket', title: "6 hull placements couldn't be moved", body: 'Listed, not lost.', action: { label: 'Have a look →', onClick: () => undefined }, alsoInNotices: true },
                                { key: 'comms', tag: 'Comms', icon: 'fa-headset', title: 'Your channels became nets with the same names', body: 'Nothing to do.' },
                                { key: 'notices', tag: 'Notices', icon: 'fa-bell', title: 'Notices go away when somebody deals with them', body: 'You can delete any notice that doesn’t need you.' },
                                { key: 'profile', tag: 'Record', icon: 'fa-id-card', title: "You have a profile now, and it's empty on purpose", body: '**Nothing was filled in for you.** Nobody sees a field until you show it.', action: { label: 'Open my record', onClick: () => undefined } },
                            ]}
                            moreCount={2}
                            onMore={() => undefined}
                            onDismiss={() => setUplift(false)}
                            onChangelog={() => setUplift(false)}
                        />
                    ) : (
                        <ActionButton variant="ghost" size="sm" onClick={() => setUplift(true)}>Show the notice again</ActionButton>
                    )}
                </Section>

                <Section title="Voices · who is speaking, as a word and a hue">
                    <Row>
                        <VoiceMark voice="org" />
                        <VoiceMark voice="platform" />
                        <VoiceMark voice="build" />
                    </Row>
                    <Row>
                        <VoiceMark voice="org" size="sm" />
                        <VoiceMark voice="platform" size="sm" />
                        <VoiceMark voice="build" size="sm" />
                    </Row>
                    <p className="text-[12px] text-mute">The org speaks in the alert hue, the build in the org’s accent. MyRSI’s plate is a literal violet no org theme can reach: an org that picks a violet accent still cannot draw it.</p>
                    <div className="border border-line rounded-[10px] overflow-hidden divide-y divide-line-2">
                        <OwedRow kind="fyi" voice="org" title="Emergency message from Kael Drexler" detail="Open it now." at={NOW - 6 * 60_000} onOpen={() => undefined} now={NOW} />
                        <OwedRow kind="action" voice="build" title="6 hull placements couldn’t be moved" detail="Listed, not lost." at={NOW - 3 * 60 * 60_000} onOpen={() => undefined} now={NOW} />
                    </div>
                </Section>

                <Section title="One slot, seven shapes · MyRSI’s notices">
                    <p className="text-[12px] text-mute">The top of the org app, in slot order and in the reader’s zone. Incident and degraded stay until they are resolved, and a policy until each member acknowledges it.</p>
                    <div className="border border-line rounded-[10px] overflow-hidden" aria-label="Notices from MyRSI (example)" role="region">
                        {sortForSlot(notices).map((n) => (
                            <PlatformNotice key={n.id} notice={n} now={NOW} prefs={PREFS} variant="strip" onDismiss={() => undefined} onAcknowledge={() => undefined} />
                        ))}
                    </div>
                    <p className="text-[12px] text-mute">One notice at a time takes the slot.</p>
                    {notices.filter((n) => n.kind === 'billing').map((n) => (
                        <PlatformNotice key={n.id} notice={n} now={NOW} prefs={PREFS} onDismiss={() => undefined} />
                    ))}
                </Section>

                <Section title="One setting · six parts, consequence in people, no save bar">
                    <Setting
                        name="Can members sell things as the org?"
                        explainer="When this is on, a listing can be posted by the organisation instead of by a person. Money goes to the treasury and the rating attaches to the org, not the seller."
                        now="0 of 14 live listings are the org's. 412 members can list as themselves."
                        consequence={{ count: 6, who: 'everyone holding marketplace:sell_as_org', what: 'the ability to commit org stock', not: 'Not the 412 who can list.', alsoTrue: 'Stock below your own minimum levels still cannot be listed. That rule is not a setting.' }}
                        lands={[{ label: 'Marketplace › Listings', href: '#kit-setting' }, { label: 'Roles › who holds it', href: '#kit-setting' }]}
                        checked={sellAsOrg}
                        onChange={(next) => new Promise<void>((resolve) => { window.setTimeout(() => { setSellAsOrg(next); resolve(); }, 600); })}
                    />
                </Section>

                <Section title="The words-only consequence · an audience nobody can count">
                    <Setting
                        name="Public page"
                        explainer="This page becomes readable without signing in. Anyone with the address sees exactly this. No member names, no conduct, no client identities."
                        now="Nobody outside the org can see it. The address answers with the sign-in door."
                        consequence={{
                            audience: 'Anyone with the address',
                            gains: 'this page, exactly as previewed',
                            not: 'It does not list you in the directory. That is the second switch, and it stays off.',
                            alsoTrue: 'Reversible, immediately: unpublishing takes the page down at once, and nothing you wrote is deleted by turning it off.',
                        }}
                        lands={[]}
                        checked={pagePublic}
                        onChange={(next) => new Promise<void>((resolve) => { window.setTimeout(() => { setPagePublic(next); resolve(); }, 600); })}
                    />
                </Section>

                <Section title="Compact rows · many settings on one page (Admin 1m)">
                    <p className="text-[12px] text-mute">The same parts and the same confirm, one row each. The chip carries the state; a list of these says once, above it, that a switch that is off is the org’s choice. Only doors that open are drawn.</p>
                    <CompactSettingsSpecimen />
                </Section>

                <Section title="StateRail · a report is never a percentage (Help 26g)">
                    <div className="grid max-w-[640px] grid-cols-1 gap-4 sm:grid-cols-2">
                        {([
                            { words: "With your org's admins", note: 'Nobody has opened it yet', reached: 1, settled: false },
                            { words: 'Passed on', note: null, reached: 2, settled: false },
                            { words: "Can't reproduce", note: 'Waiting on you', reached: 4, settled: false },
                            { words: 'Fixed', note: 'In 16.0.1 (example)', reached: 4, settled: true },
                        ] as const).map((r) => (
                            <div key={r.words} className="flex flex-col gap-[5px]">
                                <span className="text-[11px] font-semibold leading-none text-ink-2">{r.words}</span>
                                {r.note && <span className="text-[10.5px] leading-[1.3] text-mute">{r.note}</span>}
                                <StateRail reached={r.reached} settled={r.settled} label={r.words} className="mt-0.5" />
                            </div>
                        ))}
                    </div>
                </Section>

                <Section title="Era · offered, never automatic">
                    {eraOffered ? (
                        <EraOffer
                            next={4}
                            current={{ number: 3, days: 142 }}
                            trigger={{ what: 'The catalogue sync saw a major patch', at: NOW - 4 * 60 * 60_000 }}
                            survives={['Every Q-Record and issuance history', 'Places, catalogues and your minimum levels', 'The whole treasury ledger, forever', 'Hull records, with insurance timers reset']}
                            changes={[
                                { text: 'units of physical stock zeroed by one signed movement per line, reversible for 7 days', count: 4312 },
                                { text: 'open issuances closed as wiped. Nobody is chased for a rifle the game deleted', count: 37 },
                                { text: 'stock-linked listings deactivated, their live contracts left running', count: 3 },
                                { text: 'A rebuild list is generated from your own minimum levels. The first useful page of the new era' },
                            ]}
                            onStart={() => setEraOffered(false)}
                            onDismiss={() => setEraOffered(false)}
                            now={NOW}
                            prefs={PREFS}
                        />
                    ) : (
                        <Row>
                            <EraMark number={4} />
                            <ActionButton variant="ghost" size="sm" onClick={() => setEraOffered(true)}>Offer again</ActionButton>
                        </Row>
                    )}
                </Section>
            </div>
        </Surface>
    );
}

export default function KitPreview() {
    return (
        <Surface kind="landing">
            <TopBar
                size="md"
                brand={<BrandMark size="md" icon={<Glyph />} />}
                left={<Chip tone="warn" size="sm">Dev only</Chip>}
                right={<MonoLabel size="md" tone="dim">/__kit</MonoLabel>}
            />
            <div className="px-6 py-8 max-w-[1200px]">
                <MonoLabel size="md" tone="accent">Primitive kit · phase 0</MonoLabel>
                <h1 className="font-sans font-bold tracking-tight text-[28px] text-ink mt-2">Dev-only preview</h1>
                <p className="text-[13px] text-mute mt-2 max-w-[640px] leading-[1.55]">
                    This page renders only in development builds at <span className="font-mono text-ink">/__kit</span>.
                    Every figure below is example data, not a live organisation. The console and operator
                    columns render the same primitives in each surface palette.
                </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 border-t border-line-2">
                <KitColumn kind="console" />
                <div className="lg:border-l border-line-2 min-w-0">
                    <KitColumn kind="operator" />
                </div>
            </div>

            <div className="border-t border-line-2">
                <F09Showcase />
            </div>

            <div className="border-t border-line-2">
                <KitShowcase />
            </div>

            {/* One navigation system (ModuleHeader, its sections, page tabs, a record page's crumbs). */}
            <div className="border-t border-line-2">
                <KitPreviewNav />
            </div>

            {/* The Logistics kit parts. */}
            <div className="border-t border-line-2">
                <KitPreviewLogistics />
            </div>

            {/* The money kit parts. */}
            <div className="border-t border-line-2">
                <MoneyKitPreview />
            </div>

            {/* The Fleet kit parts. */}
            <div className="border-t border-line-2">
                <FleetKitPreview />
            </div>

            {/* The Government parts (1o, the material layer). */}
            <div className="border-t border-line-2">
                <GovernmentKitPreview />
            </div>

            {/* The Intelligence parts (1m, the material layer): the threat word, the pips, the subject chip, the rail. */}
            <div className="border-t border-line-2">
                <IntelligenceKitPreview />
            </div>

            {/* The People Ops parts: the stage board, the seal band, a withheld age, a former member. */}
            <div className="border-t border-line-2">
                <PeopleOpsKitPreview />
            </div>

            {/* The Academy parts: two tracks, the verdict cell, the award seal. */}
            <div className="border-t border-line-2">
                <AcademyKitPreview />
            </div>

            {/* The Marketplace parts: the backed badge, the rating dial, the org-as-actor mark. */}
            <div className="border-t border-line-2">
                <MarketplaceKitPreview />
            </div>

            {/* A parent switch and its features as one family (Logistics 1m). */}
            <div className="border-t border-line-2">
                <SettingFamilyPreview />
            </div>

            {/* One filter bar and one pager: every part and state. */}
            <div className="border-t border-line-2">
                <FilterKitPreview />
            </div>

            {/* v16 Broadcasts: the org's notice, as a group of rows (member home, client home, the door). */}
            <div className="border-t border-line-2">
                <OrgNoticeKitPreview />
            </div>

            {/* The element in one shape and the week's cover. */}
            <div className="border-t border-line-2">
                <DutyKitPreview />
            </div>

            <div className="px-6 py-10 border-t border-line-2">
                <Section title="Landing · StatStrip grid">
                    <StatStrip
                        variant="grid"
                        cells={[
                            { key: 'orgs', label: 'Organisations (example)', value: '1,204', sub: 'across every tier' },
                            { key: 'members', label: 'Members (example)', value: '38k', sub: 'internal + clients' },
                            { key: 'ops', label: 'Operations run (example)', value: '9,410', sub: 'last 30 days', subTone: 'accent' },
                            { key: 'uptime', label: 'Uptime (example)', value: '99.9%', sub: 'trailing 90 days', subTone: 'ok' },
                        ]}
                    />
                </Section>
            </div>
        </Surface>
    );
}

/** SettingFamily, open with one feature off; flip the parent to see the members go. */
function SettingFamilyPreview() {
    const [parentOn, setParentOn] = useState(true);
    const [on, setOn] = useState<Record<string, boolean>>({ Quartermaster: true, Warehouse: false, Blueprints: true });
    const member = (name: string, does: string, now: string) => (
        <Setting
            key={name}
            density="compact"
            name={name}
            explainer={does}
            now={on[name] ? now : ''}
            consequence={{ count: 61, who: 'everyone holding its view permission', what: name }}
            lands={[]}
            checked={on[name]}
            onChange={(v) => setOn((s) => ({ ...s, [name]: v }))}
        />
    );
    const count = Object.values(on).filter(Boolean).length;
    return (
        <div className="px-6 py-10">
            <Section title="SettingFamily · Logistics 1m (example)">
                <Panel padding="none" className="max-w-[820px]">
                    <SettingFamily
                        label="Logistics"
                        open={parentOn}
                        note="Places stay when Logistics is off."
                        parent={(
                            <Setting
                                density="compact"
                                name="Logistics"
                                explainer={parentOn ? 'The hub, the shared place list and the movement ledger.' : 'The hub, the shared place list and the movement ledger. Holds Quartermaster, Warehouse and Blueprints.'}
                                head={parentOn}
                                aside={parentOn ? <Chip tone={count === 3 ? 'ok' : count === 0 ? 'warn' : 'info'} size="sm" className="tabular-nums">{`${count} of 3 on`}</Chip> : undefined}
                                now={parentOn ? '12 places.' : ''}
                                consequence={{ count: 412, who: 'everyone who can open it', what: 'Logistics' }}
                                lands={[]}
                                checked={parentOn}
                                onChange={setParentOn}
                                confirmNote={parentOn ? 'Quartermaster and Blueprints go with it.' : 'Quartermaster and Blueprints come back with it.'}
                            />
                        )}
                        members={[
                            { key: 'qm', content: member('Quartermaster', 'Kit issued to people, with a Q-Record each.', '142 kit lines and 34 items on issue.') },
                            { key: 'wh', content: member('Warehouse', 'Bulk commodities in SCU, over the game catalogue.', '214 stock lines.') },
                            { key: 'bp', content: member('Blueprints', 'Crafting requests and a registry of who can craft what.', '8 open crafting requests.') },
                        ]}
                    />
                </Panel>
            </Section>
        </div>
    );
}
