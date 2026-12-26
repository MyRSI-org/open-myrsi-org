import React, { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useNow } from '../shared/ui/surface/useNow';
import RankInsignia from '../shared/ui/surface/RankInsignia';
import { TAP_REACH } from '../shared/ui/surface/tapReach';
import { useAuth } from '../../contexts/AuthContext';
import { useIdleMinutes } from '../../contexts/ActivityContext';
import { useSoundVolume } from '../../contexts/soundVolume';
import { useConfig } from '../../contexts/ConfigContext';
import { useMembers } from '../../contexts/MembersContext';
import { useRadio } from '../../contexts/RadioContext';
import { useNotification } from '../../contexts/NotificationContext';
import { useNavActions } from '../../contexts/useNavActions';
import { useShellFlags } from '../../contexts/useShellFlags';
import { useModalActions } from '../../contexts/useModalActions';
import HeaderNotificationsBell from './HeaderNotificationsBell';
import { canOpenConsolePage } from '../../lib/navManifest';
import { useDataField } from '../../contexts/useDataField';
import { capabilityOptions, dutyTimeoutMinutesOf, modeAtLeast, presenceBucket } from '../../lib/duty';
import { watchStartOpen } from '../../lib/dutyWatch';
import { formatUserTime, type FormatPrefs } from '../../lib/time';
import { EAM_SEND_PERMISSION, canReceiveEam } from '../../lib/eam';
import { roleGrantsOf } from '../../lib/officeGrants';
import { useIsClient } from '../../hooks/useIsClient';
import { useOwnKitOpen, useOwnMoneyOpen } from '../../hooks/useOwnPages';
import type { DutyMyWatch, DutyShiftWire, DutyWatchHandover } from '../../types';
import type { DutyActTaken } from '../../contexts/SessionContext';
import { shiftOfAnswer, type DutyVerb } from './dutyPaint';
import { refusalWords } from '../shared/ui/surface/refusalWords';
import CrewBranch from '../shared/duty/CrewBranch';
import { useCrewActs } from '../shared/duty/crewActs';
import {
    ActionButton, Field, Lease, MemberAvatar, MemberChip, MonoLabel, Popover, Select, TopBar,
    DEFAULT_LAPSING_WITHIN_MS, LEASE_TICK_MS, leaseRemaining, leaseState,
    type LeaseProps,
} from '../shared/ui';
import { PILL, PILL_AVATAR, PILL_DOT, PILL_ICON, PILL_KEEP, PILL_LABEL, PILL_STATE, PILL_SUB } from './shellPill';
import HeaderHelpButton from '../help/report/HeaderHelpButton';
import { useHelpPanel } from '../help/panel/helpPanelContext';
import HeaderSearchField from './HeaderSearchField';
import { CHROME_WORDS_MARK } from '../../lib/capture/marks';
import { OrgBanner } from './orgChrome';
import { useOrgChrome } from './orgChromeModel';
import { dialogIntent } from '../../lib/screenPreload';
import { PHONE_BAR_QUERY, SHELL_AVATAR_MARK, SHELL_MENU_PILL_MARK, SHELL_SIDEBAR_ID, shellAvatar } from './shellIds';

// The shell's header. It names no view: the page's own ModuleHeader or PageBar is the screen's one h1. Left: below lg, where the
// sidebar is a drawer, the menu pill and the org's mark and name (the sidebar's brand row is hidden there); from lg nothing.
// Right-aligned: the duty control, the EAM button, the radio chip, Help, the bell and the avatar menu. One row; the shell owns it and
// a module may never add a second.
//
// The phone bar: the org's mark, then duty, the bell and the avatar, nothing else; the bottom bar's More is the way to the
// drawer. Search, Issue EAM, the radio and Help move into the avatar menu, first under its head, with the same gates; from
// md the bar and the menu are as they were.
//
// v16 dashboard shell: the row is the kit TopBar at the shell's height (`--spacing-shell-bar`, which
// the sidebar's brand row shares, so the two bottom edges meet), and every control is ONE pill
// (./shellPill.ts, styles/surfaces.css): one height, one icon size, one label voice. Issue EAM is the
// only filled one. The labels fold to icon-only pills by the bar's own width (a container query) and
// stay in the accessibility tree. The avatar is the picture alone: name and rank are said once, in
// its menu.
//
// Under md the header's only search is a field across the bar, opened by the avatar menu's Search row and focused in that
// tap itself; Enter opens the Search page with the term (./HeaderSearchField.tsx). A phone has no ⌘K; on a desk search is
// ⌘K (the sidebar's "Jump to…" / components/layout/JumpTo) and the bar carries no field. Not offered on the Search page
// (its field is the one surface) nor to a Client.
//
// What is deliberately NOT here any more:
//   - the greyed-out "Radio · Unavailable" cell: a teaser for a capability the org has not set
//     up. The radio chip renders ONLY when a voice server exists — LiveKit or Star Comms.
//   - any GATE on `currentUser.role`: the tier is derived; menu rows gate on permissions.
//   - the view's name: it was a second h1 beside the page's own, in another spelling.
//   - the duty Switch: duty is a shift, not a flag. The member's own control is the kit
//     Lease in a popover — on / top up / off with the end time on it — and a viewer who
//     cannot hold a shift (a Client) sees the org's one on-duty reading instead.

interface HeaderProps {
    /** The DashboardApp switch key (Help's toggle and the search field read it; the header names no view). */
    activeView: string;
    setActiveView: (view: string) => void;
    toggleMobileSidebar: () => void;
    isMobileSidebarOpen: boolean;
}

const MENU_ROW = 'w-full text-left flex items-center gap-3 px-3 min-h-11 rounded-lg text-[13px] text-ink-2 hover:bg-ghost hover:text-ink transition-[color,background-color] duration-(--dur-fast) ease-standard';

