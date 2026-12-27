// Every right of this edition, ruled: whoever arrives with a role that holds a sensitive one is kept back until an admin has ticked their name.
// A right in neither list counts as sensitive.

/** Changes other people's records, the org's money, stock or settings, or opens what is closed to a member. */
export const SENSITIVE = `
admin:access admin:audit:view admin:award:certification admin:award:commendation admin:broadcast:eam blueprint:manage
admin:config:ai admin:config:api admin:config:branding admin:config:certifications admin:config:clearance admin:config:commendations admin:config:discord admin:config:features
admin:config:locations admin:config:metadata admin:config:notices admin:config:ranks admin:config:roles admin:config:servicetypes admin:config:settings admin:config:specializations
admin:config:theme admin:config:tools admin:config:units
admin:data:era admin:data:purge admin:manage:documents admin:revoke:certification admin:revoke:commendation
admin:user:adjust_reputation admin:user:ban admin:user:manage_clearance admin:user:update admin:user:update_role admin:user:view_history admin:view:clients admin:view:roster
academy:manage alliance:manage alliance:sign comms:manage finance:admin finance:approve finance:manage fleet:manage
gov:admin gov:electoral_officer gov:manage hr:admin hr:case:break_glass hr:case:override_recusal hr:manage:positions hr:manager hr:recruiter
intel:manage intel:verify marketplace:admin marketplace:sell_as_org operations:manage org:places:manage personnel:record_departure qm:admin qm:manage radio:manage
request:delete request:dispatch request:triage support:triage units:view_all user:manage:conduct_record user:manage:personnel_notes
warehouse:admin warehouse:manage warrant:create warrant:manage wiki:delete_page wiki:edit_page
`.trim().split(/\s+/);

/** What a member does for themselves or in their own work. */
export const ORDINARY = `
academy:instruct academy:view alliance:view blueprint:craft blueprint:register blueprint:request blueprint:view
finance:deposit finance:view finance:withdraw_request fleet:manage_own fleet:view gov:participate gov:view hr:view intel:create intel:view intel:view:clearance
marketplace:contract marketplace:list marketplace:view operations:create operations:view org:places:view qm:request qm:view
request:accept request:cancel request:complete request:create request:create_adhoc request:manage_responders request:rate request:set_lead request:start request:update request:view:feedback
unit:manage:own user:manage:self user:receive:eam user:toggle_duty user:view:roster warehouse:request warehouse:view wiki:add_page wiki:view
`.trim().split(/\s+/);

/** Rights that confer nothing any more. Dropped and counted. As lib/retiredPermissions.ts has them. */
export const RETIRED = ['gov:elected_official', 'gov:issue_orders', 'warrant:view'];
