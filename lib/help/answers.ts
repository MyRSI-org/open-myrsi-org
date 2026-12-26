// The 41 answers' words, joined to their ids (lib/help/answerIds.ts). Browser and server can both hold it: it imports only the
// import-free id list. A plain typed array, never a deep `as const` (critic 11: it would weigh on the checker).
// tests/helpRegistry.test.ts holds the two lists equal, each link to a view the app knows, each permission to the catalogue and
// each stamp to a release line.

import { HELP_ANSWER_ENTRIES, type HelpAnswerEntry } from './answerIds.js';

/** Where an answer's button goes: a view key, an address (`?view=…`) or `radio` (the dock), opened by the app's own opener. */
export interface HelpAnswerLink {
    readonly to: string;
    readonly label: string;
}

/** The release line and the day an answer was last checked against the app (26b: "Checked against 16.0"). */
export interface HelpAnswerStamp {
    readonly line: string;
    readonly on: string;
}

export interface HelpAnswerWords {
    readonly id: string;
    /** The job in the member's words. */
    readonly title: string;
    /** The one paragraph. */
    readonly body: string;
    /** The step card, where the job has steps; empty where it has none. */
    readonly steps: readonly string[];
    readonly link: HelpAnswerLink;
    /** A Client's link where it differs (a Client has no My record: Settings is on My account). */
    readonly clientLink?: HelpAnswerLink;
    /** The tab an operation's own page opens on, for the answers that need an open operation (the panel there; the hub has none). */
    readonly operationTab?: 'admin' | 'debrief';
    /** Words the search matches beyond the title. */
    readonly keywords: string;
    /** Who can do it when you can't: drawn only to a member who lacks the answer's permission (or where it has none of its own). */
    readonly ifYouCant: string | null;
    readonly checked: HelpAnswerStamp;
}

export type HelpAnswer = HelpAnswerEntry & Omit<HelpAnswerWords, 'id'>;

/** The day the draft's words were taken against 16.0. A re-check moves an answer's own stamp, never this one. */
const CHECKED: HelpAnswerStamp = { line: '16.0', on: '2026-11-21' };

const SETTINGS: HelpAnswerLink = { to: '?view=me&tab=settings', label: 'Open Settings' };
const CLIENT_SETTINGS: HelpAnswerLink = { to: '?view=profile', label: 'Open My account' };
const RADIO: HelpAnswerLink = { to: 'radio', label: 'Open the radio' };
const MY_RECORD: HelpAnswerLink = { to: 'me', label: 'Open My record' };
const MY_REQUESTS_TAB: HelpAnswerLink = { to: '?view=me&tab=requests', label: 'Open my requests' };
const OPERATIONS: HelpAnswerLink = { to: 'operations', label: 'Open Operations' };