const MINUTE_MS = 60_000;

/** Below md the bar is the phone's (PHONE_BAR_QUERY, as the bottom bar's `md:hidden` draws it). Without matchMedia (a test,
 *  an old engine) it is the desk bar. */
const phoneBarQuery = (): MediaQueryList | null =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_BAR_QUERY) : null;
const subscribePhoneBar = (onChange: () => void): (() => void) => {
    const query = phoneBarQuery();
    if (!query) return () => undefined;
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
};
const phoneBarNow = (): boolean => phoneBarQuery()?.matches ?? false;

/** What a press of the duty control is doing while it is out: beside a shift, and on the off control. */
const SHIFT_CHANGING: Readonly<Record<DutyVerb, string>> = Object.freeze({ start: 'Going on', top_up: 'Topping up', end: 'Going off' });
const OFF_CHANGING: Readonly<Record<DutyVerb, string>> = Object.freeze({ start: 'Going on duty', top_up: 'Topping up', end: 'Going off duty' });
/** Stay on until a watch's end, pressed while on duty, sends a start (the server extends the live shift): never "Going on". */
const STAYING_ON = 'Staying on';

/**
 * The one thing a member declares on a shift: the role (canvas 10a: no urgency, no rota, no second step; no channel or
 * location). Or the watch they hold, by its id alone (the slot sets the end and the role).
 */
type DutyStartInput = { capability: string | null } | { watchId: string };

/** A watch's window in the viewer's clock, "19:00 to 23:00". */
const watchWindowWords = (w: Pick<DutyMyWatch, 'startsAt' | 'endsAt'>, prefs?: FormatPrefs): string =>
    `${formatUserTime(w.startsAt, prefs)} to ${formatUserTime(w.endsAt, prefs)}`;

/**
 * The handover line, from the slots that join the viewer's watch on its line (the board's `myWatch`, read off the cover):
 * "From" the holder of the slot ending as it starts, "To" the holder of the one starting as it ends; Nobody yet where that
 * slot has no holder. A side no slot joins is not drawn; neither, and the line is not drawn.
 */
const WatchHandover: React.FC<{ watch: Pick<DutyMyWatch, 'before' | 'after'>; now: number }> = ({ watch, now }) => {
    const side = (word: 'From' | 'To', joins: DutyWatchHandover | null) => {
        if (joins === null) return null;
        const holder = joins.holder;
        return (
            <span className="inline-flex min-w-0 items-center gap-1.5" data-testid={`duty-watch-${word.toLowerCase()}`}>
                <span className="text-mute">{word}</span>
                {holder === null
                    ? <span className="font-semibold text-risk">Nobody yet</span>
                    : 'id' in holder
                        ? <MemberChip userId={holder.id} density="inline" link="none" peek={false} now={now} />
                        : <span className="text-ink-2">{holder.former}</span>}
            </span>
        );
    };
    const from = side('From', watch.before);
    const to = side('To', watch.after);
    if (from === null && to === null) return null;
    return <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" data-testid="duty-watch-handover">{from}{to}</p>;
};

/** The viewer's own watch in a duty panel: its window, what it covers, the handover line, and the one act. */
const WatchBranch: React.FC<{ watch: DutyMyWatch; prefs?: FormatPrefs; now: number; children?: React.ReactNode }> = ({ watch, prefs, now, children }) => (
    <div className="flex flex-col gap-2" data-testid="duty-watch">
        <div className="min-w-0">
            <p className="text-[13px] font-semibold text-ink">Your watch <span className="tabular-nums">{watchWindowWords(watch, prefs)}</span></p>
            {watch.capability && (
                <MonoLabel as="p" size="xs" tone="dim" weight="normal" className="mt-1 tracking-[0.04em]">{watch.capability}</MonoLabel>
            )}
        </div>
        <WatchHandover watch={watch} now={now} />
        {children}
    </div>
);

interface GoOnDutyProps {
    /** The org's words for what a member can be up for; empty ⇒ the picker does not render. */
    capabilities: string[];
    busy: boolean;
    /** Resolves true when the shift started; the panel closes only then. */
    onStart: (input: DutyStartInput) => Promise<boolean>;
    /** The viewer's held watch while it can be answered: the control reads it, and going on answers it. */
    watch?: DutyMyWatch | null;
    /** The board could not read the viewer's watch (Watches mode): said, never "no watch". */
    watchUnknown?: boolean;
    prefs: FormatPrefs;
    now: number;
    /** A press is out: what it is doing, on the control itself ("Going on duty"). */
    changing?: string | null;
}

/**
 * Off is the absence of a lease (Lease.tsx) — so the pill is the "on" control: a popover
 * holding the small form and one button. The trigger keeps `data-testid="duty-toggle"`: it is
 * still the one duty control the shell tests look for.
 *
 * "The watch sets the end time"); with a held watch in its window (30 minutes before it starts to its end, as the server's
 * start allows) the pill reads "Your watch 19:00 to 23:00" and the panel offers Go on duty alone; no role picker and no
 * end, the slot sets both.
 */
