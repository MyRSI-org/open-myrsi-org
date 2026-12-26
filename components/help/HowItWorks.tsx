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
                            <li>Click <strong>Send a test</strong>. It should arrive within seconds.</li>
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
                            Your Dashboard shows what needs you, who is on duty now, the org&apos;s notices and your own widgets. It updates as things change, so you never need to refresh. Press <strong>Edit layout</strong> to choose and arrange your widgets. A live emergency message shows above every page.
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
                            Whoever runs the org&apos;s notices posts them from <strong>Org › Broadcasts</strong> with <strong>New notice</strong>. A notice can show on members&apos; Dashboard, on clients&apos; Home or on the sign-in page. Broadcasts lists the notices up now, with Edit and Take down, and the ones that came down, with Post again and Delete. Post them sparingly so members keep reading them.
                        </p>
                    </Section>
                    <Section title="Needs you">
                        <p>
                            <strong>Needs you</strong> on your Dashboard shows what is waiting on you, most urgent first. When there is more, press <strong>more on Needs you</strong> to see the whole list. The bell holds the same work. Treat it as your to-do list.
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
                                <li><strong>Availability:</strong> press <strong>Go on duty</strong> at the top of the page and say what you can do. A shift lasts three hours. Press <strong>Top up</strong> for more time, or <strong>Go off</strong> when you&apos;re done. If you stop using the app for a while you stay on duty, but dispatch sees you as quiet.</li>
                                <li><strong>Elements:</strong> Availability, plus crews. On duty, press <strong>Form a crew</strong> and give it a callsign, or join a crew. Dispatch tasks the crew as one. Your crew shows on <strong>Personnel</strong>, where you can leave it. Its lead can stand it down.</li>
                                <li><strong>Watches:</strong> Elements, plus a weekly rota. The <strong>Cover</strong> tab on Personnel shows the week. Press <strong>Take</strong> on a watch nobody holds, or drop one of yours. You can go on duty from 30 minutes before your watch starts. If you set yourself away, the watches you hold in that time open for others. Anyone who can dispatch keeps the rota in the <strong>Rota</strong> tab.</li>
                            </ul>
                        </Section>
                    </div>
                    <Section title="Triage">
                        <p>
                            A new request shows <strong>Needs triage</strong>. Open it and press <strong>Triage</strong> to set its <strong>Urgency</strong>. Then choose <strong>Triage to board</strong> to leave it for anyone to pick up, <strong>Assign lead</strong> to give it to the member you pick under <strong>Immediate assignment</strong>, or <strong>Refuse</strong> to turn it away. Only members on a live shift can be picked.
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
                            <strong>Complete</strong> (R) opens <strong>Complete the request</strong>. Fill in the <strong>Outcome</strong> (Completed, Failed, Failed · game error or Stand down (aborted)), the <strong>UEC earned</strong>, the <strong>Medigel (L)</strong> used and the <strong>After-action report</strong>. On a Client&apos;s request, <strong>Client conduct</strong> nudges their reputation with this org. <strong>File an intelligence report</strong> is offered when the job failed or was aborted, or the client&apos;s conduct was poor.
                        </p>
                    </Section>
                </Note>

                {/* 5. OPERATIONS CENTER */}
                <Note k="operations" title="Operations">
                    <Section title="When to use it">
                        <p>
                            Use an operation for anything planned with several people: patrols, mining, joint exercises, training, org battles. A request is for a client who needs help now.
                        </p>
                    </Section>
                    <Section title="The board">
                        <p>
                            Operations opens on the board, beside <strong>Events</strong>. Show it as a <strong>List</strong>, in <strong>Lanes</strong> (Live now, Tonight, This week, Later, Still planning, Recently closed) or on the <strong>Calendar</strong> by month, week or day.
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Answer on the board:</strong> <strong>I&apos;m in</strong> puts you on the roster. <strong>Maybe</strong> and <strong>Can&apos;t</strong> are answers only. You don&apos;t need a seat. To take one, open Admin &amp; Logistics.</li>
                            <li><strong>The side panel:</strong> seats still to fill and each repeating series. On the calendar it starts with <strong>You owe an answer</strong>: the operations still waiting on your answer, with <strong>I&apos;m in</strong> and <strong>Pass</strong>. Then your month: how many you flew and how many are coming up.</li>
                            <li><strong>Repeats:</strong> set them on the create page&apos;s When step: every week, 2 weeks or 4 weeks, a set number of times. A series is one row on the board. To edit, choose <strong>This one</strong> or <strong>The series</strong> from the switch above the order.</li>
                        </ul>
                    </Section>
                    <Section title="Status">
                        <p>An operation has four states. Its owner, or anyone who manages operations, moves it on from its header:</p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Planning:</strong> a draft. Members not on its roster can&apos;t see it yet. Press <strong>Publish</strong> to schedule it.</li>
                            <li><strong>Scheduled:</strong> on the board for everyone it is open to. Members can answer.</li>
                            <li><strong>Active:</strong> after <strong>Go live</strong>. The <strong>Live</strong> tab opens and the mission clock runs.</li>
                            <li><strong>Concluded:</strong> after <strong>Close</strong>. The <strong>Debrief</strong> tab opens. <strong>Reopen</strong> brings it back.</li>
                        </ul>
                    </Section>
                    <Section title="The operation">
                        <p>
                            Each operation is an order in tabs: <strong>Situation</strong>, <strong>Mission</strong>, <strong>Execution</strong>, <strong>Admin &amp; Logistics</strong> and <strong>Command &amp; Signal</strong>. <strong>Live</strong> is added while it runs, and <strong>Debrief</strong> once it closes. Admin &amp; Logistics holds the roster, the seats and what the operation needs.
                        </p>
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>Ledger:</strong> optional aUEC tracking. Only people who manage the operation record its take and costs, so members can&apos;t credit themselves.</li>
                            <li><strong>More:</strong> <strong>Add to calendar</strong> saves it to your own calendar. The people who run it can also <strong>Make this repeat</strong> or <strong>Stop the series</strong>.</li>
                        </ul>
                    </Section>
                    {/* The four splits, the org's seat roles and the hull allowance, what a settlement keeps. */}
                    <div data-help="operations-split" className="contents">
                        <Section title="Splitting the take">
                            <p>Ledger &amp; payout in the debrief shows each person&apos;s share and how it was worked out. Pick one of four splits there, or when you create the operation:</p>
                            <ul className="list-disc pl-5 space-y-1">
                                <li><strong>Even:</strong> everyone on the roster gets the same share.</li>
                                <li><strong>By time:</strong> each share follows how long the person was on the roster while it ran. Time when a reopened operation stood closed never counts.</li>
                                <li><strong>By role weight:</strong> shares follow the weight your org sets for each seat role. Time doesn&apos;t count. A member&apos;s role is the seat they held longest while it ran. A role not on the list, and someone who never took a seat, weigh ×1.</li>
                                <li><strong>Custom:</strong> you set every share, and they must add up to 100%.</li>
                            </ul>
                            <p>
                                An admin sets the seat roles and the <strong>hull allowance</strong> under Operations in <strong>{placeOf('modules')}</strong>. With an allowance on, ship owners get that percentage for each hull the operation&apos;s elements held at the close, off the top before the split. All the hulls together never take more than half the pool, and Custom never takes it.
                            </p>
                            <p>
                                Seat roles can&apos;t change once an operation has closed. Reopen it to change one. The weights can change until the treasury settles it. Settling keeps the weights and hulls it used with the operation, so the debrief keeps showing what was paid.
                            </p>
                        </Section>
                    </div>
                    <Section title="Administer and templates">
                        <p>
                            The people who run an operation open <strong>Administer</strong> from the gear in its header. There they set who can see it, its deputies, allied orgs and the Discord post, and can <strong>Save as a template</strong>. A new operation can <strong>Start from a template</strong> on the create page, or from its card in Still planning.
                        </p>
                    </Section>
                    <Section title="Discord">
                        <p>
                            Choose <strong>Tell Discord</strong> on the create page, or change the <strong>Discord post</strong> later in Administer. A draft posts nothing. The post goes out when you publish.
                        </p>
                    </Section>
                    <Section title="Classified operations">
                        <p>
                            In Administer, <strong>Who can see it</strong> can ask for a code, a clearance and markers. With a code, someone off the roster sees only when it runs until they enter the code. Without the clearance or the markers, they don&apos;t see it at all.
                        </p>
                    </Section>
                    <Section title="Debrief">
                        <p>
                            Once an operation closes, its <strong>Debrief</strong> tab holds what happened, taken from the operation&apos;s log, plus the lessons, award nominations and Ledger &amp; payout. It stays open for your org&apos;s debrief window, then locks. The window is 14 days unless an admin changes it under Operations in <strong>{placeOf('modules')}</strong>.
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
                            <li><strong>Your nets:</strong> listen to up to four nets at once. Press <strong>Talk here</strong> on the one you want to speak on. <strong>Add a net to listen to</strong> adds another, and <strong>Stop listening</strong> drops one.</li>
                            <li><strong>Answer another net:</strong> hold your key and press the net&apos;s number to talk on it without leaving your main net, or press <strong>Hold to answer</strong>.</li>
                            <li><strong>Push-to-talk settings:</strong> choose your <strong>Push-to-talk key</strong> and <strong>Hold or latch</strong>. Under <strong>Device push-to-talk</strong>, pair a button on a headset or controller.</li>
                        </ul>
                    </Section>
                    {/* The Comms page, and the board a comms manager without Dispatch has on it. */}
                    <Section title="The Comms page">
                        <p>
                            <strong>Comms</strong> in the sidebar is where the org&apos;s nets are set up: each one&apos;s name, what it&apos;s for, what carries it and who can join. If you manage comms but can&apos;t dispatch, the board beside them shows who is on which net right now. Pick someone up and press <strong>Move here</strong> on another net. A net&apos;s menu has <strong>All stations…</strong>, <strong>Move everyone here to…</strong> and <strong>Get their attention</strong>. Anyone who can dispatch has the same board on <strong>Dispatch</strong>.
                        </p>
                    </Section>
                    <Section title="Nets">
                        <ul className="list-disc pl-5 space-y-1">
                            <li><strong>The org&apos;s nets:</strong> set up on Comms, each open to the people it names.</li>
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
                    <Section title="Subjects and their standing">
                        <p>
                            Intelligence keeps one file for each person (by RSI handle) or organisation your org deals with. The <strong>Index</strong> lists them. Each file has one <strong>standing</strong>: <strong>Hostile</strong>, <strong>Caution</strong>, <strong>Watch</strong>, <strong>Unknown</strong>, <strong>Clear</strong> or <strong>Trusted</strong>, with a confidence from unconfirmed to confirmed.
                        </p>
                        <p>
                            The standing comes from accepted records and open advisories, and it fades when nothing new is filed. A verifier can override it, with a reason. A subject&apos;s file holds its standing, its records, its advisories and bulletins, and the open tasks about it. You see only what your clearance and caveats allow.
                        </p>
                        <p>
                            An Intelligence manager can generate an AI read of a file: a short summary of its records. You see it only when you can read everything it drew on, and it never sets the standing.
                        </p>
                    </Section>
                    <Section title="Records and review">
                        <p>
                            File a <strong>report</strong>, or log a sighting as an <strong>encounter</strong>. A new record is unverified. Until a verifier accepts it, only you and the verifiers cleared for it can read it, and it doesn&apos;t change the standing.
                        </p>
                        <p>
                            Verifiers work new records on the <strong>Review queue</strong>. They accept a record, reject it with a reason, or ask you a question first. When they accept it, they set its classification, which can be higher or lower than the one you suggested.
                        </p>
                    </Section>
                    <Section title="Advisories">
                        <p>
                            An <strong>advisory</strong> tells your org how to treat a subject. It has a severity (<strong>Extreme</strong>, <strong>High</strong>, <strong>Caution</strong> or <strong>Notice</strong>), an instruction, a reason and a review date. Advisories show on the subject&apos;s file, and every open one is listed under <strong>Advisories</strong>.
                        </p>
                        <p>
                            When a review comes due, keep it, amend it or rescind it. A rescinded advisory stays on the file as history.
                        </p>
                    </Section>
                    <Section title="Bulletins">
                        <p>
                            A <strong>bulletin</strong> is a short warning on the Bulletins page: <strong>Hostile</strong>, <strong>Caution</strong> or <strong>Watch</strong>, with a location and a window from 15 minutes to seven days. Its author or a verifier can renew it or end it early. When its window ends it is filed, never deleted.
                        </p>
                        <p className="text-xs text-mute">
                            A bulletin shared with allies reaches partner orgs, unless one of its markers blocks sharing.
                        </p>
                    </Section>
                    <Section title="Collection and the watch board">
                        <p>
                            Verifiers post <strong>tasks</strong> on <strong>Collection</strong> asking for intel on a subject, and anyone who files intel can take one. Press <strong>Watch</strong> on a subject to follow it on your <strong>Watch board</strong>.
                        </p>
                    </Section>
                    <Section title="Partner feeds">
                        <p>
                            Allied orgs can share records with you. <strong>Sources</strong> lists each one and how far your Intelligence managers trust it. Records from a blocked source reach nobody.
                        </p>
                    </Section>
                    <Section title="Clearance and markers">
                        <p>
                            Protected content can ask for a <strong>clearance level</strong> and named <strong>markers</strong>. You read it only when your clearance is high enough and you hold every marker on it.
                        </p>
                        <p>
                            Your org names its own levels and markers in <strong>{placeOf('structure.classification')}</strong>. A marker set to <strong>Blocks sharing</strong> keeps its content out of what your org shares with allies.
                        </p>
                        <p className="text-xs text-mute">
                            To ask for a higher clearance where your org uses People Ops, open <strong>My record</strong> from your avatar menu and choose <strong>Request clearance</strong>. People Ops decides it.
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
                                    <strong>People Ops</strong> is in the sidebar. <strong>Needs you</strong> lists what is waiting on you, oldest first. <strong>Recruitment</strong> is the board of applicants, moved through the org&apos;s own stages, with their interviews. <strong>Casework</strong> holds vetting, conduct and transfers. <strong>Onboarding</strong> takes new members through probation. <strong>Openings</strong> lists the seats the org wants filled. <strong>Manage</strong> is the roster and the client list, filtered to Members, Clients, Onboarding or No unit. You see only the pages you can use.
                                </p>
                            </Section>
                            <Section title="Openings and applying">
                                <p>
                                    Choose an opening in <strong>Openings</strong> and apply with a short statement. If your org asks for a sponsor, name the member under <strong>Referred by</strong>. They see the ask under Needs you and press <strong>Accept</strong> or <strong>Decline</strong>. A client applies to join the same way: through an opening advertised outside the org, or the general application where the org has one. Recruitment moves an application through the org&apos;s stages to a decision. A declined applicant is told when they can apply again.
                                </p>
                            </Section>
                            <Section title="Your requests: transfers and clearance">
                                <p>
                                    Open <strong>My record</strong> from your avatar menu and choose <strong>Request a transfer</strong> or <strong>Request clearance</strong>. The <strong>Requests</strong> tab opens with a short form beside your list: pick the unit or the level, and say why.
                                </p>
                                <p>
                                    A transfer goes to your unit lead first, then to the lead of the unit you asked for, then to People Ops. Each lead answers from Needs you: <strong>Endorse transfer</strong>, with a comment from your own unit&apos;s lead, or <strong>Decline</strong> with a reason. People Ops decides a clearance request.
                                </p>
                                <p>
                                    Requests lists everything you have asked for, open or closed in the last year. You can <strong>Withdraw</strong> an application or a transfer at any stage, and a clearance request until it is decided.
                                </p>
                            </Section>
                            <Section title="Cases and conduct">
                                <p>
                                    On Casework, press <strong>Open a case</strong> and choose the kind first: a conduct matter or vetting, and for People Ops managers a transfer. A caseworker moves a vetting case through References out, Panel and Sign-off, and a conduct case on to Statement taken. Each move goes on the case&apos;s log with their name.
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
                                    <strong>Academy</strong> is in the sidebar. <strong>Learning</strong> shows the courses you are taking, where you left off and what is coming up. The <strong>Catalogue</strong> lists every published course. Instructors also see <strong>Instruction</strong> (what is waiting on them), <strong>Courses</strong> and <strong>Runs</strong>. Learning Managers see <strong>Sign-off</strong> and <strong>Records</strong>. You see only the pages you can use.
                                </p>
                            </Section>
                            <Section title="Taking a course">
                                <p>
                                    Open a course from the Catalogue to see what it teaches, how long it takes and what it asks of you. Join an intake, start a self-paced course straight away, or press <strong>Ask to join</strong> where the course asks for it, and an instructor decides.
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
                                When voting opens, everyone who can vote finds it in the bell under <strong>Needs you</strong>. It stays there until they vote or the vote ends. Bills work the same way for the seats that vote on them, and motions for the members who may vote.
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
                                    A People Ops caseworker sends a conduct case from its case file with <strong>Refer to the court</strong>. A member who disagrees with an upheld finding has 14 days from the decision to <strong>Dispute</strong> it, from the case file or from the Conduct card on their record.
                                </p>
                                <p>
                                    On Cases, <strong>Refer a case</strong> brings a dispute with another member. From a seat with a power, it can also bring a challenge to an order or an election, or to a seat, where the court hears removal from office. Only conduct in the game goes to the court: anything outside it goes to a People Ops officer. A member faces one open case at a time.
                                </p>
                            </Section>
                            <Section title="The bench">
                                <p>
                                    Judges are drawn at random from the members who hold a seat that can judge. Anyone with a part in the case, anyone away and anyone with a conflict is left out. The case shows how many could sit, never who. If too few can sit, the case is not opened.
                                </p>
                            </Section>
                            <Section title="Hearings">
                                <p>
                                    Each side speaks in turn: the case, the member&apos;s answer, a member they call, and in a Court the reply and the judge&apos;s questions. A turn is due in 72 hours. A late turn never moves on by itself: a judge can proceed past it, with a reason. A statement can be changed for 15 minutes.
                                </p>
                                <p>
                                    The member decides who else can watch. A closed hearing, and its judgment, can be read only by those in it. Whoever brought the case can withdraw it, with a reason. A case with no judgment after 30 days lapses.
                                </p>
                            </Section>
                            <Section title="Judgments">
                                <p>
                                    The bench finds the case Not proven, Proven, or Proven with no sanction, and gives its reasons. A Tribunal&apos;s judges sign the same text, and a judge can dissent. Judgments are published, with their reasons, to every member who can open Government, and never outside the org.
                                </p>
                            </Section>
                            <Section title="What the app does, and what goes to a desk">
                                <p>
                                    Some outcomes happen at once: the conduct entry on the member&apos;s record, a fine on the treasury desk while Finances is on, kit or marketplace listings suspended for up to 90 days, and a title with no powers taken away.
                                </p>
                                <p>
                                    Everything else is a recommendation to the desk that owns it, listed in its <strong>Needs you</strong>: a seat with powers, revoking an order, voiding an election, a demotion, a transfer and removal from the org. That desk carries it out or refuses it with a reason. Removal is never automatic: it waits in <strong>{placeOf('people.bans')}</strong> as Removal recommended.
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
                                    <strong>Alliances</strong> is in the sidebar for the roles your org lets open it. <strong>Partners</strong> lists the orgs you are paired with. <strong>Partner operations</strong> holds the operations they ask you to. <strong>Our card</strong> is what they see of you.
                                </p>
                            </Section>
                            <Section title="Pairing">
                                <p>
                                    A partner is an org on its own server. Both of you press <strong>Pair with an org</strong>, make a <strong>code</strong> and send it to the other, who enters it with the address of your server. A code works for 15 minutes. When both have added each other, one of you presses <strong>Connect</strong>. Either can end the partnership alone. Pairing, sharing and ending need <strong>signing for the org</strong>.
                                </p>
                            </Section>
                            <Section title="What we share">
                                <p>
                                    Each partner has its own switches: reports, advisories, bulletins, joint operations, the roster and the fleet summary. Nothing is sent while a switch is off. A <strong>highest level</strong> caps what goes out and what comes in. Reports about your own members and clients never leave, and a bulletin goes only when it is marked for allies.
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
                                    <strong>Marketplace</strong> is in the sidebar. <strong>Listings</strong> shows what is for sale and wanted: from your org and its members. <strong>My contracts</strong> holds your offers and the trades under way, and your <strong>Trading record</strong> shows your record, your listings and your reports. A member who sells for the org has <strong>Org trades</strong> while the org trades as itself. Moderators have <strong>Reports</strong>.
                                </p>
                            </Section>
                            <Section title="Listing something">
                                <p>
                                    <strong>List something</strong> puts up a listing in your name: an item or a service, for sale or wanted, with a price and a place. Every listing shows what backs it: the org&apos;s stock, its armoury, a build, or only the seller&apos;s word. Only the org can list its stock, its armoury and its builds.
                                </p>
                            </Section>
                            <Section title="Offers and contracts">
                                <p>
                                    Open a listing to <strong>Make an offer</strong> or <strong>Ask a question</strong>. An offer can split the trade into stages, and accepting it sets aside what it claims. The seller delivers each stage and the buyer confirms what arrived. The contract keeps the stages, the conversation and who did what.
                                </p>
                                <p>
                                    Ending one early needs a reason, and you see what ending it would undo before you confirm. Once a contract is complete, each side rates the other once.
                                </p>
                            </Section>
                            <Section title="Trading as the org">
                                <p>
                                    The org trades as itself once org selling is switched on in <strong>{placeOf('modules')}</strong>. That needs Finances and a default account. The org&apos;s sales show in the treasury as money expected, stage by stage. <strong>Org trades</strong> lists the org&apos;s listings, the offers waiting on it (oldest first) and its contracts under way. To buy for the org, or sell into someone&apos;s Wanted listing, choose the org under <strong>Who is offering</strong> in Make an offer.
                                </p>
                            </Section>
                            <Section title="Reports">
                                <p>
                                    Report a listing, or a contract you are part of. It goes to your org&apos;s <strong>Reports</strong> desk, which decides it and says why. You see the outcome on your Trading record.
                                </p>
                            </Section>
                        </div>}
                        {/* Finances as built (the pages, who sees the money, the desk, settling, statements and the drift check). */}
                        {financesEnabled && <div data-help="finances" className="contents">
                            <Section title="Where to find it">
                                <p>
                                    <strong>Finances</strong> is in the sidebar. <strong>My money</strong> is yours: what the org owes you and what you have asked for. <strong>Treasury</strong> and <strong>Ledger</strong> are for whoever may read the org&apos;s money, <strong>The desk</strong> for the officers who confirm it, and <strong>Accounts &amp; rules</strong> for the people who set it up.
                                </p>
                            </Section>
                            <Section title="Your money">
                                <p>
                                    Once you have sent aUEC to the org&apos;s in-game alt, press <strong>Record a deposit</strong>. It gives you a reference to put on your transfer. To be paid, press <strong>Request a withdrawal</strong> and give a reason. Both wait on the desk, and your balance changes only once an officer confirms the entry. Until one decides, you can press <strong>Withdraw</strong> beside it on My money to take it back.
                                </p>
                            </Section>
                            <Section title="Who sees the money">
                                <p>Three settings, chosen under <strong>Accounts &amp; rules</strong>:</p>
                                <ul className="list-disc pl-5 space-y-1">
                                    <li><strong>Open books:</strong> every member reads the whole ledger, including who was paid what. Your org starts here.</li>
                                    <li><strong>Summary only:</strong> members see the totals, the categories and their own entries on My money, with a count of the entries withheld. They never see other people&apos;s amounts, and the Treasury and the Ledger stay closed to them.</li>
                                    <li><strong>Officers only:</strong> members see only their own money on My money, and can still record deposits.</li>
                                </ul>
                                <p>
                                    Anyone whose permissions let them read the ledger still reads it under all three. An operation&apos;s debrief shows its split to whoever can open the operation, under all three.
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
                                    An operation with money comes to Ready to settle when it closes. Settle it on one sheet: the take comes in, the costs go out, and each payout waits on the desk until an officer pays it.
                                </p>
                            </Section>
                            <Section title="Statements and balances">
                                <p>
                                    A treasurer files a <strong>statement</strong> for each in-game alt on the Treasury: type what the alt holds and the ledger is checked against it. If they agree, the statement is all that is written. If they don&apos;t, give a reason: it writes one signed correction for exactly the difference, for the other treasurers to review. That correction is never reversed; the next statement corrects it.
                                </p>
                                <p>
                                    A difference can&apos;t be filed while anything for that alt waits on the desk. An alt&apos;s first statement can&apos;t tell what happened before it.
                                </p>
                                <p>
                                    Every account&apos;s balance is checked against its entries each day. The line under the accounts shows no drift only when every account has been checked and agrees. If one is off, the treasurers are told, and someone with the Admin role puts it right under Data &amp; maintenance. Nothing on the Treasury changes it.
                                </p>
                            </Section>
                            <Section title="The Ledger">
                                <p>
                                    Every entry stays. Reversing one writes its opposite beside it, and both are kept. An adjustment, such as an opening balance, takes effect at once and carries a signed line naming who made it. Search by reference, memo or member, and <strong>Export this view</strong> as a file.
                                </p>
                            </Section>
                        </div>}
                        <Section title="Your org's rating">
                            <p>
                                Clients rate a request when it is done. Your public page can show the average as <strong>Client standing</strong>, and up to six of their written comments under <strong>What clients say</strong>, chosen in <strong>{placeOf('public.page')}</strong>. Client names are never shown.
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
                            <Section title="Your hulls and the claim level">
                                <p>
                                    Press <strong>Register a hull</strong> to add one you own from the catalogue. A hull&apos;s claim level is what the org may do with it: Private (yours alone, counted but never named), Visible, Pledge (the org may plan on it) or Loan out (the org may lend it).
                                </p>
                                <p>
                                    Retiring a hull archives it as sold or destroyed and keeps its history. <strong>Retire several</strong> in My hangar retires a few at once, with one reason and the number of ships typed to confirm.
                                </p>
                            </Section>
                            <Section title="Loans">
                                <p>
                                    Lend a hull at Loan out from its record: pick a borrower, a due date within 30 days and its condition as it left. The owner or fleet staff record the return, nudge the borrower or extend the loan. When a loan is overdue the borrower is told, and three days later fleet staff are too.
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
                                    <strong>Logistics</strong> in the sidebar holds the org&apos;s stores. The <strong>Overview</strong> links to each store you can use, with what is waiting on you there. <strong>Below level</strong> lists kit and commodities under the level kept at their place. <strong>Movements</strong> lists every issue, return, transfer and craft, newest first. <strong>Places</strong> holds the org&apos;s places.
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
                                    <li>To ask for kit, press <strong>Ask</strong> on its armoury row, or <strong>Ask for kit</strong> on the Overview, and say how many and what for. While it waits, <strong>Withdraw</strong> on My record takes it back.</li>
                                    <li>Quartermasters decide each ask on <strong>Requests</strong>: <strong>Issue</strong>, <strong>Decline</strong> with a reason the member reads, or <strong>Ask why</strong> when no reason was given. <strong>On issue</strong>, <strong>Chasing</strong> and <strong>History</strong> hold what is out, what is overdue and what has closed.</li>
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
                                    <li><strong>Withdrawals:</strong> press <strong>Withdraw</strong> on a stock line to ask for some. A warehouse manager can Approve it, Approve part of it, Decline it with a reason, or Approve and mark fulfilled at once. Approving sets the stock aside, and <strong>Mark fulfilled</strong> hands it over. <strong>Mine</strong> holds your own asks and <strong>History</strong> the closed ones.</li>
                                    <li><strong>Ledger:</strong> every change to a quantity, with who made it, why, and by how much. Nothing is edited: a mistake is put right with a new entry.</li>
                                </ul>
                            </Section>
                        </div>
                    )}
                    {blueprintsEnabled && (
                        <div data-help="blueprints" className="contents">
                            <Section title="Blueprints">
                                <p>
                                    Who in the org can craft what, and the crafts asked of them. <strong>Craftable</strong> lists what someone here can make, and press <strong>Request a craft</strong> to ask for one. <strong>Requests</strong> holds your own asks and, for a crafter, their bench and the open board. A request goes from Open to Claimed, Ready and Delivered. <strong>Registry</strong> lists the blueprints the org holds, and <strong>Register a blueprint</strong> adds one.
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
                            <strong>Links:</strong> type <strong>[[</strong> in the editor to link a page, an operation, a member or another record. A link to a page nobody has written yet is red. The Wiki home lists the most wanted ones under Needs a person.
                        </p>
                        <p>
                            <strong>This helped</strong> and <strong>Out of date</strong> sit at the foot of every page. When you press Out of date, the page&apos;s editors are told, and one of them can press Mark as checked. Nobody sees who marked a page.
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
                    <Section title="External tools">
                        <p>
                            Admins keep a list of links to outside tools (for example UEX Corp, SC Trade Tools or your Discord) in <strong>{placeOf('connections.links')}</strong>. Members find them under <strong>External tools</strong> in the sidebar, and can add the We also use widget to Home. Members can&apos;t add their own links.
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
                            Turn alerts on in <strong>Settings › Alerts</strong> on each device, then tap <strong>Send a test</strong>. On an iPhone or iPad they reach only the installed app. If alerts stop after a phone update, tap <strong>Set up again</strong>.
                        </p>
                    </Section>
                    <Section title="What reaches me">
                        <p>
                            Choose it in <strong>Settings › What reaches me</strong>, or from <strong>What reaches me</strong> at the top of the bell. Every notice reaches the bell. Push is on or off for each kind: Work waiting on me, About me, and Operations and duty start on; Org business and Trade start off.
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
                                <strong>The week</strong> (My week in your avatar menu) shows what is dated in each module you can read: operations and events, watches and your shift, Government&apos;s windows and votes, new eras, ship bookings and loans, Academy runs, interviews, onboarding reviews and contract milestones. Press a row to open it where it lives. A row whose page you can&apos;t open shows as text.
                            </p>
                            <p>
                                <strong>Mine</strong> is what involves you, and the page always opens on it. <strong>My unit</strong>, when you have a unit and can see the roster, shows the operations, events and watches of your unit and the units under it. <strong>The org</strong> shows everything you may read across the org. Step back four weeks or ahead eight.
                            </p>
                            <p>
                                Times are in your own time zone, set in Me › Settings. If you haven&apos;t set one, they use this device&apos;s, and the header says which.
                            </p>
                        </Section>
                        <Section title="Reading it">
                            <p>
                                The strip runs Monday to Sunday. A day takes the colour of its first row&apos;s module, and is hatched when part of the week couldn&apos;t be read. Pick a day with a tap or the arrow keys. In Mine, <strong>You said free</strong> under it shows the usual week you set on your profile.
                            </p>
                            <p>
                                A row&apos;s tag is its module&apos;s own word. It reads <strong>Answer</strong> or <strong>Vote</strong> while something waits on you, or <strong>Tight</strong> when two of your own commitments overlap or are less than 30 minutes apart.
                            </p>
                            <p>
                                When a module couldn&apos;t be read, its name shows with Try again for it alone. No day shows as empty while part of the week is missing. A count that starts &quot;At least&quot; means there are more than shown.
                            </p>
                            <p>
                                You can&apos;t change anything here. To answer, vote, book or take a watch, open the row.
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
                                The console has its own screen. <strong>Home</strong> lists what needs a person first, then a card for each area you hold. {/* The rail's areas as built (Broadcasts is the sidebar's now), never a list kept by hand. */}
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
                                <strong>Issue EAM</strong> in the header opens the composer: up to 140 characters, typed or started from a template. It shows who the message will reach before you send it. It goes full screen for everyone who gets emergency messages, with a push to any device they&apos;ve set up. When a Discord emergency channel is set, it posts there too. A second message within 10 minutes updates the first instead of ringing again. <strong>Org › Broadcasts</strong> shows the last one and how far it got, opens a live one by itself, and keeps each one for 90 days, with who didn&apos;t get it.
                            </p>
                            <p>
                                <strong>Just my wing</strong> sends a message only to your unit and every unit under it. On a voice net, your radio lowers every net, reads the message out once and shows it with Acknowledge. On Android and desktop the notification has an Acknowledge button too. Hearing it doesn&apos;t acknowledge it.
                            </p>
                        </Section>
                        <Section title="AI">
                            <p>
                                In <strong>{placeOf('connections.ai')}</strong>, turn <strong>AI features</strong> on or off and choose the <strong>Model</strong>. Each change takes effect at once. Someone with the Admin role adds the AI key on the same page.
                            </p>
                        </Section>
                        <Section title="Data, feeds and keys">
                            <p>
                                <strong>{placeOf('platform.data')}</strong>: a full copy is taken in your own Supabase project, and the Wiki&apos;s export and import are on the Wiki&apos;s own Tools page. Before old records are deleted, you see how many and type the number to confirm. <strong>Health check</strong> on the console&apos;s Home checks the org&apos;s records.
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
