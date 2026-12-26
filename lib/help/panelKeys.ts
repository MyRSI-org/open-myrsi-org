// Help here's two facts the always-mounted shell reads, apart from the panel's model (lib/help/panelModel.ts) and its answers.

/** The panel's open state for the session (26c: "remembers open/closed for the session"). */
export const PANEL_SESSION_KEY = 'myrsi.help.panel';

/** Screens whose own keyboard map takes `?` (a request's cheatsheet): there `?` is theirs, never the panel's. */
export const OWN_QUESTION_KEY_VIEWS: readonly string[] = ['request-detail'];