const GoOnDuty: React.FC<GoOnDutyProps> = ({ capabilities, busy, onStart, watch = null, watchUnknown = false, prefs, now, changing = null }) => {
    const [open, setOpen] = useState(false);
    const [capability, setCapability] = useState('');

    const start = (input: DutyStartInput) => {
        if (busy) return;
        void onStart(input).then((started) => { if (started) setOpen(false); });
    };
    const submit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        // "Just on" reads as null: no role named.
        start({ capability: capability || null });
    };

    return (
        <Popover
            placement="bottom-end"
            label={watch ? 'Your watch' : 'Go on duty'}
            open={open}
            onOpenChange={setOpen}
            className="w-72"
            trigger={(p) => (
                <button type="button" {...p} className={`${PILL} ${PILL_KEEP}`} data-testid="duty-toggle">
                    <i className={`fa-solid ${watch ? 'fa-clock' : 'fa-power-off'} ${PILL_ICON}`} aria-hidden="true" />
                    {changing ? <span className={PILL_LABEL} data-testid="duty-changing">{changing}</span> : watch ? (
                        <>
                            <span className={PILL_LABEL}>Your watch</span>
                            <span className={`${PILL_SUB} tabular-nums`}>{watchWindowWords(watch, prefs)}</span>
                        </>
                    ) : <span className={PILL_LABEL}>Go on duty</span>}
                </button>
            )}
        >
            {watch ? (
                <div className="p-1">
                    <WatchBranch watch={watch} prefs={prefs} now={now}>
                        <ActionButton variant="primary" size="sm" loading={busy} disabled={busy} className="w-full" onClick={() => start({ watchId: watch.id })}>
                            Go on duty
                        </ActionButton>
                    </WatchBranch>
                </div>
            ) : (
                <form onSubmit={submit} className="flex flex-col gap-3 p-1" data-testid="duty-start-form">
                    {watchUnknown && <p className="text-[12px] leading-[1.5] text-mute" data-testid="duty-watch-unknown">Your watches couldn’t be read.</p>}
                    {capabilities.length > 0 && (
                        <Field label="Capability">
                            <Select value={capability} onChange={(e) => setCapability(e.target.value)}>
                                <option value="">Just on</option>
                                {capabilities.map((name) => <option key={name} value={name}>{name}</option>)}
                            </Select>
                        </Field>
                    )}
                    <ActionButton type="submit" variant="primary" size="sm" loading={busy} disabled={busy} className="w-full">
                        On for 3 hours
                    </ActionButton>
                </form>
            )}
        </Popover>
    );
};

interface ShiftCellProps {
    shift: DutyShiftWire;
    now: number;
    busy: boolean;
    prefs: LeaseProps['prefs'];
    onTopUp: () => void;
    onEnd: () => void;
    onRestart: () => void;
    /** crewed, the cell reads the crew's callsign in place of the capability. */
    crewCallsign?: string | null;
    /** The crew branch, drawn under the Lease while the shift runs (Elements mode and above). */
    crew?: React.ReactNode;
    /** The viewer's held watch while it can be answered (Watches mode). */
    watch?: DutyMyWatch | null;
    /** Answer the watch from a live shift: the server extends it to the slot's end (never shortens it). */
    onWatch?: () => void;
    /** A press is out: what it is doing, in the time's place (the time left is the server's, never counted ahead of it). */
    changing?: string | null;
}

/**
 * The member's own lease. The trigger carries the end time on the header row itself (the kit's
 * own reads — `leaseState` / `leaseRemaining` — so it never disagrees with the Lease below it);
 * the panel is the kit Lease with its offers: Top up + Go off while it runs, Start again once the
 * clock ended it (duty offers, never takes). `lastSeenAt` is deliberately not passed — the
 * member's own heartbeat is not a fact about them worth showing. The pill's tint follows the
 * state, and the words say it too.
 */
const ShiftCell: React.FC<ShiftCellProps> = ({ shift, now, busy, prefs, onTopUp, onEnd, onRestart, crewCallsign = null, crew = null, watch = null, onWatch, changing = null }) => {
    const what = shift.capability ?? 'On duty';
    const clock = leaseState(shift.endsAt, now, DEFAULT_LAPSING_WITHIN_MS);
    const lapsed = shift.state === 'lapsed' || clock === 'lapsed';
    // Crewed, the header row reads the callsign; the Lease below still names the shift.
    const cell = !lapsed && crewCallsign ? crewCallsign : what;
    // In flight, the offers hold still rather than vanish: a request the member can wait out
    // is not a permission they lack.
    const guard = (fn: () => void) => () => { if (!busy) fn(); };
    // Go off ends what the panel is about: it closes with the press, and the pill says what is happening.
    const [open, setOpen] = useState(false);
    const offers: Pick<LeaseProps, 'onExtend' | 'extendLabel' | 'onClear' | 'clearLabel' | 'onRestart' | 'restartLabel'> = lapsed
        ? { onRestart: guard(onRestart), restartLabel: 'Start again' }
        : { onExtend: guard(onTopUp), extendLabel: 'Top up', onClear: () => { if (busy) return; setOpen(false); onEnd(); }, clearLabel: 'Go off' };

    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            placement="bottom-end"
            label="Your shift"
            className="w-80"
            trigger={(p) => (
                <button
                    type="button"
                    {...p}
                    className={`${PILL} ${PILL_KEEP}`}
                    data-tone={lapsed ? 'risk' : clock === 'lapsing' ? 'warn' : 'ok'}
                    data-testid="duty-toggle"
                    data-shift-state={lapsed ? 'lapsed' : clock}
                >
                    <span className={`${PILL_ICON} ${PILL_DOT}`} aria-hidden="true" />
                    {/* The state word is its own part and never folds: the dot's colour never says Lapsed alone. */}
                    {lapsed
                        ? <span className={PILL_STATE} data-status="Lapsed">Lapsed</span>
                        : clock === 'lapsing' ? <span className={PILL_STATE} data-status="Expiring">Expiring</span> : null}
                    <span className={PILL_LABEL} data-capture={cell === crewCallsign ? 'classified' : undefined}>{lapsed || clock === 'lapsing' ? `· ${cell}` : cell}</span>
                    {changing
                        ? <span className={PILL_SUB} data-testid="duty-changing">{changing}</span>
                        : <span className={PILL_SUB}>{lapsed ? 'ended' : `${leaseRemaining(shift.endsAt, now)} left`}</span>}
                </button>
            )}
        >
            <Lease
                what={what}
                endsAt={shift.endsAt}
                setBy={{ name: 'You', at: shift.startedAt, self: true }}
                now={now}
                prefs={prefs}
                className="px-1"
                {...offers}
            />
            {/* On duty in the watch's window, the panel names the watch; a shift ending before it offers to run to its
                   end (the extended end the Lease then reads). Lapsed, Start again answers the watch.  */}
            {watch && (
                <div className="mt-3 border-t border-line-2 px-1 pt-3">
                    <WatchBranch watch={watch} prefs={prefs} now={now}>
                        {!lapsed && (Date.parse(shift.endsAt) < Date.parse(watch.endsAt)
                            ? onWatch && (
                                <ActionButton variant="ghost" size="sm" className="w-full max-md:min-h-11" loading={busy} disabled={busy} onClick={guard(onWatch)}>
                                    {`Stay on until ${formatUserTime(watch.endsAt, prefs)}`}
                                </ActionButton>
                            )
                            : <p className="text-[12px] text-ok" data-testid="duty-watch-on">{`On until ${formatUserTime(shift.endsAt, prefs)}`}</p>)}
                    </WatchBranch>
                </div>
            )}
            {!lapsed && crew && <div className="mt-3 border-t border-line-2 px-1 pt-3">{crew}</div>}
        </Popover>
    );
};

