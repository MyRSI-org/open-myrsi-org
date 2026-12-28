// The changelog as typed lines (props on a card, never a content system).
//
// The changelog follows Keep a Changelog 1.1.0 and its versions Semantic Versioning 2.0.0. For this app.
//   - MAJOR for a relaunch, or a change that breaks how an org works (data or a workflow taken away);
//   - MINOR for new capabilities;
//   - PATCH for fixes only; within 16.0, also what was drawn for it and finished after it came out.
// Only what has shipped is written here: a version's lines go in with the version and its date, newest first. There is no list
// for the next version, and nothing on the page speaks of one.
//
// Each release is a version, its title and its date, an optional `summary` (a note that is no change, drawn under the
// heading) and `yanked` (Keep a Changelog's YANKED). Each line gains five mechanical facts.
//   - `key`: the line's build constant (`data-release-line`). A fixed fault's `support_threads.release_line` names one, which
//     is how "Reported by" finds its line (lib/db/support/credits.ts). Never rename one; a v15 line has none.
//   - `type`: Keep a Changelog's kind of change, required: added (a new capability), changed (existing behaviour now works
//     differently), deprecated (still there, going), removed (taken away), fixed (a fault put right) or security (a
//     vulnerability closed or access tightened). The page groups a release's lines under these, in this order.
//   - `module`: the switch the line is about (lib/modules.ts), null for the whole app.
//   - `permission`: the one permission the line needs (the catalogue's name), null for every member. "Affects me" reads the
//     two, the same inputs as the navigation.
//   - `link`: a deep link in the notification link form (a view key or an address), drawn only where the reader can open it.
//
// How the page reads them (lib/changelog/pageShape.ts): in Short every line is its lead, which opens its body in place (In full
// draws every body), a long kind showing its first six lines in the order written, so a release's first lines in each kind are
// the ones to lead with. Everything before v16 is a one-line row.
//
// Import-free, so the browser program and the server (the credits read checks a line key here) share it.

export interface ChangelogLink {
    /** A view key or an address (`lib/notificationSpine.ts` isNotificationLink), opened by the app's own opener. */
    readonly to: string;
    readonly label: string;
}

/** Keep a Changelog 1.1.0's six kinds of change, in the order the page groups them. */
export const CHANGE_TYPES = Object.freeze(['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'] as const);
export type ChangeType = (typeof CHANGE_TYPES)[number];

/** Each kind's group heading. */
export const CHANGE_TYPE_WORDS: Readonly<Record<ChangeType, string>> = Object.freeze({
    added: 'Added',
    changed: 'Changed',
    deprecated: 'Deprecated',
    removed: 'Removed',
    fixed: 'Fixed',
    security: 'Security',
});

export interface ReleaseLine {
    readonly key: string | null;
    readonly type: ChangeType;
    readonly lead: string;
    readonly body: string;
    readonly module: string | null;
    readonly permission: string | null;
    readonly link: ChangelogLink | null;
    /** Words inside the body that link out (15.0's source address). */
    readonly bodyLink?: { readonly text: string; readonly href: string };
}

export interface Release {
    readonly version: string;
    readonly title: string;
    /** `YYYY-MM-DD` (ISO 8601), or null: the page says Undated. */
    readonly date: string | null;
    /** A note that is no change (a thank you, an introduction), drawn under the heading; never a typed line. */
    readonly summary?: string;
    /** Keep a Changelog's YANKED: a release pulled after it shipped. */
    readonly yanked?: boolean;
    readonly lines: readonly ReleaseLine[];
}

const line = (l: ReleaseLine): ReleaseLine => Object.freeze({ ...l });
const release = (
    version: string, title: string, date: string | null, lines: readonly ReleaseLine[],
    extra: { readonly summary?: string; readonly yanked?: boolean } = {},
): Release => Object.freeze({ version, title, date, ...extra, lines: Object.freeze([...lines]) });

/**
 * Newest first. The v16 lines say what is new since 15.8; the older ones are 15.x's own list. A release of the hosted service that changed
 * nothing here is not listed. `tests/openChangelog.test.ts` holds the wording.
 */