export const HELP_ANSWER_WORDS: readonly HelpAnswerWords[] = [
    // Getting set up
    {
        id: 'install-the-app',
        title: 'Install the app on my phone',
        body: "Press Install app at the foot of the sidebar. On a phone, open the menu first. A client finds Install app in the menu at the top of the page. If it isn't there, use your browser's own install option.",
        steps: [
            "On an iPhone or iPad, open your org's address in Safari.",
            'Tap Share.',
            'Tap Add to Home Screen, then Add.',
            'Open the app from its new Home Screen icon.',
        ],
        link: { to: 'dashboard', label: 'Open Dashboard' },
        clientLink: { to: 'dashboard', label: 'Open Home' },
        keywords: 'install pwa iphone ipad android home screen safari desktop app download phone',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'alerts-when-closed',
        title: 'Get alerts when the app is closed',
        body: 'You turn alerts on for each device, under Alerts in Settings. The card shows whether this device is On or Off. On an iPhone or iPad, install the app first, then turn alerts on from inside it.',
        steps: [
            'Open your avatar menu and choose Settings. A Client chooses My account, then Settings.',
            'Under Alerts, press Turn on.',
            'Allow notifications when the browser asks.',
            'Press Send a test. It should arrive within seconds.',
        ],
        link: SETTINGS,
        clientLink: CLIENT_SETTINGS,
        keywords: 'push notifications alerts device test background phone',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'fix-stopped-pushes',
        title: 'Fix alerts that stopped arriving',
        body: "A phone update or cleared browser data can turn alerts off on a device. Press Set up again on the Alerts card to turn them back on. If the card shows that alerts are blocked, allow notifications for this site in your browser or phone settings first. If a test arrives but other alerts don't, check that kind's Push switch and your Quiet hours under What reaches me.",
        steps: [
            'On an iPhone or iPad, open the app from its Home Screen icon.',
            'Open your avatar menu and choose Settings. A Client chooses My account, then Settings.',
            'Under Alerts, press Set up again, or Turn on if this device reads Off.',
            'Press Send a test.',
        ],
        link: SETTINGS,
        clientLink: CLIENT_SETTINGS,
        keywords: 'notifications alerts stopped blocked broken not arriving set up again push pushes missing',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'choose-what-reaches-me',
        title: 'Choose what reaches me and where',
        body: 'Every notice goes to the bell, and Needs you lists the work waiting on you. Under What reaches me, each kind has its own Push switch, and a Discord switch when Discord can reach you. During Quiet hours, pushes wait until the hours end, except emergency messages. Set how loud sounds play with Audio volume in your avatar menu.',
        steps: [
            'Open the bell and press What reaches me.',
            'Switch Push on or off for each kind.',
            'Turn on Quiet hours and set From and To.',
        ],
        link: SETTINGS,
        clientLink: CLIENT_SETTINGS,
        keywords: 'notifications bell needs you quiet hours sounds volume audio discord mute silence night',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'push-to-talk-controller',
        title: 'Set up push-to-talk on a controller',
        body: 'Radio appears in the header once your org has set up voice. Push-to-talk settings are inside it, and what you set there stays in this browser. Push-to-talk key sets a keyboard key instead, and under Hold or latch you choose whether to hold the key to talk or press it once to open the mic.',
        steps: [
            'Press Radio in the header.',
            'Open Push-to-talk settings.',
            'Under Device push-to-talk, press Controller, or USB device for other hardware.',
            'Press the button you want to talk with.',
            'Hold it and check the light beside the device comes on.',
        ],
        link: RADIO,
        keywords: 'ptt gamepad joystick hid usb key bind radio voice latch keyboard',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'link-rsi-handle',
        title: 'Link my RSI handle and get verified',
        body: "You verify your first handle when you join. To change it, or add one, use RSI handle in Settings. You paste a code into your RSI bio, and it can take a minute after you save before the app finds it. If you leave before then, Finish verifying on the RSI handle card brings the code back.",
        steps: [
            'In Settings, under RSI handle, press Change, or Add if you have none.',
            'Type the handle and press Continue.',
            'Copy the code, then press Open my RSI bio settings.',
            'Paste the code anywhere in your bio and save.',
            'Wait for "Found it." Then you can take the code out of your bio.',
        ],
        link: SETTINGS,
        clientLink: CLIENT_SETTINGS,
        keywords: 'rsi handle verify verification bio code citizen change name',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },

    // Work coming in
    {
        id: 'raise-a-request',
        title: 'Raise a request for help',
        body: "Pick what you need on Home and fill in the form. If no crew is on shift, Home shows a warning before you send, and your request waits for a crew. Follow it on My requests until it closes. When a job is Completed, you are asked once to Leave a rating.",
        steps: [
            'On Home, pick what you need.',
            'Fill in Where are you? and What happened?, and answer Is anyone shooting at you?',
            'Tick I agree to the Terms of Service.',
            'Press Send the request, or Send it anyway when nobody is on shift.',
        ],
        link: { to: 'dashboard', label: 'Open Home' },
        keywords: 'request help rescue medical service submit rating client send',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'why-no-another-request',
        title: "Why I can't raise another request",
        body: 'You can have one open request at a time, and Home shows it as Your open request. Once it reads Completed, Failed or Stood down, you can raise another. Until it reads En route, I no longer need this on the request stands it down. If Home shows your reputation with this org is too low, only the org can lift that.',
        steps: [
            'Open My requests.',
            "Open the request that's still open.",
            'Press I no longer need this, and confirm.',
        ],
        link: { to: 'requests', label: 'Open My requests' },
        keywords: 'open request one at a time blocked cancel stand down reputation client locked',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'go-on-duty',
        title: 'Go on duty and take calls',
        body: "Press Go on duty at the top of the page while your org runs duty shifts. While you're on, dispatch can put you on a request, and a notice appears in the bell. If your org runs crews, the same panel lets you Form a crew or Join one. If it runs a weekly rota, press Take on an open slot on Personnel's Cover tab.",
        steps: [
            'Press Go on duty at the top of the page.',
            'Pick a Capability if your org lists them.',
            'Press On for 3 hours.',
            "Press Top up for another three hours from now, or Go off when you're done.",
        ],
        link: { to: 'dashboard', label: 'Open Dashboard' },
        keywords: 'duty shift on call available crew watch cover rota accept off duty',
        ifYouCant: 'Someone with Manage Roles & Permissions can add Go on and off duty to your permission set.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'take-a-job-with-a-team',
        title: 'Take a job and put a crew on it',
        body: "On Dispatch, pick a unit or a crew under Units on duty, then pick the job under Incidents. On a request's own page, Triage sets the urgency and can assign a lead, Dispatch picks a crew and Responders adds people. Anyone on duty joins at once, and anyone off duty is asked first. Log ad-hoc files a job for someone who isn't registered.",
        steps: [
            'Open Dispatch.',
            'Under Units on duty, pick a unit or a crew, or drag it.',
            'Pick the job under Incidents, or drop it there.',
            "Press Undo within three seconds if it's wrong.",
        ],
        link: { to: 'dispatch', label: 'Open Dispatch' },
        keywords: 'dispatch triage responders lead assign refuse caution ad-hoc adhoc team crew console',
        ifYouCant: 'Someone with Dispatch Units can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'close-a-job-and-debrief',
        title: 'Close a job and write the debrief',
        body: "Complete is on the request's page while the job is Accepted or En route. Completing closes the job for good, and the client sees the outcome on their request. A stand-down needs a reason, which the client reads. After a failed job or poor client conduct, tick File an intelligence report and its form opens next.",
        steps: [
            'Open the request and press Complete.',
            'Choose the Outcome: Completed, Failed, Failed · game error or Stand down (aborted).',
            'Fill in UEC earned and Medigel (L), and Client conduct where it shows, or the reason for a stand-down.',
            'Write the After-action report.',
            'Press Complete, or Stand down for an abort.',
        ],
        link: { to: 'requests', label: 'Open Service requests' },
        keywords: 'complete debrief after-action report aar outcome failed abort medigel uec conduct close finish',
        ifYouCant: 'Someone with Complete Mission can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'send-an-emergency-message',
        title: 'Send an emergency message',
        body: "Your message fills the screen of everyone who gets emergency messages and pushes to their devices. If your org has a Discord emergency channel, it posts there too. Send another within 10 minutes and it updates the first without a new push. Broadcasts shows who each message reached, for 90 days.",
        steps: [
            'Press Issue EAM in the header or on Org › Broadcasts.',
            'Write up to 140 characters, or start from one under Fill it in for me.',
            'Where it posts to Discord, choose who to Ping.',
            'Press Send to. The button shows how many it reaches.',
            'To end a live message, press Issue EAM and pick Stand down.',
        ],
        link: { to: 'broadcasts', label: 'Open Broadcasts' },
        keywords: 'eam emergency broadcast alert all stations stand down urgent',
        ifYouCant: 'Someone with Send an emergency message can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'join-a-net',
        title: 'Join a net and talk on comms',
        body: "Radio appears in the header once your org has set up voice. Press Turn on and allow the microphone when your browser asks. Your radio holds four nets: talk on one and Listen to the others. Mute silences your microphone, and it stays muted in this browser until you press Unmute.",
        steps: [
            'Press Radio in the header.',
            'Press Turn on.',
            'Pick a net and press Talk here.',
            'Hold your push-to-talk key, or Hold to talk, while you speak.',
            'Press Add a net to listen to for another.',
        ],
        link: RADIO,
        keywords: 'radio voice comms net channel microphone mic mute listen talk',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'warn-about-someone',
        title: 'Warn the org about someone',
        body: "A bulletin warns the org for between 15 minutes and seven days, as Hostile, Caution or Watch. Attach it to a subject and it goes on their file when it ends. On Bulletins, you or an officer can Renew it or End now. For a standing instruction about someone, use Issue advisory instead.",
        steps: [
            'Open Intelligence and press Raise bulletin (on a phone, under More).',
            "Fill in What's happening, Details and, if you know it, Where.",
            'Choose How long is this true for and the Severity.',
            "Under Attach to a subject, pick who it's about.",
            'Press Broadcast for, which names how long it runs.',
        ],
        link: { to: '?view=intel&page=bulletins', label: 'Open Bulletins' },
        keywords: 'bulletin hostile caution watch advisory warning danger intelligence threat',
        ifYouCant: 'Someone with Create Intelligence Reports can raise a bulletin, and someone with Issue advisories can issue an advisory.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'log-a-sighting-or-record',
        title: 'Log a sighting or a record',
        body: "Log sighting at the top of Intelligence takes an encounter in a few taps. File report takes a fuller record, with where, when and how sure you are. Either one shows as unverified until an officer accepts it. On Collection, I'll take a look puts your name on something the org wants to know, and Not me after all takes it off.",
        steps: [
            'Open Intelligence and press Log sighting (on a phone, under More).',
            'Under RSI handle or org name, find the person or org.',
            'Pick What happened, and add a line if you want.',
            'Say where, if you know.',
            'Press File it.',
        ],
        link: { to: 'intel', label: 'Open Intelligence' },
        keywords: 'sighting encounter intelligence report file collection watch subject spotted',
        ifYouCant: 'Someone with Create Intelligence Reports can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },

    // My record
    {
        id: 'ask-for-higher-clearance',
        title: 'Ask for a higher clearance',
        body: 'Press Request clearance on the Requests tab of My record. People Ops vets it and may ask you for a statement. It shows under Open requests until it is decided, and you can Withdraw it there until then. You can read protected content only when your level is high enough and you hold every marker on it.',
        steps: [
            'Open your avatar menu, choose My record and go to Requests.',
            'Press Request clearance.',
            'Under Level, choose a level above your own.',
            'Under Why, write your reason for People Ops.',
            'Press Submit request.',
        ],
        link: MY_REQUESTS_TAB,
        keywords: 'clearance level markers vetting protected classified access',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'apply-for-a-posting',
        title: 'Apply for a posting',
        body: 'Each opening on People Ops › Openings shows what it needs and whether you meet it. If you fall short, Send it anyway still sends your application. Follow it on the Requests tab of My record, where any interview shows, and Withdraw it there if you change your mind. If you are declined, it shows when you can apply again.',
        steps: [
            'Open People Ops and go to Openings.',
            'Press Apply on the opening you want.',
            'Write Why you, and fill in Referred by when the org asks for a sponsor.',
            'Press Send application.',
        ],
        link: { to: '?view=people-ops&page=openings', label: 'Open Openings' },
        keywords: 'posting opening job apply application interview withdraw people ops sponsor',
        ifYouCant: 'Someone with Manage Roles & Permissions can add View HR Dashboard to your permission set.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'move-to-another-unit',
        title: 'Move to another unit',
        body: 'Press Request a transfer on the Requests tab of My record. Your unit lead answers first, then the lead of the unit you asked to join. People Ops then posts the move. You can Withdraw it from Requests at any stage.',
        steps: [
            'Open your avatar menu, choose My record and go to Requests.',
            'Press Request a transfer.',
            'Under To, choose the unit.',
            'Under Why, write your reason. Both unit leads read it.',
            'Press Submit request.',
        ],
        link: MY_REQUESTS_TAB,
        keywords: 'transfer unit move squadron lead change',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'get-off-probation',
        title: 'Get off probation',
        body: "The Onboarding card on My record shows when your probation ends, who your sponsor is and the org's checklist. Your sponsor or People Ops ticks off each item as you do it. Then People Ops decides: Confirm as full member, Extend once or Part ways. You are told either way.",
        steps: [],
        link: MY_RECORD,
        keywords: 'probation onboarding sponsor checklist recruit full member new',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'training-and-sign-off',
        title: 'See my training and get signed off',
        body: "Open a course in the Academy's Catalogue and press Take a seat, or Ask to join where an instructor decides. In your enrolment, press Mark complete on each lesson, and How this ends shows where you stand. Your instructor recommends you, then a Learning Manager signs you off and the certificate goes on your record. Everything you have taken is under Learning on My record.",
        steps: [
            'Open Academy, go to Catalogue and open a course.',
            'Press Take a seat, or Ask to join.',
            'Open your enrolment and press Mark complete on each lesson.',
            'Your instructor judges you and recommends you.',
            'A Learning Manager signs you off.',
        ],
        link: { to: '?view=academy&page=learning', label: 'Open Learning' },
        keywords: 'academy training course lesson enrolment certificate sign-off instructor learn',
        ifYouCant: 'Someone with Manage Roles & Permissions can add Use the Academy (browse, enrol, learn) to your permission set.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'history-awards-conduct',
        title: 'See my history, awards and conduct',
        body: 'Overview on My record shows your Awards, your Latest service and your Conduct record. Full history opens the Service tab, where you can show only Operations, Requests, Awards, Postings or Changes. The Awards tab lists your commendations, for what you did, and your certifications, for what you can do.',
        steps: [],
        link: MY_RECORD,
        keywords: 'history service awards commendations certifications conduct record medals',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'appeal-a-decision-or-ban',
        title: 'Appeal a decision or a ban',
        body: 'If your org runs a Tribunal or a Court, you have 14 days to dispute an upheld People Ops finding about you, from the Conduct record card on My record. To appeal a court judgment, open it under Government › Justice › Judgments within 14 days and press Appeal. If you are banned, press Appeal this ban on the ban screen. You can appeal each once, and a ban stays in place while its appeal is open.',
        steps: [
            'Open your avatar menu and choose My record.',
            'On the Conduct record card, press Dispute under the finding.',
            'Tick This is about conduct in the game.',
            'Press Dispute the finding.',
        ],
        link: MY_RECORD,
        keywords: 'appeal dispute finding judgment ban tribunal court justice unfair',
        ifYouCant: null,
        checked: { line: '16.0.5', on: '2026-12-12' },
    },

    // Running an operation
    {
        id: 'plan-an-operation',
        title: 'Plan an operation and fill its seats',
        body: 'On Operations, press New operation and pick a template or From scratch. Set when and where, who can see it, and the elements and seats under What you need. Press Publish once nothing under Before it can publish reads Missing. Members then claim seats on the Admin & Logistics tab, and Seat someone puts a member in one for them.',
        steps: [
            'On Operations, press New operation.',
            'Pick a template or From scratch, and give it a name and a mission line.',
            'Under When and where, set Starts, Runs for and Who can see it, with + Deputy and Tell Discord as you need them.',
            'Under What you need, use Add an element, Add a seat, Add a net and The split.',
            'Press Publish, Save as draft or Go live now.',
        ],
        link: OPERATIONS,
        keywords: 'operation op create plan seats elements orbat publish schedule discord event new',
        ifYouCant: 'Someone with Create Operations can create it and add you as a deputy.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'bring-my-ship',
        title: 'Bring my ship to an operation',
        body: "Register your ship in Fleet first, under My hangar. On the operation's Admin & Logistics tab, press Bring a hull on the element it will fly with and pick your ship. It is booked for the operation's window, and Withdraw hull takes it back before the operation closes. A ship lent to you can be brought only while the loan runs.",
        steps: [
            "If your ship isn't there yet, open Fleet, go to My hangar and press Register a hull.",
            "Open the operation's Admin & Logistics tab.",
            'Press Bring a hull on the element.',
            'Pick your ship.',
        ],
        link: OPERATIONS,
        operationTab: 'admin',
        keywords: 'ship hull vessel bring withdraw hangar register fly',
        ifYouCant: 'Someone with Manage Roles & Permissions can add Manage Own Ship Hangar to your permission set.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'split-the-payout',
        title: 'Split the payout afterwards',
        body: "On the operation's Debrief tab, press Ledger & payout. Record what it earned and spent with Record take and Record cost, then choose how to share it under Split model. Someone who runs the treasury then presses Settle, and each payout is paid from The desk in Finances. If your org doesn't use Finances, tick Paid on each line as you pay it.",
        steps: [
            'On the Debrief tab, press Ledger & payout.',
            'Press Record take and Record cost.',
            'Under Split model, pick Even, By time, By role weight or Custom.',
            'For Custom, type each share, then press Save shares.',
            'The treasury presses Settle. Without Finances, tick Paid on each line as you pay it.',
        ],
        link: OPERATIONS,
        operationTab: 'debrief',
        keywords: 'payout split take share ledger settle money earnings paid tick cost',
        ifYouCant: "The operation's commander or someone with Manage Any Operation sets the split, and someone with Manage Accounts, Adjustments, Reversals settles it.",
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'reopen-a-closed-operation',
        title: 'Reopen a closed operation',
        body: "Press Reopen in the operation's header, then Reopen again to confirm. It goes live again, and the debrief closes until the operation ends again. Reopen is there until the debrief locks or the treasury settles the operation.",
        steps: [
            'Open the operation.',
            'Press Reopen in its header.',
            'Press Reopen again to confirm.',
        ],
        link: OPERATIONS,
        keywords: 'reopen concluded closed operation debrief late edits undo',
        ifYouCant: "The operation's commander or someone with Manage Any Operation can.",
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'fly-a-joint-operation',
        title: 'Fly a joint operation with an ally',
        body: "Pick the partner under Allied orgs invited when you create the operation, or later in Administer, the gear in its header, under Allied orgs. The operation then shows in their Alliances, under Partner operations, where their staff press Accept. Their members answer there, and the answers show under your Roster. A partner is offered only while you are paired and Joint operations is on for them.",
        steps: [
            'On Operations, press New operation.',
            'Under When and where, pick the partner under Allied orgs invited.',
            'Press Publish.',
            'Their staff accept on their own server.',
            'Their people show under Roster as they answer.',
        ],
        link: OPERATIONS,
        keywords: 'joint ally alliance invite guest partner org together',
        ifYouCant: 'Someone with Create Operations can invite a partner when creating the operation, and someone with Manage Any Operation can invite one later or accept an invite.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'start-from-a-template',
        title: 'Start from a template',
        body: "On Operations, press New operation and pick a template under Start from. It fills in the phases, the rules of engagement, the comms plan and the elements with their seats, and you can change any of it. To make a template, open an operation's Administer, the gear in its header, fill in Template name and press Save the template. Templates on Operations is where you import, export, rename and delete them.",
        steps: [
            'On Operations, press New operation.',
            'Under Start from, pick the template.',
            'Name it and check the mission line.',
            'Press Next through When and where and What you need.',
            'Press Publish.',
        ],
        link: OPERATIONS,
        keywords: 'template phases import export reuse copy',
        ifYouCant: 'Someone with Create Operations can start one from a template and add you as a deputy.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },

    // Running the org
    {
        id: 'give-a-permission',
        title: 'Give someone a permission',
        body: "Open their permission set in Admin console › People › Permission sets, tick the permission and press Save. Everyone on that set has it at once. To give one member more, move them to another set with Role under Standing, on the Manage tab of their record. A government office can carry permissions too, once Offices grant permissions is on in Admin console › Structure › What offices carry.",
        steps: [
            'Open Admin console › People › Permission sets and open the set.',
            'Find the permission with Filter permissions and tick it.',
            'Check who gains it under Blast radius, or try Test it on someone.',
            'Press Save.',
        ],
        link: { to: '?view=admin&page=people.sets', label: 'Open Permission sets' },
        keywords: 'permission role set access grant office rights',
        ifYouCant: 'Someone with Manage Roles & Permissions can, and moving one member to another set takes Edit User Details and Promote/Demote Users.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'units-ranks-positions',
        title: 'Set up units, ranks and positions',
        body: 'All three are in Admin console › Structure. On Units, press New unit, choose where it sits in Under and pick its Unit lead, then open the unit and press Move members here. On Ranks, press New rank and drag the ranks into order of seniority. On Positions, press New position to tie a job to a unit, a Minimum rank and any Required certifications.',
        steps: [],
        link: { to: '?view=admin&page=structure', label: 'Open Structure' },
        keywords: 'units ranks positions structure seniority squadron job org chart',
        ifYouCant: 'Someone with Manage Units, Manage Ranks or Manage Job Roles can, each on its own page, and moving members into a unit takes Edit User Details.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'turn-a-module-on-or-off',
        title: 'Turn a module on or off',
        body: 'In Admin console › Modules, flip the switch beside the module, check who it reaches and press Turn on or Turn off. A module turned off is hidden and stops its notifications, and no data is deleted. Where a module has settings of its own, press Settings on its card. Duty shifts has its own card on the same page.',
        steps: [],
        link: { to: '?view=admin&page=modules', label: 'Open Modules' },
        keywords: 'module feature enable disable switch duty shifts settings',
        ifYouCant: "Someone with Toggle modules can. Government's switch is for someone with Configure Government Structure.",
        // Re-checked against the Modules grid (43d4c9385): a card's Settings opens the module's own page.
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'connect-discord',
        title: 'Connect Discord and choose where notices post',
        body: "Someone with the Admin role adds the keys of the bot in the Admin console, under Connections › Discord. Once the bot is in your server, choose a channel for each alert and each kind of notice, and map your Discord roles to ranks and permission sets. Turn on, under Commands and voice, lets members use /onduty, /offduty, /nets, /dispatch and /move in your server.",
        steps: [
            'Open Admin console › Connections › Discord and press Check again.',
            'Pick a channel for each row under Where things get posted and Notices by kind.',
            'Press Fetch server roles, then open each role and choose its rank and set.',
            'Press Sync all members, then Start sync.',
            'Press Turn on under Commands and voice.',
        ],
        link: { to: '?view=admin&page=connections.discord', label: 'Open Discord settings' },
        keywords: 'discord bot channel roles sync commands server guild',
        ifYouCant: 'Someone with Manage Discord Integration can, and mapping a role to a permission set also takes Promote/Demote Users.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'ban-and-lift-a-ban',
        title: 'Ban a member and lift a ban',
        body: 'Issue a ban on Admin console › People › Bans & appeals, or with Ban from this org on the Manage tab of their record. They are locked out at once and can appeal once. To lift a ban, press Lift beside it under Active. Appeals wait under Appeals, with Accept and lift the ban or Reject.',
        steps: [
            'Open Admin console › People › Bans & appeals and press Issue a ban.',
            'Find the member and choose How long.',
            'Write the reason they will read when they try to sign in.',
            'Type their handle to confirm.',
            'Press Ban (the button carries their name and how long).',
        ],
        link: { to: '?view=admin&page=people.bans', label: 'Open Bans & appeals' },
        keywords: 'ban unban lift appeal kick remove',
        ifYouCant: 'Someone with Ban and Unban Members can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'answer-member-reports',
        title: 'Answer what members report',
        body: "Your members' reports arrive in Admin console › Server › Member reports, in three lanes: Ours to answer, Looks like the app and Feature asks. Open one and press Answer and close to reply. A feature ask is turned down with Not for us. Merge into another joins a repeat to the report it repeats.",
        steps: [],
        link: { to: '?view=admin&page=platform.support', label: 'Open Member reports' },
        keywords: 'reports bugs feature asks triage support problems',
        ifYouCant: 'Someone with Answer member reports for the org can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'pin-a-house-rule',
        title: 'Pin a house rule to a screen',
        body: "Write the rule as a wiki page, open it, press Edit, then Settings. Under Page settings, tick Show this in Help, choose the screen under Pin it to a screen, pick the answers it sits under and save the page. It then shows in that screen's Help here panel to anyone allowed to read the page.",
        steps: [],
        link: { to: 'wiki', label: 'Open the Wiki' },
        keywords: 'house rule wiki page help panel pin screen',
        ifYouCant: 'Someone with Edit Wiki Pages & Settings can.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'hold-an-election-or-pass-a-law',
        title: 'Hold an election or pass a law',
        body: "On Government › Elections, Call an election sets the office, the Method and the schedule, and an electoral officer certifies the result. A law starts as a bill: draft it on Legislation › Bills, then open it and press Propose. Someone who manages the government then presses Open debate, and later Open the vote. Each member whose seat votes on bills finds the vote in Needs you.",
        steps: [
            'On Government › Legislation › Bills, press Draft a bill. If the button starts with New, choose A bill.',
            'Give it a Title, a Sponsoring office and The text.',
            'Press Save as draft.',
            'Open the bill and press Propose.',
        ],
        link: { to: '?view=government&page=elections', label: 'Open Elections' },
        keywords: 'election vote bill law legislation motion government office',
        ifYouCant: 'A member in an office that can call elections or propose bills can, or someone with Manage Elections for an election, and someone with Manage Governance opens the debate and the vote.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },

    // Trade, money and kit
    {
        id: 'pay-someone-or-log-money',
        title: 'Pay someone or log money',
        body: "On Finances › My money, press Request a withdrawal and choose the member under On whose behalf. Send the aUEC from the org's alt in game, then press I've paid it on that row under Withdrawals on The desk. When a member pays the org with Record a deposit, press Matched once it shows in game. In Accounts & rules, use Record an adjustment to correct a balance and Move funds to shift money between accounts.",
        steps: [
            'On Finances › My money, press Request a withdrawal.',
            'Enter the amount and pick the Account.',
            'Choose the member under On whose behalf, say What it is for and press Request it.',
            "Send the aUEC from the org's alt in game.",
            "On The desk, under Withdrawals, press I've paid it, then I have paid this.",
        ],
        link: { to: '?view=finances&page=money', label: 'Open My money' },
        keywords: 'pay money withdrawal deposit adjustment transfer auec desk treasury payment',
        ifYouCant: 'Someone with Approve / Reject Pending Entries pays out on The desk, and someone with Manage Accounts, Adjustments, Reversals records adjustments and moves funds.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'check-the-treasury',
        title: 'Check the treasury against the game',
        body: 'Each in-game alt is listed under The real account on Finances › Treasury, with its last statement. File a statement with what the alt holds in game. If it matches, nothing changes, and if it differs, a correction is recorded for the other treasurers to review. Who sees the money is set in Accounts & rules.',
        steps: [
            'Open the alt in game and read what it holds.',
            'On Finances › Treasury, press File a statement beside the alt.',
            'Type the figure under The alt actually holds.',
            'If it differs, pick one under What it usually is and add A note.',
            'Press File the statement.',
        ],
        link: { to: 'finances', label: 'Open Finances' },
        keywords: 'treasury statement drift balance alt reconcile audit',
        ifYouCant: 'Someone with Manage Accounts, Adjustments, Reversals files statements.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'ask-the-quartermaster',
        title: 'Ask the quartermaster for kit',
        body: 'Ask for kit from the Armoury in Logistics › Quartermaster, or from the Logistics Overview. A quartermaster issues it or declines it from Requests. My kit, in your avatar menu, shows what you hold and when it is due back. Commodities come from the Warehouse the same way, with Withdraw commodities.',
        steps: [
            'On Logistics › Quartermaster › Armoury, press Ask on the item, or press Ask for kit on the Logistics Overview.',
            'Set how many you need and fill in What it is for.',
            'Press Add another item for more.',
            'Press Ask.',
        ],
        link: { to: 'quartermaster', label: 'Open Quartermaster' },
        keywords: 'kit armoury gear weapons issue quartermaster warehouse commodities borrow',
        ifYouCant: 'Someone with Manage Roles & Permissions can add Request Issuance of Items to your permission set, and someone with Manage Inventory & Issuances issues it.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'list-on-the-marketplace',
        title: 'List something on the Marketplace',
        body: 'On Marketplace › Listings, press List something, fill in the listing and press Publish. Choose your org (shown by its name) under Who is selling to sell its stock, armoury or builds. Others answer with Make an offer or Ask a question; to offer for your org, choose it under Who is offering. The trade then runs stage by stage in My contracts, and each side rates the other once it is complete.',
        steps: [
            'On Marketplace › Listings, press List something.',
            'Choose what you are listing, and Who is selling if you also sell for the org.',
            'Choose Selling or Wanted, a Category and a Title.',
            'Fill in How many and the price, then Who can see it and Ends.',
            'Press Publish.',
        ],
        link: { to: '?view=marketplace&page=listings', label: 'Open Listings' },
        keywords: 'marketplace listing sell buy wanted trade offer contract',
        ifYouCant: 'Someone with Manage Roles & Permissions can add Create & Manage Own Listings to your permission set, and someone with Sell for the org lists for the org.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
    {
        id: 'lend-or-book-a-ship',
        title: 'Lend or book an org ship',
        body: "Set your hull's claim level to Loan out, then press Lend it on its page in My hangar, for up to 30 days. Press Record the return when it comes back. Fleet staff book an org ship for an operation with Book for an operation on its page. When they ask for one of yours with Request a booking, you Approve or Decline it in My hangar.",
        steps: [
            'In Fleet › My hangar, open the hull.',
            'Press Change claim level, choose Loan out and press Save.',
            'Press Lend it.',
            'Choose who borrows it and when it is Due back, and add a Handover note.',
            'Press Lend it.',
        ],
        link: { to: '?view=fleet&page=hangar', label: 'Open My hangar' },
        keywords: 'fleet ship hull lend loan borrow booking reserve hangar',
        ifYouCant: 'Someone with Manage Roles & Permissions can add Manage Own Ship Hangar to your permission set, and someone with Manage Fleet Groups & Assignments books org ships and asks for yours.',
        checked: { line: '16.0.5', on: '2026-12-12' },
    },
];

const WORDS_BY_ID = new Map(HELP_ANSWER_WORDS.map((w) => [w.id, w]));

/** Every answer, ids first (band, screens, permission, module, audience from answerIds.ts), in the hub's order. */
export const HELP_ANSWERS: readonly HelpAnswer[] = HELP_ANSWER_ENTRIES.flatMap((entry) => {
    const words = WORDS_BY_ID.get(entry.id);
    return words ? [{ ...words, ...entry }] : [];
});

export const helpAnswerById = (id: string): HelpAnswer | null => HELP_ANSWERS.find((a) => a.id === id) ?? null;

/** The hub's band headings, in the hub's order. */
export const HELP_BAND_LABELS: Readonly<Record<HelpAnswerEntry['band'], string>> = {
    'getting-set-up': 'Getting set up',
    'work-coming-in': 'Work coming in',
    'my-record': 'My record',
    'running-an-operation': 'Running an operation',
    'running-the-org': 'Running the org',
    'trade-money-and-kit': 'Trade, money and kit',
};