/**
 * A ref callback whose cleanup, while the control is still in the page, finds where focus inside it should go; after the
 * commit focus moves there (tabIndex -1), and only if it fell to the page's body. Module-level, so it is one function for
 * the page's life.
 */
const focusHome = (find: (el: HTMLElement) => () => HTMLElement | null) => (el: HTMLElement | null) => {
    if (!el) return undefined;
    return () => {
        if (!el.contains(document.activeElement)) return;
        const home = find(el);
        queueMicrotask(() => {
            if (document.activeElement && document.activeElement !== document.body) return;
            const to = home();
            if (!to?.isConnected) return;
            if (!to.hasAttribute('tabindex')) to.tabIndex = -1;
            to.focus();
        });
    };
};
/** The nearest heading above `el` that is not inside it: its card's, its panel's or its page's. */
const headingNear = (el: HTMLElement): (() => HTMLElement | null) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
        const heading = [...p.querySelectorAll<HTMLElement>('h1, h2, h3')].find((x) => !el.contains(x));
        if (heading) return () => heading;
    }
    return () => null;
};
/**
 * The duty pill's Try again goes when the board lands: focus inside it moves to the duty control that took its place (the
 * bar names no view, so it has no heading of its own), else to the nearest heading above it.
 */
const DUTY_UNREAD_REF = focusHome((el) => {
    const heading = headingNear(el);
    return () => el.ownerDocument.querySelector<HTMLElement>('[data-testid="duty-toggle"]') ?? heading();
});