export const RELEASES: readonly Release[] = Object.freeze([
    release("16.1.1", "Roster and catalogue fixes", "2026-12-28", [
        line({ key: "open-roster-survives-a-bad-role", type: "fixed", module: null, permission: null, link: null,
            lead: "The roster loads when a member has an invalid role.",
            body: "One such member used to hide everyone. They now show with no permissions until an admin sets their role." }),
        line({ key: "open-catalogue-follows-game-updates", type: "fixed", module: "quartermaster", permission: "qm:view", link: { to: "quartermaster", label: "Open the Quartermaster" },
            lead: "The item catalogue keeps up with game updates.",
            body: "Items that changed in a patch had stopped updating. Stock you hold on them is unchanged." }),
    ]),
    release("16.1.0", "Connected", "2026-12-28", [
        line({ key: "open-allies-on-myrsi", type: "added", module: "alliances", permission: "alliance:view", link: { to: "alliances", label: "Open Alliances" },
            lead: "Ally with orgs on myrsi.org.",
            body: "Exchange messages, share intelligence and run joint operations together. An admin switches it on in the Admin console, under Connections." }),
        line({ key: "open-listed-on-myrsi", type: "added", module: null, permission: "admin:access", link: null,
            lead: "List your org on myrsi.org.",
            body: "Connect the server in the Admin console, under Connections, and switch on the org card. A new card is reviewed before it is shown." }),
        line({ key: "open-org-import", type: "added", module: null, permission: "admin:access", link: null,
            lead: "Move an org here from myrsi.org.",
            body: "Its owner exports it at manage.myrsi.org. Import the file into a new server in the Admin console, under Data & maintenance." }),
        line({ key: "open-marketplace-compact-rows", type: "added", module: "marketplace", permission: "marketplace:view", link: { to: "marketplace", label: "Open the Marketplace" },
            lead: "Marketplace listings have a compact view.",
            body: "Switch between Detailed and Compact beside the sort order." }),
        line({ key: "open-shorter-wording", type: "changed", module: null, permission: null, link: null,
            lead: "Shorter wording across the app.",
            body: "Some names changed: Needs you is now Action required, and We also use is External links." }),
        line({ key: "open-wide-screens", type: "changed", module: null, permission: null, link: null,
            lead: "Pages make better use of wide screens.",
            body: "The Dashboard gets a side column, and sections with nothing in them are hidden." }),
        line({ key: "open-structure-saves-in-the-background", type: "changed", module: null, permission: "admin:access", link: null,
            lead: "Structure changes save in the background.",
            body: "You can make the next change without waiting." }),
        line({ key: "open-bulletins-only-when-shared", type: "security", module: "intel", permission: "intel:create", link: { to: "intel", label: "Open Intelligence" },
            lead: "Bulletins leave your org only when posted with Share with allies.",
            body: "This now covers every feed, including partners who use a feed key. Tick it on each bulletin they should get." }),
        line({ key: "open-public-page-header-clears-the-clock", type: "fixed", module: null, permission: null, link: null,
            lead: "The org page's header shows in the iPhone home screen app.",
            body: "It was hidden behind the clock, along with its Sign in button." }),
        line({ key: "open-phone-bar-meets-the-bottom-edge", type: "fixed", module: null, permission: null, link: null,
            lead: "The bottom bar meets the screen's edge in the iPhone home screen app.",
            body: "It left an empty strip underneath." }),
    ]),
    release("16.0.10", "The v16 relaunch", "2026-12-26", [
        line({ key: "open-home-needs-you", type: "added", module: null, permission: null, link: { to: "needs-you", label: "Open Needs you" },
            lead: "Home shows what is waiting on you.",
            body: "Needs you lists the requests, votes, tasks and approvals that wait for your answer, urgent ones first. The full list has a page of its own." }),
        line({ key: "open-my-week", type: "added", module: null, permission: null, link: { to: "week", label: "Open My week" },
            lead: "My week shows your whole week in one place.",
            body: "Operations, events, shifts, votes, ship bookings, Academy runs and interviews, in your own time zone. Open it from your avatar menu." }),
        line({ key: "open-search", type: "added", module: null, permission: null, link: { to: "search", label: "Open Search" },
            lead: "Search covers every record you can open.",
            body: "Narrow it as you type: type:ship finds ships, and @handle finds one member's records." }),
        line({ key: "open-light-mode", type: "added", module: null, permission: null, link: { to: "?view=me&tab=settings", label: "Open Settings" },
            lead: "MyRSI has a light mode.",
            body: "Choose Light, Dark or your org's default in Settings › Theme." }),
        line({ key: "open-phone-bar", type: "added", module: null, permission: null, link: null,
            lead: "On a phone, your main places sit in a bottom bar.",
            body: "More holds everything else. Every page now fits a phone." }),
        line({ key: "open-people-ops", type: "added", module: "hr", permission: null, link: { to: "people-ops", label: "Open People Ops" },
            lead: "People Ops brings recruiting and casework together.",
            body: "Recruitment, casework, onboarding and the roster are in one place. You can ask for a transfer or a clearance, and follow it, from your own record." }),
        line({ key: "open-intel-files", type: "added", module: "intel", permission: "intel:view", link: { to: "intel", label: "Open Intelligence" },
            lead: "Every person and org gets one Intelligence file.",
            body: "Each file shows one standing, from Hostile to Trusted, and what it rests on." }),
        line({ key: "open-events", type: "added", module: "operations", permission: "operations:view", link: { to: "?view=operations&tab=events", label: "Open Events" },
            lead: "Post social events apart from operations.",
            body: "A pub night or a race is now an event. Members answer Going, Maybe or Can't, and it shows on the Operations calendar." }),
        line({ key: "open-repeating-operations", type: "added", module: "operations", permission: "operations:create", link: { to: "operations", label: "Open Operations" },
            lead: "Operations can repeat.",
            body: "Choose Repeats when you publish: every week, 2 weeks or 4 weeks. Change one on its own, or the whole series." }),
        line({ key: "open-operation-split", type: "added", module: "operations", permission: "operations:view", link: { to: "operations", label: "Open Operations" },
            lead: "Split an operation's take by role and by ship.",
            body: "The debrief shows what each share was split on. Command can also award the crew there." }),
        line({ key: "open-justice", type: "added", module: "government", permission: "gov:view", link: { to: "government", label: "Open Government" },
            lead: "Government can run a court.",
            body: "Once an admin switches Justice on, it hears conduct cases, disputes between members and challenges to an order or an election." }),
        line({ key: "open-fleet-loans", type: "added", module: "fleet", permission: null, link: { to: "fleet", label: "Open Fleet" },
            lead: "Lend ships, and book them.",
            body: "A loan has a borrower, a due date and the ship's condition when it leaves and returns. Both sides are told when it is overdue." }),
        line({ key: "open-unit-kit", type: "added", module: "quartermaster", permission: "qm:request", link: { to: "quartermaster", label: "Open the Quartermaster" },
            lead: "Request kit for your whole unit.",
            body: "A unit leader asks once, and the quartermaster issues it all in one go." }),
        line({ key: "open-comms-log", type: "added", module: null, permission: null, link: { to: "comms-log", label: "Open the comms log" },
            lead: "Voice nets have a log.",
            body: "Joins, moves, orders and all-stations calls stay for 90 days. Voice itself is never recorded." }),
        line({ key: "open-partner-orgs", type: "added", module: "alliances", permission: "alliance:view", link: { to: "alliances", label: "Open Alliances" },
            lead: "Partner orgs have pages of their own.",
            body: "See who we work with, what they share with us and the operations we run together. Links made before the upgrade still work." }),
        line({ key: "open-emergency-messages", type: "added", module: null, permission: null, link: null,
            lead: "Emergency messages reach the whole org.",
            body: "Members see it wherever they are in the app and press Acknowledge. If you are on a voice net, it is read out to you." }),
        line({ key: "open-access-asks", type: "added", module: null, permission: null, link: { to: "dashboard", label: "Open your Home" },
            lead: "Ask for access to what you cannot open.",
            body: "Your reason goes to whoever manages permissions. If they say no, you see why." }),
        line({ key: "open-reports", type: "added", module: null, permission: null, link: null,
            lead: "Report a problem from any page.",
            body: "Your report goes to your own org's admins, and to nobody outside it." }),
        line({ key: "open-audit-log", type: "added", module: null, permission: "admin:audit:view", link: { to: "?view=admin&page=platform.audit", label: "Open the audit log" },
            lead: "The Admin console keeps an audit log.",
            body: "It lists every change saved in the console, with who made it and when. Nobody can change or delete an entry." }),
        line({ key: "open-server-upkeep", type: "added", module: null, permission: "admin:config:branding", link: { to: "?view=admin&page=platform.data", label: "Open Data & maintenance" },
            lead: "Keys and maintenance are in the Admin console.",
            body: "The Admin role can add the keys for the bot, voice, AI and UEX, and close the site for a while with a message." }),
        line({ key: "open-every-screen", type: "changed", module: null, permission: null, link: null,
            lead: "Every screen is new.",
            body: "The menu has fewer groups, records open as full pages, and forms keep what you typed. Your records, roles and settings came with you." }),
        line({ key: "open-sign-in-once", type: "changed", module: null, permission: null, link: null,
            lead: "Sign in once more.",
            body: "Everyone signs in again after the upgrade. After that a sign-in lasts seven days instead of one." }),
        line({ key: "open-advisories", type: "changed", module: "intel", permission: "intel:view", link: { to: "intel", label: "Open Intelligence" },
            lead: "Caution notes are now advisories.",
            body: "An advisory has a severity, an instruction and a review date, and sits on the subject's file. Rewards and claiming are gone." }),
        line({ key: "open-reviewed-intel", type: "changed", module: "intel", permission: "intel:view", link: { to: "intel", label: "Open Intelligence" },
            lead: "New Intelligence records are reviewed before they count.",
            body: "A report is marked unverified until a verifier accepts it. Roles that already managed Intelligence can verify." }),
        line({ key: "open-duty", type: "changed", module: null, permission: "user:toggle_duty", link: { to: "dispatch", label: "Open Dispatch" },
            lead: "Duty lasts three hours.",
            body: "Stepping away from the app no longer takes you off. Admins choose how duty works, up to crews with a weekly rota." }),
        line({ key: "open-academy", type: "changed", module: "academy", permission: "academy:view", link: { to: "academy", label: "Open the Academy" },
            lead: "The Academy is one place to learn and teach.",
            body: "Learning shows your courses and what comes next. Building a course saves as you go." }),
        line({ key: "open-old-votes", type: "changed", module: "government", permission: "gov:view", link: { to: "government", label: "Open Government" },
            lead: "A vote you cast before the upgrade stays as it is.",
            body: "If an election was open that day, your ballot counts, but you cannot change it." }),
        line({ key: "open-profile-pictures", type: "changed", module: null, permission: null, link: null,
            lead: "Profile pictures come from Discord.",
            body: "If yours is missing, it returns the next time you sign in." }),
        line({ key: "open-rank-badges", type: "changed", module: null, permission: null, link: null,
            lead: "The starting rank badges have new art.",
            body: "A rank that uses one of them shows the new picture by itself. Pictures you uploaded stay as they are." }),
        line({ key: "open-external-tools", type: "changed", module: "externalTools", permission: null, link: { to: "external-tools", label: "Open External Tools" },
            lead: "External tools moved to your Home.",
            body: "The menu item is gone. All links opens the full list." }),
        line({ key: "open-import-later", type: "removed", module: null, permission: "admin:config:branding", link: null,
            lead: "Importing an org is not in this release.",
            body: "A file exported from myrsi.org cannot be read yet. It comes in the next release." }),
        line({ key: "open-lists-honest", type: "fixed", module: null, permission: null, link: null,
            lead: "Long lists are no longer cut short.",
            body: "If a list or a count cannot load, you see that instead of an empty list or a zero." }),
        line({ key: "open-after-a-break", type: "fixed", module: null, permission: null, link: null,
            lead: "Pages catch up after a dropped connection.",
            body: "A tab left open all day comes back up to date." }),
        line({ key: "open-secret-ballots", type: "security", module: "government", permission: "gov:view", link: null,
            lead: "Secret ballots cannot be traced to their voters.",
            body: "They no longer record when they were cast. Every result stands." }),
        line({ key: "open-own-money", type: "security", module: null, permission: null, link: null,
            lead: "Payouts to yourself need someone else's approval.",
            body: "The one exception is when nobody else in the org can approve them." }),
        line({ key: "open-own-record", type: "security", module: null, permission: null, link: null,
            lead: "Nobody clears a mark on their own record.",
            body: "That covers conduct entries, staff notes, fines and advisories. Admins who can edit roles still can." }),
        line({ key: "open-one-handle", type: "security", module: null, permission: null, link: null,
            lead: "Each RSI handle belongs to one member.",
            body: "If two members had proven the same handle, the one who joined first keeps it. The other has to prove theirs again." }),
        line({ key: "open-devices", type: "security", module: null, permission: null, link: { to: "?view=me&tab=settings", label: "Open Settings" },
            lead: "See and remove your other devices.",
            body: "Settings › Alerts lists each one. Signing out also stops alerts on the device you were using." }),
    ], { summary: "Everything here is new since 15.8. Your members, records, money and pictures came with you." }),
    release("15.8.0", "Star Comms", "2026-12-24", [
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Star Comms nets.",
            body: "If your org has its own Star Comms shard, members with the radio:manage permission (Dispatchers have it by default) can now see its nets and who is on them, in Radio Control and on the My Status tab of a live operation. From there they can open or close the Star Comms operation, which controls whether people can connect to the shard and does not affect your operations here. They can also send an ACARS alert to every connected overlay, and add or remove connected members from nets. Voice itself stays in the Star Comms desktop app, and the built-in radio keeps working alongside it. Off by default: an Admin switches it on in Admin › Optional Features and enters the shard address and an Owner API key." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "The shard key stays on the server.",
            body: "The Owner API key is stored encrypted, is never sent back to a browser, and can only be saved or removed by an Admin. The address and key are always saved together, so a saved key cannot be pointed at a different server. The shard must be on a public https address." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "AI models updated and locked to a list.",
            body: "The Gemini models Admins can choose from are new, and the server refuses any other. A model saved by an older version moves to a current one by itself: 2.5 Flash and 2.5 Flash-Lite become 3.5 Flash-Lite, and 2.5 Pro becomes 3.8 Flash. AI settings also warn that Google may use what you send on a free-tier key to improve its products, so use a paid key for sensitive material." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Dependency updates.",
            body: "tiptap 3.35.1, Google GenAI 3.7.0, Supabase client 2.120.0, LiveKit client 2.26.2 and server SDK 2.20.1, web-push 4.0.0, undici 8.14.1, and the build and test tooling." }),
    ]),
    release("15.7.1", "Security & Privacy Patch", null, [
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Restricted intel stays off Discord and lock screens.",
            body: "Intel bulletins that carry a limiting marker are no longer posted in full to Discord or pushed to staff lock screens. If the markers cannot be attached when a bulletin is created, the bulletin is not saved at all, rather than going out without them." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Live tactical-board updates need operations access.",
            body: "Live updates to an operation's tactical board now go only to members with the operations:view permission." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Join PINs are much harder to guess.",
            body: "On a special operation protected by a join PIN, five wrong attempts within 15 minutes lock that member out of joining that operation until the 15 minutes are up. New or changed PINs must be at least 6 characters." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Signing out means signed out.",
            body: "Signing out now also stops push notifications to that browser and always clears the session cookie, including during a maintenance window. If signing out fails, you are told so, instead of being left signed in without knowing." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Rejection reasons stay with finance approvers.",
            body: "When a ledger entry is rejected, the reason is now visible only to finance approvers. The member who submitted it is told it was rejected and to contact a finance officer for details." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Push subscriptions no longer keep a profile copy.",
            body: "The records that let the platform send you push notifications no longer keep a copy of your member profile. The upgrade to v16 removes the copies already stored." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Unsafe server keys are caught at startup.",
            body: "In production the server refuses to start if JWT_SECRET is shorter than 16 characters or is a copy of a key that is sent to every visitor (the anon or VAPID public key), or if SUPABASE_ANON_KEY is actually a secret key. A JWT_SECRET that is merely weaker than recommended, or an anon key the server does not recognise, still starts, with an error in the server log and a warning in Database Tools." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Uploads check who you are first.",
            body: "Org import and media upload now check who you are before accepting the upload, and only one org import can run at a time." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Outbound requests refuse reserved addresses.",
            body: "Federation peers, intel feeds and RSI checks now refuse any host that resolves to a reserved or internal address range (for example documentation, benchmarking, local NAT64 and multicast ranges), not just the private ranges refused before. Public links and branding URLs that point straight at such an address are refused when saved." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "A veto can no longer be overridden.",
            body: "A bill or motion can now only be concluded while it is being voted on, so concluding a vetoed bill, a cancelled motion or a draft is refused. Results are decided from a fresh recount of the ballots." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Election ties are never settled by chance.",
            body: "A tie for the last seat, including in ranked-choice counts, now ends the election with no clear winner, or goes to a runoff that includes everyone tied if runoffs are allowed. It used to seat whoever happened to sort first. Large ranked-choice elections now conclude instead of being refused." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Former operation participants keep access.",
            body: "Members who were on a special operation's roster when it concluded can still open it, see it on the live board, and add After Action Review entries. Concluded operations show their full roster, with a \"Former\" marker. Clearance and limiting markers still apply, and all other actions stay limited to active participants." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Saves that could half-apply now apply completely or not at all.",
            body: "Changing an operation's limiting markers and saving a role's permissions now happen in a single database step. Applying a government template really replaces the old structure, and is refused, with a message saying why, while executive orders exist. HR interview, panel and template saves report failures instead of losing data quietly." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Notifications that went missing.",
            body: "\"Loadout ready\" and \"Withdrawal fulfilled\" now reach the member for every request, not only the newest one. The \"Executive order issued\" and vote-concluded alerts now say what happened, and the operation settings form now shows when a Discord event did not sync." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Smaller hardening.",
            body: "Warehouse CSV exports and location names are protected against spreadsheet formula injection, private images are only kept in your browser's cache for a short time, and several error messages and rich-text inputs were hardened." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Dependency updates.",
            body: "tiptap 3.32.1, Google GenAI 2.32.0, express-rate-limit 8.7.2, LiveKit server SDK 2.19.2, and the lint tooling." }),
    ], { summary: "A security and privacy patch. Apart from the fixes listed below, day-to-day use does not change. Most of this tightens who gets to see what, and a few server settings are now checked when the server starts. If you run your own server, there is one required step at the bottom." }),
    release("15.7.0", "Another Major Fast-Forward", null, [
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Blueprint Manager.",
            body: "A registry of what your members can make, and a crafting board on top of it. Register a blueprint, opt in to craft it for others, and anyone can raise a request against it, a crafter claims it, marks it ready and delivered, and the person who asked confirms they received it. Nobody can close that last step on their behalf, not even an admin: confirming receipt is the whole point of a two-sided handover. Offering to craft is always your own choice. Off by default; enable it in Admin › Optional Features." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Organisation bans, with appeals.",
            body: "A banned member is refused at login, at every read and at every write, and is shown why and for how long rather than a blank error. Appeals route to the people who can hear them, and a banned member can still reach their own notice and appeal form, nothing else." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Ship seats on operations.",
            body: "Define the seats a ship needs, let people apply, and assign them. Seat counts are enforced by the database, so two people cannot take the last seat at the same moment." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Academy 1.2.",
            body: "Members can ask for a place on a gated course instead of waiting to be noticed, and instructors get a queue with an approve/decline note. Modules, lessons and outcomes can be reordered, as one operation, so a reorder can never half-apply, and a course sent back for revision now carries a mandatory explanation the author can actually read. Four Learning-Manager reports read back the sign-off trail the module has always recorded and never showed you: completions, per-course activity, who holds a certification, and one member's full training record." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Marketplace: barter, and sellers who can manage their own listings.",
            body: "Listings and contracts can now ask for goods instead of money, or as well as it. Sellers can edit, pause, resume and close their own listings rather than deleting and starting again, with a new My Listings panel, and clicking a seller's name opens their trader profile." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "The notification bell finally has things to say.",
            body: "Thirteen new alerts: being assigned to a request or named lead responder, being added to or removed from an operation, being given a task or a command role, having a finance entry approved or rejected, and having a course approved or sent back." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Armoury filtering that works on the whole catalogue.",
            body: "Filters now run in the database rather than over whatever happened to be on the current page, so a filtered count is the real count." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "For whoever runs the server.",
            body: "You can change your encryption key now, it used to come with a warning never to touch it. API keys have a life cycle: limited to what they are for, expiring, and revoked in a way that keeps the record rather than deleting it. There is a proper /healthz address your hosting can watch, a new Security Audit tab showing refused attempts, and Database Tools now tells you if your database is behind the code." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Updating no longer greets people with a red error screen.",
            body: "When you deployed an update, anyone with the app already open went looking for a file that no longer existed. The app had three separate ways to recover from that, and one old line of code was quietly stopping all three. That line is gone, and the app now notices a new version and offers a small prompt instead. It never reloads on its own, so nothing you are part-way through typing is lost." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Things that were simply broken.",
            body: "Squad and mission voice channels could never be joined at all, the server rejected the exact channel names its own interface was creating. Operation reminders were written but never delivered. On a brand new install, Finances, Warehouse, the Armoury and the Academy were admin-only because the starting roles were never given permissions for them. Pasted YouTube links were deleted on save. All fixed." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Long lists could quietly show you the wrong rows.",
            body: "When a list was capped at, say, the newest 200 entries, the database was never told precisely enough what \"newest\" meant, so where several rows shared a timestamp it could hand back any of them, and two people looking at the same screen could see different entries. Sixty places had this. The same fault could make an org import mismatch items in a large catalogue. All of them now specify an exact order." }),
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Everyday corrections.",
            body: "\"Set new total\" on a stock count now sends the number you typed and lets the server do the arithmetic, so two people correcting the same item cannot land it somewhere neither intended. Editing a wiki page can no longer take the whole dashboard down. Toggling maintenance mode no longer switches off your force-logout. And you get one notification for a new request, not two." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Quicker, and more honest about numbers.",
            body: "Thirty new database indexes on the links between records, so the database stops re-reading whole tables to answer ordinary questions. Treasury totals are now calculated by the database rather than added up in the app, where a busy org could be shown a total quietly missing entries." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "A substantial hardening pass, and then another one.",
            body: "Two rounds of work on who can see and do what. The headline changes: your clients are no longer handed your member roster, clearance levels or role list; a role's NAME no longer grants it authority, so a custom role is exactly as powerful as the permissions you actually gave it and nothing more; your sign-in no longer sits where a script on the page could read it; and restricted operations no longer post their full briefing to a general Discord channel. Beyond those, we further tightened the bolts on data minimisation, a long tail of small over-shares closed across HR, intel, the marketplace, government and operations, several places that failed in the wrong direction when the database hiccupped, and a set of rules the interface showed you but the server never actually enforced. None of it changes how the platform is used day to day." }),
    ], { summary: "A big jump. The open build had fallen a long way behind the hosted platform again, and this release closes the whole gap in one step, six new modules, a long list of fixes, and a great deal of work on who can see what. Where the two builds disagreed, this one now does the safer thing; several of the changes here have no counterpart in the hosted version at all." }),
    release("15.4.1", "The Catch-Up Update", null, [
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "A proper notifications inbox.",
            body: "The bell in the top bar now keeps a running history of the things that concern you, such as a service request you raised moving forward, being handed a recruitment case, or gear being issued to you. Instead of a single message that flashes once and is gone, it fills in as you go and tidies itself up over time." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "An Academy.",
            body: "A full training module: build courses and lessons, run sessions with rosters, enrol your members, and award certifications on completion. It is an optional feature and ships turned off. Switch it on under Admin, Optional Features, when you want it." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Upload images directly.",
            body: "Anywhere the app used to ask for an image link, you can now upload a picture straight from your device instead. That covers org branding, ranks, units, awards, quartermaster items, wiki and government pages, and more. Uploads are re-encoded and stored on your own Supabase project, and images on private pages stay private, handed out only to people allowed to see them." }),
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Your own accent colour.",
            body: "You can set an org accent colour under Admin, Appearance, and the interface re-tints to match. Optional and off by default." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "A tidy-up of the interface.",
            body: "The admin appearance settings now sit behind one tab, duty-roster rows click straight through to a member's service record, HR case management swapped its row of tabs for a cleaner dropdown, and a few settings screens were reorganised into clearer sections." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Optional features now truly turn off.",
            body: "When you disable an optional module, whether that is the marketplace, warehouse, finances, quartermaster, government, or the new Academy, the server now refuses it outright, not just the menu that leads to it. Before, \"off\" only hid the navigation while the underlying actions could still be reached by anyone whose role allowed them. This closes that gap. It is invisible in normal use, and tests were added to keep it that way." }),
    ], { summary: "A fast-forward for the open build. The open-source build had drifted a few versions behind the hosted one while these features were built and proven there. This release brings the two back into line in a single jump, so everything below has already been running on the hosted platform and is now yours to self-host." }),
    release("15.2.1", "Dependencies & Hardening", null, [
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "15.2.1 patch - database connectivity.",
            body: "A follow-up to the library refresh below. The updated networking library changed how the server opens its outbound connections, which in some setups stopped it from reaching its database on startup. This patch lines the two back up so the connection is made cleanly again. It is a code-only change, with no effect on your data or on how the app is used day to day." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Fresh foundations.",
            body: "I updated the underlying libraries the platform is built on to their current, best-supported versions, and reworked the parts of the code that needed it so everything fits the newer versions cleanly. None of this changes what you see or do day to day. It keeps the foundation current and secure, and makes the project easier to look after going forward." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Another security pass, layer by layer.",
            body: "I went back through the platform once more as a defence-in-depth review and tightened a broad set of access, validation, and data-handling checks. As with the passes before it, almost none of this is visible in everyday use. The point is simply that information and actions stay with the people they are meant for. Tests were added to keep it that way." }),
    ]),
    release("15.1.5", "Privacy & Access Hardening", null, [
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "This one was about privacy and keeping authority where it belongs.",
            body: "A restricted unit's voice room is now as private as its text channel, so only its members can drop in and listen. Added additional verification backstop before RSI handle is stamped as verified. Running the government can no longer be turned into a way to quietly hand yourself one of the top seats, only an admin can fill those. Nothing looks different in daily use, and I wired in tests to keep it that way." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Tighter internal data handling.",
            body: "I brought the data layer in line with the hosted version. Every database read now asks for exactly the fields it needs instead of pulling whole rows. This is the gate and scope work done for the hosted version, and in this case is defence in depth downstream. This ensures that a column added to the database later can't quietly flow somewhere it should not." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Application spam is capped.",
            body: "Recruitment and job applications now have a sensible per-person limit, the same job can't be applied to twice, and a flood of them can no longer bury the HR team in notifications." }),
    ]),
    release("15.1.4", "Security Hardening", null, [
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Another security pass, and a review that went looking for ways to break in.",
            body: "A few things came up and I fixed them. A partnered org can no longer take over a joint operation you are sharing with them. The RSI handle check can no longer be fooled into linking a handle you do not own. Starting or cancelling a service request now stays with the people actually on it. And a sign-in now stays valid for about a day instead of a week, so a stolen session stops working much sooner. None of this changes how the app works from day to day. I added tests so it stays that way." }),
    ]),
    release("15.1.3", "Access Hardening", null, [
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "A small round of hardening.",
            body: "I brought a handful of improvements across from the hosted version. The main one: when an admin revokes someone's sessions or removes their account, that now takes effect right away for reading data too, not just for making changes. Around it are some quieter safeguards: a person's clearance can only be changed through the proper, logged path; an extra safety net keeps any future secret setting from ever reaching the browser; and a few list and search queries were tidied up. It is all invisible day to day; the point is that access stays with the people it is meant for. Tests were added to keep it that way." }),
    ]),
    release("15.1.2", "Sign-In Fix", null, [
        line({ key: null, type: "fixed", module: null, permission: null, link: null,
            lead: "Discord sign-in fix.",
            body: "The hardening in 15.1.1 added a server-side safety check to the sign-in handshake, but the app was handing that handshake back in a slightly different shape than the check expected, so it could turn people away when they tried to log in with Discord. This release lines the two halves back up, so sign-in completes normally again with the new protection still fully in place, and adds a test so the two can't quietly drift apart again. Thanks to witherfork from the community for spotting and providing a fix." }),
    ]),
    release("15.1.1", "Hardening Pass", null, [
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Another round of hardening.",
            body: "I worked back through the platform and tightened a wide range of access and validation checks across operations, intel, the marketplace, alliance sharing, and sign-in and session handling. This closed a number of edge cases found in a deep review. Almost all of it is invisible day to day; the point is that data and actions stay with the people they are meant for. Tests were added to keep it that way. These reflect improvements made in the hosted version of myrsi.org since the release of 15.1.0-open" }),
    ]),
    release("15.1.0", "Marketplace + Hardening", null, [
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "Restored Marketplace feature with new chrome.",
            body: "This one speaks for itself. The marketplace is back and looking a fair bit better." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Another security pass.",
            body: "I went back through the platform again and tightened the checks on who can see what across operations, intelligence, HR, the marketplace, and alliance sharing. Most of this is invisible day to day, which is the point: information only ever reaches the people it is meant to. Appropriate tests have been wired in." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Operation templates now respect clearance.",
            body: "A template saved from a classified operation now inherits that operation's clearance, so its plan can only be seen and reused by people cleared for it, not everyone in the org." }),
    ]),
    release("15.0.0", "The Open-Source Release", null, [
        line({ key: null, type: "added", module: null, permission: null, link: null,
            lead: "An open-source build you host yourself.",
            body: "MyRSI is available under a source-available, noncommercial licence. One deployment runs one organisation. Bring your own Supabase project and Discord application, drop in your environment config, and a polished first-run setup wizard walks you from a preflight environment check through Discord sign-in, the one-time admin claim code, RSI handle verification, and an optional import of your existing data. The first Discord login that redeems the console setup code becomes Admin." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Warrants are now Caution Notes.",
            body: "Same feature, friendlier name. It flags people your organisation should be wary of and shows a clear warning on any service request that involves them. The old labels are gone, replaced with three simple levels: Caution, High Caution, and Extreme Caution." }),
        line({ key: null, type: "security", module: null, permission: null, link: null,
            lead: "Security and privacy came first.",
            body: "After the security incident some of you saw earlier, I went back through the entire platform from top to bottom reviewing any point at which data is transacted. This was the single biggest part of the release." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "MyRSI is now open source.",
            body: "The platform is free and open for anyone to read, run, and build on. The full source for the self hosted version lives at github.com/MyRSI-org/open-myrsi-org. If you ever want to host your own copy or just see how everything works under the hood, it is all there." }),
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Reliability and tidy up.",
            body: "I fixed a range of behind the scenes issues that could trip up sign in or pages, made the app much clearer when something goes wrong, and removed a few older tools that were no longer needed." }),
    ], { summary: "This release is my soft close on MyRSI. It is not the final update and I am not disappearing, but it marks the point where I step back from the day to day. I wanted to leave the platform in the best and safest state I could, and to make sure none of you are ever locked in. Here is what that looks like. Thank you. Trusting me with your organisations has genuinely meant a lot. The lights stay on, the code is yours, and I am still around. Fly safe." }),
    release("14.8.0", "The Operations & Performance Update", null, [
        line({ key: null, type: "changed", module: null, permission: null, link: null,
            lead: "Operations costs, Discord channels and a radio meter.",
            body: "Added cost and payout tracking to operations, the option to send each type of service request to its own Discord channel, a live level meter for the radio, and a cleaner career timeline, along with faster loading and a range of polish and reliability fixes." }),
    ]),
]);

