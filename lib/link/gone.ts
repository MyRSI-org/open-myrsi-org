// What the hosted service's Alliances does between two orgs in one database. A server of its own has one org, so it is refused here,
// in words. It imports nothing.

export const GONE_WORDS = 'This works between orgs on hosted MyRSI only. It is not part of a server of your own.';

const ACTIONS = [
    'alliance:update_profile', 'alliance:send_request', 'alliance:respond', 'alliance:decline', 'alliance:withdraw_request', 'alliance:nudge_request',
    'alliance:dissolve', 'alliance:update_type', 'alliance:answer_ally_ask', 'alliance:withdraw_ally_ask', 'alliance:set_member_line', 'alliance:set_reading',
    'alliance:sign_sharing', 'alliance:set_sharing', 'alliance:withdraw_sharing',
    'alliance:propose_term', 'alliance:accept_term', 'alliance:decline_term', 'alliance:drop_term', 'alliance:propose_written_term', 'alliance:withdraw_written_term',
    'alliance:set_shared_certifications', 'alliance:get_shared_certifications', 'alliance:request_kit', 'alliance:cancel_kit_request', 'alliance:name_flyer',
    'alliance:send_message', 'alliance:mark_read', 'alliance:delete_conversation', 'alliance:delete_message', 'alliance:claim_conversation', 'alliance:hand_conversation',
    'alliance:add_note', 'alliance:update_note', 'alliance:delete_note',
    'admin:update_alliances_config', 'request:mark_partner_client',
    'operation:accept_invite', 'operation:decline_invite', 'operation:get_guest_certifications', 'operation:set_guest_certifications',
] as const;
const SUBSETS = [
    'alliance_profile', 'alliance_directory', 'alliance_partner_stock', 'alliance_kit_asks', 'alliance_partner_hulls', 'alliance_board', 'alliance_partner',
    'alliance_request', 'alliance_terms', 'alliance_strip', 'alliance_sharing', 'alliance_ledger_csv', 'alliance_inbox', 'alliance_conversation',
    'alliance_partner_pages', 'alliance_partner_page', 'alliance_page_partners', 'alliance_term_page_options', 'fleet_lend_partners',
] as const;

const worded = (names: readonly string[]): Readonly<Record<string, string>> => Object.freeze(Object.fromEntries(names.map((n) => [n, GONE_WORDS])));
export const GONE_ACTIONS = worded(ACTIONS);
export const GONE_SUBSETS = worded(SUBSETS);