const Header: React.FC<HeaderProps> = ({ activeView, setActiveView, toggleMobileSidebar, isMobileSidebarOpen }) => {
    const { currentUser, logout, hasPermission, startDuty, topUpDuty, endDuty } = useAuth();
    // The idle minute is the activity provider's own: read here, its tick redraws the header and nothing under the shell.
    const idleTime = useIdleMinutes();
    // Help here's door (null outside its host).
    const helpPanel = useHelpPanel();
    // The product switch, from the server's fact — see lib/clientTier.ts.
    const isClient = useIsClient();
    // The console opens for a holder of any of its pages' permissions (the sidebar's own gate).
    const orgMeta = useDataField('orgMeta');
    const governmentsFeatureConfig = useDataField('governmentsFeatureConfig');
    const canOpenConsole = canOpenConsolePage('home', {
        hasPermission, isClient, features: orgMeta?.features, governmentsEnabled: governmentsFeatureConfig?.enabled === true,
    });
    const { brandingConfig, radioConfig, starCommsConfig, serviceTypes } = useConfig();
    const org = useOrgChrome('');
    const { dutyMode, onDutyCount, dutyUnknown, myShift, dutyReads, specializationTags, elements, elementsUnknown, elementsWithheld, myElement, myWatch, myWatchUnknown, refreshDuty } = useMembers();
    const { setVolume, addToast, playSound } = useNotification();
    const volume = useSoundVolume();
    const { isRadioOpen, isTogglingDuty } = useShellFlags();
    const { setIsRadioOpen, openMe, openFinances, openPeopleOps } = useNavActions();
    // The member's money and kit left the record for their own pages; the menu names them under My record.
    const ownMoney = useOwnMoneyOpen();
    const ownKit = useOwnKitOpen();
    const { openIssueEamModal } = useModalActions();
    const { isConnected, isTransmitting, activeSpeakers, nets, talkRoom } = useRadio();
    const [menuOpen, setMenuOpen] = useState(false);
    // The phone bar keeps duty, the bell and the avatar; what it leaves out is in the avatar menu (see the head of this file).
    const phone = useSyncExternalStore(subscribePhoneBar, phoneBarNow, () => false);
    // The phone's search field across the bar, opened from the menu's Search row (./HeaderSearchField.tsx).
    const [searchOpen, setSearchOpen] = useState(false);
    const searchFieldRef = useRef<HTMLInputElement>(null);
    // The member's own crew acts, one implementation with Dispatch's Crews tab (components/shared/duty/crewActs.ts).
    const crewActs = useCrewActs();

    // One clock for the duty pill, re-read on the kit's tick from the interval only — never
    // `Date.now()` in render (react-hooks/purity), and never a second clock beside the Lease's.
    const now = useNow(LEASE_TICK_MS);

    const capabilities = useMemo(() => capabilityOptions(serviceTypes, specializationTags), [serviceTypes, specializationTags]);

    // The member's own line from the press: what the press is doing while it is out, then what the server last answered (the
    // shift it wrote, or none), until the first board that began after that answer lands: `dutyReads` past the answer's count,
    // which neither a board that could not be read nor a boot bundle's moves. The next press, and its refusal, stand on that
    // answer, never on the board from before it. An answer that says neither keeps the press's word until that board, and so
    // does one a board landed ahead of while the press was out: that board may be newer than the write, so nothing is drawn
    // over it. The count, the roster and every other reading are the board's.
    const dutyOutRef = useRef(false);
    const [pressed, setPressed] = useState<{ verb: DutyVerb; reads: number | null; staying?: true } | null>(null);
    const [answered, setAnswered] = useState<{ shift: DutyShiftWire | null; reads: number } | null>(null);
    const shownShift = answered !== null && dutyReads <= answered.reads ? answered.shift : myShift;
    const changing = pressed !== null && (pressed.reads === null || dutyReads <= pressed.reads) ? pressed.verb : null;

    if (!currentUser) return null;

    // Duty off ⇒ the org never claims to be answering — no control, no chip, nothing.
    const dutyRuns = dutyMode !== 'off';
    const canHoldShift = hasPermission('user:toggle_duty');

    // The member sees the word dispatch sees: their own idle counter (MINUTES — ActivityContext)
    // stands in for the heartbeat age, read through the same bucket, so the two can never
    // disagree — including its suppression while tasked (a member on a job is not nagged).
    const liveShift = shownShift && shownShift.state !== 'lapsed' && leaseState(shownShift.endsAt, now, DEFAULT_LAPSING_WITHIN_MS) !== 'lapsed' ? shownShift : null;
    const quiet = liveShift !== null
        && presenceBucket(now - idleTime * MINUTE_MS, dutyTimeoutMinutesOf(brandingConfig), now, liveShift.state === 'tasked') === 'quiet';

    const prefs = { timezone: currentUser.timezone, dateFormat: currentUser.dateFormat };

    // Who the volume line is for: a member who receives emergency messages (never a Client), decided by
    // their ROLE grants as the server's recipient set is (an office never adds a recipient).
    const emergencyNote = !isClient && canReceiveEam(roleGrantsOf(currentUser));

    // Who is signed in, said ONCE: in the avatar menu's head. A Client reads "Client", never a
    // rank.
    const standing = isClient ? 'Client' : (currentUser.rank?.name || currentUser.role);

    // A refusal (mode switched off under them, an unknown capability) is a toast with the
    // server's words; the control itself stays where it was.
    const dutyFailed = (e: unknown) => {
        addToast('Duty was not changed', null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
    };
    // Never two at once: a press while one is out is that press again. Nor the same verb twice: an answer the board has not read
    // yet holds its own press (a second Go off would send a second duty:end), until the board lands.
    const press = async (verb: DutyVerb, run: () => Promise<DutyActTaken | undefined>, staying = false): Promise<boolean> => {
        if (dutyOutRef.current || changing === verb) return false;
        dutyOutRef.current = true;
        const held = staying ? { staying: true as const } : {};
        setPressed({ verb, reads: null, ...held });
        const was = shownShift;
        const before = dutyReads;
        try {
            const taken = await run();
            const reads = taken?.reads ?? before;
            const shift = verb === 'end' ? null : shiftOfAnswer(taken?.answer, was);
            const said = reads <= before && (verb === 'end' ? taken?.answer === true : shift !== null);
            if (said) setAnswered({ shift, reads });
            setPressed(said ? null : { verb, reads, ...held });
            return true;
        } catch (e) {
            setPressed(null);
            dutyFailed(new Error(refusalWords(e, 'Try again.')));
            return false;
        } finally {
            dutyOutRef.current = false;
        }
    };
    // In Elements mode and above, a running shift's panel carries the crew branch (10a: "the same tap, plus Form a
    // crew"). Below it, and for a viewer the board withholds the elements from, nothing of crews is drawn.
    const crewsRun = modeAtLeast(dutyMode, 'elements') && elementsWithheld !== true;
    // The elements are the board's, and so is the shift they sit on: nothing of crews is drawn on a shift it has not read yet
    // (Start again is a new shift, and the crew went with the lapsed one).
    const boardShift = myShift && shownShift?.id === myShift.id ? myShift : null;
    const myCrew = boardShift && myElement && myElement.kind === 'crew' ? myElement : null;
    const crewBranch = crewsRun && boardShift ? (
        <CrewBranch
            elements={elements ?? []}
            mine={myElement ?? null}
            myShiftId={boardShift.id}
            prefs={prefs}
            unknown={elementsUnknown === true}
            busy={crewActs.busy}
            onForm={crewActs.form}
            onJoin={crewActs.join}
            onLeave={crewActs.leave}
        />
    ) : null;

    // In Watches mode, the viewer's own held watch (the board's myWatch) while it can be answered: from 30 minutes
    // before it starts to its end, the window the server's start allows. Read off the header's own clock.
    const watchesRun = dutyMode === 'watches';
    const watch = watchesRun && myWatch && watchStartOpen(myWatch, now) ? myWatch : null;

    const radioTone = isTransmitting ? 'bg-risk' : activeSpeakers.length > 0 ? 'bg-ok' : 'bg-info';
    // The dot reinforces; the WORD carries the state (never status in colour alone).
    const radioState = !isConnected ? '' : isTransmitting ? ' · transmitting' : activeSpeakers.length > 0 ? ' · live' : ' · connected';
    // While connected the chip names the net a key press reaches (the hot net), so it is always stated.
    const hotNet = isConnected ? (nets.find((n) => n.room === talkRoom)?.name ?? null) : null;
    const voiceServer = radioConfig.configured === true || starCommsConfig?.configured === true;

    const handleTestSound = () => {
        if (brandingConfig.newRequestSoundUrl) {
            playSound(brandingConfig.newRequestSoundUrl);
        } else {
            addToast('No sound configured', null, '', { variant: 'warning', description: 'No test sound has been configured by the administrator.' });
        }
    };

    // Search, Issue EAM and the radio are offered to the same viewers on the bar (from md) and in the menu (a phone).
    const searchOffered = !isClient && activeView !== 'search';
    const eamOffered = !isClient && hasPermission(EAM_SEND_PERMISSION);
    // The field is drawn and focused before the tap's handler returns, so the phone's keyboard comes up with it.
    const openSearchField = () => {
        // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- iOS raises the keyboard only for a focus inside the tap
        flushSync(() => { setMenuOpen(false); setSearchOpen(true); });
        searchFieldRef.current?.focus();
    };
    const foldSearchField = (focusBack: boolean) => {
        setSearchOpen(false);
        if (focusBack) shellAvatar()?.focus();
    };

    const go = (view: string) => {
        setActiveView(view);
        setMenuOpen(false);
    };
    // The help icon opens and closes Help here; on Help itself, and with no panel host, it opens Help.
    const onHelp = () => {
        if (helpPanel && activeView !== 'help') { helpPanel.toggle(); setMenuOpen(false); return; }
        go('help');
    };

    const left = (
        <>
            {/* The wrapper carries the breakpoints: the pill's own display rule (styles/surfaces.css) is unlayered and would win.
                From md to lg; below md the bottom bar's More opens the drawer (PhoneNavBar.tsx). The drawer hands focus back to
                whichever opened it when Esc or its close button shuts it (shellMenuPill, Sidebar.tsx). */}
            <div className="hidden md:flex lg:hidden">
                <button
                    type="button"
                    onClick={toggleMobileSidebar}
                    className={PILL}
                    aria-label={isMobileSidebarOpen ? 'Close menu' : 'Open menu'}
                    aria-expanded={isMobileSidebarOpen}
                    aria-controls={SHELL_SIDEBAR_ID}
                    {...SHELL_MENU_PILL_MARK}
                >
                    <i className={`fa-solid ${isMobileSidebarOpen ? 'fa-xmark' : 'fa-bars'} ${PILL_ICON}`} aria-hidden="true" />
                </button>
            </div>
            {/* Below lg the sidebar is a drawer, so the bar carries the org's mark and name; from lg the brand row has them.
                   Signature touch 02 (orgChrome.tsx): the org's banner behind the bar when one is set, and its motto under the name.
                   The org's own words and pictures, the same for every member: a report's picture keeps them (CHROME_WORDS_MARK).  */}
            <div className="flex min-w-0 items-center gap-2 lg:hidden" data-testid="header-org" data-org-plate={org.banner ? 'banner' : 'plain'} {...CHROME_WORDS_MARK}>
                {org.banner && (
                    <span className="lg:hidden">
                        <OrgBanner src={org.banner} testId="header-banner" wash="bg-linear-to-r from-chrome/95 via-chrome/88 to-chrome/95" />
                    </span>
                )}
                {org.iconUrl && <img src={org.iconUrl} alt="" className={org.banner ? 'size-8 shrink-0 rounded-lg border border-line-strong bg-panel object-contain' : 'size-7 shrink-0 object-contain'} />}
                <span className="flex min-w-0 flex-col">
                    <span className="min-w-0 truncate text-dialog text-ink" data-testid="header-org-name">{org.name}</span>
                    {org.motto && <span className="min-w-0 truncate font-serif text-[13px] leading-[18px] text-ink-2" data-testid="header-org-motto">{org.motto}</span>}
                </span>
            </div>
        </>
    );

    const right = (
        <>
            {/* Under md, the header's field, opened from the menu's Search row; Enter opens the Search page with the term. */}
            {phone && searchOffered && (
                <HeaderSearchField open={searchOpen} fieldRef={searchFieldRef} onFold={foldSearchField} onOpenSearch={() => setActiveView('search')} />
            )}
            {/* The member's own duty control — a permission the viewer lacks renders nothing
                   (hide, don't disable), and so does duty mode off. Three renderings from the member's own row: no
                   row ⇒ the on control; a running lease ⇒ Top up / Go off; the clock ended it ⇒ Start again. Duty
                   that could not be read offers nothing: a member is never offered Go on duty over a shift the tab
                   cannot see. */}
            {canHoldShift && dutyRuns && !dutyUnknown && (
                <>
                    {quiet && (
                        <MonoLabel tone="warn" size="xs" role="status" className="hidden md:inline whitespace-nowrap">
                            Quiet · {idleTime}m
                        </MonoLabel>
                    )}
                    {shownShift ? (
                        <ShiftCell
                            shift={shownShift}
                            now={now}
                            busy={isTogglingDuty}
                            prefs={prefs}
                            onTopUp={() => { void press('top_up', topUpDuty); }}
                            onEnd={() => { void press('end', endDuty); }}
                            onRestart={() => { void press('start', () => startDuty(watch ? { watchId: watch.id } : { capability: shownShift.capability })); }}
                            changing={changing && (pressed?.staying ? STAYING_ON : SHIFT_CHANGING[changing])}
                            crewCallsign={crewsRun && !elementsUnknown ? myCrew?.callsign ?? null : null}
                            crew={crewBranch}
                            watch={watch}
                            onWatch={watch ? () => { void press('start', () => startDuty({ watchId: watch.id }), true); } : undefined}
                        />
                    ) : (
                        <GoOnDuty
                            capabilities={capabilities}
                            busy={isTogglingDuty}
                            onStart={(input) => press('start', () => startDuty(input))}
                            changing={changing && OFF_CHANGING[changing]}
                            watch={watch}
                            watchUnknown={watchesRun && myWatchUnknown === true}
                            prefs={prefs}
                            now={now}
                        />
                    )}
                </>
            )}
            {/* Duty that could not be read: said, with a way to ask again (an unknown board is an answer, so no retry is armed). */}
            {canHoldShift && dutyRuns && dutyUnknown && (
                <span ref={DUTY_UNREAD_REF} className={PILL} data-tone="warn" role="status" data-testid="duty-unread">
                    <span className={PILL_LABEL}>Duty couldn&apos;t be read</span>
                    <button type="button" className={`shrink-0 text-[12px] font-semibold text-accent hover:underline ${TAP_REACH}`} onClick={() => { void refreshDuty(); }}>
                        Try again
                    </button>
                </span>
            )}

            {/* The client reading: the one on-duty count, in the org's words .
                   never a name, never a member's state. Off ⇒ nothing; a reading that could not be
                   taken ⇒ nothing (the request form says it in words); zero ⇒ a warning in words,
                   the same reading as the request form's. A reading, not a control: the pill's
                   shape, no button, and its words never fold away. */}
            {!canHoldShift && dutyRuns && !dutyUnknown && (
                <span className={PILL} data-tone={onDutyCount > 0 ? 'ok' : 'warn'} data-testid="duty-crews-chip">
                    <span className={PILL_LABEL}>
                        {onDutyCount > 0 ? `${onDutyCount} ${onDutyCount === 1 ? 'crew' : 'crews'} on duty` : 'No crews on duty'}
                    </span>
                </span>
            )}

            {/* EAM — rendered ONLY for a member who may issue one, and never for a Client
                   (by the Client role id: a Client's role drifting into the grant still
                   sends nothing — the server denies them the namespace). The ONE filled
                   control in the row. On a narrow bar the word folds away and the button
                   keeps its name. */}
            {!phone && eamOffered && (
                <button
                    type="button"
                    onClick={openIssueEamModal} {...dialogIntent('eam')}
                    aria-label="Issue EAM"
                    className={PILL}
                    data-tone="solid-risk"
                    data-testid="eam-button"
                >
                    <i className={`fa-solid fa-tower-broadcast ${PILL_ICON}`} aria-hidden="true" />
                    <span className={PILL_LABEL} {...CHROME_WORDS_MARK}>Issue EAM</span>
                </button>
            )}

            {/* Radio — only when a voice server exists. Absent, never disabled. */}
            {!phone && voiceServer && (
                <button
                    type="button"
                    onClick={() => setIsRadioOpen(!isRadioOpen)}
                    aria-pressed={isRadioOpen}
                    aria-label={`Radio${hotNet !== null ? ` · ${hotNet}` : ''}${radioState}`}
                    data-testid="radio-chip"
                    className={PILL}
                    data-tone={isTransmitting ? 'risk' : isConnected ? 'ok' : undefined}
                >
                    <span className="relative inline-flex">
                        <i className={`fa-solid fa-walkie-talkie ${PILL_ICON}`} aria-hidden="true" />
                        {isConnected && (
                            <span
                                aria-hidden="true"
                                data-testid="radio-live-dot"
                                className={`absolute -top-1 -right-1.5 size-2 rounded-full ${radioTone} ${isTransmitting ? 'animate-pulse-live' : ''}`}
                            />
                        )}
                    </span>
                    <span className={PILL_LABEL} data-testid="radio-chip-label">{hotNet ?? 'Radio'}</span>
                </button>
            )}

            {/* Help: a tap opens Help here; a long-press opens the report sheet, a phone's Alt+B. */}
            {!phone && <HeaderHelpButton onHelp={onHelp} />}

            {/* Cross-feature action-required bell — the sole notification surface. */}
            <HeaderNotificationsBell />

            {/* The avatar menu: the picture alone on the row; who is signed in is its head. */}
            <Popover
                placement="bottom-end"
                label="Account"
                open={menuOpen}
                onOpenChange={setMenuOpen}
                className="w-64 max-md:max-h-[calc(100dvh-5rem)] max-md:overflow-y-auto"
                trigger={(p) => (
                    <button
                        type="button"
                        {...p}
                        aria-label="Your account"
                        className={PILL_AVATAR}
                        data-testid="avatar-menu-trigger"
                        {...SHELL_AVATAR_MARK}
                    >
                        <MemberAvatar person={currentUser} size={30} />
                    </button>
                )}
            >
                <div className="flex flex-col divide-y divide-line-2">
                    <div className="p-3" data-testid="avatar-menu-head">
                        <div className="min-w-0">
                            <p className="text-sm font-semibold text-ink truncate">{currentUser.name}</p>
                            <p className="flex items-center gap-1.5 min-w-0">
                                {!isClient && <RankInsignia src={currentUser.rank?.iconUrl} size="xs" align="start" />}
                                <MonoLabel size="xs" tone="dim" className="truncate">{standing}</MonoLabel>
                            </p>
                            {/* Reputation is a client object: a Client sees
                                   their own number; a member's menu carries none.  */}
                            {isClient && typeof currentUser.reputation === 'number' && (
                                <p className="mt-1 text-xs text-warn font-mono">
                                    <i className="fa-solid fa-star mr-1" aria-hidden="true" />
                                    {currentUser.reputation}
                                </p>
                            )}
                        </div>
                    </div>

                    {/* The phone bar's other doors (below md): the same gates and acts as on the desk bar. */}
                    {phone && (
                        <div className="p-1" data-testid="avatar-menu-bar-doors">
                            {searchOffered && (
                                <button type="button" onClick={openSearchField} className={MENU_ROW}>
                                    <i className="fa-solid fa-magnifying-glass w-5 text-center text-faint" aria-hidden="true" />
                                    Search
                                </button>
                            )}
                            {eamOffered && (
                                <button
                                    type="button"
                                    onClick={() => { setMenuOpen(false); openIssueEamModal(); }}
                                    {...dialogIntent('eam')}
                                    className={`${MENU_ROW} text-risk hover:text-risk hover:bg-risk/10 font-semibold`}
                                >
                                    <i className="fa-solid fa-tower-broadcast w-5 text-center" aria-hidden="true" />
                                    Issue EAM
                                </button>
                            )}
                            {voiceServer && (
                                <button type="button" onClick={() => { setMenuOpen(false); setIsRadioOpen(true); }} className={MENU_ROW}>
                                    <i className="fa-solid fa-walkie-talkie w-5 text-center text-faint" aria-hidden="true" />
                                    <span className="min-w-0 flex-1 truncate">Radio</span>
                                    {hotNet !== null && <MonoLabel size="xs" tone="dim" className="truncate">{hotNet}</MonoLabel>}
                                </button>
                            )}
                            <button type="button" onClick={onHelp} className={MENU_ROW}>
                                <i className="fa-solid fa-circle-question w-5 text-center text-faint" aria-hidden="true" />
                                Help
                            </button>
                        </div>
                    )}

                    <div className="p-1">
                        {isClient ? (
                            // One "My account" for a Client: the sidebar's destination, where
                            // Settings then leads to the profile page.
                            <button type="button" onClick={() => go('account')} className={MENU_ROW}>
                                <i className="fa-solid fa-id-card w-5 text-center text-faint" aria-hidden="true" />
                                My account
                            </button>
                        ) : (
                            // The member's own surface: two tabs of one place, never gated on a
                            // permission — every member may open their own record.
                            <>
                                <button type="button" onClick={() => { setMenuOpen(false); openMe('record'); }} className={MENU_ROW}>
                                    <i className="fa-solid fa-id-card w-5 text-center text-faint" aria-hidden="true" />
                                    My record
                                </button>
                                {ownMoney && (
                                    <button type="button" onClick={() => { setMenuOpen(false); openFinances('money'); }} className={MENU_ROW}>
                                        <i className="fa-solid fa-wallet w-5 text-center text-faint" aria-hidden="true" />
                                        My money
                                    </button>
                                )}
                                {ownKit && (
                                    <button type="button" onClick={() => go('quartermaster-record')} className={MENU_ROW}>
                                        <i className="fa-solid fa-id-card-clip w-5 text-center text-faint" aria-hidden="true" />
                                        My kit
                                    </button>
                                )}
                                {/* The week's door, every member's (this branch is never a Client's), opening on Mine. */}
                                <button type="button" onClick={() => go('week')} className={MENU_ROW}>
                                    <i className="fa-solid fa-calendar-week w-5 text-center text-faint" aria-hidden="true" />
                                    My week
                                </button>
                                <button type="button" onClick={() => { setMenuOpen(false); openMe('settings'); }} className={MENU_ROW}>
                                    <i className="fa-solid fa-gear w-5 text-center text-faint" aria-hidden="true" />
                                    Settings
                                </button>
                            </>
                        )}

                        {canOpenConsole && (
                            <button type="button" onClick={() => go('admin')} className={MENU_ROW}>
                                <i className="fa-solid fa-screwdriver-wrench w-5 text-center text-faint" aria-hidden="true" />
                                Admin console
                            </button>
                        )}

                        {/* The gate the manifest gives People Ops (the menu never offers a place the sidebar hides).
                               the v15 Job gazette is People Ops' Openings, opened at its address.  */}
                        {hasPermission('hr:view') && (
                            <button
                                type="button"
                                onClick={() => {
                                    openPeopleOps('openings');
                                    setMenuOpen(false);
                                }}
                                className={MENU_ROW}
                            >
                                <i className="fa-solid fa-briefcase w-5 text-center text-faint" aria-hidden="true" />
                                Job gazette
                            </button>
                        )}
                    </div>

                    <div className="p-3 space-y-2">
                        <div className="flex justify-between items-center">
                            <MonoLabel size="xs" tone="faint" id="header-volume-label">Audio volume</MonoLabel>
                            <span className="font-mono text-xs text-accent tabular-nums">{volume}%</span>
                        </div>
                        <input
                            aria-labelledby="header-volume-label"
                            aria-describedby={emergencyNote ? 'header-volume-eam' : undefined}
                            type="range"
                            min="0"
                            max="100"
                            value={volume}
                            onChange={(e) => setVolume(parseInt(e.target.value, 10))}
                            className="w-full h-1 rounded-lg appearance-none cursor-pointer accent-accent bg-well"
                        />
                        {/* Said only to someone who receives them. */}
                        {emergencyNote && (
                            <p id="header-volume-eam" className="text-[11.5px] text-mute" data-testid="header-volume-eam">
                                Emergency messages ignore this.
                            </p>
                        )}
                        <ActionButton variant="ghost" size="sm" onClick={handleTestSound} className="w-full" icon={<i className="fa-solid fa-play" aria-hidden="true" />}>
                            Test audio
                        </ActionButton>
                    </div>

                    <div className="p-1">
                        <button
                            type="button"
                            onClick={() => { setMenuOpen(false); logout(); }}
                            className={`${MENU_ROW} text-risk hover:text-risk hover:bg-risk/10 font-semibold`}
                        >
                            <i className="fa-solid fa-power-off w-5 text-center" aria-hidden="true" />
                            {/* True words: `user:logout` stamps the session watermark, so every device signs out. */}
                            Sign out everywhere
                        </button>
                    </div>
                </div>
            </Popover>
        </>
    );

    return (
        <TopBar
            size="shell"
            yieldSide="leading"
            className="shell-bar relative z-50 shrink-0"
            data-testid="shell-header"
            left={left}
            right={right}
        />
    );
};

export default Header;
