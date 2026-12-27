import React, { createContext, use } from 'react';
import { useData } from '../../contexts/DataContext';
import { useGovernment } from '../../contexts/GovernmentContext';
import { canOpenConsolePage } from '../../lib/navManifest';
import { CONSOLE_AREAS, placeOf } from '../../lib/adminConsole/pages';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { moduleOn } from '../../lib/modules';
import type { HowItWorksNote } from '../../lib/help/howItWorksNotes';

/** The console rail's areas, in its order and words (lib/adminConsole/pages.ts CONSOLE_AREAS). */
const CONSOLE_AREA_LABELS = CONSOLE_AREAS.map((a) => a.label);
const CONSOLE_AREA_LIST = `${CONSOLE_AREA_LABELS.slice(0, -1).join(', ')} and ${CONSOLE_AREA_LABELS[CONSOLE_AREA_LABELS.length - 1]}`;
const CONSOLE_AREA_COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][CONSOLE_AREA_LABELS.length] ?? String(CONSOLE_AREA_LABELS.length);

/**
 * Each module's "How it works" note, drawn under the help panel's answers for the screen. The notes began as the v15
 * field manual's cards; their words were rewritten for members against the screens. A note is drawn only where its card
 * was: the module on, never a Client where the card was not a Client's (by the Client ROLE ID), the console's card only
 * to whoever opens the console. The panel picks the note for the screen (`noteForView`, lib/help/howItWorksNotes.ts).
 */

const NoteContext = createContext<HowItWorksNote | null>(null);

/** One card's words, drawn only when it is the note asked for. */
function Note({ k, title, children }: { k: HowItWorksNote; title: string; children: React.ReactNode }) {
    if (use(NoteContext) !== k) return null;
    return (
        <div className="flex flex-col gap-1" data-help-note={k}>
            <h3 className="m-0 text-[13px] font-semibold text-accent">{title}</h3>
            {children}
        </div>
    );
}

/** A note's section; its head is the accent (the card-header rule, tests/cardHeadersAccent). */
export const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
    <div className="space-y-2 pt-3 first:pt-0">
        <h4 className="m-0 border-b border-line-2 pb-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-accent">{title}</h4>
        <div className="space-y-3 text-[13.5px] leading-relaxed text-ink-2">
            {children}
        </div>
    </div>
);