/** The releases from this one on are drawn under Previous releases, as one-line rows in one panel: everything before v16. */
export const PREVIOUS_FROM = '15.8.0';

/** The catalogue's words for each permission a line names (lib/db/system.ts and the modules' migrations). */
export const PERMISSION_WORDS: Readonly<Record<string, string>> = Object.freeze({
    'intel:view': 'View Intelligence Hub',
    'intel:create': 'Create Intelligence Reports',
    'hr:admin': 'People Ops administration',
    'hr:case:override_recusal': 'Act on a case you are recused from, with a reason',
    'hr:case:break_glass': 'Open sealed cases with a reason',
    'admin:user:update_role': 'Promote/Demote Users',
    'user:manage:conduct_record': 'Add/Remove Conduct Entries',
    'comms:manage': 'Manage comms',
    'intel:manage': 'Manage/Delete Reports',
    'gov:view': 'View Government',
    'user:toggle_duty': 'Go on and off duty',
    'academy:view': 'View Academy (staff surfaces)',
    'academy:manage': 'Manage Academy (approve, certify, award)',
    'academy:instruct': 'Instruct Courses & Run Sessions',
    'wiki:view': 'View Org Wiki',
    'marketplace:view': 'Browse Marketplace',
    'alliance:view': 'View Alliance Directory',
    'alliance:manage': 'Manage Alliances & Directory Profile',
    'alliance:sign': 'Sign for the org: accept, reclassify and end alliances, change what we share, grant terms',
    'admin:access': 'Access the Admin Dashboard',
    'finance:view': 'View Org Finances',
    'operations:view': 'View Operations Center',
    'operations:create': 'Create Operations',
    'qm:request': 'Request Issuance of Items',
    'qm:view': 'View Org Armoury',
    'blueprint:view': 'Browse Blueprint Registry',
    'admin:config:roles': 'Manage Roles & Permissions',
    'admin:broadcast:eam': 'Send an emergency message',
    'admin:config:discord': 'Manage Discord Integration',
    'admin:user:ban': 'Ban and Unban Members',
    'request:create': 'Create Service Requests',
    'request:dispatch': 'Dispatch Units',
    'admin:config:theme': 'Manage Custom Theme',
    'admin:config:branding': 'Manage Branding & System Config',
    'admin:config:api': 'Manage API Keys',
    'support:triage': 'Answer member reports for the org',
    'admin:audit:view': 'Read the audit log',
    'fleet:manage_own': 'Manage Own Ship Hangar',
    'marketplace:contract': 'Propose & Accept Contracts',
    'intel:verify': 'Accept and review intel',
});

/** Every line key, newest release first. */
export const RELEASE_LINE_KEYS: readonly string[] = Object.freeze(
    RELEASES.flatMap((r) => r.lines).map((l) => l.key).filter((k): k is string => k !== null),
);

const KEY_SET: ReadonlySet<string> = new Set(RELEASE_LINE_KEYS);

/**
 * The line a fixed thread's `release_line` names, or null. Spacing and case aside it must be a key here, so a line that
 * names no key credits nobody.
 */
export function releaseLineKeyOf(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const key = raw.trim().toLowerCase();
    return KEY_SET.has(key) ? key : null;
}

/**
 * A release's date as Keep a Changelog writes it (ISO 8601, `YYYY-MM-DD`), read as written so no zone can move a day; null
 * when there is none or it is not a real calendar day (the page says Undated, never a guess).
 */
export function releaseIsoDate(date: string | null): string | null {
    const m = date === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const day = new Date(Date.UTC(y, mo - 1, d));
    return day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d ? date : null;
}

/** A release's anchor on the page (`v16.0.0`). */
export const releaseAnchor = (version: string): string => `v${version}`;