function NoteBodies() {
    const { orgMeta } = useData();
    const { governmentsFeatureConfig } = useGovernment();
    // The console's own gate (any of its pages' permissions), the one the sidebar answers with.
    const gateCtx = useViewGateContext();
    const canOpenConsole = canOpenConsolePage('home', gateCtx);

    const governmentEnabled = !!governmentsFeatureConfig?.enabled;
    const marketplaceEnabled = orgMeta?.features?.marketplace?.enabled === true;
    // The Finances entry, drawn while the module is on and never for a Client (by the Client role id).
    const financesEnabled = moduleOn(orgMeta?.features, 'finances') && !gateCtx.isClient;
    // The registry reads the Logistics parent switch as well. Never for a Client (by the Client role id): Logistics is not a
    // Client's (lib/navManifest.ts), and qm:* is a Client denial.
    const quartermasterEnabled = moduleOn(orgMeta?.features, 'quartermaster') && !gateCtx.isClient;
    const warehouseEnabled = moduleOn(orgMeta?.features, 'warehouse') && !gateCtx.isClient;
    // People Ops' part of the Personnel card, drawn while the module is on (its switch keeps the key `hr`).
    const peopleOpsEnabled = moduleOn(orgMeta?.features, 'hr');
    // The Academy card, drawn while the module is on.
    const academyEnabled = moduleOn(orgMeta?.features, 'academy');
    // The Alliances card, drawn while the module is on and never for a Client (by the Client role id).
    const alliancesEnabled = moduleOn(orgMeta?.features, 'alliances') && !gateCtx.isClient;
    // Fleet's part of the card, drawn while the module is on and never for a Client (by the Client role id).
    const fleetEnabled = moduleOn(orgMeta?.features, 'fleet') && !gateCtx.isClient;
    // Blueprints' part, drawn while the module is on and never for a Client (by the Client role id); a Blueprints page
    // reads this card (howItWorksNotes BY_PREFIX), so an org with only Blueprints on still has one.
    const blueprintsEnabled = moduleOn(orgMeta?.features, 'blueprints') && !gateCtx.isClient;
    // The shared card is titled from the parts it draws, and is not drawn when it would hold none.
    const logisticsParts = [fleetEnabled && 'Fleet', quartermasterEnabled && 'Quartermaster', warehouseEnabled && 'Warehouse', blueprintsEnabled && 'Blueprints']
        .filter((p): p is string => typeof p === 'string');
    const logisticsCardTitle = logisticsParts.length > 1
        ? `${logisticsParts.slice(0, -1).join(', ')} & ${logisticsParts[logisticsParts.length - 1]}`
        : (logisticsParts[0] ?? '');


    return (
        <>
                {/* 1. INSTALLATION & ALERTS */}
                <Note k="install" title="Install the app and turn on alerts">
                    <Section title="Why install it">
                        <p>
                            Install the app to get <strong>emergency messages</strong>, <strong>request alerts</strong> and <strong>operation updates</strong> while it is closed. On an iPhone or iPad, alerts reach only the installed app.
                        </p>
                    </Section>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
                        <div className="rounded-xl border border-line bg-panel-2 p-4">
                            <h5 className="m-0 mb-3 flex items-center text-[13px] font-semibold text-ink"><i className="fa-brands fa-apple text-xl mr-2"></i> iPhone and iPad</h5>
                            <ol className="list-decimal pl-5 space-y-2 text-xs text-mute">
                                <li>Open the site in <strong>Safari</strong>.</li>
                                <li>Tap <strong>Share</strong> <i className="fa-solid fa-arrow-up-from-bracket"></i>.</li>
                                <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                                <li>Tap <strong>Add</strong>.</li>
                                <li>From now on, open the app from its Home Screen icon. Alerts don&apos;t reach a Safari tab.</li>
                            </ol>
                        </div>
                        <div className="rounded-xl border border-line bg-panel-2 p-4">
                            <h5 className="m-0 mb-3 flex items-center text-[13px] font-semibold text-ink"><i className="fa-brands fa-android text-xl mr-2"></i> Android and computers</h5>
                            <ol className="list-decimal pl-5 space-y-2 text-xs text-mute">
                                <li>Open the site in <strong>Chrome</strong>, Edge or Brave.</li>
                                <li>On a phone, tap the <strong>three-dot menu</strong>. On a computer, click the <strong>install icon</strong> in the address bar.</li>
                                <li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
                                <li>Open it from your app drawer or Start menu.</li>
                            </ol>
                        </div>
                    </div>

                    <Section title="Turn on alerts">
                        <p>Turn alerts on once on each device you use:</p>
                        <ol className="list-decimal pl-5 space-y-1">
                            <li>Open your avatar menu and choose <strong>Settings</strong>. A client chooses <strong>My account</strong>, then <strong>Settings</strong>.</li>
                            <li>In <strong>Alerts</strong>, click <strong>Turn on</strong> and allow the browser prompt.</li>
                            <li>Click <strong>Send test</strong>. It should arrive within seconds.</li>
                        </ol>
                        <p className="text-xs text-mute mt-2">
                            If alerts stop after a phone update, click <strong>Set up again</strong>.
                        </p>
                    </Section>
                </Note>

                {/* 2. A Client's requests are answers (raise-a-request, why-no-another-request), not a card (dispatch-6). */}
                {/* 3. STAFF DASHBOARD */}
                <Note k="staff-home" title="Dashboard">
                    <Section title="What your Dashboard shows">
                        <p>
                            Your Dashboard shows your open actions, who is on duty, org notices and your widgets. It updates live. Press <strong>Edit layout</strong> to choose and arrange your widgets. A live emergency message shows above every page.
                        </p>
                    </Section>
                    <Section title="From your Dashboard">
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Go on duty:</strong> at the top of the page, so dispatch can task you.</li>
                            <li><strong>A request:</strong> press it to open it and act on it.</li>
                            <li><strong>An operation:</strong> press a live one to open it on its Live tab.</li>
                            <li><strong>A request for a client:</strong> use <strong>New request</strong> or <strong>Log ad-hoc</strong> on Dispatch.</li>
                        </ul>
                    </Section>
                    <Section title="Notices">
                        <p>
                             Notices are posted from <strong>Org › Broadcasts</strong> with <strong>New notice</strong>. A notice can show on members&apos; Dashboard, clients&apos; Dashboard or the sign-in screen. Broadcasts lists the live notices, with Edit and Take down, and past notices, with Post again and Delete.
                        </p>
                    </Section>
                    <Section title="Action required">
                        <p>
                            <strong>Action required</strong> on your Dashboard lists your open actions, most urgent first. <strong>View all</strong> opens the full list. The bell shows the same items.
                        </p>
                    </Section>
                </Note>

                {/* 4. FIELD OPERATIONS & DISPATCH */}
                <Note k="dispatch" title="Dispatch and requests">
                    {/* The four duty modes as built. */}
                    <div data-help="duty" className="contents">
                        <Section title="Duty">
                            <p>
                                Your org uses one of four duty settings, each adding to the one before. An admin picks it under <strong>Duty shifts</strong> in <strong>{placeOf('modules')}</strong>.
                            </p>
                            <ul className="list-disc pl-5 space-y-1">
                                <li><strong>Off:</strong> no duty control and no on-duty list. Work is planned as operations.</li>
                                <li><strong>Availability:</strong> press <strong>Go on duty</strong> at the top of the page and select a capability. A shift lasts three hours. Press <strong>Top up</strong> for more time, or <strong>Go off</strong> when you&apos;re done. If you stop using the app for a while you stay on duty, shown to dispatch as quiet.</li>
                                <li><strong>Elements:</strong> Availability, plus crews. On duty, press <strong>Form crew</strong> and give it a callsign, or join a crew. Dispatch tasks the crew as one. Your crew shows on <strong>Personnel</strong>, where you can leave it. Its lead can stand it down.</li>
                                <li><strong>Watches:</strong> Elements, plus a weekly rota. The <strong>Cover</strong> tab on Personnel shows the week. Press <strong>Take</strong> on an open watch, or drop one of yours. You can go on duty from 30 minutes before your watch starts. If you set yourself away, the watches you hold in that time open for others. Anyone who can dispatch keeps the rota in the <strong>Rota</strong> tab.</li>
                            </ul>
                        </Section>
                    </div>
                    <Section title="Triage">
                        <p>
                            A new request shows <strong>Needs triage</strong>. Open it and press <strong>Triage</strong> to set its <strong>Urgency</strong>. Press <strong>Triage</strong> again to leave it on the board, pick an on-duty member under <strong>Assign lead</strong> to give it to them, or press <strong>Refuse</strong>.
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>A refusal needs a reason.</strong> The client reads it.</li>
                            <li><strong>Caution check:</strong> if you can read Intelligence, a request shows its client&apos;s standing, and the queue marks a client at Watch or worse.</li>
                            <li><strong>Log ad-hoc:</strong> for a client with no account, such as a pickup in the game. The one-open-request limit doesn&apos;t apply.</li>
                        </ul>
                    </Section>
                    <Section title="The crew">
                        <p>
                            On the request, press <strong>Responders</strong> to open <strong>Crew</strong>. Set the <strong>Lead</strong> and add people. Members on duty join at once. A member off duty is asked first, and anyone who can dispatch can bring them on duty from the same row. On an active request you can also change the crew on its status card. While the request is open, its crew talks on its own <strong>Request net</strong>. <strong>Update</strong> (E) opens <strong>Update status</strong>.
                        </p>
                        <p>
                            On <strong>Dispatch</strong>, <strong>Bring on</strong> in the Units on duty header puts members on duty for three hours. Find each one by name, unit or rank and press <strong>Bring on</strong> on their row. Each one gets a notice.
                        </p>
                    </Section>
                    <Section title="Completing a request">
                        <p>
                            <strong>Complete</strong> (R) opens <strong>Complete request</strong>. Fill in the <strong>Outcome</strong> (Completed, Failed, Failed · game error or Stand down (aborted)), the <strong>UEC earned</strong>, the <strong>Medigel (L)</strong> used and the <strong>After-action report</strong>. On a Client&apos;s request, <strong>Client conduct</strong> affects their reputation with this org. <strong>File intelligence report</strong> is offered when the job failed or was aborted, or the client&apos;s conduct was poor.
                        </p>
                    </Section>
                </Note>

                {/* 5. OPERATIONS CENTER */}
                <Note k="operations" title="Operations">
                    <Section title="When to use it">
                        <p>
                            Operations are for planned group activity: patrols, mining, training, joint exercises, org battles. Requests are for a client who needs help now.
                        </p>
                    </Section>
                    <Section title="Board">
                        <p>
                            View operations as a <strong>List</strong>, in <strong>Lanes</strong> (Live now, Tonight, This week, Later, Drafts, Recently closed) or on the <strong>Calendar</strong> by month, week or day. <strong>Events</strong> has its own tab.
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>RSVP:</strong> <strong>I&apos;m in</strong> adds you to the roster, with or without a seat. <strong>Maybe</strong> and <strong>Can&apos;t</strong> don&apos;t. Claim a seat under Admin &amp; Logistics.</li>
                            <li><strong>Side panel:</strong> open seats and repeating series. On the calendar: <strong>RSVP pending</strong>, and your attended and upcoming operations this month.</li>
                            <li><strong>Repeats:</strong> every week, 2 weeks or 4 weeks, a set number of times. Set them in the Schedule step. When you edit a series, choose <strong>This operation</strong> or <strong>Series</strong>.</li>
                        </ul>
                    </Section>
                    <Section title="Status">
                        <p>
                            The owner, or anyone who manages operations, changes the status from the header:
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Planning:</strong> a draft, visible to its roster only. <strong>Publish</strong> schedules it.</li>
                            <li><strong>Scheduled:</strong> visible to everyone it is open to. Members can RSVP.</li>
                            <li><strong>Active:</strong> after <strong>Go live</strong>. The <strong>Live</strong> tab opens and the mission clock runs.</li>
                            <li><strong>Concluded:</strong> after <strong>Close</strong>. The <strong>Debrief</strong> tab opens. <strong>Reopen</strong> makes it live again.</li>
                        </ul>
                    </Section>
                    <Section title="Operation tabs">
                        <p>
                            Each operation has five tabs: <strong>Situation</strong>, <strong>Mission</strong>, <strong>Execution</strong>, <strong>Admin &amp; Logistics</strong> (roster, seats and supplies) and <strong>Command &amp; Signal</strong>. <strong>Live</strong> is added while it runs and <strong>Debrief</strong> once it closes.
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Ledger:</strong> optional aUEC tracking. Only operation managers can add income and costs.</li>
                            <li><strong>More:</strong> <strong>Add to calendar</strong> for everyone. Managers can also <strong>Repeat</strong> it or <strong>Stop series</strong>.</li>
                        </ul>
                    </Section>
                    {/* The four splits, the org's seat roles and the hull allowance, what a settlement keeps. */}
                    <div data-help="operations-split" className="contents">
                        <Section title="Payout split">
                            <p>
                                Ledger &amp; payout in the debrief shows each share. Choose the split there or when you create the operation:
                            </p>
                            <ul className="list-disc pl-5 space-y-1">
                                <li><strong>Even:</strong> equal shares for everyone on the roster.</li>
                                <li><strong>By time:</strong> shares follow time on the roster while it ran. Time while a reopened operation was closed isn&apos;t counted.</li>
                                <li><strong>By role weight:</strong> shares follow the weight of the seat role each member held longest. Unlisted roles and members without a seat weigh ×1.</li>
                                <li><strong>Custom:</strong> you set each share. They must total 100%.</li>
                            </ul>
                            <p>
                                Seat roles and the <strong>hull allowance</strong> are set under Operations in <strong>{placeOf('modules')}</strong>. The allowance pays ship owners a percentage per hull before the split, up to half the pool. It isn&apos;t used with Custom.
                            </p>
                            <p>
                                Seat roles lock when an operation closes. Reopen it to change one. Weights can change until the treasury settles it, and the settled figures are kept with the operation.
                            </p>
                        </Section>
                    </div>
                    <Section title="Administer and templates">
                        <p>
                            <strong>Administer</strong> (the gear in the header) sets visibility, deputies, allied orgs and the Discord post. <strong>Save as template</strong> there, then select it under <strong>Template</strong> when you create an operation.
                        </p>
                    </Section>
                    <Section title="Discord">
                        <p>
                            Set up <strong>Discord</strong> posts on the create page, or change the <strong>Discord post</strong> in Administer. Posts are sent on publish. Drafts aren&apos;t posted.
                        </p>
                    </Section>
                    <Section title="Classified operations">
                        <p>
                            <strong>Visibility</strong> in Administer can require a code, a clearance and markers. Without the code, members see only the time. Without the clearance or markers, they don&apos;t see the operation.
                        </p>
                    </Section>
                    <Section title="Debrief">
                        <p>
                            The <strong>Debrief</strong> tab opens when an operation closes. It holds the summary, lessons, award nominations and Ledger &amp; payout. It locks after 14 days, unless an admin changes the window under Operations in <strong>{placeOf('modules')}</strong>.
                        </p>
                    </Section>
                </Note>

                {/* 6. TACTICAL RADIO */}
                <Note k="radio" title="Radio and comms">
                    <Section title="Talking">
                        <p>
                            Press the radio button in the header to open the radio. It starts switched off: press <strong>Turn on</strong> to join your nets. The first time, your browser asks to use your microphone. Hold your push-to-talk key, or press and hold <strong>Hold to talk</strong>, to speak. Let go to stop.
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Your nets:</strong> listen to up to four nets at once. Press <strong>Talk here</strong> on the one you want to speak on. <strong>Add net</strong> adds another, and <strong>Stop listening</strong> drops one.</li>
                            <li><strong>Answer another net:</strong> hold your key and the net&apos;s number to talk on it while staying on your main net, or press <strong>Hold to answer</strong>.</li>
                            <li><strong>Push-to-talk settings:</strong> choose your <strong>Push-to-talk key</strong> and <strong>Hold or latch</strong>. Under <strong>Device push-to-talk</strong>, pair a button on a headset or controller.</li>
                        </ul>
                    </Section>
                    {/* The Comms page, and the board a comms manager without Dispatch has on it. */}
                    <Section title="Comms page">
                        <p>
                            <strong>Comms</strong> in the sidebar is where the org&apos;s nets are set up: name, purpose, carrier and access. If you manage comms but can&apos;t dispatch, the board beside them shows who is on each net. Select a member and press <strong>Move here</strong> on another net. A net&apos;s menu has <strong>All stations…</strong>, <strong>Move all to…</strong> and <strong>Request attention</strong>. Anyone who can dispatch has the same board on <strong>Dispatch</strong>.
                        </p>
                    </Section>
                    <Section title="Nets">
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>The org&apos;s nets:</strong> set up on Comms, each open to the members it lists.</li>
                            <li><strong>A request&apos;s net:</strong> the crew of an open request talks on its <strong>Request net</strong>.</li>
                            <li><strong>An operation&apos;s net:</strong> an operation can have a net of its own.</li>
                        </ul>
                    </Section>
                    <Section title="Volume, mute and devices">
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Audio volume</strong> (in your avatar menu): every sound the app plays. Emergency messages ignore it.</li>
                            <li><strong>Volume</strong> (in Push-to-talk settings): voices on the radio only.</li>
                            <li><strong>Mute</strong> (on the radio): turns off your microphone. You still hear others.</li>
                            <li><strong>Devices:</strong> the radio uses your device&apos;s default microphone and speakers. Change them in your device&apos;s settings.</li>
                        </ul>
                        <p className="text-xs text-mute mt-2">
                            A tab in the background can sound worse. For important comms, keep the app in front or use the installed app.
                        </p>
                    </Section>
                </Note>

                {/* 7. INTELLIGENCE & SECURITY */}
                <Note k="intel" title="Intelligence">
                    <Section title="Subjects and threat assessment">
                        <p>
                            Intelligence keeps one file per person (by RSI handle) or organisation. The <strong>Index</strong> lists them. Each file has one <strong>threat assessment</strong>: <strong>Hostile</strong>, <strong>Caution</strong>, <strong>Watch</strong>, <strong>Unknown</strong>, <strong>Clear</strong> or <strong>Trusted</strong>, with a confidence from unconfirmed to confirmed.
                        </p>
                        <p>
                            The assessment comes from accepted records and open advisories, and decays when nothing new is filed. An officer can override it with a reason. You see only what your clearance and caveats allow.
                        </p>
                        <p>
                            Intelligence managers can generate an <strong>AI summary</strong> of a file. It is shown only to readers cleared for every record it used, and doesn&apos;t affect the assessment.
                        </p>
                    </Section>
                    <Section title="Records and review">
                        <p>
                            File a <strong>report</strong>, or log a sighting as an <strong>encounter</strong>. New records are unverified: only you and cleared officers can read them, and they don&apos;t affect the assessment.
                        </p>
                        <p>
                            Officers accept, reject or question new records on the <strong>Review queue</strong>, and set the final classification.
                        </p>
                    </Section>
                    <Section title="Advisories">
                        <p>
                            An <strong>advisory</strong> is a standing instruction on a subject. It has a severity (<strong>Extreme</strong>, <strong>High</strong>, <strong>Caution</strong> or <strong>Notice</strong>), an instruction, a reason and a review date. Open ones are listed under <strong>Advisories</strong> and on the subject&apos;s file.
                        </p>
                        <p>
                            At review, renew, amend or rescind it. Rescinded advisories stay on the file as history.
                        </p>
                    </Section>
                    <Section title="Bulletins">
                        <p>
                            A <strong>bulletin</strong> is a temporary warning: <strong>Hostile</strong>, <strong>Caution</strong> or <strong>Watch</strong>, with a location and a duration from 15 minutes to 7 days. Its author or an officer can renew it or end it early. Ended bulletins are kept in History.
                        </p>
                        <p>
                            Only bulletins posted with <strong>Share with allies</strong> reach other orgs. A bulletin with markers can&apos;t be shared.
                        </p>
                    </Section>
                    <Section title="Collection and the watch board">
                        <p>
                            Officers post <strong>tasks</strong> on <strong>Collection</strong>, and anyone who files intel can take one. Press <strong>Watch</strong> on a subject to add it to your <strong>Watch board</strong>.
                        </p>
                    </Section>
                    <Section title="Partner feeds">
                        <p>
                            Allied orgs can share records with you. <strong>Sources</strong> lists each one with its trust tier. Records from blocked sources are hidden.
                        </p>
                    </Section>
                    <Section title="Clearance and markers">
                        <p>
                            Protected content can require a <strong>clearance level</strong> and named <strong>markers</strong>. You need the level and every marker.
                        </p>
                        <p>
                            Levels and markers are set in <strong>{placeOf('structure.classification')}</strong>. A marker set to <strong>Blocks sharing</strong> keeps content from allies.
                        </p>
                        <p>
                            To request a higher clearance where your org uses People Ops, open <strong>My record</strong> from your avatar menu and choose <strong>Request clearance</strong>.
                        </p>
                    </Section>
                </Note>

                {/* 8. PERSONNEL AND PEOPLE OPS (People Ops as built) */}
                <Note k="personnel" title="Personnel and People Ops">
                    {/* The roster as built (By unit or List, the Crew column, the Cover and Rota tabs). */}
                    <div data-help="roster" className="contents">
                        <Section title="Roster">
                            <p>
                                <strong>Personnel</strong> lists every member, <strong>By unit</strong> or as a <strong>List</strong>. Search by name, RSI handle and rank, and filter by Unit and Rank. While your org runs duty, the duty pills (Available, Tasked, Lapsed, Off duty) and the Capability filter show who is on and what they can do. From Elements up, a <strong>Crew</strong> column shows each member&apos;s crew callsign. In Watches, the <strong>Cover</strong> and <strong>Rota</strong> tabs sit beside the roster: see <strong>Duty</strong> under Dispatch and requests.
                            </p>
                        </Section>
                    </div>
                    <Section title="Certifications vs Commendations">
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Certifications</strong> are skills and training (for example &quot;Advanced Piloting&quot;): what a member can do. Roles and operations can ask for them.</li>
                            <li><strong>Commendations</strong> are honours (for example &quot;Medal of Valour&quot;): what a member did.</li>
                        </ul>
                        <p>
                            Yours are on <strong>My record</strong>. They are awarded in <strong>{placeOf('structure.credentials')}</strong>, to several members at once if you like. Each catalogue can be imported or exported on the same page.
                        </p>
                    </Section>
                    {peopleOpsEnabled && (
                        <div data-help="people-ops">
                            <Section title="People Ops: where things are">
                                <p>
                                    <strong>People Ops</strong> is in the sidebar. <strong>Action required</strong> lists what is waiting on you, oldest first. <strong>Recruitment</strong> is the board of applicants, moved through the org&apos;s own stages, with their interviews. <strong>Casework</strong> holds vetting, conduct and transfers. <strong>Onboarding</strong> takes new members through probation. <strong>Openings</strong> lists the seats the org wants filled. <strong>Manage</strong> is the roster and the client list, filtered to Members, Clients, Onboarding or No unit. You see only the pages you can use.
                                </p>
                            </Section>
                            <Section title="Openings and applying">
                                <p>
                                    Choose an opening in <strong>Openings</strong> and apply with a short statement. If your org asks for a sponsor, name the member under <strong>Referred by</strong>. They see the request under Action required and press <strong>Accept</strong> or <strong>Decline</strong>. A client applies to join the same way: through an opening advertised outside the org, or the general application where the org has one. Recruitment moves an application through the org&apos;s stages to a decision. A declined applicant is told when they can apply again.
                                </p>
                            </Section>
                            <Section title="Your requests: transfers and clearance">
                                <p>
                                    Open <strong>My record</strong> from your avatar menu and choose <strong>Request transfer</strong> or <strong>Request clearance</strong>. The <strong>Requests</strong> tab opens with a short form beside your list: pick the unit or the level, and say why.
                                </p>
                                <p>
                                    A transfer goes to your unit lead first, then to the lead of the unit you asked for, then to People Ops. Each lead answers from Action required: <strong>Endorse transfer</strong>, with a comment from your own unit&apos;s lead, or <strong>Decline</strong> with a reason. People Ops decides a clearance request.
                                </p>
                                <p>
                                    Requests lists everything you have asked for, open or closed in the last year. You can <strong>Withdraw</strong> an application or a transfer at any stage, and a clearance request until it is decided.
                                </p>
                            </Section>
                            <Section title="Cases and conduct">
                                <p>
                                    On Casework, press <strong>Open case</strong> and choose the kind first: a conduct matter or vetting, and for People Ops managers a transfer. A caseworker moves a vetting case through References out, Panel and Sign-off, and a conduct case on to Statement taken. Each move goes on the case&apos;s log with their name.
                                </p>
                                <p>
                                    Who can read a case depends on its tier: Routine, Restricted or Sealed. A caseworker never works a case they are part of. A conduct entry on a member&apos;s record is withdrawn, never deleted, and the record shows who withdrew it.
                                </p>
                            </Section>
                            <Section title="Onboarding and probation">
                                <p>
                                    A new member starts on an onboarding track: a sponsor, the org&apos;s checklist and a probation. Its length is set in <strong>{placeOf('people.onboarding')}</strong>. The Onboarding page shows how far each track has run. It ends with a verdict: <strong>Confirm</strong>, <strong>Extend</strong> (once) or <strong>Part ways</strong>.
                                </p>
                            </Section>
                            <Section title="Interviews">
                                <p>
                                    Interviews are booked on an applicant, using one of the org&apos;s protocols from <strong>{placeOf('people.protocols')}</strong>. Each interviewer on the panel saves their own answers.
                                </p>
                            </Section>
                            <Section title="Bans, leaving and coming back">
                                <p>
                                    A banned member sees the ban instead of the dashboard: the reason, who decided it, the date, how long it lasts and where an appeal stands. Where allowed, they can appeal once or delete their account. They can always sign out, and an open appeal does not lift the ban.
                                </p>
                                <p>
                                    A member who leaves loses what the org gave them. If they sign in again, they come back as a client.
                                </p>
                            </Section>
                        </div>
                    )}
                </Note>

                {/* 8b. ACADEMY (the Academy as built) */}
                {academyEnabled && (
                    <Note k="academy" title="Academy">
                        <div data-help="academy" className="contents">
                            <Section title="Where to find it">
                                <p>
                                    <strong>Academy</strong> is in the sidebar. <strong>Learning</strong> shows the courses you are taking, where you left off and what is coming up. The <strong>Catalogue</strong> lists every published course. Instructors also see <strong>Instruction</strong> (their required actions), <strong>Courses</strong> and <strong>Runs</strong>. Learning Managers see <strong>Sign-off</strong> and <strong>Records</strong>. You see only the pages you can use.
                                </p>
                            </Section>
                            <Section title="Taking a course">
                                <p>
                                    Open a course from the Catalogue to see what it teaches, how long it takes and what it asks of you. Join an intake, start a self-paced course straight away, or press <strong>Request to join</strong> where approval is required, and an instructor decides.
                                </p>
                                <p>
                                    Each lesson is marked complete as you go. Your instructor judges what you can do, and a Learning Manager signs you off and issues the course&apos;s certificate. Everything you have taken is under <strong>Learning</strong> on My record.
                                </p>
                            </Section>
                            <Section title="Building a course">
                                <p>
                                    An instructor builds a course in <strong>Courses</strong>: its modules, its lessons and what each lesson teaches. A course can go for review only when it passes its checks, and every lesson must be linked to what it teaches. While it waits for review nobody can change it. A Learning Manager publishes it or sends it back to its authors with a note.
                                </p>
                            </Section>
                            <Section title="Running a course">
                                <p>
                                    <strong>Runs</strong> lists every dated run. On a run, take attendance on its roster, record each learner&apos;s verdicts on its grid, and recommend the learners who are ready for sign-off.
                                </p>
                            </Section>
                            <Section title="Records and certificates">
                                <p>
                                    <strong>Records</strong> shows who holds each certificate and who lacks it, whose certificate is going stale, and how the Academy is doing. A certificate can need a refresh every so many months, set in <strong>{placeOf('structure.credentials')}</strong>. For members who already hold it, the months count from the day the refresh is set.
                                </p>
                            </Section>
                        </div>
                    </Note>
                )}

                {/* 9. GOVERNMENT (gated) */}
                {governmentEnabled && (
                    <Note k="government" title="Government">
                        <Section title="Where to find it">
                            <p>
                                <strong>Government</strong> is in the sidebar. <strong>Overview</strong> shows every office, who sits in it, the empty seats and what needs attention. Then come <strong>Elections</strong>, <strong>Legislation</strong> (Bills and the Statute book), <strong>Motions</strong>, <strong>Orders</strong> (In force, All orders and your own drafts) and the <strong>Constitution</strong>. A government administrator can hide the sections your government doesn&apos;t use. A link to a record still opens it.
                            </p>
                        </Section>
                        <Section title="Founding and restructuring">
                            <p>
                                A government administrator founds the government from one of seven shapes or from nothing: Single leader (elected), Council (elected), Council (appointed), Two-chamber, Direct democracy, Meritocratic, Constitutional, or Custom. Each card says what it decides.
                            </p>
                            <p>
                                <strong>Restructure</strong> uses the same steps. Before anything changes, you see every holder who loses a seat, the votes that would stop it and the contests it would cancel. You confirm by typing how many offices it abolishes. The new offices start empty. Branches and offices are edited in <strong>{placeOf('structure.government')}</strong>.
                            </p>
                        </Section>
                        <Section title="Seats carry their powers">
                            <p>
                                An office has a fill method (Elected, Appointed, Hereditary or Merit), a term, a number of seats and up to five powers: propose bills, vote on bills, veto, call elections and issue orders. Whoever holds a live seat in it has those powers, and nobody else does. A seat ends when its term does.
                            </p>
                            <p>
                                Only a government administrator can seat someone by hand in an office with powers. People who manage the government appoint to the other offices, from each office&apos;s own page.
                            </p>
                        </Section>
                        <Section title="Offices that grant permissions">
                            <p>
                                An office can also give its holders app permissions. Nothing is given until an administrator who manages roles turns office grants on and chooses which permissions offices may give, in <strong>{placeOf('structure.office_grants')}</strong>. Before any change is saved, it shows by name who gains and who loses. A grant ends with the seat.
                            </p>
                        </Section>
                        <Section title="Elections">
                            <p>
                                There are five methods: Simple majority, Plurality, Approval, Preferential (instant runoff) and Proportional representation. An electoral officer, or an office that can call elections, calls one. The schedule opens candidacy, closes nominations, opens the polls and counts the votes. An electoral officer then certifies the result before anyone takes a seat. A by-election fills an empty elected seat.
                            </p>
                            <p>
                                In the booth you can change your ballot until the polls close. Each change starts from a blank ballot. Nobody in the app can see how you voted. Whoever runs the database could still read it.
                            </p>
                        </Section>
                        <Section title="Votes you owe">
                            <p>
                                When voting opens, everyone who can vote finds it in the bell under <strong>Action required</strong>. It stays there until they vote or the vote ends. Bills work the same way for the seats that vote on them, and motions for the members who may vote.
                            </p>
                        </Section>
                        <Section title="Legislation, motions and orders">
                            <ul className="list-disc pl-5 space-y-1">
                                <li><strong>Bills:</strong> drafted from an office that can propose. Only the author can edit a draft. A bill is debated, voted on by the seats that vote, and open to veto. A passed bill can amend or repeal an act in force. The Statute book lists every act, struck through once repealed. A direct repeal needs a reason.</li>
                                <li><strong>Motions:</strong> yes or no questions, raised by a government manager or a seat that can propose, open for 1 to 72 hours. A secret motion hides its tally until it passes or fails, and one cancelled mid-vote never shows it. A motion can be limited to named offices.</li>
                                <li><strong>Orders:</strong> issued from an office that can issue orders, to everyone or to named units. Only those units&apos; members are told. An order can expire. An order in force can be revoked, with a reason, by its author while in office, by the office&apos;s current holder or by a government administrator.</li>
                            </ul>
                        </Section>
                        <Section title="Constitution">
                            <p>
                                Your org&apos;s written charter, edited by a government administrator and printable as its own page. The app doesn&apos;t enforce it. It is the text your members can cite.
                            </p>
                        </Section>
                        {/* Justice, as built. */}
                        <div data-help="justice" className="contents">
                            <Section title="Justice: how cases are decided">
                                <p>
                                    A government administrator chooses the mode in <strong>{placeOf('modules')}</strong>, under Government. <strong>Off</strong> leaves conduct with People Ops. A <strong>Tribunal</strong> is three judges, and two of them sign the judgment. A <strong>Court</strong> is one judge, who hears a reply and can ask questions, and the member may name an Advocate to answer for them. A mode with no judging office creates one, with its seats empty until an administrator fills them. Cases and Judgments are in Government in the sidebar.
                                </p>
                            </Section>
                            <Section title="Referral">
                                <p>
                                    A People Ops caseworker sends a conduct case from its case file with <strong>Refer to court</strong>. A member who disagrees with an upheld finding has 14 days from the decision to <strong>Dispute</strong> it, from the case file or from the Conduct card on their record.
                                </p>
                                <p>
                                    On Cases, <strong>Refer case</strong> brings a dispute with another member. From a seat with a power, it can also bring a challenge to an order or an election, or to a seat, where the court hears removal from office. Only conduct in the game goes to the court: anything outside it goes to a People Ops officer. A member faces one open case at a time.
                                </p>
                            </Section>
                            <Section title="The bench">
                                <p>
                                    Judges are drawn at random from the members who hold a seat that can judge. Anyone with a part in the case, anyone away and anyone with a conflict is left out. The case shows how many could sit, never who. If too few can sit, the case is not opened.
                                </p>
                            </Section>
                            <Section title="Hearings">
                                <p>
                                    Each side speaks in turn: the case, the member&apos;s answer, a member they call, and in a Court the reply and the judge&apos;s questions. A turn is due in 72 hours. A late turn never moves on by itself: a judge can skip it, with a reason. A statement can be changed for 15 minutes.
                                </p>
                                <p>
                                    The member decides who else can watch. A closed hearing, and its judgment, can be read only by those in it. Whoever brought the case can withdraw it, with a reason. A case with no judgment after 30 days lapses.
                                </p>
                            </Section>
                            <Section title="Judgments">
                                <p>
                                    The bench finds the case Not proven, Proven, or Proven with no sanction, and gives its reasons. A Tribunal&apos;s judges sign the same text, and a judge can dissent. Judgments and their reasons are published to all members with Government access, and never outside the org.
                                </p>
                            </Section>
                            <Section title="What the app does, and what goes to a desk">
                                <p>
                                    Some outcomes happen at once: the conduct entry on the member&apos;s record, a fine on the treasury desk while Finances is on, kit or marketplace listings suspended for up to 90 days, and a title with no powers taken away.
                                </p>
                                <p>
                                    Everything else is a recommendation to the desk that owns it, listed in its <strong>Action required</strong>: a seat with powers, revoking an order, voiding an election, a demotion, a transfer and removal from the org. That desk carries it out or refuses it with a reason. Removal is never automatic: it waits in <strong>{placeOf('people.bans')}</strong> as Removal recommended.
                                </p>
                            </Section>
                            <Section title="Appeals">
                                <p>
                                    The member, the other side or whoever brought the case can appeal once, within 14 days, to a new bench with none of the first judges. If too few can sit, the judgment stands. An appeal upholds the judgment or replaces it. A replaced judgment stays on file, marked as replaced, and what it did is undone where it can be.
                                </p>
                            </Section>
                        </div>
                    </Note>
                )}

                {/* 9b. ALLIANCES (the v16 pages as built) */}
                {alliancesEnabled && (
                    <Note k="alliances" title="Alliances">
                        <div data-help="alliances" className="contents">
                            <Section title="Where to find it">
                                <p>
                                    <strong>Alliances</strong> is in the sidebar for the roles your org lets open it. <strong>Partners</strong> lists your allies. <strong>Partner operations</strong> holds the operations they ask you to. <strong>Our card</strong> is what they see of you.
                                </p>
                            </Section>
                            <Section title="Orgs on myrsi.org">
                                <p>
                                    Press <strong>Add a partner</strong>, find the org by name or enter its invitation, and send a request. The alliance starts when they accept. An admin connects the server and switches alliances on first, in <strong>Admin console, Connections</strong>.
                                </p>
                            </Section>
                            <Section title="Orgs on their own server">
                                <p>
                                    Both of you press <strong>Add a partner</strong>, then <strong>Generate code</strong>, and send it to the other, who enters it with the address of your server. A code works for 15 minutes. When both have added each other, one of you presses <strong>Connect</strong>. Either can end the partnership alone. Pairing, sharing and ending need <strong>signing for the org</strong>.
                                </p>
                            </Section>
                            <Section title="Sharing">
                                <p>
                                    Each partner has its own switches: reports, advisories, bulletins and joint operations, and with an org on its own server the roster and the fleet summary too. Nothing is sent while a switch is off. <strong>Classification limit</strong> caps what goes out, and <strong>Accept up to</strong> what comes in. Reports about your own members and clients never leave, and a bulletin goes only when it is posted with <strong>Share with allies</strong>.
                                </p>
                            </Section>
                            <Section title="Joint operations">
                                <p>
                                    Invite a partner from the operation&apos;s <strong>Administer</strong>. Their staff accept, their members answer on their own server, and the answers show under your <strong>Roster</strong>. An operation behind a PIN stays home.
                                </p>
                            </Section>
                        </div>
                    </Note>
                )}

                {/* 10. MARKETPLACE & FINANCES (gated) */}
                {(marketplaceEnabled || financesEnabled) && (
                    <Note k="trade" title="Marketplace and Finances">
                        {/* The Marketplace as built (its pages by who sees them, the rules as the server keeps them). */}
                        {marketplaceEnabled && <div data-help="marketplace" className="contents">
                            <Section title="Where to find it">
                                <p>
                                    <strong>Marketplace</strong> is in the sidebar. <strong>Listings</strong> shows what is for sale and wanted by your org and its members. <strong>My contracts</strong> holds your offers and contracts. Your <strong>Trading record</strong> holds your history, listings and reports. Members who sell for the org have <strong>Org trades</strong> while org trading is on. Moderators have <strong>Reports</strong>.
                                </p>
                            </Section>
                            <Section title="Listings">
                                <p>
                                    <strong>New listing</strong> creates a listing for an item or service, for sale or wanted, with a price and location. Each listing shows its source: org stock, armoury, build or not verified. Only the org can list its stock, armoury and builds.
                                </p>
                            </Section>
                            <Section title="Offers and contracts">
                                <p>
                                    On a listing, <strong>Make offer</strong> or <strong>Ask a question</strong>. An offer can split the trade into stages, and accepting it reserves the stock. The seller delivers each stage and the buyer confirms receipt.
                                </p>
                                <p>
                                    Cancelling requires a reason, and shows what it reverses before you confirm. Each side can rate the other once a contract is complete.
                                </p>
                            </Section>
                            <Section title="Trading as the org">
                                <p>
                                    Turn on org trading in <strong>{placeOf('modules')}</strong>. It requires Finances and a default account. Org sales appear in the treasury as expected income, per stage. <strong>Org trades</strong> lists the org&apos;s listings, open offers and active contracts. To buy for the org, or sell into a Wanted listing, choose the org under <strong>Buyer</strong> or <strong>Seller</strong> in Make offer.
                                </p>
                            </Section>
                            <Section title="Reports">
                                <p>
                                    Report a listing, or a contract you are part of. It goes to your org&apos;s <strong>Reports</strong> desk. The outcome appears on your Trading record.
                                </p>
                            </Section>
                        </div>}
                        {/* Finances as built (the pages, who sees the money, the desk, settling, statements and the drift check). */}
                        {financesEnabled && <div data-help="finances" className="contents">
                            <Section title="Where to find it">
                                <p>
                                    <strong>Finances</strong> is in the sidebar. <strong>My money</strong> is yours: what the org owes you and what you have requested. <strong>Treasury</strong> and <strong>Ledger</strong> are for members with ledger access, <strong>The desk</strong> for the officers who confirm it, and <strong>Accounts &amp; rules</strong> for treasurers.
                                </p>
                            </Section>
                            <Section title="Your money">
                                <p>
                                    Once you have sent aUEC to the org&apos;s in-game alt, press <strong>Record deposit</strong>. It gives you a reference to put on your transfer. To be paid, press <strong>Request withdrawal</strong> and give a reason. Your balance changes once an officer confirms the entry on The desk. Until then you can press <strong>Withdraw</strong> beside it on My money.
                                </p>
                            </Section>
                            <Section title="Ledger visibility">
                                <p>Three settings, chosen under <strong>Accounts &amp; rules</strong>:</p>
                                <ul className="list-disc pl-5 space-y-1">
                                    <li><strong>Open books:</strong> members see the full ledger, including individual payments. The default.</li>
                                    <li><strong>Summary only:</strong> members see totals, categories and their own entries on My money, with a count of withheld entries. Treasury and Ledger are closed to them.</li>
                                    <li><strong>Officers only:</strong> members see only their own entries on My money and can record deposits.</li>
                                </ul>
                                <p>
                                    Members with the ledger permission see it under all three. An operation&apos;s debrief shows its split to anyone who can open the operation.
                                </p>
                            </Section>
                            <Section title="The desk">
                                <p>
                                    Officers work one band at a time: <strong>Deposits</strong>, <strong>Withdrawals</strong>, <strong>Payouts</strong>, <strong>Awaiting payment</strong> and <strong>Ready to settle</strong>. Each row gets its own decision. If one is refused, it stays on screen with the reason.
                                </p>
                                <p>
                                    Awaiting payment holds money owed to the org: a fine from a conduct verdict, a Marketplace sale, and any other payment it expects. Press <strong>Mark paid</strong> when the money arrives. An officer who manages the treasury can <strong>Write off</strong> a debt that will not be paid.
                                </p>
                                <p>
                                    Filter by <strong>Who</strong> to see one member&apos;s rows. A payout is its payee&apos;s, never the officer&apos;s who settled it. The count at the top stays the whole desk&apos;s, and Ready to settle is left out while you filter.
                                </p>
                                <p>
                                    An operation with money comes to Ready to settle when it closes. Settle it on one sheet: the take comes in, the costs go out, and each payout stays on The desk until an officer pays it.
                                </p>
                            </Section>
                            <Section title="Statements and balances">
                                <p>
                                    A treasurer files a <strong>statement</strong> for each in-game alt on the Treasury: enter the alt&apos;s balance and the ledger is checked against it. If they differ, give a reason: one correction is written for the difference, for the other treasurers to review. A correction can&apos;t be reversed; file a new statement instead.
                                </p>
                                <p>
                                    A difference can&apos;t be filed while entries for that alt are pending on The desk.
                                </p>
                                <p>
                                    Every account&apos;s balance is checked against its entries each day. If one is off, treasurers are notified, and someone with the Admin role repairs it under Data &amp; maintenance.
                                </p>
                            </Section>
                            <Section title="The Ledger">
                                <p>
                                    Entries are never deleted. Reversing one adds its opposite, and both are kept. An adjustment, such as an opening balance, takes effect at once and names who made it. Search by reference, memo or member, and <strong>Export view</strong> as a file.
                                </p>
                            </Section>
                        </div>}
                        <Section title="Your org's rating">
                            <p>
                                Clients rate a request when it is done. Your public page can show the average as <strong>Client standing</strong>, and up to six of their written comments under <strong>Testimonials</strong>, chosen in <strong>{placeOf('public.page')}</strong>. Client names are never shown.
                            </p>
                        </Section>
                    </Note>
                )}

                {/* 11. FLEET, QM, WAREHOUSE */}
                {logisticsCardTitle && (
                <Note k="logistics" title={logisticsCardTitle}>
                    {/* Fleet as built (the register, loans, repairs and claims, diagrams and readiness). */}
                    {fleetEnabled && (
                        <div data-help="fleet" className="contents">
                            <Section title="Where to find it">
                                <p>
                                    <strong>Fleet</strong> is in the sidebar. <strong>My hangar</strong> holds the hulls you own and lend. <strong>Hulls</strong> lists every hull the org can see and what each is short of. Fleet staff also have the <strong>Overview</strong>, <strong>Bookings</strong> and <strong>Maintenance</strong>. <strong>Diagrams</strong> holds the org&apos;s formations and task forces.
                                </p>
                            </Section>
                            <Section title="Your hulls and their visibility">
                                <p>
                                    Press <strong>Register a hull</strong> to add one you own from the catalogue. Its <strong>Visibility</strong> sets what the org sees and can book: Private (hidden, counted in totals only), Visible (listed, not bookable), Pledged (bookable with your approval) or Loanable (bookable, and can be lent out).
                                </p>
                                <p>
                                    Retiring a hull archives it as sold or destroyed and keeps its history. <strong>Retire several</strong> in My hangar retires a few at once, with one reason and the number of ships typed to confirm.
                                </p>
                            </Section>
                            <Section title="Loans">
                                <p>
                                    Lend a Loanable hull from its record: pick a borrower, a due date within 30 days and its condition as it left. The owner or fleet staff record the return, remind the borrower or extend the loan. When a loan is overdue the borrower is notified, and three days later so are fleet staff.
                                </p>
                                <p>
                                    A ship marked Lent out before v16 is a loan with no borrower recorded. Open its record and say who has it and when it is due.
                                </p>
                            </Section>
                            <Section title="Repairs and insurance claims">
                                <p>
                                    Report damage, or raise a repair, from a hull&apos;s record. Fleet staff take or assign the job, ask Logistics for parts and close it. A repair&apos;s cost goes to the treasury desk as a withdrawal from the account fleet staff named. A destroyed hull opens an insurance claim, settled by hand or when the org&apos;s claim timer runs out.
                                </p>
                            </Section>
                            <Section title="Diagrams and readiness">
                                <p>
                                    A diagram draws a formation or a task force on a grid: groups, and slots that each want a role and a size, filled by hulls. Read it as Formation, Chain of command or By berth. The chain of command and each berth are diagrams of their own.
                                </p>
                                <p>
                                    Fleet staff can make a diagram an operation&apos;s ORBAT and book every ship on it at once. Readiness shows fleet staff what can fly and, for an operation, which seats are still open.
                                </p>
                            </Section>
                        </div>
                    )}
                    {/* Quartermaster, Warehouse and Blueprints as v16 draws them (the store tabs, their acts by their own words). */}
                    {(quartermasterEnabled || warehouseEnabled || blueprintsEnabled) && (
                        <div data-help="logistics-pages" className="contents">
                            <Section title="Logistics">
                                <p>
                                    <strong>Logistics</strong> in the sidebar holds the org&apos;s stores. The <strong>Overview</strong> links to each store you can use, with your pending work there. <strong>Below level</strong> lists kit and commodities under the level kept at their place. <strong>Movements</strong> lists every issue, return, transfer and craft, newest first. <strong>Places</strong> holds the org&apos;s places.
                                </p>
                                <p>
                                    <strong>New era</strong> empties the stores after a game wipe. It can be undone once within seven days.
                                </p>
                            </Section>
                        </div>
                    )}
                    {quartermasterEnabled && (
                        <div data-help="quartermaster" className="contents">
                            <Section title="Quartermaster">
                                <p>
                                    Kit the org lends to its members, counted by item, place and condition. Its pages are <strong>Armoury</strong> (what each place holds, against the level kept there), <strong>Requests</strong> (for quartermasters), <strong>Catalogue</strong> (the org&apos;s own kit items beside the game&apos;s) and <strong>My record</strong> (the kit you hold and have held).
                                </p>
                                <ul className="list-disc pl-5 space-y-1">
                                    <li>To request kit, press <strong>Request</strong> on its armoury row, or <strong>Request kit</strong> on the Overview, and say how many and what for. While it waits, <strong>Withdraw</strong> on My record takes it back.</li>
                                    <li>Quartermasters decide each request on <strong>Requests</strong>: <strong>Issue</strong>, <strong>Decline</strong> with a reason the member reads, or <strong>Ask for reason</strong> when none was given. <strong>On issue</strong>, <strong>Overdue</strong> and <strong>History</strong> hold what is out, what is overdue and what has closed.</li>
                                    <li><strong>Issue kit</strong> in the header issues several items at once, with a due-back date, to one member or several. Name an operation and you can add everyone on its roster who has no kit yet in one press. If one is refused, the rest are not issued and you see how many were.</li>
                                    <li>Kit comes back with <strong>Record return</strong>, or several lines at once with <strong>Return selected</strong> on On issue. Kit that is lost or destroyed is <strong>written off</strong> and never returns to stock.</li>
                                    <li>An armoury row&apos;s menu counts or adjusts a line and sets the level kept at its place. <strong>Edit line</strong> moves a line to another place, changes its condition or renames a custom one. A change that would match another line of the same item, place and condition is refused: count the stock into that line and remove this one. Add and edit the org&apos;s own items on <strong>Catalogue</strong>.</li>
                                </ul>
                            </Section>
                        </div>
                    )}
                    {warehouseEnabled && (
                        <div data-help="warehouse" className="contents">
                            <Section title="Warehouse">
                                <p>
                                    Goods counted by quantity at a place, such as &quot;12,500 kg titanium ore at Hurston Hangar 4&quot;.
                                </p>
                                <ul className="list-disc pl-5 space-y-1">
                                    <li><strong>Catalogue:</strong> add a commodity with its name, category and unit. Import or export brings the catalogue in or out as a file.</li>
                                    <li><strong>Stock:</strong> what each place holds. A warehouse manager can Count or adjust a line with a reason, Transfer stock to another place, or Delete line (unused lines only).</li>
                                    <li><strong>Withdrawals:</strong> press <strong>Withdraw</strong> on a stock line to request an amount. A warehouse manager can Approve it, Approve partially, Decline it with a reason, or Approve and mark fulfilled at once. Approving sets the stock aside, and <strong>Mark fulfilled</strong> hands it over. <strong>Mine</strong> holds your own requests and <strong>History</strong> the closed ones.</li>
                                    <li><strong>Ledger:</strong> every change to a quantity, with who made it, why, and by how much. Nothing is edited: a mistake is put right with a new entry.</li>
                                </ul>
                            </Section>
                        </div>
                    )}
                    {blueprintsEnabled && (
                        <div data-help="blueprints" className="contents">
                            <Section title="Blueprints">
                                <p>
                                    Who in the org can craft what, and the crafts asked of them. <strong>Craftable</strong> lists what someone here can make, and press <strong>Request craft</strong> to request one. <strong>Requests</strong> holds your own requests and, for a crafter, the crafts they claimed and the open board. A request goes from Open to Claimed, Ready and Delivered. <strong>Registry</strong> lists the blueprints the org holds, and <strong>Register blueprint</strong> adds one.
                                </p>
                            </Section>
                        </div>
                    )}
                </Note>
                )}

                {/* 12. WIKI & SEARCH */}
                <Note k="wiki" title="Wiki, search and links">
                    {/* The Wiki as built (the two taps, [[, templates, drafts, paths, Tools, Cited by). */}
                    <div data-help="wiki" className="contents">
                    <Section title="Wiki pages">
                        <p>
                            Pages sit in a tree. A page can carry a <strong>clearance level</strong> and <strong>caveats</strong>: you read it only when you clear the level and hold every caveat. You never see a page you can&apos;t read, and a link to it shows without its title.
                        </p>
                        <p>
                            <strong>Templates:</strong> a new page starts as Plain, Reference, Doctrine, Onboarding or Lore. Pages from before v16 are Plain and look as they did.
                        </p>
                        <p>
                            <strong>Links:</strong> type <strong>[[</strong> in the editor to link a page, an operation, a member or another record. A link to a page nobody has written yet is red. The Wiki home lists the most linked ones under Needs attention.
                        </p>
                        <p>
                            <strong>Helpful</strong> and <strong>Out of date</strong> are at the foot of every page. Out of date notifies the page&apos;s editors, who can press Mark as checked. Marks are anonymous.
                        </p>
                        <p>
                            <strong>Drafts:</strong> save a draft of a page and come back to it. Your draft is there when you open the editor again. Your drafts are yours alone.
                        </p>
                        <p>
                            <strong>Onboarding paths:</strong> an Onboarding page lists the pages to read, in order. Tick each one done, or mark the whole path complete. Your ticks are yours alone. The page set as <strong>Start here</strong> shows on a new member&apos;s Home for their first 14 days.
                        </p>
                        <p>
                            <strong>Tools</strong> (for editors): the Wiki&apos;s Tools page exports the pages you can read and imports a file back.
                        </p>
                        <p>
                            <strong>Cited by:</strong> an Intelligence subject&apos;s file lists the wiki pages that link to it, newest first, and only the ones you can read.
                        </p>
                    </Section>
                    </div>
                    <Section title="Search">
                        <p>
                            The search in the header finds people, records and pages across the modules your org uses: members, operations, events, requests, wiki pages, Intelligence files and more. You only see results you are allowed to open.
                        </p>
                    </Section>
                    <Section title="External links">
                        <p>
                            Admins manage links to third-party tools (UEX Corp, SC Trade Tools, your Discord) in <strong>{placeOf('connections.links')}</strong>. Members open them from <strong>External links</strong> in the sidebar or the Dashboard widget.
                        </p>
                    </Section>
                </Note>

                {/* 13. NOTIFICATIONS & SOUNDS */}
                <Note k="notifications" title="Notifications and sounds">
                    <Section title="Volume Control">
                        <p>
                            <strong>Audio volume</strong> in your avatar menu sets the app&apos;s sounds: request alerts, assignments and radio clicks. Press <strong>Test audio</strong> beside it to hear it. Voices on the radio have their own volume: see Radio and comms. Emergency messages ring at full volume and can&apos;t be muted.
                        </p>
                    </Section>
                    <Section title="The sounds">
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>New request:</strong> a new request comes in.</li>
                            <li><strong>Assignment:</strong> you&apos;re added to a request, someone joins your request, or a request you&apos;re on changes status.</li>
                            <li><strong>Emergency message:</strong> takes over the screen and rings at full volume. Acknowledge it with the button or Esc. Silencing the tone doesn&apos;t acknowledge it.</li>
                            <li><strong>Radio:</strong> a mic click and a squelch when you talk.</li>
                            <li><strong>Sign-in:</strong> once, when you sign in.</li>
                        </ul>
                        <p className="text-xs text-mute mt-2">
                            Your org chooses these sounds in <strong>{placeOf('public.sounds')}</strong>. One left empty plays nothing.
                        </p>
                    </Section>
                    <Section title="Alerts on this device">
                        <p>
                            Turn alerts on in <strong>Settings › Alerts</strong> on each device, then tap <strong>Send test</strong>. On an iPhone or iPad they reach only the installed app. If alerts stop after a phone update, tap <strong>Set up again</strong>.
                        </p>
                    </Section>
                    <Section title="Notifications">
                        <p>
                            Choose it in <strong>Settings › Notifications</strong>, or from <strong>Notifications</strong> at the top of the bell. Every notice reaches the bell. Push is on or off for each kind: Work waiting on me, About me, and Operations and duty start on; Org business and Trade start off.
                        </p>
                        <p>
                            During <strong>Quiet hours</strong>, pushes wait until they end, and the bell still fills. Emergency messages ignore quiet hours and can&apos;t be turned off. Your org chooses a Discord channel for each kind. It can&apos;t turn anything on for you or see what you chose.
                        </p>
                    </Section>
                </Note>

                {/* Every member but a Client (by the Client role id). */}
                {!gateCtx.isClient && (
                    <Note k="week" title="The week">
                        <div data-help="week" className="contents">
                        <Section title="Your week">
                            <p>
                                <strong>The week</strong> (My week in your avatar menu) shows dated items from each module you can read: operations and events, watches and shifts, Government windows and votes, new eras, ship bookings and loans, Academy runs, interviews, onboarding reviews and contract milestones. Press a row to open it.
                            </p>
                            <p>
                                <strong>Mine</strong> is what involves you. <strong>My unit</strong> covers your unit and the units under it, if you can see the roster. <strong>Org</strong> shows everything you can read. Go back 4 weeks or ahead 8.
                            </p>
                            <p>
                                Times use the time zone in Me › Settings, or this device&apos;s if none is set.
                            </p>
                        </Section>
                        <Section title="Tags and missing data">
                            <p>
                                Days run Monday to Sunday. A hatched day is missing data. In Mine, <strong>Marked free</strong> shows the usual week from your profile.
                            </p>
                            <p>
                                Tags show each item&apos;s status. <strong>Reply</strong> or <strong>Vote</strong> needs your answer. <strong>Tight</strong> means two of your commitments overlap or are less than 30 minutes apart.
                            </p>
                            <p>
                                A module that couldn&apos;t load is listed with Try again. &ldquo;At least&rdquo; marks a count with more items than shown.
                            </p>
                            <p>
                                This page is read-only.
                            </p>
                        </Section>
                        </div>
                    </Note>
                )}

                {/* 14. ADMIN */}
                {canOpenConsole && (
                    <Note k="admin" title="Admin console">
                        <Section title="Finding your way">
                            <p>
                                The console has its own screen. <strong>Home</strong> lists open actions first, then a card for each area you manage. {/* The rail's areas as built (Broadcasts is the sidebar's now), never a list kept by hand. */}
                                {` The rail has ${CONSOLE_AREA_COUNT_WORDS} areas: ${CONSOLE_AREA_LIST}, with Analytics below them.`} You only see the pages you can open. Every page has its own address, so Back and links return to it.
                            </p>
                        </Section>
                        <Section title="Branding">
                            <p>
                                <strong>Branding</strong> sets how your org looks: Identity (the name, logo, banner, colour and links), Public page, Clients (your terms for clients), Sounds and Link preview. Nothing changes until you press <strong>Save</strong>. Each sound is an https link to an .mp3 file.
                            </p>
                        </Section>
                        <Section title="Discord">
                            <p>
                                Members sign in with Discord. In <strong>{placeOf('connections.discord')}</strong>, choose where each kind of notice is posted, map your Discord roles, and press <strong>Turn on</strong> under Commands and voice. Someone with the Admin role adds the bot&apos;s keys first, on the same page.
                            </p>
                            <ul className="list-disc pl-5 space-y-1">
                                <li><strong>Role mapping:</strong> each Discord role maps to a rank and, if you can hand them out, a permission set. When a member&apos;s rank or permission set changes in the app, their Discord roles change to match.</li>
                            </ul>
                        </Section>
                        <Section title="Emergency messages">
                            <p>
                                <strong>Issue EAM</strong> in the header opens the composer: up to 140 characters, typed or started from a template. It shows who the message will reach before you send it. It goes full screen for everyone who gets emergency messages, with a push to any device they&apos;ve set up. When a Discord emergency channel is set, it posts there too. A second message within 10 minutes updates the first instead of ringing again. <strong>Org › Broadcasts</strong> shows the last one with its delivery, opens a live one on its own page, and keeps each one for 90 days.
                            </p>
                            <p>
                                <strong>Just my wing</strong> sends a message only to your unit and every unit under it. On a voice net, your radio lowers every net, reads the message out once and shows it with Acknowledge. On Android and desktop the notification has an Acknowledge button too. Hearing the message doesn&apos;t count as acknowledging it.
                            </p>
                        </Section>
                        <Section title="AI">
                            <p>
                                In <strong>{placeOf('connections.ai')}</strong>, turn <strong>AI features</strong> on or off and choose the <strong>Model</strong>. Each change takes effect at once. Someone with the Admin role adds the AI key on the same page.
                            </p>
                        </Section>
                        <Section title="Data, feeds and keys">
                            <p>
                                <strong>{placeOf('platform.data')}</strong>: a full copy is taken in your own Supabase project, and the Wiki&apos;s export and import are on the Wiki&apos;s own Tools page. <strong>Org import</strong> moves an org from myrsi.org into a new server. Before old records are deleted, you see how many and type the number to confirm. <strong>Health check</strong> on the console&apos;s Home checks the org&apos;s records.
                            </p>
                            <p>
                                <strong>Feeds and keys:</strong> Intelligence&apos;s partner feeds, the keys partners use to read yours, and the most your org shares out. A subject file&apos;s record tools (tags, affiliation, delete) are for Intelligence managers.
                            </p>
                        </Section>
                        <Section title="Credentials">
                            <p>
                                <strong>{placeOf('structure.credentials')}</strong> holds Certifications, Commendations and Specialisations. <strong>Import or export</strong> brings a catalogue in or out as a file, one file per kind. An import shows what it will add and change before you confirm. Use it to copy a catalogue to another org or keep a backup.
                            </p>
                        </Section>
                    </Note>
                )}
        </>
    );
}

export default function HowItWorks({ note }: { note: HowItWorksNote }) {
    return (
        <NoteContext value={note}>
            <NoteBodies />
        </NoteContext>
    );
}
