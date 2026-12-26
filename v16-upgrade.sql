-- MyRSI, open edition 16.0.10-open: the database upgrade for an install that runs MyRSI 15.x.
--
-- READ THIS FIRST
-- 1. Make a backup of your database, and keep it until you are happy with the new version.
-- 2. Try it on a copy first: a second Supabase project with your backup in it is a good test environment.
-- 3. If you, or anyone, changed your own fork of MyRSI or added things to its database, we cannot account for those changes. The file
--    leaves what it does not know alone, or stops and names it. Check your own additions on the test copy.
-- 4. No MyRSI 15.x server may be running on this database at the time: stop yours first. The database needs
--    free space for a second copy of your data.
--
-- How to use it: the setup pages of MyRSI v16 run this file for you. You can also paste all of it into the SQL Editor of your
-- Supabase project and press Run once. If the editor warns that the file changes things, that is expected: confirm it.
-- It is all or nothing. If it stops with an error, nothing was changed.
--
-- Your old tables are kept, out of reach, in a schema named "before_v16". The file v16-undo.sql puts them back.
-- They are removed by themselves after about a month.
--
-- This file is generated. Changes made here by hand are lost with the next release.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = 0;
SET LOCAL client_min_messages = warning;
SET LOCAL search_path = '';
SET LOCAL myrsi.tables = 'academy_course_instructors academy_course_requirements academy_course_reviews academy_course_watches academy_courses academy_enrollment_requests
academy_enrollments academy_lesson_notes academy_lesson_outcomes academy_lesson_progress academy_lessons academy_modules academy_outcome_results
academy_outcomes academy_session_instructors academy_sessions access_asks alliance_member_lines alliance_partner_clients alliance_peer_directory_cache
alliance_peers alliance_records_deleted alliance_share_ledger alliance_shared_certifications alliance_sharing alliance_term_pages
alliance_term_stockrooms alliance_terms announcements api_keys blueprint_materials blueprint_requests blueprints bot_interaction_claims certifications
clearance_history commendations comms_discord_links comms_discord_voice comms_log comms_log_sessions comms_moves comms_net_access comms_net_calls
comms_nets comms_voice_leases conduct_records content_reports cron_locks diplomatic_conversation_claims diplomatic_events diplomatic_health_ratings
diplomatic_messages diplomatic_notes diplomatic_reads dossier_summaries duty_element_members duty_elements duty_shifts duty_watches eam_messages
eam_recipients external_tools fleet_berths fleet_bookings fleet_diagram_editors fleet_diagram_elements fleet_diagram_nodes fleet_diagrams
fleet_group_ships fleet_groups fleet_hull_events fleet_loans fleet_repairs government_branches government_case_bench government_case_draws
government_case_statements government_cases government_clock government_configs government_election_candidates government_election_count_seen
government_election_voter_registry government_election_votes government_elections government_judgment_signatures government_judgments
government_legislation government_legislation_comments government_legislation_votes government_motion_voter_registry government_motion_votes
government_motions government_order_scopes government_orders government_position_holders government_positions help_answer_marks hr_application_logs
hr_applications hr_case_access hr_case_glass hr_case_overrides hr_interview_panel hr_interview_questions hr_interview_responses hr_interview_templates
hr_interviews hr_job_applications hr_job_postings hr_onboarding_checklist_items hr_onboarding_ticks hr_onboarding_tracks hr_pipeline_stages
hr_settings hr_transfer_requests intel_ai_reads intel_bulletin_limiting_markers intel_bulletins intel_clock intel_collection_tasks intel_eyes_requests
intel_report_limiting_markers intel_report_questions intel_reports intel_source_tiers intel_standing_changes intel_standings intel_subjects
intel_task_takers intel_watch locations logistics_supply_asks logistics_supply_offers marketplace_categories marketplace_contract_acts
marketplace_contract_considerations marketplace_contract_messages marketplace_contract_milestones marketplace_contracts
marketplace_listing_considerations marketplace_listings marketplace_ratings marketplace_reports member_absences member_profiles member_record_events
member_suspensions mirrored_operation_participation mirrored_operations notification_digest_subscriptions notification_preferences
notification_push_holds notifications office_grant_policy operation_aar_entries operation_alerts operation_allied_orgs operation_allied_participants
operation_award_nominations operation_board_elements operation_command_nodes operation_comms_record operation_federated_orgs operation_grants
operation_guest_certifications operation_intents operation_limiting_markers operation_locations operation_log_entries operation_logistics
operation_participants operation_phases operation_reminders operation_schedule_entries operation_seat_events operation_series operation_ship_slots
operation_slot_assignments operation_tasks operation_templates operations org_alliances org_audit_log org_directory_profiles org_eras
org_event_answers org_events org_released_subscriptions org_secrets org_setup_answers org_transfer_requests organization_ban_appeals organization_bans
organizations permissions personnel_positions platform_admin_notes platform_announcements platform_audit_log platform_banned_discord_ids
platform_banned_subdomains platform_locations platform_metrics_snapshot platform_news_posts platform_onlycitizens_feed platform_roadmap_items
platform_settings platform_ships platform_users position_requirements pricing_tiers processed_stripe_events push_subscriptions qm_unit_ask_lines
qm_unit_asks quartermaster_catalog quartermaster_inventory quartermaster_inventory_movements quartermaster_issuances quartermaster_levels
quartermaster_locations quartermaster_platform_categories radio_channels rank_mappings ranks release_notices reputation_history request_responders
role_permissions roles sanction_actions security_clearances security_events security_limiting_markers service_requests service_types settings
specialization_tags status_history support_report_events support_reports support_threads support_voices sweep_actions synced_discord_roles
treasury_accounts treasury_ledger_entries treasury_statements trusted_intel_feeds unit_posts units user_certifications user_commendations
user_hr_position_history user_limiting_markers user_presence user_ships user_specializations users warehouse_catalog warehouse_movements
warehouse_platform_categories warehouse_platform_commodities warehouse_requests warehouse_stock warrant_limiting_markers warrant_notes warrants
wiki_page_contributors wiki_page_drafts wiki_page_edit_claims wiki_page_limiting_markers wiki_page_links wiki_page_marks wiki_page_sections wiki_pages
wiki_path_progress';
SET LOCAL myrsi.functions = 'alliance_party_guard alliance_peer_feed alliance_record_deleted blueprint_materials_guard duty_after_leave duty_element_stood_down duty_open_solo
duty_responder_element_in_org duty_shift_closed duty_shift_opened eam_eligible finance_ledger_account_open finance_ledger_after_status
finance_ledger_before_insert gov_ballot_requires_open_poll gov_branch_seat_rules gov_case_respondent gov_case_statement_locked gov_holder_seat_rules
gov_position_seat_rules gov_secret_ballot_shuffle gov_secret_ballot_time hr_case_append_only hr_case_log_locked hr_case_sensitivity_raise_only
marketplace_party_guard marketplace_shelf_rows marketplace_side_gone operation_seat_capacity_guard operation_slot_left_live
operations_settlement_guard org_audit_log_append_only place_live_for_stock qm_catalog_org_fixed rsi_handle_proven rsi_handle_return stock_line_ceiling
support_report_events_append_only support_thread_org_count support_thread_voice_counts treasury_statement_correction_final treasury_statement_guard
wiki_page_marks_counts wiki_page_readable wiki_page_text wiki_pages_before_delete wiki_text_lines _fleet_set_updated_at _hr_set_updated_at
_operation_templates_set_updated_at _treasury_set_updated_at academy_cert_currency academy_cert_due_page academy_claim_seat academy_claim_seat_keep
academy_records_working academy_set_delivery add_cost_to_operation add_uec_to_operation admin_adjust_reputation blueprint_ask_materials
blueprint_set_materials bulk_add_intel_tags cron_minute_due cron_minute_hold diplomatic_inbox_heads drop_safety_copy duty_leave_crew duty_move_to_crew
duty_take_watch duty_task_element eam_reach_counts eam_send eam_stand_down finance_approve_entry finance_archive_account
finance_clear_archived_balance finance_commitments finance_drift_check finance_file_statement finance_ledger_search finance_overview_stats
finance_recompute_balance finance_reconcile_balances finance_reject_entry finance_reverse_entry finance_rollup finance_settle_operation
finance_statement_heads finance_transfer fleet_end_loan fleet_extend_loan fleet_lend fleet_status_of get_org_secret gov_case_list_page gov_cast_ballot
gov_certify_election gov_clock_due gov_enter_judgment gov_judgment_list_page gov_justice_pause gov_justice_pause_if_off gov_justice_resume
gov_lapse_case gov_open_case gov_restructure hr_raise_sensitivity hr_record_finding hr_set_pipeline intel_advisory_reclassify intel_index_page
intel_report_reclassify list_motion_voters logistics_era_counts logistics_short logistics_start_era logistics_undo_era logistics_work
marketplace_accept_line marketplace_deliver_stage marketplace_drop_orphans marketplace_receive_stage marketplace_reverse_stage
marketplace_shelf_counts marketplace_shelf_page marketplace_trader_record open_to_visitors operation_leave_seat operation_ran_at
operation_seat_snapshot operation_set_payout_shares operation_take_seat org_promote_client_capped places_archive platform_org_signal_facts
platform_resolve_notice platform_roster_over public_stats_for_org qm_adjust_inventory qm_catalog_platform_readonly_trg qm_fulfil_issuance
qm_issue_bulk qm_issue_direct qm_issue_unit_ask qm_merge_and_archive qm_overview_stats qm_record_counts qm_return_bulk qm_return_issuance
qm_transfer_inventory qm_write_off_issuance release_cron_lock settings_member_value settings_replace_if_unchanged structure_reorder support_cast_voice
support_decide_thread support_withdraw_voice trusted_intel_feed_key_replace_if_unchanged try_acquire_cron_lock user_presence_create_for_new_user
warehouse_adjust_stock warehouse_ask_withdrawal warehouse_fulfil_request warehouse_marketplace_deliver warehouse_marketplace_reverse
warehouse_overview_stats warehouse_transfer_stock wiki_search wiki_wanted wiki_write_page wiki_write_text_source wiki_writers';
-- What every 15.x database holds, and everything any of them ever held
SET LOCAL myrsi.core = 'alliance_peers announcements api_keys certifications clearance_history commendations conduct_records cron_locks dossier_summaries external_tools
fleet_group_ships fleet_groups government_branches government_configs government_election_candidates government_election_voter_registry
government_election_votes government_elections government_legislation government_legislation_comments government_legislation_votes
government_motion_votes government_motions government_orders government_position_holders government_positions hr_application_logs hr_applications
hr_interview_panel hr_interview_questions hr_interview_responses hr_interview_templates hr_interviews hr_job_applications hr_job_postings
hr_transfer_requests intel_bulletin_limiting_markers intel_bulletins intel_report_limiting_markers intel_reports locations
mirrored_operation_participation mirrored_operations operation_aar_entries operation_allied_orgs operation_allied_participants
operation_board_elements operation_command_nodes operation_limiting_markers operation_locations operation_log_entries operation_logistics
operation_participants operation_phases operation_reminders operation_schedule_entries operation_tasks operation_templates operations permissions
personnel_positions platform_locations platform_ships push_subscriptions quartermaster_catalog quartermaster_inventory
quartermaster_inventory_movements quartermaster_issuances quartermaster_locations quartermaster_platform_categories radio_channels rank_mappings ranks
reputation_history request_responders role_permissions roles security_clearances security_limiting_markers service_requests service_types settings
specialization_tags status_history synced_discord_roles treasury_accounts treasury_ledger_entries unit_posts units user_certifications
user_commendations user_hr_position_history user_limiting_markers user_presence user_ships user_specializations users warehouse_catalog
warehouse_movements warehouse_platform_categories warehouse_platform_commodities warehouse_requests warehouse_stock warrant_notes warrants
wiki_page_limiting_markers wiki_pages';
SET LOCAL myrsi.old_tables = 'academy_course_instructors academy_course_reviews academy_courses academy_enrollment_requests academy_enrollments academy_lesson_progress
academy_lessons academy_modules academy_outcome_results academy_outcomes academy_session_instructors academy_sessions alliance_peer_directory_cache
alliance_peers announcements api_keys blueprint_requests blueprints certifications clearance_history commendations conduct_records cron_locks
dossier_summaries external_tools fleet_group_ships fleet_groups government_branches government_configs government_election_candidates
government_election_voter_registry government_election_votes government_elections government_legislation government_legislation_comments
government_legislation_votes government_motion_votes government_motions government_orders government_position_holders government_positions
hr_application_logs hr_applications hr_interview_panel hr_interview_questions hr_interview_responses hr_interview_templates hr_interviews
hr_job_applications hr_job_postings hr_transfer_requests intel_bulletin_limiting_markers intel_bulletins intel_report_limiting_markers intel_reports
locations marketplace_categories marketplace_contract_considerations marketplace_contract_milestones marketplace_contracts
marketplace_listing_considerations marketplace_listings marketplace_ratings marketplace_reports mirrored_operation_participation mirrored_operations
notifications operation_aar_entries operation_allied_orgs operation_allied_participants operation_board_elements operation_command_nodes
operation_limiting_markers operation_locations operation_log_entries operation_logistics operation_participants operation_phases operation_reminders
operation_schedule_entries operation_ship_slots operation_slot_assignments operation_tasks operation_templates operations organization_ban_appeals
organization_bans permissions personnel_positions platform_locations platform_ships push_subscriptions quartermaster_catalog quartermaster_inventory
quartermaster_inventory_movements quartermaster_issuances quartermaster_locations quartermaster_platform_categories radio_channels rank_mappings ranks
reputation_history request_responders role_permissions roles security_clearances security_events security_limiting_markers service_requests
service_types settings specialization_tags status_history synced_discord_roles treasury_accounts treasury_ledger_entries unit_posts units
user_certifications user_commendations user_hr_position_history user_limiting_markers user_presence user_ships user_specializations users
warehouse_catalog warehouse_movements warehouse_platform_categories warehouse_platform_commodities warehouse_requests warehouse_stock warrant_notes
warrants wiki_page_limiting_markers wiki_pages user_position_history_unified v_warehouse_stock_with_qty';
SET LOCAL myrsi.old_functions = '_operation_templates_set_updated_at academy_apply_order academy_claim_seat add_cost_to_operation add_uec_to_operation admin_adjust_reputation
admin_truncate_all_data finance_approve_entry finance_overview_stats finance_reconcile_balances finance_reject_entry finance_reverse_entry
gov_appoint_holder import_reset_sequence marketplace_accept_contract marketplace_release_listing op_join_participant op_replace_limiting_markers
public_stats_for_org qm_adjust_inventory qm_armoury_facets qm_fulfil_issuance qm_issue_bulk qm_issue_direct qm_overview_stats qm_return_bulk
qm_return_issuance qm_set_inventory_total qm_write_off_issuance release_cron_lock rt_can_read_op_board rt_client_tables rt_customer_perms
rt_customer_visible_tables rt_is_live_member rt_is_staff set_role_permissions try_acquire_cron_lock warehouse_adjust_stock warehouse_fulfil_request
warehouse_marketplace_deliver warehouse_marketplace_reverse warehouse_overview_stats warehouse_set_stock_total warehouse_transfer_stock';
SET LOCAL myrsi.old_columns = 'academy_enrollment_requests.notified_at operation_allied_orgs.peer_id operation_participants.time_left operations.template_id
security_events.actor_label security_events.created_at';
SET LOCAL myrsi.old_rules = 'academy_courses.academy_courses_delivery_check academy_courses.idx_academy_courses_status
academy_enrollment_requests.academy_enrollment_requests_status_check academy_enrollment_requests.idx_academy_enrollment_requests_pending
academy_enrollments.idx_academy_enrollments_status academy_sessions.idx_academy_sessions_status api_keys.idx_api_keys_key_hash
blueprint_requests.idx_blueprint_requests_status blueprints.idx_blueprints_craftable certifications.certifications_name_key
commendations.commendations_name_key government_branches.government_branches_name_key government_election_candidates.uq_gov_election_candidacy
government_election_voter_registry.government_election_voter_registry_unique government_election_votes.uq_gov_election_vote
government_legislation_votes.uq_gov_legislation_vote government_motion_votes.uq_gov_motion_vote_hash government_motion_votes.uq_gov_motion_vote_user
government_position_holders.uq_gov_active_position_holder government_positions.government_positions_name_key
hr_application_logs.hr_application_logs_application_id_fkey intel_reports.idx_intel_reports_created_id locations.locations_name_key
marketplace_contract_considerations.marketplace_contract_considerations_qty_chk
marketplace_contract_considerations.marketplace_contract_considerations_type_chk marketplace_contracts.idx_marketplace_contracts_buyer
marketplace_contracts.idx_marketplace_contracts_seller marketplace_contracts.idx_marketplace_contracts_wh_reserve
marketplace_contracts.uq_marketplace_contract_live marketplace_listing_considerations.marketplace_listing_considerations_qty_chk
marketplace_listing_considerations.marketplace_listing_considerations_type_chk marketplace_listings.idx_marketplace_listings_browse
marketplace_listings.idx_marketplace_listings_wh_stock marketplace_listings.marketplace_listings_claimed_bounds
marketplace_listings.marketplace_listings_qty_kind marketplace_ratings.marketplace_ratings_one_per_party
marketplace_reports.marketplace_reports_reviewed_by_id_fkey marketplace_reports.marketplace_reports_target notifications.idx_notifications_created_at
operation_allied_orgs.idx_operation_allied_orgs_op operation_allied_orgs.operation_allied_orgs_peer_id_fkey
operation_allied_orgs.operation_allied_orgs_unique operation_log_entries.idx_op_log_entries_op_type operation_reminders.idx_op_reminders_due
operation_reminders.idx_op_reminders_op operation_ship_slots.idx_op_ship_slots_op operation_slot_assignments.idx_op_slot_assignments_assigned_by
operation_slot_assignments.idx_op_slot_assignments_op operation_slot_assignments.idx_op_slot_assignments_user_ship
operation_templates.operation_templates_name_key operations.operations_payout_mode_check operations.operations_template_id_fkey
organization_ban_appeals.idx_org_ban_appeals_status organization_bans.idx_org_bans_banned_at platform_ships.platform_ships_external_api_id_key
quartermaster_catalog.idx_qm_catalog_custom_category_name quartermaster_catalog.quartermaster_catalog_external_id_key
quartermaster_catalog.quartermaster_catalog_external_uuid_key quartermaster_catalog.quartermaster_catalog_slug_key
quartermaster_inventory.idx_qm_inventory_archived quartermaster_inventory_movements.quartermaster_inventory_movements_reason_check
quartermaster_inventory_movements.quartermaster_inventory_movements_related_issuance_id_fkey quartermaster_issuances.idx_qm_issuances_status
quartermaster_issuances.quartermaster_issuances_status_check ranks.ranks_name_key roles.roles_name_key
security_clearances.security_clearances_level_key security_clearances.security_clearances_name_key security_events.idx_security_events_actor
security_events.idx_security_events_created_at security_events.idx_security_events_event security_events.security_events_actor_user_id_fkey
service_requests.service_requests_client_rating_range service_types.service_types_name_key specialization_tags.specialization_tags_name_key
treasury_accounts.idx_treasury_accounts_active treasury_ledger_entries.idx_treasury_ledger_status
treasury_ledger_entries.treasury_ledger_entries_status_check units.units_leader_id_fkey units.units_name_key users.uq_users_discord_id_active
users.users_auth_user_id_fkey warehouse_catalog.idx_warehouse_catalog_category_name warehouse_catalog.uq_warehouse_catalog_name_quality
warehouse_movements.idx_warehouse_movements_created warehouse_movements.warehouse_movements_reason_check
warehouse_movements.warehouse_movements_related_request_id_fkey warehouse_requests.idx_warehouse_requests_status
warehouse_stock.uq_warehouse_stock_catalog_location wiki_pages.wiki_pages_slug_unique';

DO $$
DECLARE v text;
BEGIN
 IF to_regclass('public.settings') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.settings') AND attname = 'organization_id' AND NOT attisdropped) THEN
  RAISE EXCEPTION 'This database is already on MyRSI 16. There is nothing to do. Nothing was changed.';
 END IF;
 IF to_regclass('public.users') IS NULL AND to_regclass('public.settings') IS NULL THEN
  RAISE EXCEPTION 'This database holds no MyRSI. For a new install, use schema.sql instead of this file. Nothing was changed.';
 END IF;
 SELECT string_agg(t, ', ' ORDER BY t) INTO v FROM regexp_split_to_table(current_setting('myrsi.core'), '\s+') t
  WHERE NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = t AND c.relkind = 'r');
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'This does not look like a whole MyRSI 15.x database. These tables are missing: %. Nothing was changed.', left(v, 600);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.users') AND attname = 'discord_id' AND NOT attisdropped) THEN
  RAISE EXCEPTION 'The table "users" is not the one MyRSI 15.x made. Nothing was changed.';
 END IF;
 IF to_regnamespace('before_v16') IS NOT NULL THEN
  RAISE EXCEPTION 'A schema named "before_v16" is already there, from an earlier upgrade. If you no longer need it, remove it and run this again. Nothing was changed.';
 END IF;
 SELECT string_agg(format('%I', c.relname), ', ' ORDER BY c.relname) INTO v FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
   AND c.relname IN (SELECT regexp_split_to_table(current_setting('myrsi.tables'), '\s+') UNION SELECT regexp_split_to_table('user_position_history_unified v_warehouse_stock_with_qty v_qm_inventory_with_qty', '\s+'))
   AND c.relname NOT IN (SELECT regexp_split_to_table(current_setting('myrsi.old_tables'), '\s+'));
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'MyRSI 16 needs names your own tables already use: %. Rename or remove yours, then run this again. Nothing was changed.', v;
 END IF;
 SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO v FROM pg_proc p
  WHERE p.pronamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'private')) AND p.proname = ANY (regexp_split_to_array(current_setting('myrsi.functions') || ' ' || current_setting('myrsi.old_functions'), '\s+'))
   AND p.proname || '(' || replace(pg_get_function_identity_arguments(p.oid), ' ', '') || ')' <> ALL (regexp_split_to_array('_operation_templates_set_updated_at() academy_apply_order(p_entitytext,p_parenttext,p_idsbigint[])
academy_claim_seat(p_session_iduuid,p_student_idinteger,p_sourcetext) add_cost_to_operation(op_iduuid,amount_to_addbigint)
add_uec_to_operation(op_iduuid,amount_to_addbigint)
admin_adjust_reputation(user_id_ininteger,new_reputation_ininteger,admin_id_ininteger,reason_intext) admin_truncate_all_data()
finance_approve_entry(p_entry_iduuid,p_approver_idinteger) finance_overview_stats() finance_reconcile_balances()
finance_reject_entry(p_entry_iduuid,p_approver_idinteger,p_reasontext) finance_reverse_entry(p_entry_iduuid,p_actor_idinteger,p_reasontext)
gov_appoint_holder(p_position_idbigint,p_user_idinteger,p_appointed_by_idinteger,p_election_idbigint) import_reset_sequence(p_tabletext)
marketplace_accept_contract(p_contract_iduuid,p_actor_idinteger) marketplace_release_listing(p_listing_iduuid,p_qtyinteger)
op_join_participant(p_operation_iduuid,p_user_idinteger,p_role_requestedtext,p_ship_utilizedtext,p_ship_idinteger,p_user_ship_idinteger)
op_replace_limiting_markers(p_operation_iduuid,p_marker_idsinteger[]) public_stats_for_org()
qm_adjust_inventory(p_inventory_idbigint,p_deltainteger,p_reasontext,p_actor_idinteger,p_notestext) qm_armoury_facets(p_include_archivedboolean)
qm_fulfil_issuance(p_issuance_idbigint,p_actor_idinteger)
qm_issue_bulk(p_issued_tointeger,p_due_back_attimestampwithtimezone,p_actor_idinteger,p_notestext,p_operation_idbigint,p_linesjsonb)
qm_issue_direct(p_inventory_idbigint,p_issued_tointeger,p_quantityinteger,p_due_back_attimestampwithtimezone,p_actor_idinteger,p_notestext,p_operation_idbigint)
qm_overview_stats() qm_return_bulk(p_actor_idinteger,p_notestext,p_linesjsonb)
qm_return_issuance(p_issuance_idbigint,p_returned_qtyinteger,p_outcometext,p_actor_idinteger,p_notestext)
qm_set_inventory_total(p_inventory_idbigint,p_target_totalinteger,p_reasontext,p_actor_idinteger,p_notestext)
qm_write_off_issuance(p_issuance_idbigint,p_outcometext,p_actor_idinteger,p_notestext) release_cron_lock(p_job_nametext,p_worker_idtext)
rt_can_read_op_board(p_operation_idtext) rt_client_tables() rt_customer_perms() rt_customer_visible_tables() rt_is_live_member() rt_is_staff()
set_role_permissions(p_role_idinteger,p_permission_idsinteger[]) try_acquire_cron_lock(p_job_nametext,p_worker_idtext,p_hold_secondsinteger)
warehouse_adjust_stock(p_stock_idbigint,p_deltainteger,p_reasontext,p_actor_idinteger,p_notestext)
warehouse_fulfil_request(p_request_iduuid,p_actor_idinteger) warehouse_marketplace_deliver(p_contract_iduuid,p_actor_idinteger)
warehouse_marketplace_reverse(p_contract_iduuid,p_actor_idinteger,p_reasontext) warehouse_overview_stats()
warehouse_set_stock_total(p_stock_idbigint,p_target_totalinteger,p_reasontext,p_actor_idinteger,p_notestext)
warehouse_transfer_stock(p_from_stock_idbigint,p_to_stock_idbigint,p_quantityinteger,p_actor_idinteger,p_notestext)', '\s+'));
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'MyRSI 16 needs names your own functions already use: %. Rename or remove yours, then run this again. Nothing was changed.', v;
 END IF;
 -- What v16 added to the tables of 15.x. One that is there already is somebody's own, and its values would turn up in ours
 SELECT string_agg(format('%I.%I', c.relname, a.attname), ', ' ORDER BY c.relname, a.attnum) INTO v FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN regexp_split_to_table('academy_courses:unit_id,min_rank_id academy_enrollments:rsvp,rsvp_at,attendance,present_minutes,attendance_by,attendance_at,awarded_at,awarded_by
academy_outcome_results:note academy_sessions:reminded_at,nudged_at alliance_peers:intel_markers_missing api_keys:created_by,alliance_id
blueprint_requests:marketplace_contract_id,marketplace_stage_id blueprints:reference_url certifications:refresh_months,refresh_set_at
commendations:reputation_value,ribbon,catalogued conduct_records:withdrawn_at,withdrawn_by_id,case_id,judgment_id fleet_groups:updated_at
government_branches:archived_at government_configs:tabs,justice_mode,justice_hears_removal government_election_voter_registry:sealed_at
government_elections:candidacy_opened_at,candidacy_opened_by,nominations_closed_at,nominations_closed_by,voting_opened_at,voting_opened_by,polls_closed_at,polls_closed_by,counting_started_at,counted_at,count_outcome,ended_by,flag_reason,flagged_at,flag_told_at,certify_told_at
government_legislation:stalled_flagged_at,parent_action,repeal_reason government_motions:closes_at,concluded_by,flagged_at,flag_told_at
government_orders:related_legislation_id,applies_to_all,related_bill_id government_position_holders:term_ends_at,term_warned_at
government_positions:archived_at,archived_by_id,can_judge
hr_application_logs:entry_kind,internal,statement_by_user_id,named_user_ids,link_source,link_id,edited_at
hr_applications:kind,internal,stage_id,ladder_stage,outcome,outcome_reason,outcome_shown,decided_by,decided_at,source,origin,origin_id,court_from_stage,claimed_at,stage_entered_at,stage_due_at,sensitivity,subject_user_id,complainant_user_id,complainant_withheld,vacancy_id,sponsor_user_id,sponsorship,reapply_after,match_met,match_total,ban_id
hr_interview_responses:scorer_id,updated_at hr_interview_templates:updated_at hr_interviews:updated_at
hr_job_postings:updated_at,mode,seats,closes_at,commitment,reader_label
hr_transfer_requests:case_id,losing_answer,losing_by,losing_at,losing_reason,losing_by_hr,gaining_answer,gaining_by,gaining_at,gaining_reason,gaining_by_hr
intel_bulletins:subject_id,subject_kind,subject_handle,filed_at,renewals,renewals_unsighted,last_renewed_at,last_renewed_by,indefinite_flagged_at,source_feed_id
intel_reports:subject_id,record_kind,origin,review_state,sureness,suggested_level,accepted_at,rejected_at,rejected_reason,withdrawn_at,weightless,carried_threat,place_text,occurred_at,task_id,ends_at,accepted_by,rejected_by,platform_location_id,request_id,bulletin_id,source_organization_id,arrived_at
marketplace_contract_considerations:qm_catalog_id,commodity_id marketplace_contract_milestones:quantity,amount_uec,delivered_at,received_at,unwound_at
marketplace_contracts:seller_org_id,buyer_org_id,seller_is_org,buyer_is_org,listing_org_id,seller_account_id,buyer_account_id,qm_inventory_id,blueprint_id,seller_org_name,buyer_org_name,desk_told_at
marketplace_listing_considerations:qm_catalog_id,commodity_id
marketplace_listings:visibility,by_org,listed_by_id,account_id,qm_inventory_id,blueprint_id,lead_time_days,build_capacity,buyer_supplies_note,platform_location_id,review_hidden_at,expiry_warned_at,gone_closed_at
marketplace_ratings:ratee_org_id
marketplace_reports:reporter_org_id,queue,listing_org_id,decision_words,decided_by_user_id,escalated_by_user_id,decided_at,escalated_at
notifications:kind,category,source,source_id,resolved_at,resolved_by,voice operation_aar_entries:assignee_id,done_by,done_at
operation_log_entries:section operation_logistics:fulfilled_by_org_id
operation_ship_slots:fleet_booking_id,live_status,ask_first,required_certification_id,left_live_booking_ids
operations:settle_ready_at,settled_at,settled_by,situation,debrief_locks_at,closed_spans,split_basis,closed_hulls,series_id,series_seq,series_detached_at,discord_start_notice_channel_id,discord_start_notice_message_id
organization_ban_appeals:case_id organization_bans:subject_deleted_at personnel_positions:updated_at,unit_id,min_rank_id,want,advertise
push_subscriptions:user_agent quartermaster_inventory_movements:era_id,related_contract_id,related_stage_id
quartermaster_issuances:operation_uuid,decline_reason,declined_at,wiped_era_id,last_chased_at,chase_count,blueprint_request_id,unit_ask_id
quartermaster_locations:platform_location_id,archived_at,archived_by_id,user_ship_id rank_mappings:written_by ranks:abbreviation
request_responders:created_at,element_id,crew_callsign security_events:ts,ip_source
service_requests:notes,discord_message_id,door,queued_reason,stood_down_reason,operation_id,triaged_at,accepted_at,closed_at,rating_dismissed_at,partner_org_id,partner_stamped_at
status_history:client_visible treasury_accounts:game_handle,drift_checked_at,drift_seen_at,drift_cached,drift_computed,first_run
treasury_ledger_entries:category,source,source_id,operation_uuid,finished_request_id user_certifications:reviewed_at,reviewed_by,announced_at
user_commendations:operation_uuid,reputation_value user_hr_position_history:assigned_by,reason,position_label
user_ships:updated_at,claim_level,condition,berth_id,cover_until,cover_lti,cover_told,org_owned,lent_out,in_storage,archived_at,archived_by,archive_reason,insurance_opened_at,insurance_due_at
users:last_active_at,avatar_refreshed_at,home_layout,release_seen_version,departed_at,departed_by_id,departed_reason,clearance_reviewed_at,former_member_no
warehouse_catalog:platform_commodity_id,price_per_unit_uec,price_set_at warehouse_movements:era_id,related_stage_id
warehouse_requests:approved_quantity,requester_org_id,requester_label,alliance_term_id,blueprint_request_id
warehouse_stock:min_level,min_level_set_by_id,min_level_set_at
warrants:severity,instruction,review_due_at,review_flagged_at,closed_at,closed_by,closed_reason,classification_level,subject_id,source_label
wiki_pages:template,summary,cover_image_url,facts,doctrine_status,checked_at,checked_by_id,reading_minutes,excerpt,word_count,search_tsv,helped_count,stale_count,stale_told_at,show_in_help,help_screen,help_answers', '\s+') n ON split_part(n, ':', 1) = c.relname
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ANY (regexp_split_to_array(current_setting('myrsi.old_tables'), '\s+'))
   AND (a.attname = 'organization_id' OR a.attname = ANY (string_to_array(split_part(n, ':', 2), ',')));
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'MyRSI 16 needs names your own columns already use: %. Rename or remove yours, then run this again. Nothing was changed.', v;
 END IF;
 SELECT string_agg(format('%I', c.relname), ', ' ORDER BY c.relname) INTO v FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind NOT IN ('r', 'v') AND c.relkind <> 'i' AND c.relkind <> 'S'
   AND c.relname = ANY (regexp_split_to_array(current_setting('myrsi.old_tables'), '\s+'));
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'These are not the plain tables MyRSI made: %. Nothing was changed.', v;
 END IF;
END $$;

-- The old tables step aside, whole, into a schema nobody but the owner of the database can open
DO $$
DECLARE
 r record;
 v text;
 v_public oid := 'public'::regnamespace;
 v_private oid := to_regnamespace('private');
 v_old text[] := regexp_split_to_array(current_setting('myrsi.old_tables'), '\s+');
 v_fns text[] := regexp_split_to_array(current_setting('myrsi.old_functions'), '\s+');
BEGIN
 BEGIN
  FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = v_public AND c.relkind = 'r' AND c.relname = ANY (v_old) ORDER BY 1 LOOP
   EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', r.relname);
  END LOOP;
 EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
  RAISE EXCEPTION 'Something is using the database right now, most likely your MyRSI server. Stop it, wait a minute and run this again. Nothing was changed.';
 END;

 CREATE SCHEMA before_v16;
 REVOKE ALL ON SCHEMA before_v16 FROM PUBLIC, anon, authenticated;
 CREATE TABLE before_v16.upgrade_info (made_at timestamptz NOT NULL DEFAULT now(), from_version text, to_version text, bytes bigint, kept boolean NOT NULL DEFAULT true, notes text[] NOT NULL DEFAULT '{}');
 -- What the undo file replays: 1 before the new tables go, 2 once the old ones are back
 CREATE TABLE before_v16.undo_steps (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, phase int NOT NULL, sql text NOT NULL);
 -- A step of the second kind. One about something of yours (p_own names it) stops nothing: the undo says at its end what did not come back,
 -- and a link that no longer fits comes back unchecked (p_loose)
 CREATE FUNCTION before_v16.step(p_sql text, p_own text DEFAULT NULL, p_loose text DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO before_v16.undo_steps (phase, sql) SELECT 2, CASE WHEN p_own IS NULL THEN p_sql ELSE format('DO %L', 'BEGIN ' || p_sql || '; EXCEPTION '
   || coalesce('WHEN foreign_key_violation THEN ' || p_loose || format(s, 'myrsi.unchecked', p_own), '') || 'WHEN OTHERS THEN ' || format(s, 'myrsi.not_back', p_own) || 'END') END
   FROM (SELECT ' PERFORM set_config(%1$L, concat_ws(E''\n'', nullif(current_setting(%1$L, true), ''''), %2$L), true); ') x (s) $f$;
 CREATE TABLE before_v16.moved (kind text NOT NULL, name text NOT NULL, args text, home text NOT NULL);
 CREATE TABLE before_v16.made (kind text NOT NULL, name text NOT NULL, home text NOT NULL);
 -- Your own additions, put back on the new tables at the end
 CREATE TABLE before_v16.yours (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL, on_table text, name text NOT NULL, sql text NOT NULL);
 ALTER TABLE before_v16.upgrade_info ENABLE ROW LEVEL SECURITY;
 ALTER TABLE before_v16.undo_steps ENABLE ROW LEVEL SECURITY;
 ALTER TABLE before_v16.moved ENABLE ROW LEVEL SECURITY;
 ALTER TABLE before_v16.made ENABLE ROW LEVEL SECURITY;
 ALTER TABLE before_v16.yours ENABLE ROW LEVEL SECURITY;
 -- A trigger's text does not say that it was switched off
 CREATE FUNCTION before_v16.trigger_state(p oid) RETURNS text LANGUAGE sql AS $f$ SELECT coalesce('; ALTER TABLE ' || tgrelid::regclass || CASE tgenabled WHEN 'D' THEN ' DISABLE' WHEN 'R' THEN ' ENABLE REPLICA' WHEN 'A' THEN ' ENABLE ALWAYS' END || ' TRIGGER ' || quote_ident(tgname), '') FROM pg_trigger WHERE oid = p $f$;

 EXECUTE 'SELECT value #>> ''{}'' FROM public.settings WHERE key = ''schema_version'' LIMIT 1' INTO v;
 -- A very large database keeps no safety copy: there may be no room for two
 INSERT INTO before_v16.upgrade_info (from_version, to_version, bytes, kept)
 SELECT coalesce(nullif(v, ''), '15.0.0-open'), '16.0.10-open', b, b <= 209715200 FROM (SELECT sum(pg_total_relation_size(c.oid)) AS b FROM pg_class c WHERE c.relnamespace = v_public AND c.relname = ANY (v_old) AND c.relkind = 'r') x;

 -- How the database handed out rights before, so that it can again
 INSERT INTO before_v16.undo_steps (phase, sql)
 SELECT 2, format('ALTER DEFAULT PRIVILEGES %sREVOKE ALL ON %s FROM PUBLIC, anon, authenticated, service_role', s.s, k.k)
  FROM (VALUES ('IN SCHEMA public '), ('IN SCHEMA private ')) s(s), (VALUES ('TABLES'), ('SEQUENCES'), ('ROUTINES')) k(k) WHERE s.s LIKE '%public%' OR v_private IS NOT NULL;
 PERFORM before_v16.step(format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT %s ON %s TO %s%s', n.nspname, string_agg(a.privilege_type, ', '), k.k,
   CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END), CASE WHEN a.grantee NOT IN (0, 'anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole) THEN 'the login ' || a.grantee::regrole END)
  FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace JOIN (VALUES ('r', 'TABLES'), ('S', 'SEQUENCES'), ('f', 'ROUTINES')) k(c, k) ON k.c = d.defaclobjtype::text
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE d.defaclrole = current_user::regrole AND n.nspname IN ('public', 'private') AND a.grantee <> d.defaclrole GROUP BY n.nspname, k.k, a.grantee, a.is_grantable;
 IF NOT EXISTS (SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclrole = current_user::regrole AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f')
  OR EXISTS (SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclrole = current_user::regrole AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f' AND a.grantee = 0) THEN
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (2, 'ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON ROUTINES TO PUBLIC');
 END IF;
 PERFORM before_v16.step(format('GRANT CREATE ON SCHEMA public TO %s', CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END))
  FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a WHERE n.oid = v_public AND a.privilege_type = 'CREATE' AND a.grantee IN (0, 'anon'::regrole, 'authenticated'::regrole);
 IF v_private IS NULL THEN
  INSERT INTO before_v16.made VALUES ('schema', 'private', '');
 ELSE
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (2, 'REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role');
  PERFORM before_v16.step(format('GRANT %s ON SCHEMA private TO %s', string_agg(a.privilege_type, ', '), CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END), CASE WHEN a.grantee NOT IN (0, 'anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole) THEN 'the login ' || a.grantee::regrole END)
   FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a WHERE n.oid = v_private AND a.grantee <> n.nspowner GROUP BY a.grantee;
 END IF;
 INSERT INTO before_v16.undo_steps (phase, sql)
 SELECT 2, format('UPDATE storage.buckets SET public = %L, file_size_limit = %L, allowed_mime_types = %L WHERE id = %L', b.public, b.file_size_limit, b.allowed_mime_types, b.id)
  FROM storage.buckets b WHERE b.id IN ('org-public-media', 'org-media', 'platform-media');

 -- Live updates come from the MyRSI server now, not from the database
 INSERT INTO before_v16.undo_steps (phase, sql)
 SELECT 2, 'DO $p$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = ''supabase_realtime'') THEN CREATE PUBLICATION supabase_realtime; END IF; END $p$' FROM pg_publication WHERE pubname = 'supabase_realtime';
 FOR r IN SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = ANY (v_old) LOOP
  BEGIN
   EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', r.tablename);
  EXCEPTION WHEN OTHERS THEN
   -- It sends out every table there is, or is not ours to change
   RAISE EXCEPTION 'Supabase still sends the table "%" out live. In Supabase open Database, Publications, turn off supabase_realtime for all tables, then run this again. Nothing was changed.', r.tablename;
  END;
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (2, format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', r.tablename));
 END LOOP;
 FOR r IN SELECT * FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname IN ('rt_recv_op_board', 'rt_recv_org_channels') LOOP
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (2, format('DROP POLICY IF EXISTS %I ON realtime.messages', r.policyname)), (2, format('CREATE POLICY %I ON realtime.messages AS %s FOR %s TO %s%s%s', r.policyname, r.permissive, r.cmd,
   (SELECT string_agg(quote_ident(x), ', ') FROM unnest(r.roles) x), ' USING (' || r.qual || ')', ' WITH CHECK (' || r.with_check || ')'));
  EXECUTE format('DROP POLICY %I ON realtime.messages', r.policyname);
 END LOOP;

 -- Your own columns, rules, indexes and triggers on MyRSI's tables
 INSERT INTO before_v16.yours (kind, on_table, name, sql)
 SELECT 'column', c.relname, a.attname, format('ALTER TABLE public.%I ADD COLUMN %I %s%s%s', c.relname, a.attname, format_type(a.atttypid, a.atttypmod),
   CASE WHEN a.attgenerated <> '' THEN ' GENERATED ALWAYS AS (' || pg_get_expr(d.adbin, d.adrelid) || ') STORED' WHEN d.adbin IS NOT NULL THEN ' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid) ELSE '' END,
   CASE WHEN a.attnotnull AND d.adbin IS NOT NULL THEN ' NOT NULL' ELSE '' END)
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
  WHERE c.relnamespace = v_public AND c.relkind = 'r' AND c.relname = ANY (v_old) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY c.relname, a.attnum;
 INSERT INTO before_v16.yours (kind, on_table, name, sql)
 SELECT 'rule', c.relname, k.conname, format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', c.relname, k.conname, pg_get_constraintdef(k.oid))
  FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
  WHERE c.relnamespace = v_public AND c.relkind = 'r' AND c.relname = ANY (v_old) AND k.contype IN ('p', 'u', 'c', 'f', 'x')
   AND c.relname || '.' || k.conname <> ALL (regexp_split_to_array(current_setting('myrsi.old_rules'), '\s+')) ORDER BY position(k.contype::text IN 'pucxf'), 2, 3;
 INSERT INTO before_v16.yours (kind, on_table, name, sql)
 SELECT 'index', t.relname, c.relname, pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid
  WHERE t.relnamespace = v_public AND t.relname = ANY (v_old) AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
   AND t.relname || '.' || c.relname <> ALL (regexp_split_to_array(current_setting('myrsi.old_rules'), '\s+')) ORDER BY 2, 3;
 INSERT INTO before_v16.yours (kind, on_table, name, sql)
 SELECT 'trigger', c.relname, t.tgname, pg_get_triggerdef(t.oid) || before_v16.trigger_state(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  WHERE NOT t.tgisinternal AND c.relnamespace = v_public AND c.relname = ANY (v_old) ORDER BY 2, 3;
 -- Your own tables that point at MyRSI's, or use its functions: the link is untied here and tied again to the new one
 FOR r IN SELECT k.conrelid::regclass::text AS t, k.conname, pg_get_constraintdef(k.oid) AS def FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class f ON f.oid = k.confrelid
   WHERE k.contype = 'f' AND k.conparentid = 0 AND f.relnamespace = v_public AND f.relname = ANY (v_old) AND NOT (c.relnamespace = v_public AND c.relname = ANY (v_old)) LOOP
  INSERT INTO before_v16.yours (kind, on_table, name, sql) VALUES ('link', r.t, r.conname, format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.t, r.conname, r.def));
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (1, format('ALTER TABLE IF EXISTS %s DROP CONSTRAINT IF EXISTS %I', r.t, r.conname));
  v := format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.t, r.conname, r.def);
  PERFORM before_v16.step(v, r.t || '.' || r.conname, v || ' NOT VALID;');
  BEGIN
   EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname);
  EXCEPTION WHEN insufficient_privilege THEN
   RAISE EXCEPTION '"%" belongs to another database role and is tied to MyRSI''s tables, so this file may not change it. Remove it or make it your own, then run this again. Nothing was changed.', r.t;
  END;
 END LOOP;
 FOR r IN SELECT t.tgrelid::regclass::text AS t, t.tgname, pg_get_triggerdef(t.oid) || before_v16.trigger_state(t.oid) AS def FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE NOT t.tgisinternal AND t.tgparentid = 0 AND p.pronamespace IN (v_public, v_private) AND p.proname = ANY (v_fns) AND NOT (c.relnamespace = v_public AND c.relname = ANY (v_old)) LOOP
  INSERT INTO before_v16.yours (kind, on_table, name, sql) VALUES ('link', r.t, r.tgname, r.def);
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (1, format('DROP TRIGGER IF EXISTS %I ON %s', r.tgname, r.t));
  PERFORM before_v16.step(r.def, r.t || '.' || r.tgname);
  BEGIN
   EXECUTE format('DROP TRIGGER %I ON %s', r.tgname, r.t);
  EXCEPTION WHEN insufficient_privilege THEN
   RAISE EXCEPTION '"%" belongs to another database role and is tied to MyRSI''s tables, so this file may not change it. Remove it or make it your own, then run this again. Nothing was changed.', r.t;
  END;
 END LOOP;

 -- Your own views of MyRSI's tables, and views of those
 FOR r IN WITH RECURSIVE up AS (
    SELECT c.oid FROM pg_class c WHERE c.relnamespace = v_public AND c.relname = ANY (v_old) AND c.relkind IN ('r', 'v')
    UNION SELECT w.ev_class FROM up JOIN pg_depend d ON d.refobjid = up.oid AND d.refclassid = 'pg_class'::regclass AND d.classid = 'pg_rewrite'::regclass JOIN pg_rewrite w ON w.oid = d.objid WHERE w.ev_class <> up.oid
   ) SELECT c.oid, c.relkind, c.relname, c.relnamespace::regnamespace::text AS s, c.reloptions FROM up JOIN pg_class c ON c.oid = up.oid
     WHERE c.relkind IN ('v', 'm') AND NOT (c.relnamespace = v_public AND c.relname = ANY (v_old)) ORDER BY c.oid LOOP
  IF r.relkind = 'm' OR r.s <> 'public' THEN
   RAISE EXCEPTION 'The view "%.%" is your own and reads MyRSI''s tables in a way this file cannot carry over. Drop it, run this again, then make it anew. Nothing was changed.', r.s, r.relname;
  END IF;
  INSERT INTO before_v16.yours (kind, name, sql) VALUES ('view', r.relname, format('CREATE VIEW public.%I%s AS %s', r.relname, ' WITH (' || array_to_string(r.reloptions, ', ') || ')', pg_get_viewdef(r.oid)));
  INSERT INTO before_v16.undo_steps (phase, sql) VALUES (1, format('ALTER VIEW IF EXISTS public.%I SET SCHEMA undone_v16', r.relname));
  INSERT INTO before_v16.moved VALUES ('view', r.relname, NULL, 'public');
 END LOOP;
 -- Moved only once every one of them is written down: a view of a view would name the moved one
 FOR r IN SELECT name FROM before_v16.moved WHERE kind = 'view' LOOP
  BEGIN
   EXECUTE format('ALTER VIEW public.%I SET SCHEMA before_v16', r.name);
  EXCEPTION WHEN insufficient_privilege THEN
   RAISE EXCEPTION '"%" belongs to another database role and is tied to MyRSI''s tables, so this file may not change it. Remove it or make it your own, then run this again. Nothing was changed.', r.name;
  END;
 END LOOP;

 FOR r IN SELECT c.relname, c.relkind FROM pg_class c WHERE c.relnamespace = v_public AND c.relkind IN ('r', 'v') AND c.relname = ANY (v_old) ORDER BY c.relkind, 1 LOOP
  EXECUTE format('ALTER %s public.%I SET SCHEMA before_v16', CASE r.relkind WHEN 'v' THEN 'VIEW' ELSE 'TABLE' END, r.relname);
  INSERT INTO before_v16.moved VALUES (CASE r.relkind WHEN 'v' THEN 'view' ELSE 'table' END, r.relname, NULL, 'public');
 END LOOP;
 -- A type only 15.x used
 FOR r IN SELECT t.typname FROM pg_type t WHERE t.typnamespace = v_public AND t.typtype = 'e' AND t.typname = ANY (regexp_split_to_array('fleet_group_type', '\s+')) LOOP
  EXECUTE format('ALTER TYPE public.%I SET SCHEMA before_v16', r.typname);
  INSERT INTO before_v16.moved VALUES ('type', r.typname, NULL, 'public');
 END LOOP;
 FOR r IN SELECT p.oid, p.proname, n.nspname, pg_get_function_identity_arguments(p.oid) AS args FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.pronamespace IN (v_public, v_private) AND p.prokind = 'f' AND p.proname = ANY (v_fns) ORDER BY 2, 4 LOOP
  EXECUTE format('ALTER FUNCTION %I.%I(%s) SET SCHEMA before_v16', r.nspname, r.proname, r.args);
  INSERT INTO before_v16.moved VALUES ('function', r.proname, r.args, r.nspname);
 END LOOP;
END $$;

DROP FUNCTION before_v16.trigger_state(oid);

-- Helpers of this file alone. They go at the end
CREATE FUNCTION before_v16.note(p text) RETURNS void LANGUAGE sql AS $$ UPDATE before_v16.upgrade_info SET notes = notes || p WHERE p IS NOT NULL $$;
CREATE FUNCTION before_v16.note(p_n bigint, p_one text, p_many text) RETURNS void LANGUAGE sql AS $$ SELECT before_v16.note(CASE WHEN p_n = 1 THEN '1 ' || p_one WHEN p_n > 1 THEN p_n || ' ' || p_many END) $$;
-- Where the whole of something shortened or left out can still be read
CREATE FUNCTION before_v16.kept_where() RETURNS text LANGUAGE sql STABLE AS $$ SELECT CASE WHEN kept THEN 'in the safety copy, for about a month' ELSE 'only in your own backup' END FROM before_v16.upgrade_info $$;
CREATE FUNCTION before_v16.named(p text[]) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT array_to_string(p[1:30], ', ') || CASE WHEN cardinality(p) > 30 THEN ' and ' || cardinality(p) - 30 || ' more' ELSE '' END $$;

-- Anything outside a schema that still leans on something in it
CREATE FUNCTION before_v16.leaners(p_schema text) RETURNS text LANGUAGE sql SET search_path = '' AS $$
 WITH inside AS (
  SELECT 'pg_class'::regclass AS c, oid AS o FROM pg_class WHERE relnamespace = to_regnamespace(p_schema)
  UNION ALL SELECT 'pg_type'::regclass, oid FROM pg_type WHERE typnamespace = to_regnamespace(p_schema)
  UNION ALL SELECT 'pg_proc'::regclass, oid FROM pg_proc WHERE pronamespace = to_regnamespace(p_schema)
 ), leans AS (
  SELECT DISTINCT d.classid, d.objid, d.objsubid FROM pg_depend d JOIN inside i ON i.c = d.refclassid AND i.o = d.refobjid
  WHERE d.deptype IN ('n', 'a') AND NOT EXISTS (SELECT 1 FROM inside x WHERE x.c = d.classid AND x.o = d.objid)
 )
 SELECT string_agg(DISTINCT pg_describe_object(l.classid, l.objid, 0), '; ') FROM leans l
  LEFT JOIN pg_attrdef ad ON l.classid = 'pg_attrdef'::regclass AND ad.oid = l.objid
  LEFT JOIN pg_constraint k ON l.classid = 'pg_constraint'::regclass AND k.oid = l.objid
  LEFT JOIN pg_trigger t ON l.classid = 'pg_trigger'::regclass AND t.oid = l.objid
  LEFT JOIN pg_policy p ON l.classid = 'pg_policy'::regclass AND p.oid = l.objid
  LEFT JOIN pg_rewrite w ON l.classid = 'pg_rewrite'::regclass AND w.oid = l.objid
  LEFT JOIN pg_index i ON l.classid = 'pg_class'::regclass AND i.indexrelid = l.objid
  LEFT JOIN pg_class o ON o.oid = coalesce(ad.adrelid, nullif(k.conrelid, 0), t.tgrelid, p.polrelid, w.ev_class, i.indrelid)
  WHERE coalesce(o.relnamespace, 0) <> to_regnamespace(p_schema) AND l.classid <> 'pg_namespace'::regclass
   AND NOT (l.classid = 'pg_class'::regclass AND EXISTS (SELECT 1 FROM pg_class tt WHERE tt.oid = l.objid AND tt.relkind = 't'))
   AND NOT EXISTS (SELECT 1 FROM pg_class tt JOIN pg_index ti ON ti.indrelid = tt.oid WHERE tt.relkind = 't' AND ti.indexrelid = l.objid)
$$;

DO $$
DECLARE v text := before_v16.leaners('before_v16');
BEGIN
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'You added things to this database that lean on MyRSI''s own tables in a way this file cannot carry over: %. Remove them, run this again, then make them anew. Nothing was changed.', left(v, 800);
 END IF;
END $$;

-- Nothing made from here on can be reached with the public key: only the MyRSI server, with its secret key, gets in.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;
-- reset_db.sql of 15.x lets everybody make things in "public". Nobody but the owner needs to
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON ROUTINES TO service_role;
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT EXECUTE ON ROUTINES TO service_role;

-- Types both versions share stay as they are
CREATE FUNCTION before_v16.need_type(p_name text, p_labels text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_have text[];
BEGIN
 IF to_regtype(format('public.%I', p_name)) IS NULL THEN
  EXECUTE format('CREATE TYPE public.%I AS ENUM (%s)', p_name, (SELECT string_agg(quote_literal(l), ',' ORDER BY o) FROM unnest(p_labels) WITH ORDINALITY u(l, o)));
  INSERT INTO before_v16.made VALUES ('type', format('%I', p_name), 'public');
  RETURN;
 END IF;
 SELECT array_agg(enumlabel::text) INTO v_have FROM pg_enum WHERE enumtypid = to_regtype(format('public.%I', p_name));
 IF v_have IS NULL OR NOT v_have @> p_labels THEN
  RAISE EXCEPTION 'The type "%" in your database is not the one MyRSI made. Rename or remove yours, then run this again. Nothing was changed.', p_name;
 END IF;
END $$;

SELECT before_v16.need_type('alliance_status', '{"Pending","Active","Dissolved"}');
SELECT before_v16.need_type('alliance_type', '{"Alliance","Rivalry","Neutral"}');
SELECT before_v16.need_type('announcement_type', '{"Information","Warning","Danger"}');
SELECT before_v16.need_type('application_status', '{"Applied","Screening","Interviewing","On Hold","Offered","Rejected","Accepted","Hired","Withdrawn"}');
SELECT before_v16.need_type('conduct_record_type', '{"Commendation","Observation","Counseling","Warning","Infraction"}');
SELECT before_v16.need_type('intel_subject_type', '{"Person","Organization"}');
SELECT before_v16.need_type('intel_threat_level', '{"None","Low","Medium","High","Critical"}');
SELECT before_v16.need_type('job_posting_status', '{"Draft","Open","Closed","Filled"}');
SELECT before_v16.need_type('location_type', '{"System","Planet","Moon","Station","Facility"}');
SELECT before_v16.need_type('operation_status', '{"Planning","Scheduled","Active","Concluded"}');
SELECT before_v16.need_type('operation_type', '{"PvP","PvE","Non-Combat","Training","Social","Mixed"}');
SELECT before_v16.need_type('service_request_status', '{"Submitted","Triaged","Accepted","In-Progress","Success","Failed","Cancelled","Refused","Aborted","GameError"}');
SELECT before_v16.need_type('ship_status', '{"Active","Stored","Damaged","Lent","Sold"}');
SELECT before_v16.need_type('threat_level', '{"None","Low","Medium","High","Critical","PVP"}');
SELECT before_v16.need_type('transfer_request_status', '{"Pending","Approved","Denied","Cancelled"}');
SELECT before_v16.need_type('urgency_level', '{"Low","Medium","High","Critical"}');
SELECT before_v16.need_type('warrant_action', '{"Caution","High Caution","Extreme Caution"}');
SELECT before_v16.need_type('warrant_status', '{"Active","Claimed","Cancelled","Standing"}');

SET LOCAL search_path = public, pg_temp;
SET LOCAL check_function_bodies = off;

-- Tables. Every one has row level security on; nothing but the MyRSI server reads or writes them.
CREATE TABLE academy_course_instructors (
id bigint GENERATED ALWAYS AS IDENTITY,
course_id uuid NOT NULL,
user_id int NOT NULL,
assigned_by int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_course_instructors ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_course_requirements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
course_id uuid NOT NULL,
kind text NOT NULL,
certification_id int,
specialisation_id int,
tenure_days int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_course_requirements ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_course_reviews (
id bigint GENERATED BY DEFAULT AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
course_id uuid NOT NULL,
decision text NOT NULL,
note text,
reviewed_by int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_course_reviews ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_course_watches (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
course_id uuid NOT NULL,
session_id uuid,
user_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_course_watches ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_courses (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
title text NOT NULL,
description text,
icon text,
image_url text,
status text DEFAULT 'draft' NOT NULL,
access text DEFAULT 'gated' NOT NULL,
certification_id int,
created_by int NOT NULL,
approved_by int,
published_at timestamptz,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
delivery text DEFAULT 'cohort' NOT NULL,
unit_id int,
min_rank_id int);
ALTER TABLE academy_courses ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_enrollment_requests (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
session_id uuid NOT NULL,
student_id int NOT NULL,
status text DEFAULT 'pending' NOT NULL,
message text,
decided_by int,
decision_reason text,
decided_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_enrollment_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_enrollments (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
session_id uuid NOT NULL,
student_id int NOT NULL,
source text DEFAULT 'assigned' NOT NULL,
status text DEFAULT 'enrolled' NOT NULL,
assigned_by int,
recommended_by int,
recommended_at timestamptz,
certified_by int,
completed_at timestamptz,
enrolled_at timestamptz DEFAULT now() NOT NULL,
rsvp text,
rsvp_at timestamptz,
attendance text,
present_minutes smallint,
attendance_by int,
attendance_at timestamptz,
awarded_at timestamptz,
awarded_by int);
ALTER TABLE academy_enrollments ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_lesson_notes (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
lesson_id bigint NOT NULL,
body text NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_lesson_notes ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_lesson_outcomes (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
lesson_id bigint NOT NULL,
outcome_id bigint NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_lesson_outcomes ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_lesson_progress (
id bigint GENERATED ALWAYS AS IDENTITY,
enrollment_id uuid NOT NULL,
lesson_id bigint NOT NULL,
completed_by int NOT NULL,
completed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_lesson_progress ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_lessons (
id bigint GENERATED ALWAYS AS IDENTITY,
module_id bigint NOT NULL,
title text NOT NULL,
content text,
video_url text,
sort_order int DEFAULT 0 NOT NULL,
estimated_minutes int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_lessons ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_modules (
id bigint GENERATED ALWAYS AS IDENTITY,
course_id uuid NOT NULL,
title text NOT NULL,
description text,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_modules ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_outcome_results (
id bigint GENERATED ALWAYS AS IDENTITY,
enrollment_id uuid NOT NULL,
outcome_id bigint NOT NULL,
verdict text DEFAULT 'not_yet_competent' NOT NULL,
assessed_by int NOT NULL,
assessed_at timestamptz DEFAULT now() NOT NULL,
note text);
ALTER TABLE academy_outcome_results ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_outcomes (
id bigint GENERATED ALWAYS AS IDENTITY,
course_id uuid NOT NULL,
title text NOT NULL,
description text,
sort_order int DEFAULT 0 NOT NULL,
required bool DEFAULT true NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_outcomes ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_session_instructors (
id bigint GENERATED ALWAYS AS IDENTITY,
session_id uuid NOT NULL,
user_id int NOT NULL,
assigned_by int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE academy_session_instructors ENABLE ROW LEVEL SECURITY;
CREATE TABLE academy_sessions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
course_id uuid NOT NULL,
title text NOT NULL,
status text DEFAULT 'scheduled' NOT NULL,
starts_at timestamptz,
ends_at timestamptz,
location text,
capacity int,
enrollment_open bool DEFAULT true NOT NULL,
created_by int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
is_implicit bool DEFAULT false NOT NULL,
reminded_at timestamptz,
nudged_at timestamptz);
ALTER TABLE academy_sessions ENABLE ROW LEVEL SECURITY;
CREATE TABLE access_asks (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
member_id int NOT NULL,
ask_key text NOT NULL,
reason text NOT NULL,
status text DEFAULT 'open' NOT NULL,
decline_words text,
decided_by int,
created_at timestamptz DEFAULT now() NOT NULL,
closed_at timestamptz);
ALTER TABLE access_asks ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_member_lines (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
partner_org_id uuid NOT NULL,
alliance_id uuid,
line text NOT NULL,
set_by int,
set_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_member_lines ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_partner_clients (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
partner_org_id uuid NOT NULL,
marked_by int,
marked_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_partner_clients ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_peer_directory_cache (
peer_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
roster jsonb,
fleet jsonb,
synced_at timestamptz);
ALTER TABLE alliance_peer_directory_cache ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_peers (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
label text NOT NULL,
base_url text NOT NULL,
peer_org_name text,
peer_org_tag text,
peer_icon_url text,
peer_blurb text,
profile_fetched_at timestamptz,
status alliance_status DEFAULT 'Pending'::alliance_status NOT NULL,
type alliance_type DEFAULT 'Alliance'::alliance_type NOT NULL,
inbound_max_clearance int DEFAULT 0 NOT NULL,
outbound_max_clearance int DEFAULT 0 NOT NULL,
channels jsonb DEFAULT '{}'::jsonb NOT NULL,
outbound_key_enc text,
inbound_key_id uuid,
pairing_state text DEFAULT 'idle' NOT NULL,
entered_peer_code_enc text,
entered_peer_code_expires timestamptz,
handshake_nonce text,
handshake_expires timestamptz,
is_local_initiator bool,
last_contact_at timestamptz,
revoked_at timestamptz,
sync_health text DEFAULT 'unknown' NOT NULL,
sync_failures int DEFAULT 0 NOT NULL,
sync_last_ok_at timestamptz,
sync_next_attempt_at timestamptz,
sync_alert text,
intel_synced_at timestamptz,
intel_markers_missing text[] DEFAULT '{}'::text[] NOT NULL,
ops_synced_at timestamptz);
ALTER TABLE alliance_peers ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_records_deleted (
partner_id uuid NOT NULL,
record text NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL);
ALTER TABLE alliance_records_deleted ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_share_ledger (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
partner_org_id uuid NOT NULL,
alliance_id uuid,
api_key_id uuid,
record_kind text NOT NULL,
record_id uuid NOT NULL,
level int NOT NULL,
outcome text NOT NULL,
reason text,
at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_share_ledger ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_shared_certifications (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
certification_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_shared_certifications ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_sharing (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
alliance_id uuid,
partner_org_id uuid NOT NULL,
send_advisories bool DEFAULT true NOT NULL,
send_reports bool DEFAULT true NOT NULL,
send_bulletins bool DEFAULT false NOT NULL,
send_places bool DEFAULT false NOT NULL,
report_words text[] DEFAULT ARRAY['hostile', 'watch'] NOT NULL,
ceiling smallint DEFAULT 0 NOT NULL,
state text DEFAULT 'unsigned' NOT NULL,
inherited bool DEFAULT false NOT NULL,
signed_by int,
signed_at timestamptz,
withdrawn_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_sharing ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_term_pages (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
term_id uuid NOT NULL,
page_id uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_term_pages ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_term_stockrooms (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
term_id uuid NOT NULL,
location_id bigint NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE alliance_term_stockrooms ENABLE ROW LEVEL SECURITY;
CREATE TABLE alliance_terms (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
alliance_id uuid NOT NULL,
partner_org_id uuid NOT NULL,
kind text NOT NULL,
body text,
ceiling smallint,
state text DEFAULT 'proposed' NOT NULL,
inherited bool DEFAULT false NOT NULL,
proposed_by int,
proposed_at timestamptz DEFAULT now() NOT NULL,
decided_at timestamptz,
dropped_by_org uuid,
dropped_at timestamptz);
ALTER TABLE alliance_terms ENABLE ROW LEVEL SECURITY;
CREATE TABLE announcements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
publish_date timestamptz DEFAULT now() NOT NULL,
title text NOT NULL,
body text NOT NULL,
author text NOT NULL,
type announcement_type NOT NULL,
audience text[] NOT NULL,
expiry_date timestamptz);
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
CREATE TABLE api_keys (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
label text NOT NULL,
key_hash text NOT NULL,
last_used_at timestamptz,
expires_at timestamptz,
revoked_at timestamptz,
revoked_by int,
scopes text[] DEFAULT ARRAY['feed'] NOT NULL,
created_by int,
alliance_id uuid,
revoked_reason text,
key_prefix text);
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
CREATE TABLE blueprint_materials (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
blueprint_id bigint NOT NULL,
qm_catalog_id bigint,
platform_commodity_id bigint,
quantity int NOT NULL,
sort_order int DEFAULT 0 NOT NULL);
ALTER TABLE blueprint_materials ENABLE ROW LEVEL SECURITY;
CREATE TABLE blueprint_requests (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
requester_id int NOT NULL,
crafter_id int,
blueprint_id bigint,
qm_catalog_id bigint,
item_name text NOT NULL,
quantity int DEFAULT 1 NOT NULL,
materials_note text,
offer_price_uec bigint,
status text DEFAULT 'open' NOT NULL,
claimed_at timestamptz,
ready_at timestamptz,
delivered_at timestamptz,
completed_at timestamptz,
cancelled_at timestamptz,
cancel_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
marketplace_contract_id uuid,
marketplace_stage_id bigint);
ALTER TABLE blueprint_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE blueprints (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
owner_id int NOT NULL,
qm_catalog_id bigint,
item_name text NOT NULL,
category text,
notes text,
reference_url text,
offers_crafting bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE blueprints ENABLE ROW LEVEL SECURITY;
CREATE TABLE bot_interaction_claims (
interaction_id text NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
claimed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE bot_interaction_claims ENABLE ROW LEVEL SECURITY;
CREATE TABLE certifications (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name varchar NOT NULL,
description text,
icon text,
image_url text,
refresh_months smallint,
refresh_set_at timestamptz);
ALTER TABLE certifications ENABLE ROW LEVEL SECURITY;
CREATE TABLE clearance_history (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int,
admin_id int,
old_level_id int,
new_level_id int,
changes_description text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE clearance_history ENABLE ROW LEVEL SECURITY;
CREATE TABLE commendations (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name varchar NOT NULL,
description text,
icon text,
image_url text,
reputation_value int DEFAULT 0 NOT NULL,
ribbon text DEFAULT 'accent' NOT NULL,
catalogued bool DEFAULT true NOT NULL);
ALTER TABLE commendations ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_discord_links (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
enabled bool DEFAULT false NOT NULL,
application_id text NOT NULL,
public_key text NOT NULL,
guild_id text NOT NULL,
commands_rev int DEFAULT 0 NOT NULL,
keep_op_channels bool DEFAULT false NOT NULL,
state text DEFAULT 'connecting' NOT NULL,
last_heartbeat_at timestamptz,
reconnects int DEFAULT 0 NOT NULL,
last_close_code int,
told_lost_at timestamptz,
updated_at timestamptz DEFAULT now() NOT NULL,
updated_by int);
ALTER TABLE comms_discord_links ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_discord_voice (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
discord_user_id text NOT NULL,
channel_id text NOT NULL,
net_id uuid NOT NULL,
user_id int);
ALTER TABLE comms_discord_voice ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_log (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
at timestamptz DEFAULT now() NOT NULL,
kind text NOT NULL,
net_key text NOT NULL,
net_name text NOT NULL,
carrier text,
listen text,
actor_id int,
subject_id int,
reached int,
words text,
request_id varchar,
operation_id uuid,
session_id uuid,
from_net_name text);
ALTER TABLE comms_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_log_sessions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
net_key text NOT NULL,
opened_at timestamptz DEFAULT now() NOT NULL,
closed_at timestamptz,
last_line_at timestamptz DEFAULT now() NOT NULL,
discord_channel_id text,
discord_message_id text,
mirrored_through_at timestamptz,
mirrored_through_id uuid,
mirror_claimed_until timestamptz,
mirror_posts text[]);
ALTER TABLE comms_log_sessions ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_moves (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
batch_id uuid NOT NULL,
actor_id int,
target_user_id int NOT NULL,
room text NOT NULL,
net_name text NOT NULL,
from_room text,
reason text,
outcome text NOT NULL,
state text DEFAULT 'open' NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
expires_at timestamptz NOT NULL,
answered_at timestamptz);
ALTER TABLE comms_moves ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_net_access (
id bigint GENERATED BY DEFAULT AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
net_id uuid NOT NULL,
mode text NOT NULL,
preset text NOT NULL,
unit_id int,
permission text,
role_id int,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE comms_net_access ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_net_calls (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
room text NOT NULL,
net_name text NOT NULL,
sender_id int,
body text NOT NULL,
reached int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
expires_at timestamptz NOT NULL);
ALTER TABLE comms_net_calls ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_nets (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
scope text NOT NULL,
carrier text NOT NULL,
channel_slug text,
unit_id int,
operation_id uuid,
request_id varchar,
name text,
legacy_name text,
purpose text,
frequency text,
callsign text,
address text,
port int,
url text,
discord_channel_id text,
sort_order int DEFAULT 0 NOT NULL,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
discord_channel_ours bool DEFAULT false NOT NULL,
discord_note_message_id text);
ALTER TABLE comms_nets ENABLE ROW LEVEL SECURITY;
CREATE TABLE comms_voice_leases (
user_id int NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
room text NOT NULL,
listen text NOT NULL,
expires_at timestamptz NOT NULL);
ALTER TABLE comms_voice_leases ENABLE ROW LEVEL SECURITY;
CREATE TABLE conduct_records (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
type conduct_record_type NOT NULL,
reason text NOT NULL,
entered_by_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
withdrawn_at timestamptz,
withdrawn_by_id int,
case_id uuid,
judgment_id uuid);
ALTER TABLE conduct_records ENABLE ROW LEVEL SECURITY;
CREATE TABLE content_reports (
id bigint GENERATED ALWAYS AS IDENTITY,
content_type text NOT NULL,
content_id uuid NOT NULL,
content_org_id uuid,
content_author_id int,
reporter_id int NOT NULL,
reporter_org_id uuid NOT NULL,
reason_category text NOT NULL,
details text,
status text DEFAULT 'open' NOT NULL,
reviewed_at timestamptz,
reviewed_by_id uuid,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE content_reports ENABLE ROW LEVEL SECURITY;
CREATE TABLE cron_locks (
job_name text NOT NULL,
locked_until timestamptz DEFAULT now() NOT NULL,
locked_at timestamptz DEFAULT now() NOT NULL,
worker_id text DEFAULT '' NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE cron_locks ENABLE ROW LEVEL SECURITY;
CREATE TABLE diplomatic_conversation_claims (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
conversation_id uuid NOT NULL,
claimed_by int NOT NULL,
claimed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE diplomatic_conversation_claims ENABLE ROW LEVEL SECURITY;
CREATE TABLE diplomatic_events (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
target_org_id uuid NOT NULL,
event_type text NOT NULL,
actor_user_id int,
payload jsonb DEFAULT '{}'::jsonb NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE diplomatic_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE diplomatic_health_ratings (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
target_org_id uuid NOT NULL,
rating text,
set_by_user_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
reading text,
review_at timestamptz,
review_flagged_at timestamptz);
ALTER TABLE diplomatic_health_ratings ENABLE ROW LEVEL SECURITY;
CREATE TABLE diplomatic_messages (
id uuid DEFAULT gen_random_uuid() NOT NULL,
conversation_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
partner_org_id uuid NOT NULL,
sender_org_id uuid NOT NULL,
sender_user_id int NOT NULL,
sender_display_name text NOT NULL,
content text NOT NULL,
is_read bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE diplomatic_messages ENABLE ROW LEVEL SECURITY;
CREATE TABLE diplomatic_notes (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
target_org_id uuid NOT NULL,
author_user_id int NOT NULL,
content text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE diplomatic_notes ENABLE ROW LEVEL SECURITY;
CREATE TABLE diplomatic_reads (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
conversation_id uuid NOT NULL,
user_id int NOT NULL,
read_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE diplomatic_reads ENABLE ROW LEVEL SECURITY;
CREATE TABLE dossier_summaries (
target_id text NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
summary text NOT NULL,
generated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE dossier_summaries ENABLE ROW LEVEL SECURITY;
CREATE TABLE duty_element_members (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
element_id uuid NOT NULL,
shift_id uuid NOT NULL,
seat text NOT NULL,
is_lead bool DEFAULT false NOT NULL,
joined_at timestamptz DEFAULT now() NOT NULL,
left_at timestamptz);
ALTER TABLE duty_element_members ENABLE ROW LEVEL SECURITY;
CREATE TABLE duty_elements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
kind text NOT NULL,
callsign text,
capability text,
net text,
formed_by int,
formed_at timestamptz DEFAULT now() NOT NULL,
stood_down_at timestamptz,
stood_down_reason text,
stood_down_by int);
ALTER TABLE duty_elements ENABLE ROW LEVEL SECURITY;
CREATE TABLE duty_shifts (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
capability text,
channel text,
location text,
started_at timestamptz DEFAULT now() NOT NULL,
ends_at timestamptz NOT NULL,
topped_up_at timestamptz,
ended_at timestamptz,
ended_reason text,
cleared_by int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE duty_shifts ENABLE ROW LEVEL SECURITY;
CREATE TABLE duty_watches (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
capability text,
starts_at timestamptz NOT NULL,
ends_at timestamptz NOT NULL,
holder_id int,
claimed_at timestamptz,
reminded_at timestamptz,
gap_told_at timestamptz,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE duty_watches ENABLE ROW LEVEL SECURITY;
CREATE TABLE eam_messages (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
head_id uuid,
kind text NOT NULL,
rev int NOT NULL,
sender_id int,
body text NOT NULL,
template_key text,
request_id uuid,
created_at timestamptz DEFAULT now() NOT NULL,
current_rev int,
last_line_at timestamptz,
recipients int,
over_cap int,
fanned_out_at timestamptz,
stood_down_at timestamptz,
stood_down_by int,
operation_id uuid,
discord_channel_id text,
discord_message_id text,
discord_ping text,
discord_outcome text,
reach text DEFAULT 'org' NOT NULL,
reach_unit_id int,
fan_out_claimed_at timestamptz);
ALTER TABLE eam_messages ENABLE ROW LEVEL SECURITY;
CREATE TABLE eam_recipients (
eam_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
push text DEFAULT 'pending' NOT NULL,
app text DEFAULT 'none' NOT NULL,
acked_rev int,
state_rank smallint GENERATED ALWAYS AS (
CASE
    WHEN (acked_rev IS NOT NULL) THEN 3
    WHEN (app = 'seen'::text) THEN 2
    WHEN ((app = 'delivered'::text) OR (push = 'accepted'::text)) THEN 1
    ELSE 0
END) STORED);
ALTER TABLE eam_recipients ENABLE ROW LEVEL SECURITY;
CREATE TABLE external_tools (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
title text NOT NULL,
description text NOT NULL,
url text NOT NULL,
icon text NOT NULL,
audience text[] NOT NULL,
category text,
sort_order int DEFAULT 0 NOT NULL);
ALTER TABLE external_tools ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_berths (
id int GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
platform_location_id bigint,
name text NOT NULL,
max_size text NOT NULL,
capacity int NOT NULL,
storage_only bool DEFAULT false NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE fleet_berths ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_bookings (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_ship_id int,
holder_kind text NOT NULL,
holder_id text NOT NULL,
starts_at timestamptz NOT NULL,
ends_at timestamptz NOT NULL,
state text DEFAULT 'held' NOT NULL,
ended_at timestamptz,
ended_reason text,
ended_by int,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
requested_until timestamptz,
approved_at timestamptz,
approved_by int);
ALTER TABLE fleet_bookings ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_diagram_editors (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
diagram_id uuid NOT NULL,
user_id int NOT NULL,
seen_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE fleet_diagram_editors ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_diagram_elements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
diagram_id uuid NOT NULL,
name text NOT NULL,
purpose text DEFAULT '' NOT NULL,
col smallint NOT NULL,
row smallint NOT NULL,
cols smallint NOT NULL,
rows smallint NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
fleet_group_id int);
ALTER TABLE fleet_diagram_elements ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_diagram_nodes (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
diagram_id uuid NOT NULL,
element_id uuid,
user_ship_id int,
want_capability text,
want_size text NOT NULL,
col smallint NOT NULL,
row smallint NOT NULL,
sort_order int DEFAULT 0 NOT NULL);
ALTER TABLE fleet_diagram_nodes ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_diagrams (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
kind text NOT NULL,
is_template bool DEFAULT false NOT NULL,
from_template text,
operation_id uuid,
created_by int,
updated_by int,
archived_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
archived_at timestamptz,
unachievable_told_at timestamptz);
ALTER TABLE fleet_diagrams ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_group_ships (
id serial,
fleet_group_id int NOT NULL,
user_ship_id int NOT NULL,
assigned_at timestamptz DEFAULT now(),
sort_order int DEFAULT 0 NOT NULL);
ALTER TABLE fleet_group_ships ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_groups (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
type text DEFAULT 'Custom' NOT NULL,
parent_id int,
commander_id int,
description text,
icon text,
sort_order int DEFAULT 0,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE fleet_groups ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_hull_events (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_ship_id int NOT NULL,
kind text NOT NULL,
from_label text,
to_label text,
actor_id int,
operation_id uuid,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE fleet_hull_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_loans (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_ship_id int NOT NULL,
source text NOT NULL,
borrower_user_id int,
borrower_org_id uuid,
borrower_guest_user_id int,
borrower_label text,
alliance_term_id uuid,
issued_by int,
issued_at timestamptz,
due_at timestamptz,
condition_out text,
handover_note text,
extended_count smallint DEFAULT 0 NOT NULL,
nudged_at timestamptz,
nudge_count smallint DEFAULT 0 NOT NULL,
overdue_told smallint DEFAULT 0 NOT NULL,
returned_at timestamptz,
returned_by int,
return_outcome text,
condition_back text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE fleet_loans ENABLE ROW LEVEL SECURITY;
CREATE TABLE fleet_repairs (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_ship_id int NOT NULL,
loan_id uuid,
operation_id uuid,
raised_by int,
raised_at timestamptz DEFAULT now() NOT NULL,
report text NOT NULL,
names_user_id int,
state text DEFAULT 'open' NOT NULL,
assignee_user_id int,
assigned_by int,
assigned_at timestamptz,
fault text,
estimate bigint,
cost bigint,
ready_by date,
account_id bigint,
parts_request_id uuid,
closed_at timestamptz,
closed_by int,
charge_posted_at timestamptz,
version int DEFAULT 0 NOT NULL);
ALTER TABLE fleet_repairs ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_branches (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
branch_type text DEFAULT 'Custom' NOT NULL,
description text,
sort_order int DEFAULT 0 NOT NULL,
icon text,
created_at timestamptz DEFAULT now() NOT NULL,
archived_at timestamptz);
ALTER TABLE government_branches ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_case_bench (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
member_id int NOT NULL,
position_id bigint NOT NULL,
holder_id bigint NOT NULL,
draw_id uuid NOT NULL,
seated_at timestamptz DEFAULT now() NOT NULL,
left_at timestamptz,
left_reason text);
ALTER TABLE government_case_bench ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_case_draws (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
draw_no smallint NOT NULL,
reason text NOT NULL,
eligible int[] NOT NULL,
drawn int[] NOT NULL,
recused_count int DEFAULT 0 NOT NULL,
drawn_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_case_draws ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_case_statements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
author_id int NOT NULL,
role text NOT NULL,
turn smallint NOT NULL,
body text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
edited_at timestamptz);
ALTER TABLE government_case_statements ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_cases (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
ref_year smallint NOT NULL,
ref_seq int NOT NULL,
kind text NOT NULL,
mode text NOT NULL,
state text DEFAULT 'hearing' NOT NULL,
basis text NOT NULL,
referred_by_id int NOT NULL,
putter_id int,
accused_id int,
other_party_id int,
order_id uuid,
election_id bigint,
holder_id bigint,
hr_case_id uuid,
conduct_record_id int,
appeal_of_judgment_id uuid,
subject_key text NOT NULL,
allegation text NOT NULL,
links jsonb DEFAULT '[]'::jsonb NOT NULL,
in_game bool NOT NULL,
hearing_closed bool DEFAULT false NOT NULL,
advocate_id int,
advocate_state text,
advocate_answers bool DEFAULT false NOT NULL,
called_id int,
turn smallint DEFAULT 1 NOT NULL,
turn_due_at timestamptz,
turn_flagged_at timestamptz,
answer_due_at timestamptz,
opened_at timestamptz DEFAULT now() NOT NULL,
lapse_due_at timestamptz NOT NULL,
paused_at timestamptz,
ended_at timestamptz,
end_reason text,
end_note text,
respondent_id int);
ALTER TABLE government_cases ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_clock (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
first_watched_at timestamptz NOT NULL,
watching_since timestamptz,
last_tick_at timestamptz NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_clock ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_configs (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
government_type text DEFAULT 'custom' NOT NULL,
name text DEFAULT 'Government' NOT NULL,
description text,
constitution_content jsonb,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
tabs text[],
justice_mode text DEFAULT 'off' NOT NULL,
justice_hears_removal bool DEFAULT false NOT NULL);
ALTER TABLE government_configs ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_election_candidates (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
election_id bigint NOT NULL,
user_id int NOT NULL,
platform_statement text,
declared_at timestamptz DEFAULT now() NOT NULL,
withdrawn_at timestamptz,
is_winner bool DEFAULT false NOT NULL,
vote_count int,
vote_percentage numeric(5,2));
ALTER TABLE government_election_candidates ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_election_count_seen (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
election_id bigint NOT NULL,
user_id int NOT NULL,
seen_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_election_count_seen ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_election_voter_registry (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
election_id bigint NOT NULL,
user_id int NOT NULL,
voted_at timestamptz DEFAULT now() NOT NULL,
sealed_at timestamptz);
ALTER TABLE government_election_voter_registry ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_election_votes (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
election_id bigint NOT NULL,
voter_hash text NOT NULL,
candidate_id bigint NOT NULL,
rank_order int,
cast_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_election_votes ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_elections (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
position_id bigint NOT NULL,
title text NOT NULL,
description text,
election_type text DEFAULT 'SimpleMajority' NOT NULL,
status text DEFAULT 'Draft' NOT NULL,
candidacy_start timestamptz,
candidacy_end timestamptz,
voting_start timestamptz,
voting_end timestamptz,
min_candidates int DEFAULT 1 NOT NULL,
max_winners int DEFAULT 1 NOT NULL,
min_voter_turnout_pct numeric(5,2),
min_vote_threshold_pct numeric(5,2),
allow_runoff bool DEFAULT false NOT NULL,
runoff_top_n int DEFAULT 2 NOT NULL,
parent_election_id bigint,
is_by_election bool DEFAULT false NOT NULL,
remaining_term_days int,
created_by_id int NOT NULL,
concluded_at timestamptz,
conclusion_reason text,
certified_by_id int,
certified_at timestamptz,
eligible_voter_count int,
total_votes_cast int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
candidacy_opened_at timestamptz,
candidacy_opened_by text,
nominations_closed_at timestamptz,
nominations_closed_by text,
voting_opened_at timestamptz,
voting_opened_by text,
polls_closed_at timestamptz,
polls_closed_by text,
counting_started_at timestamptz,
counted_at timestamptz,
count_outcome text,
ended_by text,
flag_reason text,
flagged_at timestamptz,
flag_told_at timestamptz,
certify_told_at timestamptz);
ALTER TABLE government_elections ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_judgment_signatures (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
judgment_id uuid NOT NULL,
member_id int NOT NULL,
version int NOT NULL,
kind text NOT NULL,
dissent text,
office_label text NOT NULL,
signed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_judgment_signatures ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_judgments (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
state text DEFAULT 'draft' NOT NULL,
version int DEFAULT 1 NOT NULL,
finding text NOT NULL,
lapsed bool DEFAULT false NOT NULL,
appeal_outcome text,
body text,
drafted_by int,
entered_at timestamptz,
appeal_due_at timestamptz,
replaced_by_judgment_id uuid,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_judgments ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_legislation (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
title text NOT NULL,
body jsonb DEFAULT '""'::jsonb NOT NULL,
summary text,
status text DEFAULT 'Draft' NOT NULL,
author_id int NOT NULL,
sponsor_position_id bigint,
parent_legislation_id bigint,
is_constitutional_amendment bool DEFAULT false NOT NULL,
voting_start timestamptz,
voting_end timestamptz,
votes_for int DEFAULT 0 NOT NULL,
votes_against int DEFAULT 0 NOT NULL,
votes_abstain int DEFAULT 0 NOT NULL,
passed_at timestamptz,
vetoed_at timestamptz,
vetoed_by_id int,
veto_reason text,
repealed_at timestamptz,
repealed_by_legislation_id bigint,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
stalled_flagged_at timestamptz,
parent_action text,
repeal_reason text);
ALTER TABLE government_legislation ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_legislation_comments (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
legislation_id bigint NOT NULL,
user_id int NOT NULL,
content text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_legislation_comments ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_legislation_votes (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
legislation_id bigint NOT NULL,
user_id int NOT NULL,
position_id bigint NOT NULL,
vote text NOT NULL,
cast_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_legislation_votes ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_motion_voter_registry (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
motion_id bigint NOT NULL,
user_id int NOT NULL,
voted_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_motion_voter_registry ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_motion_votes (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
motion_id bigint NOT NULL,
user_id int,
voter_hash text,
vote text NOT NULL,
cast_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_motion_votes ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_motions (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
title text NOT NULL,
description text,
status text DEFAULT 'Open' NOT NULL,
created_by_id int NOT NULL,
restricted_to_position_ids int[],
voting_start timestamptz,
voting_end timestamptz,
votes_for int DEFAULT 0 NOT NULL,
votes_against int DEFAULT 0 NOT NULL,
votes_abstain int DEFAULT 0 NOT NULL,
is_secret_ballot bool DEFAULT false NOT NULL,
concluded_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
closes_at timestamptz,
concluded_by text,
flagged_at timestamptz,
flag_told_at timestamptz);
ALTER TABLE government_motions ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_order_scopes (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
order_id uuid NOT NULL,
unit_id int,
unit_label text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE government_order_scopes ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_orders (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
issuer_position_id bigint NOT NULL,
issuer_user_id int NOT NULL,
number text,
title text NOT NULL,
preamble text,
body text NOT NULL,
rationale text,
related_legislation_id uuid,
status text DEFAULT 'draft' NOT NULL,
effective_at timestamptz,
expires_at timestamptz,
issued_at timestamptz,
revoked_at timestamptz,
revoked_by_user_id int,
revoked_by_position_id bigint,
revoked_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
applies_to_all bool DEFAULT true NOT NULL,
related_bill_id bigint);
ALTER TABLE government_orders ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_position_holders (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
position_id bigint NOT NULL,
user_id int NOT NULL,
appointed_by_id int,
election_id bigint,
started_at timestamptz DEFAULT now() NOT NULL,
ended_at timestamptz,
end_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
term_ends_at timestamptz,
term_warned_at timestamptz);
ALTER TABLE government_position_holders ENABLE ROW LEVEL SECURITY;
CREATE TABLE government_positions (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
branch_id bigint,
name text NOT NULL,
description text,
fill_method text DEFAULT 'Appointed' NOT NULL,
term_length_days int,
max_holders int DEFAULT 1 NOT NULL,
icon text,
sort_order int DEFAULT 0 NOT NULL,
permissions_granted text[] DEFAULT '{}'::text[] NOT NULL,
can_propose_legislation bool DEFAULT false NOT NULL,
can_vote_legislation bool DEFAULT false NOT NULL,
can_veto_legislation bool DEFAULT false NOT NULL,
can_call_elections bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
can_issue_orders bool DEFAULT false NOT NULL,
archived_at timestamptz,
archived_by_id int,
can_judge bool DEFAULT false NOT NULL);
ALTER TABLE government_positions ENABLE ROW LEVEL SECURITY;
CREATE TABLE help_answer_marks (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
answer_id text NOT NULL,
build text NOT NULL,
mark text NOT NULL,
at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE help_answer_marks ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_application_logs (
id uuid DEFAULT gen_random_uuid() NOT NULL,
application_id uuid NOT NULL,
user_id int,
action_type text NOT NULL,
message text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
entry_kind text DEFAULT 'note' NOT NULL,
internal bool DEFAULT true NOT NULL,
statement_by_user_id int,
named_user_ids int[],
link_source text,
link_id text,
edited_at timestamptz);
ALTER TABLE hr_application_logs ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_applications (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
applicant_name text NOT NULL,
applicant_discord_id text NOT NULL,
rsi_handle text NOT NULL,
status application_status DEFAULT 'Applied'::application_status,
referral_source text,
notes text,
assigned_recruiter_id int,
linked_user_id int,
vetting_data jsonb DEFAULT '{}'::jsonb,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
kind text NOT NULL,
internal bool DEFAULT false NOT NULL,
stage_id uuid,
ladder_stage text,
outcome text,
outcome_reason text,
outcome_shown text,
decided_by int,
decided_at timestamptz,
source text,
origin text,
origin_id text,
court_from_stage text,
claimed_at timestamptz,
stage_entered_at timestamptz,
stage_due_at timestamptz,
sensitivity text DEFAULT 'routine' NOT NULL,
subject_user_id int,
complainant_user_id int,
complainant_withheld bool DEFAULT false NOT NULL,
vacancy_id uuid,
sponsor_user_id int,
sponsorship text DEFAULT 'none' NOT NULL,
reapply_after timestamptz,
match_met int,
match_total int,
ban_id bigint);
ALTER TABLE hr_applications ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_case_access (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
user_id int NOT NULL,
can_write bool DEFAULT false NOT NULL,
added_by int,
added_at timestamptz DEFAULT now() NOT NULL,
added_reason text,
removed_by int,
removed_at timestamptz,
removed_reason text);
ALTER TABLE hr_case_access ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_case_glass (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
actor_id int,
reason text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_case_glass ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_case_overrides (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
case_id uuid NOT NULL,
user_id int,
reason text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_case_overrides ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_interview_panel (
id serial,
interview_id uuid NOT NULL,
user_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_interview_panel ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_interview_questions (
id serial,
template_id int,
question_text text NOT NULL,
order_index int NOT NULL);
ALTER TABLE hr_interview_questions ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_interview_responses (
id serial,
interview_id uuid,
question_id int,
response_body text,
score int,
scorer_id int,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_interview_responses ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_interview_templates (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
description text,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_interview_templates ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_interviews (
id uuid DEFAULT gen_random_uuid() NOT NULL,
application_id uuid,
template_id int,
interviewer_id int,
scheduled_at timestamptz,
completed_at timestamptz,
overall_notes text,
final_score int,
status text DEFAULT 'Scheduled',
is_recommended bool,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_interviews ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_job_applications (
id uuid DEFAULT gen_random_uuid() NOT NULL,
job_id uuid,
applicant_id int,
statement text,
status text DEFAULT 'Pending',
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_job_applications ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_job_postings (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
title text NOT NULL,
department text NOT NULL,
description text NOT NULL,
requirements text[] DEFAULT '{}'::text[] NOT NULL,
status job_posting_status DEFAULT 'Open'::job_posting_status NOT NULL,
created_by_id int,
created_at timestamptz DEFAULT now() NOT NULL,
position_id int,
updated_at timestamptz DEFAULT now() NOT NULL,
mode text DEFAULT 'open' NOT NULL,
seats int,
closes_at timestamptz,
commitment text,
reader_label text);
ALTER TABLE hr_job_postings ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_onboarding_checklist_items (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
label text NOT NULL,
position int DEFAULT 1 NOT NULL,
archived_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_onboarding_checklist_items ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_onboarding_ticks (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
track_id uuid NOT NULL,
item_id uuid NOT NULL,
ticked_by int,
ticked_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_onboarding_ticks ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_onboarding_tracks (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
case_id uuid,
accepted_at timestamptz DEFAULT now() NOT NULL,
started_at timestamptz,
started_by int,
sponsor_user_id int,
sponsor_set_by int,
sponsor_set_at timestamptz,
ends_at timestamptz,
extended_at timestamptz,
extended_by int,
extension_reason text,
verdict text,
verdict_by int,
verdict_at timestamptz,
verdict_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
sponsor_word text,
sponsor_word_at timestamptz);
ALTER TABLE hr_onboarding_tracks ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_pipeline_stages (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
stage_type text NOT NULL,
position int NOT NULL,
due_days int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_pipeline_stages ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_settings (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
sponsorship_mode text DEFAULT 'not_required' NOT NULL,
decline_cooldown_days int DEFAULT 0 NOT NULL,
openings_model text DEFAULT 'named' NOT NULL,
probation_days int DEFAULT 30 NOT NULL,
case_sla_days int DEFAULT 7 NOT NULL,
default_tier_application text DEFAULT 'routine' NOT NULL,
default_tier_vetting text DEFAULT 'restricted' NOT NULL,
default_tier_transfer text DEFAULT 'routine' NOT NULL,
default_tier_conduct text DEFAULT 'routine' NOT NULL,
default_tier_ban_appeal text DEFAULT 'restricted' NOT NULL,
version int DEFAULT 0 NOT NULL,
pipeline_version int DEFAULT 0 NOT NULL,
updated_by int,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE hr_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE hr_transfer_requests (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int,
current_unit_id int,
target_unit_id int,
reason text NOT NULL,
status transfer_request_status DEFAULT 'Pending'::transfer_request_status,
admin_notes text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now(),
case_id uuid,
losing_answer text,
losing_by int,
losing_at timestamptz,
losing_reason text,
losing_by_hr bool DEFAULT false NOT NULL,
gaining_answer text,
gaining_by int,
gaining_at timestamptz,
gaining_reason text,
gaining_by_hr bool DEFAULT false NOT NULL);
ALTER TABLE hr_transfer_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_ai_reads (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
subject_id uuid NOT NULL,
generated_by int,
used_max_level int DEFAULT 0 NOT NULL,
used_markers int[] DEFAULT '{}'::int[] NOT NULL,
summary text NOT NULL,
model text NOT NULL,
generated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE intel_ai_reads ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_bulletin_limiting_markers (
bulletin_id uuid NOT NULL,
marker_id int NOT NULL);
ALTER TABLE intel_bulletin_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_bulletins (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
title text NOT NULL,
body text NOT NULL,
threat_level text DEFAULT 'Medium' NOT NULL,
location text,
duration_minutes int DEFAULT 60 NOT NULL,
expires_at timestamptz NOT NULL,
classification_level int DEFAULT 0 NOT NULL,
created_by_id int,
created_at timestamptz DEFAULT now() NOT NULL,
shared_with_allies bool DEFAULT false,
source_organization_id uuid,
source_bulletin_id uuid,
source_organization_name text,
subject_id uuid,
subject_kind text,
subject_handle text,
filed_at timestamptz,
renewals int DEFAULT 0 NOT NULL,
renewals_unsighted int DEFAULT 0 NOT NULL,
last_renewed_at timestamptz,
last_renewed_by int,
indefinite_flagged_at timestamptz,
source_feed_id uuid);
ALTER TABLE intel_bulletins ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_clock (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
decay_floor timestamptz NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE intel_clock ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_collection_tasks (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
question text NOT NULL,
detail text,
subject_id uuid,
platform_location_id bigint,
priority text DEFAULT 'priority' NOT NULL,
window_starts_at timestamptz DEFAULT now() NOT NULL,
window_ends_at timestamptz,
classification_level int DEFAULT 0 NOT NULL,
posted_by int,
posted_at timestamptz DEFAULT now() NOT NULL,
closed_at timestamptz,
closed_by int,
closed_reason text);
ALTER TABLE intel_collection_tasks ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_eyes_requests (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
subject_id uuid NOT NULL,
asked_by int,
note text NOT NULL,
asked_at timestamptz DEFAULT now() NOT NULL,
answered_at timestamptz,
answered_by int,
answer_task_id uuid,
dismissed_at timestamptz,
dismissed_by int);
ALTER TABLE intel_eyes_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_report_limiting_markers (
report_id uuid NOT NULL,
marker_id int NOT NULL);
ALTER TABLE intel_report_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_report_questions (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
report_id uuid NOT NULL,
asked_by int,
question text NOT NULL,
asked_at timestamptz DEFAULT now() NOT NULL,
answer text,
answered_by int,
answered_at timestamptz);
ALTER TABLE intel_report_questions ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_reports (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
target_id text NOT NULL,
subject_type intel_subject_type NOT NULL,
threat_level intel_threat_level NOT NULL,
tags text[] DEFAULT '{}'::text[],
summary text NOT NULL,
evidence_urls text[] DEFAULT '{}'::text[],
created_by_id int,
affiliated_org text,
external_author text,
source_feed_id uuid,
external_id text,
classification_level int DEFAULT 0 NOT NULL,
subject_id uuid,
record_kind text DEFAULT 'report' NOT NULL,
origin text DEFAULT 'local' NOT NULL,
review_state text DEFAULT 'unverified' NOT NULL,
sureness text,
suggested_level int,
accepted_at timestamptz,
rejected_at timestamptz,
rejected_reason text,
withdrawn_at timestamptz,
weightless bool DEFAULT false NOT NULL,
carried_threat text,
place_text text,
occurred_at timestamptz,
task_id uuid,
ends_at timestamptz,
accepted_by int,
rejected_by int,
platform_location_id bigint,
request_id varchar,
bulletin_id uuid,
source_organization_id uuid,
arrived_at timestamptz);
ALTER TABLE intel_reports ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_source_tiers (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
partner_organization_id uuid,
feed_id uuid,
tier text DEFAULT 'accepted' NOT NULL,
set_by int,
set_at timestamptz DEFAULT now() NOT NULL,
drift_reason text,
drifted_at timestamptz,
agreement_rate numeric(5,4),
agreement_overlap int,
agreement_at timestamptz);
ALTER TABLE intel_source_tiers ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_standing_changes (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
subject_id uuid NOT NULL,
from_word text,
to_word text NOT NULL,
cause text NOT NULL,
cause_max_level int DEFAULT 0 NOT NULL,
cause_markers int[] DEFAULT '{}'::int[] NOT NULL,
at timestamptz DEFAULT now() NOT NULL,
by int);
ALTER TABLE intel_standing_changes ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_standings (
subject_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
score numeric(6,2) NOT NULL,
decay_words text[] NOT NULL,
decay_at timestamptz[] NOT NULL,
override_word text,
confidence text NOT NULL,
reporters numeric(6,2) DEFAULT 0 NOT NULL,
lines jsonb DEFAULT '[]'::jsonb NOT NULL,
max_level int DEFAULT 0 NOT NULL,
markers int[] DEFAULT '{}'::int[] NOT NULL,
clock_at timestamptz,
held bool DEFAULT false NOT NULL,
rev bigint DEFAULT 0 NOT NULL,
computed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE intel_standings ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_subjects (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
kind text NOT NULL,
handle text NOT NULL,
handle_key text GENERATED ALWAYS AS (lower(btrim(handle))) STORED NOT NULL,
request_only bool DEFAULT false NOT NULL,
override_word text,
override_reason text,
override_level int,
override_by int,
override_at timestamptz,
standing_rev bigint DEFAULT 0 NOT NULL,
stale_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE intel_subjects ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_task_takers (
task_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
taken_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE intel_task_takers ENABLE ROW LEVEL SECURITY;
CREATE TABLE intel_watch (
subject_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE intel_watch ENABLE ROW LEVEL SECURITY;
CREATE TABLE locations (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
type location_type NOT NULL,
parent_id int);
ALTER TABLE locations ENABLE ROW LEVEL SECURITY;
CREATE TABLE logistics_supply_asks (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
store text NOT NULL,
qm_catalog_id bigint,
location_id bigint,
warehouse_stock_id bigint,
quantity_wanted int NOT NULL,
era_id bigint,
status text DEFAULT 'open' NOT NULL,
created_by int,
closed_by int,
closed_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE logistics_supply_asks ENABLE ROW LEVEL SECURITY;
CREATE TABLE logistics_supply_offers (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
ask_id uuid NOT NULL,
member_id int,
quantity int NOT NULL,
status text DEFAULT 'offered' NOT NULL,
decline_reason text,
received_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE logistics_supply_offers ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_categories (
id bigint GENERATED ALWAYS AS IDENTITY,
slug text NOT NULL,
name text NOT NULL,
parent_id bigint,
listing_kind text DEFAULT 'item' NOT NULL,
icon text,
sort_order int DEFAULT 0 NOT NULL,
active bool DEFAULT true NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE marketplace_categories ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_contract_acts (
id bigint GENERATED ALWAYS AS IDENTITY,
contract_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
actor_id int,
side text NOT NULL,
as_org bool DEFAULT false NOT NULL,
act text NOT NULL,
stage_id bigint,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE marketplace_contract_acts ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_contract_considerations (
id uuid DEFAULT gen_random_uuid() NOT NULL,
contract_id uuid NOT NULL,
component_type text NOT NULL,
label text NOT NULL,
qm_catalog_id bigint,
commodity_id bigint,
quantity int NOT NULL,
notes text,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE marketplace_contract_considerations ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_contract_messages (
id bigint GENERATED ALWAYS AS IDENTITY,
contract_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
author_id int,
body text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE marketplace_contract_messages ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_contract_milestones (
id bigint GENERATED ALWAYS AS IDENTITY,
contract_id uuid NOT NULL,
title text NOT NULL,
description text,
sort_order int DEFAULT 0 NOT NULL,
completed_at timestamptz,
completed_by_id int,
created_at timestamptz DEFAULT now() NOT NULL,
quantity int,
amount_uec bigint,
delivered_at timestamptz,
received_at timestamptz,
unwound_at timestamptz);
ALTER TABLE marketplace_contract_milestones ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_contracts (
id uuid DEFAULT gen_random_uuid() NOT NULL,
listing_id uuid,
seller_id int,
seller_org_id uuid,
buyer_id int,
buyer_org_id uuid,
kind text NOT NULL,
title text NOT NULL,
quantity int,
agreed_price_uec bigint,
terms_note varchar(250),
status text DEFAULT 'proposed' NOT NULL,
proposed_at timestamptz DEFAULT now() NOT NULL,
accepted_at timestamptz,
delivered_at timestamptz,
completed_at timestamptz,
cancelled_at timestamptz,
cancel_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
warehouse_stock_id bigint,
proposed_by_id int,
seller_is_org bool DEFAULT false NOT NULL,
buyer_is_org bool DEFAULT false NOT NULL,
listing_org_id uuid,
seller_account_id bigint,
buyer_account_id bigint,
qm_inventory_id bigint,
blueprint_id bigint,
seller_org_name text,
buyer_org_name text,
desk_told_at timestamptz);
ALTER TABLE marketplace_contracts ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_listing_considerations (
id uuid DEFAULT gen_random_uuid() NOT NULL,
listing_id uuid NOT NULL,
component_type text NOT NULL,
label text NOT NULL,
qm_catalog_id bigint,
commodity_id bigint,
quantity int NOT NULL,
notes text,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE marketplace_listing_considerations ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_listings (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
seller_id int,
kind text NOT NULL,
listing_type text NOT NULL,
category_id bigint,
title text NOT NULL,
description text,
quantity int,
quantity_claimed int DEFAULT 0 NOT NULL,
price_uec bigint,
price_type text DEFAULT 'fixed' NOT NULL,
location text,
tags text[] DEFAULT '{}'::text[] NOT NULL,
visibility text DEFAULT 'internal' NOT NULL,
status text DEFAULT 'active' NOT NULL,
expires_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
warehouse_stock_id bigint,
moderation_closed_at timestamptz,
by_org bool DEFAULT false NOT NULL,
listed_by_id int,
account_id bigint,
qm_inventory_id bigint,
blueprint_id bigint,
lead_time_days int,
build_capacity int,
buyer_supplies_note text,
platform_location_id bigint,
review_hidden_at timestamptz,
expiry_warned_at timestamptz,
gone_closed_at timestamptz);
ALTER TABLE marketplace_listings ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_ratings (
id bigint GENERATED ALWAYS AS IDENTITY,
contract_id uuid NOT NULL,
rater_id int,
ratee_id int,
rater_role text NOT NULL,
stars smallint NOT NULL,
feedback text,
created_at timestamptz DEFAULT now() NOT NULL,
ratee_org_id uuid);
ALTER TABLE marketplace_ratings ENABLE ROW LEVEL SECURITY;
CREATE TABLE marketplace_reports (
id bigint GENERATED ALWAYS AS IDENTITY,
listing_id uuid,
contract_id uuid,
reporter_id int,
reporter_org_id uuid,
reason_category text NOT NULL,
details text,
status text DEFAULT 'open' NOT NULL,
reviewed_at timestamptz,
reviewed_by_id uuid,
created_at timestamptz DEFAULT now() NOT NULL,
queue text DEFAULT 'platform' NOT NULL,
listing_org_id uuid,
decision_words text,
decided_by_user_id int,
escalated_by_user_id int,
decided_at timestamptz,
escalated_at timestamptz);
ALTER TABLE marketplace_reports ENABLE ROW LEVEL SECURITY;
CREATE TABLE member_absences (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
starts_on date NOT NULL,
ends_on date NOT NULL,
notified_at timestamptz,
ended_at timestamptz,
ended_by int,
created_by int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE member_absences ENABLE ROW LEVEL SECURITY;
CREATE TABLE member_profiles (
user_id int NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
callsign text,
intro text,
intro_shown bool DEFAULT false NOT NULL,
week_days int,
week_note text,
week_shown bool DEFAULT false NOT NULL,
tz_shown bool DEFAULT false NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
updated_by int,
languages text[],
languages_shown bool DEFAULT false NOT NULL,
craft text,
craft_shown bool DEFAULT false NOT NULL);
ALTER TABLE member_profiles ENABLE ROW LEVEL SECURITY;
CREATE TABLE member_record_events (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
kind text NOT NULL,
seat text,
field text,
from_label text,
to_label text,
actor_user_id int,
actor_system text,
source text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
reason text);
ALTER TABLE member_record_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE member_suspensions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
privilege text NOT NULL,
starts_at timestamptz DEFAULT now() NOT NULL,
ends_at timestamptz NOT NULL,
source text NOT NULL,
source_id uuid NOT NULL,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
lifted_at timestamptz,
lifted_by int,
lifted_reason text);
ALTER TABLE member_suspensions ENABLE ROW LEVEL SECURITY;
CREATE TABLE mirrored_operation_participation (
mirror_op_id uuid NOT NULL,
user_id int NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
rsvp_status text DEFAULT 'Pending' NOT NULL,
ship_text text,
is_ready bool DEFAULT false NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE mirrored_operation_participation ENABLE ROW LEVEL SECURITY;
CREATE TABLE mirrored_operations (
id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
host_peer_id uuid NOT NULL,
snapshot jsonb,
version int DEFAULT 0 NOT NULL,
snapshot_updated_at timestamptz,
accepted bool DEFAULT false NOT NULL,
invited_at timestamptz DEFAULT now() NOT NULL,
accepted_at timestamptz,
last_polled_at timestamptz,
revoked_at timestamptz);
ALTER TABLE mirrored_operations ENABLE ROW LEVEL SECURITY;
CREATE TABLE notification_digest_subscriptions (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
state text NOT NULL,
stopped_reason text,
email_ciphertext text,
email_hmac text,
confirm_token_hash text,
confirm_expires_at timestamptz,
confirm_sent_at timestamptz,
confirm_sends smallint DEFAULT 0 NOT NULL,
confirm_sends_since timestamptz,
unsubscribe_token_hash text,
mail_tag text,
claimed_at timestamptz,
last_sent_at timestamptz,
last_failed_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE notification_digest_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE TABLE notification_preferences (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
push_work bool,
push_about_me bool,
push_ops_duty bool,
push_org_business bool,
push_trade bool,
discord_work bool,
discord_about_me bool,
discord_ops_duty bool,
discord_org_business bool,
discord_trade bool,
quiet_start smallint,
quiet_end smallint,
discord_dm_channel_id text,
discord_failed_at timestamptz,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
CREATE TABLE notification_push_holds (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
notification_id bigint NOT NULL,
held_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE notification_push_holds ENABLE ROW LEVEL SECURITY;
CREATE TABLE notifications (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
type text NOT NULL,
title text NOT NULL,
body text,
link text,
metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
read_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
kind text DEFAULT 'fyi' NOT NULL,
category text DEFAULT 'about_me' NOT NULL,
source text,
source_id text,
resolved_at timestamptz,
resolved_by text,
voice text);
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE TABLE office_grant_policy (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
grants_enabled bool DEFAULT false NOT NULL,
released text[] DEFAULT '{}'::text[] NOT NULL,
updated_by_id int,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE office_grant_policy ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_aar_entries (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
author_id int NOT NULL,
category text DEFAULT 'observation' NOT NULL,
content text NOT NULL,
upvotes int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
assignee_id int,
done_by int,
done_at timestamptz);
ALTER TABLE operation_aar_entries ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_alerts (
id uuid DEFAULT gen_random_uuid() NOT NULL,
operation_id uuid NOT NULL,
message text NOT NULL,
sender_name text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_alerts ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_allied_orgs (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
organization_id uuid NOT NULL,
accepted bool DEFAULT false NOT NULL,
invited_at timestamptz DEFAULT now() NOT NULL,
accepted_at timestamptz);
ALTER TABLE operation_allied_orgs ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_allied_participants (
operation_id uuid NOT NULL,
peer_id uuid NOT NULL,
remote_user_handle text NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
display_name text,
avatar_url text,
role text,
ship_text text,
rsvp_status text DEFAULT 'Pending' NOT NULL,
is_ready bool DEFAULT false NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_allied_participants ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_award_nominations (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
operation_id uuid NOT NULL,
member_id int,
nominated_by int,
why text NOT NULL,
state text DEFAULT 'open' NOT NULL,
decided_by int,
decided_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_award_nominations ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_board_elements (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
element_type text DEFAULT 'unit' NOT NULL,
label text,
pos_x real DEFAULT 0 NOT NULL,
pos_y real DEFAULT 0 NOT NULL,
width real,
height real,
rotation real DEFAULT 0 NOT NULL,
color text,
data jsonb DEFAULT '{}'::jsonb NOT NULL,
layer int DEFAULT 0 NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_board_elements ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_command_nodes (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
parent_id bigint,
label text NOT NULL,
node_type text DEFAULT 'position' NOT NULL,
assigned_user_id int,
assigned_unit_id int,
pos_x real DEFAULT 0 NOT NULL,
pos_y real DEFAULT 0 NOT NULL,
color text,
icon text,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
fleet_group_id int,
live_status text);
ALTER TABLE operation_command_nodes ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_comms_record (
source_line_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
operation_id uuid NOT NULL,
at timestamptz NOT NULL,
kind text NOT NULL,
net_name text NOT NULL,
actor_id int,
subject_id int,
reached int,
words text,
from_net_name text);
ALTER TABLE operation_comms_record ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_federated_orgs (
id bigint GENERATED BY DEFAULT AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
operation_id uuid NOT NULL,
peer_id uuid NOT NULL,
accepted bool DEFAULT false NOT NULL,
invited_at timestamptz DEFAULT now() NOT NULL,
accepted_at timestamptz);
ALTER TABLE operation_federated_orgs ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_grants (
id bigint GENERATED BY DEFAULT AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
operation_id uuid NOT NULL,
user_id int NOT NULL,
scope text NOT NULL,
granted_by int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_grants ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_guest_certifications (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
operation_id uuid NOT NULL,
ally_org_id uuid NOT NULL,
certification_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_guest_certifications ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_intents (
operation_id uuid NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
intent text NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_intents ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_limiting_markers (
operation_id uuid NOT NULL,
marker_id int NOT NULL);
ALTER TABLE operation_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_locations (
operation_id uuid NOT NULL,
location_id int NOT NULL,
is_primary bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_locations ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_log_entries (
id serial,
operation_id uuid NOT NULL,
entry_type text NOT NULL,
log_entry text NOT NULL,
author_id int,
uec_amount bigint,
created_at timestamptz DEFAULT now() NOT NULL,
cost_category text,
cost_description text,
section text);
ALTER TABLE operation_log_entries ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_logistics (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
item_name text NOT NULL,
quantity_needed int DEFAULT 1 NOT NULL,
quantity_fulfilled int DEFAULT 0 NOT NULL,
fulfilled_by_org_id uuid,
fulfilled_by_user_id int,
category text DEFAULT 'general' NOT NULL,
status text DEFAULT 'Needed' NOT NULL,
notes text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_logistics ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_participants (
operation_id uuid NOT NULL,
user_id int NOT NULL,
role_requested text,
ship_utilized text,
attendance_status text DEFAULT 'Pending',
is_ready bool DEFAULT false,
joined_at timestamptz DEFAULT now() NOT NULL,
ship_id int,
rsvp_status text DEFAULT 'Pending',
rsvp_at timestamptz,
user_ship_id int,
live_status text,
payout_share_percent numeric(6,3),
payout_paid_at timestamptz,
payout_paid_by int);
ALTER TABLE operation_participants ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_phases (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
name text NOT NULL,
description text,
phase_type text DEFAULT 'sequential' NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
status text DEFAULT 'Pending' NOT NULL,
color text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_phases ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_reminders (
id uuid DEFAULT gen_random_uuid() NOT NULL,
operation_id uuid NOT NULL,
remind_at timestamptz NOT NULL,
sent bool DEFAULT false,
created_at timestamptz DEFAULT now());
ALTER TABLE operation_reminders ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_schedule_entries (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
label text NOT NULL,
scheduled_time timestamptz,
phase_id bigint,
notes text,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
status text);
ALTER TABLE operation_schedule_entries ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_seat_events (
id bigint GENERATED BY DEFAULT AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
operation_id uuid NOT NULL,
slot_id bigint,
user_id int,
kind text NOT NULL,
actor_id int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_seat_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_series (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
every_weeks int NOT NULL,
weekday smallint NOT NULL,
local_time time without time zone NOT NULL,
time_zone text NOT NULL,
duration_minutes int NOT NULL,
occurrences smallint NOT NULL,
made smallint DEFAULT 0 NOT NULL,
payload jsonb NOT NULL,
rev int DEFAULT 1 NOT NULL,
next_make_at timestamptz,
stopped_at timestamptz,
stopped_by int,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_series ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_ship_slots (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
parent_slot_id bigint,
ship_id int,
label text NOT NULL,
seat_role text,
capacity int DEFAULT 1 NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
notes text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
fleet_booking_id uuid,
live_status text,
ask_first bool DEFAULT false NOT NULL,
required_certification_id int,
left_live_booking_ids uuid[]);
ALTER TABLE operation_ship_slots ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_slot_assignments (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
slot_id bigint NOT NULL,
user_id int NOT NULL,
status text DEFAULT 'assigned' NOT NULL,
user_ship_id int,
assigned_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_slot_assignments ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_tasks (
id bigint GENERATED ALWAYS AS IDENTITY,
operation_id uuid NOT NULL,
title text NOT NULL,
description text,
task_type text DEFAULT 'primary' NOT NULL,
assigned_unit_id int,
assigned_user_id int,
phase_id bigint,
status text DEFAULT 'Pending' NOT NULL,
priority text DEFAULT 'Normal' NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE operation_tasks ENABLE ROW LEVEL SECURITY;
CREATE TABLE operation_templates (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
description text,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
payload jsonb NOT NULL,
classification_level int DEFAULT 0 NOT NULL,
limiting_marker_ids bigint[] DEFAULT '{}'::bigint[] NOT NULL);
ALTER TABLE operation_templates ENABLE ROW LEVEL SECURITY;
CREATE TABLE operations (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
type operation_type NOT NULL,
description text,
status operation_status DEFAULT 'Planning'::operation_status NOT NULL,
active_start_time timestamptz,
active_end_time timestamptz,
is_special bool DEFAULT false,
join_code text,
tracks_uec bool DEFAULT false,
total_uec bigint DEFAULT 0,
unit_id int,
location_id int,
max_participants int,
clearance_level int DEFAULT 0,
is_training bool DEFAULT false,
owner_id int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
scheduled_start timestamptz,
scheduled_end timestamptz,
is_joint bool DEFAULT false NOT NULL,
roe text,
commander_notes text,
comms_plan jsonb DEFAULT '[]'::jsonb NOT NULL,
live_status text,
aar_summary text,
aar_lessons_learned text,
aar_submitted_at timestamptz,
aar_submitted_by int,
aar_ai_generated_at timestamptz,
location_text text,
additional_location_texts text[] DEFAULT '{}'::text[] NOT NULL,
total_costs bigint DEFAULT 0 NOT NULL,
payout_mode text DEFAULT 'equal' NOT NULL,
discord_announcement_channel_id text,
discord_announcement_message_id text,
discord_start_notice bool DEFAULT false NOT NULL,
discord_start_notice_sent_at timestamptz,
settle_ready_at timestamptz,
settled_at timestamptz,
settled_by int,
situation text,
debrief_locks_at timestamptz,
closed_spans jsonb DEFAULT '[]'::jsonb NOT NULL,
split_basis jsonb,
closed_hulls jsonb,
series_id uuid,
series_seq smallint,
series_detached_at timestamptz,
discord_event_id text,
discord_start_notice_channel_id text,
discord_start_notice_message_id text,
joint_version int DEFAULT 0 NOT NULL);
ALTER TABLE operations ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_alliances (
id uuid DEFAULT gen_random_uuid() NOT NULL,
org_a_id uuid NOT NULL,
org_b_id uuid NOT NULL,
type alliance_type DEFAULT 'Alliance'::alliance_type NOT NULL,
status alliance_status DEFAULT 'Pending'::alliance_status NOT NULL,
initiated_by uuid NOT NULL,
message text,
org_a_api_key_id uuid,
org_b_api_key_id uuid,
org_a_feed_id uuid,
org_b_feed_id uuid,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
closed_reason text,
closed_at timestamptz,
decline_line text,
expires_at timestamptz,
nudged_at timestamptz,
sent_by_user_id int,
ally_asked_by uuid,
ally_asked_at timestamptz,
ally_asked_by_user_id int);
ALTER TABLE org_alliances ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_audit_log (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
actor_kind text NOT NULL,
actor_user_id int,
action text NOT NULL,
target_kind text,
target_id text,
detail text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE org_audit_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_directory_profiles (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
display_name text NOT NULL,
description text,
logo_url text,
banner_url text,
member_count_display int DEFAULT 0,
focus_areas text[] DEFAULT '{}'::text[],
recruitment_status text DEFAULT 'Closed',
is_listed bool DEFAULT false,
rsi_org_url text,
discord_invite_url text,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
accepts_diplomatic_messages bool DEFAULT false NOT NULL);
ALTER TABLE org_directory_profiles ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_eras (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
number int NOT NULL,
name text NOT NULL,
started_at timestamptz DEFAULT now() NOT NULL,
started_by_id int,
reversed_at timestamptz,
reversed_by_id int);
ALTER TABLE org_eras ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_event_answers (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
event_id uuid NOT NULL,
user_id int NOT NULL,
answer text NOT NULL,
answered_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE org_event_answers ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_events (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
kind text DEFAULT 'event' NOT NULL,
title text NOT NULL,
starts_at timestamptz NOT NULL,
place_label text,
audience text DEFAULT 'org' NOT NULL,
unit_id int,
on_public_page bool DEFAULT false NOT NULL,
posted_by int,
posted_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
cancelled_at timestamptz,
cancelled_by int,
patch_label text,
offer_state text,
era_id bigint);
ALTER TABLE org_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_released_subscriptions (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
stripe_subscription_id text NOT NULL,
owner_id uuid NOT NULL,
released_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE org_released_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_secrets (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
vault_secret_id uuid NOT NULL,
created_at timestamptz DEFAULT now());
ALTER TABLE org_secrets ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_setup_answers (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
release text NOT NULL,
decision_key text NOT NULL,
answered_by int,
answered_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE org_setup_answers ENABLE ROW LEVEL SECURITY;
CREATE TABLE org_transfer_requests (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
from_user_id uuid NOT NULL,
to_user_id uuid NOT NULL,
to_email_snapshot text NOT NULL,
status text DEFAULT 'pending_acceptance' NOT NULL,
snapshot_pricing_tier text NOT NULL,
snapshot_subscription_status text,
snapshot_subscription_ends_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
expires_at timestamptz DEFAULT (now() + '7 days'::interval) NOT NULL,
responded_at timestamptz,
completed_at timestamptz,
transfer_lock_at timestamptz,
failure_reason text);
ALTER TABLE org_transfer_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE organization_ban_appeals (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
ban_id bigint NOT NULL,
statement text NOT NULL,
status text DEFAULT 'pending' NOT NULL,
reviewed_by int,
reviewed_at timestamptz,
review_note text,
created_at timestamptz DEFAULT now() NOT NULL,
case_id uuid);
ALTER TABLE organization_ban_appeals ENABLE ROW LEVEL SECURITY;
CREATE TABLE organization_bans (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
discord_id text,
user_id int,
reason text NOT NULL,
expires_at timestamptz,
banned_by int,
banned_at timestamptz DEFAULT now() NOT NULL,
lifted_at timestamptz,
lifted_by int,
lift_reason text,
subject_deleted_at timestamptz);
ALTER TABLE organization_bans ENABLE ROW LEVEL SECURITY;
CREATE TABLE organizations (
id uuid DEFAULT gen_random_uuid() NOT NULL,
slug text NOT NULL,
name text NOT NULL,
owner_id uuid,
stripe_subscription_id text,
stripe_customer_id text,
subscription_status text DEFAULT 'active',
subscription_ends_at timestamptz,
pricing_tier text DEFAULT 'free',
member_count int DEFAULT 0,
member_count_last_updated timestamptz,
tier_override bool DEFAULT false,
tier_override_reason text,
settings jsonb DEFAULT '{}'::jsonb,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
slug_changed_at timestamptz,
features jsonb DEFAULT '{}'::jsonb NOT NULL,
previous_owner_id uuid,
last_transferred_at timestamptz,
over_cap_grace_until timestamptz,
last_exported_at timestamptz,
billing_interval text,
current_period_end timestamptz,
suspended_at timestamptz,
suspended_by uuid,
suspension_reason text,
payment_failed_at timestamptz);
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE TABLE permissions (
id serial,
name text NOT NULL,
description text,
category text NOT NULL);
ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;
CREATE TABLE personnel_positions (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
description text,
icon text,
department text,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now() NOT NULL,
unit_id int,
min_rank_id int,
want int,
advertise text DEFAULT 'none' NOT NULL);
ALTER TABLE personnel_positions ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_admin_notes (
id bigint GENERATED ALWAYS AS IDENTITY,
target_type text NOT NULL,
target_id text NOT NULL,
note text DEFAULT '' NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
updated_by text);
ALTER TABLE platform_admin_notes ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_announcements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
title text NOT NULL,
content text NOT NULL,
type text DEFAULT 'info',
is_active bool DEFAULT true,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
audience text DEFAULT 'portal' NOT NULL,
expires_at timestamptz,
kind text,
component text,
still_works text,
starts_at timestamptz,
ends_at timestamptz,
resolved_at timestamptz,
resolves_id uuid,
policy_path text);
ALTER TABLE platform_announcements ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_audit_log (
id bigint GENERATED ALWAYS AS IDENTITY,
ts timestamptz DEFAULT now() NOT NULL,
actor_uid text NOT NULL,
action text NOT NULL,
target_type text,
target_id text,
target_label text,
summary text,
details jsonb,
actor_ip text);
ALTER TABLE platform_audit_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_banned_discord_ids (
id bigint GENERATED ALWAYS AS IDENTITY,
discord_id text NOT NULL,
reason text,
created_by uuid,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE platform_banned_discord_ids ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_banned_subdomains (
id serial,
subdomain text NOT NULL,
reason text,
created_by text,
created_at timestamptz DEFAULT now());
ALTER TABLE platform_banned_subdomains ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_locations (
id bigint GENERATED ALWAYS AS IDENTITY,
kind text NOT NULL,
external_id int NOT NULL,
parent_id bigint,
star_system_id bigint,
name text NOT NULL,
nickname text,
code text,
path text,
is_available_live bool,
is_visible bool,
is_landable bool,
is_armistice bool,
is_decommissioned bool,
is_internal bool DEFAULT false NOT NULL,
is_hidden bool DEFAULT false NOT NULL,
pad_types text,
amenities jsonb DEFAULT '{}'::jsonb NOT NULL,
faction_name text,
jurisdiction_name text,
wiki_url text,
uex_date_added int,
uex_date_modified int,
last_synced_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE platform_locations ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_metrics_snapshot (
id bigint GENERATED ALWAYS AS IDENTITY,
captured_at timestamptz DEFAULT now() NOT NULL,
mrr_cents bigint DEFAULT 0 NOT NULL,
arr_cents bigint DEFAULT 0 NOT NULL,
active_subscriptions int DEFAULT 0 NOT NULL,
paying_orgs int DEFAULT 0 NOT NULL,
total_orgs int DEFAULT 0 NOT NULL,
by_tier jsonb,
details jsonb);
ALTER TABLE platform_metrics_snapshot ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_news_posts (
id uuid DEFAULT gen_random_uuid() NOT NULL,
slug text NOT NULL,
title text NOT NULL,
excerpt text DEFAULT '' NOT NULL,
body jsonb DEFAULT '{"type": "doc", "content": []}'::jsonb NOT NULL,
hero_image_url text,
status text DEFAULT 'draft' NOT NULL,
published_at timestamptz,
display_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
category text,
featured bool DEFAULT false NOT NULL,
announce_discord bool DEFAULT false NOT NULL,
discord_message_id text,
discord_channel_id text,
discord_announced_at timestamptz,
discord_announce_error text);
ALTER TABLE platform_news_posts ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_onlycitizens_feed (
id uuid DEFAULT gen_random_uuid() NOT NULL,
image_url text NOT NULL,
caption text,
credit text,
display_order int DEFAULT 0 NOT NULL,
is_active bool DEFAULT true NOT NULL,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now());
ALTER TABLE platform_onlycitizens_feed ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_roadmap_items (
id uuid DEFAULT gen_random_uuid() NOT NULL,
title text NOT NULL,
body jsonb DEFAULT '{"type": "doc", "content": []}'::jsonb NOT NULL,
status text DEFAULT 'planned' NOT NULL,
publish_status text DEFAULT 'draft' NOT NULL,
image_url text,
icon text,
accent text DEFAULT 'sky' NOT NULL,
display_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
tag text,
points jsonb DEFAULT '[]'::jsonb NOT NULL,
origin text DEFAULT 'platform' NOT NULL);
ALTER TABLE platform_roadmap_items ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_settings (
key text NOT NULL,
value jsonb,
updated_at timestamptz DEFAULT now());
ALTER TABLE platform_settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_ships (
id serial,
external_uuid text,
name text NOT NULL,
manufacturer text NOT NULL,
manufacturer_code text,
role text,
career text,
size text,
crew_min int DEFAULT 1,
crew_max int DEFAULT 1,
cargo_capacity int DEFAULT 0,
length numeric,
beam numeric,
height numeric,
mass int,
scm_speed int,
max_speed int,
health int,
shield_hp int,
image_url text,
wiki_url text,
pledge_url text,
msrp numeric,
description text,
production_status text,
updated_at timestamptz DEFAULT now(),
created_at timestamptz DEFAULT now(),
external_api_id int);
ALTER TABLE platform_ships ENABLE ROW LEVEL SECURITY;
CREATE TABLE platform_users (
id uuid NOT NULL,
email text NOT NULL,
stripe_customer_id text,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now(),
tokens_valid_from timestamptz,
reviewed_at timestamptz,
suspended_at timestamptz);
ALTER TABLE platform_users ENABLE ROW LEVEL SECURITY;
CREATE TABLE position_requirements (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
position_id int NOT NULL,
kind text NOT NULL,
certification_id int,
specialisation_id int,
tenure_days int,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE position_requirements ENABLE ROW LEVEL SECURITY;
CREATE TABLE pricing_tiers (
id serial,
tier_name text NOT NULL,
min_members int NOT NULL,
max_members int,
monthly_price_cents int NOT NULL,
annual_price_cents int NOT NULL,
currency text DEFAULT 'USD' NOT NULL,
stripe_monthly_price_id text,
stripe_annual_price_id text,
features jsonb DEFAULT '[]'::jsonb,
is_active bool DEFAULT true,
display_order int NOT NULL,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now());
ALTER TABLE pricing_tiers ENABLE ROW LEVEL SECURITY;
CREATE TABLE processed_stripe_events (
event_id text NOT NULL,
event_type text NOT NULL,
processed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE processed_stripe_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE push_subscriptions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
user_id int NOT NULL,
endpoint text,
p256dh text,
auth text,
user_agent text,
created_at timestamptz DEFAULT now() NOT NULL,
last_used_at timestamptz DEFAULT now() NOT NULL,
subscription jsonb);
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE TABLE qm_unit_ask_lines (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
ask_id uuid NOT NULL,
inventory_id bigint NOT NULL,
quantity_each int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE qm_unit_ask_lines ENABLE ROW LEVEL SECURITY;
CREATE TABLE qm_unit_asks (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
unit_id int NOT NULL,
requested_by_user_id int,
reason text NOT NULL,
operation_uuid uuid,
due_back_at timestamptz,
status text DEFAULT 'requested' NOT NULL,
decided_by int,
decided_at timestamptz,
decline_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE qm_unit_asks ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_catalog (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid,
slug text NOT NULL,
name text NOT NULL,
category text NOT NULL,
subcategory text,
attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
source text DEFAULT 'custom' NOT NULL,
thumbnail_url text,
wiki_url text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
external_uuid text,
external_id bigint,
is_vehicle_item bool DEFAULT false NOT NULL,
is_commodity bool DEFAULT false NOT NULL,
is_harvestable bool DEFAULT false NOT NULL,
screenshot_url text,
store_url text,
company_name text,
vehicle_name text,
quality int,
size_label text,
color text,
color2 text,
game_version text,
platform_category_id bigint,
last_synced_at timestamptz);
ALTER TABLE quartermaster_catalog ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_inventory (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
catalog_id bigint,
custom_name text,
location_id bigint,
condition text DEFAULT 'pristine' NOT NULL,
acquired_at timestamptz DEFAULT now() NOT NULL,
notes text,
is_archived bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE quartermaster_inventory ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_inventory_movements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
inventory_id bigint NOT NULL,
delta int NOT NULL,
reason text NOT NULL,
actor_user_id int NOT NULL,
related_issuance_id bigint,
notes text,
created_at timestamptz DEFAULT now() NOT NULL,
era_id bigint,
related_contract_id uuid,
related_stage_id bigint);
ALTER TABLE quartermaster_inventory_movements ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_issuances (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
inventory_id bigint NOT NULL,
issued_to_user_id int NOT NULL,
quantity int NOT NULL,
status text DEFAULT 'active' NOT NULL,
requested_at timestamptz,
issued_at timestamptz,
due_back_at timestamptz,
returned_at timestamptz,
returned_quantity int,
outcome text,
requested_by_user_id int,
issued_by_user_id int,
closed_by_user_id int,
notes text,
operation_id bigint,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
operation_uuid uuid,
decline_reason text,
declined_at timestamptz,
wiped_era_id bigint,
last_chased_at timestamptz,
chase_count int DEFAULT 0 NOT NULL,
blueprint_request_id bigint,
unit_ask_id uuid);
ALTER TABLE quartermaster_issuances ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_levels (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
location_id bigint NOT NULL,
catalog_id bigint,
custom_name text,
min_level int NOT NULL,
set_by_id int,
set_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE quartermaster_levels ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_locations (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
type text DEFAULT 'custom' NOT NULL,
parent_id bigint,
description text,
sort_order int DEFAULT 0 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
platform_location_id bigint,
archived_at timestamptz,
archived_by_id int,
user_ship_id int);
ALTER TABLE quartermaster_locations ENABLE ROW LEVEL SECURITY;
CREATE TABLE quartermaster_platform_categories (
id bigint GENERATED ALWAYS AS IDENTITY,
uex_category_id int NOT NULL,
uex_category_name text NOT NULL,
uex_section text,
display_name text NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
is_hidden bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE quartermaster_platform_categories ENABLE ROW LEVEL SECURITY;
CREATE TABLE radio_channels (
id text NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
type text DEFAULT 'public',
color text DEFAULT 'text-slate-400',
sort_order int DEFAULT 0);
ALTER TABLE radio_channels ENABLE ROW LEVEL SECURITY;
CREATE TABLE rank_mappings (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
discord_role_id text NOT NULL,
rank_id int,
role_id int,
written_by int);
ALTER TABLE rank_mappings ENABLE ROW LEVEL SECURITY;
CREATE TABLE ranks (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name varchar NOT NULL,
icon_url text,
sort_order int DEFAULT 0,
abbreviation text);
ALTER TABLE ranks ENABLE ROW LEVEL SECURITY;
CREATE TABLE release_notices (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
version text NOT NULL,
module text NOT NULL,
key text NOT NULL,
priority smallint DEFAULT 50 NOT NULL,
audience_permission text,
title text NOT NULL,
body text NOT NULL,
link text,
link_label text,
action_source text,
action_id text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE release_notices ENABLE ROW LEVEL SECURITY;
CREATE TABLE reputation_history (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int,
admin_user_id int NOT NULL,
change_date timestamptz DEFAULT now() NOT NULL,
old_reputation int NOT NULL,
new_reputation int NOT NULL,
reason text NOT NULL);
ALTER TABLE reputation_history ENABLE ROW LEVEL SECURITY;
CREATE TABLE request_responders (
request_id varchar NOT NULL,
user_id int NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
element_id uuid,
crew_callsign text);
ALTER TABLE request_responders ENABLE ROW LEVEL SECURITY;
CREATE TABLE role_permissions (
role_id int NOT NULL,
permission_id int NOT NULL);
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
CREATE TABLE roles (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
description text,
is_system bool DEFAULT false);
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
CREATE TABLE sanction_actions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
target_user_id int NOT NULL,
source text NOT NULL,
hr_case_id uuid,
judgment_id uuid,
item_key text NOT NULL,
kind text NOT NULL,
mode text NOT NULL,
state text NOT NULL,
holder_id bigint,
order_id uuid,
election_id bigint,
params jsonb DEFAULT '{}'::jsonb NOT NULL,
conduct_id int,
suspension_id uuid,
ledger_entry_id uuid,
transfer_case_id uuid,
notified_at timestamptz,
answered_by int,
answered_at timestamptz,
answered_reason text,
undoes_action_id uuid,
created_by int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE sanction_actions ENABLE ROW LEVEL SECURITY;
CREATE TABLE security_clearances (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
level int NOT NULL,
name text NOT NULL,
description text);
ALTER TABLE security_clearances ENABLE ROW LEVEL SECURITY;
CREATE TABLE security_events (
id bigint GENERATED ALWAYS AS IDENTITY,
ts timestamptz DEFAULT now() NOT NULL,
event text NOT NULL,
outcome text,
actor_user_id text,
actor_ip text,
ip_source text,
action text,
organization_id uuid,
details jsonb);
ALTER TABLE security_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE security_limiting_markers (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
code text NOT NULL,
description text,
sync_restricted bool DEFAULT false);
ALTER TABLE security_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE service_requests (
id varchar NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
client_id int,
unregistered_client_rsi_handle varchar,
service_type varchar NOT NULL,
description text NOT NULL,
location varchar NOT NULL,
status service_request_status NOT NULL,
urgency urgency_level NOT NULL,
threat_level threat_level DEFAULT 'None'::threat_level NOT NULL,
lead_responder_id int,
uec_earned int,
medigel_consumed numeric DEFAULT 0.00,
client_rating int,
rated bool DEFAULT false,
notes text,
discord_message_id varchar,
party_info text,
secondary_client_handles text[] DEFAULT '{}'::text[],
client_feedback text,
door text,
queued_reason text,
stood_down_reason text,
operation_id uuid,
triaged_at timestamptz,
accepted_at timestamptz,
closed_at timestamptz,
rating_dismissed_at timestamptz,
partner_org_id uuid,
partner_stamped_at timestamptz);
ALTER TABLE service_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE service_types (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name varchar NOT NULL,
icon text,
color text,
description text,
is_active bool DEFAULT true,
created_at timestamptz DEFAULT now(),
discord_channel_id text);
ALTER TABLE service_types ENABLE ROW LEVEL SECURITY;
CREATE TABLE settings (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
key varchar NOT NULL,
value jsonb);
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
CREATE TABLE specialization_tags (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name varchar NOT NULL,
description text,
icon text,
image_url text);
ALTER TABLE specialization_tags ENABLE ROW LEVEL SECURITY;
CREATE TABLE status_history (
id serial,
request_id varchar,
updated_at timestamptz DEFAULT now() NOT NULL,
status service_request_status NOT NULL,
updated_by int,
note text,
client_visible bool DEFAULT false NOT NULL);
ALTER TABLE status_history ENABLE ROW LEVEL SECURITY;
CREATE TABLE support_report_events (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
report_id uuid NOT NULL,
at timestamptz DEFAULT now() NOT NULL,
actor text NOT NULL,
actor_user_id int,
act text NOT NULL,
words text);
ALTER TABLE support_report_events ENABLE ROW LEVEL SECURITY;
CREATE TABLE support_reports (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
kind text NOT NULL,
reporter_id int,
portal_user_id uuid,
screen text,
words text NOT NULL,
what_instead text,
blocking bool DEFAULT false NOT NULL,
envelope jsonb,
frame_path text,
frame_bytes int,
frame_sent bool DEFAULT false NOT NULL,
frame_deleted_at timestamptz,
lane text,
state text DEFAULT 'with_org' NOT NULL,
state_words text,
credit_ok bool DEFAULT false NOT NULL,
fingerprint text,
witness_count int DEFAULT 1 NOT NULL,
merged_into uuid,
thread_id uuid,
origin text DEFAULT 'org' NOT NULL,
escalated_at timestamptz,
escalated_by int,
question text,
answer text,
answered_at timestamptz,
valve_offered_at timestamptz,
billing_kind text,
billing_invoices text[] DEFAULT '{}'::text[] NOT NULL,
checklist jsonb,
last_moved_at timestamptz DEFAULT now() NOT NULL,
closed_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
frame_reach jsonb);
ALTER TABLE support_reports ENABLE ROW LEVEL SECURITY;
CREATE TABLE support_threads (
id uuid DEFAULT gen_random_uuid() NOT NULL,
kind text NOT NULL,
fingerprint text,
title text,
state text DEFAULT 'with_platform' NOT NULL,
fixed_in_build text,
release_line text,
roadmap_item_id uuid,
size text,
votable bool DEFAULT false NOT NULL,
blocking bool DEFAULT false NOT NULL,
org_count int DEFAULT 0 NOT NULL,
voice_orgs int DEFAULT 0 NOT NULL,
voice_members int DEFAULT 0 NOT NULL,
help_answer_id text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE support_threads ENABLE ROW LEVEL SECURITY;
CREATE TABLE support_voices (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
thread_id uuid NOT NULL,
month date NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE support_voices ENABLE ROW LEVEL SECURITY;
CREATE TABLE sweep_actions (
id bigint GENERATED BY DEFAULT AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
job text NOT NULL,
subject text,
record_id text,
outcome text NOT NULL,
count int DEFAULT 1 NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE sweep_actions ENABLE ROW LEVEL SECURITY;
CREATE TABLE synced_discord_roles (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
id text NOT NULL,
name text NOT NULL,
color text NOT NULL);
ALTER TABLE synced_discord_roles ENABLE ROW LEVEL SECURITY;
CREATE TABLE treasury_accounts (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
type text DEFAULT 'general' NOT NULL,
description text,
balance_cached bigint DEFAULT 0 NOT NULL,
is_active bool DEFAULT true NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
game_handle text,
drift_checked_at timestamptz,
drift_seen_at timestamptz,
drift_cached bigint,
drift_computed bigint,
first_run bool);
ALTER TABLE treasury_accounts ENABLE ROW LEVEL SECURITY;
CREATE TABLE treasury_ledger_entries (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
account_id bigint NOT NULL,
entry_type text NOT NULL,
amount bigint NOT NULL,
status text DEFAULT 'pending' NOT NULL,
memo text,
counterparty_user_id int,
counterparty_text text,
operation_id bigint,
related_inventory_id bigint,
related_entry_id uuid,
transfer_group_id uuid,
created_by_user_id int NOT NULL,
approved_by_user_id int,
approved_at timestamptz,
notes text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
category text,
source text,
source_id text,
operation_uuid uuid,
finished_request_id uuid,
rejection_reason text);
ALTER TABLE treasury_ledger_entries ENABLE ROW LEVEL SECURITY;
CREATE TABLE treasury_statements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
request_id uuid NOT NULL,
game_handle text NOT NULL,
accounts jsonb NOT NULL,
entry_count int NOT NULL,
ledger_total bigint NOT NULL,
typed_total bigint NOT NULL,
difference bigint NOT NULL,
reason text,
correction_account_id bigint,
correction_entry_id uuid,
filed_by int,
filed_at timestamptz DEFAULT now() NOT NULL,
closed_at timestamptz,
closed_by int,
close_note text);
ALTER TABLE treasury_statements ENABLE ROW LEVEL SECURITY;
CREATE TABLE trusted_intel_feeds (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
label text NOT NULL,
url text NOT NULL,
api_key text NOT NULL,
last_synced_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
sync_reports bool DEFAULT true NOT NULL,
sync_warrants bool DEFAULT true NOT NULL,
sync_bulletins bool DEFAULT true NOT NULL,
inbound_max_clearance int DEFAULT 5 NOT NULL,
partner_organization_id uuid,
pull_claimed_at timestamptz,
last_pull_at timestamptz,
last_pull_outcome text);
ALTER TABLE trusted_intel_feeds ENABLE ROW LEVEL SECURITY;
CREATE TABLE unit_posts (
id uuid DEFAULT gen_random_uuid() NOT NULL,
unit_id int NOT NULL,
author_id int,
content text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
pinned bool DEFAULT false);
ALTER TABLE unit_posts ENABLE ROW LEVEL SECURITY;
CREATE TABLE units (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name varchar NOT NULL,
parent_unit_id int,
sort_order int DEFAULT 0,
leader_id int,
logo_url text,
banner_url text,
motto text,
description text,
has_radio_channel bool DEFAULT true NOT NULL,
linked_channel_id text,
is_restricted bool DEFAULT false NOT NULL);
ALTER TABLE units ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_certifications (
user_id int NOT NULL,
certification_id int NOT NULL,
awarded_at timestamptz DEFAULT now() NOT NULL,
awarded_by int,
reviewed_at timestamptz,
reviewed_by int,
announced_at timestamptz);
ALTER TABLE user_certifications ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_commendations (
id serial,
user_id int,
commendation_id int,
awarded_at timestamptz DEFAULT now() NOT NULL,
awarded_by int,
reason text NOT NULL,
operation_uuid uuid,
reputation_value int DEFAULT 0 NOT NULL);
ALTER TABLE user_commendations ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_hr_position_history (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
position_id bigint,
started_at timestamptz DEFAULT now() NOT NULL,
ended_at timestamptz,
end_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
assigned_by int,
reason text,
position_label text);
ALTER TABLE user_hr_position_history ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_limiting_markers (
user_id int NOT NULL,
marker_id int NOT NULL);
ALTER TABLE user_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_presence (
user_id int NOT NULL,
organization_id uuid,
last_active_at timestamptz,
avatar_refreshed_at timestamptz);
ALTER TABLE user_presence ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_ships (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
ship_id int NOT NULL,
custom_name text,
loadout_notes text,
status ship_status DEFAULT 'Active'::ship_status NOT NULL,
is_primary bool DEFAULT false,
created_at timestamptz DEFAULT now(),
updated_at timestamptz DEFAULT now() NOT NULL,
claim_level text DEFAULT 'visible' NOT NULL,
condition text,
berth_id int,
cover_until date,
cover_lti bool DEFAULT false NOT NULL,
cover_told smallint DEFAULT 0 NOT NULL,
org_owned bool DEFAULT false NOT NULL,
lent_out bool DEFAULT false NOT NULL,
in_storage bool DEFAULT false NOT NULL,
archived_at timestamptz,
archived_by int,
archive_reason text,
insurance_opened_at timestamptz,
insurance_due_at timestamptz);
ALTER TABLE user_ships ENABLE ROW LEVEL SECURITY;
CREATE TABLE user_specializations (
user_id int NOT NULL,
specialization_id int NOT NULL);
ALTER TABLE user_specializations ENABLE ROW LEVEL SECURITY;
CREATE TABLE users (
id serial,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
auth_user_id uuid,
created_at timestamptz DEFAULT now() NOT NULL,
discord_id text NOT NULL,
name text NOT NULL,
avatar_url text,
rsi_handle varchar NOT NULL,
reputation int DEFAULT 50 NOT NULL,
role_id int NOT NULL,
rank_id int,
unit_id int,
clearance_level_id int,
position_id int,
secondary_position_id int,
job_title text,
is_duty bool DEFAULT false NOT NULL,
admin_notes text,
personnel_notes text,
voice_channel_name varchar,
deleted_at timestamptz,
rsi_handle_pending varchar,
rsi_verification_code varchar,
last_active_at timestamptz,
discord_synced_at timestamptz,
probation_start timestamptz,
probation_end timestamptz,
avatar_refreshed_at timestamptz,
display_name text,
timezone text,
date_format text,
is_affiliate bool DEFAULT false NOT NULL,
is_vip bool DEFAULT false NOT NULL,
tenure_start_date timestamptz,
tokens_valid_from timestamptz,
home_layout jsonb,
release_seen_version text,
departed_at timestamptz,
departed_by_id int,
departed_reason text,
clearance_reviewed_at timestamptz,
former_member_no int,
rsi_verified bool DEFAULT true NOT NULL);
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE TABLE warehouse_catalog (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
name text NOT NULL,
category text NOT NULL,
quality_label text,
unit text DEFAULT 'units' NOT NULL,
description text,
archived_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
platform_commodity_id bigint,
price_per_unit_uec bigint,
price_set_at timestamptz);
ALTER TABLE warehouse_catalog ENABLE ROW LEVEL SECURITY;
CREATE TABLE warehouse_movements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
stock_id bigint NOT NULL,
delta int NOT NULL,
reason text NOT NULL,
actor_user_id int NOT NULL,
related_request_id uuid,
related_movement_id uuid,
notes text,
created_at timestamptz DEFAULT now() NOT NULL,
related_contract_id uuid,
era_id bigint,
related_stage_id bigint);
ALTER TABLE warehouse_movements ENABLE ROW LEVEL SECURITY;
CREATE TABLE warehouse_platform_categories (
id bigint GENERATED ALWAYS AS IDENTITY,
slug text NOT NULL,
uex_kind text NOT NULL,
display_name text NOT NULL,
sort_order int DEFAULT 0 NOT NULL,
is_hidden bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE warehouse_platform_categories ENABLE ROW LEVEL SECURITY;
CREATE TABLE warehouse_platform_commodities (
id bigint GENERATED ALWAYS AS IDENTITY,
external_id int NOT NULL,
external_uuid text,
slug text NOT NULL,
name text NOT NULL,
code text,
kind text,
weight_scu numeric,
price_buy numeric,
price_sell numeric,
is_available bool,
is_available_live bool,
is_visible bool,
is_extractable bool,
is_mineral bool,
is_raw bool,
is_pure bool,
is_refined bool,
is_refinable bool,
is_harvestable bool,
is_buyable bool,
is_sellable bool,
is_temporary bool,
is_illegal bool,
is_volatile_qt bool,
is_volatile_time bool,
is_inert bool,
is_explosive bool,
is_buggy bool,
is_fuel bool,
wiki_url text,
platform_category_id bigint,
uex_date_added int,
uex_date_modified int,
last_synced_at timestamptz,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE warehouse_platform_commodities ENABLE ROW LEVEL SECURITY;
CREATE TABLE warehouse_requests (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
stock_id bigint NOT NULL,
requested_by_user_id int,
requested_quantity int NOT NULL,
reason_category text NOT NULL,
reason_notes text,
status text DEFAULT 'pending' NOT NULL,
approved_by_user_id int,
approved_at timestamptz,
fulfilled_movement_id uuid,
fulfilled_at timestamptz,
denial_reason text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
approved_quantity int,
requester_org_id uuid,
requester_label text,
alliance_term_id uuid,
blueprint_request_id bigint);
ALTER TABLE warehouse_requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE warehouse_stock (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
catalog_id bigint NOT NULL,
location_id bigint NOT NULL,
notes text,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
min_level int,
min_level_set_by_id int,
min_level_set_at timestamptz);
ALTER TABLE warehouse_stock ENABLE ROW LEVEL SECURITY;
CREATE TABLE warrant_limiting_markers (
warrant_id uuid NOT NULL,
marker_id int NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL);
ALTER TABLE warrant_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE warrant_notes (
id bigint GENERATED ALWAYS AS IDENTITY,
warrant_id uuid NOT NULL,
author_id int,
content text NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE warrant_notes ENABLE ROW LEVEL SECURITY;
CREATE TABLE warrants (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
target_rsi_handle text NOT NULL,
reason text NOT NULL,
action warrant_action NOT NULL,
uec_reward bigint NOT NULL,
status warrant_status DEFAULT 'Active'::warrant_status NOT NULL,
issued_by int,
claimed_by int,
claimed_at timestamptz,
notes text,
source_feed_id uuid,
external_id uuid,
severity text,
instruction text,
review_due_at timestamptz,
review_flagged_at timestamptz,
closed_at timestamptz,
closed_by int,
closed_reason text,
classification_level int DEFAULT 0 NOT NULL,
subject_id uuid,
source_label text);
ALTER TABLE warrants ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_contributors (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
page_id uuid NOT NULL,
user_id int NOT NULL,
first_at timestamptz DEFAULT now() NOT NULL,
last_at timestamptz DEFAULT now() NOT NULL,
seeded bool DEFAULT false NOT NULL);
ALTER TABLE wiki_page_contributors ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_drafts (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
page_id uuid,
parent_page_id uuid,
title text,
template text DEFAULT 'plain' NOT NULL,
content jsonb DEFAULT '{"type": "doc", "content": []}'::jsonb NOT NULL,
base_updated_at timestamptz,
saved_at timestamptz DEFAULT now() NOT NULL,
seen_level int,
seen_caveats int[]);
ALTER TABLE wiki_page_drafts ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_edit_claims (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
page_id uuid NOT NULL,
user_id int NOT NULL,
heartbeat_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE wiki_page_edit_claims ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_limiting_markers (
page_id uuid NOT NULL,
marker_id int NOT NULL);
ALTER TABLE wiki_page_limiting_markers ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_links (
id bigint GENERATED ALWAYS AS IDENTITY,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
from_kind text NOT NULL,
from_page_id uuid,
from_id text NOT NULL,
nid text NOT NULL,
to_kind text NOT NULL,
to_id text,
label text,
removed bool DEFAULT false NOT NULL,
required bool DEFAULT false NOT NULL,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE wiki_page_links ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_marks (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
page_id uuid NOT NULL,
user_id int NOT NULL,
kind text NOT NULL,
reason text,
note text,
created_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE wiki_page_marks ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_page_sections (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
page_id uuid NOT NULL,
ord smallint NOT NULL,
heading_id text,
heading text,
body_text text DEFAULT '' NOT NULL,
search_tsv tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english'::regconfig, COALESCE(heading, ''::text)), 'B'::"char") || setweight(to_tsvector('english'::regconfig, body_text), 'C'::"char"))) STORED);
ALTER TABLE wiki_page_sections ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_pages (
id uuid DEFAULT gen_random_uuid() NOT NULL,
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
parent_page_id uuid,
title text NOT NULL,
slug text NOT NULL,
content jsonb DEFAULT '{}'::jsonb,
classification_level int DEFAULT 0,
sort_order int DEFAULT 0,
created_by_id int,
updated_by_id int,
created_at timestamptz DEFAULT now() NOT NULL,
updated_at timestamptz DEFAULT now() NOT NULL,
menu_structure_locked bool DEFAULT false NOT NULL,
template text DEFAULT 'plain' NOT NULL,
summary text,
cover_image_url text,
facts jsonb DEFAULT '[]'::jsonb NOT NULL,
doctrine_status text,
checked_at timestamptz,
checked_by_id int,
reading_minutes smallint,
excerpt text DEFAULT '' NOT NULL,
word_count int DEFAULT 0 NOT NULL,
search_tsv tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english'::regconfig, COALESCE(title, ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, COALESCE(summary, ''::text)), 'B'::"char"))) STORED,
helped_count int DEFAULT 0 NOT NULL,
stale_count int DEFAULT 0 NOT NULL,
stale_told_at timestamptz,
show_in_help bool DEFAULT false NOT NULL,
help_screen text,
help_answers text[] DEFAULT '{}'::text[] NOT NULL);
ALTER TABLE wiki_pages ENABLE ROW LEVEL SECURITY;
CREATE TABLE wiki_path_progress (
organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
user_id int NOT NULL,
path_page_id uuid NOT NULL,
step_page_id uuid NOT NULL,
completed_at timestamptz DEFAULT now() NOT NULL);
ALTER TABLE wiki_path_progress ENABLE ROW LEVEL SECURITY;

-- The organisation itself: its name, its modules, its first day. 15.x kept each module as {"enabled": ...}, which is how v16 reads it.
-- A bare true or false did nothing there, and v16 would take some of them for a switch
INSERT INTO pricing_tiers (tier_name, min_members, max_members, monthly_price_cents, annual_price_cents, features, is_active, display_order)
VALUES ('self_hosted', 0, NULL, 0, 0, '[]', true, 0);
INSERT INTO organizations (id, slug, name, pricing_tier, tier_override, tier_override_reason, subscription_status, member_count, created_at, features)
SELECT '00000000-0000-4000-8000-000000000001', 'org', coalesce(nullif(btrim((SELECT CASE WHEN jsonb_typeof(value::jsonb) = 'object' THEN left(value::jsonb ->> 'name', 120) END FROM before_v16.settings WHERE key = 'brandingConfig' LIMIT 1)), ''), 'My organisation'),
 'self_hosted', true, 'Self-hosted', 'active', 0, coalesce((SELECT min(created_at) FROM before_v16.users), now()),
 coalesce((SELECT jsonb_object_agg(f.key, f.value) FROM before_v16.settings s CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(s.value::jsonb) = 'object' THEN s.value::jsonb ELSE '{}' END) f WHERE s.key = 'orgFeatures' AND jsonb_typeof(f.value) = 'object'), '{}');

-- Every old row into its new table
DO $$
DECLARE
 r record;
 y record;
 c record;
 v_cols text;
 v_vals text;
 v_expr text;
 v_n bigint;
 v_was bigint;
 v_where text;
BEGIN
 -- Columns of yours: on the old table, unknown to every MyRSI version
 DELETE FROM before_v16.yours z WHERE z.kind = 'column' AND (z.on_table || '.' || z.name = ANY (regexp_split_to_array(current_setting('myrsi.old_columns'), '\s+'))
  OR to_regclass(format('public.%I', z.on_table)) IS NULL
  OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass(format('public.%I', z.on_table)) AND a.attname = z.name AND NOT a.attisdropped));
 FOR y IN SELECT * FROM before_v16.yours WHERE kind = 'column' ORDER BY id LOOP
  BEGIN
   EXECUTE y.sql;
  EXCEPTION WHEN OTHERS THEN
   RAISE EXCEPTION 'Your own column "%" on the table "%" could not be carried over: %. Nothing was changed.', y.name, y.on_table, SQLERRM;
  END;
 END LOOP;

 CREATE TEMP TABLE conv (t text, c text, expr text, need text) ON COMMIT DROP;
 INSERT INTO conv VALUES
 -- An outside advisory's id is now a true id. One that was not becomes a steady stand-in made from it
 ('warrants', 'external_id', $x$CASE WHEN o.external_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN o.external_id::uuid ELSE md5(o.external_id)::uuid END$x$, 'external_id'),
 ('users', 'avatar_url', $x$CASE WHEN o.avatar_url ~ '^https://cdn\.discordapp\.com/' THEN o.avatar_url END$x$, 'avatar_url'),
 ('api_keys', 'scopes', $x$coalesce(o.scopes, '{feed,alliance}')$x$, 'scopes'),
 ('api_keys', 'scopes', $x$'{feed,alliance}'::text[]$x$, '!scopes'),
 ('api_keys', 'revoked_by', 'CASE WHEN EXISTS (SELECT 1 FROM before_v16.users u WHERE u.id = o.revoked_by) THEN o.revoked_by END', 'revoked_by'),
 ('quartermaster_catalog', 'organization_id', $x$CASE WHEN o.source <> 'platform' THEN '00000000-0000-4000-8000-000000000001'::uuid END$x$, 'source'),
 ('user_presence', 'organization_id', $x$'00000000-0000-4000-8000-000000000001'::uuid$x$, ''),
 ('security_events', 'organization_id', $x$'00000000-0000-4000-8000-000000000001'::uuid$x$, ''),
 ('security_events', 'ts', 'o.created_at', 'created_at'),
 ('security_events', 'details', $x$CASE WHEN o.actor_label IS NULL THEN o.details WHEN o.details IS NULL OR jsonb_typeof(o.details) = 'object' THEN coalesce(o.details, '{}') || jsonb_build_object('actorLabel', o.actor_label) ELSE jsonb_build_object('details', o.details, 'actorLabel', o.actor_label) END$x$, 'actor_label'),
 ('hr_applications', 'kind', $x$CASE o.referral_source WHEN 'INTERNAL_TRANSFER' THEN 'transfer' WHEN 'SECURITY_VETTING' THEN 'vetting' WHEN 'INTERNAL_CASE' THEN 'conduct' ELSE 'application' END$x$, 'referral_source'),
 ('marketplace_reports', 'reviewed_by_id', 'NULL::uuid', ''),
 ('marketplace_reports', 'decided_by_user_id', $x$CASE WHEN o.status IN ('actioned', 'dismissed') THEN o.reviewed_by_id END$x$, 'reviewed_by_id'),
 ('marketplace_reports', 'decided_at', $x$CASE WHEN o.status IN ('actioned', 'dismissed') THEN coalesce(o.reviewed_at, o.created_at) END$x$, 'reviewed_at'),
 ('marketplace_reports', 'decision_words', $x$CASE WHEN o.status IN ('actioned', 'dismissed') THEN 'Decided before version 16.' END$x$, 'status'),
 ('marketplace_contract_considerations', 'id', 'gen_random_uuid()', ''),
 ('marketplace_contract_considerations', 'component_type', $x$'item'$x$, ''),
 ('marketplace_listing_considerations', 'id', 'gen_random_uuid()', ''),
 ('marketplace_listing_considerations', 'component_type', $x$'item'$x$, ''),
 ('marketplace_listing_considerations', 'notes', $x$CASE o.component_type WHEN 'offer' THEN 'Offered' || coalesce(': ' || nullif(btrim(o.notes), ''), '') ELSE o.notes END$x$, 'component_type'),
 ('government_election_candidates', 'vote_percentage', 'CASE WHEN o.vote_percentage IS NOT NULL THEN least(greatest(o.vote_percentage, 0), 100) END', 'vote_percentage'),
 ('government_elections', 'min_voter_turnout_pct', 'CASE WHEN o.min_voter_turnout_pct IS NOT NULL THEN least(greatest(o.min_voter_turnout_pct, 0), 100) END', 'min_voter_turnout_pct'),
 ('government_elections', 'min_vote_threshold_pct', 'CASE WHEN o.min_vote_threshold_pct IS NOT NULL THEN least(greatest(o.min_vote_threshold_pct, 0), 100) END', 'min_vote_threshold_pct'),
 ('intel_bulletins', 'source_feed_id', 'o.source_organization_id', 'source_organization_id'),
 ('intel_bulletins', 'source_organization_id', 'NULL::uuid', '');

 FOR r IN SELECT n.oid AS n, o.oid AS o, n.relname FROM pg_class n JOIN pg_class o ON o.relnamespace = 'before_v16'::regnamespace AND o.relname = n.relname AND o.relkind = 'r'
   WHERE n.relnamespace = 'public'::regnamespace AND n.relkind = 'r' AND n.relname = ANY (regexp_split_to_array(current_setting('myrsi.tables'), '\s+'))
    -- The partner list means something else now; the votes are carried over by hand further down
    AND n.relname NOT IN ('operation_allied_orgs', 'government_election_votes', 'government_motion_votes', 'government_election_voter_registry') ORDER BY 3 LOOP
  v_cols := NULL; v_vals := NULL;
  FOR c IN SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS ty, a.atttypid, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS df, b.attname AS had, b.atttypid AS oldty,
     (SELECT x.expr FROM conv x WHERE x.t = r.relname AND x.c = a.attname AND CASE WHEN x.need = '' THEN true
       ELSE EXISTS (SELECT 1 FROM pg_attribute q WHERE q.attrelid = r.o AND q.attname = ltrim(x.need, '!') AND NOT q.attisdropped) <> (x.need LIKE '!%') END LIMIT 1) AS special
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    LEFT JOIN pg_attribute b ON b.attrelid = r.o AND b.attname = a.attname AND NOT b.attisdropped
    WHERE a.attrelid = r.n AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' ORDER BY a.attnum LOOP
   v_expr := CASE WHEN c.special IS NOT NULL THEN c.special WHEN c.had IS NULL THEN NULL
    WHEN c.oldty <> c.atttypid THEN format('o.%I::text::%s', c.attname, c.ty)
    WHEN c.attnotnull AND c.df IS NOT NULL AND c.df !~ 'nextval' THEN format('coalesce(o.%I, %s)', c.attname, c.df)
    ELSE format('o.%I', c.attname) END;
   CONTINUE WHEN v_expr IS NULL;
   v_cols := concat_ws(', ', v_cols, quote_ident(c.attname));
   v_vals := concat_ws(', ', v_vals, v_expr);
  END LOOP;
  -- A log line that belongs to no application was never shown and has nowhere to go
  v_where := CASE r.relname WHEN 'hr_application_logs' THEN ' WHERE o.application_id IS NOT NULL' ELSE '' END;
  BEGIN
   EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM ONLY before_v16.%I o%s', r.relname, v_cols, v_vals, r.relname, v_where);
   GET DIAGNOSTICS v_n = ROW_COUNT;
   EXECUTE format('SELECT count(*) FROM ONLY before_v16.%I o%s', r.relname, v_where) INTO v_was;
  EXCEPTION WHEN OTHERS THEN
   RAISE EXCEPTION 'The rows of the table "%" could not be carried over: %. Nothing was changed.', r.relname, SQLERRM;
  END;
  -- Without this the database guesses at the sizes, and a large install waits minutes for the next steps
  IF v_n > 100 THEN
   EXECUTE format('ANALYZE public.%I', r.relname);
  END IF;
  IF v_n <> v_was THEN
   RAISE EXCEPTION 'The table "%" had % rows and % arrived. Nothing was changed.', r.relname, v_was, v_n;
  END IF;
 END LOOP;
 PERFORM before_v16.note((SELECT count(*) FROM before_v16.hr_application_logs WHERE application_id IS NULL), 'recruitment log line belonged to no application and was left out. It is ' || before_v16.kept_where() || '.', 'recruitment log lines belonged to no application and were left out. They are ' || before_v16.kept_where() || '.');

 -- 15.x kept its partners' operations under a name that means something else now
 IF to_regclass('before_v16.alliance_peers') IS NOT NULL AND to_regclass('before_v16.operation_allied_orgs') IS NOT NULL THEN
  INSERT INTO public.operation_federated_orgs (id, operation_id, peer_id, accepted, invited_at, accepted_at)
  SELECT id, operation_id, peer_id, accepted, invited_at, accepted_at FROM before_v16.operation_allied_orgs;
  -- Every partner is also a trusted source. An empty key means the partner link brings the news, not a feed.
  -- 15.x kept its plain feeds in the partner list too ('manual', 'legacy'); those are feeds again, with their key
  INSERT INTO public.trusted_intel_feeds (id, label, url, api_key, sync_reports, sync_warrants, sync_bulletins, last_synced_at, inbound_max_clearance, created_at)
  SELECT id, label, base_url, CASE WHEN pairing_state IN ('legacy', 'manual') THEN coalesce(outbound_key_enc, '') ELSE '' END,
   channels->>'reports' IS DISTINCT FROM 'false', channels->>'warrants' IS DISTINCT FROM 'false', channels->>'bulletins' IS DISTINCT FROM 'false',
   CASE WHEN pairing_state IN ('legacy', 'manual') THEN intel_synced_at END, inbound_max_clearance, created_at FROM public.alliance_peers;
  DELETE FROM public.alliance_peers WHERE pairing_state IN ('legacy', 'manual');
 END IF;
END $$;

-- Counters go on from where they were
DO $$
DECLARE
 y record;
 v_old text;
 v_max bigint;
 v_last bigint;
 v_called boolean;
BEGIN
 PERFORM set_config('search_path', '', true);
 FOR y IN SELECT c.oid, c.relname, a.attname, coalesce(pg_get_serial_sequence(format('public.%I', c.relname), a.attname), (regexp_match(pg_get_expr(d.adbin, d.adrelid), 'nextval\(''(.*?)''::regclass'))[1]) AS seq
   FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ANY (regexp_split_to_array(current_setting('myrsi.tables'), '\s+')) AND (a.attidentity <> '' OR pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%') LOOP
  EXECUTE format('SELECT max(%I) FROM public.%I', y.attname, y.relname) INTO v_max;
  v_last := NULL; v_called := false;
  v_old := CASE WHEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass(format('before_v16.%I', y.relname)) AND a.attname = y.attname AND NOT a.attisdropped) THEN
   coalesce(pg_get_serial_sequence(format('before_v16.%I', y.relname), y.attname), (SELECT (regexp_match(pg_get_expr(d.adbin, d.adrelid), 'nextval\(''(.*?)''::regclass'))[1] FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = to_regclass(format('before_v16.%I', y.relname)) AND a.attname = y.attname)) END;
  IF v_old IS NOT NULL THEN
   EXECUTE format('SELECT last_value, is_called FROM %s', v_old) INTO v_last, v_called;
  END IF;
  IF v_max > 0 OR v_called THEN
   PERFORM setval(y.seq, greatest(v_max, CASE WHEN v_called THEN v_last END, 1));
  END IF;
 END LOOP;
 PERFORM set_config('search_path', 'public, pg_temp', true);
END $$;

-- The four roles MyRSI made, found as v16 finds them (its lib/clientRolePlacement.ts): by name among them first. By place only where no name
-- tells, and never the client's. Nothing when it cannot be told
CREATE FUNCTION before_v16.role_slot(p text) RETURNS int LANGUAGE sql STABLE AS $$
 WITH r AS (SELECT id, lower(btrim(name, E' \t\r\n')) AS n, coalesce(is_system, false) AS s, (SELECT count(*) FROM public.roles WHERE is_system) AS k FROM public.roles),
 c AS (SELECT CASE (SELECT count(*) FROM r WHERE n = 'client' AND (s OR k = 0))
   WHEN 1 THEN (SELECT id FROM r WHERE n = 'client' AND (s OR k = 0 AND NOT EXISTS (SELECT 1 FROM r x WHERE x.n NOT IN ('client', 'member', 'dispatcher', 'admin'))))
   WHEN 0 THEN (SELECT min(id) FROM r WHERE s AND k = 4 AND n NOT IN ('member', 'dispatcher', 'admin') AND (SELECT count(DISTINCT n) FROM r WHERE s AND n IN ('member', 'dispatcher', 'admin')) = 3) END AS id),
 o AS (SELECT id, n, row_number() OVER (ORDER BY id) AS pos FROM r WHERE s OR k < 4)
 SELECT CASE p WHEN 'client' THEN c.id ELSE coalesce((SELECT min(o.id) FROM o WHERE o.n = p),
  (SELECT o.id FROM o WHERE o.id <> c.id AND o.n NOT IN ('client', 'member', 'dispatcher', 'admin') AND o.pos = CASE p WHEN 'member' THEN 2 WHEN 'dispatcher' THEN 3 WHEN 'admin' THEN 4 END)) END FROM c
$$;

-- Functions

CREATE FUNCTION private.alliance_party_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_a uuid;
 v_b uuid;
 v_live boolean;
BEGIN
 IF TG_TABLE_NAME = 'operation_guest_certifications' THEN
  IF NOT EXISTS (SELECT 1 FROM public.org_alliances a
      WHERE a.org_a_id = least(NEW.organization_id, NEW.ally_org_id)
       AND a.org_b_id = greatest(NEW.organization_id, NEW.ally_org_id)
       AND a.status::text = 'Active' AND a.type::text = 'Alliance') THEN
   RAISE EXCEPTION USING ERRCODE = '23514',
    MESSAGE = 'ALLIANCE_PARTY: operation_guest_certifications names an ally the org is not in an Active Alliance with.';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.alliance_id IS NULL THEN
  IF TG_OP = 'INSERT' AND TG_TABLE_NAME = 'alliance_sharing' THEN
   RAISE EXCEPTION USING ERRCODE = '23514',
    MESSAGE = 'ALLIANCE_PARTY: alliance_sharing is only ever made inside its alliance.';
  END IF;
  RETURN NEW;
 END IF;
 SELECT a.org_a_id, a.org_b_id, a.status::text IN ('Pending', 'Active')
  INTO v_a, v_b, v_live
  FROM public.org_alliances a
  WHERE a.id = NEW.alliance_id;
 IF TG_TABLE_NAME = 'api_keys' THEN
  IF NOT FOUND OR (NEW.organization_id IS DISTINCT FROM v_a AND NEW.organization_id IS DISTINCT FROM v_b) THEN
   RAISE EXCEPTION USING ERRCODE = '23514',
    MESSAGE = 'ALLIANCE_PARTY: api_keys names an alliance its org is not a party to.';
  END IF;
  RETURN NEW;
 END IF;
 IF NOT FOUND
  OR NOT ((NEW.organization_id = v_a AND NEW.partner_org_id = v_b) OR (NEW.organization_id = v_b AND NEW.partner_org_id = v_a)) THEN
  RAISE EXCEPTION USING ERRCODE = '23514',
   MESSAGE = 'ALLIANCE_PARTY: ' || TG_TABLE_NAME || ' names an org that is not a party to its alliance.';
 END IF;
 IF TG_OP = 'INSERT' AND NOT v_live AND TG_TABLE_NAME <> 'alliance_share_ledger' THEN
  RAISE EXCEPTION USING ERRCODE = '23514',
   MESSAGE = 'ALLIANCE_NOT_LIVE: ' || TG_TABLE_NAME || ' cannot be added to an alliance that is not pending or active.';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.alliance_peer_feed() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  IF OLD.pairing_state IN ('legacy', 'manual') THEN
   RETURN NULL;
  END IF;
  DELETE FROM public.trusted_intel_feeds f WHERE f.id = OLD.id AND f.api_key = ''
   AND NOT EXISTS (SELECT 1 FROM public.intel_reports r WHERE r.source_feed_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.warrants w WHERE w.source_feed_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.intel_bulletins b WHERE b.source_feed_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.alliance_records_deleted d WHERE d.partner_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM public.intel_source_tiers t WHERE t.feed_id = f.id AND t.tier = 'blocked');
  RETURN NULL;
 END IF;
 INSERT INTO public.trusted_intel_feeds (id, organization_id, label, url, api_key, created_at, inbound_max_clearance)
 VALUES (NEW.id, NEW.organization_id, NEW.label, NEW.base_url, '', NEW.created_at, NEW.inbound_max_clearance)
 ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, url = EXCLUDED.url, inbound_max_clearance = EXCLUDED.inbound_max_clearance;
 RETURN NULL;
END;
$$;

CREATE FUNCTION private.alliance_record_deleted() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 INSERT INTO public.alliance_records_deleted (partner_id, record, organization_id)
 SELECT f.id, TG_ARGV[0] || ':' || lower(o.r ->> TG_ARGV[1]), f.organization_id
 FROM (SELECT to_jsonb(g) AS r FROM gone g WHERE g.source_feed_id IS NOT NULL) o JOIN public.trusted_intel_feeds f ON f.id = (o.r ->> 'source_feed_id')::uuid AND f.api_key = ''
 WHERE o.r ->> TG_ARGV[1] IS NOT NULL AND coalesce(o.r ->> 'classification_level', '') <> '2147483647'
 ON CONFLICT DO NOTHING;
 RETURN NULL;
END;
$$;

CREATE FUNCTION private.blueprint_materials_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF NEW.qm_catalog_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM public.quartermaster_catalog q
   WHERE q.id = NEW.qm_catalog_id AND q.organization_id IS NOT NULL AND q.organization_id IS DISTINCT FROM NEW.organization_id) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_CATALOG';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.duty_after_leave(p_org uuid, p_element uuid, p_user int, p_at timestamptz) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_next uuid;
BEGIN
 PERFORM 1 FROM public.duty_elements e
  WHERE e.id = p_element AND e.organization_id = p_org AND e.stood_down_at IS NULL
  FOR UPDATE;
 IF NOT FOUND THEN
  RETURN;
 END IF;
 UPDATE public.fleet_bookings b
  SET state = 'released', ended_at = now(), ended_reason = 'released'
  WHERE b.organization_id = p_org AND b.holder_kind = 'element' AND b.holder_id = p_element::text
  AND b.state = 'held' AND b.ends_at > now()
  AND EXISTS (SELECT 1 FROM public.user_ships us
     WHERE us.id = b.user_ship_id AND us.user_id = p_user AND NOT us.org_owned);
 SELECT m.id INTO v_next
  FROM public.duty_element_members m
  JOIN public.duty_shifts s ON s.id = m.shift_id AND s.organization_id = m.organization_id
  WHERE m.element_id = p_element AND m.organization_id = p_org AND m.left_at IS NULL AND s.ended_at IS NULL
  ORDER BY m.joined_at, m.id
  LIMIT 1;
 IF v_next IS NULL THEN
  UPDATE public.duty_elements e
   SET stood_down_at = greatest(p_at, e.formed_at), stood_down_reason = 'empty'
   WHERE e.id = p_element;
  RETURN;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.duty_element_members m
      JOIN public.duty_shifts s ON s.id = m.shift_id AND s.organization_id = m.organization_id
     WHERE m.element_id = p_element AND m.left_at IS NULL AND m.is_lead AND s.ended_at IS NULL) THEN
  UPDATE public.duty_element_members m
   SET is_lead = false
   WHERE m.element_id = p_element AND m.left_at IS NULL AND m.is_lead;
  UPDATE public.duty_element_members m
   SET is_lead = true
   WHERE m.id = v_next;
 END IF;
END
$$;

CREATE FUNCTION private.duty_element_stood_down() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_shifts uuid[];
 v_shift uuid;
BEGIN
 WITH closed AS (
  UPDATE public.duty_element_members m
   SET left_at = greatest(NEW.stood_down_at, m.joined_at)
   WHERE m.element_id = NEW.id AND m.organization_id = NEW.organization_id AND m.left_at IS NULL
  RETURNING m.shift_id
 )
 SELECT array_agg(c.shift_id) INTO v_shifts FROM closed c;
 FOREACH v_shift IN ARRAY coalesce(v_shifts, '{}'::uuid[]) LOOP
  PERFORM private.duty_open_solo(NEW.organization_id, v_shift, NEW.stood_down_at);
 END LOOP;
 UPDATE public.fleet_bookings b
  SET state = 'released', ended_at = now(), ended_reason = 'stood_down'
  WHERE b.organization_id = NEW.organization_id AND b.holder_kind = 'element' AND b.holder_id = NEW.id::text
  AND b.state = 'held' AND b.ends_at > now();
 RETURN NULL;
END
$$;

CREATE FUNCTION private.duty_open_solo(p_org uuid, p_shift uuid, p_at timestamptz) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_user integer;
 v_element uuid;
BEGIN
 SELECT s.user_id INTO v_user
  FROM public.duty_shifts s
  WHERE s.id = p_shift AND s.organization_id = p_org AND s.ended_at IS NULL;
 IF NOT FOUND THEN
  RETURN NULL;
 END IF;
 SELECT m.element_id INTO v_element
  FROM public.duty_element_members m
  WHERE m.shift_id = p_shift AND m.organization_id = p_org AND m.left_at IS NULL;
 IF v_element IS NOT NULL THEN
  RETURN v_element;
 END IF;
 INSERT INTO public.duty_elements (organization_id, kind, formed_by, formed_at)
 VALUES (p_org, 'solo', v_user, p_at)
 RETURNING id INTO v_element;
 INSERT INTO public.duty_element_members (organization_id, element_id, shift_id, seat, is_lead, joined_at)
 VALUES (p_org, v_element, p_shift, 'pilot', true, p_at);
 RETURN v_element;
END
$$;

CREATE FUNCTION private.duty_responder_element_in_org() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.service_requests r
      JOIN public.duty_elements e ON e.organization_id = r.organization_id
     WHERE r.id = NEW.request_id AND e.id = NEW.element_id) THEN
  RAISE EXCEPTION USING ERRCODE = '23503',
   MESSAGE = 'duty_responder_element_in_org: the element is not in the request''s org';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.duty_shift_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_element uuid;
 v_held uuid;
BEGIN
 LOOP
  SELECT m.element_id INTO v_element
   FROM public.duty_element_members m
   WHERE m.shift_id = NEW.id AND m.organization_id = NEW.organization_id AND m.left_at IS NULL;
  IF v_element IS NULL THEN
   RETURN NULL;
  END IF;
  PERFORM 1 FROM public.duty_elements e WHERE e.id = v_element AND e.organization_id = NEW.organization_id FOR UPDATE;
  SELECT m.element_id INTO v_held
   FROM public.duty_element_members m
   WHERE m.shift_id = NEW.id AND m.organization_id = NEW.organization_id AND m.left_at IS NULL;
  EXIT WHEN v_held IS NOT DISTINCT FROM v_element;
 END LOOP;
 UPDATE public.duty_element_members m
  SET left_at = greatest(NEW.ended_at, m.joined_at)
  WHERE m.shift_id = NEW.id AND m.organization_id = NEW.organization_id AND m.left_at IS NULL;
 PERFORM private.duty_after_leave(NEW.organization_id, v_element, NEW.user_id, NEW.ended_at);
 RETURN NULL;
END
$$;

CREATE FUNCTION private.duty_shift_opened() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 PERFORM private.duty_open_solo(NEW.organization_id, NEW.id, NEW.started_at);
 RETURN NULL;
END
$$;

CREATE FUNCTION private.eam_eligible(p_org uuid, p_sender int, p_role_ids int[], p_wing_root int) RETURNS TABLE(member_id int) LANGUAGE sql STABLE SET search_path = '' AS $$
 WITH RECURSIVE wing(id) AS (
  SELECT w.id FROM public.units w WHERE w.organization_id = p_org AND w.id = p_wing_root
  UNION
  SELECT c.id FROM public.units c JOIN wing ON c.parent_unit_id = wing.id WHERE c.organization_id = p_org
 )
 SELECT u.id FROM public.users u
  WHERE u.organization_id = p_org AND u.deleted_at IS NULL AND u.role_id = ANY (p_role_ids) AND u.id <> p_sender
  AND (p_wing_root IS NULL OR u.unit_id IN (SELECT wing.id FROM wing))
  AND NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = u.role_id AND r.organization_id = p_org AND lower(btrim(r.name)) = 'client'
      AND (r.is_system OR NOT EXISTS (SELECT 1 FROM public.roles s WHERE s.organization_id = p_org AND s.is_system)))
  AND NOT EXISTS (SELECT 1 FROM public.organization_bans b WHERE b.organization_id = p_org AND b.user_id = u.id
      AND b.lifted_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now()))
$$;

CREATE FUNCTION private.finance_ledger_account_open() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_active boolean;
BEGIN
 SELECT a.is_active INTO v_active
  FROM public.treasury_accounts a
  WHERE a.id = NEW.account_id AND a.organization_id = NEW.organization_id
  FOR SHARE;
 IF FOUND AND v_active IS FALSE THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_archived';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.finance_ledger_after_status() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF NEW.entry_type = 'adjustment' AND NEW.related_entry_id IS NOT NULL THEN
  IF NEW.status = 'reversed' AND EXISTS (
   SELECT 1 FROM public.treasury_ledger_entries o
    WHERE o.id = NEW.related_entry_id
    AND ((o.entry_type = 'payout' AND o.source = 'operation')
     OR (o.entry_type = 'deposit' AND o.related_entry_id IS NOT NULL))
  ) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ledger_reversal_final';
  END IF;
 ELSIF NEW.entry_type = 'payout' AND NEW.source = 'operation'
  AND NEW.operation_uuid IS NOT NULL AND NEW.counterparty_user_id IS NOT NULL THEN
  IF OLD.status = 'pending' AND NEW.status = 'confirmed' THEN
   UPDATE public.operation_participants p
    SET payout_paid_at = NEW.approved_at,
     payout_paid_by = NEW.approved_by_user_id
    WHERE p.operation_id = NEW.operation_uuid
    AND p.user_id = NEW.counterparty_user_id
    AND EXISTS (
     SELECT 1 FROM public.operations o
     WHERE o.id = NEW.operation_uuid AND o.organization_id = NEW.organization_id
    );
  ELSIF OLD.status = 'confirmed' AND NEW.status = 'reversed' THEN
   UPDATE public.operation_participants p
    SET payout_paid_at = NULL,
     payout_paid_by = NULL
    WHERE p.operation_id = NEW.operation_uuid
    AND p.user_id = NEW.counterparty_user_id
    AND EXISTS (
     SELECT 1 FROM public.operations o
     WHERE o.id = NEW.operation_uuid AND o.organization_id = NEW.organization_id
    );
  END IF;
 ELSIF NEW.entry_type = 'deposit' AND NEW.related_entry_id IS NOT NULL THEN
  IF OLD.status = 'pending' AND NEW.status = 'confirmed' THEN
   UPDATE public.treasury_ledger_entries r
    SET status = 'collected',
     updated_at = now()
    WHERE r.id = NEW.related_entry_id
    AND r.organization_id = NEW.organization_id
    AND r.status = 'receivable';
   IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'receivable_not_waiting';
   END IF;
  ELSIF OLD.status = 'confirmed' AND NEW.status = 'reversed' THEN
   UPDATE public.treasury_ledger_entries r
    SET status = 'receivable',
     updated_at = now()
    WHERE r.id = NEW.related_entry_id
    AND r.organization_id = NEW.organization_id
    AND r.status = 'collected';
  END IF;
 END IF;
 RETURN NULL;
END
$$;

CREATE FUNCTION private.finance_ledger_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_orig record;
BEGIN
 NEW.category := COALESCE(NEW.category, 'correction');
 SELECT o.operation_uuid, o.source, o.source_id
  INTO v_orig
  FROM public.treasury_ledger_entries o
  WHERE o.id = NEW.related_entry_id
  AND o.organization_id = NEW.organization_id;
 IF FOUND THEN
  IF NEW.operation_uuid IS NULL THEN
   NEW.operation_uuid := v_orig.operation_uuid;
  END IF;
  IF NEW.source IS NULL AND NEW.source_id IS NULL THEN
   NEW.source := v_orig.source;
   NEW.source_id := v_orig.source_id;
  END IF;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_ballot_requires_open_poll() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 PERFORM 1
  FROM public.government_elections e
  WHERE e.id = NEW.election_id
  AND e.organization_id = NEW.organization_id
  AND e.status = 'Voting'
  AND (e.voting_end IS NULL OR e.voting_end > now())
  FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'polls_closed';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_branch_seat_rules() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
BEGIN
 IF TG_OP = 'INSERT' THEN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('govrestructure:' || NEW.organization_id::text, 0));
  RETURN NEW;
 END IF;
 IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL AND EXISTS (
  SELECT 1 FROM public.government_positions p
   WHERE p.organization_id = NEW.organization_id AND p.branch_id = NEW.id AND p.archived_at IS NULL
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'branch_in_use';
 END IF;
 IF NEW.branch_type = 'Legislative' AND OLD.branch_type IS DISTINCT FROM 'Legislative' AND EXISTS (
  SELECT 1
   FROM public.government_position_holders h
   JOIN public.government_positions p ON p.id = h.position_id AND p.organization_id = h.organization_id
   WHERE h.organization_id = NEW.organization_id AND p.branch_id = NEW.id
   AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
   GROUP BY h.user_id
  HAVING count(DISTINCT h.position_id) > 1
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'one_seat_per_chamber';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_case_respondent() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 NEW.respondent_id := NULL;
 IF NEW.basis <> 'appeal' THEN
  IF NEW.order_id IS NOT NULL THEN
   SELECT u.id INTO NEW.respondent_id
    FROM public.government_orders o
    JOIN public.users u ON u.organization_id = o.organization_id AND u.id = o.issuer_user_id
    WHERE o.organization_id = NEW.organization_id AND o.id = NEW.order_id;
  ELSIF NEW.election_id IS NOT NULL THEN
   SELECT u.id INTO NEW.respondent_id
    FROM public.government_elections e
    JOIN public.users u ON u.organization_id = e.organization_id AND u.id = e.created_by_id
    WHERE e.organization_id = NEW.organization_id AND e.id = NEW.election_id;
  END IF;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_case_statement_locked() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF pg_trigger_depth() > 1 THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 IF TG_OP = 'DELETE' THEN
  IF NOT EXISTS (SELECT 1 FROM public.government_cases c WHERE c.id = OLD.case_id) THEN
   RETURN OLD;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_permanent';
 END IF;
 IF (pg_catalog.to_jsonb(NEW) - 'body' - 'edited_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'body' - 'edited_at') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_locked';
 END IF;
 IF NEW.body IS NOT DISTINCT FROM OLD.body THEN
  IF NEW.edited_at IS DISTINCT FROM OLD.edited_at THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_locked';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.created_at < now() - interval '15 minutes' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'edit_window';
 END IF;
 NEW.edited_at := greatest(now(), OLD.created_at);
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_holder_seat_rules() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_office record;
 v_branch_type text;
 v_branch_archived timestamptz;
 v_others integer;
BEGIN
 IF NEW.ended_at IS NOT NULL OR (NEW.term_ends_at IS NOT NULL AND NEW.term_ends_at <= v_now) THEN
  RETURN NEW;
 END IF;
 SELECT p.id, p.max_holders, p.archived_at, p.branch_id
  INTO v_office
  FROM public.government_positions p
  WHERE p.id = NEW.position_id AND p.organization_id = NEW.organization_id
  FOR NO KEY UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'office_not_found';
 END IF;
 IF v_office.branch_id IS NOT NULL THEN
  SELECT b.branch_type, b.archived_at
   INTO v_branch_type, v_branch_archived
   FROM public.government_branches b
   WHERE b.id = v_office.branch_id AND b.organization_id = NEW.organization_id
   FOR SHARE;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('govseat:' || NEW.organization_id::text || ':' || NEW.user_id::text, 0));
 IF v_office.archived_at IS NOT NULL OR v_branch_archived IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'office_archived';
 END IF;
 IF EXISTS (
  SELECT 1 FROM public.government_position_holders h
   WHERE h.organization_id = NEW.organization_id AND h.position_id = NEW.position_id
   AND h.user_id = NEW.user_id AND h.id <> NEW.id
   AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'already_holds';
 END IF;
 SELECT count(*) INTO v_others
  FROM public.government_position_holders h
  WHERE h.organization_id = NEW.organization_id AND h.position_id = NEW.position_id
  AND h.id <> NEW.id
  AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now);
 IF v_others + 1 > v_office.max_holders THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'office_full';
 END IF;
 IF v_branch_type = 'Legislative' AND EXISTS (
  SELECT 1 FROM public.government_position_holders h
   JOIN public.government_positions p ON p.id = h.position_id AND p.organization_id = h.organization_id
   WHERE h.organization_id = NEW.organization_id AND h.user_id = NEW.user_id AND h.id <> NEW.id
   AND h.position_id <> NEW.position_id AND p.branch_id = v_office.branch_id
   AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'one_seat_per_chamber';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_position_seat_rules() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_live integer;
 v_type text;
 v_archived timestamptz;
 v_member integer;
BEGIN
 IF TG_OP = 'INSERT' THEN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('govrestructure:' || NEW.organization_id::text, 0));
  IF NEW.branch_id IS NOT NULL THEN
   SELECT b.archived_at INTO v_archived
    FROM public.government_branches b
    WHERE b.id = NEW.branch_id AND b.organization_id = NEW.organization_id
    FOR SHARE;
   IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'branch_not_found';
   END IF;
   IF v_archived IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'branch_archived';
   END IF;
  END IF;
  RETURN NEW;
 END IF;
 SELECT count(*) INTO v_live
  FROM public.government_position_holders h
  WHERE h.organization_id = NEW.organization_id AND h.position_id = NEW.id
  AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now);
 IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL AND v_live > 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'office_in_use';
 END IF;
 IF NEW.max_holders < OLD.max_holders AND NEW.max_holders < v_live THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'office_over_size';
 END IF;
 IF NEW.branch_id IS NOT NULL AND (NEW.branch_id IS DISTINCT FROM OLD.branch_id
          OR (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)) THEN
  SELECT b.branch_type, b.archived_at INTO v_type, v_archived
   FROM public.government_branches b
   WHERE b.id = NEW.branch_id AND b.organization_id = NEW.organization_id
   FOR SHARE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'branch_not_found';
  END IF;
  IF v_archived IS NOT NULL THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'branch_archived';
  END IF;
 END IF;
 IF NEW.branch_id IS DISTINCT FROM OLD.branch_id AND NEW.branch_id IS NOT NULL AND v_live > 0 THEN
  IF v_type = 'Legislative' THEN
   FOR v_member IN
    SELECT DISTINCT h.user_id
     FROM public.government_position_holders h
     WHERE h.organization_id = NEW.organization_id AND h.position_id = NEW.id
     AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
     ORDER BY h.user_id
   LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('govseat:' || NEW.organization_id::text || ':' || v_member::text, 0));
   END LOOP;
   IF EXISTS (
    SELECT 1
     FROM public.government_position_holders h
     JOIN public.government_position_holders o
     ON o.organization_id = h.organization_id AND o.user_id = h.user_id AND o.position_id <> h.position_id
     JOIN public.government_positions p ON p.id = o.position_id AND p.organization_id = o.organization_id
     WHERE h.organization_id = NEW.organization_id AND h.position_id = NEW.id
     AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
     AND o.ended_at IS NULL AND (o.term_ends_at IS NULL OR o.term_ends_at > v_now)
     AND p.branch_id = NEW.branch_id
   ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'one_seat_per_chamber';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.gov_secret_ballot_shuffle() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 r record;
BEGIN
 IF pg_trigger_depth() > 1 THEN
  RETURN NULL;
 END IF;
 IF TG_TABLE_NAME = 'government_election_votes' THEN
  FOR r IN SELECT DISTINCT n.election_id AS vote_id FROM new_ballots n ORDER BY 1 LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('govballotshuffle:e:' || r.vote_id::text, 0));
   WITH gone AS (
    DELETE FROM public.government_election_votes v WHERE v.election_id = r.vote_id RETURNING v.*
   )
   INSERT INTO public.government_election_votes SELECT g.* FROM gone g ORDER BY random();
  END LOOP;
 ELSE
  FOR r IN SELECT DISTINCT n.motion_id AS vote_id FROM new_ballots n WHERE n.voter_hash IS NOT NULL ORDER BY 1 LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('govballotshuffle:m:' || r.vote_id::text, 0));
   WITH gone AS (
    DELETE FROM public.government_motion_votes v WHERE v.motion_id = r.vote_id AND v.voter_hash IS NOT NULL RETURNING v.*
   )
   INSERT INTO public.government_motion_votes OVERRIDING SYSTEM VALUE SELECT g.* FROM gone g ORDER BY random();
  END LOOP;
 END IF;
 RETURN NULL;
END
$$;

CREATE FUNCTION private.gov_secret_ballot_time() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_at timestamptz;
 v_id bigint;
BEGIN
 IF TG_TABLE_NAME = 'government_motion_votes' THEN
  IF NEW.voter_hash IS NULL THEN
   RETURN NEW;
  END IF;
 END IF;
 IF TG_TABLE_NAME IN ('government_election_votes', 'government_election_voter_registry') THEN
  SELECT e.created_at INTO v_at FROM public.government_elections e WHERE e.id = NEW.election_id;
 ELSE
  SELECT m.created_at INTO v_at FROM public.government_motions m WHERE m.id = NEW.motion_id;
 END IF;
 v_at := coalesce(v_at, '2000-01-01T00:00:00Z'::timestamptz);
 IF TG_TABLE_NAME IN ('government_election_votes', 'government_motion_votes') THEN
  NEW.cast_at := v_at;
 ELSE
  NEW.voted_at := v_at;
 END IF;
 IF TG_TABLE_NAME = 'government_motion_votes' THEN
  IF NEW.id >= 0 THEN
   LOOP
    v_id := -1 - floor(random() * 4503599627370496)::bigint;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.government_motion_votes v WHERE v.id = v_id);
   END LOOP;
   NEW.id := v_id;
  END IF;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.hr_case_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF pg_trigger_depth() > 1 THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.hr_applications a WHERE a.id = OLD.case_id) THEN
  RETURN OLD;
 END IF;
 RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'append_only';
END
$$;

CREATE FUNCTION private.hr_case_log_locked() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF pg_trigger_depth() > 1 THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 IF TG_OP = 'DELETE' THEN
  IF NOT EXISTS (SELECT 1 FROM public.hr_applications a WHERE a.id = OLD.application_id) THEN
   RETURN OLD;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'entry_permanent';
 END IF;
 IF NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.application_id IS DISTINCT FROM OLD.application_id
  OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'entry_locked';
 END IF;
 IF OLD.created_at < now() - interval '15 minutes' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'entry_locked';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.hr_case_sensitivity_raise_only() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF array_position(ARRAY['routine', 'restricted', 'sealed'], NEW.sensitivity)
  < array_position(ARRAY['routine', 'restricted', 'sealed'], OLD.sensitivity) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'sensitivity_lowered';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.marketplace_party_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_seller uuid;
 v_buyer uuid;
 v_org uuid;
 v_other uuid;
 v_contract uuid;
 v_stage bigint;
 v_of uuid;
BEGIN
 IF TG_TABLE_NAME = 'marketplace_contracts' THEN
  IF TG_OP = 'UPDATE' AND ((NEW.seller_org_id IS NOT NULL AND NEW.seller_org_id IS DISTINCT FROM OLD.seller_org_id)
        OR (NEW.buyer_org_id IS NOT NULL AND NEW.buyer_org_id IS DISTINCT FROM OLD.buyer_org_id)
        OR (NEW.listing_org_id IS NOT NULL AND OLD.listing_org_id IS NOT NULL
         AND NEW.listing_org_id IS DISTINCT FROM OLD.listing_org_id)) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SIDE_MOVED';
  END IF;
  IF NEW.proposed_by_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.proposed_by_id IS DISTINCT FROM OLD.proposed_by_id) THEN
   SELECT u.organization_id INTO v_org FROM public.users u WHERE u.id = NEW.proposed_by_id;
   IF v_org IS NULL OR (v_org IS DISTINCT FROM NEW.seller_org_id AND v_org IS DISTINCT FROM NEW.buyer_org_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_A_PARTY';
   END IF;
  END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME = 'marketplace_ratings' THEN
  IF TG_OP = 'UPDATE' AND NEW.contract_id = OLD.contract_id AND NEW.rater_role = OLD.rater_role
   AND (NEW.rater_id IS NULL OR NEW.rater_id IS NOT DISTINCT FROM OLD.rater_id)
   AND (NEW.ratee_id IS NULL OR NEW.ratee_id IS NOT DISTINCT FROM OLD.ratee_id)
   AND (NEW.ratee_org_id IS NULL OR NEW.ratee_org_id IS NOT DISTINCT FROM OLD.ratee_org_id) THEN
   RETURN NEW;
  END IF;
  SELECT c.seller_org_id, c.buyer_org_id INTO v_seller, v_buyer
   FROM public.marketplace_contracts c WHERE c.id = NEW.contract_id;
  IF NOT FOUND THEN
   RETURN NEW;
  END IF;
  IF NEW.rater_role = 'seller' THEN
   v_org := v_seller;
   v_other := v_buyer;
  ELSE
   v_org := v_buyer;
   v_other := v_seller;
  END IF;
  IF NEW.rater_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.rater_id AND u.organization_id = v_org) THEN
   IF NEW.rater_role = 'seller' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_SELLER';
   END IF;
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_BUYER';
  END IF;
  IF (NEW.ratee_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.ratee_id AND u.organization_id = v_other))
   OR (NEW.ratee_org_id IS NOT NULL AND NEW.ratee_org_id IS DISTINCT FROM v_other) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_A_PARTY';
  END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME = 'marketplace_reports' THEN
  IF NEW.listing_id IS NULL AND NEW.listing_org_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.marketplace_contracts c
       WHERE c.id = NEW.contract_id AND c.listing_org_id = NEW.listing_org_id) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_LISTING_ORG';
  END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME = 'marketplace_contract_messages' THEN
  IF TG_OP = 'UPDATE' AND NEW.contract_id = OLD.contract_id AND NEW.organization_id = OLD.organization_id THEN
   RETURN NEW;
  END IF;
  v_contract := NEW.contract_id;
  v_org := NEW.organization_id;
 ELSIF TG_TABLE_NAME = 'marketplace_contract_acts' THEN
  IF TG_OP = 'UPDATE' AND NEW.contract_id = OLD.contract_id AND NEW.organization_id = OLD.organization_id
   AND NEW.side = OLD.side AND (NEW.stage_id IS NULL OR NEW.stage_id IS NOT DISTINCT FROM OLD.stage_id) THEN
   RETURN NEW;
  END IF;
  v_contract := NEW.contract_id;
  v_org := NEW.organization_id;
  v_stage := NEW.stage_id;
 ELSIF TG_TABLE_NAME IN ('warehouse_movements', 'quartermaster_inventory_movements') THEN
  IF (NEW.related_contract_id IS NULL AND NEW.related_stage_id IS NULL)
   OR (TG_OP = 'UPDATE' AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
    AND (NEW.related_contract_id IS NULL OR NEW.related_contract_id IS NOT DISTINCT FROM OLD.related_contract_id)
    AND (NEW.related_stage_id IS NULL OR NEW.related_stage_id IS NOT DISTINCT FROM OLD.related_stage_id)) THEN
   RETURN NEW;
  END IF;
  v_contract := NEW.related_contract_id;
  v_org := NEW.organization_id;
  v_stage := NEW.related_stage_id;
 ELSIF TG_TABLE_NAME = 'blueprint_requests' THEN
  IF (NEW.marketplace_contract_id IS NULL AND NEW.marketplace_stage_id IS NULL)
   OR (TG_OP = 'UPDATE' AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
    AND (NEW.marketplace_contract_id IS NULL OR NEW.marketplace_contract_id IS NOT DISTINCT FROM OLD.marketplace_contract_id)
    AND (NEW.marketplace_stage_id IS NULL OR NEW.marketplace_stage_id IS NOT DISTINCT FROM OLD.marketplace_stage_id)) THEN
   RETURN NEW;
  END IF;
  v_contract := NEW.marketplace_contract_id;
  v_org := NEW.organization_id;
  v_stage := NEW.marketplace_stage_id;
 ELSE
  RETURN NEW;
 END IF;
 IF v_stage IS NOT NULL THEN
  SELECT m.contract_id INTO v_of FROM public.marketplace_contract_milestones m WHERE m.id = v_stage;
  IF FOUND THEN
   IF v_contract IS NULL THEN
    v_contract := v_of;
   ELSIF v_of IS DISTINCT FROM v_contract THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_NOT_FOUND';
   END IF;
  END IF;
 END IF;
 SELECT c.seller_org_id, c.buyer_org_id INTO v_seller, v_buyer
  FROM public.marketplace_contracts c WHERE c.id = v_contract;
 IF NOT FOUND THEN
  RETURN NEW;
 END IF;
 IF v_org IS DISTINCT FROM v_seller AND v_org IS DISTINCT FROM v_buyer THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_A_PARTY';
 END IF;
 IF TG_TABLE_NAME = 'marketplace_contract_acts' THEN
  IF NEW.side = 'seller' AND v_org IS DISTINCT FROM v_seller THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_SELLER';
  END IF;
  IF NEW.side = 'buyer' AND v_org IS DISTINCT FROM v_buyer THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_BUYER';
  END IF;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.marketplace_shelf_rows(p_org uuid, p_partners uuid[], p_platform bool, p_caps jsonb, p_filters jsonb) RETURNS TABLE(listing_id uuid, scope text, created_at timestamptz) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
 v_key text;
 v_kind text;
 v_type text;
 v_category bigint;
 v_place bigint;
 v_scope text;
 v_backed text;
 v_by_org boolean;
 v_q text;
 v_barter boolean;
 v_sort text;
 v_tree bigint[];
BEGIN
 IF p_org IS NULL OR p_platform IS NULL OR p_caps IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'marketplace_shelf: an argument is missing';
 END IF;
 IF jsonb_typeof(p_caps) <> 'object' OR jsonb_typeof(v_filters) <> 'object' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_shelf: the caps and the filters are objects';
 END IF;
 FOR v_key IN SELECT jsonb_object_keys(v_filters) LOOP
  IF v_key NOT IN ('kind', 'type', 'category', 'place', 'scope', 'backed', 'by_org', 'q', 'barter', 'sort') THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_shelf: unknown filter ' || v_key;
  END IF;
 END LOOP;
 v_kind := v_filters ->> 'kind';
 v_type := v_filters ->> 'type';
 v_category := (v_filters ->> 'category')::bigint;
 v_place := (v_filters ->> 'place')::bigint;
 v_scope := v_filters ->> 'scope';
 v_backed := v_filters ->> 'backed';
 v_by_org := (v_filters ->> 'by_org')::boolean;
 v_q := nullif(btrim(v_filters ->> 'q'), '');
 v_barter := (v_filters ->> 'barter')::boolean;
 v_sort := v_filters ->> 'sort';
 IF (v_kind IS NOT NULL AND v_kind NOT IN ('item', 'service'))
  OR (v_type IS NOT NULL AND v_type NOT IN ('sell', 'buy', 'offer', 'request'))
  OR (v_scope IS NOT NULL AND v_scope NOT IN ('own', 'allied', 'platform'))
  OR (v_backed IS NOT NULL AND v_backed NOT IN ('stock', 'armoury', 'build'))
  OR (v_q IS NOT NULL AND char_length(v_q) > 100)
  OR (v_sort IS NOT NULL AND v_sort NOT IN ('newest', 'ending')) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_shelf: a filter is out of range';
 END IF;
 v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
 IF v_category IS NOT NULL THEN
  WITH RECURSIVE tree(id) AS (
   SELECT c.id FROM public.marketplace_categories c WHERE c.id = v_category
   UNION
   SELECT k.id FROM public.marketplace_categories k JOIN tree ON k.parent_id = tree.id
  )
  SELECT array_agg(t.id) INTO v_tree FROM tree t;
 END IF;
 RETURN QUERY
 WITH reach AS (
  SELECT l.id, l.created_at, l.organization_id, l.by_org,
    CASE WHEN l.organization_id = p_org THEN 'own'
     WHEN l.organization_id = ANY (coalesce(p_partners, ARRAY[]::uuid[])) AND l.visibility IN ('allied', 'platform') THEN 'allied'
     WHEN p_platform AND l.visibility = 'platform' THEN 'platform'
    END AS scope
   FROM public.marketplace_listings l
   WHERE l.status = 'active'
   AND l.review_hidden_at IS NULL
   AND l.moderation_closed_at IS NULL
   AND (l.expires_at IS NULL OR l.expires_at > now())
   AND (v_kind IS NULL OR l.kind = v_kind)
   AND (v_type IS NULL OR l.listing_type = v_type)
   AND (v_category IS NULL OR l.category_id = ANY (v_tree))
   AND (v_place IS NULL OR l.platform_location_id = v_place)
   AND (v_by_org IS NULL OR l.by_org = v_by_org)
   AND (v_backed IS NULL
    OR (v_backed = 'stock' AND l.warehouse_stock_id IS NOT NULL)
    OR (v_backed = 'armoury' AND l.qm_inventory_id IS NOT NULL)
    OR (v_backed = 'build' AND l.blueprint_id IS NOT NULL))
   AND (v_barter IS NULL OR v_barter = EXISTS (SELECT 1 FROM public.marketplace_listing_considerations b WHERE b.listing_id = l.id))
   AND (v_q IS NULL OR l.title ILIKE '%' || v_q || '%' OR l.description ILIKE '%' || v_q || '%'
    OR EXISTS (SELECT 1 FROM unnest(l.tags) AS g(tag) WHERE g.tag ILIKE '%' || v_q || '%')
    OR EXISTS (SELECT 1 FROM public.warehouse_stock s
        JOIN public.warehouse_catalog w ON w.id = s.catalog_id AND w.organization_id = s.organization_id
        JOIN public.warehouse_platform_commodities p ON p.id = w.platform_commodity_id
       WHERE s.id = l.warehouse_stock_id AND s.organization_id = l.organization_id
        AND p.name ILIKE '%' || v_q || '%'))
 )
 SELECT r.id, r.scope, r.created_at
  FROM reach r
  JOIN public.organizations o ON o.id = r.organization_id
  WHERE r.scope IS NOT NULL
  AND (v_scope IS NULL OR r.scope = v_scope)
  AND (r.scope = 'own' OR (
    coalesce(o.features -> 'marketplace' -> 'enabled' = 'true'::jsonb, false)
   AND (r.scope <> 'platform' OR coalesce(o.features -> 'marketplace' -> 'cross_org_visible' = 'true'::jsonb, false))
   AND (NOT r.by_org OR (coalesce(o.features -> 'marketplace' -> 'org_selling' = 'true'::jsonb, false)
         AND coalesce(o.features -> 'finances' -> 'enabled' = 'true'::jsonb, false)))
   AND o.suspended_at IS NULL
   AND (p_caps -> coalesce(o.pricing_tier, 'free')) IS NOT NULL
   AND (jsonb_typeof(p_caps -> coalesce(o.pricing_tier, 'free')) = 'null'
     OR (o.member_count IS NOT NULL
      AND (o.member_count <= (p_caps ->> coalesce(o.pricing_tier, 'free'))::integer
       OR (o.over_cap_grace_until IS NOT NULL AND o.over_cap_grace_until > now()))))));
END
$$;

CREATE FUNCTION private.marketplace_side_gone() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF TG_TABLE_NAME = 'marketplace_contracts' THEN
  IF NEW.seller_org_id IS NULL AND OLD.seller_org_id IS NOT NULL THEN
   NEW.seller_id := NULL;
   NEW.seller_account_id := NULL;
   IF NEW.listing_org_id = OLD.seller_org_id THEN
    NEW.listing_org_id := NULL;
   END IF;
  END IF;
  IF NEW.buyer_org_id IS NULL AND OLD.buyer_org_id IS NOT NULL THEN
   NEW.buyer_id := NULL;
   NEW.buyer_account_id := NULL;
   IF NEW.listing_org_id = OLD.buyer_org_id THEN
    NEW.listing_org_id := NULL;
   END IF;
  END IF;
  IF NEW.listing_org_id IS NULL AND OLD.listing_org_id IS NOT NULL THEN
   NEW.listing_id := NULL;
   NEW.qm_inventory_id := NULL;
   NEW.blueprint_id := NULL;
  END IF;
 ELSIF TG_TABLE_NAME = 'marketplace_reports' THEN
  IF NEW.reporter_org_id IS NULL AND OLD.reporter_org_id IS NOT NULL THEN
   NEW.reporter_id := NULL;
  END IF;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.operation_seat_capacity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_op uuid;
 v_capacity integer;
 v_held integer;
BEGIN
 IF NEW.status IS DISTINCT FROM 'assigned' THEN
  RETURN NEW;
 END IF;
 IF TG_OP = 'UPDATE' THEN
  IF OLD.status = 'assigned' AND OLD.slot_id = NEW.slot_id THEN
   RETURN NEW;
  END IF;
 END IF;
 SELECT s.operation_id, s.capacity INTO v_op, v_capacity
  FROM public.operation_ship_slots s
  WHERE s.id = NEW.slot_id
  FOR NO KEY UPDATE;
 IF NOT FOUND OR v_op IS DISTINCT FROM NEW.operation_id THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seat_missing';
 END IF;
 PERFORM 1 FROM public.operation_ship_slots c WHERE c.parent_slot_id = NEW.slot_id;
 IF FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seat_is_ship';
 END IF;
 SELECT count(*)::integer INTO v_held
  FROM public.operation_slot_assignments a
  WHERE a.slot_id = NEW.slot_id
  AND a.status = 'assigned'
  AND a.id IS DISTINCT FROM NEW.id;
 IF v_held >= v_capacity THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seat_full';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.operation_slot_left_live() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF TG_OP = 'INSERT' THEN
  NEW.left_live_booking_ids := NULL;
  RETURN NEW;
 END IF;
 NEW.left_live_booking_ids := OLD.left_live_booking_ids;
 IF OLD.fleet_booking_id IS NOT NULL
  AND NEW.fleet_booking_id IS DISTINCT FROM OLD.fleet_booking_id
  AND OLD.parent_slot_id IS NULL
  AND NOT (OLD.fleet_booking_id = ANY (COALESCE(OLD.left_live_booking_ids, '{}'::uuid[])))
  AND EXISTS (SELECT 1 FROM public.operations o
     WHERE o.id = OLD.operation_id
      AND o.active_start_time IS NOT NULL
      AND o.status IS DISTINCT FROM 'Concluded'
      AND o.settled_at IS NULL) THEN
  NEW.left_live_booking_ids := COALESCE(OLD.left_live_booking_ids, '{}'::uuid[]) || OLD.fleet_booking_id;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.operations_settlement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_from timestamptz;
BEGIN
 IF OLD.settled_at IS NOT NULL THEN
  IF NEW.total_uec IS DISTINCT FROM OLD.total_uec
   OR NEW.total_costs IS DISTINCT FROM OLD.total_costs
   OR NEW.payout_mode IS DISTINCT FROM OLD.payout_mode
   OR NEW.status IS DISTINCT FROM OLD.status
   OR NEW.active_start_time IS DISTINCT FROM OLD.active_start_time
   OR NEW.active_end_time IS DISTINCT FROM OLD.active_end_time
   OR NEW.settle_ready_at IS DISTINCT FROM OLD.settle_ready_at
   OR NEW.settled_at IS DISTINCT FROM OLD.settled_at
   OR NEW.closed_spans IS DISTINCT FROM OLD.closed_spans
   OR NEW.closed_hulls IS DISTINCT FROM OLD.closed_hulls
   OR NEW.split_basis IS DISTINCT FROM OLD.split_basis
   OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'operation_settled';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.settled_at IS NULL THEN
  NEW.split_basis := OLD.split_basis;
 END IF;
 IF NEW.status = 'Concluded' AND OLD.status IS DISTINCT FROM 'Concluded' THEN
  NEW.settle_ready_at := now();
  NEW.closed_spans := OLD.closed_spans;
  NEW.closed_hulls := COALESCE((
   SELECT jsonb_agg(jsonb_build_object('ship_id', h.ship_id, 'owner_id', h.owner_id, 'via', h.via) ORDER BY h.ship_id)
    FROM (
    SELECT DISTINCT ON (p.ship_id) p.ship_id, p.owner_id, p.via
     FROM (
     SELECT DISTINCT ON (e.id, s.org_owned IS TRUE, CASE WHEN s.org_owned THEN s.id ELSE s.user_id END)
       s.id AS ship_id,
       CASE WHEN s.org_owned THEN NULL ELSE s.user_id END AS owner_id,
       CASE WHEN b.holder_kind = 'loan' THEN 'loan' ELSE 'operation' END AS via
      FROM public.operation_ship_slots e
      JOIN public.fleet_bookings b ON b.id = e.fleet_booking_id OR b.id = ANY (e.left_live_booking_ids)
      JOIN public.user_ships s ON s.id = b.user_ship_id
      WHERE e.operation_id = NEW.id
      AND e.parent_slot_id IS NULL
      AND b.organization_id = NEW.organization_id
      AND s.organization_id = NEW.organization_id
      AND (b.id = e.fleet_booking_id OR s.archived_at IS NULL)
      AND (b.state = 'held'
       OR (b.state = 'released' AND b.ended_reason = 'operation_concluded')
       OR (b.state = 'released' AND NEW.active_start_time IS NOT NULL AND b.ended_at > NEW.active_start_time))
      AND ((b.holder_kind = 'operation' AND lower(b.holder_id) = NEW.id::text) OR b.holder_kind = 'loan')
      ORDER BY e.id, s.org_owned IS TRUE, CASE WHEN s.org_owned THEN s.id ELSE s.user_id END,
        (b.id = e.fleet_booking_id) DESC, (b.holder_kind = 'operation') DESC, s.id
     ) p
     ORDER BY p.ship_id, (p.via = 'operation') DESC
    ) h
  ), '[]'::jsonb);
 ELSIF OLD.status = 'Concluded' AND NEW.status IS DISTINCT FROM 'Concluded' THEN
  NEW.settle_ready_at := NULL;
  NEW.closed_hulls := OLD.closed_hulls;
  v_from := COALESCE(OLD.active_end_time, OLD.settle_ready_at);
  IF v_from IS NOT NULL THEN
   NEW.closed_spans := COALESCE(OLD.closed_spans, '[]'::jsonb)
    || jsonb_build_array(jsonb_build_object('from', v_from, 'to', GREATEST(v_from, now())));
  ELSE
   NEW.closed_spans := OLD.closed_spans;
  END IF;
 ELSE
  NEW.settle_ready_at := OLD.settle_ready_at;
  NEW.closed_spans := OLD.closed_spans;
  NEW.closed_hulls := OLD.closed_hulls;
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.org_audit_log_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF pg_trigger_depth() > 1 THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'The audit log is append-only.';
END
$$;

CREATE FUNCTION private.place_live_for_stock() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_place bigint;
 v_archived timestamptz;
BEGIN
 IF TG_TABLE_NAME IN ('warehouse_stock', 'quartermaster_inventory') THEN
  IF NEW.location_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.location_id IS NOT DISTINCT FROM OLD.location_id) THEN
   RETURN NEW;
  END IF;
  v_place := NEW.location_id;
 ELSIF TG_TABLE_NAME = 'warehouse_movements' THEN
  IF NEW.delta <= 0 OR NEW.reason IN ('era_wipe', 'era_restore') THEN
   RETURN NEW;
  END IF;
  IF NEW.reason = 'restock' AND NEW.related_stage_id IS NOT NULL AND NEW.related_movement_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.warehouse_movements o
      WHERE o.id = NEW.related_movement_id AND o.stock_id = NEW.stock_id AND o.reason = 'withdraw_sale'
       AND o.related_stage_id = NEW.related_stage_id AND o.delta = -NEW.delta) THEN
   RETURN NEW;
  END IF;
  SELECT s.location_id INTO v_place FROM public.warehouse_stock s WHERE s.id = NEW.stock_id;
 ELSIF TG_TABLE_NAME = 'quartermaster_inventory_movements' THEN
  IF NEW.delta <= 0 OR NEW.reason IN ('era_wipe', 'era_restore') THEN
   RETURN NEW;
  END IF;
  IF NEW.reason = 'sale_reversal' AND NEW.related_stage_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.quartermaster_inventory_movements o
      WHERE o.inventory_id = NEW.inventory_id AND o.reason = 'sale'
       AND o.related_stage_id = NEW.related_stage_id AND o.delta = -NEW.delta) THEN
   RETURN NEW;
  END IF;
  SELECT i.location_id INTO v_place FROM public.quartermaster_inventory i
   WHERE i.id = NEW.inventory_id AND NOT coalesce(i.is_archived, false);
 ELSE
  RETURN NEW;
 END IF;
 IF v_place IS NULL THEN
  RETURN NEW;
 END IF;
 SELECT p.archived_at INTO v_archived FROM public.quartermaster_locations p WHERE p.id = v_place FOR KEY SHARE;
 IF v_archived IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'place_archived';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.qm_catalog_org_fixed() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CATALOG_ORG_FIXED';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.rsi_handle_proven() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 NEW.rsi_verified := true;
 RETURN NEW;
END;
$$;

CREATE FUNCTION private.rsi_handle_return() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF (OLD.deleted_at IS NOT NULL OR OLD.departed_at IS NOT NULL) AND NEW.deleted_at IS NULL AND NEW.departed_at IS NULL AND EXISTS (
  SELECT 1 FROM public.users u WHERE u.id <> NEW.id AND lower(u.rsi_handle) = lower(NEW.rsi_handle) AND u.rsi_verified AND u.deleted_at IS NULL AND u.departed_at IS NULL) THEN
  NEW.rsi_verified := false;
 END IF;
 RETURN NEW;
END;
$$;

CREATE FUNCTION private.stock_line_ceiling() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_on_hand bigint;
BEGIN
 IF NEW.delta <= 0 OR NEW.reason = 'era_restore' THEN
  RETURN NEW;
 END IF;
 IF NEW.reason IN ('return', 'sale_reversal') THEN
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME = 'warehouse_movements' THEN
  IF NEW.reason = 'restock' AND NEW.related_stage_id IS NOT NULL AND NEW.related_movement_id IS NOT NULL THEN
   RETURN NEW;
  END IF;
  SELECT COALESCE(SUM(m.delta), 0) INTO v_on_hand FROM public.warehouse_movements m WHERE m.stock_id = NEW.stock_id;
 ELSIF TG_TABLE_NAME = 'quartermaster_inventory_movements' THEN
  SELECT COALESCE(SUM(m.delta), 0) INTO v_on_hand FROM public.quartermaster_inventory_movements m WHERE m.inventory_id = NEW.inventory_id;
 ELSE
  RETURN NEW;
 END IF;
 IF v_on_hand + NEW.delta > 1000000000 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stock_line_full';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.support_report_events_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF pg_trigger_depth() > 1 THEN
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
 END IF;
 RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A report''s history is append-only.';
END
$$;

CREATE FUNCTION private.support_thread_org_count() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_threads uuid[];
BEGIN
 IF TG_OP = 'INSERT' THEN
  SELECT array_agg(DISTINCT n.thread_id) INTO v_threads FROM reports_new n WHERE n.thread_id IS NOT NULL;
 ELSIF TG_OP = 'DELETE' THEN
  SELECT array_agg(DISTINCT o.thread_id) INTO v_threads FROM reports_old o WHERE o.thread_id IS NOT NULL;
 ELSE
  SELECT array_agg(DISTINCT x.thread_id) INTO v_threads
   FROM (SELECT o.thread_id FROM reports_old o JOIN reports_new n ON n.id = o.id
     WHERE o.thread_id IS DISTINCT FROM n.thread_id AND o.thread_id IS NOT NULL
    UNION
    SELECT n.thread_id FROM reports_old o JOIN reports_new n ON n.id = o.id
     WHERE o.thread_id IS DISTINCT FROM n.thread_id AND n.thread_id IS NOT NULL) x;
 END IF;
 IF v_threads IS NULL THEN
  RETURN NULL;
 END IF;
 PERFORM 1 FROM public.support_threads t WHERE t.id = ANY (v_threads) ORDER BY t.id FOR UPDATE;
 UPDATE public.support_threads t
  SET org_count = (SELECT count(DISTINCT r.organization_id) FROM public.support_reports r WHERE r.thread_id = t.id)
  WHERE t.id = ANY (v_threads);
 RETURN NULL;
END
$$;

CREATE FUNCTION private.support_thread_voice_counts() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_threads uuid[];
BEGIN
 IF TG_OP = 'INSERT' THEN
  SELECT array_agg(DISTINCT n.thread_id) INTO v_threads FROM voices_new n;
 ELSIF TG_OP = 'DELETE' THEN
  SELECT array_agg(DISTINCT o.thread_id) INTO v_threads FROM voices_old o;
 ELSE
  SELECT array_agg(DISTINCT x.thread_id) INTO v_threads
   FROM (SELECT o.thread_id FROM voices_old o UNION SELECT n.thread_id FROM voices_new n) x;
 END IF;
 IF v_threads IS NULL THEN
  RETURN NULL;
 END IF;
 PERFORM 1 FROM public.support_threads t WHERE t.id = ANY (v_threads) ORDER BY t.id FOR UPDATE;
 UPDATE public.support_threads t
  SET voice_orgs = (SELECT count(DISTINCT v.organization_id) FROM public.support_voices v WHERE v.thread_id = t.id),
   voice_members = (SELECT count(*) FROM public.support_voices v WHERE v.thread_id = t.id)
  WHERE t.id = ANY (v_threads);
 RETURN NULL;
END
$$;

CREATE FUNCTION private.treasury_statement_correction_final() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.treasury_statements s
    WHERE s.organization_id = OLD.organization_id AND s.correction_entry_id = OLD.id) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_correction_final';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.treasury_statement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_final';
  END IF;
  RETURN OLD;
 END IF;
 IF (to_jsonb(NEW) - ARRAY['filed_by', 'closed_by', 'closed_at', 'close_note'])
  IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['filed_by', 'closed_by', 'closed_at', 'close_note']) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_final';
 END IF;
 IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL THEN
  IF NEW.close_note IS NULL OR NEW.closed_by IS NULL OR OLD.closed_by IS NOT NULL OR OLD.close_note IS NOT NULL
   OR NEW.filed_by IS DISTINCT FROM OLD.filed_by THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_final';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.closed_at IS DISTINCT FROM OLD.closed_at
  OR NEW.close_note IS DISTINCT FROM OLD.close_note
  OR (NEW.filed_by IS DISTINCT FROM OLD.filed_by
   AND (NEW.filed_by IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.organization_id = OLD.organization_id AND u.id = OLD.filed_by)))
  OR (NEW.closed_by IS DISTINCT FROM OLD.closed_by
   AND (NEW.closed_by IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.organization_id = OLD.organization_id AND u.id = OLD.closed_by))) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'statement_final';
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION private.wiki_page_marks_counts() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF TG_OP IN ('DELETE', 'UPDATE') THEN
  UPDATE public.wiki_pages p
   SET helped_count = greatest(p.helped_count - (OLD.kind = 'helped')::integer, 0),
    stale_count = greatest(p.stale_count - (OLD.kind = 'stale')::integer, 0)
   WHERE p.id = OLD.page_id AND p.organization_id = OLD.organization_id;
 END IF;
 IF TG_OP IN ('INSERT', 'UPDATE') THEN
  UPDATE public.wiki_pages p
   SET helped_count = p.helped_count + (NEW.kind = 'helped')::integer,
    stale_count = p.stale_count + (NEW.kind = 'stale')::integer
   WHERE p.id = NEW.page_id AND p.organization_id = NEW.organization_id;
 END IF;
 RETURN NULL;
END
$$;

CREATE FUNCTION private.wiki_page_readable(p_page uuid, p_page_level int, p_level int, p_held int[]) RETURNS bool LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT coalesce(p_page_level, 0) <= greatest(coalesce(p_level, 0), 0)
  AND NOT EXISTS (SELECT 1 FROM public.wiki_page_limiting_markers m
      WHERE m.page_id = p_page
       AND NOT (m.marker_id = ANY (array_remove(coalesce(p_held, '{}'::integer[]), NULL))))
$$;

CREATE FUNCTION private.wiki_page_text(p_doc jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
 v_top jsonb;
 v_node jsonb;
 v_sections jsonb := '[]'::jsonb;
 v_ord integer := 0;
 v_head_id text;
 v_head text;
 v_lines text[] := '{}';
 v_bodies text[] := '{}';
 v_words text[] := '{}';
 v_body text;
 v_excerpt text;
 v_count integer;
BEGIN
 v_top := CASE WHEN jsonb_typeof(p_doc) = 'object' AND jsonb_typeof(p_doc -> 'content') = 'array'
     THEN p_doc -> 'content' ELSE '[]'::jsonb END;
 FOR v_node IN SELECT k.e FROM jsonb_array_elements(v_top) WITH ORDINALITY AS k(e, i) ORDER BY k.i LOOP
  IF jsonb_typeof(v_node) = 'object' AND v_node ->> 'type' = 'heading' THEN
   v_body := left(array_to_string(v_lines, E'\n'), 100000);
   v_sections := v_sections || jsonb_build_array(jsonb_build_object(
    'ord', v_ord, 'heading_id', v_head_id, 'heading', v_head, 'body_text', v_body));
   v_bodies := v_bodies || v_body;
   v_words := v_words || coalesce(v_head, '') || v_body;
   v_ord := v_ord + 1;
   v_head_id := CASE WHEN jsonb_typeof(v_node -> 'attrs' -> 'id') = 'string'
        AND (v_node -> 'attrs' ->> 'id') ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$'
        THEN v_node -> 'attrs' ->> 'id' ELSE 'h' || v_ord END;
   v_head := left(coalesce((private.wiki_text_lines(v_node))[1], ''), 200);
   v_lines := '{}';
  ELSE
   v_lines := v_lines || private.wiki_text_lines(v_node);
  END IF;
 END LOOP;
 v_body := left(array_to_string(v_lines, E'\n'), 100000);
 v_sections := v_sections || jsonb_build_array(jsonb_build_object(
  'ord', v_ord, 'heading_id', v_head_id, 'heading', v_head, 'body_text', v_body));
 v_bodies := v_bodies || v_body;
 v_words := v_words || coalesce(v_head, '') || v_body;
 v_excerpt := rtrim(left(btrim(regexp_replace(array_to_string(v_bodies, E'\n'), E'[ \t\n\r]+', ' ', 'g'), ' '), 200), ' ');
 SELECT count(*)::integer INTO v_count FROM regexp_matches(array_to_string(v_words, E'\n'), E'[^ \t\n\r]+', 'g');
 RETURN jsonb_build_object('sections', v_sections, 'excerpt', v_excerpt, 'word_count', v_count);
END
$$;

CREATE FUNCTION private.wiki_pages_before_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_label text;
BEGIN
 IF pg_trigger_depth() <> 1 THEN
  RETURN OLD;
 END IF;
 v_label := nullif(left(OLD.title, 200), '');
 IF coalesce(OLD.classification_level, 0) <= 0 AND v_label IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.wiki_page_limiting_markers m WHERE m.page_id = OLD.id) THEN
  UPDATE public.wiki_page_links l
   SET to_id = NULL, label = v_label
   WHERE l.organization_id = OLD.organization_id AND l.to_kind = 'page' AND l.to_id = OLD.id::text
   AND l.from_page_id IS DISTINCT FROM OLD.id;
 ELSE
  UPDATE public.wiki_page_links l
   SET to_id = NULL, label = NULL, removed = true
   WHERE l.organization_id = OLD.organization_id AND l.to_kind = 'page' AND l.to_id = OLD.id::text
   AND l.from_page_id IS DISTINCT FROM OLD.id;
 END IF;
 RETURN OLD;
END
$$;

CREATE FUNCTION private.wiki_text_lines(p_node jsonb) RETURNS text[] LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
 v_kids jsonb;
 v_kid jsonb;
 v_lines text[] := '{}';
BEGIN
 IF jsonb_typeof(p_node) IS DISTINCT FROM 'object' THEN
  RETURN v_lines;
 END IF;
 v_kids := p_node -> 'content';
 IF jsonb_typeof(v_kids) IS DISTINCT FROM 'array' THEN
  RETURN v_lines;
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_kids) AS k(e)
    WHERE k.e ->> 'type' = 'text' AND jsonb_typeof(k.e -> 'text') = 'string') THEN
  RETURN ARRAY[(SELECT string_agg(CASE WHEN k.e ->> 'type' = 'text' AND jsonb_typeof(k.e -> 'text') = 'string' THEN k.e ->> 'text'
            WHEN k.e ->> 'type' = 'hardBreak' THEN E'\n'
            ELSE '' END, '' ORDER BY k.i)
      FROM jsonb_array_elements(v_kids) WITH ORDINALITY AS k(e, i))];
 END IF;
 FOR v_kid IN SELECT k.e FROM jsonb_array_elements(v_kids) WITH ORDINALITY AS k(e, i) ORDER BY k.i LOOP
  v_lines := v_lines || private.wiki_text_lines(v_kid);
 END LOOP;
 RETURN v_lines;
END
$$;

CREATE FUNCTION _fleet_set_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 NEW.updated_at = now();
 RETURN NEW;
END;
$$;

CREATE FUNCTION _hr_set_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 NEW.updated_at = now();
 RETURN NEW;
END;
$$;

CREATE FUNCTION _operation_templates_set_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 NEW.updated_at = now();
 RETURN NEW;
END;
$$;

CREATE FUNCTION _treasury_set_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF (NEW.drift_checked_at IS DISTINCT FROM OLD.drift_checked_at
  OR NEW.drift_seen_at IS DISTINCT FROM OLD.drift_seen_at
  OR NEW.drift_cached IS DISTINCT FROM OLD.drift_cached
  OR NEW.drift_computed IS DISTINCT FROM OLD.drift_computed)
  AND (to_jsonb(NEW) - ARRAY['drift_checked_at', 'drift_seen_at', 'drift_cached', 'drift_computed', 'updated_at'])
   = (to_jsonb(OLD) - ARRAY['drift_checked_at', 'drift_seen_at', 'drift_cached', 'drift_computed', 'updated_at']) THEN
  NEW.updated_at := OLD.updated_at;
 ELSE
  NEW.updated_at := now();
 END IF;
 RETURN NEW;
END
$$;

CREATE FUNCTION academy_cert_currency(p_org uuid, p_client_role int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS TABLE(certification_id int, refresh_months smallint, holders int, due_soon int, lapsed int, earliest_due timestamptz) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
BEGIN
 IF p_org IS NULL OR p_client_role IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'academy_cert_currency: p_org and p_client_role are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_currency: p_now is the server clock';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_client_role AND r.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_currency: p_client_role is this organisation''s Client role';
 END IF;
 RETURN QUERY
 WITH certs AS (
  SELECT c.id AS cert, c.refresh_months AS months, c.refresh_set_at AS set_at
   FROM public.certifications c
   WHERE c.organization_id = p_org AND c.refresh_months IS NOT NULL
 ),
 held AS (
  SELECT ce.cert,
    ((greatest(uc.awarded_at, uc.reviewed_at, ce.set_at) AT TIME ZONE 'UTC')
     + make_interval(months => ce.months::integer)) AT TIME ZONE 'UTC' AS due
   FROM certs ce
   JOIN public.user_certifications uc ON uc.certification_id = ce.cert
   JOIN public.users u ON u.id = uc.user_id
   WHERE u.organization_id = p_org AND u.deleted_at IS NULL AND u.role_id IS DISTINCT FROM p_client_role
 )
 SELECT ce.cert, ce.months,
   count(h.due)::integer,
   count(h.due) FILTER (WHERE h.due > v_now AND h.due <= v_now + interval '90 days')::integer,
   count(h.due) FILTER (WHERE h.due <= v_now)::integer,
   min(h.due)
  FROM certs ce
  LEFT JOIN held h ON h.cert = ce.cert
  GROUP BY ce.cert, ce.months
  ORDER BY ce.cert;
END
$$;

CREATE FUNCTION academy_cert_due_page(p_org uuid, p_cert int, p_client_role int, p_state text, p_after_due timestamptz, p_after_user int, p_limit int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS TABLE(member_id int, awarded_at timestamptz, reviewed_at timestamptz, due_at timestamptz, lapsed bool) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
BEGIN
 IF p_org IS NULL OR p_cert IS NULL OR p_client_role IS NULL OR p_state IS NULL OR p_limit IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004',
   MESSAGE = 'academy_cert_due_page: p_org, p_cert, p_client_role, p_state and p_limit are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_due_page: p_now is the server clock';
 END IF;
 IF p_state NOT IN ('due', 'lapsed', 'all') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_due_page: p_state is due, lapsed or all';
 END IF;
 IF (p_after_due IS NULL) <> (p_after_user IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_due_page: the keyset is p_after_due and p_after_user together';
 END IF;
 IF p_limit < 1 OR p_limit > 50 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_due_page: p_limit is 1 to 50';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_client_role AND r.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_cert_due_page: p_client_role is this organisation''s Client role';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.certifications c WHERE c.id = p_cert AND c.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_found';
 END IF;
 RETURN QUERY
 WITH held AS (
  SELECT uc.user_id AS uid, uc.awarded_at AS got, uc.reviewed_at AS rev,
    ((greatest(uc.awarded_at, uc.reviewed_at, c.refresh_set_at) AT TIME ZONE 'UTC')
     + make_interval(months => c.refresh_months::integer)) AT TIME ZONE 'UTC' AS due
   FROM public.certifications c
   JOIN public.user_certifications uc ON uc.certification_id = c.id
   JOIN public.users u ON u.id = uc.user_id
   WHERE c.id = p_cert AND c.organization_id = p_org AND c.refresh_months IS NOT NULL
   AND u.organization_id = p_org AND u.deleted_at IS NULL AND u.role_id IS DISTINCT FROM p_client_role
 )
 SELECT h.uid, h.got, h.rev, h.due, h.due <= v_now
  FROM held h
  WHERE (p_state = 'all'
   OR (p_state = 'lapsed' AND h.due <= v_now)
   OR (p_state = 'due' AND h.due <= v_now + interval '90 days'))
  AND (p_after_due IS NULL OR (h.due, h.uid) > (p_after_due, p_after_user))
  ORDER BY h.due, h.uid
  LIMIT p_limit;
END
$$;

CREATE FUNCTION academy_claim_seat(p_org uuid, p_session_id uuid, p_student_id int, p_source text, p_assigned_by int) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_course uuid;
 v_locked uuid;
 v_capacity integer;
 v_enrollment uuid;
 v_status text;
 v_taken integer;
BEGIN
 SELECT s.course_id INTO v_course
  FROM public.academy_sessions s
  WHERE s.id = p_session_id AND s.organization_id = p_org;
 IF v_course IS NULL THEN
  RETURN -1;
 END IF;
 PERFORM 1 FROM public.academy_courses c
  WHERE c.id = v_course AND c.organization_id = p_org
  FOR KEY SHARE;
 SELECT s.id, s.capacity INTO v_locked, v_capacity
  FROM public.academy_sessions s
  WHERE s.id = p_session_id AND s.organization_id = p_org
  FOR UPDATE;
 IF v_locked IS NULL THEN
  RETURN -1;
 END IF;
 SELECT e.id, e.status INTO v_enrollment, v_status
  FROM public.academy_enrollments e
  WHERE e.session_id = p_session_id AND e.student_id = p_student_id;
 IF v_status IS NOT NULL AND v_status <> 'withdrawn' THEN
  RETURN 2;
 END IF;
 IF v_capacity IS NOT NULL THEN
  SELECT count(*)::integer INTO v_taken
   FROM public.academy_enrollments e
   WHERE e.session_id = p_session_id AND e.status <> 'withdrawn';
  IF v_taken >= v_capacity THEN
   RETURN 0;
  END IF;
 END IF;
 IF v_enrollment IS NOT NULL THEN
  DELETE FROM public.academy_outcome_results r WHERE r.enrollment_id = v_enrollment;
  UPDATE public.academy_enrollments e
   SET status = 'enrolled',
    source = p_source,
    assigned_by = p_assigned_by,
    enrolled_at = now(),
    recommended_by = NULL,
    recommended_at = NULL,
    certified_by = NULL,
    completed_at = NULL,
    rsvp = NULL,
    rsvp_at = NULL,
    attendance = NULL,
    present_minutes = NULL,
    attendance_by = NULL,
    attendance_at = NULL,
    awarded_at = NULL,
    awarded_by = NULL
   WHERE e.id = v_enrollment;
 ELSE
  INSERT INTO public.academy_enrollments (organization_id, session_id, student_id, source, status, assigned_by)
  VALUES (p_org, p_session_id, p_student_id, p_source, 'enrolled', p_assigned_by);
 END IF;
 RETURN 1;
END
$$;

CREATE FUNCTION academy_claim_seat_keep(p_org uuid, p_session_id uuid, p_student_id int, p_source text, p_assigned_by int) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_course uuid;
 v_locked uuid;
 v_capacity integer;
 v_enrollment uuid;
 v_status text;
 v_taken integer;
BEGIN
 SELECT s.course_id INTO v_course
  FROM public.academy_sessions s
  WHERE s.id = p_session_id AND s.organization_id = p_org;
 IF v_course IS NULL THEN
  RETURN -1;
 END IF;
 PERFORM 1 FROM public.academy_courses c
  WHERE c.id = v_course AND c.organization_id = p_org
  FOR KEY SHARE;
 SELECT s.id, s.capacity INTO v_locked, v_capacity
  FROM public.academy_sessions s
  WHERE s.id = p_session_id AND s.organization_id = p_org
  FOR UPDATE;
 IF v_locked IS NULL THEN
  RETURN -1;
 END IF;
 SELECT e.id, e.status INTO v_enrollment, v_status
  FROM public.academy_enrollments e
  WHERE e.session_id = p_session_id AND e.organization_id = p_org AND e.student_id = p_student_id;
 IF v_status IS NOT NULL AND v_status <> 'withdrawn' THEN
  RETURN 2;
 END IF;
 IF v_capacity IS NOT NULL THEN
  SELECT count(*)::integer INTO v_taken
   FROM public.academy_enrollments e
   WHERE e.session_id = p_session_id AND e.status <> 'withdrawn';
  IF v_taken >= v_capacity THEN
   RETURN 0;
  END IF;
 END IF;
 IF v_enrollment IS NOT NULL THEN
  UPDATE public.academy_enrollments e
   SET status = CASE WHEN e.completed_at IS NOT NULL THEN 'completed' ELSE 'enrolled' END,
    source = p_source,
    assigned_by = p_assigned_by
   WHERE e.id = v_enrollment AND e.organization_id = p_org;
 ELSE
  INSERT INTO public.academy_enrollments (organization_id, session_id, student_id, source, status, assigned_by)
  VALUES (p_org, p_session_id, p_student_id, p_source, 'enrolled', p_assigned_by);
 END IF;
 RETURN 1;
END
$$;

CREATE FUNCTION academy_records_working(p_org uuid, p_client_role int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_out jsonb;
BEGIN
 IF p_org IS NULL OR p_client_role IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'academy_records_working: p_org and p_client_role are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_records_working: p_now is the server clock';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_client_role AND r.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_records_working: p_client_role is this organisation''s Client role';
 END IF;
 WITH live AS (
  SELECT u.id FROM public.users u
   WHERE u.organization_id = p_org AND u.deleted_at IS NULL AND u.role_id IS DISTINCT FROM p_client_role
 ),
 done AS (
  SELECT count(*) FILTER (WHERE e.completed_at > v_now - interval '90 days' AND e.completed_at <= v_now)::integer AS last90,
    count(*) FILTER (WHERE e.completed_at > v_now - interval '180 days' AND e.completed_at <= v_now - interval '90 days')::integer AS prior90
   FROM public.academy_enrollments e
   JOIN live ON live.id = e.student_id
   WHERE e.organization_id = p_org AND e.status = 'completed'
 ),
 course_lessons AS (
  SELECT m.course_id, count(*)::integer AS n
   FROM public.academy_modules m
   JOIN public.academy_lessons l ON l.module_id = m.id
   JOIN public.academy_courses c ON c.id = m.course_id AND c.organization_id = p_org
   GROUP BY m.course_id
 ),
 finished AS (
  SELECT e.id, max(p.completed_at) AS last_tick
   FROM public.academy_enrollments e
   JOIN live ON live.id = e.student_id
   JOIN public.academy_sessions s ON s.id = e.session_id AND s.organization_id = p_org
   JOIN course_lessons cl ON cl.course_id = s.course_id
   JOIN public.academy_lesson_progress p ON p.enrollment_id = e.id
   JOIN public.academy_lessons l ON l.id = p.lesson_id
   JOIN public.academy_modules m ON m.id = l.module_id AND m.course_id = s.course_id
   WHERE e.organization_id = p_org AND e.status IN ('enrolled', 'in_progress')
   GROUP BY e.id, cl.n
  HAVING count(DISTINCT p.lesson_id) = cl.n
 ),
 shown AS (
  SELECT count(*) FILTER (WHERE e.attendance IS NOT NULL)::integer AS marked,
    count(*) FILTER (WHERE e.attendance IN ('present', 'late'))::integer AS present
   FROM public.academy_enrollments e
   JOIN live ON live.id = e.student_id
   JOIN public.academy_sessions s ON s.id = e.session_id AND s.organization_id = p_org
   WHERE e.organization_id = p_org AND e.status <> 'withdrawn'
   AND NOT s.is_implicit AND s.status = 'completed'
   AND coalesce(s.ends_at, s.starts_at) > v_now - interval '90 days' AND coalesce(s.ends_at, s.starts_at) <= v_now
 ),
 quiet AS (
  SELECT count(*)::integer AS n
   FROM public.academy_courses c
   WHERE c.organization_id = p_org AND c.status = 'published' AND c.delivery <> 'self_paced'
   AND NOT EXISTS (SELECT 1 FROM public.academy_sessions s
       WHERE s.course_id = c.id AND s.organization_id = p_org AND NOT s.is_implicit
        AND s.status <> 'cancelled' AND coalesce(s.starts_at, s.created_at) > v_now - interval '90 days')
 )
 SELECT jsonb_build_object(
    'completedLast90', d.last90, 'completedPrior90', d.prior90,
    'finishedNotSignedOff', (SELECT count(*)::integer FROM finished),
    'finishedOldestAt', (SELECT min(f.last_tick) FROM finished f),
    'showMarked', sh.marked, 'showPresentOrLate', sh.present,
    'quietCourses', q.n)
  INTO v_out
  FROM done d, shown sh, quiet q;
 RETURN v_out;
END
$$;

CREATE FUNCTION academy_set_delivery(p_org uuid, p_course uuid, p_delivery text, p_actor int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_from text;
 v_status text;
 v_made uuid;
 v_removed uuid[];
BEGIN
 IF p_org IS NULL OR p_course IS NULL OR p_delivery IS NULL OR p_actor IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004',
   MESSAGE = 'academy_set_delivery: p_org, p_course, p_delivery and p_actor are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_set_delivery: p_now is the server clock';
 END IF;
 IF p_delivery NOT IN ('cohort', 'self_paced', 'assessment') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_set_delivery: p_delivery is cohort, self_paced or assessment';
 END IF;
 SELECT c.delivery, c.status INTO v_from, v_status
  FROM public.academy_courses c
  WHERE c.id = p_course AND c.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_found';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'academy_set_delivery: p_actor is a member of this organisation';
 END IF;
 PERFORM 1 FROM public.academy_sessions s
  WHERE s.course_id = p_course AND s.organization_id = p_org
  ORDER BY s.id
  FOR UPDATE;
 IF v_from = p_delivery THEN
  RETURN jsonb_build_object('delivery', p_delivery, 'changed', false, 'runMade', NULL, 'runsRemoved', '[]'::jsonb);
 END IF;
 IF EXISTS (SELECT 1 FROM public.academy_enrollments e
     JOIN public.academy_sessions s ON s.id = e.session_id
    WHERE s.course_id = p_course AND s.organization_id = p_org)
  OR EXISTS (SELECT 1 FROM public.academy_enrollment_requests r
     JOIN public.academy_sessions s ON s.id = r.session_id
     WHERE s.course_id = p_course AND s.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'enrolled';
 END IF;
 IF p_delivery = 'assessment' AND EXISTS (SELECT 1 FROM public.academy_modules m WHERE m.course_id = p_course) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'has_modules';
 END IF;
 IF p_delivery = 'self_paced' AND EXISTS (SELECT 1 FROM public.academy_sessions s
            WHERE s.course_id = p_course AND s.organization_id = p_org
            AND NOT s.is_implicit AND s.status <> 'cancelled') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'has_runs';
 END IF;
 UPDATE public.academy_courses c SET delivery = p_delivery, updated_at = v_now
  WHERE c.id = p_course AND c.organization_id = p_org;
 IF v_from = 'self_paced' THEN
  WITH gone AS (
   DELETE FROM public.academy_sessions s
    WHERE s.course_id = p_course AND s.organization_id = p_org AND s.is_implicit
   RETURNING s.id
  )
  SELECT array_agg(g.id ORDER BY g.id) INTO v_removed FROM gone g;
 END IF;
 IF p_delivery = 'self_paced' AND v_status = 'published'
  AND NOT EXISTS (SELECT 1 FROM public.academy_sessions s
      WHERE s.course_id = p_course AND s.organization_id = p_org AND s.is_implicit) THEN
  INSERT INTO public.academy_sessions
   (organization_id, course_id, title, status, enrollment_open, capacity, is_implicit, created_by, created_at, updated_at)
  VALUES (p_org, p_course, 'Self-paced', 'in_progress', true, NULL, true, p_actor, v_now, v_now)
  RETURNING id INTO v_made;
 END IF;
 RETURN jsonb_build_object('delivery', p_delivery, 'changed', true, 'runMade', v_made,
        'runsRemoved', coalesce(to_jsonb(v_removed), '[]'::jsonb));
END
$$;

CREATE FUNCTION add_cost_to_operation(op_id uuid, amount_to_add bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
 UPDATE operations SET total_costs = COALESCE(total_costs, 0) + amount_to_add
 WHERE id = op_id;
END;
$$;

CREATE FUNCTION add_uec_to_operation(op_id uuid, amount_to_add bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
begin
 update public.operations
 set total_uec = total_uec + amount_to_add,
  updated_at = now()
 where id = op_id;
end;
$$;

CREATE FUNCTION admin_adjust_reputation(user_id_in int, new_reputation_in int, admin_id_in int, reason_in text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
declare
 v_old_reputation integer;
 v_org_id uuid;
begin
 select reputation, organization_id into v_old_reputation, v_org_id
 from public.users
 where id = user_id_in;
 if not found then
  raise exception 'User not found';
 end if;
 update public.users
 set reputation = new_reputation_in
 where id = user_id_in;
 insert into public.reputation_history (
  organization_id, user_id, admin_user_id,
  old_reputation, new_reputation, reason
 ) values (
  v_org_id, user_id_in, admin_id_in,
  v_old_reputation, new_reputation_in, reason_in
 );
end;
$$;

CREATE FUNCTION blueprint_ask_materials(p_org uuid, p_craft bigint, p_actor int, p_takes jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 c public.blueprint_requests%ROWTYPE;
 v_blueprint bigint;
 v_stores text[];
 v_ids bigint[];
 v_lines bigint[];
 v_qty integer[];
 v_builds bigint;
 v_i integer;
 v_uuid uuid;
 v_bigint bigint;
 v_out jsonb := '[]'::jsonb;
BEGIN
 IF p_org IS NULL OR p_craft IS NULL OR p_actor IS NULL OR p_takes IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'blueprint_ask_materials: an argument is missing';
 END IF;
 IF jsonb_typeof(p_takes) <> 'array' OR jsonb_array_length(p_takes) NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'blueprint_ask_materials: the takes are 1 to 500 lines';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_takes) AS e(x)
    WHERE CASE WHEN jsonb_typeof(e.x) IS DISTINCT FROM 'object' THEN true
       ELSE EXISTS (SELECT 1 FROM jsonb_object_keys(e.x) k WHERE k NOT IN ('store', 'id', 'line_id', 'quantity'))
        OR (e.x ->> 'store') IS DISTINCT FROM 'warehouse' AND (e.x ->> 'store') IS DISTINCT FROM 'armoury'
        OR jsonb_typeof(e.x -> 'id') IS DISTINCT FROM 'number'
        OR jsonb_typeof(e.x -> 'line_id') IS DISTINCT FROM 'number'
        OR jsonb_typeof(e.x -> 'quantity') IS DISTINCT FROM 'number' END)
  OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_takes) AS e(x)
     WHERE (e.x ->> 'quantity')::numeric NOT BETWEEN 1 AND 1000000000 OR (e.x ->> 'quantity')::numeric % 1 <> 0
      OR (e.x ->> 'id')::numeric % 1 <> 0 OR (e.x ->> 'line_id')::numeric % 1 <> 0) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'blueprint_ask_materials: a take is out of shape';
 END IF;
 SELECT array_agg(e.x ->> 'store' ORDER BY e.i), array_agg((e.x ->> 'id')::bigint ORDER BY e.i),
   array_agg((e.x ->> 'line_id')::bigint ORDER BY e.i), array_agg((e.x ->> 'quantity')::integer ORDER BY e.i)
  INTO v_stores, v_ids, v_lines, v_qty
  FROM jsonb_array_elements(p_takes) WITH ORDINALITY AS e(x, i);
 SELECT r.blueprint_id INTO v_blueprint FROM public.blueprint_requests r WHERE r.id = p_craft AND r.organization_id = p_org;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CRAFT_NOT_FOUND';
 END IF;
 IF v_blueprint IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NO_BILL';
 END IF;
 PERFORM 1 FROM public.blueprints b WHERE b.id = v_blueprint AND b.organization_id = p_org FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NO_BILL';
 END IF;
 SELECT * INTO c FROM public.blueprint_requests r WHERE r.id = p_craft AND r.organization_id = p_org FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CRAFT_NOT_FOUND';
 END IF;
 IF c.blueprint_id IS DISTINCT FROM v_blueprint THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BILL_CHANGED';
 END IF;
 IF c.crafter_id IS DISTINCT FROM p_actor THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_CRAFTER';
 END IF;
 IF c.status <> 'claimed' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CRAFT_NOT_CLAIMED';
 END IF;
 v_builds := greatest(coalesce(c.quantity, 1), 1);
 IF EXISTS (SELECT 1 FROM unnest(v_lines) AS t(line)
    WHERE NOT EXISTS (SELECT 1 FROM public.blueprint_materials m
         WHERE m.id = t.line AND m.organization_id = p_org AND m.blueprint_id = v_blueprint)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BILL_CHANGED';
 END IF;
 IF EXISTS (SELECT 1 FROM unnest(v_stores, v_ids, v_lines) AS t(store, id, line)
     JOIN public.blueprint_materials m ON m.id = t.line
    WHERE NOT CASE WHEN t.store = 'warehouse' THEN
        m.platform_commodity_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.warehouse_stock s
          JOIN public.warehouse_catalog w ON w.id = s.catalog_id AND w.organization_id = s.organization_id
         WHERE s.id = t.id AND s.organization_id = p_org AND w.platform_commodity_id = m.platform_commodity_id)
       ELSE m.qm_catalog_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.quartermaster_inventory v
         WHERE v.id = t.id AND v.organization_id = p_org AND v.catalog_id = m.qm_catalog_id AND NOT v.is_archived) END) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_LINES_STOCK';
 END IF;
 IF EXISTS (
  SELECT 1
   FROM (SELECT t.line, sum(t.qty)::bigint AS more FROM unnest(v_lines, v_qty) AS t(line, qty) GROUP BY t.line) w
   JOIN public.blueprint_materials m ON m.id = w.line
   WHERE w.more
    + coalesce((SELECT sum(coalesce(r.approved_quantity, r.requested_quantity))::bigint
        FROM public.warehouse_requests r
        JOIN public.warehouse_stock s ON s.id = r.stock_id AND s.organization_id = p_org
        JOIN public.warehouse_catalog k ON k.id = s.catalog_id AND k.organization_id = p_org
       WHERE r.organization_id = p_org AND r.blueprint_request_id = p_craft AND r.status IN ('pending', 'approved', 'fulfilled')
        AND k.platform_commodity_id = m.platform_commodity_id), 0)
    + coalesce((SELECT sum(i.quantity)::bigint
        FROM public.quartermaster_issuances i
        JOIN public.quartermaster_inventory v ON v.id = i.inventory_id AND v.organization_id = p_org
       WHERE i.organization_id = p_org AND i.blueprint_request_id = p_craft AND i.status IN ('requested', 'active', 'written_off')
        AND v.catalog_id = m.qm_catalog_id), 0)
    > m.quantity::bigint * v_builds) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'OVER_BILL';
 END IF;
 FOR v_i IN 1 .. cardinality(v_lines) LOOP
  IF v_stores[v_i] = 'warehouse' THEN
   INSERT INTO public.warehouse_requests
    (organization_id, stock_id, requested_by_user_id, requested_quantity, reason_category, reason_notes, blueprint_request_id)
   VALUES (p_org, v_ids[v_i], p_actor, v_qty[v_i], 'craft', 'Materials for a craft', p_craft)
   RETURNING id INTO v_uuid;
   v_out := v_out || jsonb_build_object('store', 'warehouse', 'id', v_uuid, 'line_id', v_lines[v_i], 'quantity', v_qty[v_i]);
  ELSE
   INSERT INTO public.quartermaster_issuances
    (organization_id, inventory_id, issued_to_user_id, quantity, status, requested_at, requested_by_user_id, notes, blueprint_request_id)
   VALUES (p_org, v_ids[v_i], p_actor, v_qty[v_i], 'requested', now(), p_actor, 'Materials for a craft', p_craft)
   RETURNING id INTO v_bigint;
   v_out := v_out || jsonb_build_object('store', 'armoury', 'id', v_bigint, 'line_id', v_lines[v_i], 'quantity', v_qty[v_i]);
  END IF;
 END LOOP;
 RETURN v_out;
END
$$;

CREATE FUNCTION blueprint_set_materials(p_org uuid, p_blueprint bigint, p_lines jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_items bigint[];
 v_commodities bigint[];
 v_qty integer[];
 v_n integer;
 v_removed integer;
 v_added integer;
BEGIN
 IF p_org IS NULL OR p_blueprint IS NULL OR p_lines IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'blueprint_set_materials: an argument is missing';
 END IF;
 IF jsonb_typeof(p_lines) <> 'array' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'blueprint_set_materials: the lines are an array';
 END IF;
 PERFORM 1 FROM public.blueprints b WHERE b.id = p_blueprint AND b.organization_id = p_org FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BLUEPRINT_NOT_FOUND';
 END IF;
 IF EXISTS (SELECT 1 FROM public.blueprint_requests c
    WHERE c.organization_id = p_org AND c.blueprint_id = p_blueprint AND c.status IN ('open', 'claimed', 'ready')
     AND (EXISTS (SELECT 1 FROM public.warehouse_requests r
        WHERE r.organization_id = p_org AND r.blueprint_request_id = c.id AND r.status IN ('pending', 'approved', 'fulfilled'))
      OR EXISTS (SELECT 1 FROM public.quartermaster_issuances i
         WHERE i.organization_id = p_org AND i.blueprint_request_id = c.id AND i.status IN ('requested', 'active', 'written_off')))) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BILL_FROZEN';
 END IF;
 v_n := jsonb_array_length(p_lines);
 IF v_n > 30 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BILL_TOO_LONG';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) AS e(x)
    WHERE CASE WHEN jsonb_typeof(e.x) IS DISTINCT FROM 'object' THEN true
       ELSE EXISTS (SELECT 1 FROM jsonb_object_keys(e.x) k WHERE k NOT IN ('qm_catalog_id', 'platform_commodity_id', 'quantity'))
        OR coalesce(jsonb_typeof(e.x -> 'qm_catalog_id'), 'null') NOT IN ('number', 'null')
        OR coalesce(jsonb_typeof(e.x -> 'platform_commodity_id'), 'null') NOT IN ('number', 'null')
        OR jsonb_typeof(e.x -> 'quantity') IS DISTINCT FROM 'number' END) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BILL_REFUSED';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) AS e(x)
    WHERE num_nonnulls((e.x ->> 'qm_catalog_id')::numeric, (e.x ->> 'platform_commodity_id')::numeric) <> 1
     OR coalesce((e.x ->> 'qm_catalog_id')::numeric, (e.x ->> 'platform_commodity_id')::numeric) NOT BETWEEN 1 AND 9007199254740991
     OR coalesce((e.x ->> 'qm_catalog_id')::numeric, (e.x ->> 'platform_commodity_id')::numeric) % 1 <> 0
     OR (e.x ->> 'quantity')::numeric NOT BETWEEN 1 AND 1000000
     OR (e.x ->> 'quantity')::numeric % 1 <> 0)
  OR (SELECT count(DISTINCT coalesce('i' || (e.x ->> 'qm_catalog_id'), 'c' || (e.x ->> 'platform_commodity_id'))) FROM jsonb_array_elements(p_lines) AS e(x)) <> v_n THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BILL_REFUSED';
 END IF;
 SELECT array_agg((e.x ->> 'qm_catalog_id')::bigint ORDER BY e.i), array_agg((e.x ->> 'platform_commodity_id')::bigint ORDER BY e.i),
   array_agg((e.x ->> 'quantity')::integer ORDER BY e.i)
  INTO v_items, v_commodities, v_qty
  FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS e(x, i);
 DELETE FROM public.blueprint_materials m
  WHERE m.organization_id = p_org AND m.blueprint_id = p_blueprint
  AND NOT EXISTS (SELECT 1 FROM unnest(v_items, v_commodities) AS n(item, commodity)
      WHERE n.item IS NOT DISTINCT FROM m.qm_catalog_id AND n.commodity IS NOT DISTINCT FROM m.platform_commodity_id);
 GET DIAGNOSTICS v_removed = ROW_COUNT;
 UPDATE public.blueprint_materials m
  SET quantity = n.qty, sort_order = (n.pos - 1)::integer
  FROM unnest(v_items, v_commodities, v_qty) WITH ORDINALITY AS n(item, commodity, qty, pos)
  WHERE m.organization_id = p_org AND m.blueprint_id = p_blueprint
  AND n.item IS NOT DISTINCT FROM m.qm_catalog_id AND n.commodity IS NOT DISTINCT FROM m.platform_commodity_id
  AND (m.quantity <> n.qty OR m.sort_order <> n.pos - 1);
 INSERT INTO public.blueprint_materials (organization_id, blueprint_id, qm_catalog_id, platform_commodity_id, quantity, sort_order)
 SELECT p_org, p_blueprint, n.item, n.commodity, n.qty, (n.pos - 1)::integer
  FROM unnest(v_items, v_commodities, v_qty) WITH ORDINALITY AS n(item, commodity, qty, pos)
  WHERE NOT EXISTS (SELECT 1 FROM public.blueprint_materials m
      WHERE m.organization_id = p_org AND m.blueprint_id = p_blueprint
       AND n.item IS NOT DISTINCT FROM m.qm_catalog_id AND n.commodity IS NOT DISTINCT FROM m.platform_commodity_id)
  ORDER BY n.pos;
 GET DIAGNOSTICS v_added = ROW_COUNT;
 RETURN jsonb_build_object('kept', v_n - v_added, 'added', v_added, 'removed', v_removed);
END
$$;

CREATE FUNCTION bulk_add_intel_tags(p_report_ids text[], p_tags text[], p_org_id uuid) RETURNS text[] LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_ids text[];
BEGIN
 IF p_tags IS NULL
  OR coalesce(cardinality(p_report_ids), 0) > 200
  OR cardinality(p_tags) > 25
  OR EXISTS (SELECT 1 FROM unnest(p_tags) AS t WHERE t IS NULL OR btrim(t) = '' OR char_length(btrim(t)) > 50) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'intel_tags_bad';
 END IF;
 PERFORM 1
  FROM public.intel_reports r
  WHERE r.id::text = ANY (p_report_ids)
  AND r.organization_id = p_org_id
  ORDER BY r.id
  FOR UPDATE;
 IF EXISTS (SELECT 1
     FROM public.intel_reports r
    WHERE r.id::text = ANY (p_report_ids)
     AND r.organization_id = p_org_id
     AND (SELECT count(DISTINCT t) FROM unnest(coalesce(r.tags, '{}'::text[]) || p_tags) AS t) > 25) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'intel_tags_full';
 END IF;
 WITH written AS (
  UPDATE public.intel_reports r
   SET tags = (SELECT array_agg(DISTINCT t ORDER BY t) FROM unnest(coalesce(r.tags, '{}'::text[]) || p_tags) AS t)
   WHERE r.id::text = ANY (p_report_ids)
   AND r.organization_id = p_org_id
  RETURNING r.id::text AS id
 )
 SELECT coalesce(array_agg(w.id ORDER BY w.id), '{}'::text[]) INTO v_ids FROM written w;
 RETURN v_ids;
END
$$;

CREATE FUNCTION cron_minute_due(p_checks jsonb) RETURNS text[] LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 c_tables CONSTANT text[] := ARRAY['operation_reminders', 'operations', 'duty_watches', 'comms_moves',
          'comms_voice_leases', 'comms_log_sessions', 'duty_shifts', 'notifications',
          'fleet_bookings', 'user_ships', 'fleet_loans', 'notification_push_holds',
          'access_asks', 'intel_bulletins', 'intel_subjects', 'academy_sessions'];
 c_col CONSTANT text := '^[a-z_][a-z0-9_]{0,62}$';
 v_check jsonb;
 v_table text;
 v_name text;
 v_pred jsonb;
 v_term jsonb;
 v_items jsonb;
 v_is_any boolean;
 v_ors text[];
 v_ands text[];
 v_alts text[];
 v_hit boolean;
 v_due text[] := '{}';
BEGIN
 IF jsonb_typeof(p_checks) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checks) NOT BETWEEN 1 AND 24 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: name 1 to 24 checks';
 END IF;
 FOR v_check IN SELECT e FROM jsonb_array_elements(p_checks) AS e LOOP
  v_table := v_check->>'table';
  IF v_table IS NULL OR NOT (v_table = ANY (c_tables)) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: a check names a table the sweeps do not read';
  END IF;
  IF v_check ? 'key' AND (jsonb_typeof(v_check->'key') IS DISTINCT FROM 'string' OR (v_check->>'key') !~ c_col) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: a key is a lower-case name';
  END IF;
  v_name := coalesce(v_check->>'key', v_table);
  IF jsonb_typeof(v_check->'predicates') IS DISTINCT FROM 'array' OR jsonb_array_length(v_check->'predicates') NOT BETWEEN 1 AND 16 THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: a check names 1 to 16 predicates';
  END IF;
  v_ors := '{}';
  FOR v_pred IN SELECT e FROM jsonb_array_elements(v_check->'predicates') AS e LOOP
   IF jsonb_typeof(v_pred) IS DISTINCT FROM 'array' OR jsonb_array_length(v_pred) NOT BETWEEN 1 AND 16 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: a predicate holds 1 to 16 terms';
   END IF;
   v_ands := '{}';
   FOR v_term IN SELECT e FROM jsonb_array_elements(v_pred) AS e LOOP
    v_is_any := v_term->>'op' = 'any';
    IF v_is_any THEN
     IF jsonb_typeof(v_term->'of') IS DISTINCT FROM 'array' OR jsonb_array_length(v_term->'of') NOT BETWEEN 1 AND 16 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: an any term holds 1 to 16 terms';
     END IF;
     v_items := v_term->'of';
    ELSE
     v_items := jsonb_build_array(v_term);
    END IF;
    SELECT array_agg(
       CASE WHEN jsonb_typeof(x.item) IS DISTINCT FROM 'object' OR coalesce(x.item->>'col', '') !~ c_col THEN NULL
        WHEN x.item->>'op' = 'eq' AND jsonb_typeof(x.item->'val') = 'string'
         THEN format('t.%I = %L', x.item->>'col', x.item->>'val')
        WHEN x.item->>'op' = 'eq' AND jsonb_typeof(x.item->'val') = 'boolean'
         THEN format('t.%I = %s', x.item->>'col', CASE WHEN x.item->>'val' = 'true' THEN 'true' ELSE 'false' END)
        WHEN x.item->>'op' = 'neq' AND jsonb_typeof(x.item->'val') = 'string'
         THEN format('t.%I <> %L', x.item->>'col', x.item->>'val')
        WHEN x.item->>'op' IN ('lt', 'lte', 'gt', 'gte', 'like') AND jsonb_typeof(x.item->'val') = 'string'
         THEN format('t.%I %s %L', x.item->>'col',
            CASE x.item->>'op' WHEN 'lt' THEN '<' WHEN 'lte' THEN '<=' WHEN 'gt' THEN '>'
                 WHEN 'gte' THEN '>=' ELSE 'LIKE' END,
            x.item->>'val')
        WHEN x.item->>'op' = 'is_null' THEN format('t.%I IS NULL', x.item->>'col')
        WHEN x.item->>'op' = 'not_null' THEN format('t.%I IS NOT NULL', x.item->>'col')
        ELSE NULL END
       ORDER BY x.n)
     INTO v_alts
     FROM jsonb_array_elements(v_items) WITH ORDINALITY AS x(item, n);
    IF v_alts IS NULL OR array_position(v_alts, NULL) IS NOT NULL THEN
     RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_due: a term the sweeps cannot read';
    END IF;
    v_ands := v_ands || CASE WHEN v_is_any THEN '(' || array_to_string(v_alts, ' OR ') || ')' ELSE v_alts[1] END;
   END LOOP;
   v_ors := v_ors || ('(' || array_to_string(v_ands, ' AND ') || ')');
  END LOOP;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I AS t WHERE %s)', v_table, array_to_string(v_ors, ' OR '))
   INTO v_hit;
  IF v_hit THEN
   v_due := v_due || v_name;
  END IF;
 END LOOP;
 RETURN coalesce((SELECT array_agg(DISTINCT d ORDER BY d) FROM unnest(v_due) AS d), '{}');
END;
$$;

CREATE FUNCTION cron_minute_hold(p_worker_id text, p_now timestamptz, p_leases jsonb, p_checks jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 c_jobs CONSTANT text[] := ARRAY['scheduler', 'discord_gateway'];
 v_lease jsonb;
 v_job text;
 v_hold integer;
 v_seen text[] := '{}';
 v_held text[] := '{}';
 v_renewed integer;
 v_due text[];
BEGIN
 IF p_worker_id IS NULL OR length(p_worker_id) NOT BETWEEN 1 AND 200 OR p_now IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_hold: name the worker and the instant';
 END IF;
 IF jsonb_typeof(p_leases) IS DISTINCT FROM 'array' OR jsonb_array_length(p_leases) NOT BETWEEN 1 AND 2 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_hold: name 1 or 2 leases';
 END IF;
 IF jsonb_typeof(p_checks) = 'array' THEN
  BEGIN
   v_due := public.cron_minute_due(p_checks);
  EXCEPTION WHEN OTHERS THEN
   v_due := NULL;
  END;
 END IF;
 FOR v_lease IN SELECT e FROM jsonb_array_elements(p_leases) AS e ORDER BY e->>'job' LOOP
  v_job := v_lease->>'job';
  IF v_job IS NULL OR NOT (v_job = ANY (c_jobs)) OR v_job = ANY (v_seen) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_hold: a lease names a job that is not held across ticks, or one twice';
  END IF;
  IF jsonb_typeof(v_lease->'hold_seconds') IS DISTINCT FROM 'number' OR (v_lease->>'hold_seconds') !~ '^[0-9]{1,4}$'
   OR (v_lease->>'hold_seconds')::integer NOT BETWEEN 1 AND 3600 THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cron_minute_hold: a hold is whole seconds, 1 to 3600';
  END IF;
  v_hold := (v_lease->>'hold_seconds')::integer;
  v_seen := v_seen || v_job;
  UPDATE public.cron_locks
   SET locked_until = p_now + make_interval(secs => v_hold), locked_at = p_now, updated_at = p_now
   WHERE job_name = v_job AND worker_id = p_worker_id AND locked_until > p_now;
  GET DIAGNOSTICS v_renewed = ROW_COUNT;
  IF v_renewed > 0 OR public.try_acquire_cron_lock(v_job, p_worker_id, v_hold) IS TRUE THEN
   v_held := v_held || v_job;
  END IF;
 END LOOP;
 RETURN jsonb_build_object('held', to_jsonb(v_held), 'due', to_jsonb(v_due));
END;
$$;

CREATE FUNCTION diplomatic_inbox_heads(p_org uuid, p_user int, p_match text, p_after uuid, p_limit int) RETURNS TABLE(conversation_id uuid, partner_org_id uuid, latest_id uuid, latest_at timestamptz, latest_from_us bool, unread bigint) LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT m.conversation_id,
   (array_agg(m.partner_org_id ORDER BY m.created_at DESC, m.id DESC))[1],
   (array_agg(m.id ORDER BY m.created_at DESC, m.id DESC))[1],
   max(m.created_at),
   (array_agg(m.sender_org_id = m.organization_id ORDER BY m.created_at DESC, m.id DESC))[1],
   count(*) FILTER (WHERE m.sender_org_id <> m.organization_id AND (r.read_at IS NULL OR m.created_at > r.read_at))
  FROM public.diplomatic_messages m
  LEFT JOIN public.diplomatic_reads r
  ON r.organization_id = m.organization_id AND r.conversation_id = m.conversation_id AND r.user_id = p_user
  WHERE m.organization_id = p_org
  AND (p_match IS NULL OR m.content ~* p_match)
  AND (p_after IS NULL OR m.conversation_id > p_after)
  GROUP BY m.conversation_id
  ORDER BY m.conversation_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1000)
$$;

CREATE FUNCTION drop_safety_copy(p_older_than_days int DEFAULT 30) RETURNS bool LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
 v_made timestamptz;
 v_table text;
BEGIN
 IF to_regclass('before_v16.upgrade_info') IS NULL THEN
  RETURN false;
 END IF;
 EXECUTE 'SELECT made_at FROM before_v16.upgrade_info' INTO v_made;
 IF v_made IS NULL OR v_made > now() - make_interval(days => greatest(p_older_than_days, 7)) THEN
  RETURN false;
 END IF;
 EXECUTE 'UPDATE before_v16.upgrade_info SET kept = false';
 FOR v_table IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'before_v16'::regnamespace AND c.relkind = 'r' AND c.relname <> 'upgrade_info' ORDER BY c.relname LIMIT 40 LOOP
  EXECUTE format('DROP TABLE before_v16.%I CASCADE', v_table);
 END LOOP;
 IF EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'before_v16'::regnamespace AND c.relkind = 'r' AND c.relname <> 'upgrade_info') THEN
  RETURN false;
 END IF;
 DROP SCHEMA before_v16 CASCADE;
 RETURN true;
END;
$$;

CREATE FUNCTION duty_leave_crew(p_org uuid, p_shift uuid, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_user integer;
 v_ended timestamptz;
 v_ends timestamptz;
 v_old uuid;
 v_kind text;
 v_solo uuid;
BEGIN
 IF p_org IS NULL OR p_shift IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'duty_leave_crew: p_org and p_shift are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_leave_crew: p_now is the server clock';
 END IF;
 SELECT s.user_id, s.ended_at, s.ends_at INTO v_user, v_ended, v_ends
  FROM public.duty_shifts s
  WHERE s.id = p_shift AND s.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF v_ended IS NOT NULL OR v_ends <= v_now THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_LIVE';
 END IF;
 SELECT m.element_id, e.kind INTO v_old, v_kind
  FROM public.duty_element_members m
  JOIN public.duty_elements e ON e.id = m.element_id AND e.organization_id = m.organization_id
  WHERE m.shift_id = p_shift AND m.organization_id = p_org AND m.left_at IS NULL;
 IF v_old IS NOT NULL AND v_kind = 'solo' THEN
  RETURN jsonb_build_object('elementId', v_old, 'leftElementId', NULL);
 END IF;
 IF v_old IS NOT NULL THEN
  PERFORM 1 FROM public.duty_elements e WHERE e.id = v_old AND e.organization_id = p_org FOR UPDATE;
  UPDATE public.duty_element_members m
   SET left_at = greatest(v_now, m.joined_at)
   WHERE m.shift_id = p_shift AND m.organization_id = p_org AND m.left_at IS NULL;
  PERFORM private.duty_after_leave(p_org, v_old, v_user, v_now);
 END IF;
 v_solo := private.duty_open_solo(p_org, p_shift, v_now);
 RETURN jsonb_build_object('elementId', v_solo, 'leftElementId', v_old);
END
$$;

CREATE FUNCTION duty_move_to_crew(p_org uuid, p_shift uuid, p_element uuid, p_callsign text, p_capability text, p_net text, p_seat text, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_user integer;
 v_ended timestamptz;
 v_ends timestamptz;
 v_old uuid;
 v_target uuid;
 v_member uuid;
BEGIN
 IF p_org IS NULL OR p_shift IS NULL OR p_seat IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'duty_move_to_crew: p_org, p_shift and p_seat are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_move_to_crew: p_now is the server clock';
 END IF;
 IF p_seat NOT IN ('pilot', 'crew') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_move_to_crew: the seat is pilot or crew';
 END IF;
 IF p_element IS NULL AND p_callsign IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_move_to_crew: a new crew needs its callsign';
 END IF;
 IF p_element IS NOT NULL AND num_nonnulls(p_callsign, p_capability, p_net) > 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_move_to_crew: a join takes the crew''s callsign, capability and net';
 END IF;
 SELECT s.user_id, s.ended_at, s.ends_at INTO v_user, v_ended, v_ends
  FROM public.duty_shifts s
  WHERE s.id = p_shift AND s.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF v_ended IS NOT NULL OR v_ends <= v_now THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_LIVE';
 END IF;
 IF p_element IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.duty_elements e WHERE e.id = p_element AND e.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 SELECT m.element_id INTO v_old
  FROM public.duty_element_members m
  WHERE m.shift_id = p_shift AND m.organization_id = p_org AND m.left_at IS NULL;
 IF p_element IS NOT NULL AND v_old = p_element THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_move_to_crew: the shift is already in this crew';
 END IF;
 PERFORM 1 FROM public.duty_elements e
  WHERE e.id IN (v_old, p_element) AND e.organization_id = p_org
  ORDER BY e.id
  FOR UPDATE;
 IF p_element IS NOT NULL THEN
  IF NOT EXISTS (SELECT 1 FROM public.duty_elements e
      WHERE e.id = p_element AND e.kind = 'crew' AND e.stood_down_at IS NULL
       AND EXISTS (SELECT 1 FROM public.duty_element_members m
          JOIN public.duty_shifts s ON s.id = m.shift_id AND s.organization_id = m.organization_id
          WHERE m.element_id = e.id AND m.left_at IS NULL AND s.ended_at IS NULL AND s.ends_at > v_now)) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_LIVE';
  END IF;
  IF p_seat = 'pilot' AND EXISTS (SELECT 1 FROM public.duty_element_members m
           WHERE m.element_id = p_element AND m.left_at IS NULL AND m.seat = 'pilot') THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SEAT_TAKEN';
  END IF;
 END IF;
 IF v_old IS NOT NULL THEN
  UPDATE public.duty_element_members m
   SET left_at = greatest(v_now, m.joined_at)
   WHERE m.shift_id = p_shift AND m.organization_id = p_org AND m.left_at IS NULL;
  PERFORM private.duty_after_leave(p_org, v_old, v_user, v_now);
 END IF;
 IF p_element IS NULL THEN
  BEGIN
   INSERT INTO public.duty_elements (organization_id, kind, callsign, capability, net, formed_by, formed_at)
   VALUES (p_org, 'crew', p_callsign, p_capability, p_net, v_user, v_now)
   RETURNING id INTO v_target;
  EXCEPTION WHEN unique_violation THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CALLSIGN_TAKEN';
  END;
  INSERT INTO public.duty_element_members (organization_id, element_id, shift_id, seat, is_lead, joined_at)
  VALUES (p_org, v_target, p_shift, p_seat, true, v_now)
  RETURNING id INTO v_member;
 ELSE
  v_target := p_element;
  INSERT INTO public.duty_element_members (organization_id, element_id, shift_id, seat, is_lead, joined_at)
  VALUES (p_org, p_element, p_shift, p_seat,
    NOT EXISTS (SELECT 1 FROM public.duty_element_members m
        WHERE m.element_id = p_element AND m.left_at IS NULL AND m.is_lead),
    v_now)
  RETURNING id INTO v_member;
 END IF;
 RETURN jsonb_build_object('elementId', v_target, 'membershipId', v_member, 'leftElementId', v_old);
END
$$;

CREATE FUNCTION duty_take_watch(p_org uuid, p_watch uuid, p_taker int, p_holder int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
BEGIN
 IF p_org IS NULL OR p_watch IS NULL OR p_taker IS NULL OR p_holder IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'duty_take_watch: an argument is missing';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_take_watch: p_now is the server clock';
 END IF;
 UPDATE public.duty_watches w
  SET holder_id = p_taker, claimed_at = v_now, reminded_at = NULL
  WHERE w.id = p_watch AND w.organization_id = p_org AND w.holder_id = p_holder AND w.ends_at > v_now
  AND w.claimed_at <= v_now - interval '15 minutes'
  AND NOT EXISTS (SELECT 1 FROM public.duty_shifts s
      WHERE s.organization_id = p_org AND s.user_id = p_holder AND s.ended_at IS NULL AND s.ends_at > v_now);
 IF FOUND THEN
  RETURN 'taken';
 END IF;
 IF EXISTS (SELECT 1 FROM public.duty_shifts s
    WHERE s.organization_id = p_org AND s.user_id = p_holder AND s.ended_at IS NULL AND s.ends_at > v_now)
  AND EXISTS (SELECT 1 FROM public.duty_watches w
     WHERE w.id = p_watch AND w.organization_id = p_org AND w.holder_id = p_holder AND w.ends_at > v_now) THEN
  RETURN 'on_duty';
 END IF;
 RETURN 'gone';
END
$$;

CREATE FUNCTION duty_task_element(p_org uuid, p_request text, p_element uuid, p_by int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS int[] LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_callsign text;
 v_live boolean;
 v_added integer[];
BEGIN
 IF p_org IS NULL OR p_request IS NULL OR p_element IS NULL OR p_by IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'duty_task_element: p_org, p_request, p_element and p_by are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'duty_task_element: p_now is the server clock';
 END IF;
 PERFORM 1 FROM public.service_requests r
  WHERE r.id = p_request AND r.organization_id = p_org
  FOR NO KEY UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_by AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 SELECT e.callsign, e.stood_down_at IS NULL INTO v_callsign, v_live
  FROM public.duty_elements e
  WHERE e.id = p_element AND e.organization_id = p_org
  FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF NOT v_live OR NOT EXISTS (SELECT 1 FROM public.duty_element_members m
         JOIN public.duty_shifts s ON s.id = m.shift_id AND s.organization_id = m.organization_id
         WHERE m.element_id = p_element AND m.left_at IS NULL AND s.ended_at IS NULL AND s.ends_at > v_now) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_LIVE';
 END IF;
 SELECT array_agg(s.user_id ORDER BY s.user_id) INTO v_added
  FROM public.duty_element_members m
  JOIN public.duty_shifts s ON s.id = m.shift_id AND s.organization_id = m.organization_id
  WHERE m.element_id = p_element AND m.left_at IS NULL AND s.ended_at IS NULL AND s.ends_at > v_now
  AND NOT EXISTS (SELECT 1 FROM public.request_responders r WHERE r.request_id = p_request AND r.user_id = s.user_id);
 INSERT INTO public.request_responders AS rr (request_id, user_id, element_id, crew_callsign)
 SELECT p_request, s.user_id, p_element, v_callsign
  FROM public.duty_element_members m
  JOIN public.duty_shifts s ON s.id = m.shift_id AND s.organization_id = m.organization_id
  WHERE m.element_id = p_element AND m.left_at IS NULL AND s.ended_at IS NULL AND s.ends_at > v_now
 ON CONFLICT (request_id, user_id) DO UPDATE
  SET element_id = coalesce(rr.element_id, EXCLUDED.element_id),
   crew_callsign = coalesce(rr.crew_callsign, EXCLUDED.crew_callsign);
 RETURN coalesce(v_added, '{}'::integer[]);
END
$$;

CREATE FUNCTION eam_reach_counts(p_org uuid, p_sender int, p_role_ids int[], p_cap int, p_on_net int[] DEFAULT NULL::int[], p_wing bool DEFAULT false) RETURNS TABLE(recipients int, over_cap int, push_people int, push_devices int, on_net int, no_push_no_net int) LANGUAGE sql STABLE SET search_path = '' AS $$
 WITH root AS (
  SELECT u.unit_id FROM public.users u WHERE u.id = p_sender AND u.organization_id = p_org AND u.deleted_at IS NULL
 ), eligible AS (
  SELECT e.member_id AS id
   FROM private.eam_eligible(p_org, p_sender, p_role_ids, CASE WHEN p_wing THEN (SELECT r.unit_id FROM root r) END) e
   WHERE NOT p_wing OR EXISTS (SELECT 1 FROM root r WHERE r.unit_id IS NOT NULL)
 ), capped AS (
  SELECT e.id FROM eligible e ORDER BY e.id LIMIT p_cap
 ), devices AS (
  SELECT s.user_id, count(*) AS n
   FROM public.push_subscriptions s
   WHERE s.user_id IN (SELECT c.id FROM capped c)
   GROUP BY s.user_id
 )
 SELECT (SELECT count(*) FROM capped)::integer,
   ((SELECT count(*) FROM eligible) - (SELECT count(*) FROM capped))::integer,
   (SELECT count(*) FROM devices)::integer,
   COALESCE((SELECT sum(d.n) FROM devices d), 0)::integer,
   (SELECT count(*) FROM capped c WHERE c.id = ANY (COALESCE(p_on_net, '{}'::integer[])))::integer,
   (SELECT count(*) FROM capped c
    WHERE NOT EXISTS (SELECT 1 FROM devices d WHERE d.user_id = c.id)
    AND NOT (c.id = ANY (COALESCE(p_on_net, '{}'::integer[]))))::integer
  WHERE p_org IS NOT NULL AND p_sender IS NOT NULL AND p_role_ids IS NOT NULL AND p_cap >= 1 AND p_wing IS NOT NULL
$$;

CREATE FUNCTION eam_send(p_org uuid, p_sender int, p_body text, p_request uuid, p_role_ids int[], p_cap int, p_merge_secs int, p_inflight_secs int, p_template text DEFAULT NULL, p_wing bool DEFAULT false, p_operation uuid DEFAULT NULL::uuid) RETURNS TABLE(line_id uuid, head_id uuid, merged bool, replayed bool, rev int, recipients int, over_cap int, recipient_ids int[], heads_last_hour int) LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_line uuid;
 v_head uuid;
 v_kind text;
 v_rev integer;
 v_by integer;
 v_recips integer;
 v_over integer;
 v_eligible integer;
 v_ids integer[] := '{}';
 v_hour integer;
 v_unit integer;
BEGIN
 IF p_org IS NULL OR p_sender IS NULL OR p_body IS NULL OR p_request IS NULL OR p_role_ids IS NULL
  OR p_cap IS NULL OR p_cap < 1 OR p_merge_secs IS NULL OR p_merge_secs < 0
  OR p_inflight_secs IS NULL OR p_inflight_secs < 0 OR p_wing IS NULL
  OR (p_wing AND p_operation IS NOT NULL) THEN
  RAISE EXCEPTION USING ERRCODE = 'EA001', MESSAGE = 'eam_send: an argument is missing or out of range';
 END IF;
 SELECT u.unit_id INTO v_unit FROM public.users u
  WHERE u.id = p_sender AND u.organization_id = p_org AND u.deleted_at IS NULL;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'EA002', MESSAGE = 'eam_send: the sender is not a member of this org';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eam:' || p_org::text, 0));
 SELECT l.id, COALESCE(l.head_id, l.id), l.kind, l.rev, l.sender_id
  INTO v_line, v_head, v_kind, v_rev, v_by
  FROM public.eam_messages l
  WHERE l.organization_id = p_org AND l.request_id = p_request;
 IF FOUND THEN
  IF v_kind = 'stand_down' OR v_by IS DISTINCT FROM p_sender THEN
   RAISE EXCEPTION USING ERRCODE = 'EA001', MESSAGE = 'eam_send: the request id belongs to another line';
  END IF;
  SELECT h.recipients, h.over_cap INTO v_recips, v_over
   FROM public.eam_messages h
   WHERE h.id = v_head AND h.organization_id = p_org;
  SELECT count(*)::integer INTO v_hour
   FROM public.eam_messages h
   WHERE h.organization_id = p_org AND h.head_id IS NULL AND h.created_at > now() - interval '1 hour';
  RETURN QUERY SELECT v_line, v_head, v_kind = 'update', true, v_rev, v_recips, v_over, '{}'::integer[], v_hour;
  RETURN;
 END IF;
 IF p_operation IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.operations o WHERE o.id = p_operation AND o.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'EA001', MESSAGE = 'eam_send: the operation is not this org''s';
 END IF;
 IF p_wing AND v_unit IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'EA004', MESSAGE = 'eam_send: the sender sits in no unit';
 END IF;
 IF NOT p_wing THEN
  v_unit := NULL;
 END IF;
 SELECT h.id, h.current_rev INTO v_head, v_rev
  FROM public.eam_messages h
  WHERE h.organization_id = p_org
  AND h.head_id IS NULL
  AND h.stood_down_at IS NULL
  AND h.reach = CASE WHEN p_wing THEN 'wing' ELSE 'org' END
  AND (NOT p_wing OR h.reach_unit_id = v_unit)
  AND h.operation_id IS NOT DISTINCT FROM p_operation
  AND h.created_at > now() - make_interval(secs => p_merge_secs)
  AND (h.fanned_out_at IS NOT NULL OR h.created_at > now() - make_interval(secs => p_inflight_secs))
  ORDER BY h.created_at DESC, h.id DESC
  LIMIT 1
  FOR UPDATE;
 IF FOUND THEN
  v_rev := v_rev + 1;
  INSERT INTO public.eam_messages (organization_id, head_id, kind, rev, sender_id, body, template_key, request_id)
  VALUES (p_org, v_head, 'update', v_rev, p_sender, p_body, p_template, p_request)
  RETURNING id INTO v_line;
  UPDATE public.eam_messages h
   SET current_rev = v_rev, last_line_at = now()
   WHERE h.id = v_head AND h.organization_id = p_org AND h.head_id IS NULL;
  UPDATE public.eam_recipients r
   SET acked_rev = v_rev
   WHERE r.eam_id = v_head AND r.organization_id = p_org AND r.user_id = p_sender
   AND (r.acked_rev IS NULL OR r.acked_rev < v_rev);
  SELECT h.recipients, h.over_cap INTO v_recips, v_over
   FROM public.eam_messages h
   WHERE h.id = v_head AND h.organization_id = p_org;
  SELECT count(*)::integer INTO v_hour
   FROM public.eam_messages h
   WHERE h.organization_id = p_org AND h.head_id IS NULL AND h.created_at > now() - interval '1 hour';
  RETURN QUERY SELECT v_line, v_head, true, false, v_rev, v_recips, v_over, '{}'::integer[], v_hour;
  RETURN;
 END IF;
 INSERT INTO public.eam_messages (organization_id, kind, rev, sender_id, body, template_key, request_id,
          current_rev, last_line_at, recipients, over_cap, reach, reach_unit_id, operation_id)
 VALUES (p_org, 'send', 1, p_sender, p_body, p_template, p_request, 1, now(), 0, 0, CASE WHEN p_wing THEN 'wing' ELSE 'org' END, v_unit, p_operation)
 RETURNING id INTO v_head;
 WITH eligible AS (
  SELECT e.member_id AS id FROM private.eam_eligible(p_org, p_sender, p_role_ids, v_unit) e
 ), written AS (
  INSERT INTO public.eam_recipients (eam_id, organization_id, user_id)
  SELECT v_head, p_org, e.id FROM eligible e ORDER BY e.id LIMIT p_cap
  RETURNING user_id
 )
 SELECT (SELECT count(*) FROM eligible)::integer,
   COALESCE((SELECT array_agg(w.user_id ORDER BY w.user_id) FROM written w), '{}'::integer[])
  INTO v_eligible, v_ids;
 v_recips := cardinality(v_ids);
 IF v_recips = 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'EA003', MESSAGE = 'eam_send: nobody but the sender receives emergency messages';
 END IF;
 v_over := v_eligible - v_recips;
 INSERT INTO public.eam_recipients (eam_id, organization_id, user_id, acked_rev)
 VALUES (v_head, p_org, p_sender, 1);
 UPDATE public.eam_messages h
  SET recipients = v_recips, over_cap = v_over
  WHERE h.id = v_head AND h.organization_id = p_org;
 SELECT count(*)::integer INTO v_hour
  FROM public.eam_messages h
  WHERE h.organization_id = p_org AND h.head_id IS NULL AND h.created_at > now() - interval '1 hour';
 RETURN QUERY SELECT v_head, v_head, false, false, 1, v_recips, v_over, v_ids, v_hour;
END
$$;

CREATE FUNCTION eam_stand_down(p_org uuid, p_head uuid, p_actor int, p_body text, p_request uuid, p_live_secs int) RETURNS TABLE(line_id uuid, rev int, replayed bool, recipient_ids int[]) LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_line uuid;
 v_rev integer;
 v_kind text;
 v_of uuid;
 v_by integer;
 v_ids integer[] := '{}';
BEGIN
 IF p_org IS NULL OR p_head IS NULL OR p_actor IS NULL OR p_body IS NULL OR p_request IS NULL
  OR p_live_secs IS NULL OR p_live_secs < 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'EA001', MESSAGE = 'eam_stand_down: an argument is missing or out of range';
 END IF;
 PERFORM 1 FROM public.users u
  WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'EA002', MESSAGE = 'eam_stand_down: the actor is not a member of this org';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eam:' || p_org::text, 0));
 SELECT l.id, l.rev, l.kind, l.head_id, l.sender_id INTO v_line, v_rev, v_kind, v_of, v_by
  FROM public.eam_messages l
  WHERE l.organization_id = p_org AND l.request_id = p_request;
 IF FOUND THEN
  IF v_kind <> 'stand_down' OR v_of IS DISTINCT FROM p_head OR v_by IS DISTINCT FROM p_actor THEN
   RAISE EXCEPTION USING ERRCODE = 'EA001', MESSAGE = 'eam_stand_down: the request id belongs to another line';
  END IF;
  RETURN QUERY SELECT v_line, v_rev, true, '{}'::integer[];
  RETURN;
 END IF;
 UPDATE public.eam_messages h
  SET stood_down_at = now(), stood_down_by = p_actor, current_rev = h.current_rev + 1, last_line_at = now()
  WHERE h.id = p_head
  AND h.organization_id = p_org
  AND h.head_id IS NULL
  AND h.stood_down_at IS NULL
  AND h.last_line_at > now() - make_interval(secs => p_live_secs)
 RETURNING h.current_rev INTO v_rev;
 IF NOT FOUND THEN
  RETURN;
 END IF;
 INSERT INTO public.eam_messages (organization_id, head_id, kind, rev, sender_id, body, request_id)
 VALUES (p_org, p_head, 'stand_down', v_rev, p_actor, p_body, p_request)
 RETURNING id INTO v_line;
 UPDATE public.eam_recipients r
  SET acked_rev = v_rev
  WHERE r.eam_id = p_head AND r.organization_id = p_org AND r.user_id = p_actor;
 SELECT COALESCE(array_agg(r.user_id ORDER BY r.user_id), '{}'::integer[]) INTO v_ids
  FROM public.eam_recipients r
  WHERE r.eam_id = p_head AND r.organization_id = p_org AND r.user_id <> p_actor;
 RETURN QUERY SELECT v_line, v_rev, false, v_ids;
END
$$;

CREATE FUNCTION finance_approve_entry(p_entry_id uuid, p_approver_id int) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_account_id bigint;
 v_balance bigint;
 v_amount bigint;
 v_type text;
 v_rows integer;
BEGIN
 SELECT e.account_id INTO v_account_id
  FROM public.treasury_ledger_entries e
  WHERE e.id = p_entry_id;
 IF v_account_id IS NULL THEN
  RETURN 0;
 END IF;
 SELECT a.balance_cached INTO v_balance
  FROM public.treasury_accounts a
  WHERE a.id = v_account_id
  FOR UPDATE;
 UPDATE public.treasury_ledger_entries
  SET status = 'confirmed',
   approved_by_user_id = p_approver_id,
   approved_at = now(),
   updated_at = now()
  WHERE id = p_entry_id AND status = 'pending'
  RETURNING amount, entry_type INTO v_amount, v_type;
 GET DIAGNOSTICS v_rows = ROW_COUNT;
 IF v_rows = 0 THEN
  RETURN 0;
 END IF;
 IF v_type IN ('withdrawal', 'payout') AND v_amount < 0 AND v_balance + v_amount < 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_below_zero';
 END IF;
 UPDATE public.treasury_accounts
  SET balance_cached = balance_cached + v_amount,
   updated_at = now()
  WHERE id = v_account_id;
 RETURN 1;
END
$$;

CREATE FUNCTION finance_archive_account(p_org uuid, p_account bigint) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_active boolean;
 v_balance bigint;
BEGIN
 IF p_org IS NULL OR p_account IS NULL THEN
  RETURN 'missing';
 END IF;
 SELECT a.is_active, a.balance_cached INTO v_active, v_balance
  FROM public.treasury_accounts a
  WHERE a.id = p_account AND a.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RETURN 'missing';
 END IF;
 IF v_active IS FALSE THEN
  RETURN 'archived';
 END IF;
 IF v_balance <> 0 THEN
  RETURN 'balance';
 END IF;
 IF EXISTS (
  SELECT 1 FROM public.treasury_ledger_entries e
   WHERE e.organization_id = p_org AND e.account_id = p_account AND e.status IN ('pending', 'receivable')
 ) THEN
  RETURN 'open';
 END IF;
 UPDATE public.treasury_accounts a
  SET is_active = false, updated_at = now()
  WHERE a.id = p_account AND a.organization_id = p_org;
 RETURN 'archived';
END
$$;

CREATE FUNCTION finance_clear_archived_balance(p_org uuid, p_actor int, p_account bigint, p_balance bigint, p_to bigint, p_reason text, p_counterparty text, p_request uuid) RETURNS TABLE(outcome text, entry_id uuid) LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_reason text;
 v_legs integer;
 v_same integer;
 v_active boolean;
 v_balance bigint;
 v_to_ok boolean;
 v_entry uuid;
BEGIN
 IF p_org IS NULL OR p_actor IS NULL OR p_account IS NULL OR p_balance IS NULL OR p_reason IS NULL
  OR (p_to IS NOT NULL AND p_request IS NULL) OR p_to = p_account THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid;
  RETURN;
 END IF;
 v_reason := btrim(p_reason, E' \t\r\n');
 IF char_length(v_reason) NOT BETWEEN 1 AND 500
  OR (p_counterparty IS NOT NULL AND char_length(p_counterparty) > 100) THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid;
  RETURN;
 END IF;
 PERFORM 1 FROM public.treasury_accounts a
  WHERE a.id = LEAST(p_account, COALESCE(p_to, p_account)) AND a.organization_id = p_org
  FOR UPDATE;
 PERFORM 1 FROM public.treasury_accounts a
  WHERE a.id = GREATEST(p_account, COALESCE(p_to, p_account)) AND a.organization_id = p_org
  FOR UPDATE;
 IF p_to IS NOT NULL THEN
  SELECT count(*),
    count(*) FILTER (WHERE e.entry_type = 'transfer'
         AND ((e.account_id = p_account AND e.amount = -p_balance)
         OR (e.account_id = p_to AND e.amount = p_balance)))
   INTO v_legs, v_same
   FROM public.treasury_ledger_entries e
   WHERE e.organization_id = p_org AND e.transfer_group_id = p_request;
  IF v_legs > 0 THEN
   RETURN QUERY SELECT (CASE WHEN v_legs = 2 AND v_same = 2 THEN 'moved' ELSE 'refused' END)::text, NULL::uuid;
   RETURN;
  END IF;
 END IF;
 SELECT a.is_active, a.balance_cached INTO v_active, v_balance
  FROM public.treasury_accounts a
  WHERE a.id = p_account AND a.organization_id = p_org;
 IF NOT FOUND THEN
  RETURN QUERY SELECT 'missing'::text, NULL::uuid;
  RETURN;
 END IF;
 IF v_active IS NOT FALSE THEN
  RETURN QUERY SELECT 'not_archived'::text, NULL::uuid;
  RETURN;
 END IF;
 IF v_balance <> p_balance OR v_balance = 0 OR (p_to IS NOT NULL AND v_balance < 0) THEN
  RETURN QUERY SELECT 'changed'::text, NULL::uuid;
  RETURN;
 END IF;
 IF EXISTS (
  SELECT 1 FROM public.treasury_ledger_entries e
   WHERE e.organization_id = p_org AND e.account_id = p_account AND e.status IN ('pending', 'receivable')
 ) THEN
  RETURN QUERY SELECT 'waiting'::text, NULL::uuid;
  RETURN;
 END IF;
 IF p_to IS NOT NULL THEN
  SELECT a.is_active INTO v_to_ok
   FROM public.treasury_accounts a
   WHERE a.id = p_to AND a.organization_id = p_org;
  IF v_to_ok IS NOT TRUE THEN
   RETURN QUERY SELECT 'refused'::text, NULL::uuid;
   RETURN;
  END IF;
 END IF;
 PERFORM 1 FROM public.users u
  WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
 IF NOT FOUND THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid;
  RETURN;
 END IF;
 BEGIN
  UPDATE public.treasury_accounts a SET is_active = true WHERE a.id = p_account AND a.organization_id = p_org;
  IF p_to IS NOT NULL THEN
   INSERT INTO public.treasury_ledger_entries
     (organization_id, account_id, entry_type, amount, status, category, notes,
     transfer_group_id, created_by_user_id, approved_by_user_id, approved_at)
   VALUES (p_org, p_account, 'transfer', -p_balance, 'confirmed', NULL, v_reason, p_request, p_actor, p_actor, v_now),
     (p_org, p_to, 'transfer', p_balance, 'confirmed', NULL, v_reason, p_request, p_actor, p_actor, v_now);
   UPDATE public.treasury_accounts a
    SET balance_cached = a.balance_cached + p_balance, updated_at = v_now
    WHERE a.id = p_to AND a.organization_id = p_org;
  ELSE
   INSERT INTO public.treasury_ledger_entries
     (organization_id, account_id, entry_type, amount, status, category, notes, counterparty_text,
     created_by_user_id, approved_by_user_id, approved_at)
   VALUES (p_org, p_account, 'adjustment', -p_balance, 'confirmed', 'correction', v_reason, p_counterparty,
     p_actor, p_actor, v_now)
   RETURNING id INTO v_entry;
  END IF;
  UPDATE public.treasury_accounts a
   SET balance_cached = 0, is_active = false, updated_at = v_now
   WHERE a.id = p_account AND a.organization_id = p_org;
 EXCEPTION
  WHEN unique_violation OR check_violation OR foreign_key_violation THEN
   RETURN QUERY SELECT 'refused'::text, NULL::uuid;
   RETURN;
 END;
 RETURN QUERY SELECT (CASE WHEN p_to IS NOT NULL THEN 'moved' ELSE 'written_off' END)::text, v_entry;
END
$$;

CREATE FUNCTION finance_commitments(p_org uuid) RETURNS TABLE(entry_type text, source text, source_id text, operation_uuid uuid, entries int, total bigint, oldest timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT e.entry_type,
   e.source,
   CASE WHEN e.entry_type = 'payout' AND e.source = 'operation' THEN e.source_id END AS source_id,
   CASE WHEN e.entry_type = 'payout' AND e.source = 'operation' THEN e.operation_uuid END AS operation_uuid,
   count(*)::integer AS entries,
   coalesce(sum(abs(e.amount)), 0)::bigint AS total,
   min(e.created_at) AS oldest
  FROM public.treasury_ledger_entries e
  WHERE e.organization_id = p_org
  AND e.status = 'pending'
  AND e.entry_type IN ('withdrawal', 'payout')
  GROUP BY 1, 2, 3, 4
  ORDER BY min(e.created_at), 1, 2, 3
$$;

CREATE FUNCTION finance_drift_check(p_org uuid, p_after bigint, p_limit int) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500);
 v_ids bigint[];
 v_out jsonb;
BEGIN
 IF p_org IS NULL THEN
  RETURN NULL;
 END IF;
 SELECT array_agg(p.id ORDER BY p.id) INTO v_ids
  FROM (SELECT a.id FROM public.treasury_accounts a
    WHERE a.organization_id = p_org AND (p_after IS NULL OR a.id > p_after)
    ORDER BY a.id
    LIMIT v_limit
    FOR NO KEY UPDATE) AS p;
 IF v_ids IS NULL THEN
  RETURN jsonb_build_object('last_id', NULL, 'checked', 0, 'faults', '[]'::jsonb, 'cleared', '[]'::jsonb);
 END IF;
 WITH s AS (
  SELECT a.id, a.balance_cached AS cached,
    COALESCE((SELECT sum(e.amount) FROM public.treasury_ledger_entries e
       WHERE e.account_id = a.id AND e.status IN ('confirmed', 'reversed')), 0)::bigint AS computed,
    a.drift_seen_at IS NOT NULL AS was_seen
   FROM public.treasury_accounts a
   WHERE a.organization_id = p_org AND a.id = ANY (v_ids)
 ), u AS (
  UPDATE public.treasury_accounts a
   SET drift_checked_at = v_now,
    drift_seen_at = CASE WHEN s.cached = s.computed THEN NULL WHEN s.was_seen THEN a.drift_seen_at ELSE v_now END,
    drift_cached = CASE WHEN s.cached = s.computed THEN NULL ELSE s.cached END,
    drift_computed = CASE WHEN s.cached = s.computed THEN NULL ELSE s.computed END
   FROM s
   WHERE a.id = s.id AND a.organization_id = p_org
  RETURNING a.id, s.cached, s.computed, s.was_seen
 )
 SELECT jsonb_build_object(
    'last_id', max(u.id),
    'checked', count(*),
    'faults', COALESCE(jsonb_agg(jsonb_build_object('account_id', u.id, 'cached', u.cached, 'computed', u.computed,
                'newly_seen', NOT u.was_seen) ORDER BY u.id)
         FILTER (WHERE u.cached <> u.computed), '[]'::jsonb),
    'cleared', COALESCE(jsonb_agg(u.id ORDER BY u.id) FILTER (WHERE u.cached = u.computed AND u.was_seen), '[]'::jsonb))
  INTO v_out
  FROM u;
 RETURN v_out;
END
$$;

CREATE FUNCTION finance_file_statement(p_org uuid, p_actor int, p_handle text, p_ledger_total bigint, p_typed bigint, p_reason text, p_notes text, p_account bigint, p_request uuid) RETURNS TABLE(outcome text, statement_id uuid, entry_id uuid) LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz;
 v_key text;
 v_prior record;
 v_accounts jsonb;
 v_ledger bigint;
 v_n integer;
 v_count integer;
 v_diff bigint;
 v_balance bigint;
 v_entry uuid;
 v_id uuid;
BEGIN
 IF p_org IS NULL OR p_actor IS NULL OR p_handle IS NULL OR p_ledger_total IS NULL OR p_typed IS NULL OR p_request IS NULL
  OR p_handle !~ '^[A-Za-z0-9_-]{1,60}$' OR p_typed < 0
  OR (p_reason IS NOT NULL AND p_reason NOT IN ('unrecorded_spend', 'deposit_never_arrived', 'game_reset', 'unknown'))
  OR (p_notes IS NOT NULL AND char_length(p_notes) NOT BETWEEN 1 AND 500) THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 v_key := lower(p_handle);
 PERFORM 1 FROM public.treasury_accounts a
  WHERE a.organization_id = p_org AND lower(a.game_handle) = v_key
  ORDER BY a.id
  FOR UPDATE;
 v_now := clock_timestamp();
 SELECT s.id, s.game_handle, s.ledger_total, s.typed_total, s.reason, s.difference, s.correction_entry_id
  INTO v_prior
  FROM public.treasury_statements s
  WHERE s.organization_id = p_org AND s.request_id = p_request;
 IF FOUND THEN
  IF lower(v_prior.game_handle) = v_key AND v_prior.ledger_total = p_ledger_total AND v_prior.typed_total = p_typed
   AND v_prior.reason IS NOT DISTINCT FROM p_reason THEN
   RETURN QUERY SELECT (CASE WHEN v_prior.difference = 0 THEN 'agreed' ELSE 'corrected' END)::text, v_prior.id, v_prior.correction_entry_id;
  ELSE
   RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
  END IF;
  RETURN;
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'balance', a.balance_cached) ORDER BY a.id), '[]'::jsonb),
   COALESCE(sum(a.balance_cached), 0)::bigint, count(*)::integer
  INTO v_accounts, v_ledger, v_n
  FROM public.treasury_accounts a
  WHERE a.organization_id = p_org AND lower(a.game_handle) = v_key AND (a.is_active OR a.balance_cached <> 0);
 IF v_n = 0 THEN
  RETURN QUERY SELECT 'missing'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 IF EXISTS (
  SELECT 1 FROM public.treasury_accounts a
   WHERE a.organization_id = p_org AND lower(a.game_handle) = v_key AND (a.is_active OR a.balance_cached <> 0)
   AND a.balance_cached <> COALESCE((SELECT sum(e.amount) FROM public.treasury_ledger_entries e
            WHERE e.account_id = a.id AND e.status IN ('confirmed', 'reversed')), 0)
 ) THEN
  RETURN QUERY SELECT 'drift'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 IF v_ledger <> p_ledger_total THEN
  RETURN QUERY SELECT 'changed'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 PERFORM 1 FROM public.users u
  WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
 IF NOT FOUND THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 SELECT count(*)::integer INTO v_count
  FROM public.treasury_ledger_entries e
  WHERE e.organization_id = p_org AND e.status IN ('confirmed', 'reversed')
  AND e.account_id IN (SELECT (x.e ->> 'id')::bigint FROM jsonb_array_elements(v_accounts) AS x(e));
 v_diff := p_typed - v_ledger;
 IF v_diff = 0 THEN
  IF p_reason IS NOT NULL THEN
   RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
   RETURN;
  END IF;
  BEGIN
   INSERT INTO public.treasury_statements
     (organization_id, request_id, game_handle, accounts, entry_count, ledger_total, typed_total, difference,
     filed_by, filed_at)
   VALUES (p_org, p_request, p_handle, v_accounts, v_count, v_ledger, p_typed, 0, p_actor, v_now)
   RETURNING id INTO v_id;
  EXCEPTION
   WHEN unique_violation OR check_violation OR foreign_key_violation THEN
    RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END;
  RETURN QUERY SELECT 'agreed'::text, v_id, NULL::uuid;
  RETURN;
 END IF;
 IF EXISTS (
  SELECT 1 FROM public.treasury_ledger_entries e
   WHERE e.organization_id = p_org AND e.status IN ('pending', 'receivable')
   AND e.account_id IN (SELECT a.id FROM public.treasury_accounts a
         WHERE a.organization_id = p_org AND lower(a.game_handle) = v_key)
 ) THEN
  RETURN QUERY SELECT 'waiting'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 IF p_reason IS NULL THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.treasury_accounts a
     WHERE a.organization_id = p_org AND lower(a.game_handle) = v_key AND a.is_active) THEN
  RETURN QUERY SELECT 'no_account'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 IF p_account IS NULL THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 SELECT a.balance_cached INTO v_balance
  FROM public.treasury_accounts a
  WHERE a.id = p_account AND a.organization_id = p_org AND lower(a.game_handle) = v_key AND a.is_active;
 IF NOT FOUND THEN
  RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 IF v_balance + v_diff < 0 THEN
  RETURN QUERY SELECT 'short'::text, NULL::uuid, NULL::uuid;
  RETURN;
 END IF;
 BEGIN
  INSERT INTO public.treasury_ledger_entries
    (organization_id, account_id, entry_type, amount, status, category, notes,
    created_by_user_id, approved_by_user_id, approved_at)
  VALUES (p_org, p_account, 'adjustment', v_diff, 'confirmed', 'correction', p_notes, p_actor, p_actor, v_now)
  RETURNING id INTO v_entry;
  UPDATE public.treasury_accounts a
   SET balance_cached = a.balance_cached + v_diff, updated_at = v_now
   WHERE a.id = p_account AND a.organization_id = p_org;
  INSERT INTO public.treasury_statements
    (organization_id, request_id, game_handle, accounts, entry_count, ledger_total, typed_total, difference,
    reason, correction_account_id, correction_entry_id, filed_by, filed_at)
  VALUES (p_org, p_request, p_handle, v_accounts, v_count, v_ledger, p_typed, v_diff,
    p_reason, p_account, v_entry, p_actor, v_now)
  RETURNING id INTO v_id;
 EXCEPTION
  WHEN unique_violation OR check_violation OR foreign_key_violation THEN
   RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::uuid;
   RETURN;
 END;
 RETURN QUERY SELECT 'corrected'::text, v_id, v_entry;
END
$$;

CREATE FUNCTION finance_ledger_search(p_org uuid, p_viewer int, p_scope text, p_ops uuid[], p_pattern text, p_members int[]) RETURNS SETOF treasury_ledger_entries LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT e.*
  FROM public.treasury_ledger_entries e
  WHERE p_org IS NOT NULL
  AND e.organization_id = p_org
  AND p_pattern IS NOT NULL AND p_pattern <> ''
  AND (e.memo ~* p_pattern
   OR e.notes ~* p_pattern
   OR e.counterparty_text ~* p_pattern
   OR e.counterparty_user_id = ANY (COALESCE(p_members, '{}'::integer[])))
  AND CASE p_scope
    WHEN 'desk' THEN true
    WHEN 'every' THEN e.operation_uuid IS NOT NULL
     OR (e.operation_uuid IS NULL AND (e.source IS NULL OR e.source <> 'operation' OR e.source_id IS NULL))
     OR e.counterparty_user_id = p_viewer
    WHEN 'some' THEN (e.operation_uuid IS NULL AND (e.source IS NULL OR e.source <> 'operation' OR e.source_id IS NULL))
     OR e.counterparty_user_id = p_viewer
     OR e.operation_uuid = ANY (COALESCE(p_ops, '{}'::uuid[]))
    ELSE false
   END
$$;

CREATE FUNCTION finance_overview_stats(p_org_id uuid) RETURNS TABLE(pending_deposits_count bigint, pending_deposits_amount numeric, pending_withdrawals_count bigint, pending_withdrawals_amount numeric, thirty_day_net numeric) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 RETURN QUERY
 SELECT p.dep_n, p.dep_sum, p.out_n, p.out_sum, b.net
  FROM (SELECT
    COUNT(*) FILTER (WHERE e.entry_type = 'deposit')::bigint AS dep_n,
    COALESCE(SUM(ABS(e.amount)) FILTER (WHERE e.entry_type = 'deposit'), 0) AS dep_sum,
    COUNT(*) FILTER (WHERE e.entry_type IN ('withdrawal', 'payout'))::bigint AS out_n,
    COALESCE(SUM(ABS(e.amount)) FILTER (WHERE e.entry_type IN ('withdrawal', 'payout')), 0) AS out_sum
    FROM public.treasury_ledger_entries e
    WHERE e.organization_id = p_org_id AND e.status = 'pending') p,
   (SELECT COALESCE(SUM(e.amount), 0) AS net
    FROM public.treasury_ledger_entries e
    WHERE e.organization_id = p_org_id AND e.status IN ('confirmed', 'reversed')
    AND e.approved_at >= now() - interval '30 days') b;
END
$$;

CREATE FUNCTION finance_recompute_balance(p_org uuid, p_account bigint, p_cached bigint, p_computed bigint) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_cached bigint;
 v_computed bigint;
BEGIN
 IF p_org IS NULL OR p_account IS NULL OR p_cached IS NULL OR p_computed IS NULL THEN
  RETURN 'refused';
 END IF;
 PERFORM 1 FROM public.treasury_accounts a WHERE a.id = p_account AND a.organization_id = p_org FOR UPDATE;
 IF NOT FOUND THEN
  RETURN 'missing';
 END IF;
 SELECT a.balance_cached,
   COALESCE((SELECT sum(e.amount) FROM public.treasury_ledger_entries e
      WHERE e.account_id = a.id AND e.status IN ('confirmed', 'reversed')), 0)::bigint
  INTO v_cached, v_computed
  FROM public.treasury_accounts a
  WHERE a.id = p_account AND a.organization_id = p_org;
 IF v_cached <> p_cached OR v_computed <> p_computed THEN
  RETURN 'changed';
 END IF;
 IF v_cached = v_computed THEN
  UPDATE public.treasury_accounts a
   SET drift_seen_at = NULL, drift_cached = NULL, drift_computed = NULL
   WHERE a.id = p_account AND a.organization_id = p_org AND a.drift_seen_at IS NOT NULL;
  RETURN 'agrees';
 END IF;
 UPDATE public.treasury_accounts a
  SET balance_cached = v_computed,
   drift_checked_at = now(), drift_seen_at = NULL, drift_cached = NULL, drift_computed = NULL
  WHERE a.id = p_account AND a.organization_id = p_org;
 RETURN 'recomputed';
END
$$;

CREATE FUNCTION finance_reconcile_balances(p_org uuid) RETURNS TABLE(account_id bigint, cached bigint, computed bigint, delta bigint) LANGUAGE sql SET search_path = '' AS $$
 SELECT
  a.id,
  a.balance_cached,
  COALESCE(SUM(e.amount) FILTER (WHERE e.status IN ('confirmed', 'reversed')), 0)::bigint,
  (a.balance_cached - COALESCE(SUM(e.amount) FILTER (WHERE e.status IN ('confirmed', 'reversed')), 0))::bigint
 FROM public.treasury_accounts a
 LEFT JOIN public.treasury_ledger_entries e ON e.account_id = a.id
 WHERE a.organization_id = p_org
 GROUP BY a.id, a.balance_cached
 HAVING a.balance_cached <> COALESCE(SUM(e.amount) FILTER (WHERE e.status IN ('confirmed', 'reversed')), 0);
$$;

CREATE FUNCTION finance_reject_entry(p_entry_id uuid, p_approver_id int, p_reason text) RETURNS int LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
 v_rows integer;
BEGIN
 UPDATE public.treasury_ledger_entries
  SET status = 'rejected',
   approved_by_user_id = p_approver_id,
   approved_at = now(),
   notes = COALESCE(notes, '') ||
         CASE WHEN p_reason IS NOT NULL AND p_reason <> ''
          THEN E'\n[rejected] ' || p_reason
          ELSE '' END,
   updated_at = now()
  WHERE id = p_entry_id AND status = 'pending';
 GET DIAGNOSTICS v_rows = ROW_COUNT;
 RETURN v_rows;
END;
$$;

CREATE FUNCTION finance_reverse_entry(p_entry_id uuid, p_actor_id int, p_reason text) RETURNS uuid LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
 v_orig public.treasury_ledger_entries;
 v_new_id uuid;
 v_rows integer;
BEGIN
 SELECT * INTO v_orig
 FROM public.treasury_ledger_entries
 WHERE id = p_entry_id;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'Entry % not found', p_entry_id;
 END IF;
 IF v_orig.status <> 'confirmed' THEN
  RAISE EXCEPTION 'Only confirmed entries may be reversed (status=%)', v_orig.status;
 END IF;
 PERFORM 1 FROM public.treasury_accounts WHERE id = v_orig.account_id FOR UPDATE;
 UPDATE public.treasury_ledger_entries
  SET status = 'reversed',
   updated_at = now()
  WHERE id = p_entry_id AND status = 'confirmed';
 GET DIAGNOSTICS v_rows = ROW_COUNT;
 IF v_rows = 0 THEN
  RAISE EXCEPTION 'Entry % was no longer in confirmed state', p_entry_id;
 END IF;
 INSERT INTO public.treasury_ledger_entries (
  organization_id, account_id, entry_type, amount, status,
  memo, counterparty_user_id, counterparty_text,
  operation_id, related_inventory_id, related_entry_id,
  created_by_user_id, approved_by_user_id, approved_at, notes
 ) VALUES (
  v_orig.organization_id,
  v_orig.account_id,
  'adjustment',
  -v_orig.amount,
  'confirmed',
  v_orig.memo,
  v_orig.counterparty_user_id,
  v_orig.counterparty_text,
  v_orig.operation_id,
  v_orig.related_inventory_id,
  p_entry_id,
  p_actor_id,
  p_actor_id,
  now(),
  CASE WHEN p_reason IS NOT NULL AND p_reason <> ''
    THEN '[reversal] ' || p_reason
    ELSE '[reversal]' END
 )
 RETURNING id INTO v_new_id;
 UPDATE public.treasury_accounts
  SET balance_cached = balance_cached - v_orig.amount,
   updated_at = now()
  WHERE id = v_orig.account_id;
 RETURN v_new_id;
END;
$$;

CREATE FUNCTION finance_rollup(p_org uuid, p_since timestamptz, p_bucket text) RETURNS TABLE(bucket date, category text, money_in bigint, money_out bigint, entries int) LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT CASE p_bucket
    WHEN 'week'  THEN date_trunc('week', e.approved_at AT TIME ZONE 'UTC')::date
    WHEN 'month' THEN date_trunc('month', e.approved_at AT TIME ZONE 'UTC')::date
    ELSE (greatest(p_since, now() - interval '400 days') AT TIME ZONE 'UTC')::date
   END AS bucket,
   e.category,
   coalesce(sum(e.amount) FILTER (WHERE e.amount > 0), 0)::bigint AS money_in,
   coalesce(sum(-e.amount) FILTER (WHERE e.amount < 0), 0)::bigint AS money_out,
   count(*)::integer AS entries
  FROM public.treasury_ledger_entries e
  WHERE e.organization_id = p_org
  AND p_bucket IN ('none', 'week', 'month')
  AND e.status IN ('confirmed', 'reversed')
  AND e.entry_type <> 'transfer'
  AND e.approved_at >= greatest(p_since, now() - interval '400 days')
  GROUP BY 1, 2
  ORDER BY 1, 2
$$;

CREATE FUNCTION finance_settle_operation(p_org uuid, p_operation uuid, p_actor int, p_account bigint, p_expect jsonb, p_costs jsonb, p_payouts jsonb) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_group uuid := gen_random_uuid();
 v_uec bigint;
 v_costs bigint;
 v_mode text;
 v_start timestamptz;
 v_end timestamptz;
 v_ready timestamptz;
 v_members jsonb;
 v_n integer;
 v_sum numeric;
 v_basis jsonb := NULLIF(p_expect -> 'basis', 'null'::jsonb);
 v_closed jsonb;
 v_pct integer;
 v_per bigint;
BEGIN
 IF p_org IS NULL OR p_operation IS NULL OR p_actor IS NULL OR p_account IS NULL
  OR p_expect IS NULL OR p_costs IS NULL OR p_payouts IS NULL THEN
  RETURN NULL;
 END IF;
 IF jsonb_typeof(p_expect) IS DISTINCT FROM 'object'
  OR jsonb_typeof(p_costs) IS DISTINCT FROM 'array'
  OR jsonb_typeof(p_payouts) IS DISTINCT FROM 'array'
  OR jsonb_typeof(p_expect -> 'uec') IS DISTINCT FROM 'number'
  OR jsonb_typeof(p_expect -> 'costs') IS DISTINCT FROM 'number'
  OR jsonb_typeof(p_expect -> 'mode') IS DISTINCT FROM 'string'
  OR COALESCE(jsonb_typeof(p_expect -> 'start'), '') NOT IN ('string', 'null')
  OR COALESCE(jsonb_typeof(p_expect -> 'end'), '') NOT IN ('string', 'null')
  OR jsonb_typeof(p_expect -> 'ready_at') IS DISTINCT FROM 'string'
  OR jsonb_typeof(p_expect -> 'members') IS DISTINCT FROM 'array' THEN
  RETURN NULL;
 END IF;
 IF EXISTS (
  SELECT 1 FROM jsonb_array_elements(p_expect -> 'members') AS m(e)
   WHERE jsonb_typeof(m.e) IS DISTINCT FROM 'object'
   OR jsonb_typeof(m.e -> 'user_id') IS DISTINCT FROM 'number'
   OR COALESCE(jsonb_typeof(m.e -> 'share'), '') NOT IN ('number', 'null')
   OR jsonb_typeof(m.e -> 'joined_at') IS DISTINCT FROM 'string'
 ) OR EXISTS (
  SELECT 1 FROM jsonb_array_elements(p_costs) AS c(e)
   WHERE jsonb_typeof(c.e) IS DISTINCT FROM 'object'
   OR COALESCE(jsonb_typeof(c.e -> 'category'), '') NOT IN ('string', 'null')
   OR jsonb_typeof(c.e -> 'amount') IS DISTINCT FROM 'number'
 ) OR EXISTS (
  SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e)
   WHERE jsonb_typeof(x.e) IS DISTINCT FROM 'object'
   OR jsonb_typeof(x.e -> 'user_id') IS DISTINCT FROM 'number'
   OR jsonb_typeof(x.e -> 'amount') IS DISTINCT FROM 'number'
 ) THEN
  RETURN NULL;
 END IF;
 BEGIN
  v_uec := (p_expect ->> 'uec')::bigint;
  v_costs := (p_expect ->> 'costs')::bigint;
  v_mode := p_expect ->> 'mode';
  v_start := (p_expect ->> 'start')::timestamptz;
  v_end := (p_expect ->> 'end')::timestamptz;
  v_ready := (p_expect ->> 'ready_at')::timestamptz;
  v_members := p_expect -> 'members';
  IF v_uec < 0 THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'a negative take is not settled';
  END IF;
  UPDATE public.operations o
   SET settled_at = v_now,
    settled_by = p_actor,
    split_basis = v_basis,
    updated_at = v_now
   WHERE o.id = p_operation
   AND o.organization_id = p_org
   AND o.status = 'Concluded'
   AND o.settle_ready_at IS NOT NULL
   AND o.settled_at IS NULL
   AND COALESCE(o.tracks_uec, false)
   AND COALESCE(o.total_uec, 0) = v_uec
   AND COALESCE(o.total_costs, 0) = v_costs
   AND o.payout_mode IS NOT DISTINCT FROM v_mode
   AND o.active_start_time IS NOT DISTINCT FROM v_start
   AND o.active_end_time IS NOT DISTINCT FROM v_end
   AND o.settle_ready_at = v_ready;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the operation is not ready to settle as previewed';
  END IF;
  PERFORM 1 FROM public.users u
   WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the settler is not a member';
  END IF;
  PERFORM 1 FROM public.operation_participants p
   WHERE p.operation_id = p_operation
   ORDER BY p.user_id
   FOR UPDATE;
  SELECT count(*) INTO v_n FROM public.operation_participants p WHERE p.operation_id = p_operation;
  IF v_n <> jsonb_array_length(v_members)
   OR (SELECT count(DISTINCT (m.e ->> 'user_id')::integer) FROM jsonb_array_elements(v_members) AS m(e)) <> v_n
   OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_members) AS m(e)
    WHERE NOT EXISTS (
     SELECT 1 FROM public.operation_participants p
      WHERE p.operation_id = p_operation
      AND p.user_id = (m.e ->> 'user_id')::integer
      AND p.payout_share_percent IS NOT DISTINCT FROM (m.e ->> 'share')::numeric
      AND p.joined_at = (m.e ->> 'joined_at')::timestamptz
    )
   ) THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the roster changed since the preview';
  END IF;
  PERFORM 1 FROM public.treasury_accounts a
   WHERE a.id = p_account AND a.organization_id = p_org AND a.is_active
   FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the account is not an active account of this org';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_costs) AS c(e)
    WHERE ((c.e ->> 'category') IS NOT NULL AND (c.e ->> 'category') NOT IN ('kit_supply', 'repairs', 'payout'))
     OR (c.e ->> 'amount')::bigint <= 0
   )
   OR (SELECT count(DISTINCT COALESCE(c.e ->> 'category', '')) FROM jsonb_array_elements(p_costs) AS c(e)) <> jsonb_array_length(p_costs) THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'a cost line is out of shape';
  END IF;
  SELECT COALESCE(sum((c.e ->> 'amount')::bigint), 0) INTO v_sum FROM jsonb_array_elements(p_costs) AS c(e);
  IF v_sum <> v_costs THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the cost lines do not add up to the costs';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e) WHERE (x.e ->> 'amount')::bigint <= 0)
   OR (SELECT count(DISTINCT (x.e ->> 'user_id')::integer) FROM jsonb_array_elements(p_payouts) AS x(e)) <> jsonb_array_length(p_payouts)
   OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e)
    WHERE NOT EXISTS (
     SELECT 1 FROM public.operation_participants p
      WHERE p.operation_id = p_operation AND p.user_id = (x.e ->> 'user_id')::integer
    )
   ) THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'a payout line is out of shape';
  END IF;
  SELECT COALESCE(sum((x.e ->> 'amount')::bigint), 0) INTO v_sum FROM jsonb_array_elements(p_payouts) AS x(e);
  IF v_sum > GREATEST(v_uec - v_costs, 0) THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the payouts are more than the take less the costs';
  END IF;
  IF v_basis IS NULL THEN
   IF v_mode = 'role' THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'a role-weight split needs its basis';
   END IF;
  ELSE
   IF jsonb_typeof(v_basis) IS DISTINCT FROM 'object'
    OR jsonb_typeof(v_basis -> 'percent') IS DISTINCT FROM 'number'
    OR jsonb_typeof(v_basis -> 'per_hull') IS DISTINCT FROM 'number'
    OR jsonb_typeof(v_basis -> 'weights') IS DISTINCT FROM 'array'
    OR jsonb_typeof(v_basis -> 'hulls') IS DISTINCT FROM 'array'
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_basis -> 'weights') AS w(e)
       WHERE jsonb_typeof(w.e) IS DISTINCT FROM 'object'
        OR jsonb_typeof(w.e -> 'user_id') IS DISTINCT FROM 'number'
        OR jsonb_typeof(w.e -> 'tenths') IS DISTINCT FROM 'number'
        OR COALESCE(jsonb_typeof(w.e -> 'role'), '') NOT IN ('string', 'null'))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e)
       WHERE jsonb_typeof(h.e) IS DISTINCT FROM 'object'
        OR jsonb_typeof(h.e -> 'user_id') IS DISTINCT FROM 'number'
        OR jsonb_typeof(h.e -> 'count') IS DISTINCT FROM 'number') THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the basis is out of shape';
   END IF;
   v_pct := (v_basis ->> 'percent')::integer;
   v_per := (v_basis ->> 'per_hull')::bigint;
   IF v_basis IS DISTINCT FROM jsonb_build_object(
     'v', 1, 'mode', v_mode, 'percent', v_pct, 'per_hull', v_per,
     'weights', COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id', (w.e ->> 'user_id')::integer,
                   'tenths', (w.e ->> 'tenths')::integer,
                   'role', w.e -> 'role') ORDER BY w.i)
           FROM jsonb_array_elements(v_basis -> 'weights') WITH ORDINALITY AS w(e, i)), '[]'::jsonb),
     'hulls', COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id', (h.e ->> 'user_id')::integer,
                   'count', (h.e ->> 'count')::integer) ORDER BY h.i)
          FROM jsonb_array_elements(v_basis -> 'hulls') WITH ORDINALITY AS h(e, i)), '[]'::jsonb))
    OR v_pct NOT BETWEEN 0 AND 20
    OR v_per < 0
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_basis -> 'weights') AS w(e)
       WHERE (w.e ->> 'tenths')::integer NOT BETWEEN 1 AND 50
        OR char_length(w.e ->> 'role') NOT BETWEEN 1 AND 40)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e)
       WHERE (h.e ->> 'count')::integer NOT BETWEEN 1 AND 20) THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the basis is out of shape';
   END IF;
   IF (SELECT count(DISTINCT (w.e ->> 'user_id')::integer) FROM jsonb_array_elements(v_basis -> 'weights') AS w(e)) <> jsonb_array_length(v_basis -> 'weights')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_basis -> 'weights') AS w(e)
       WHERE NOT EXISTS (SELECT 1 FROM public.operation_participants p
            WHERE p.operation_id = p_operation AND p.user_id = (w.e ->> 'user_id')::integer))
    OR (SELECT count(DISTINCT (h.e ->> 'user_id')::integer) FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e)) <> jsonb_array_length(v_basis -> 'hulls')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e)
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e)
            WHERE (x.e ->> 'user_id')::integer = (h.e ->> 'user_id')::integer)) THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the basis names someone the split does not pay';
   END IF;
   IF (v_mode = 'role') <> (jsonb_array_length(v_basis -> 'weights') > 0) THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'weights belong to a role-weight split, and it needs them';
   END IF;
   IF (v_mode = 'custom' AND v_pct > 0)
    OR (v_pct = 0 AND (v_per <> 0 OR jsonb_array_length(v_basis -> 'hulls') > 0)) THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the allowance is off, or Custom takes none';
   END IF;
   SELECT o.closed_hulls INTO v_closed FROM public.operations o WHERE o.id = p_operation;
   IF v_pct > 0 AND (
     EXISTS (SELECT (h.e ->> 'user_id')::integer, (h.e ->> 'count')::integer
        FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e)
       EXCEPT
       SELECT (c.e ->> 'owner_id')::integer, count(*)::integer
        FROM jsonb_array_elements(COALESCE(v_closed, '[]'::jsonb)) AS c(e)
       WHERE jsonb_typeof(c.e -> 'owner_id') = 'number'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e)
           WHERE (x.e ->> 'user_id')::integer = (c.e ->> 'owner_id')::integer)
       GROUP BY 1)
     OR EXISTS (SELECT (c.e ->> 'owner_id')::integer, count(*)::integer
        FROM jsonb_array_elements(COALESCE(v_closed, '[]'::jsonb)) AS c(e)
        WHERE jsonb_typeof(c.e -> 'owner_id') = 'number'
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e)
            WHERE (x.e ->> 'user_id')::integer = (c.e ->> 'owner_id')::integer)
        GROUP BY 1
        EXCEPT
        SELECT (h.e ->> 'user_id')::integer, (h.e ->> 'count')::integer
        FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e))) THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the hull counts are not the hulls recorded at close';
   END IF;
   IF v_per IS DISTINCT FROM (CASE WHEN jsonb_array_length(v_basis -> 'hulls') = 0 THEN 0
     ELSE LEAST((GREATEST(v_uec - v_costs, 0) * v_pct) / 100,
        (GREATEST(v_uec - v_costs, 0) / 2)
        / (SELECT sum((h.e ->> 'count')::integer) FROM jsonb_array_elements(v_basis -> 'hulls') AS h(e))) END) THEN
    RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the allowance is not its percent per hull, cut to half the pool';
   END IF;
  END IF;
  IF v_uec = 0 AND jsonb_array_length(p_costs) = 0 AND jsonb_array_length(p_payouts) = 0 THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'nothing to settle';
  END IF;
  IF v_uec > 0 THEN
   INSERT INTO public.treasury_ledger_entries
     (organization_id, account_id, entry_type, amount, status, memo, category, source, source_id,
     operation_uuid, transfer_group_id, created_by_user_id, approved_by_user_id, approved_at)
   VALUES (p_org, p_account, 'deposit', v_uec, 'confirmed', NULL, 'op_earnings', 'operation', p_operation::text,
     p_operation, v_group, p_actor, p_actor, v_now);
  END IF;
  INSERT INTO public.treasury_ledger_entries
    (organization_id, account_id, entry_type, amount, status, memo, category, source, source_id,
    operation_uuid, transfer_group_id, created_by_user_id, approved_by_user_id, approved_at)
  SELECT p_org, p_account, 'withdrawal', -((c.e ->> 'amount')::bigint), 'confirmed', NULL, c.e ->> 'category',
    'operation', p_operation::text, p_operation, v_group, p_actor, p_actor, v_now
   FROM jsonb_array_elements(p_costs) WITH ORDINALITY AS c(e, i)
   ORDER BY c.i;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_payouts) AS x(e)
      JOIN public.users u ON u.id = (x.e ->> 'user_id')::integer
     WHERE u.organization_id <> p_org AND nullif(btrim(x.e ->> 'guest_label'), '') IS NULL) THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'a non-member payee has no label';
  END IF;
  INSERT INTO public.treasury_ledger_entries
    (organization_id, account_id, entry_type, amount, status, memo, category, source, source_id,
    operation_uuid, transfer_group_id, counterparty_user_id, counterparty_text, created_by_user_id)
  SELECT p_org, p_account, 'payout', -((x.e ->> 'amount')::bigint), 'pending', NULL, 'payout',
    'operation', p_operation::text, p_operation, v_group,
    CASE WHEN u.organization_id = p_org THEN u.id END,
    CASE WHEN u.organization_id = p_org THEN NULL ELSE left(x.e ->> 'guest_label', 80) END,
    p_actor
   FROM jsonb_array_elements(p_payouts) WITH ORDINALITY AS x(e, i)
   JOIN public.users u ON u.id = (x.e ->> 'user_id')::integer
   ORDER BY x.i;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> jsonb_array_length(p_payouts) THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'a payee has no member row';
  END IF;
  UPDATE public.treasury_accounts a
   SET balance_cached = a.balance_cached + (v_uec - v_costs),
    updated_at = v_now
   WHERE a.id = p_account AND a.organization_id = p_org;
  INSERT INTO public.operation_log_entries (operation_id, entry_type, log_entry, author_id, created_at)
  VALUES (p_operation, 'SETTLEMENT', 'Settled to the treasury', p_actor, v_now);
 EXCEPTION
  WHEN SQLSTATE 'FN001' OR unique_violation OR check_violation OR foreign_key_violation
    OR invalid_text_representation OR numeric_value_out_of_range
    OR invalid_datetime_format OR datetime_field_overflow THEN
   RETURN NULL;
 END;
 RETURN v_group;
END
$$;

CREATE FUNCTION finance_statement_heads(p_org uuid, p_handles text[]) RETURNS TABLE(handle_key text, id uuid, filed_at timestamptz, difference bigint, closed_at timestamptz) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 IF p_org IS NULL OR p_handles IS NULL OR cardinality(p_handles) > 500 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'finance_statement_heads takes an org and at most 500 alts';
 END IF;
 RETURN QUERY
  SELECT DISTINCT ON (lower(s.game_handle)) lower(s.game_handle), s.id, s.filed_at, s.difference, s.closed_at
   FROM public.treasury_statements s
   WHERE s.organization_id = p_org
   AND lower(s.game_handle) = ANY (SELECT lower(h) FROM unnest(p_handles) AS h)
   ORDER BY lower(s.game_handle), s.filed_at DESC, s.id DESC;
END
$$;

CREATE FUNCTION finance_transfer(p_org uuid, p_actor int, p_from bigint, p_to bigint, p_amount bigint, p_reason text, p_request uuid) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_reason text;
 v_legs integer;
 v_same integer;
 v_active integer;
 v_held bigint;
BEGIN
 IF p_org IS NULL OR p_actor IS NULL OR p_from IS NULL OR p_to IS NULL
  OR p_amount IS NULL OR p_reason IS NULL OR p_request IS NULL THEN
  RETURN NULL;
 END IF;
 IF p_from = p_to OR p_amount <= 0 THEN
  RETURN NULL;
 END IF;
 v_reason := btrim(p_reason, E' \t\r\n');
 IF char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
  RETURN NULL;
 END IF;
 BEGIN
  PERFORM 1 FROM public.treasury_accounts a
   WHERE a.id = LEAST(p_from, p_to) AND a.organization_id = p_org
   FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'an account is not an account of this org';
  END IF;
  PERFORM 1 FROM public.treasury_accounts a
   WHERE a.id = GREATEST(p_from, p_to) AND a.organization_id = p_org
   FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'an account is not an account of this org';
  END IF;
  SELECT count(*),
    count(*) FILTER (WHERE e.entry_type = 'transfer'
         AND ((e.account_id = p_from AND e.amount = -p_amount)
         OR (e.account_id = p_to AND e.amount = p_amount)))
   INTO v_legs, v_same
   FROM public.treasury_ledger_entries e
   WHERE e.organization_id = p_org AND e.transfer_group_id = p_request;
  IF v_legs > 0 THEN
   IF v_legs = 2 AND v_same = 2 THEN
    RETURN p_request;
   END IF;
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the request id belongs to other entries';
  END IF;
  SELECT count(*) INTO v_active
   FROM public.treasury_accounts a
   WHERE a.id IN (p_from, p_to) AND a.organization_id = p_org AND a.is_active;
  IF v_active <> 2 THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'an account is not an active account of this org';
  END IF;
  PERFORM 1 FROM public.users u
   WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the actor is not a member';
  END IF;
  SELECT a.balance_cached INTO v_held
   FROM public.treasury_accounts a
   WHERE a.id = p_from AND a.organization_id = p_org;
  IF v_held < p_amount THEN
   RAISE EXCEPTION USING ERRCODE = 'FN001', MESSAGE = 'the account does not hold the amount';
  END IF;
  INSERT INTO public.treasury_ledger_entries
    (organization_id, account_id, entry_type, amount, status, category, notes,
    transfer_group_id, created_by_user_id, approved_by_user_id, approved_at)
  VALUES (p_org, p_from, 'transfer', -p_amount, 'confirmed', NULL, v_reason, p_request, p_actor, p_actor, v_now),
    (p_org, p_to, 'transfer', p_amount, 'confirmed', NULL, v_reason, p_request, p_actor, p_actor, v_now);
  UPDATE public.treasury_accounts a
   SET balance_cached = a.balance_cached - p_amount, updated_at = v_now
   WHERE a.id = p_from AND a.organization_id = p_org;
  UPDATE public.treasury_accounts a
   SET balance_cached = a.balance_cached + p_amount, updated_at = v_now
   WHERE a.id = p_to AND a.organization_id = p_org;
 EXCEPTION
  WHEN SQLSTATE 'FN001' OR unique_violation OR check_violation OR foreign_key_violation
    OR invalid_text_representation OR numeric_value_out_of_range THEN
   RETURN NULL;
 END;
 RETURN p_request;
END
$$;

CREATE FUNCTION fleet_end_loan(p_org uuid, p_loan uuid, p_outcome text, p_actor int) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_ship integer;
 v_archived boolean;
 v_status text;
 v_condition text;
 v_stored boolean;
 v_back text;
 v_returned timestamptz;
 v_found boolean;
BEGIN
 IF p_org IS NULL OR p_loan IS NULL OR p_outcome IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'fleet_end_loan: p_org, p_loan and p_outcome are required';
 END IF;
 IF p_outcome NOT IN ('as_left', 'needs_work', 'did_not', 'retired') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'not_a_return_outcome';
 END IF;
 IF p_actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_in_org';
 END IF;
 SELECT l.user_ship_id INTO v_ship FROM public.fleet_loans l WHERE l.organization_id = p_org AND l.id = p_loan;
 IF v_ship IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_not_found';
 END IF;
 SELECT s.archived_at IS NOT NULL OR s.status = 'Sold', s.status::text, s.condition, s.in_storage
  INTO v_archived, v_status, v_condition, v_stored
  FROM public.user_ships s WHERE s.organization_id = p_org AND s.id = v_ship FOR UPDATE;
 SELECT l.returned_at, true INTO v_returned, v_found
  FROM public.fleet_loans l WHERE l.organization_id = p_org AND l.id = p_loan FOR UPDATE;
 IF v_returned IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_closed';
 END IF;
 v_stored := v_stored OR (v_condition IS NULL AND v_status = 'Stored');
 v_condition := CASE WHEN v_condition IN ('flyable', 'needs_work', 'in_repair', 'destroyed') THEN v_condition
      WHEN v_status = 'Damaged' THEN 'needs_work' ELSE 'flyable' END;
 v_back := CASE p_outcome WHEN 'as_left' THEN v_condition WHEN 'needs_work' THEN 'needs_work' WHEN 'did_not' THEN 'destroyed' END;
 UPDATE public.fleet_loans l
  SET returned_at = v_now, returned_by = p_actor, return_outcome = p_outcome, condition_back = v_back
  WHERE l.organization_id = p_org AND l.id = p_loan;
 UPDATE public.fleet_bookings b
  SET state = CASE WHEN p_outcome = 'retired' THEN 'cancelled' ELSE 'released' END,
   ended_at = v_now, ended_by = p_actor,
   ended_reason = CASE WHEN p_outcome = 'retired' THEN 'hull_retired' ELSE 'released' END
  WHERE b.organization_id = p_org AND b.holder_kind = 'loan' AND b.holder_id = p_loan::text AND b.state = 'held';
 UPDATE public.user_ships s
  SET lent_out = false, in_storage = v_stored, condition = coalesce(v_back, v_condition),
   status = public.fleet_status_of(v_archived, false, coalesce(v_back, v_condition), v_stored)
  WHERE s.organization_id = p_org AND s.id = v_ship;
 INSERT INTO public.fleet_hull_events (organization_id, user_ship_id, kind, from_label, to_label, actor_id)
 VALUES (p_org, v_ship, 'loan', 'Lent',
   CASE p_outcome WHEN 'as_left' THEN 'Returned' WHEN 'needs_work' THEN 'Returned · needs work'
       WHEN 'did_not' THEN 'Not returned' ELSE 'Retired' END,
   p_actor);
END
$$;

CREATE FUNCTION fleet_extend_loan(p_org uuid, p_loan uuid, p_due_at timestamptz, p_borrower int, p_actor int) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_ship integer;
 v_archived timestamptz;
 v_status text;
 v_source text;
 v_borrower integer;
 v_partner uuid;
 v_due timestamptz;
 v_count smallint;
 v_returned timestamptz;
BEGIN
 IF p_org IS NULL OR p_loan IS NULL OR p_due_at IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'fleet_extend_loan: p_org, p_loan and p_due_at are required';
 END IF;
 IF p_due_at <= v_now THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_terms';
 END IF;
 IF p_actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_in_org';
 END IF;
 SELECT l.user_ship_id INTO v_ship FROM public.fleet_loans l WHERE l.organization_id = p_org AND l.id = p_loan;
 IF v_ship IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_not_found';
 END IF;
 SELECT s.archived_at, s.status::text INTO v_archived, v_status
  FROM public.user_ships s WHERE s.organization_id = p_org AND s.id = v_ship FOR UPDATE;
 SELECT l.source, l.borrower_user_id, l.borrower_org_id, l.due_at, l.extended_count, l.returned_at
  INTO v_source, v_borrower, v_partner, v_due, v_count, v_returned
  FROM public.fleet_loans l WHERE l.organization_id = p_org AND l.id = p_loan FOR UPDATE;
 IF v_returned IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_closed';
 END IF;
 IF v_archived IS NOT NULL OR v_status = 'Sold' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'hull_archived';
 END IF;
 IF p_borrower IS NOT NULL THEN
  IF v_source <> 'unrecorded' OR v_borrower IS NOT NULL OR v_partner IS NOT NULL THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_terms';
  END IF;
  UPDATE public.fleet_loans l SET borrower_user_id = p_borrower, due_at = p_due_at, overdue_told = 0
   WHERE l.organization_id = p_org AND l.id = p_loan;
 ELSE
  IF v_due IS NULL THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_terms';
  END IF;
  IF v_count >= 20 THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_extended_max';
  END IF;
  UPDATE public.fleet_loans l SET due_at = p_due_at, extended_count = l.extended_count + 1, overdue_told = 0
   WHERE l.organization_id = p_org AND l.id = p_loan;
 END IF;
 UPDATE public.fleet_bookings b SET ends_at = p_due_at
  WHERE b.organization_id = p_org AND b.holder_kind = 'loan' AND b.holder_id = p_loan::text AND b.state = 'held';
 IF NOT FOUND THEN
  INSERT INTO public.fleet_bookings (organization_id, user_ship_id, holder_kind, holder_id, starts_at, ends_at, state, created_by)
  VALUES (p_org, v_ship, 'loan', p_loan::text, v_now, p_due_at, 'held', p_actor);
 END IF;
 INSERT INTO public.fleet_hull_events (organization_id, user_ship_id, kind, from_label, to_label, actor_id)
 VALUES (p_org, v_ship, 'loan', 'Lent', CASE WHEN p_borrower IS NOT NULL THEN 'Borrower recorded' ELSE 'Extended' END, p_actor);
END
$$;

CREATE FUNCTION fleet_lend(p_org uuid, p_ship int, p_source text, p_borrower int, p_partner_org uuid, p_partner_label text, p_term uuid, p_due_at timestamptz, p_note text, p_actor int) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_archived timestamptz;
 v_status text;
 v_condition text;
 v_lent boolean;
 v_stored boolean;
 v_found boolean;
 v_loan uuid;
BEGIN
 IF p_org IS NULL OR p_ship IS NULL OR p_source IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'fleet_lend: p_org, p_ship and p_source are required';
 END IF;
 IF p_source NOT IN ('issued', 'unrecorded') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'not_a_loan_source';
 END IF;
 IF p_source = 'issued' AND (p_due_at IS NULL OR p_due_at <= v_now OR (p_borrower IS NULL AND p_partner_org IS NULL)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_terms';
 END IF;
 IF p_source = 'unrecorded' AND (p_borrower IS NOT NULL OR p_partner_org IS NOT NULL OR p_partner_label IS NOT NULL
         OR p_term IS NOT NULL OR p_due_at IS NOT NULL OR p_note IS NOT NULL) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'loan_terms';
 END IF;
 IF p_actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_in_org';
 END IF;
 SELECT s.archived_at, s.status::text, s.condition, s.lent_out, s.in_storage, true
  INTO v_archived, v_status, v_condition, v_lent, v_stored, v_found
  FROM public.user_ships s
  WHERE s.organization_id = p_org AND s.id = p_ship
  FOR UPDATE;
 IF v_found IS NOT TRUE THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'hull_not_found';
 END IF;
 IF v_archived IS NOT NULL OR v_status = 'Sold' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'hull_archived';
 END IF;
 v_lent := v_lent OR (v_condition IS NULL AND v_status = 'Lent');
 v_stored := v_stored OR (v_condition IS NULL AND v_status = 'Stored');
 IF v_lent OR EXISTS (SELECT 1 FROM public.fleet_loans l WHERE l.user_ship_id = p_ship AND l.returned_at IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'already_lent';
 END IF;
 v_condition := CASE WHEN v_condition IN ('flyable', 'needs_work', 'in_repair', 'destroyed') THEN v_condition
      WHEN v_status = 'Damaged' THEN 'needs_work' ELSE 'flyable' END;
 IF p_source = 'issued' AND v_condition NOT IN ('flyable', 'needs_work') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'hull_not_lendable';
 END IF;
 INSERT INTO public.fleet_loans (organization_id, user_ship_id, source, borrower_user_id, borrower_org_id, borrower_label,
         alliance_term_id, issued_by, issued_at, due_at, condition_out, handover_note)
 VALUES (p_org, p_ship, p_source, p_borrower, p_partner_org, p_partner_label, p_term,
   CASE WHEN p_source = 'issued' THEN p_actor END, CASE WHEN p_source = 'issued' THEN v_now END, p_due_at,
   CASE WHEN p_source = 'issued' THEN v_condition END, nullif(btrim(p_note), ''))
 RETURNING id INTO v_loan;
 IF p_source = 'issued' THEN
  INSERT INTO public.fleet_bookings (organization_id, user_ship_id, holder_kind, holder_id, starts_at, ends_at, state, created_by)
  VALUES (p_org, p_ship, 'loan', v_loan::text, v_now, p_due_at, 'held', p_actor);
 END IF;
 UPDATE public.user_ships s
  SET lent_out = true, in_storage = v_stored, condition = v_condition,
   status = public.fleet_status_of(false, true, v_condition, v_stored)
  WHERE s.organization_id = p_org AND s.id = p_ship;
 INSERT INTO public.fleet_hull_events (organization_id, user_ship_id, kind, from_label, to_label, actor_id)
 VALUES (p_org, p_ship, 'loan', 'Here', CASE WHEN p_source = 'issued' THEN 'Lent' ELSE 'Lent out' END, p_actor);
 RETURN v_loan;
END
$$;

CREATE FUNCTION fleet_status_of(p_archived bool, p_lent bool, p_condition text, p_stored bool) RETURNS ship_status LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
 SELECT (CASE
  WHEN p_archived THEN 'Sold'
  WHEN p_lent THEN 'Lent'
  WHEN p_condition <> 'flyable' THEN 'Damaged'
  WHEN p_stored THEN 'Stored'
  ELSE 'Active'
 END)::public.ship_status
$$;

CREATE FUNCTION get_org_secret(p_org_id uuid, p_name text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
declare
 v_secret_id uuid;
 v_secret_value text;
begin
 if auth.role() != 'service_role' and not exists (
  select 1 from public.users
  where auth_user_id = auth.uid() and organization_id = p_org_id
 ) then
  raise exception 'Access Denied';
 end if;
 select vault_secret_id into v_secret_id
 from public.org_secrets
 where organization_id = p_org_id and name = p_name;
 if v_secret_id is null then
  return null;
 end if;
 select decrypted_secret into v_secret_value
 from vault.decrypted_secrets
 where id = v_secret_id;
 return v_secret_value;
end;
$$;

CREATE FUNCTION gov_case_list_page(p_org uuid, p_viewer int, p_q text DEFAULT NULL, p_stage text DEFAULT NULL, p_kind text DEFAULT NULL, p_after_at timestamptz DEFAULT NULL::timestamptz, p_after_id uuid DEFAULT NULL::uuid, p_limit int DEFAULT NULL::int) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
 v_stages text[] := ARRAY['hearing', 'decided', 'concluded', 'lapsed', 'ended'];
 v_q text;
 v_result jsonb;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_case_list_page: p_org is required';
 END IF;
 IF p_viewer IS NULL OR p_viewer <= 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_case_list_page: p_viewer is required';
 END IF;
 IF p_stage IS NOT NULL AND NOT (p_stage = ANY (v_stages)) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_case_list_page: unknown stage';
 END IF;
 IF p_kind IS NOT NULL AND p_kind NOT IN ('contested_conduct', 'member_dispute', 'order_or_election', 'office_removal') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_case_list_page: unknown kind';
 END IF;
 IF (p_after_at IS NULL) <> (p_after_id IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_case_list_page: a cursor needs its time and its id';
 END IF;
 v_q := nullif(lower(btrim(coalesce(p_q, ''))), '');
 IF v_q IS NOT NULL THEN
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
 END IF;
 WITH mine AS (
  SELECT b.case_id
   FROM public.government_case_bench b
   WHERE b.organization_id = p_org AND b.member_id = p_viewer AND b.left_at IS NULL
 ),
 cases AS (
  SELECT c.id, c.ref_year, c.ref_seq, c.kind, c.mode, c.state, c.accused_id, c.other_party_id, c.hearing_closed,
    c.opened_at, c.ended_at, c.paused_at, c.allegation,
    c.ref_year::text || '-' || lpad(c.ref_seq::text, greatest(2, length(c.ref_seq::text)), '0') AS ref,
    CASE WHEN c.state IN ('withdrawn', 'ended') THEN 'ended' ELSE c.state END AS stage,
    (coalesce(p_viewer IN (c.accused_id, c.other_party_id, c.referred_by_id, c.putter_id, CASE WHEN c.advocate_state = 'declined' THEN NULL ELSE c.advocate_id END, c.called_id, c.respondent_id), false)
    OR EXISTS (SELECT 1 FROM mine m WHERE m.case_id = c.id)) AS involved
   FROM public.government_cases c
   WHERE c.organization_id = p_org
 ),
 shown AS (
  SELECT x.* FROM cases x WHERE NOT x.hearing_closed OR x.involved
 ),
 narrowed AS (
  SELECT y.* FROM shown y
   WHERE (p_kind IS NULL OR y.kind = p_kind)
   AND (v_q IS NULL OR y.ref LIKE '%' || v_q || '%' OR lower(y.allegation) LIKE '%' || v_q || '%')
 ),
 filtered AS (
  SELECT z.* FROM narrowed z WHERE p_stage IS NULL OR z.stage = p_stage
 ),
 page AS (
  SELECT f.* FROM filtered f
   WHERE p_after_at IS NULL
   OR f.opened_at < p_after_at
   OR (f.opened_at = p_after_at AND f.id > p_after_id)
   ORDER BY f.opened_at DESC, f.id
   LIMIT v_limit + 1
 ),
 page_rows AS (
  SELECT p.*, row_number() OVER (ORDER BY p.opened_at DESC, p.id) AS n FROM page p
 )
 SELECT jsonb_build_object(
  'rows', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
      'id', pr.id,
      'refYear', pr.ref_year,
      'refSeq', pr.ref_seq,
      'kind', pr.kind,
      'mode', pr.mode,
      'stage', pr.stage,
      'state', pr.state,
      'accusedId', pr.accused_id,
      'otherPartyId', pr.other_party_id,
      'closed', pr.hearing_closed,
      'involved', pr.involved,
      'openedAt', pr.opened_at,
      'stageSince', CASE
       WHEN pr.stage = 'hearing' THEN pr.opened_at
       WHEN pr.stage = 'ended' THEN pr.ended_at
       ELSE (SELECT j.entered_at FROM public.government_judgments j
         WHERE j.organization_id = p_org AND j.case_id = pr.id AND j.state = 'entered') END,
      'paused', pr.paused_at IS NOT NULL,
      'bench', coalesce((SELECT jsonb_agg(b.member_id ORDER BY b.member_id)
           FROM public.government_case_bench b
           WHERE b.organization_id = p_org AND b.case_id = pr.id AND b.left_at IS NULL), '[]'::jsonb)
     ) ORDER BY pr.n)
    FROM page_rows pr WHERE pr.n <= v_limit), '[]'::jsonb),
  'next', (SELECT jsonb_build_object('at', pr.opened_at, 'id', pr.id)
     FROM page_rows pr
     WHERE pr.n = v_limit AND EXISTS (SELECT 1 FROM page_rows more WHERE more.n > v_limit)),
  'counts', (SELECT jsonb_object_agg(st.stage, (SELECT count(*) FROM narrowed nn WHERE nn.stage = st.stage))
      FROM unnest(v_stages) AS st(stage))
 ) INTO v_result;
 RETURN v_result;
END
$$;

CREATE FUNCTION gov_cast_ballot(p_org uuid, p_election bigint, p_user int, p_voter_hash text, p_choices jsonb) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_n integer;
 v_valid integer;
 v_dupes integer;
 v_first boolean := false;
 v_sealed timestamptz;
 v_found boolean;
 v_deleted integer;
BEGIN
 IF p_org IS NULL OR p_election IS NULL OR p_user IS NULL
  OR p_voter_hash IS NULL OR char_length(btrim(p_voter_hash)) = 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_ballot';
 END IF;
 PERFORM 1 FROM public.government_elections e
  WHERE e.id = p_election AND e.organization_id = p_org AND e.status = 'Voting'
  AND (e.voting_end IS NULL OR e.voting_end > v_now)
  FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'polls_closed';
 END IF;
 PERFORM 1 FROM public.users u WHERE u.id = p_user AND u.organization_id = p_org AND u.deleted_at IS NULL;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_a_member';
 END IF;
 PERFORM 1 FROM public.government_election_count_seen s
  WHERE s.organization_id = p_org AND s.election_id = p_election AND s.user_id = p_user;
 IF FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'count_seen',
   DETAIL = 'You read the running count of this election, so you cannot vote in it.';
 END IF;
 IF jsonb_typeof(p_choices) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_choices) NOT BETWEEN 1 AND 100 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_ballot';
 END IF;
 SELECT count(*) INTO v_n
  FROM jsonb_array_elements(p_choices) AS x
  WHERE jsonb_typeof(x) IS DISTINCT FROM 'object'
  OR (x->>'candidate_id') IS NULL
  OR (x->>'candidate_id') !~ '^[1-9][0-9]{0,17}$'
  OR (jsonb_typeof(x->'rank_order') IS NOT NULL AND jsonb_typeof(x->'rank_order') <> 'null'
   AND coalesce(x->>'rank_order', '') !~ '^[1-9][0-9]{0,5}$');
 IF v_n > 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_ballot';
 END IF;
 SELECT count(*), count(DISTINCT c.cand), count(c.rnk) - count(DISTINCT c.rnk)
  INTO v_n, v_valid, v_dupes
  FROM (SELECT (x->>'candidate_id')::bigint AS cand, (x->>'rank_order')::integer AS rnk
    FROM jsonb_array_elements(p_choices) AS x) c;
 IF v_valid <> v_n OR v_dupes <> 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_ballot';
 END IF;
 SELECT count(*) INTO v_valid
  FROM public.government_election_candidates c
  WHERE c.election_id = p_election AND c.organization_id = p_org AND c.withdrawn_at IS NULL
  AND c.id IN (SELECT (x->>'candidate_id')::bigint FROM jsonb_array_elements(p_choices) AS x);
 IF v_valid <> v_n THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_ballot';
 END IF;
 SELECT r.sealed_at, true INTO v_sealed, v_found
  FROM public.government_election_voter_registry r
  WHERE r.election_id = p_election AND r.user_id = p_user AND r.organization_id = p_org
  FOR UPDATE;
 IF v_found IS NOT TRUE THEN
  INSERT INTO public.government_election_voter_registry (organization_id, election_id, user_id, voted_at)
  VALUES (p_org, p_election, p_user, v_now)
  ON CONFLICT (election_id, user_id) DO NOTHING
  RETURNING true INTO v_first;
  v_first := coalesce(v_first, false);
  SELECT r.sealed_at, true INTO v_sealed, v_found
   FROM public.government_election_voter_registry r
   WHERE r.election_id = p_election AND r.user_id = p_user AND r.organization_id = p_org
   FOR UPDATE;
  IF v_found IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_ballot';
  END IF;
 END IF;
 IF v_sealed IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ballot_sealed';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('govballotshuffle:e:' || p_election::text, 0));
 DELETE FROM public.government_election_votes v
  WHERE v.election_id = p_election AND v.organization_id = p_org AND v.voter_hash = p_voter_hash;
 GET DIAGNOSTICS v_deleted = ROW_COUNT;
 IF NOT v_first AND v_deleted = 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ballot_unmatched';
 END IF;
 INSERT INTO public.government_election_votes (organization_id, election_id, voter_hash, candidate_id, rank_order)
 SELECT p_org, p_election, p_voter_hash, (x->>'candidate_id')::bigint, (x->>'rank_order')::integer
  FROM jsonb_array_elements(p_choices) AS x;
 RETURN CASE WHEN v_first THEN 'cast' ELSE 'changed' END;
END
$$;

CREATE FUNCTION gov_certify_election(p_org uuid, p_election bigint, p_actor int, p_end_holder_ids bigint[], p_winner_user_ids int[], p_term_ends_at timestamptz DEFAULT NULL::timestamptz) RETURNS bool LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_ends bigint[] := COALESCE(p_end_holder_ids, '{}');
 v_winners integer[] := COALESCE(p_winner_user_ids, '{}');
 v_position bigint;
 v_closed timestamptz;
 v_max integer;
 v_n integer;
BEGIN
 IF p_org IS NULL OR p_election IS NULL OR p_actor IS NULL THEN
  RETURN false;
 END IF;
 IF cardinality(v_winners) = 0
  OR array_position(v_winners, NULL) IS NOT NULL
  OR array_position(v_ends, NULL) IS NOT NULL
  OR (SELECT count(DISTINCT w) FROM unnest(v_winners) AS w) <> cardinality(v_winners)
  OR (SELECT count(DISTINCT e) FROM unnest(v_ends) AS e) <> cardinality(v_ends) THEN
  RETURN false;
 END IF;
 IF p_term_ends_at IS NOT NULL AND p_term_ends_at <= v_now THEN
  RETURN false;
 END IF;
 BEGIN
  UPDATE public.government_elections
   SET status = 'Concluded',
    certified_by_id = p_actor,
    certified_at = v_now,
    concluded_at = v_now,
    updated_at = v_now
   WHERE id = p_election
   AND organization_id = p_org
   AND status = 'Counted'
   AND certified_at IS NULL
  RETURNING position_id, polls_closed_at INTO v_position, v_closed;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'election is not Counted in this org';
  END IF;
  PERFORM 1 FROM public.users u
   WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'certifier is not a member';
  END IF;
  PERFORM 1 FROM public.government_election_candidates c
   WHERE c.election_id = p_election AND c.organization_id = p_org
   AND c.user_id = p_actor
   AND (c.withdrawn_at IS NULL OR (v_closed IS NOT NULL AND c.withdrawn_at >= v_closed));
  IF FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'certifier is a candidate';
  END IF;
  SELECT p.max_holders INTO v_max
   FROM public.government_positions p
   WHERE p.id = v_position AND p.organization_id = p_org
   FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'office not found';
  END IF;
  SELECT count(*) INTO v_n
   FROM public.users u
   WHERE u.id = ANY (v_winners) AND u.organization_id = p_org AND u.deleted_at IS NULL
   AND NOT EXISTS (
    SELECT 1 FROM public.organization_bans b
    WHERE b.organization_id = p_org AND b.user_id = u.id
     AND b.lifted_at IS NULL AND b.expires_at IS NULL
   );
  IF v_n <> cardinality(v_winners) THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'a winner is not a member';
  END IF;
  UPDATE public.government_position_holders h
   SET ended_at = LEAST(v_now, COALESCE(h.term_ends_at, v_now)),
    end_reason = 'term_ended'
   WHERE h.id = ANY (v_ends)
   AND h.organization_id = p_org
   AND h.position_id = v_position
   AND h.ended_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> cardinality(v_ends) THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'a named seat is not an open seat of this office';
  END IF;
  INSERT INTO public.government_position_holders
    (organization_id, position_id, user_id, election_id, started_at, term_ends_at, appointed_by_id)
  SELECT p_org, v_position, w, p_election, v_now, p_term_ends_at, NULL
   FROM unnest(v_winners) AS w;
  IF EXISTS (
   SELECT 1
    FROM public.government_position_holders h
    WHERE h.organization_id = p_org AND h.position_id = v_position
    AND h.user_id = ANY (v_winners)
    AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
    GROUP BY h.user_id
   HAVING count(*) > 1
  ) THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'a winner would hold two seats of this office';
  END IF;
  SELECT count(*) INTO v_n
   FROM public.government_position_holders h
   WHERE h.organization_id = p_org AND h.position_id = v_position
   AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now);
  IF v_n > v_max THEN
   RAISE EXCEPTION USING ERRCODE = 'GV001', MESSAGE = 'the office would be over its size';
  END IF;
 EXCEPTION
  WHEN SQLSTATE 'GV001' OR unique_violation THEN
   RETURN false;
 END;
 RETURN true;
END
$$;

CREATE FUNCTION gov_clock_due(p_orgs uuid[], p_checks jsonb) RETURNS TABLE(due_org uuid, due_tables text[]) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 c_tables CONSTANT text[] := ARRAY['government_elections', 'government_motions', 'government_legislation',
          'government_orders', 'government_cases', 'sanction_actions'];
 c_col CONSTANT text := '^[a-z_][a-z0-9_]{0,62}$';
 v_orgs uuid[];
 v_check jsonb;
 v_table text;
 v_pred jsonb;
 v_term jsonb;
 v_ors text[];
 v_ands text[];
 v_alts text[];
 v_sql text;
 v_hit uuid[];
 v_org_of uuid[] := '{}';
 v_tbl_of text[] := '{}';
BEGIN
 SELECT coalesce(array_agg(DISTINCT o), '{}') INTO v_orgs FROM unnest(p_orgs) AS o WHERE o IS NOT NULL;
 IF cardinality(v_orgs) = 0 OR cardinality(v_orgs) > 100 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: name 1 to 100 organisations';
 END IF;
 IF jsonb_typeof(p_checks) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checks) NOT BETWEEN 1 AND 12 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: name 1 to 12 checks';
 END IF;
 FOR v_check IN SELECT e FROM jsonb_array_elements(p_checks) AS e LOOP
  v_table := v_check->>'table';
  IF v_table IS NULL OR NOT (v_table = ANY (c_tables)) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: a check names a table the clock does not read';
  END IF;
  IF jsonb_typeof(v_check->'predicates') IS DISTINCT FROM 'array' OR jsonb_array_length(v_check->'predicates') NOT BETWEEN 1 AND 16 THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: a check names 1 to 16 predicates';
  END IF;
  v_ors := '{}';
  FOR v_pred IN SELECT e FROM jsonb_array_elements(v_check->'predicates') AS e LOOP
   IF jsonb_typeof(v_pred) IS DISTINCT FROM 'array' OR jsonb_array_length(v_pred) NOT BETWEEN 1 AND 16 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: a predicate holds 1 to 16 terms';
   END IF;
   v_ands := '{}';
   FOR v_term IN SELECT e FROM jsonb_array_elements(v_pred) AS e LOOP
    IF v_term->>'op' = 'any' THEN
     IF jsonb_typeof(v_term->'of') IS DISTINCT FROM 'array' OR jsonb_array_length(v_term->'of') NOT BETWEEN 1 AND 16 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: an any term holds 1 to 16 terms';
     END IF;
     SELECT array_agg(
        CASE WHEN coalesce(x->>'col', '') !~ c_col THEN NULL
         WHEN x->>'op' = 'eq' AND jsonb_typeof(x->'val') = 'string' THEN format('t.%I = %L', x->>'col', x->>'val')
         WHEN x->>'op' = 'lte' AND jsonb_typeof(x->'val') = 'string' THEN format('t.%I <= %L', x->>'col', x->>'val')
         WHEN x->>'op' = 'lt' AND jsonb_typeof(x->'val') = 'string' THEN format('t.%I < %L', x->>'col', x->>'val')
         WHEN x->>'op' = 'is_null' THEN format('t.%I IS NULL', x->>'col')
         WHEN x->>'op' = 'not_null' THEN format('t.%I IS NOT NULL', x->>'col')
         WHEN x->>'op' = 'in' AND jsonb_typeof(x->'val') = 'array' AND jsonb_array_length(x->'val') > 0
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'val') AS v WHERE jsonb_typeof(v) <> 'string')
          THEN format('t.%I IN (%s)', x->>'col',
             (SELECT string_agg(format('%L', v), ', ') FROM jsonb_array_elements_text(x->'val') AS v))
         ELSE NULL END)
      INTO v_alts
      FROM jsonb_array_elements(v_term->'of') AS x;
     IF array_position(v_alts, NULL) IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: a term the clock cannot read';
     END IF;
     v_ands := v_ands || ('(' || array_to_string(v_alts, ' OR ') || ')');
    ELSE
     v_sql := CASE WHEN coalesce(v_term->>'col', '') !~ c_col THEN NULL
         WHEN v_term->>'op' = 'eq' AND jsonb_typeof(v_term->'val') = 'string' THEN format('t.%I = %L', v_term->>'col', v_term->>'val')
         WHEN v_term->>'op' = 'lte' AND jsonb_typeof(v_term->'val') = 'string' THEN format('t.%I <= %L', v_term->>'col', v_term->>'val')
         WHEN v_term->>'op' = 'lt' AND jsonb_typeof(v_term->'val') = 'string' THEN format('t.%I < %L', v_term->>'col', v_term->>'val')
         WHEN v_term->>'op' = 'is_null' THEN format('t.%I IS NULL', v_term->>'col')
         WHEN v_term->>'op' = 'not_null' THEN format('t.%I IS NOT NULL', v_term->>'col')
         WHEN v_term->>'op' = 'in' AND jsonb_typeof(v_term->'val') = 'array' AND jsonb_array_length(v_term->'val') > 0
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_term->'val') AS v WHERE jsonb_typeof(v) <> 'string')
          THEN format('t.%I IN (%s)', v_term->>'col',
             (SELECT string_agg(format('%L', v), ', ') FROM jsonb_array_elements_text(v_term->'val') AS v))
         ELSE NULL END;
     IF v_sql IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_clock_due: a term the clock cannot read';
     END IF;
     v_ands := v_ands || v_sql;
    END IF;
   END LOOP;
   v_ors := v_ors || ('(' || array_to_string(v_ands, ' AND ') || ')');
  END LOOP;
  v_sql := format('SELECT coalesce(array_agg(o.org_key ORDER BY o.org_key), ''{}'') FROM unnest($1) AS o(org_key) '
      || 'WHERE EXISTS (SELECT 1 FROM public.%I AS t WHERE t.organization_id = o.org_key AND (%s))',
      v_table, array_to_string(v_ors, ' OR '));
  EXECUTE v_sql INTO v_hit USING v_orgs;
  v_org_of := v_org_of || v_hit;
  v_tbl_of := v_tbl_of || array_fill(v_table, ARRAY[cardinality(v_hit)]);
 END LOOP;
 RETURN QUERY
  SELECT o.org_key,
    coalesce((SELECT array_agg(DISTINCT p.tbl ORDER BY p.tbl)
       FROM unnest(v_org_of, v_tbl_of) AS p(org, tbl)
       WHERE p.org = o.org_key), '{}')
   FROM unnest(v_orgs) AS o(org_key)
   ORDER BY o.org_key;
END;
$$;

CREATE FUNCTION gov_enter_judgment(p_org uuid, p_case uuid, p_signer int, p_version int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_case record;
 v_j record;
 v_label text;
 v_signs integer;
 v_due integer;
 v_owed integer;
 v_window timestamptz;
BEGIN
 IF p_org IS NULL OR p_case IS NULL OR p_signer IS NULL OR p_version IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_enter_judgment: p_org, p_case, p_signer and p_version are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_enter_judgment: p_now is the server clock';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('gov_case:' || p_org::text, 0));
 SELECT c.id, c.mode, c.state, c.basis, c.paused_at, c.appeal_of_judgment_id INTO v_case
  FROM public.government_cases c WHERE c.id = p_case AND c.organization_id = p_org FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'case_not_hearing';
 END IF;
 IF v_case.state <> 'hearing' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'case_not_hearing';
 END IF;
 IF v_case.paused_at IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'paused';
 END IF;
 SELECT p.name INTO v_label
  FROM public.government_case_bench b
  JOIN public.government_position_holders h ON h.id = b.holder_id AND h.organization_id = b.organization_id
  JOIN public.government_positions p ON p.id = h.position_id AND p.organization_id = h.organization_id
  JOIN public.users u ON u.id = h.user_id AND u.organization_id = h.organization_id
  WHERE b.case_id = p_case AND b.organization_id = p_org AND b.member_id = p_signer AND b.left_at IS NULL
  AND h.user_id = b.member_id AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
  AND p.can_judge AND p.archived_at IS NULL AND u.deleted_at IS NULL AND u.departed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.roles r
      WHERE r.id = u.role_id AND r.organization_id = u.organization_id AND lower(btrim(r.name)) = 'client'
       AND (r.is_system OR NOT EXISTS (SELECT 1 FROM public.roles s
               WHERE s.organization_id = u.organization_id AND s.is_system)))
  AND NOT EXISTS (SELECT 1 FROM public.organization_bans x
      WHERE x.organization_id = u.organization_id AND x.user_id = u.id AND x.lifted_at IS NULL
       AND (x.expires_at IS NULL OR x.expires_at > v_now))
  LIMIT 1;
 IF v_label IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_bench';
 END IF;
 SELECT j.id, j.state, j.version, j.appeal_outcome INTO v_j
  FROM public.government_judgments j WHERE j.case_id = p_case AND j.organization_id = p_org FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'draft_moved';
 END IF;
 IF v_j.state <> 'draft' OR v_j.version <> p_version THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'draft_moved';
 END IF;
 IF (v_case.basis = 'appeal') <> (v_j.appeal_outcome IS NOT NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_enter_judgment: an appeal''s draft says upheld or replaced, and only an appeal''s';
 END IF;
 INSERT INTO public.government_judgment_signatures (organization_id, judgment_id, member_id, version, kind, office_label, signed_at)
 VALUES (p_org, v_j.id, p_signer, p_version, 'sign', left(v_label, 200), v_now)
 ON CONFLICT (judgment_id, member_id, version) DO NOTHING;
 SELECT count(DISTINCT s.member_id) INTO v_signs
  FROM public.government_judgment_signatures s
  JOIN public.government_case_bench b ON b.case_id = p_case AND b.organization_id = p_org AND b.member_id = s.member_id AND b.left_at IS NULL
  JOIN public.government_position_holders h ON h.id = b.holder_id AND h.organization_id = b.organization_id
  JOIN public.government_positions p ON p.id = h.position_id AND p.organization_id = h.organization_id
  JOIN public.users u ON u.id = h.user_id AND u.organization_id = h.organization_id
  WHERE s.judgment_id = v_j.id AND s.organization_id = p_org AND s.version = p_version AND s.kind = 'sign'
  AND h.user_id = b.member_id AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now)
  AND p.can_judge AND p.archived_at IS NULL AND u.deleted_at IS NULL AND u.departed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.roles r
      WHERE r.id = u.role_id AND r.organization_id = u.organization_id AND lower(btrim(r.name)) = 'client'
       AND (r.is_system OR NOT EXISTS (SELECT 1 FROM public.roles s2
               WHERE s2.organization_id = u.organization_id AND s2.is_system)))
  AND NOT EXISTS (SELECT 1 FROM public.organization_bans x
      WHERE x.organization_id = u.organization_id AND x.user_id = u.id AND x.lifted_at IS NULL
       AND (x.expires_at IS NULL OR x.expires_at > v_now));
 IF v_signs < (CASE v_case.mode WHEN 'court' THEN 1 ELSE 2 END) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'signatures_short';
 END IF;
 v_window := CASE WHEN v_case.basis = 'appeal' THEN NULL ELSE v_now + interval '14 days' END;
 UPDATE public.government_judgments
  SET state = 'entered', entered_at = v_now, appeal_due_at = v_window, updated_at = v_now
  WHERE id = v_j.id AND organization_id = p_org;
 UPDATE public.sanction_actions
  SET state = CASE mode WHEN 'does' THEN 'due' ELSE 'owed' END, updated_at = v_now
  WHERE organization_id = p_org AND source = 'judgment' AND judgment_id = v_j.id AND state = 'planned';
 SELECT count(*) FILTER (WHERE a.state = 'due'), count(*) FILTER (WHERE a.state = 'owed') INTO v_due, v_owed
  FROM public.sanction_actions a WHERE a.organization_id = p_org AND a.source = 'judgment' AND a.judgment_id = v_j.id;
 UPDATE public.government_cases SET state = 'decided' WHERE id = p_case AND organization_id = p_org;
 IF v_j.appeal_outcome = 'replaced' THEN
  UPDATE public.government_judgments
   SET replaced_by_judgment_id = v_j.id, updated_at = v_now
   WHERE id = v_case.appeal_of_judgment_id AND organization_id = p_org AND replaced_by_judgment_id IS NULL;
 END IF;
 RETURN jsonb_build_object('judgmentId', v_j.id, 'enteredAt', v_now, 'appealDueAt', v_window, 'due', v_due, 'owed', v_owed);
END
$$;

CREATE FUNCTION gov_judgment_list_page(p_org uuid, p_viewer int, p_q text DEFAULT NULL, p_finding text DEFAULT NULL, p_kind text DEFAULT NULL, p_after_at timestamptz DEFAULT NULL::timestamptz, p_after_id uuid DEFAULT NULL::uuid, p_limit int DEFAULT NULL::int) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
 v_findings text[] := ARRAY['not_proven', 'proven', 'proven_no_sanction', 'lapsed'];
 v_q text;
 v_result jsonb;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_judgment_list_page: p_org is required';
 END IF;
 IF p_viewer IS NULL OR p_viewer <= 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_judgment_list_page: p_viewer is required';
 END IF;
 IF p_finding IS NOT NULL AND NOT (p_finding = ANY (v_findings)) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_judgment_list_page: unknown finding';
 END IF;
 IF p_kind IS NOT NULL AND p_kind NOT IN ('contested_conduct', 'member_dispute', 'order_or_election', 'office_removal') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_judgment_list_page: unknown kind';
 END IF;
 IF (p_after_at IS NULL) <> (p_after_id IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_judgment_list_page: a cursor needs its time and its id';
 END IF;
 v_q := nullif(lower(btrim(coalesce(p_q, ''))), '');
 IF v_q IS NOT NULL THEN
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
 END IF;
 WITH mine AS (
  SELECT b.case_id
   FROM public.government_case_bench b
   WHERE b.organization_id = p_org AND b.member_id = p_viewer AND b.left_at IS NULL
 ),
 entered AS (
  SELECT j.id, j.case_id, j.entered_at, j.appeal_outcome, j.body,
    (j.replaced_by_judgment_id IS NOT NULL) AS replaced,
    CASE WHEN j.lapsed THEN 'lapsed' ELSE j.finding END AS finding_word,
    c.ref_year, c.ref_seq, c.kind, c.mode, c.basis, c.accused_id, c.other_party_id, c.hearing_closed,
    c.ref_year::text || '-' || lpad(c.ref_seq::text, greatest(2, length(c.ref_seq::text)), '0') AS ref,
    (coalesce(p_viewer IN (c.accused_id, c.other_party_id, c.referred_by_id, c.putter_id, CASE WHEN c.advocate_state = 'declined' THEN NULL ELSE c.advocate_id END, c.called_id, c.respondent_id), false)
    OR EXISTS (SELECT 1 FROM mine m WHERE m.case_id = c.id)) AS involved
   FROM public.government_judgments j
   JOIN public.government_cases c ON c.organization_id = j.organization_id AND c.id = j.case_id
   WHERE j.organization_id = p_org AND j.state = 'entered'
 ),
 shown AS (
  SELECT x.* FROM entered x WHERE NOT x.hearing_closed OR x.involved
 ),
 narrowed AS (
  SELECT y.* FROM shown y
   WHERE (p_kind IS NULL OR y.kind = p_kind)
   AND (v_q IS NULL OR y.ref LIKE '%' || v_q || '%' OR lower(coalesce(y.body, '')) LIKE '%' || v_q || '%')
 ),
 filtered AS (
  SELECT z.* FROM narrowed z WHERE p_finding IS NULL OR z.finding_word = p_finding
 ),
 page AS (
  SELECT f.* FROM filtered f
   WHERE p_after_at IS NULL
   OR f.entered_at < p_after_at
   OR (f.entered_at = p_after_at AND f.id > p_after_id)
   ORDER BY f.entered_at DESC, f.id
   LIMIT v_limit + 1
 ),
 page_rows AS (
  SELECT p.*, row_number() OVER (ORDER BY p.entered_at DESC, p.id) AS n FROM page p
 )
 SELECT jsonb_build_object(
  'rows', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
      'id', pr.id,
      'caseId', pr.case_id,
      'refYear', pr.ref_year,
      'refSeq', pr.ref_seq,
      'kind', pr.kind,
      'mode', pr.mode,
      'finding', pr.finding_word,
      'appealOutcome', pr.appeal_outcome,
      'isAppeal', pr.basis = 'appeal',
      'replaced', pr.replaced,
      'accusedId', pr.accused_id,
      'otherPartyId', pr.other_party_id,
      'closed', pr.hearing_closed,
      'involved', pr.involved,
      'enteredAt', pr.entered_at
     ) ORDER BY pr.n)
    FROM page_rows pr WHERE pr.n <= v_limit), '[]'::jsonb),
  'next', (SELECT jsonb_build_object('at', pr.entered_at, 'id', pr.id)
     FROM page_rows pr
     WHERE pr.n = v_limit AND EXISTS (SELECT 1 FROM page_rows more WHERE more.n > v_limit)),
  'counts', (SELECT jsonb_object_agg(fw.word, (SELECT count(*) FROM narrowed nn WHERE nn.finding_word = fw.word))
      FROM unnest(v_findings) AS fw(word))
 ) INTO v_result;
 RETURN v_result;
END
$$;

CREATE FUNCTION gov_justice_pause(p_org uuid, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_n integer;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_justice_pause: p_org is required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_justice_pause: p_now is the server clock';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('gov_case:' || p_org::text, 0));
 UPDATE public.government_cases c
  SET paused_at = v_now
  WHERE c.organization_id = p_org AND c.paused_at IS NULL
  AND (c.state = 'hearing'
   OR EXISTS (SELECT 1 FROM public.government_judgments j
      WHERE j.case_id = c.id AND j.organization_id = p_org AND j.state = 'entered' AND j.appeal_due_at > v_now));
 GET DIAGNOSTICS v_n = ROW_COUNT;
 RETURN v_n;
END
$$;

CREATE FUNCTION gov_justice_pause_if_off(p_org uuid) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_cfg jsonb;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_justice_pause_if_off: p_org is required';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('gov_case:' || p_org::text, 0));
 SELECT s.value::jsonb INTO v_cfg
  FROM public.settings s
  WHERE s.organization_id = p_org AND s.key = 'governmentsConfig';
 IF pg_catalog.jsonb_typeof(v_cfg) = 'object' AND (v_cfg -> 'enabled') = 'true'::jsonb THEN
  RETURN 0;
 END IF;
 RETURN public.gov_justice_pause(p_org, NULL);
END
$$;

CREATE FUNCTION gov_justice_resume(p_org uuid, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_n integer;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_justice_resume: p_org is required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_justice_resume: p_now is the server clock';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('gov_case:' || p_org::text, 0));
 UPDATE public.government_judgments j
  SET appeal_due_at = j.appeal_due_at + greatest(v_now - c.paused_at, interval '0'), updated_at = v_now
  FROM public.government_cases c
  WHERE c.id = j.case_id AND c.organization_id = p_org AND j.organization_id = p_org
  AND c.paused_at IS NOT NULL AND j.appeal_due_at IS NOT NULL;
 UPDATE public.government_cases c
  SET turn_due_at = c.turn_due_at + greatest(v_now - c.paused_at, interval '0'),
   answer_due_at = c.answer_due_at + greatest(v_now - c.paused_at, interval '0'),
   lapse_due_at = c.lapse_due_at + greatest(v_now - c.paused_at, interval '0'),
   paused_at = NULL
  WHERE c.organization_id = p_org AND c.paused_at IS NOT NULL;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 RETURN v_n;
END
$$;

CREATE FUNCTION gov_lapse_case(p_org uuid, p_case uuid, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_appeal uuid;
 v_first text;
 v_outcome text;
 v_j uuid;
BEGIN
 IF p_org IS NULL OR p_case IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_lapse_case: p_org and p_case are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_lapse_case: p_now is the server clock';
 END IF;
 UPDATE public.government_cases
  SET state = 'lapsed'
  WHERE id = p_case AND organization_id = p_org AND state = 'hearing' AND paused_at IS NULL AND lapse_due_at <= v_now
 RETURNING appeal_of_judgment_id INTO v_appeal;
 IF NOT FOUND THEN
  RETURN jsonb_build_object('lapsed', false);
 END IF;
 IF v_appeal IS NOT NULL THEN
  SELECT j.finding INTO v_first FROM public.government_judgments j WHERE j.id = v_appeal AND j.organization_id = p_org;
  v_outcome := CASE WHEN v_first = 'not_proven' THEN 'upheld' ELSE 'replaced' END;
 END IF;
 INSERT INTO public.government_judgments AS j (
  organization_id, case_id, state, version, finding, lapsed, appeal_outcome, body, drafted_by, entered_at, appeal_due_at,
  created_at, updated_at)
 VALUES (p_org, p_case, 'entered', 1, 'not_proven', true, v_outcome, NULL, NULL, v_now, NULL, v_now, v_now)
 ON CONFLICT (case_id) DO UPDATE
  SET state = 'entered', version = j.version + 1, finding = 'not_proven', lapsed = true,
   appeal_outcome = EXCLUDED.appeal_outcome, body = NULL, drafted_by = NULL, entered_at = EXCLUDED.entered_at,
   appeal_due_at = NULL, updated_at = EXCLUDED.updated_at
  WHERE j.state = 'draft' AND j.organization_id = p_org
 RETURNING j.id INTO v_j;
 IF v_j IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'gov_lapse_case: the case already has an entered judgment';
 END IF;
 UPDATE public.sanction_actions
  SET state = 'withdrawn', updated_at = v_now
  WHERE organization_id = p_org AND source = 'judgment' AND judgment_id = v_j AND state = 'planned';
 IF v_outcome = 'replaced' THEN
  UPDATE public.government_judgments
   SET replaced_by_judgment_id = v_j, updated_at = v_now
   WHERE id = v_appeal AND organization_id = p_org AND replaced_by_judgment_id IS NULL;
 END IF;
 RETURN jsonb_build_object('lapsed', true, 'judgmentId', v_j, 'appealOutcome', v_outcome);
END
$$;

CREATE FUNCTION gov_open_case(p_org uuid, p_case jsonb, p_draw jsonb, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_mode text;
 v_size integer;
 v_key text;
 v_appeal uuid;
 v_parties integer[];
 v_eligible integer[];
 v_drawn integer[];
 v_n integer;
 v_year smallint;
 v_seq integer;
 v_case uuid;
 v_draw uuid;
 v_seat jsonb;
 v_member integer;
 v_holder bigint;
 v_position bigint;
BEGIN
 IF p_org IS NULL OR p_case IS NULL OR p_draw IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'gov_open_case: p_org, p_case and p_draw are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: p_now is the server clock';
 END IF;
 IF jsonb_typeof(p_case) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_case) k WHERE k NOT IN (
   'kind', 'mode', 'basis', 'referredById', 'putterId', 'accusedId', 'otherPartyId', 'orderId', 'electionId',
   'holderId', 'hrCaseId', 'conductRecordId', 'appealOfJudgmentId', 'subjectKey', 'allegation', 'links', 'inGame',
   'hearingClosed')) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: p_case carries an unknown key';
 END IF;
 IF jsonb_typeof(p_draw) <> 'object'
  OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_draw) k WHERE k NOT IN ('eligible', 'recusedCount', 'bench'))
  OR jsonb_typeof(p_draw->'eligible') IS DISTINCT FROM 'array' OR jsonb_typeof(p_draw->'bench') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: p_draw is { eligible, recusedCount?, bench }';
 END IF;
 v_mode := p_case->>'mode';
 v_size := CASE v_mode WHEN 'tribunal' THEN 3 WHEN 'court' THEN 1 END;
 v_key := p_case->>'subjectKey';
 v_appeal := (p_case->>'appealOfJudgmentId')::uuid;
 IF v_size IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: mode is tribunal or court';
 END IF;
 SELECT array_agg(e.t::integer ORDER BY e.t::integer), count(*), count(DISTINCT e.t::integer)
  INTO v_eligible, v_n, v_seq
  FROM jsonb_array_elements_text(p_draw->'eligible') AS e(t);
 IF v_n = 0 OR v_n <> v_seq OR array_position(v_eligible, NULL) IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: eligible is a list of member ids, each once';
 END IF;
 SELECT array_agg((b.s->>'memberId')::integer ORDER BY (b.s->>'memberId')::integer), count(*), count(DISTINCT (b.s->>'memberId')::integer)
  INTO v_drawn, v_n, v_seq
  FROM jsonb_array_elements(p_draw->'bench') AS b(s);
 IF v_n <> v_size OR v_n <> v_seq OR array_position(v_drawn, NULL) IS NOT NULL OR NOT (v_drawn <@ v_eligible) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: a tribunal sits three and a court one, each eligible and once';
 END IF;
 v_parties := array_remove(ARRAY[(p_case->>'referredById')::integer, (p_case->>'putterId')::integer,
         (p_case->>'accusedId')::integer, (p_case->>'otherPartyId')::integer], NULL);
 IF v_drawn && v_parties THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: a party cannot sit on the bench';
 END IF;
 IF EXISTS (SELECT 1 FROM unnest(v_eligible) AS e(id)
    WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.organization_id = p_org AND u.id = e.id)) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'gov_open_case: eligible names someone outside the org';
 END IF;
 IF EXISTS (SELECT 1 FROM public.users u
    WHERE u.organization_id = p_org AND u.id = ANY (v_eligible)
     AND (u.deleted_at IS NOT NULL OR u.departed_at IS NOT NULL)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bench_stale';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('gov_case:' || p_org::text, 0));
 IF EXISTS (SELECT 1 FROM public.government_cases c
    WHERE c.organization_id = p_org AND c.subject_key = v_key AND c.state = 'hearing') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'case_open';
 END IF;
 IF v_appeal IS NOT NULL AND EXISTS (SELECT 1 FROM public.government_cases c
    WHERE c.organization_id = p_org AND c.appeal_of_judgment_id = v_appeal) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'appeal_lodged';
 END IF;
 FOR v_seat IN SELECT b.s FROM jsonb_array_elements(p_draw->'bench') AS b(s) LOOP
  v_member := (v_seat->>'memberId')::integer;
  v_holder := (v_seat->>'holderId')::bigint;
  v_position := NULL;
  SELECT h.position_id INTO v_position
   FROM public.government_position_holders h
   JOIN public.users u ON u.id = h.user_id AND u.organization_id = h.organization_id
   WHERE h.id = v_holder AND h.organization_id = p_org AND h.user_id = v_member
   AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now) AND u.deleted_at IS NULL
   FOR SHARE OF h;
  IF v_position IS NULL OR NOT EXISTS (SELECT 1 FROM public.government_positions p
    WHERE p.id = v_position AND p.organization_id = p_org AND p.can_judge AND p.archived_at IS NULL
     FOR SHARE) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bench_stale';
  END IF;
 END LOOP;
 v_year := extract(year FROM v_now AT TIME ZONE 'UTC')::smallint;
 SELECT coalesce(max(c.ref_seq), 0) + 1 INTO v_seq
  FROM public.government_cases c WHERE c.organization_id = p_org AND c.ref_year = v_year;
 INSERT INTO public.government_cases (
  organization_id, ref_year, ref_seq, kind, mode, state, basis, referred_by_id, putter_id, accused_id, other_party_id,
  order_id, election_id, holder_id, hr_case_id, conduct_record_id, appeal_of_judgment_id, subject_key, allegation,
  links, in_game, hearing_closed, turn, turn_due_at, opened_at, lapse_due_at)
 VALUES (
  p_org, v_year, v_seq, p_case->>'kind', v_mode, 'hearing', p_case->>'basis', (p_case->>'referredById')::integer,
  (p_case->>'putterId')::integer, (p_case->>'accusedId')::integer, (p_case->>'otherPartyId')::integer,
  (p_case->>'orderId')::uuid, (p_case->>'electionId')::bigint, (p_case->>'holderId')::bigint,
  (p_case->>'hrCaseId')::uuid, (p_case->>'conductRecordId')::integer, v_appeal, v_key, p_case->>'allegation',
  coalesce(p_case->'links', '[]'::jsonb), (p_case->>'inGame')::boolean, coalesce((p_case->>'hearingClosed')::boolean, false),
  1, v_now + interval '72 hours', v_now, v_now + interval '30 days')
 RETURNING id INTO v_case;
 INSERT INTO public.government_case_draws (organization_id, case_id, draw_no, reason, eligible, drawn, recused_count, drawn_at)
 VALUES (p_org, v_case, 1, 'opening', v_eligible, v_drawn, coalesce((p_draw->>'recusedCount')::integer, 0), v_now)
 RETURNING id INTO v_draw;
 INSERT INTO public.government_case_bench (organization_id, case_id, member_id, position_id, holder_id, draw_id, seated_at)
 SELECT p_org, v_case, (b.s->>'memberId')::integer, h.position_id, h.id, v_draw, v_now
  FROM jsonb_array_elements(p_draw->'bench') AS b(s)
  JOIN public.government_position_holders h ON h.id = (b.s->>'holderId')::bigint AND h.organization_id = p_org;
 RETURN jsonb_build_object('caseId', v_case, 'refYear', v_year, 'refSeq', v_seq, 'drawId', v_draw, 'drawn', to_jsonb(v_drawn));
END
$$;

CREATE FUNCTION gov_restructure(p_org uuid, p_actor int, p_base jsonb, p_plan jsonb, p_adopt_tabs text[] DEFAULT NULL::text[]) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := now();
 v_type text;
 v_offices bigint[];
 v_seats bigint[];
 v_base_offices bigint[];
 v_base_seats bigint[];
 v_cancelled bigint[];
 v_ended integer := 0;
 v_lapsed integer := 0;
 v_branch jsonb;
 v_pos jsonb;
 v_branch_id bigint;
 v_pos_id bigint;
 v_new_branches bigint[] := '{}';
 v_new_offices bigint[] := '{}';
BEGIN
 IF p_org IS NULL OR p_actor IS NULL OR p_base IS NULL OR p_plan IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_plan';
 END IF;
 PERFORM 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_a_member';
 END IF;
 v_type := p_plan->>'type';
 IF v_type IS NULL OR v_type !~ '^[a-z_]{1,40}$'
  OR jsonb_typeof(p_plan->'branches') IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_plan->'branches') > 20
  OR (p_plan ? 'name' AND coalesce(char_length(btrim(p_plan->>'name')), 0) NOT BETWEEN 1 AND 80)
  OR (p_plan ? 'description' AND jsonb_typeof(p_plan->'description') NOT IN ('string', 'null'))
  OR char_length(coalesce(p_plan->>'description', '')) > 2000 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_plan';
 END IF;
 IF EXISTS (
  SELECT 1 FROM jsonb_array_elements(p_plan->'branches') AS b
   WHERE jsonb_typeof(b) IS DISTINCT FROM 'object'
   OR coalesce(char_length(btrim(b->>'name')), 0) NOT BETWEEN 1 AND 80
   OR coalesce(b->>'branch_type', '') NOT IN ('Executive', 'Legislative', 'Judicial', 'Custom')
   OR char_length(coalesce(b->>'icon', '')) > 80
   OR coalesce(b->>'sort_order', '0') !~ '^[0-9]{1,5}$'
   OR jsonb_typeof(coalesce(b->'positions', '[]'::jsonb)) IS DISTINCT FROM 'array'
   OR jsonb_array_length(coalesce(b->'positions', '[]'::jsonb)) > 30
 ) OR EXISTS (
  SELECT 1 FROM jsonb_array_elements(p_plan->'branches') AS b,
      jsonb_array_elements(coalesce(b->'positions', '[]'::jsonb)) AS p
   WHERE jsonb_typeof(p) IS DISTINCT FROM 'object'
   OR coalesce(char_length(btrim(p->>'name')), 0) NOT BETWEEN 1 AND 80
   OR coalesce(p->>'fill_method', '') NOT IN ('Appointed', 'Elected', 'Hereditary', 'Merit')
   OR coalesce(p->>'max_holders', '') !~ '^[1-9][0-9]?$|^100$'
   OR (p->>'term_length_days' IS NOT NULL AND p->>'term_length_days' !~ '^[1-9][0-9]{0,3}$')
   OR char_length(coalesce(p->>'icon', '')) > 80
   OR coalesce(p->>'sort_order', '0') !~ '^[0-9]{1,5}$'
   OR coalesce(p->>'can_propose_legislation', 'false') NOT IN ('true', 'false')
   OR coalesce(p->>'can_vote_legislation', 'false') NOT IN ('true', 'false')
   OR coalesce(p->>'can_veto_legislation', 'false') NOT IN ('true', 'false')
   OR coalesce(p->>'can_call_elections', 'false') NOT IN ('true', 'false')
   OR coalesce(p->>'can_issue_orders', 'false') NOT IN ('true', 'false')
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_plan';
 END IF;
 IF jsonb_typeof(p_base->'offices') IS DISTINCT FROM 'array' OR jsonb_typeof(p_base->'seats') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stale_preview';
 END IF;
 IF jsonb_array_length(p_base->'offices') > 5000 OR jsonb_array_length(p_base->'seats') > 5000
  OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_base->'offices') AS x
     WHERE jsonb_typeof(x) NOT IN ('number', 'string') OR (x #>> '{}') !~ '^[1-9][0-9]{0,17}$')
  OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_base->'seats') AS x
     WHERE jsonb_typeof(x) NOT IN ('number', 'string') OR (x #>> '{}') !~ '^[1-9][0-9]{0,17}$') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_plan';
 END IF;
 IF p_adopt_tabs IS NOT NULL AND (
   coalesce(cardinality(p_adopt_tabs), 0) NOT BETWEEN 1 AND 6
  OR array_ndims(p_adopt_tabs) IS DISTINCT FROM 1
  OR array_position(p_adopt_tabs, NULL) IS NOT NULL
  OR NOT (p_adopt_tabs <@ ARRAY['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution']::text[])
  OR (SELECT count(DISTINCT t) FROM unnest(p_adopt_tabs) AS t) <> cardinality(p_adopt_tabs)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_plan';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('govrestructure:' || p_org::text, 0));
 SELECT coalesce(array_agg(l.id ORDER BY l.id), '{}') INTO v_offices
  FROM (SELECT p.id FROM public.government_positions p
    WHERE p.organization_id = p_org AND p.archived_at IS NULL
    ORDER BY p.id
    FOR NO KEY UPDATE) l;
 SELECT coalesce(array_agg(h.id ORDER BY h.id), '{}') INTO v_seats
  FROM public.government_position_holders h
  WHERE h.organization_id = p_org AND h.position_id = ANY (v_offices)
  AND h.ended_at IS NULL AND (h.term_ends_at IS NULL OR h.term_ends_at > v_now);
 SELECT coalesce(array_agg(x::bigint ORDER BY x::bigint), '{}') INTO v_base_offices
  FROM jsonb_array_elements_text(p_base->'offices') AS x;
 SELECT coalesce(array_agg(x::bigint ORDER BY x::bigint), '{}') INTO v_base_seats
  FROM jsonb_array_elements_text(p_base->'seats') AS x;
 IF v_base_offices IS DISTINCT FROM v_offices OR v_base_seats IS DISTINCT FROM v_seats THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stale_preview';
 END IF;
 IF EXISTS (SELECT 1 FROM public.government_legislation l WHERE l.organization_id = p_org AND l.status = 'Voting')
  OR EXISTS (SELECT 1 FROM public.government_motions m WHERE m.organization_id = p_org AND m.status IN ('Open', 'Voting'))
  OR EXISTS (SELECT 1 FROM public.government_elections e WHERE e.organization_id = p_org AND e.status IN ('Voting', 'Counting', 'Counted')) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'restructure_busy';
 END IF;
 IF EXISTS (
  SELECT 1 FROM public.government_election_candidates c
   JOIN public.government_elections e ON e.id = c.election_id AND e.organization_id = c.organization_id
   WHERE c.organization_id = p_org AND c.user_id = p_actor AND c.withdrawn_at IS NULL
   AND e.status IN ('Draft', 'Candidacy') AND e.position_id = ANY (v_offices)
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'restructure_candidate';
 END IF;
 UPDATE public.government_position_holders h
  SET ended_at = v_now, end_reason = 'restructured'
  WHERE h.id = ANY (v_seats) AND h.organization_id = p_org AND h.ended_at IS NULL;
 GET DIAGNOSTICS v_ended = ROW_COUNT;
 UPDATE public.government_position_holders h
  SET ended_at = h.term_ends_at, end_reason = 'term_ended'
  WHERE h.organization_id = p_org AND h.position_id = ANY (v_offices)
  AND h.ended_at IS NULL AND h.term_ends_at IS NOT NULL AND h.term_ends_at <= v_now;
 GET DIAGNOSTICS v_lapsed = ROW_COUNT;
 WITH c AS (
  UPDATE public.government_elections e
   SET status = 'Cancelled', conclusion_reason = 'Government restructured', concluded_at = v_now,
    ended_by = 'user:' || p_actor::text, updated_at = v_now
   WHERE e.organization_id = p_org AND e.position_id = ANY (v_offices) AND e.status IN ('Draft', 'Candidacy')
  RETURNING e.id
 )
 SELECT coalesce(array_agg(c.id ORDER BY c.id), '{}') INTO v_cancelled FROM c;
 UPDATE public.government_positions p
  SET archived_at = v_now, archived_by_id = p_actor
  WHERE p.organization_id = p_org AND p.id = ANY (v_offices);
 UPDATE public.government_branches b
  SET archived_at = v_now
  WHERE b.organization_id = p_org AND b.archived_at IS NULL;
 FOR v_branch IN SELECT b FROM jsonb_array_elements(p_plan->'branches') AS b LOOP
  INSERT INTO public.government_branches (organization_id, name, branch_type, icon, sort_order)
  VALUES (p_org, btrim(v_branch->>'name'), v_branch->>'branch_type', NULLIF(v_branch->>'icon', ''),
    coalesce((v_branch->>'sort_order')::integer, 0))
  RETURNING id INTO v_branch_id;
  v_new_branches := v_new_branches || v_branch_id;
  FOR v_pos IN SELECT p FROM jsonb_array_elements(coalesce(v_branch->'positions', '[]'::jsonb)) AS p LOOP
   INSERT INTO public.government_positions
     (organization_id, branch_id, name, fill_method, term_length_days, max_holders, icon, sort_order,
     permissions_granted, can_propose_legislation, can_vote_legislation, can_veto_legislation,
     can_call_elections, can_issue_orders)
   VALUES (p_org, v_branch_id, btrim(v_pos->>'name'), v_pos->>'fill_method', (v_pos->>'term_length_days')::integer,
     (v_pos->>'max_holders')::integer, NULLIF(v_pos->>'icon', ''), coalesce((v_pos->>'sort_order')::integer, 0),
     '{}', coalesce((v_pos->>'can_propose_legislation')::boolean, false),
     coalesce((v_pos->>'can_vote_legislation')::boolean, false),
     coalesce((v_pos->>'can_veto_legislation')::boolean, false),
     coalesce((v_pos->>'can_call_elections')::boolean, false),
     coalesce((v_pos->>'can_issue_orders')::boolean, false))
   RETURNING id INTO v_pos_id;
   v_new_offices := v_new_offices || v_pos_id;
  END LOOP;
 END LOOP;
 INSERT INTO public.government_configs AS g (organization_id, government_type, name, description, tabs, updated_at)
 VALUES (p_org, v_type, coalesce(btrim(p_plan->>'name'), 'Government'), p_plan->>'description', p_adopt_tabs, v_now)
 ON CONFLICT (organization_id) DO UPDATE
  SET government_type = EXCLUDED.government_type,
   name = CASE WHEN p_plan ? 'name' THEN EXCLUDED.name ELSE g.name END,
   description = CASE WHEN p_plan ? 'description' THEN EXCLUDED.description ELSE g.description END,
   tabs = CASE WHEN p_adopt_tabs IS NULL THEN g.tabs ELSE p_adopt_tabs END,
   updated_at = v_now;
 RETURN jsonb_build_object(
  'cancelledElections', to_jsonb(v_cancelled),
  'endedSeats', v_ended,
  'lapsedSeats', v_lapsed,
  'archivedOffices', cardinality(v_offices),
  'branches', to_jsonb(v_new_branches),
  'offices', to_jsonb(v_new_offices)
 );
END
$$;

CREATE FUNCTION hr_raise_sensitivity(p_org uuid, p_case uuid, p_tier text, p_named int[], p_actor int, p_reason text) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_old text;
 v_owner integer;
 v_keep integer[];
 v_removed integer[];
 v_names text;
 v_actor text;
 v_word text;
BEGIN
 IF p_org IS NULL OR p_case IS NULL OR p_tier IS NULL OR p_actor IS NULL OR p_reason IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'hr_raise_sensitivity: p_org, p_case, p_tier, p_actor and p_reason are required';
 END IF;
 IF p_tier NOT IN ('routine', 'restricted', 'sealed') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'unknown_tier';
 END IF;
 IF char_length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'reason_required';
 END IF;
 SELECT a.sensitivity, a.assigned_recruiter_id INTO v_old, v_owner
  FROM public.hr_applications a
  WHERE a.organization_id = p_org AND a.id = p_case
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'case_not_found';
 END IF;
 IF array_position(ARRAY['routine', 'restricted', 'sealed'], p_tier) <= array_position(ARRAY['routine', 'restricted', 'sealed'], v_old) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_a_raise';
 END IF;
 SELECT COALESCE(NULLIF(btrim(u.display_name), ''), u.name) INTO v_actor
  FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org;
 IF NOT FOUND OR EXISTS (
  SELECT 1 FROM unnest(COALESCE(p_named, ARRAY[]::integer[])) AS n(uid)
   WHERE n.uid IS NULL OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = n.uid AND u.organization_id = p_org)
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_in_org';
 END IF;
 UPDATE public.hr_applications a SET sensitivity = p_tier WHERE a.organization_id = p_org AND a.id = p_case;
 IF p_tier = 'sealed' THEN
  v_keep := array_remove(COALESCE(p_named, ARRAY[]::integer[]) || v_owner, NULL);
  WITH pruned AS (
   UPDATE public.hr_case_access x
    SET removed_at = now(), removed_by = p_actor, removed_reason = 'Removed when the case was sealed'
    WHERE x.organization_id = p_org AND x.case_id = p_case AND x.removed_at IS NULL
    AND NOT (x.user_id = ANY (v_keep))
   RETURNING x.user_id
  )
  SELECT array_agg(pr.user_id ORDER BY pr.user_id) INTO v_removed FROM pruned pr;
  SELECT string_agg(COALESCE(NULLIF(btrim(u.display_name), ''), u.name), ', ' ORDER BY u.id) INTO v_names
   FROM public.users u WHERE u.id = ANY (COALESCE(v_removed, ARRAY[]::integer[]));
 END IF;
 v_word := CASE p_tier WHEN 'sealed' THEN 'Sealed' ELSE 'Restricted' END;
 INSERT INTO public.hr_application_logs (organization_id, application_id, user_id, action_type, message, entry_kind, internal)
 VALUES (p_org, p_case, p_actor, 'sensitivity',
   v_word || ' by ' || COALESCE(v_actor, 'a member') || '. Reason: ' || btrim(p_reason)
   || CASE WHEN v_names IS NOT NULL THEN ' Removed from the case by ' || COALESCE(v_actor, 'a member') || ': ' || v_names || '.' ELSE '' END,
   'system', true);
 RETURN p_tier;
END
$$;

CREATE FUNCTION hr_record_finding(p_org uuid, p_case uuid, p_outcome text, p_reason text, p_shown text, p_decided_by int, p_sanctions jsonb, p_base_stage text) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_kind text;
 v_stage text;
 v_outcome text;
 v_subject integer;
 v_items jsonb := COALESCE(p_sanctions, '[]'::jsonb);
 v_item jsonb;
 v_key text;
 v_skind text;
 v_mode text;
 v_params jsonb;
 v_type text := 'Observation';
 v_conduct integer;
 v_susp uuid;
 v_holder bigint;
 v_state text;
 v_aid uuid;
 v_keys text[] := ARRAY[]::text[];
 v_susps uuid[] := ARRAY[]::uuid[];
 v_actions uuid[] := ARRAY[]::uuid[];
BEGIN
 IF p_org IS NULL OR p_case IS NULL OR p_outcome IS NULL OR p_reason IS NULL OR p_decided_by IS NULL OR p_base_stage IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'hr_record_finding: p_org, p_case, p_outcome, p_reason, p_decided_by and p_base_stage are required';
 END IF;
 IF p_outcome NOT IN ('upheld', 'not_upheld', 'upheld_no_sanction') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'not_a_finding';
 END IF;
 IF char_length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'reason_required';
 END IF;
 IF jsonb_typeof(v_items) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions';
 END IF;
 IF p_outcome <> 'upheld' AND jsonb_array_length(v_items) > 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'sanctions_need_upheld';
 END IF;
 SELECT a.kind, a.ladder_stage, a.outcome, a.subject_user_id INTO v_kind, v_stage, v_outcome, v_subject
  FROM public.hr_applications a
  WHERE a.organization_id = p_org AND a.id = p_case
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'case_not_found';
 END IF;
 IF v_kind <> 'conduct' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_a_conduct_case';
 END IF;
 IF v_outcome IS NOT NULL OR v_stage IS DISTINCT FROM p_base_stage OR v_stage = 'with_court' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stale_stage';
 END IF;
 IF v_subject IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'no_subject';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_decided_by AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_in_org';
 END IF;
 FOR v_item IN SELECT e.value FROM jsonb_array_elements(v_items) AS e LOOP
  IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions';
  END IF;
  v_key := v_item ->> 'key';
  v_skind := v_item ->> 'kind';
  v_mode := v_item ->> 'mode';
  v_params := COALESCE(v_item -> 'params', '{}'::jsonb);
  IF v_key IS NULL OR v_key !~ '^[a-z0-9][a-z0-9_:.-]{0,63}$' OR v_key = ANY (v_keys) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions', DETAIL = 'key';
  END IF;
  v_keys := v_keys || v_key;
  IF v_skind IN ('order_revoke', 'election_void', 'reseat', 'ban_review', 'rank_restore', 'fine_refund') THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'court_only';
  END IF;
  IF v_skind IS NULL OR v_skind NOT IN ('conduct', 'fine', 'suspension', 'seat_removal', 'rank_demotion', 'unit_transfer', 'org_removal')
   OR v_mode IS NULL OR v_mode NOT IN ('does', 'owes') OR jsonb_typeof(v_params) <> 'object' THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions', DETAIL = 'kind';
  END IF;
  IF v_skind = 'org_removal' AND v_mode <> 'owes' THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'org_removal_owed';
  END IF;
  IF v_skind = 'conduct' THEN
   IF (v_params ->> 'type') IS NULL OR (v_params ->> 'type') NOT IN ('Observation', 'Counseling', 'Warning', 'Infraction') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions', DETAIL = 'conduct_type';
   END IF;
   v_type := v_params ->> 'type';
  END IF;
  IF v_skind = 'suspension' AND ((v_params ->> 'privilege') IS NULL OR (v_params ->> 'privilege') NOT IN ('kit', 'marketplace_listing', 'hull_loan')) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions', DETAIL = 'privilege';
  END IF;
  IF v_skind = 'seat_removal' AND ((v_params ->> 'holder_id') IS NULL OR (v_params ->> 'holder_id') !~ '^[0-9]{1,18}$') THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_sanctions', DETAIL = 'holder';
  END IF;
 END LOOP;
 UPDATE public.hr_applications a
  SET outcome = p_outcome, outcome_reason = btrim(p_reason), outcome_shown = NULLIF(btrim(p_shown), ''),
   decided_by = p_decided_by, decided_at = now(), ladder_stage = 'finding',
   stage_entered_at = CASE WHEN a.ladder_stage = 'finding' THEN a.stage_entered_at ELSE now() END
  WHERE a.organization_id = p_org AND a.id = p_case;
 IF p_outcome IN ('upheld', 'upheld_no_sanction') THEN
  INSERT INTO public.conduct_records (organization_id, user_id, type, reason, entered_by_id, case_id)
  VALUES (p_org, v_subject, v_type::public.conduct_record_type, btrim(p_reason), p_decided_by, p_case)
  RETURNING id INTO v_conduct;
 END IF;
 FOR v_item IN SELECT e.value FROM jsonb_array_elements(v_items) AS e LOOP
  v_key := v_item ->> 'key';
  v_skind := v_item ->> 'kind';
  v_mode := v_item ->> 'mode';
  v_params := COALESCE(v_item -> 'params', '{}'::jsonb);
  v_susp := NULL;
  v_holder := NULL;
  v_state := CASE WHEN v_mode = 'owes' THEN 'owed' ELSE 'due' END;
  IF v_skind = 'conduct' THEN
   v_state := 'done';
  ELSIF v_skind = 'suspension' THEN
   INSERT INTO public.member_suspensions (organization_id, user_id, privilege, ends_at, source, source_id, created_by)
   VALUES (p_org, v_subject, v_params ->> 'privilege', (v_params ->> 'ends_at')::timestamptz, 'hr_case', p_case, p_decided_by)
   RETURNING id INTO v_susp;
   v_susps := v_susps || v_susp;
   v_state := 'done';
  ELSIF v_skind = 'seat_removal' THEN
   v_holder := (v_params ->> 'holder_id')::bigint;
   IF NOT EXISTS (SELECT 1 FROM public.government_position_holders h
       WHERE h.organization_id = p_org AND h.id = v_holder AND h.user_id = v_subject) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_in_org';
   END IF;
  END IF;
  INSERT INTO public.sanction_actions (organization_id, target_user_id, source, hr_case_id, item_key, kind, mode, state,
            holder_id, params, conduct_id, suspension_id, created_by)
  VALUES (p_org, v_subject, 'hr_case', p_case, v_key, v_skind, v_mode, v_state, v_holder, v_params,
    CASE WHEN v_skind = 'conduct' THEN v_conduct END, v_susp, p_decided_by)
  RETURNING id INTO v_aid;
  v_actions := v_actions || v_aid;
 END LOOP;
 INSERT INTO public.hr_application_logs (organization_id, application_id, user_id, action_type, message, entry_kind, internal)
 VALUES (p_org, p_case, p_decided_by, 'finding',
   'Finding recorded: ' || CASE p_outcome WHEN 'upheld' THEN 'upheld' WHEN 'not_upheld' THEN 'not upheld'
             ELSE 'upheld, no sanction' END || '.',
   'decision', true);
 RETURN jsonb_build_object('conductId', v_conduct, 'suspensionIds', to_jsonb(v_susps), 'sanctionIds', to_jsonb(v_actions));
END
$$;

CREATE FUNCTION hr_set_pipeline(p_org uuid, p_stages jsonb, p_base_version int) RETURNS TABLE(id uuid, name text, stage_type text, "position" int, due_days int) LANGUAGE plpgsql SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
 v_version integer;
 v_n integer;
 v_item jsonb;
 v_ord integer;
 v_id uuid;
 v_name text;
 v_type text;
 v_due integer;
 v_ids uuid[] := ARRAY[]::uuid[];
 v_names text[] := ARRAY[]::text[];
BEGIN
 IF p_org IS NULL OR p_stages IS NULL OR p_base_version IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'hr_set_pipeline: p_org, p_stages and p_base_version are required';
 END IF;
 INSERT INTO public.hr_settings (organization_id) VALUES (p_org) ON CONFLICT (organization_id) DO NOTHING;
 SELECT s.pipeline_version INTO v_version FROM public.hr_settings s WHERE s.organization_id = p_org FOR UPDATE;
 IF v_version IS DISTINCT FROM p_base_version THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stale_list';
 END IF;
 IF jsonb_typeof(p_stages) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'not_a_list';
 END IF;
 v_n := jsonb_array_length(p_stages);
 IF v_n < 2 OR v_n > 10 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'stage_count';
 END IF;
 FOR v_item, v_ord IN SELECT e.value, e.ordinality::integer FROM jsonb_array_elements(p_stages) WITH ORDINALITY AS e LOOP
  IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'not_a_stage';
  END IF;
  v_name := btrim(v_item ->> 'name');
  v_type := v_item ->> 'stage_type';
  IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 40 THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'name';
  END IF;
  IF lower(v_name) = ANY (v_names) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'name_taken';
  END IF;
  v_names := v_names || lower(v_name);
  IF (v_ord = 1 AND v_type IS DISTINCT FROM 'review')
   OR (v_ord = v_n AND v_type IS DISTINCT FROM 'decision')
   OR (v_ord > 1 AND v_ord < v_n AND (v_type IS NULL OR v_type NOT IN ('screening', 'conversation', 'trial'))) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'stage_type';
  END IF;
  IF v_item ? 'due_days' AND jsonb_typeof(v_item -> 'due_days') <> 'null' THEN
   IF jsonb_typeof(v_item -> 'due_days') <> 'number' OR (v_item ->> 'due_days') !~ '^[0-9]{1,3}$'
    OR (v_item ->> 'due_days')::integer NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'due_days';
   END IF;
  END IF;
  IF v_item ? 'id' AND jsonb_typeof(v_item -> 'id') <> 'null' THEN
   IF (v_item ->> 'id') !~ '^[0-9a-fA-F-]{36}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'stage_id';
   END IF;
   v_id := (v_item ->> 'id')::uuid;
   IF v_id = ANY (v_ids) OR NOT EXISTS (
    SELECT 1 FROM public.hr_pipeline_stages s WHERE s.organization_id = p_org AND s.id = v_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_pipeline', DETAIL = 'stage_id';
   END IF;
   v_ids := v_ids || v_id;
  END IF;
 END LOOP;
 IF EXISTS (
  SELECT 1 FROM public.hr_pipeline_stages s
   JOIN public.hr_applications a ON a.organization_id = s.organization_id AND a.stage_id = s.id
   WHERE s.organization_id = p_org AND NOT (s.id = ANY (v_ids))
   AND (a.outcome IS NULL OR a.outcome = 'on_hold')
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'stage_in_use';
 END IF;
 DELETE FROM public.hr_pipeline_stages s WHERE s.organization_id = p_org AND NOT (s.id = ANY (v_ids));
 FOR v_item, v_ord IN SELECT e.value, e.ordinality::integer FROM jsonb_array_elements(p_stages) WITH ORDINALITY AS e LOOP
  v_name := btrim(v_item ->> 'name');
  v_type := v_item ->> 'stage_type';
  v_due := CASE WHEN jsonb_typeof(v_item -> 'due_days') = 'number' THEN (v_item ->> 'due_days')::integer END;
  IF v_item ? 'id' AND jsonb_typeof(v_item -> 'id') <> 'null' THEN
   UPDATE public.hr_pipeline_stages s
    SET name = v_name, stage_type = v_type, position = v_ord, due_days = v_due, updated_at = now()
    WHERE s.organization_id = p_org AND s.id = (v_item ->> 'id')::uuid;
  ELSE
   INSERT INTO public.hr_pipeline_stages (organization_id, name, stage_type, position, due_days)
   VALUES (p_org, v_name, v_type, v_ord, v_due);
  END IF;
 END LOOP;
 UPDATE public.hr_settings s SET pipeline_version = s.pipeline_version + 1, updated_at = now() WHERE s.organization_id = p_org;
 RETURN QUERY
  SELECT s.id, s.name, s.stage_type, s.position, s.due_days
   FROM public.hr_pipeline_stages s
   WHERE s.organization_id = p_org
   ORDER BY s.position;
END
$$;

CREATE FUNCTION intel_advisory_reclassify(p_org uuid, p_advisory uuid, p_seen_level int, p_seen_markers int[], p_level int, p_markers int[], p_fields jsonb DEFAULT NULL::jsonb) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
 v_seen integer[] := ARRAY(SELECT DISTINCT m FROM unnest(coalesce(p_seen_markers, '{}'::integer[])) AS m WHERE m IS NOT NULL ORDER BY m);
 v_next integer[] := ARRAY(SELECT DISTINCT m FROM unnest(coalesce(p_markers, '{}'::integer[])) AS m WHERE m IS NOT NULL ORDER BY m);
 v_level integer;
 v_closed timestamptz;
 v_feed uuid;
 v_now integer[];
 v_key text;
BEGIN
 IF p_org IS NULL OR p_advisory IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'intel_advisory_reclassify: p_org and p_advisory are required';
 END IF;
 IF p_seen_level IS NULL OR p_level IS NULL OR p_level < 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_advisory_reclassify: the judged level, and a level of 0 or more, are required';
 END IF;
 IF jsonb_typeof(v_fields) <> 'object' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_advisory_reclassify: p_fields is an object';
 END IF;
 FOR v_key IN SELECT jsonb_object_keys(v_fields) LOOP
  IF v_key NOT IN ('severity', 'action', 'reason', 'instruction', 'review_due_at', 'review_flagged_at') THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_advisory_reclassify: ' || v_key || ' is not a field it writes';
  END IF;
 END LOOP;
 SELECT w.classification_level, w.closed_at, w.source_feed_id INTO v_level, v_closed, v_feed
  FROM public.warrants w
  WHERE w.id = p_advisory AND w.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'advisory_gone';
 END IF;
 IF v_feed IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'advisory_foreign';
 END IF;
 IF v_closed IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'advisory_closed';
 END IF;
 v_now := ARRAY(SELECT m.marker_id FROM public.warrant_limiting_markers m
     WHERE m.warrant_id = p_advisory AND m.organization_id = p_org ORDER BY m.marker_id);
 IF v_level IS DISTINCT FROM p_seen_level OR v_now IS DISTINCT FROM v_seen THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'advisory_moved';
 END IF;
 IF EXISTS (SELECT 1 FROM unnest(v_next) AS m
    WHERE NOT EXISTS (SELECT 1 FROM public.security_limiting_markers s WHERE s.id = m AND s.organization_id = p_org)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'marker_not_in_org';
 END IF;
 INSERT INTO public.warrant_limiting_markers (warrant_id, marker_id, organization_id)
 SELECT p_advisory, m, p_org FROM unnest(v_next) AS m
 ON CONFLICT DO NOTHING;
 DELETE FROM public.warrant_limiting_markers
  WHERE warrant_id = p_advisory AND organization_id = p_org AND NOT (marker_id = ANY (v_next));
 UPDATE public.warrants w SET
  classification_level = p_level,
  updated_at = now(),
  severity = CASE WHEN v_fields ? 'severity' THEN v_fields->>'severity' ELSE w.severity END,
  action = CASE WHEN v_fields ? 'action' THEN (v_fields->>'action')::public.warrant_action ELSE w.action END,
  reason = CASE WHEN v_fields ? 'reason' THEN v_fields->>'reason' ELSE w.reason END,
  instruction = CASE WHEN v_fields ? 'instruction' THEN v_fields->>'instruction' ELSE w.instruction END,
  review_due_at = CASE WHEN v_fields ? 'review_due_at' THEN (v_fields->>'review_due_at')::timestamptz ELSE w.review_due_at END,
  review_flagged_at = CASE WHEN v_fields ? 'review_flagged_at' THEN (v_fields->>'review_flagged_at')::timestamptz ELSE w.review_flagged_at END
  WHERE w.id = p_advisory AND w.organization_id = p_org;
 RETURN p_advisory;
END
$$;

CREATE FUNCTION intel_index_page(p_org uuid, p_viewer int, p_level int, p_markers int[], p_bypass bool, p_board bool, p_now timestamptz DEFAULT NULL::timestamptz, p_q text DEFAULT NULL, p_words text[] DEFAULT NULL::text[], p_kind text DEFAULT NULL, p_tag text DEFAULT NULL, p_advisory bool DEFAULT NULL::bool, p_decaying bool DEFAULT NULL::bool, p_source text DEFAULT NULL, p_place bigint DEFAULT NULL::bigint, p_after_rank int DEFAULT NULL::int, p_after_last timestamptz DEFAULT NULL::timestamptz, p_after_id uuid DEFAULT NULL::uuid, p_limit int DEFAULT NULL::int) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
 v_level integer := greatest(coalesce(p_level, 0), 0);
 v_held integer[] := array_remove(coalesce(p_markers, '{}'::integer[]), NULL);
 v_bypass boolean := coalesce(p_bypass, false);
 v_board boolean := coalesce(p_board, false);
 v_q text;
 v_words text[] := ARRAY['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted', 'not_checked'];
 v_result jsonb;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'intel_index_page: p_org is required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_index_page: p_now is the server clock';
 END IF;
 IF p_kind IS NOT NULL AND p_kind NOT IN ('person', 'org') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_index_page: unknown kind';
 END IF;
 IF p_source IS NOT NULL AND p_source NOT IN ('own', 'foreign') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_index_page: unknown source';
 END IF;
 IF p_words IS NOT NULL AND NOT (p_words <@ v_words) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_index_page: unknown word';
 END IF;
 IF (p_after_rank IS NULL) <> (p_after_id IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_index_page: a cursor needs its rank and its id';
 END IF;
 v_q := nullif(lower(btrim(coalesce(p_q, ''))), '');
 IF v_q IS NOT NULL THEN
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
 END IF;
 WITH blocked AS (
  SELECT t.partner_organization_id AS org_id, t.feed_id
   FROM public.intel_source_tiers t
   WHERE t.organization_id = p_org AND t.tier = 'blocked'
 ),
 recs AS (
  SELECT r.id, r.subject_id, r.record_kind, r.origin, r.review_state, r.created_at,
    coalesce(r.occurred_at, r.created_at) AS seen_at,
    r.created_by_id, r.tags, r.platform_location_id,
    coalesce(r.source_organization_id::text, f.partner_organization_id::text, r.source_feed_id::text) AS source_key,
    (v_bypass
    OR (p_viewer IS NOT NULL AND r.created_by_id = p_viewer)
    OR (coalesce(r.classification_level, 0) <= v_level
     AND NOT EXISTS (SELECT 1 FROM public.intel_report_limiting_markers m
          WHERE m.report_id = r.id AND NOT (m.marker_id = ANY (v_held))))) AS cleared
   FROM public.intel_reports r
   LEFT JOIN public.trusted_intel_feeds f ON f.id = r.source_feed_id AND f.organization_id = r.organization_id
   WHERE r.organization_id = p_org
   AND (r.record_kind <> 'decision' OR v_board)
   AND (r.origin <> 'ext'
    OR NOT EXISTS (SELECT 1 FROM blocked b
        WHERE (b.feed_id IS NOT NULL AND b.feed_id = r.source_feed_id)
         OR (b.org_id IS NOT NULL AND (b.org_id = r.source_organization_id OR b.org_id = f.partner_organization_id))))
 ),
 advs AS (
  SELECT w.id, w.subject_id, w.created_at, w.source_feed_id,
    (w.closed_at IS NULL
    AND (w.severity = 'notice' OR w.classification_level > 0
      OR EXISTS (SELECT 1 FROM public.warrant_limiting_markers c WHERE c.warrant_id = w.id)
      OR w.status::text IN ('Active', 'Standing'))) AS is_open,
    (v_bypass
    OR (p_viewer IS NOT NULL AND w.issued_by = p_viewer AND w.source_feed_id IS NULL)
    OR (w.classification_level <= v_level
     AND NOT EXISTS (SELECT 1 FROM public.warrant_limiting_markers m
          WHERE m.warrant_id = w.id AND NOT (m.marker_id = ANY (v_held))))) AS cleared
   FROM public.warrants w
   LEFT JOIN public.trusted_intel_feeds f ON f.id = w.source_feed_id AND f.organization_id = w.organization_id
   WHERE w.organization_id = p_org
   AND w.subject_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM blocked b
       WHERE (b.feed_id IS NOT NULL AND b.feed_id = w.source_feed_id)
        OR (b.org_id IS NOT NULL AND b.org_id = f.partner_organization_id))
 ),
 rec_agg AS (
  SELECT r.subject_id,
    count(*) FILTER (WHERE r.cleared) AS n_records,
    count(*) FILTER (WHERE r.cleared AND r.record_kind <> 'decision') AS n_listing,
    count(*) FILTER (WHERE NOT r.cleared AND r.record_kind <> 'decision') AS n_withheld,
    max(r.seen_at) FILTER (WHERE r.cleared) AS last_at,
    coalesce(bool_or(r.cleared AND r.origin = 'ext'), false) AS has_foreign,
    coalesce(bool_or(r.cleared AND r.origin <> 'ext' AND r.record_kind <> 'decision'), false) AS has_own,
    coalesce(bool_or(r.cleared AND p_tag IS NOT NULL AND p_tag = ANY (r.tags)), false) AS has_tag,
    coalesce(bool_or(r.cleared AND p_place IS NOT NULL AND r.platform_location_id = p_place), false) AS has_place
   FROM recs r
   WHERE r.subject_id IS NOT NULL
   GROUP BY r.subject_id
 ),
 adv_agg AS (
  SELECT a.subject_id,
    count(*) FILTER (WHERE a.cleared) AS n_cleared,
    count(*) FILTER (WHERE NOT a.cleared) AS n_withheld,
    max(a.created_at) FILTER (WHERE a.cleared) AS last_at,
    coalesce(bool_or(a.cleared AND a.is_open), false) AS has_open,
    coalesce(bool_or(a.cleared AND a.source_feed_id IS NOT NULL), false) AS has_foreign,
    coalesce(bool_or(a.cleared AND a.source_feed_id IS NULL), false) AS has_own
   FROM advs a
   GROUP BY a.subject_id
 ),
 base AS (
  SELECT s.id, s.kind, s.handle, s.handle_key,
    coalesce(ra.n_listing, 0) + coalesce(aa.n_cleared, 0) AS n_listing,
    coalesce(ra.n_withheld, 0) + coalesce(aa.n_withheld, 0) AS n_withheld,
    coalesce(ra.n_records, 0) AS n_records,
    greatest(ra.last_at, aa.last_at) AS last_at,
    coalesce(ra.has_tag, false) AS has_tag,
    coalesce(ra.has_place, false) AS has_place,
    coalesce(aa.has_open, false) AS has_open,
    (coalesce(ra.has_own, false) OR coalesce(aa.has_own, false)) AS has_own,
    (coalesce(ra.has_foreign, false) OR coalesce(aa.has_foreign, false)) AS has_foreign,
    st.override_word,
    pw.path_word,
    CASE WHEN st.subject_id IS NULL THEN NULL ELSE coalesce(st.override_word, pw.path_word) END AS raw_word,
    (SELECT min(u.at) FROM unnest(st.decay_words, st.decay_at) AS u(w, at)
     WHERE u.at > v_now
     AND (CASE WHEN NOT v_board AND u.w IN ('clear', 'trusted') THEN 'unknown' ELSE u.w END)
      IS DISTINCT FROM (CASE WHEN NOT v_board AND pw.path_word IN ('clear', 'trusted') THEN 'unknown' ELSE pw.path_word END)) AS next_at,
    st.confidence,
    (st.subject_id IS NOT NULL AND (v_bypass OR (st.max_level <= v_level AND st.markers <@ v_held))) AS clears_all
   FROM public.intel_subjects s
   LEFT JOIN rec_agg ra ON ra.subject_id = s.id
   LEFT JOIN adv_agg aa ON aa.subject_id = s.id
   LEFT JOIN public.intel_standings st ON st.subject_id = s.id AND st.organization_id = s.organization_id
   LEFT JOIN LATERAL (
    SELECT coalesce((SELECT u.w FROM unnest(st.decay_words, st.decay_at) AS u(w, at)
         WHERE u.at <= v_now ORDER BY u.at DESC LIMIT 1),
        st.decay_words[1]) AS path_word
   ) pw ON st.subject_id IS NOT NULL
   WHERE s.organization_id = p_org
 ),
 shown AS (
  SELECT b.*,
    w.word,
    array_position(v_words, w.word) AS rank,
    coalesce(b.last_at, '-infinity'::timestamptz) AS last_key,
    (b.clears_all AND b.override_word IS NULL AND b.next_at IS NOT NULL AND b.next_at <= v_now + interval '7 days') AS stale_soon
   FROM base b
   CROSS JOIN LATERAL (
    SELECT CASE WHEN b.raw_word IS NULL THEN 'not_checked'
       WHEN NOT v_board AND b.raw_word IN ('clear', 'trusted') THEN 'unknown'
       ELSE b.raw_word END AS word
   ) w
   WHERE b.n_listing > 0
 ),
 narrowed AS (
  SELECT x.* FROM shown x
   WHERE (v_q IS NULL OR x.handle_key LIKE '%' || v_q || '%')
   AND (p_kind IS NULL OR x.kind = p_kind)
   AND (p_tag IS NULL OR x.has_tag)
   AND (p_advisory IS NULL OR x.has_open = p_advisory)
   AND (p_decaying IS NULL OR x.stale_soon = p_decaying)
   AND (p_source IS NULL OR (p_source = 'own' AND x.has_own) OR (p_source = 'foreign' AND x.has_foreign))
   AND (p_place IS NULL OR x.has_place)
 ),
 filtered AS (
  SELECT y.* FROM narrowed y WHERE p_words IS NULL OR y.word = ANY (p_words)
 ),
 page AS (
  SELECT z.* FROM filtered z
   WHERE p_after_rank IS NULL
   OR z.rank > p_after_rank
   OR (z.rank = p_after_rank
    AND (z.last_key < coalesce(p_after_last, '-infinity'::timestamptz)
      OR (z.last_key = coalesce(p_after_last, '-infinity'::timestamptz) AND z.id > p_after_id)))
   ORDER BY z.rank, z.last_key DESC, z.id
   LIMIT v_limit + 1
 ),
 page_rows AS (
  SELECT p.*, row_number() OVER (ORDER BY p.rank, p.last_key DESC, p.id) AS n FROM page p
 ),
 queue AS (
  SELECT count(*) AS n, min(r.created_at) AS oldest
   FROM recs r
   WHERE r.cleared AND r.review_state = 'unverified' AND r.record_kind <> 'decision'
 ),
 week AS (
  SELECT count(*) AS n,
    count(DISTINCT r.created_by_id) FILTER (WHERE r.origin <> 'ext') AS members,
    count(DISTINCT r.source_key) FILTER (WHERE r.origin = 'ext') AS sources
   FROM recs r
   WHERE r.cleared AND r.record_kind <> 'decision'
   AND r.created_at > v_now - interval '7 days' AND r.created_at <= v_now
 )
 SELECT jsonb_build_object(
  'rows', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
      'id', pr.id,
      'kind', pr.kind,
      'handle', pr.handle,
      'word', CASE WHEN pr.word = 'not_checked' THEN NULL ELSE pr.word END,
      'rank', pr.rank,
      'confidence', CASE WHEN pr.clears_all THEN pr.confidence END,
      'clearsAll', pr.clears_all,
      'records', pr.n_records,
      'lastAt', pr.last_at,
      'openAdvisory', pr.has_open,
      'nextStepAt', CASE WHEN pr.clears_all AND pr.override_word IS NULL THEN pr.next_at END
     ) ORDER BY pr.n)
    FROM page_rows pr WHERE pr.n <= v_limit), '[]'::jsonb),
  'next', (SELECT jsonb_build_object('rank', pr.rank, 'last', pr.last_at, 'id', pr.id)
     FROM page_rows pr
     WHERE pr.n = v_limit AND EXISTS (SELECT 1 FROM page_rows more WHERE more.n > v_limit)),
  'counts', (SELECT jsonb_object_agg(cw.word, cw.n)
      FROM (SELECT v.word, (SELECT count(*) FROM narrowed nn WHERE nn.word = v.word) AS n
        FROM unnest(v_words) AS v(word)
       WHERE v_board OR v.word NOT IN ('clear', 'trusted')) cw),
  'figures', jsonb_build_object(
   'hostile', (SELECT count(*) FROM shown x WHERE x.word = 'hostile'),
   'underWatch', (SELECT count(*) FROM shown x WHERE x.word IN ('hostile', 'caution', 'watch')),
   'goingStale', (SELECT count(*) FROM shown x WHERE x.stale_soon),
   'total', (SELECT count(*) FROM shown),
   'awaiting', (SELECT q.n FROM queue q),
   'oldestAwaitingAt', (SELECT q.oldest FROM queue q),
   'filedWeek', (SELECT wk.n FROM week wk),
   'filedWeekMembers', (SELECT wk.members FROM week wk),
   'filedWeekSources', (SELECT wk.sources FROM week wk)
  ),
  'above', (SELECT count(*) FROM base b WHERE b.n_listing = 0 AND b.n_withheld > 0)
 ) INTO v_result;
 RETURN v_result;
END
$$;

CREATE FUNCTION intel_report_reclassify(p_org uuid, p_report uuid, p_mode text, p_seen_state text, p_seen_level int, p_seen_markers int[], p_level int, p_markers int[], p_fields jsonb DEFAULT NULL::jsonb, p_actor int DEFAULT NULL::int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
 v_seen integer[] := ARRAY(SELECT DISTINCT m FROM unnest(coalesce(p_seen_markers, '{}'::integer[])) AS m WHERE m IS NOT NULL ORDER BY m);
 v_next integer[] := ARRAY(SELECT DISTINCT m FROM unnest(coalesce(p_markers, '{}'::integer[])) AS m WHERE m IS NOT NULL ORDER BY m);
 v_state text;
 v_level integer;
 v_now integer[];
 v_key text;
BEGIN
 IF p_org IS NULL OR p_report IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'intel_report_reclassify: p_org and p_report are required';
 END IF;
 IF p_mode IS NULL OR p_mode NOT IN ('author', 'officer', 'accept') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_report_reclassify: unknown mode';
 END IF;
 IF p_seen_state IS NULL OR p_seen_level IS NULL OR p_level IS NULL OR p_level < 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_report_reclassify: the judged state and level, and a level of 0 or more, are required';
 END IF;
 IF p_mode = 'accept' AND p_actor IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_report_reclassify: an acceptance names its officer';
 END IF;
 IF jsonb_typeof(v_fields) <> 'object' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_report_reclassify: p_fields is an object';
 END IF;
 FOR v_key IN SELECT jsonb_object_keys(v_fields) LOOP
  IF v_key NOT IN ('summary', 'sureness', 'platform_location_id', 'place_text', 'occurred_at', 'tags', 'evidence_urls',
       'affiliated_org', 'suggested_level', 'subject_id', 'subject_type') THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'intel_report_reclassify: ' || v_key || ' is not a field it writes';
  END IF;
 END LOOP;
 SELECT r.review_state, r.classification_level INTO v_state, v_level
  FROM public.intel_reports r
  WHERE r.id = p_report AND r.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'report_gone';
 END IF;
 v_now := ARRAY(SELECT m.marker_id FROM public.intel_report_limiting_markers m WHERE m.report_id = p_report ORDER BY m.marker_id);
 IF p_mode IN ('author', 'accept') AND v_state <> 'unverified' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'report_decided';
 END IF;
 IF v_state IS DISTINCT FROM p_seen_state OR v_level IS DISTINCT FROM p_seen_level OR v_now IS DISTINCT FROM v_seen THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'report_moved';
 END IF;
 IF EXISTS (SELECT 1 FROM unnest(v_next) AS m
    WHERE NOT EXISTS (SELECT 1 FROM public.security_limiting_markers s WHERE s.id = m AND s.organization_id = p_org)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'marker_not_in_org';
 END IF;
 INSERT INTO public.intel_report_limiting_markers (report_id, marker_id)
 SELECT p_report, m FROM unnest(v_next) AS m
 ON CONFLICT DO NOTHING;
 DELETE FROM public.intel_report_limiting_markers
  WHERE report_id = p_report AND NOT (marker_id = ANY (v_next));
 UPDATE public.intel_reports r SET
  classification_level = p_level,
  review_state = CASE WHEN p_mode = 'accept' THEN 'accepted' ELSE r.review_state END,
  accepted_at = CASE WHEN p_mode = 'accept' THEN coalesce(p_now, now()) ELSE r.accepted_at END,
  accepted_by = CASE WHEN p_mode = 'accept' THEN p_actor ELSE r.accepted_by END,
  summary = CASE WHEN v_fields ? 'summary' THEN v_fields->>'summary' ELSE r.summary END,
  sureness = CASE WHEN v_fields ? 'sureness' THEN v_fields->>'sureness' ELSE r.sureness END,
  platform_location_id = CASE WHEN v_fields ? 'platform_location_id' THEN (v_fields->>'platform_location_id')::bigint ELSE r.platform_location_id END,
  place_text = CASE WHEN v_fields ? 'place_text' THEN v_fields->>'place_text' ELSE r.place_text END,
  occurred_at = CASE WHEN v_fields ? 'occurred_at' THEN (v_fields->>'occurred_at')::timestamptz ELSE r.occurred_at END,
  tags = CASE WHEN v_fields ? 'tags' THEN ARRAY(SELECT jsonb_array_elements_text(v_fields->'tags')) ELSE r.tags END,
  evidence_urls = CASE WHEN v_fields ? 'evidence_urls' THEN ARRAY(SELECT jsonb_array_elements_text(v_fields->'evidence_urls')) ELSE r.evidence_urls END,
  affiliated_org = CASE WHEN v_fields ? 'affiliated_org' THEN v_fields->>'affiliated_org' ELSE r.affiliated_org END,
  suggested_level = CASE WHEN v_fields ? 'suggested_level' THEN (v_fields->>'suggested_level')::integer ELSE r.suggested_level END,
  subject_id = CASE WHEN v_fields ? 'subject_id' THEN (v_fields->>'subject_id')::uuid ELSE r.subject_id END,
  subject_type = CASE WHEN v_fields ? 'subject_type' THEN (v_fields->>'subject_type')::public.intel_subject_type ELSE r.subject_type END
  WHERE r.id = p_report AND r.organization_id = p_org;
 RETURN p_report;
END
$$;

CREATE FUNCTION list_motion_voters(p_motion bigint, p_voters int[]) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
 v_open jsonb;
 v_votes integer;
 v_voters integer;
BEGIN
 SELECT value INTO v_open FROM public.settings WHERE key = 'open_secret_motions' FOR UPDATE;
 IF v_open IS NULL OR NOT v_open @> to_jsonb(p_motion) THEN
  RETURN 0;
 END IF;
 SELECT count(*) INTO v_votes FROM public.government_motion_votes WHERE motion_id = p_motion AND voter_hash ~ '^[0-9a-f]{64}$';
 SELECT count(*) INTO v_voters FROM public.users WHERE id = ANY (p_voters);
 IF v_voters > v_votes THEN
  RAISE EXCEPTION 'More voters than votes.';
 END IF;
 INSERT INTO public.government_motion_voter_registry (organization_id, motion_id, user_id)
 SELECT u.organization_id, p_motion, u.id FROM public.users u WHERE u.id = ANY (p_voters) ORDER BY random() ON CONFLICT DO NOTHING;
 UPDATE public.government_motion_votes SET voter_hash = replace(gen_random_uuid()::text, '-', '') WHERE motion_id = p_motion AND voter_hash ~ '^[0-9a-f]{64}$';
 IF v_open = jsonb_build_array(p_motion) THEN
  DELETE FROM public.settings WHERE key = 'open_secret_motions';
 ELSE
  UPDATE public.settings SET value = (SELECT jsonb_agg(x) FROM jsonb_array_elements(v_open) x WHERE x <> to_jsonb(p_motion)) WHERE key = 'open_secret_motions';
 END IF;
 RETURN v_votes - v_voters;
END;
$$;

CREATE FUNCTION logistics_era_counts(p_org uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_out jsonb;
BEGIN
 IF p_org IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'logistics_era_counts: an argument is missing';
 END IF;
 WITH kit AS (
  SELECT COALESCE((SELECT SUM(m.delta) FROM public.quartermaster_inventory_movements m WHERE m.inventory_id = i.id), 0) AS on_hand
   FROM public.quartermaster_inventory i
   WHERE i.organization_id = p_org
 ), stock AS (
  SELECT COALESCE((SELECT SUM(m.delta) FROM public.warehouse_movements m WHERE m.stock_id = w.id), 0) AS on_hand,
    upper(btrim(c.unit)) = 'SCU' AS scu
   FROM public.warehouse_stock w
   JOIN public.warehouse_catalog c ON c.id = w.catalog_id
   WHERE w.organization_id = p_org
 )
 SELECT jsonb_build_object(
  'era', COALESCE((SELECT max(e.number) FROM public.org_eras e WHERE e.organization_id = p_org), 1) + 1,
  'kit_lines', (SELECT count(*) FROM kit WHERE on_hand <> 0),
  'kit_units', (SELECT COALESCE(sum(on_hand), 0) FROM kit WHERE on_hand <> 0),
  'stock_lines', (SELECT count(*) FROM stock WHERE on_hand <> 0),
  'stock_units', (SELECT COALESCE(sum(on_hand), 0) FROM stock WHERE on_hand <> 0),
  'scu', (SELECT COALESCE(sum(on_hand), 0) FROM stock WHERE on_hand <> 0 AND scu),
  'issuances', (SELECT count(*) FROM public.quartermaster_issuances x WHERE x.organization_id = p_org AND x.status = 'active'),
  'withdrawals', (SELECT count(*) FROM public.warehouse_requests r WHERE r.organization_id = p_org AND r.status IN ('pending', 'approved')),
  'listings', (SELECT count(*) FROM public.marketplace_listings l
      WHERE l.organization_id = p_org AND l.status = 'active' AND (l.warehouse_stock_id IS NOT NULL OR l.qm_inventory_id IS NOT NULL))
 ) INTO v_out;
 RETURN v_out;
END
$$;

CREATE FUNCTION logistics_short(p_org uuid, p_kind text, p_limit int) RETURNS TABLE(ref_id bigint, place_id bigint, place_name text, catalog_id bigint, item_name text, unit text, held bigint, min_level int, total bigint) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 IF p_org IS NULL OR p_kind IS NULL OR p_limit IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'logistics_short: an argument is missing';
 END IF;
 IF p_kind NOT IN ('kit', 'commodity') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'logistics_short: unknown kind';
 END IF;
 IF p_limit < 1 OR p_limit > 1000 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'logistics_short: the limit is 1 to 1000';
 END IF;
 IF p_kind = 'kit' THEN
  RETURN QUERY
  WITH counted AS (
   SELECT l.id, l.location_id, l.catalog_id, l.custom_name, l.min_level,
     COALESCE((
      SELECT SUM(m.delta)
       FROM public.quartermaster_inventory_movements m
       JOIN public.quartermaster_inventory i ON i.id = m.inventory_id
      WHERE i.organization_id = p_org
       AND i.location_id = l.location_id
       AND NOT i.is_archived
       AND ((l.catalog_id IS NOT NULL AND i.catalog_id = l.catalog_id)
       OR (l.custom_name IS NOT NULL AND i.catalog_id IS NULL AND i.custom_name = l.custom_name))
     ), 0)::bigint AS on_hand
    FROM public.quartermaster_levels l
    JOIN public.quartermaster_locations p ON p.id = l.location_id AND p.archived_at IS NULL
    WHERE l.organization_id = p_org
  ), short AS (
   SELECT c.*, count(*) OVER () AS n
    FROM counted c
    WHERE c.on_hand < c.min_level
  )
  SELECT s.id, s.location_id, p.name, s.catalog_id, COALESCE(k.name, s.custom_name), NULL::text,
    s.on_hand, s.min_level, s.n
   FROM short s
   JOIN public.quartermaster_locations p ON p.id = s.location_id
   LEFT JOIN public.quartermaster_catalog k ON k.id = s.catalog_id
   ORDER BY (s.on_hand::numeric / s.min_level) ASC, (s.min_level - s.on_hand) DESC, s.id ASC
   LIMIT p_limit;
 ELSE
  RETURN QUERY
  WITH counted AS (
   SELECT w.id, w.location_id, w.catalog_id, w.min_level,
     COALESCE((
      SELECT SUM(m.delta) FROM public.warehouse_movements m WHERE m.stock_id = w.id
     ), 0)::bigint AS on_hand
    FROM public.warehouse_stock w
    JOIN public.quartermaster_locations p ON p.id = w.location_id AND p.archived_at IS NULL
    JOIN public.warehouse_catalog c ON c.id = w.catalog_id AND c.archived_at IS NULL
    WHERE w.organization_id = p_org AND w.min_level IS NOT NULL
  ), short AS (
   SELECT c.*, count(*) OVER () AS n
    FROM counted c
    WHERE c.on_hand < c.min_level
  )
  SELECT s.id, s.location_id, p.name, s.catalog_id, c.name, c.unit,
    s.on_hand, s.min_level, s.n
   FROM short s
   JOIN public.quartermaster_locations p ON p.id = s.location_id
   JOIN public.warehouse_catalog c ON c.id = s.catalog_id
   ORDER BY (s.on_hand::numeric / s.min_level) ASC, (s.min_level - s.on_hand) DESC, s.id ASC
   LIMIT p_limit;
 END IF;
END
$$;

CREATE FUNCTION logistics_start_era(p_org uuid, p_actor int, p_name text, p_expected jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_counts jsonb;
 v_era bigint;
 v_number integer;
 v_kit integer;
 v_stock integer;
 v_listings integer;
 v_holders integer[];
 v_wiped integer;
 v_denied uuid[];
 v_requesters integer[];
BEGIN
 IF p_org IS NULL OR p_actor IS NULL OR p_name IS NULL OR p_expected IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'logistics_start_era: an argument is missing';
 END IF;
 IF jsonb_typeof(p_expected) <> 'object' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'logistics_start_era: expected is not an object';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('logistics_era:' || p_org::text, 0));
 PERFORM 1 FROM public.warehouse_requests r
  WHERE r.organization_id = p_org AND r.status IN ('pending', 'approved') ORDER BY r.id FOR UPDATE;
 PERFORM 1 FROM public.quartermaster_inventory i WHERE i.organization_id = p_org ORDER BY i.id FOR UPDATE;
 PERFORM 1 FROM public.warehouse_stock w WHERE w.organization_id = p_org ORDER BY w.id FOR UPDATE;
 v_counts := public.logistics_era_counts(p_org);
 IF v_counts IS DISTINCT FROM p_expected THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'era_stale';
 END IF;
 v_number := (v_counts->>'era')::integer;
 INSERT INTO public.org_eras (organization_id, number, name, started_by_id)
 VALUES (p_org, v_number, p_name, p_actor)
 RETURNING id INTO v_era;
 INSERT INTO public.quartermaster_inventory_movements (organization_id, inventory_id, delta, reason, actor_user_id, era_id)
 SELECT p_org, q.id, -q.on_hand, 'era_wipe', p_actor, v_era
  FROM (SELECT i.id, COALESCE((SELECT SUM(m.delta) FROM public.quartermaster_inventory_movements m WHERE m.inventory_id = i.id), 0)::integer AS on_hand
    FROM public.quartermaster_inventory i
    WHERE i.organization_id = p_org) q
  WHERE q.on_hand <> 0
  ORDER BY q.id;
 GET DIAGNOSTICS v_kit = ROW_COUNT;
 INSERT INTO public.warehouse_movements (organization_id, stock_id, delta, reason, actor_user_id, era_id)
 SELECT p_org, q.id, -q.on_hand, 'era_wipe', p_actor, v_era
  FROM (SELECT w.id, COALESCE((SELECT SUM(m.delta) FROM public.warehouse_movements m WHERE m.stock_id = w.id), 0)::integer AS on_hand
    FROM public.warehouse_stock w
    WHERE w.organization_id = p_org) q
  WHERE q.on_hand <> 0
  ORDER BY q.id;
 GET DIAGNOSTICS v_stock = ROW_COUNT;
 UPDATE public.warehouse_stock w SET updated_at = now()
  WHERE w.organization_id = p_org
  AND EXISTS (SELECT 1 FROM public.warehouse_movements m WHERE m.stock_id = w.id AND m.era_id = v_era);
 WITH closed AS (
  UPDATE public.quartermaster_issuances x
   SET status = 'wiped', wiped_era_id = v_era, closed_by_user_id = p_actor, updated_at = now()
   WHERE x.organization_id = p_org AND x.status = 'active'
  RETURNING x.issued_to_user_id
 )
 SELECT count(*)::integer, array_agg(DISTINCT c.issued_to_user_id) INTO v_wiped, v_holders FROM closed c;
 WITH denied AS (
  UPDATE public.warehouse_requests r
   SET status = 'denied',
    denial_reason = 'Era ' || v_number::text || ' began and the stock was reset.',
    approved_by_user_id = NULL,
    approved_at = now(),
    updated_at = now()
   WHERE r.organization_id = p_org AND r.status IN ('pending', 'approved')
  RETURNING r.id, r.requested_by_user_id
 )
 SELECT array_agg(d.id ORDER BY d.id), array_agg(DISTINCT d.requested_by_user_id) INTO v_denied, v_requesters FROM denied d;
 UPDATE public.marketplace_listings l
  SET status = 'paused', updated_at = now()
  WHERE l.organization_id = p_org AND l.status = 'active' AND (l.warehouse_stock_id IS NOT NULL OR l.qm_inventory_id IS NOT NULL);
 GET DIAGNOSTICS v_listings = ROW_COUNT;
 RETURN jsonb_build_object(
  'era_id', v_era,
  'number', v_number,
  'kit_lines', v_kit,
  'stock_lines', v_stock,
  'issuances_wiped', v_wiped,
  'holders', COALESCE(to_jsonb(v_holders), '[]'::jsonb),
  'withdrawals_denied', COALESCE(to_jsonb(v_denied), '[]'::jsonb),
  'requesters', COALESCE(to_jsonb(v_requesters), '[]'::jsonb),
  'listings_paused', v_listings
 );
END
$$;

CREATE FUNCTION logistics_undo_era(p_org uuid, p_actor int, p_era bigint) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_number integer;
 v_kit integer;
 v_stock integer;
 v_reopened integer;
 v_holders integer[];
 v_since timestamptz;
BEGIN
 IF p_org IS NULL OR p_actor IS NULL OR p_era IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'logistics_undo_era: an argument is missing';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('logistics_era:' || p_org::text, 0));
 UPDATE public.org_eras e
  SET reversed_at = now(), reversed_by_id = p_actor
  WHERE e.id = p_era
  AND e.organization_id = p_org
  AND e.reversed_at IS NULL
  AND e.started_at > now() - interval '7 days'
  AND e.number = (SELECT max(x.number) FROM public.org_eras x WHERE x.organization_id = p_org AND x.reversed_at IS NULL)
 RETURNING e.number, e.started_at - interval '1 minute' INTO v_number, v_since;
 IF v_number IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'era_not_undoable';
 END IF;
 PERFORM 1 FROM public.quartermaster_inventory i WHERE i.organization_id = p_org ORDER BY i.id FOR UPDATE;
 PERFORM 1 FROM public.warehouse_stock w WHERE w.organization_id = p_org ORDER BY w.id FOR UPDATE;
 IF EXISTS (
  SELECT 1
   FROM public.quartermaster_inventory i
   LEFT JOIN public.quartermaster_locations p ON p.id = i.location_id
   WHERE i.organization_id = p_org
   AND ((i.is_archived AND i.updated_at >= v_since) OR p.archived_at >= v_since)
   AND (EXISTS (SELECT 1 FROM public.quartermaster_inventory_movements m
       WHERE m.inventory_id = i.id AND m.era_id = p_era AND m.reason = 'era_wipe')
    OR EXISTS (SELECT 1 FROM public.quartermaster_issuances x
       WHERE x.inventory_id = i.id AND x.wiped_era_id = p_era AND x.status = 'wiped'))
 ) OR EXISTS (
  SELECT 1
   FROM public.warehouse_stock w
   JOIN public.quartermaster_locations p ON p.id = w.location_id
   WHERE w.organization_id = p_org
   AND p.archived_at >= v_since
   AND EXISTS (SELECT 1 FROM public.warehouse_movements m
      WHERE m.stock_id = w.id AND m.era_id = p_era AND m.reason = 'era_wipe')
 ) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'era_lines_archived';
 END IF;
 INSERT INTO public.quartermaster_inventory_movements (organization_id, inventory_id, delta, reason, actor_user_id, era_id)
 SELECT m.organization_id, m.inventory_id, -m.delta, 'era_restore', p_actor, p_era
  FROM public.quartermaster_inventory_movements m
  WHERE m.era_id = p_era AND m.reason = 'era_wipe' AND m.organization_id = p_org
  ORDER BY m.inventory_id;
 GET DIAGNOSTICS v_kit = ROW_COUNT;
 INSERT INTO public.warehouse_movements (organization_id, stock_id, delta, reason, actor_user_id, era_id)
 SELECT m.organization_id, m.stock_id, -m.delta, 'era_restore', p_actor, p_era
  FROM public.warehouse_movements m
  WHERE m.era_id = p_era AND m.reason = 'era_wipe' AND m.organization_id = p_org
  ORDER BY m.stock_id;
 GET DIAGNOSTICS v_stock = ROW_COUNT;
 UPDATE public.warehouse_stock w SET updated_at = now()
  WHERE w.organization_id = p_org
  AND EXISTS (SELECT 1 FROM public.warehouse_movements m WHERE m.stock_id = w.id AND m.era_id = p_era AND m.reason = 'era_restore');
 WITH reopened AS (
  UPDATE public.quartermaster_issuances x
   SET status = 'active', wiped_era_id = NULL, closed_by_user_id = NULL, updated_at = now()
   WHERE x.organization_id = p_org AND x.wiped_era_id = p_era AND x.status = 'wiped'
  RETURNING x.issued_to_user_id
 )
 SELECT count(*)::integer, array_agg(DISTINCT r.issued_to_user_id) INTO v_reopened, v_holders FROM reopened r;
 RETURN jsonb_build_object(
  'era_id', p_era,
  'number', v_number,
  'kit_lines', v_kit,
  'stock_lines', v_stock,
  'issuances_reopened', v_reopened,
  'holders', COALESCE(to_jsonb(v_holders), '[]'::jsonb)
 );
END
$$;

CREATE FUNCTION logistics_work(p_org uuid, p_since timestamptz) RETURNS TABLE(user_id int, kind text, acts bigint) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 IF p_org IS NULL OR p_since IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'logistics_work: an argument is missing';
 END IF;
 RETURN QUERY
 SELECT x.issued_by_user_id, 'kit_issued'::text, count(*)
  FROM public.quartermaster_issuances x
  WHERE x.organization_id = p_org AND x.issued_by_user_id IS NOT NULL AND x.issued_at >= p_since
  GROUP BY x.issued_by_user_id
 UNION ALL
 SELECT x.closed_by_user_id, 'kit_returned'::text, count(*)
  FROM public.quartermaster_issuances x
  WHERE x.organization_id = p_org AND x.closed_by_user_id IS NOT NULL AND x.status = 'returned' AND x.returned_at >= p_since
  GROUP BY x.closed_by_user_id
 UNION ALL
 SELECT x.closed_by_user_id, 'kit_written_off'::text, count(*)
  FROM public.quartermaster_issuances x
  WHERE x.organization_id = p_org AND x.closed_by_user_id IS NOT NULL AND x.status = 'written_off' AND x.returned_at >= p_since
  GROUP BY x.closed_by_user_id
 UNION ALL
 SELECT x.closed_by_user_id, 'kit_declined'::text, count(*)
  FROM public.quartermaster_issuances x
  WHERE x.organization_id = p_org AND x.closed_by_user_id IS NOT NULL AND x.status = 'declined' AND x.declined_at >= p_since
  GROUP BY x.closed_by_user_id
 UNION ALL
 SELECT m.actor_user_id, 'kit_counted'::text, count(*)
  FROM public.quartermaster_inventory_movements m
  WHERE m.organization_id = p_org AND m.created_at >= p_since AND m.reason IN ('initial', 'adjust', 'loss', 'destruction')
  GROUP BY m.actor_user_id
 UNION ALL
 SELECT m.actor_user_id, 'stock_moved'::text, count(*)
  FROM public.warehouse_movements m
  WHERE m.organization_id = p_org AND m.created_at >= p_since AND m.reason NOT IN ('era_wipe', 'era_restore')
  GROUP BY m.actor_user_id
 UNION ALL
 SELECT r.approved_by_user_id, 'withdrawal_decided'::text, count(*)
  FROM public.warehouse_requests r
  WHERE r.organization_id = p_org AND r.approved_by_user_id IS NOT NULL AND r.approved_at >= p_since
  AND r.status IN ('approved', 'denied', 'fulfilled')
  GROUP BY r.approved_by_user_id
 UNION ALL
 SELECT b.crafter_id, 'craft_delivered'::text, count(*)
  FROM public.blueprint_requests b
  WHERE b.organization_id = p_org AND b.crafter_id IS NOT NULL AND b.delivered_at >= p_since
  GROUP BY b.crafter_id;
END
$$;

CREATE FUNCTION marketplace_accept_line(p_org uuid, p_contract uuid, p_kind text, p_line bigint, p_qty int, p_stamps jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 c public.marketplace_contracts%ROWTYPE;
 v_type text;
 v_armoury bigint;
 v_stock bigint;
 v_accepted timestamptz;
 v_updated timestamptz;
 v_free integer;
BEGIN
 IF p_org IS NULL OR p_contract IS NULL OR p_kind IS NULL OR p_line IS NULL OR p_qty IS NULL OR p_stamps IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'marketplace_accept_line: an argument is missing';
 END IF;
 IF p_kind NOT IN ('armoury', 'stock') OR p_qty < 1 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_accept_line: the kind is armoury or stock, the quantity at least 1';
 END IF;
 IF jsonb_typeof(p_stamps) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_stamps) k WHERE k NOT IN ('accepted_at', 'updated_at')) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_accept_line: the stamps are accepted_at and updated_at';
 END IF;
 v_accepted := (p_stamps ->> 'accepted_at')::timestamptz;
 v_updated := (p_stamps ->> 'updated_at')::timestamptz;
 IF v_accepted IS NULL OR v_updated IS NULL
  OR greatest(v_accepted, v_updated) > now() + interval '2 minutes' OR least(v_accepted, v_updated) < now() - interval '2 minutes' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_accept_line: the stamps are the server clock';
 END IF;
 SELECT * INTO c FROM public.marketplace_contracts k WHERE k.id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_FOUND';
 END IF;
 IF c.listing_org_id IS DISTINCT FROM p_org THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_LISTING_ORG';
 END IF;
 IF c.status <> 'proposed' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_PROPOSED';
 END IF;
 SELECT l.listing_type, l.qm_inventory_id, l.warehouse_stock_id INTO v_type, v_armoury, v_stock
  FROM public.marketplace_listings l WHERE l.id = c.listing_id AND l.organization_id = p_org;
 IF NOT FOUND OR c.quantity IS DISTINCT FROM p_qty
  OR p_line IS DISTINCT FROM (CASE WHEN p_kind = 'armoury' THEN v_armoury ELSE v_stock END)
  OR (p_kind = 'armoury' AND v_type <> 'sell') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_CHANGED';
 END IF;
 IF p_kind = 'armoury' THEN
  PERFORM 1 FROM public.quartermaster_inventory i WHERE i.id = p_line AND i.organization_id = p_org FOR UPDATE;
 ELSE
  PERFORM 1 FROM public.warehouse_stock s WHERE s.id = p_line AND s.organization_id = p_org FOR UPDATE;
 END IF;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
 END IF;
 IF p_kind = 'armoury' THEN
  SELECT v.quantity_on_hand - v.quantity_held INTO v_free FROM public.v_qm_inventory_with_qty v WHERE v.id = p_line;
 ELSE
  SELECT v.quantity_on_hand - v.quantity_reserved INTO v_free FROM public.v_warehouse_stock_with_qty v WHERE v.id = p_line;
 END IF;
 IF v_type = 'sell' AND coalesce(v_free, 0) < p_qty THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_SPARE', DETAIL = greatest(coalesce(v_free, 0), 0)::text;
 END IF;
 UPDATE public.marketplace_contracts k
  SET status = 'accepted', accepted_at = v_accepted, updated_at = v_updated,
   qm_inventory_id = CASE WHEN p_kind = 'armoury' THEN p_line ELSE k.qm_inventory_id END,
   warehouse_stock_id = CASE WHEN p_kind = 'stock' THEN p_line ELSE k.warehouse_stock_id END
  WHERE k.id = p_contract AND k.status = 'proposed';
 RETURN jsonb_build_object('contract_id', p_contract, 'status', 'accepted', 'free', v_free - CASE WHEN v_type = 'sell' THEN p_qty ELSE 0 END);
END
$$;

CREATE FUNCTION marketplace_deliver_stage(p_org uuid, p_contract uuid, p_stage bigint, p_actor int, p_now timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 c public.marketplace_contracts%ROWTYPE;
 st public.marketplace_contract_milestones%ROWTYPE;
 v_type text;
 v_stock_org uuid;
 v_on_hand integer;
 v_wh_move uuid;
 v_qm_move uuid;
 v_left integer;
 v_status text;
BEGIN
 IF p_org IS NULL OR p_contract IS NULL OR p_stage IS NULL OR p_actor IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'marketplace_deliver_stage: an argument is missing';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_deliver_stage: p_now is the server clock';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACTOR_NOT_IN_ORG';
 END IF;
 SELECT * INTO c FROM public.marketplace_contracts WHERE id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_FOUND';
 END IF;
 IF c.seller_org_id IS DISTINCT FROM p_org OR (NOT c.seller_is_org AND c.seller_id IS DISTINCT FROM p_actor) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_SELLER';
 END IF;
 IF c.status NOT IN ('accepted', 'in_progress') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_LIVE';
 END IF;
 SELECT * INTO st FROM public.marketplace_contract_milestones WHERE id = p_stage AND contract_id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_NOT_FOUND';
 END IF;
 IF st.quantity IS NULL AND st.amount_uec IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_A_STAGE';
 END IF;
 IF st.delivered_at IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_ALREADY_DELIVERED';
 END IF;
 SELECT l.listing_type INTO v_type FROM public.marketplace_listings l WHERE l.id = c.listing_id;
 IF c.blueprint_id IS NOT NULL THEN
  IF NOT EXISTS (SELECT 1 FROM public.blueprint_requests b
      WHERE b.marketplace_stage_id = p_stage AND b.organization_id = p_org AND b.status IN ('delivered', 'completed')) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'BUILD_NOT_DELIVERED';
  END IF;
 ELSIF c.warehouse_stock_id IS NOT NULL AND st.quantity IS NOT NULL AND v_type IN ('sell', 'buy') THEN
  SELECT s.organization_id INTO v_stock_org FROM public.warehouse_stock s WHERE s.id = c.warehouse_stock_id FOR UPDATE;
  IF v_type = 'sell' THEN
   IF v_stock_org IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
   END IF;
   SELECT COALESCE(SUM(m.delta), 0) INTO v_on_hand FROM public.warehouse_movements m WHERE m.stock_id = c.warehouse_stock_id;
   IF v_on_hand < st.quantity THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'WAREHOUSE_INSUFFICIENT_STOCK';
   END IF;
   INSERT INTO public.warehouse_movements
    (organization_id, stock_id, delta, reason, actor_user_id, related_contract_id, related_stage_id, notes)
   VALUES
    (p_org, c.warehouse_stock_id, -st.quantity, 'withdraw_sale', p_actor, p_contract, p_stage, '[marketplace] Stage delivered')
   RETURNING id INTO v_wh_move;
   UPDATE public.warehouse_stock SET updated_at = v_now WHERE id = c.warehouse_stock_id;
  ELSIF c.buyer_org_id = p_org THEN
   IF v_stock_org IS DISTINCT FROM p_org THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
   END IF;
   INSERT INTO public.warehouse_movements
    (organization_id, stock_id, delta, reason, actor_user_id, related_contract_id, related_stage_id, notes)
   VALUES
    (p_org, c.warehouse_stock_id, st.quantity, 'restock', p_actor, p_contract, p_stage, '[marketplace] Stage delivered')
   RETURNING id INTO v_wh_move;
   UPDATE public.warehouse_stock SET updated_at = v_now WHERE id = c.warehouse_stock_id;
  END IF;
 ELSIF c.qm_inventory_id IS NOT NULL AND st.quantity IS NOT NULL AND v_type = 'sell' THEN
  PERFORM 1 FROM public.quartermaster_inventory i WHERE i.id = c.qm_inventory_id AND i.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
  END IF;
  SELECT COALESCE(SUM(m.delta), 0) INTO v_on_hand FROM public.quartermaster_inventory_movements m WHERE m.inventory_id = c.qm_inventory_id;
  IF v_on_hand < st.quantity THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ARMOURY_INSUFFICIENT_STOCK';
  END IF;
  INSERT INTO public.quartermaster_inventory_movements
   (organization_id, inventory_id, delta, reason, actor_user_id, related_contract_id, related_stage_id, notes)
  VALUES
   (p_org, c.qm_inventory_id, -st.quantity, 'sale', p_actor, p_contract, p_stage, '[marketplace] Stage delivered')
  RETURNING id INTO v_qm_move;
 END IF;
 UPDATE public.marketplace_contract_milestones SET delivered_at = v_now WHERE id = p_stage;
 INSERT INTO public.marketplace_contract_acts (contract_id, organization_id, actor_id, side, as_org, act, stage_id, created_at)
 VALUES (p_contract, p_org, p_actor, 'seller', c.seller_is_org, 'stage_delivered', p_stage, v_now);
 SELECT count(*) INTO v_left FROM public.marketplace_contract_milestones m
  WHERE m.contract_id = p_contract AND (m.quantity IS NOT NULL OR m.amount_uec IS NOT NULL) AND m.delivered_at IS NULL;
 v_status := CASE WHEN v_left = 0 THEN 'delivered' ELSE 'in_progress' END;
 UPDATE public.marketplace_contracts
  SET status = v_status,
   delivered_at = CASE WHEN v_left = 0 THEN v_now ELSE delivered_at END,
   updated_at = v_now
  WHERE id = p_contract;
 RETURN jsonb_build_object('stage_id', p_stage, 'status', v_status,
        'warehouse_movement_id', v_wh_move, 'armoury_movement_id', v_qm_move);
END
$$;

CREATE FUNCTION marketplace_drop_orphans(p_limit int) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_n integer;
BEGIN
 WITH gone AS (
  SELECT c.id FROM public.marketplace_contracts c
   WHERE c.seller_org_id IS NULL AND c.buyer_org_id IS NULL
   ORDER BY c.id
   LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000)
   FOR UPDATE SKIP LOCKED
 ), dropped AS (
  DELETE FROM public.marketplace_contracts c USING gone WHERE c.id = gone.id RETURNING 1
 )
 SELECT count(*)::integer INTO v_n FROM dropped;
 RETURN v_n;
END
$$;

CREATE FUNCTION marketplace_receive_stage(p_org uuid, p_contract uuid, p_stage bigint, p_actor int, p_now timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 c public.marketplace_contracts%ROWTYPE;
 st public.marketplace_contract_milestones%ROWTYPE;
 v_type text;
 v_stock_org uuid;
 v_wh_move uuid;
BEGIN
 IF p_org IS NULL OR p_contract IS NULL OR p_stage IS NULL OR p_actor IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'marketplace_receive_stage: an argument is missing';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_receive_stage: p_now is the server clock';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACTOR_NOT_IN_ORG';
 END IF;
 SELECT * INTO c FROM public.marketplace_contracts WHERE id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_FOUND';
 END IF;
 IF c.buyer_org_id IS DISTINCT FROM p_org OR (NOT c.buyer_is_org AND c.buyer_id IS DISTINCT FROM p_actor) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_THE_BUYER';
 END IF;
 SELECT * INTO st FROM public.marketplace_contract_milestones WHERE id = p_stage AND contract_id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_NOT_FOUND';
 END IF;
 IF st.delivered_at IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_NOT_DELIVERED';
 END IF;
 IF st.unwound_at IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_UNWOUND';
 END IF;
 IF st.received_at IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_ALREADY_RECEIVED';
 END IF;
 SELECT l.listing_type INTO v_type FROM public.marketplace_listings l WHERE l.id = c.listing_id;
 IF c.warehouse_stock_id IS NOT NULL AND st.quantity IS NOT NULL AND v_type = 'buy' AND c.seller_org_id IS DISTINCT FROM p_org THEN
  SELECT s.organization_id INTO v_stock_org FROM public.warehouse_stock s WHERE s.id = c.warehouse_stock_id FOR UPDATE;
  IF v_stock_org IS DISTINCT FROM p_org THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
  END IF;
  INSERT INTO public.warehouse_movements
   (organization_id, stock_id, delta, reason, actor_user_id, related_contract_id, related_stage_id, notes)
  VALUES
   (p_org, c.warehouse_stock_id, st.quantity, 'restock', p_actor, p_contract, p_stage, '[marketplace] Stage received')
  RETURNING id INTO v_wh_move;
  UPDATE public.warehouse_stock SET updated_at = v_now WHERE id = c.warehouse_stock_id;
 END IF;
 UPDATE public.marketplace_contract_milestones SET received_at = v_now WHERE id = p_stage;
 INSERT INTO public.marketplace_contract_acts (contract_id, organization_id, actor_id, side, as_org, act, stage_id, created_at)
 VALUES (p_contract, p_org, p_actor, 'buyer', c.buyer_is_org, 'stage_received', p_stage, v_now);
 UPDATE public.marketplace_contracts SET updated_at = v_now WHERE id = p_contract;
 RETURN jsonb_build_object('stage_id', p_stage, 'warehouse_movement_id', v_wh_move);
END
$$;

CREATE FUNCTION marketplace_reverse_stage(p_org uuid, p_contract uuid, p_stage bigint, p_actor int, p_reason text, p_now timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 c public.marketplace_contracts%ROWTYPE;
 st public.marketplace_contract_milestones%ROWTYPE;
 m record;
 v_on_hand integer;
 v_ids uuid[] := ARRAY[]::uuid[];
 v_id uuid;
BEGIN
 IF p_org IS NULL OR p_contract IS NULL OR p_stage IS NULL OR p_actor IS NULL OR p_reason IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'marketplace_reverse_stage: an argument is missing';
 END IF;
 IF char_length(btrim(p_reason)) NOT BETWEEN 1 AND 200 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_reverse_stage: the reason is 1 to 200 characters';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_reverse_stage: p_now is the server clock';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org AND u.deleted_at IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACTOR_NOT_IN_ORG';
 END IF;
 SELECT * INTO c FROM public.marketplace_contracts WHERE id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_FOUND';
 END IF;
 IF p_org IS DISTINCT FROM c.seller_org_id AND p_org IS DISTINCT FROM c.buyer_org_id THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_A_PARTY';
 END IF;
 IF c.status <> 'cancelled' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CONTRACT_NOT_CANCELLED';
 END IF;
 SELECT * INTO st FROM public.marketplace_contract_milestones WHERE id = p_stage AND contract_id = p_contract FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_NOT_FOUND';
 END IF;
 IF st.delivered_at IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'STAGE_NOT_DELIVERED';
 END IF;
 FOR m IN SELECT w.id, w.stock_id, w.delta, w.reason
    FROM public.warehouse_movements w
    WHERE w.related_stage_id = p_stage AND w.organization_id = p_org
    AND w.reason IN ('withdraw_sale', 'restock') AND w.related_movement_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.warehouse_movements x WHERE x.related_movement_id = w.id)
    ORDER BY w.id
 LOOP
  PERFORM 1 FROM public.warehouse_stock s WHERE s.id = m.stock_id AND s.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
  END IF;
  IF m.reason = 'restock' THEN
   SELECT COALESCE(SUM(x.delta), 0) INTO v_on_hand FROM public.warehouse_movements x WHERE x.stock_id = m.stock_id;
   IF v_on_hand < m.delta THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'WAREHOUSE_INSUFFICIENT_STOCK';
   END IF;
  END IF;
  INSERT INTO public.warehouse_movements
   (organization_id, stock_id, delta, reason, actor_user_id, related_contract_id, related_stage_id, related_movement_id, notes)
  VALUES
   (p_org, m.stock_id, -m.delta, CASE WHEN m.reason = 'withdraw_sale' THEN 'restock' ELSE 'loss' END, p_actor,
    p_contract, p_stage, m.id, '[marketplace] Reversal: ' || btrim(p_reason))
  RETURNING id INTO v_id;
  v_ids := array_append(v_ids, v_id);
  UPDATE public.warehouse_stock SET updated_at = v_now WHERE id = m.stock_id;
 END LOOP;
 FOR m IN SELECT q.id, q.inventory_id, q.delta
    FROM public.quartermaster_inventory_movements q
    WHERE q.related_stage_id = p_stage AND q.organization_id = p_org AND q.reason = 'sale'
    AND NOT EXISTS (SELECT 1 FROM public.quartermaster_inventory_movements x
         WHERE x.related_stage_id = p_stage AND x.organization_id = p_org AND x.inventory_id = q.inventory_id
         AND x.reason = 'sale_reversal')
    ORDER BY q.id
 LOOP
  PERFORM 1 FROM public.quartermaster_inventory i WHERE i.id = m.inventory_id AND i.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'CROSS_TENANT_STOCK';
  END IF;
  INSERT INTO public.quartermaster_inventory_movements
   (organization_id, inventory_id, delta, reason, actor_user_id, related_contract_id, related_stage_id, notes)
  VALUES
   (p_org, m.inventory_id, -m.delta, 'sale_reversal', p_actor, p_contract, p_stage, '[marketplace] Reversal: ' || btrim(p_reason))
  RETURNING id INTO v_id;
  v_ids := array_append(v_ids, v_id);
 END LOOP;
 RETURN jsonb_build_object('stage_id', p_stage, 'reversed', cardinality(v_ids), 'movement_ids', to_jsonb(v_ids));
END
$$;

CREATE FUNCTION marketplace_shelf_counts(p_org uuid, p_partners uuid[], p_platform bool, p_caps jsonb, p_filters jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_out jsonb;
BEGIN
 SELECT jsonb_build_object(
  'total', count(*),
  'own', count(*) FILTER (WHERE s.scope = 'own'),
  'allied', count(*) FILTER (WHERE s.scope = 'allied'),
  'platform', count(*) FILTER (WHERE s.scope = 'platform'),
  'sell', count(*) FILTER (WHERE l.listing_type = 'sell'),
  'buy', count(*) FILTER (WHERE l.listing_type = 'buy'),
  'offer', count(*) FILTER (WHERE l.listing_type = 'offer'),
  'request', count(*) FILTER (WHERE l.listing_type = 'request'))
  INTO v_out
  FROM private.marketplace_shelf_rows(p_org, p_partners, p_platform, p_caps, p_filters) s
  JOIN public.marketplace_listings l ON l.id = s.listing_id;
 RETURN v_out;
END
$$;

CREATE FUNCTION marketplace_shelf_page(p_org uuid, p_partners uuid[], p_platform bool, p_caps jsonb, p_filters jsonb, p_after jsonb, p_limit int) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);
 v_after_at timestamptz;
 v_after_id uuid;
 v_sort text := coalesce(p_filters ->> 'sort', 'newest');
 v_after_end timestamptz;
 v_rows jsonb;
 v_n integer;
BEGIN
 IF p_after IS NOT NULL THEN
  IF jsonb_typeof(p_after) <> 'object' OR p_after ->> 'id' IS NULL
   OR (v_sort = 'ending' AND NOT (p_after ? 'expires_at'))
   OR (v_sort <> 'ending' AND p_after ->> 'created_at' IS NULL) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_shelf_page: after names its sort''s time and an id';
  END IF;
  v_after_at := (p_after ->> 'created_at')::timestamptz;
  v_after_end := (p_after ->> 'expires_at')::timestamptz;
  v_after_id := (p_after ->> 'id')::uuid;
 END IF;
 WITH page AS (
  SELECT s.listing_id, s.scope, s.created_at, e.expires_at
   FROM private.marketplace_shelf_rows(p_org, p_partners, p_platform, p_caps, p_filters) s
   JOIN public.marketplace_listings e ON e.id = s.listing_id
   WHERE v_after_id IS NULL
   OR (v_sort <> 'ending' AND (s.created_at, s.listing_id) < (v_after_at, v_after_id))
   OR (v_sort = 'ending' AND v_after_end IS NOT NULL AND (e.expires_at IS NULL OR e.expires_at > v_after_end OR (e.expires_at = v_after_end AND s.listing_id < v_after_id)))
   OR (v_sort = 'ending' AND v_after_end IS NULL AND e.expires_at IS NULL AND s.listing_id < v_after_id)
   ORDER BY CASE WHEN v_sort = 'ending' THEN e.expires_at END ASC NULLS LAST,
     CASE WHEN v_sort <> 'ending' THEN s.created_at END DESC,
     s.listing_id DESC
   LIMIT v_limit + 1
 ), numbered AS (
  SELECT p.*, row_number() OVER (ORDER BY CASE WHEN v_sort = 'ending' THEN p.expires_at END ASC NULLS LAST,
            CASE WHEN v_sort <> 'ending' THEN p.created_at END DESC,
            p.listing_id DESC) AS n FROM page p
 )
 SELECT count(*)::integer,
   COALESCE(jsonb_agg(jsonb_build_object(
    'id', l.id, 'organization_id', l.organization_id, 'scope', x.scope, 'by_org', l.by_org, 'seller_id', l.seller_id,
    'kind', l.kind, 'listing_type', l.listing_type, 'title', l.title, 'price_uec', l.price_uec,
    'price_type', l.price_type, 'quantity', l.quantity, 'category_id', l.category_id, 'visibility', l.visibility,
    'platform_location_id', l.platform_location_id, 'location', l.location, 'tags', to_jsonb(l.tags),
    'created_at', l.created_at, 'expires_at', l.expires_at,
    'backed', CASE WHEN l.warehouse_stock_id IS NOT NULL THEN 'stock' WHEN l.qm_inventory_id IS NOT NULL THEN 'armoury'
        WHEN l.blueprint_id IS NOT NULL THEN 'build' END
   ) ORDER BY x.n) FILTER (WHERE x.n <= v_limit), '[]'::jsonb)
  INTO v_n, v_rows
  FROM numbered x
  JOIN public.marketplace_listings l ON l.id = x.listing_id;
 RETURN jsonb_build_object(
  'rows', v_rows,
  'next', CASE WHEN v_n > v_limit THEN
   (SELECT CASE WHEN v_sort = 'ending' THEN jsonb_build_object('expires_at', e -> 'expires_at', 'id', e ->> 'id')
       ELSE jsonb_build_object('created_at', e ->> 'created_at', 'id', e ->> 'id') END
    FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(e, i)
    ORDER BY t.i DESC LIMIT 1) END
 );
END
$$;

CREATE FUNCTION marketplace_trader_record(p_member int, p_org uuid, p_now timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_out jsonb;
BEGIN
 IF (p_member IS NULL) = (p_org IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_trader_record: one member or one org, never both';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'marketplace_trader_record: p_now is the server clock';
 END IF;
 WITH mine AS (
  SELECT c.id, c.status, c.proposed_at, c.accepted_at, c.delivered_at,
    CASE WHEN (p_member IS NOT NULL AND NOT c.seller_is_org AND c.seller_id = p_member)
      OR (p_org IS NOT NULL AND c.seller_is_org AND c.seller_org_id = p_org) THEN 'seller' ELSE 'buyer' END AS my_side,
    COALESCE((SELECT a.side FROM public.marketplace_contract_acts a
       WHERE a.contract_id = c.id AND a.act = 'proposed' ORDER BY a.id LIMIT 1),
      CASE WHEN c.proposed_by_id IS NOT NULL AND c.proposed_by_id = c.seller_id THEN 'seller'
        WHEN c.proposed_by_id IS NOT NULL AND c.proposed_by_id = c.buyer_id THEN 'buyer' END) AS proposer_side,
    EXISTS (SELECT 1 FROM public.marketplace_contract_acts a WHERE a.contract_id = c.id) AS has_acts
   FROM public.marketplace_contracts c
   WHERE c.proposed_at <= v_now
   AND ((p_member IS NOT NULL AND ((NOT c.seller_is_org AND c.seller_id = p_member) OR (NOT c.buyer_is_org AND c.buyer_id = p_member)))
    OR (p_org IS NOT NULL AND ((c.seller_is_org AND c.seller_org_id = p_org) OR (c.buyer_is_org AND c.buyer_org_id = p_org))))
 ), replies AS (
  SELECT extract(epoch FROM (CASE WHEN m.has_acts THEN
     (SELECT min(a.created_at) FROM public.marketplace_contract_acts a
      WHERE a.contract_id = m.id AND a.side <> m.proposer_side AND a.act IN ('accepted', 'cancelled') AND a.created_at <= v_now)
     ELSE m.accepted_at END) - m.proposed_at) AS seconds
   FROM mine m
   WHERE m.proposer_side IS NOT NULL AND m.my_side <> m.proposer_side
 ), rated AS (
  SELECT g.stars FROM public.marketplace_ratings g
   WHERE g.created_at <= v_now
   AND ((p_member IS NOT NULL AND g.ratee_id = p_member) OR (p_org IS NOT NULL AND g.ratee_org_id = p_org))
 )
 SELECT jsonb_build_object(
  'ratings', (SELECT count(*) FROM rated),
  'mean_stars', (SELECT round(avg(stars)::numeric, 2) FROM rated),
  'completed', (SELECT count(*) FROM mine WHERE status = 'completed'),
  'accepted_as_seller', (SELECT count(*) FROM mine WHERE my_side = 'seller' AND accepted_at IS NOT NULL),
  'delivered_as_seller', (SELECT count(*) FROM mine WHERE my_side = 'seller' AND accepted_at IS NOT NULL AND delivered_at IS NOT NULL),
  'cancelled', (SELECT count(*) FROM mine WHERE status = 'cancelled'),
  'replies', (SELECT count(*) FROM replies WHERE seconds IS NOT NULL),
  'median_reply_seconds', (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FROM replies WHERE seconds IS NOT NULL)
 ) INTO v_out;
 RETURN v_out;
END
$$;

CREATE FUNCTION open_to_visitors() RETURNS bool LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) w WHERE has_function_privilege(w, 'public.open_to_visitors()', 'EXECUTE')
  OR EXISTS (SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = 'public'::regnamespace AND p.polname = 'deny_all'
   AND has_table_privilege(w, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')));
$$;

CREATE FUNCTION operation_leave_seat(p_org uuid, p_op uuid, p_user int, p_actor int) RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
 v_status text;
 v_settled timestamptz;
 v_hold bigint;
 v_from bigint;
BEGIN
 IF p_org IS NULL OR p_op IS NULL OR p_user IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'operation_leave_seat: an argument is missing';
 END IF;
 SELECT o.status::text, o.settled_at INTO v_status, v_settled
  FROM public.operations o
  WHERE o.id = p_op AND o.organization_id = p_org
  FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'op_missing';
 END IF;
 IF v_settled IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'operation_settled';
 END IF;
 IF v_status = 'Concluded' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'op_concluded';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('opseat:' || p_op::text || ':' || p_user::text, 0));
 SELECT a.id, a.slot_id INTO v_hold, v_from
  FROM public.operation_slot_assignments a
  WHERE a.operation_id = p_op AND a.user_id = p_user AND a.status = 'assigned'
  ORDER BY a.id
  LIMIT 1
  FOR UPDATE;
 IF NOT FOUND THEN
  RETURN NULL;
 END IF;
 DELETE FROM public.operation_slot_assignments a WHERE a.id = v_hold;
 INSERT INTO public.operation_seat_events (organization_id, operation_id, slot_id, user_id, kind, actor_id)
 VALUES (p_org, p_op, v_from, p_user, 'release', p_actor);
 RETURN v_from;
END
$$;

CREATE FUNCTION operation_ran_at(o operations) RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT COALESCE(o.active_start_time, o.scheduled_start, o.active_end_time, o.created_at)
$$;

CREATE FUNCTION operation_seat_snapshot(p_org uuid, p_op uuid) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
 v_n integer;
BEGIN
 IF p_org IS NULL OR p_op IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'operation_seat_snapshot: an argument is missing';
 END IF;
 PERFORM 1 FROM public.operations o WHERE o.id = p_op AND o.organization_id = p_org;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'op_missing';
 END IF;
 WITH held AS (
  SELECT a.user_id AS user_id, a.slot_id AS slot_id
   FROM public.operation_slot_assignments a
   WHERE a.operation_id = p_op AND a.status = 'assigned'
 ), last_event AS (
  SELECT DISTINCT ON (e.user_id) e.user_id AS user_id, e.slot_id AS slot_id, e.kind AS kind
   FROM public.operation_seat_events e
   WHERE e.operation_id = p_op AND e.user_id IS NOT NULL
   ORDER BY e.user_id, e.created_at DESC, e.id DESC
 ), written AS (
  INSERT INTO public.operation_seat_events (organization_id, operation_id, slot_id, user_id, kind, actor_id)
  SELECT p_org, p_op, h.slot_id, h.user_id, 'claim', NULL
   FROM held h
   LEFT JOIN last_event l ON l.user_id = h.user_id
   WHERE l.user_id IS NULL OR l.kind <> 'claim' OR l.slot_id IS DISTINCT FROM h.slot_id
  RETURNING 1
 )
 SELECT count(*)::integer INTO v_n FROM written;
 RETURN v_n;
END
$$;

CREATE FUNCTION operation_set_payout_shares(p_org uuid, p_operation uuid, p_shares jsonb) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_settled timestamptz;
 v_n integer;
BEGIN
 IF p_org IS NULL OR p_operation IS NULL OR p_shares IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'operation_set_payout_shares: an argument is missing';
 END IF;
 IF jsonb_typeof(p_shares) IS DISTINCT FROM 'array' OR jsonb_array_length(p_shares) = 0
  OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_shares) AS s(e)
     WHERE jsonb_typeof(s.e) IS DISTINCT FROM 'object'
      OR jsonb_typeof(s.e -> 'user_id') IS DISTINCT FROM 'number'
      OR jsonb_typeof(s.e -> 'share') IS DISTINCT FROM 'number'
      OR (s.e ->> 'user_id')::numeric <> trunc((s.e ->> 'user_id')::numeric)
      OR (s.e ->> 'share')::numeric NOT BETWEEN 0 AND 100)
  OR (SELECT count(DISTINCT (s.e ->> 'user_id')::numeric) FROM jsonb_array_elements(p_shares) AS s(e)) <> jsonb_array_length(p_shares)
  OR (SELECT sum((s.e ->> 'share')::numeric) FROM jsonb_array_elements(p_shares) AS s(e)) <> 100 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'operation_set_payout_shares: one share each, 0 to 100, making 100';
 END IF;
 PERFORM 1 FROM public.operations o WHERE o.id = p_operation AND o.organization_id = p_org;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'operation_not_found';
 END IF;
 PERFORM 1 FROM public.operation_participants p
  WHERE p.operation_id = p_operation
  ORDER BY p.user_id
  FOR UPDATE;
 SELECT o.settled_at INTO v_settled FROM public.operations o WHERE o.id = p_operation AND o.organization_id = p_org;
 IF v_settled IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'operation_settled';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_shares) AS s(e)
    WHERE NOT EXISTS (SELECT 1 FROM public.operation_participants p
         WHERE p.operation_id = p_operation AND p.user_id = (s.e ->> 'user_id')::integer)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_on_roster';
 END IF;
 UPDATE public.operation_participants p
  SET payout_share_percent = NULL
  WHERE p.operation_id = p_operation
  AND p.payout_share_percent IS NOT NULL
  AND p.user_id NOT IN (SELECT (s.e ->> 'user_id')::integer FROM jsonb_array_elements(p_shares) AS s(e));
 UPDATE public.operation_participants p
  SET payout_share_percent = x.share
  FROM (SELECT (s.e ->> 'user_id')::integer AS user_id, (s.e ->> 'share')::numeric AS share
    FROM jsonb_array_elements(p_shares) AS s(e)) x
  WHERE p.operation_id = p_operation
  AND p.user_id = x.user_id;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 RETURN v_n;
END
$$;

CREATE FUNCTION operation_take_seat(p_org uuid, p_op uuid, p_slot bigint, p_user int, p_actor int) RETURNS TABLE(slot_id bigint, moved_from bigint) LANGUAGE plpgsql SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
 v_status text;
 v_settled timestamptz;
 v_hold bigint;
 v_from bigint;
BEGIN
 IF p_org IS NULL OR p_op IS NULL OR p_slot IS NULL OR p_user IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'operation_take_seat: an argument is missing';
 END IF;
 SELECT o.status::text, o.settled_at INTO v_status, v_settled
  FROM public.operations o
  WHERE o.id = p_op AND o.organization_id = p_org
  FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'op_missing';
 END IF;
 IF v_settled IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'operation_settled';
 END IF;
 IF v_status = 'Concluded' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'op_concluded';
 END IF;
 PERFORM 1 FROM public.operation_ship_slots s WHERE s.id = p_slot AND s.operation_id = p_op;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'seat_missing';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('opseat:' || p_op::text || ':' || p_user::text, 0));
 SELECT a.id, a.slot_id INTO v_hold, v_from
  FROM public.operation_slot_assignments a
  WHERE a.operation_id = p_op AND a.user_id = p_user AND a.status = 'assigned'
  ORDER BY a.id
  LIMIT 1
  FOR UPDATE;
 IF FOUND AND v_from = p_slot THEN
  RETURN QUERY SELECT p_slot, NULL::bigint;
  RETURN;
 END IF;
 IF FOUND THEN
  DELETE FROM public.operation_slot_assignments a WHERE a.id = v_hold;
  INSERT INTO public.operation_seat_events (organization_id, operation_id, slot_id, user_id, kind, actor_id)
  VALUES (p_org, p_op, v_from, p_user, 'release', p_actor);
 ELSE
  v_from := NULL;
 END IF;
 UPDATE public.operation_slot_assignments a
  SET status = 'assigned', assigned_by = p_actor, updated_at = now()
  WHERE a.slot_id = p_slot AND a.user_id = p_user;
 IF NOT FOUND THEN
  INSERT INTO public.operation_slot_assignments (operation_id, slot_id, user_id, status, assigned_by)
  VALUES (p_op, p_slot, p_user, 'assigned', p_actor);
 END IF;
 INSERT INTO public.operation_seat_events (organization_id, operation_id, slot_id, user_id, kind, actor_id)
 VALUES (p_org, p_op, p_slot, p_user, 'claim', p_actor);
 INSERT INTO public.operation_participants (operation_id, user_id, attendance_status, is_ready, rsvp_status, rsvp_at)
 VALUES (p_op, p_user, 'Registered', false,
   CASE WHEN v_status = 'Active' THEN 'Pending' ELSE 'Accepted' END,
   CASE WHEN v_status = 'Active' THEN NULL ELSE now() END)
 ON CONFLICT (operation_id, user_id) DO NOTHING;
 IF v_status <> 'Active' THEN
  UPDATE public.operation_participants p
   SET rsvp_status = 'Accepted', rsvp_at = now()
   WHERE p.operation_id = p_op AND p.user_id = p_user
   AND p.rsvp_status IS DISTINCT FROM 'Accepted';
 END IF;
 RETURN QUERY SELECT p_slot, v_from;
END
$$;

CREATE FUNCTION org_promote_client_capped(p_org uuid, p_user int, p_client_role int, p_member_role int, p_limit int, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_role integer;
 v_found boolean;
 v_count integer;
 v_status text;
BEGIN
 IF p_org IS NULL OR p_user IS NULL OR p_client_role IS NULL OR p_member_role IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004',
   MESSAGE = 'org_promote_client_capped: p_org, p_user, p_client_role and p_member_role are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'org_promote_client_capped: p_now is the server clock';
 END IF;
 IF p_limit IS NOT NULL AND p_limit < 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'org_promote_client_capped: p_limit is a count of members';
 END IF;
 IF p_member_role = p_client_role
  OR NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_client_role AND r.organization_id = p_org)
  OR NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_member_role AND r.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = '22023',
   MESSAGE = 'org_promote_client_capped: both roles are this organisation''s, and the member role is not the Client role';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('org_member_cap:' || p_org::text, 0));
 SELECT u.role_id INTO v_role
  FROM public.users u
  WHERE u.id = p_user AND u.organization_id = p_org
  FOR UPDATE;
 v_found := FOUND;
 SELECT count(*)::integer INTO v_count
  FROM public.users u
  WHERE u.organization_id = p_org AND u.deleted_at IS NULL AND u.role_id <> p_client_role;
 IF NOT v_found THEN
  v_status := 'not_found';
 ELSIF v_role IS NOT DISTINCT FROM p_member_role THEN
  v_status := 'already_member';
 ELSIF v_role IS DISTINCT FROM p_client_role THEN
  v_status := 'not_client';
 ELSIF p_limit IS NOT NULL AND v_count >= p_limit THEN
  v_status := 'at_capacity';
 ELSE
  UPDATE public.users u SET role_id = p_member_role
   WHERE u.id = p_user AND u.organization_id = p_org AND u.role_id = p_client_role;
  IF FOUND THEN
   v_status := 'promoted';
   SELECT count(*)::integer INTO v_count
    FROM public.users u
    WHERE u.organization_id = p_org AND u.deleted_at IS NULL AND u.role_id <> p_client_role;
  ELSE
   v_status := 'not_client';
  END IF;
 END IF;
 UPDATE public.organizations o SET member_count = v_count, member_count_last_updated = v_now WHERE o.id = p_org;
 RETURN jsonb_build_object('status', v_status, 'memberCount', v_count);
END
$$;

CREATE FUNCTION places_archive(p_org uuid, p_place bigint, p_actor int DEFAULT NULL::int) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_archived timestamptz;
 v_now timestamptz := now();
 v_stock integer;
 v_kit integer;
 v_issued integer;
 v_requests integer;
 v_kit_asks integer;
 v_line_asks integer;
BEGIN
 IF p_org IS NULL OR p_place IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'places_archive: p_org and p_place are required';
 END IF;
 SELECT p.archived_at INTO v_archived
  FROM public.quartermaster_locations p
  WHERE p.id = p_place AND p.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND THEN
  RETURN jsonb_build_object('result', 'missing');
 END IF;
 IF v_archived IS NOT NULL THEN
  RETURN jsonb_build_object('result', 'already');
 END IF;
 SELECT count(*) INTO v_stock
  FROM public.v_warehouse_stock_with_qty v
  WHERE v.organization_id = p_org AND v.location_id = p_place AND (v.quantity_on_hand <> 0 OR v.quantity_reserved > 0);
 SELECT count(*) INTO v_kit
  FROM public.quartermaster_inventory i
  WHERE i.organization_id = p_org AND i.location_id = p_place AND NOT coalesce(i.is_archived, false)
  AND coalesce((SELECT sum(m.delta) FROM public.quartermaster_inventory_movements m
      WHERE m.inventory_id = i.id AND m.organization_id = p_org), 0) <> 0;
 SELECT count(*) INTO v_issued
  FROM public.quartermaster_issuances x
  JOIN public.quartermaster_inventory i ON i.id = x.inventory_id AND i.organization_id = p_org AND i.location_id = p_place
  WHERE x.organization_id = p_org AND x.status IN ('requested', 'active');
 SELECT count(*) INTO v_requests
  FROM public.warehouse_requests r
  JOIN public.warehouse_stock s ON s.id = r.stock_id AND s.organization_id = p_org AND s.location_id = p_place
  WHERE r.organization_id = p_org AND r.status IN ('pending', 'approved');
 SELECT count(*) INTO v_kit_asks
  FROM public.logistics_supply_asks a
  WHERE a.organization_id = p_org AND a.location_id = p_place AND a.status = 'open';
 SELECT count(*) INTO v_line_asks
  FROM public.logistics_supply_asks a
  JOIN public.warehouse_stock s ON s.id = a.warehouse_stock_id AND s.organization_id = p_org AND s.location_id = p_place
  WHERE a.organization_id = p_org AND a.status = 'open';
 IF v_stock + v_kit + v_issued + v_requests + v_kit_asks + v_line_asks > 0 THEN
  RETURN jsonb_build_object('result', 'in_use', 'usage', jsonb_build_object(
   'stockRows', v_stock, 'qmItems', v_kit, 'openIssuances', v_issued, 'openRequests', v_requests,
   'openKitAsks', v_kit_asks, 'openStockAsks', v_line_asks));
 END IF;
 UPDATE public.quartermaster_locations
  SET archived_at = v_now, archived_by_id = p_actor, updated_at = v_now
  WHERE id = p_place AND organization_id = p_org;
 RETURN jsonb_build_object('result', 'archived');
END
$$;

CREATE FUNCTION platform_org_signal_facts() RETURNS TABLE(org_id uuid, client_count int, discord_configured bool) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 WITH sys AS (
 SELECT r.organization_id,
   r.id,
   row_number() OVER (PARTITION BY r.organization_id ORDER BY r.id) AS rn,
   count(*) OVER (PARTITION BY r.organization_id) AS n
 FROM public.roles r
 WHERE r.is_system = true
 ),
 by_slot AS (
 SELECT organization_id, id AS role_id
 FROM sys
 WHERE rn = 1 AND n >= 4
 ),
 by_name AS (
 SELECT DISTINCT ON (r.organization_id) r.organization_id, r.id AS role_id
 FROM public.roles r
 WHERE lower(btrim(r.name)) = 'client'
  AND NOT EXISTS (SELECT 1 FROM by_slot b WHERE b.organization_id = r.organization_id)
 ORDER BY r.organization_id, r.id
 ),
 client_roles AS (
 SELECT organization_id, role_id FROM by_slot
 UNION ALL
 SELECT organization_id, role_id FROM by_name
 )
 SELECT o.id AS org_id,
   COALESCE((
   SELECT count(*)::integer
   FROM public.users u
   JOIN client_roles cr ON cr.organization_id = o.id AND cr.role_id = u.role_id
   WHERE u.organization_id = o.id
    AND u.deleted_at IS NULL
   ), 0) AS client_count,
   EXISTS (
   SELECT 1
   FROM public.settings s
   WHERE s.organization_id = o.id
    AND s.key = 'discordConfig'
    AND COALESCE(s.value->>'clientId', '') <> ''
    AND COALESCE(s.value->>'botToken', '') <> ''
   ) AS discord_configured
 FROM public.organizations o;
$$;

CREATE FUNCTION platform_resolve_notice(p_target uuid, p_title text, p_still_works text, p_now timestamptz) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_component text;
 v_audience text;
 v_started timestamptz;
 v_id uuid;
BEGIN
 IF p_target IS NULL OR p_title IS NULL OR p_still_works IS NULL OR p_now IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'platform_resolve_notice: an argument is missing';
 END IF;
 UPDATE public.platform_announcements a
  SET resolved_at = p_now, updated_at = p_now, expires_at = p_now
  WHERE a.id = p_target
  AND a.kind IN ('incident', 'degraded')
  AND a.is_active IS TRUE
  AND a.resolved_at IS NULL
 RETURNING a.component, a.audience, COALESCE(a.starts_at, a.created_at)
   INTO v_component, v_audience, v_started;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'notice_not_live';
 END IF;
 INSERT INTO public.platform_announcements
  (title, content, type, audience, is_active, kind, component, still_works, starts_at, ends_at, resolves_id, expires_at)
 VALUES (p_title, p_still_works, 'info', v_audience, true, 'resolved', v_component, p_still_works, v_started, p_now, p_target,
   p_now + interval '24 hours')
 RETURNING id INTO v_id;
 RETURN v_id;
END
$$;

CREATE FUNCTION platform_roster_over(p_alert_at int, p_limit int) RETURNS TABLE(over_org uuid, over_slug text, over_name text, over_users bigint) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 IF p_alert_at IS NULL OR p_alert_at < 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'platform_roster_over: the line is a count of 0 or more';
 END IF;
 IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'platform_roster_over: name 1 to 1000 orgs';
 END IF;
 RETURN QUERY
  SELECT c.org, o.slug, o.name, c.n
   FROM (SELECT u.organization_id AS org, count(*) AS n
     FROM public.users u
     WHERE u.deleted_at IS NULL AND u.organization_id IS NOT NULL
     GROUP BY u.organization_id
    HAVING count(*) > p_alert_at) AS c
   LEFT JOIN public.organizations o ON o.id = c.org
   ORDER BY c.n DESC, c.org
   LIMIT p_limit;
END;
$$;

CREATE FUNCTION public_stats_for_org(org_id uuid) RETURNS TABLE(total_completed int, avg_rating_times10 int, avg_response_minutes int, last30_completed int) LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
 SELECT
  COUNT(*) FILTER (WHERE status = 'Success')::int AS total_completed,
  COALESCE(
   ROUND(AVG(client_rating) FILTER (WHERE client_rating IS NOT NULL) * 10),
   0
  )::int AS avg_rating_times10,
  COALESCE(
   ROUND(
    AVG(EXTRACT(EPOCH FROM (updated_at - created_at)) / 60.0)
     FILTER (WHERE status = 'Success')
   ),
   0
  )::int AS avg_response_minutes,
  COUNT(*) FILTER (
   WHERE status = 'Success' AND updated_at > now() - interval '30 days'
  )::int AS last30_completed
 FROM public.service_requests
 WHERE organization_id = org_id;
$$;

CREATE FUNCTION qm_adjust_inventory(p_inventory_id bigint, p_delta int, p_reason text, p_actor_id int, p_notes text) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_org_id uuid;
 v_new_id uuid;
 v_on_hand integer;
BEGIN
 IF p_delta = 0 THEN
  RAISE EXCEPTION 'Delta cannot be zero';
 END IF;
 IF p_reason NOT IN ('initial', 'adjust', 'loss', 'destruction') THEN
  RAISE EXCEPTION 'Invalid adjustment reason: %', p_reason;
 END IF;
 SELECT organization_id INTO v_org_id
  FROM public.quartermaster_inventory WHERE id = p_inventory_id FOR UPDATE;
 IF v_org_id IS NULL THEN
  RAISE EXCEPTION 'Inventory % not found', p_inventory_id;
 END IF;
 IF p_delta < 0 THEN
  SELECT v.quantity_on_hand INTO v_on_hand FROM public.v_qm_inventory_with_qty v WHERE v.id = p_inventory_id;
  IF coalesce(v_on_hand, 0)::bigint + p_delta < 0 THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'There is not enough of this on hand.', DETAIL = p_inventory_id::text;
  END IF;
 END IF;
 INSERT INTO public.quartermaster_inventory_movements
  (organization_id, inventory_id, delta, reason, actor_user_id, notes)
 VALUES
  (v_org_id, p_inventory_id, p_delta, p_reason, p_actor_id, p_notes)
 RETURNING id INTO v_new_id;
 RETURN v_new_id;
END;
$$;

CREATE FUNCTION qm_catalog_platform_readonly_trg() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF (TG_OP = 'DELETE' AND OLD.source = 'platform')
  OR (TG_OP = 'UPDATE' AND OLD.source = 'platform') THEN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
   RAISE EXCEPTION 'Platform catalog rows are read-only (caller=%)', current_user
    USING ERRCODE = 'insufficient_privilege';
  END IF;
 END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;

CREATE FUNCTION qm_fulfil_issuance(p_issuance_id bigint, p_actor_id int) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_inv_id bigint;
 v_org_id uuid;
 v_qty integer;
 v_rows integer;
 v_on_hand integer;
 v_held integer;
BEGIN
 SELECT inventory_id, organization_id, quantity
  INTO v_inv_id, v_org_id, v_qty
  FROM public.quartermaster_issuances
  WHERE id = p_issuance_id;
 IF v_inv_id IS NULL THEN RETURN 0; END IF;
 PERFORM 1 FROM public.quartermaster_inventory WHERE id = v_inv_id FOR UPDATE;
 IF EXISTS (SELECT 1 FROM public.quartermaster_issuances x WHERE x.id = p_issuance_id AND x.status = 'requested') THEN
  SELECT v.quantity_on_hand, v.quantity_held INTO v_on_hand, v_held
   FROM public.v_qm_inventory_with_qty v WHERE v.id = v_inv_id;
  IF coalesce(v_on_hand, 0) < v_qty THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'There is not enough of this on hand.', DETAIL = v_inv_id::text;
  END IF;
  IF v_on_hand - coalesce(v_held, 0) < v_qty THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Some of this is sold and held for a buyer.', DETAIL = v_inv_id::text;
  END IF;
 END IF;
 UPDATE public.quartermaster_issuances
  SET status = 'active',
   issued_by_user_id = p_actor_id,
   issued_at = now(),
   updated_at = now()
  WHERE id = p_issuance_id AND status = 'requested';
 GET DIAGNOSTICS v_rows = ROW_COUNT;
 IF v_rows = 0 THEN RETURN 0; END IF;
 INSERT INTO public.quartermaster_inventory_movements
  (organization_id, inventory_id, delta, reason, actor_user_id, related_issuance_id)
 VALUES
  (v_org_id, v_inv_id, -v_qty, 'issue', p_actor_id, p_issuance_id);
 RETURN 1;
END;
$$;

CREATE FUNCTION qm_issue_bulk(p_issued_to int, p_due_back_at timestamptz, p_actor_id int, p_notes text, p_operation_uuid uuid, p_lines jsonb) RETURNS bigint[] LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_line jsonb;
 v_inventory_id bigint;
 v_quantity integer;
 v_ids bigint[] := ARRAY[]::bigint[];
BEGIN
 IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
  RAISE EXCEPTION 'Lines must be a non-empty JSON array';
 END IF;
 FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
 LOOP
  v_inventory_id := NULLIF(v_line->>'inventory_id', '')::bigint;
  v_quantity := NULLIF(v_line->>'quantity', '')::integer;
  IF v_inventory_id IS NULL THEN RAISE EXCEPTION 'Each line needs inventory_id'; END IF;
  IF v_quantity IS NULL THEN RAISE EXCEPTION 'Each line needs quantity'; END IF;
  v_ids := array_append(v_ids, public.qm_issue_direct(
   v_inventory_id, p_issued_to, v_quantity, p_due_back_at, p_actor_id, p_notes, p_operation_uuid));
 END LOOP;
 RETURN v_ids;
END
$$;

CREATE FUNCTION qm_issue_direct(p_inventory_id bigint, p_issued_to int, p_quantity int, p_due_back_at timestamptz, p_actor_id int, p_notes text, p_operation_uuid uuid) RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_org_id uuid;
 v_issuance_id bigint;
 v_on_hand integer;
 v_held integer;
BEGIN
 IF p_quantity IS NULL OR p_quantity <= 0 THEN
  RAISE EXCEPTION 'Quantity must be positive';
 END IF;
 SELECT i.organization_id INTO v_org_id
  FROM public.quartermaster_inventory i
  WHERE i.id = p_inventory_id
  FOR UPDATE;
 IF v_org_id IS NULL THEN
  RAISE EXCEPTION 'Inventory % not found', p_inventory_id;
 END IF;
 SELECT v.quantity_on_hand, v.quantity_held INTO v_on_hand, v_held
  FROM public.v_qm_inventory_with_qty v WHERE v.id = p_inventory_id;
 IF coalesce(v_on_hand, 0) < p_quantity THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'There is not enough of this on hand.', DETAIL = p_inventory_id::text;
 END IF;
 IF v_on_hand - coalesce(v_held, 0) < p_quantity THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Some of this is sold and held for a buyer.', DETAIL = p_inventory_id::text;
 END IF;
 INSERT INTO public.quartermaster_issuances
  (organization_id, inventory_id, issued_to_user_id, quantity, status,
   requested_at, issued_at, due_back_at, issued_by_user_id, notes, operation_uuid)
 VALUES
  (v_org_id, p_inventory_id, p_issued_to, p_quantity, 'active',
   now(), now(), p_due_back_at, p_actor_id, p_notes, p_operation_uuid)
 RETURNING id INTO v_issuance_id;
 INSERT INTO public.quartermaster_inventory_movements
  (organization_id, inventory_id, delta, reason, actor_user_id, related_issuance_id)
 VALUES
  (v_org_id, p_inventory_id, -p_quantity, 'issue', p_actor_id, v_issuance_id);
 RETURN v_issuance_id;
END
$$;

CREATE FUNCTION qm_issue_unit_ask(p_org uuid, p_ask uuid, p_actor int, p_members int[], p_now timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_unit integer;
 v_status text;
 v_op uuid;
 v_due timestamptz;
 v_members integer[];
 v_count integer;
 v_lines jsonb;
 v_line record;
 v_on_hand integer;
 v_member integer;
 v_ids bigint[] := ARRAY[]::bigint[];
BEGIN
 SELECT a.unit_id, a.status, a.operation_uuid, a.due_back_at
  INTO v_unit, v_status, v_op, v_due
  FROM public.qm_unit_asks a
  WHERE a.id = p_ask AND a.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND OR v_status <> 'requested' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'unit_ask_not_open';
 END IF;
 SELECT coalesce(array_agg(x.m ORDER BY x.m), ARRAY[]::integer[]) INTO v_members
  FROM (SELECT DISTINCT m FROM unnest(p_members) AS t(m) WHERE m IS NOT NULL) x;
 IF cardinality(v_members) = 0 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'unit_ask_no_members';
 END IF;
 PERFORM 1
  FROM public.users u
  WHERE u.id = ANY (v_members) AND u.organization_id = p_org AND u.unit_id = v_unit
  AND u.deleted_at IS NULL AND u.departed_at IS NULL
  ORDER BY u.id
  FOR SHARE;
 GET DIAGNOSTICS v_count = ROW_COUNT;
 IF v_count <> cardinality(v_members) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'unit_ask_member_moved';
 END IF;
 SELECT jsonb_agg(jsonb_build_object('inventory_id', l.inventory_id, 'quantity', l.quantity_each) ORDER BY l.inventory_id)
  INTO v_lines
  FROM public.qm_unit_ask_lines l
  WHERE l.ask_id = p_ask AND l.organization_id = p_org;
 IF v_lines IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'unit_ask_no_lines';
 END IF;
 FOR v_line IN
  SELECT l.inventory_id, l.quantity_each, i.is_archived
   FROM public.qm_unit_ask_lines l
   JOIN public.quartermaster_inventory i ON i.id = l.inventory_id AND i.organization_id = l.organization_id
   WHERE l.ask_id = p_ask AND l.organization_id = p_org
   ORDER BY l.inventory_id
   FOR UPDATE OF i
 LOOP
  SELECT v.quantity_on_hand INTO v_on_hand
   FROM public.v_qm_inventory_with_qty v WHERE v.id = v_line.inventory_id;
  IF v_line.is_archived OR coalesce(v_on_hand, 0) < v_line.quantity_each * cardinality(v_members) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'unit_ask_short', DETAIL = v_line.inventory_id::text;
  END IF;
 END LOOP;
 FOREACH v_member IN ARRAY v_members LOOP
  v_ids := v_ids || public.qm_issue_bulk(v_member, v_due, p_actor, NULL::text, v_op, v_lines);
 END LOOP;
 UPDATE public.quartermaster_issuances
  SET unit_ask_id = p_ask
  WHERE organization_id = p_org AND id = ANY (v_ids);
 UPDATE public.qm_unit_asks
  SET status = 'issued', decided_by = p_actor, decided_at = coalesce(p_now, now()), updated_at = coalesce(p_now, now())
  WHERE id = p_ask AND organization_id = p_org;
 RETURN jsonb_build_object('members', to_jsonb(v_members), 'issuances', to_jsonb(v_ids));
END
$$;

CREATE FUNCTION qm_merge_and_archive(p_source_id bigint, p_sibling_id bigint, p_actor_id int) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_org_id uuid;
 v_archived boolean;
 v_on_hand integer;
 v_open_count integer;
 v_moved integer := 0;
 v_merged boolean := false;
BEGIN
 SELECT organization_id, is_archived
  INTO v_org_id, v_archived
  FROM public.quartermaster_inventory
  WHERE id = p_source_id
  FOR UPDATE;
 IF v_org_id IS NULL THEN
  RAISE EXCEPTION 'Inventory % not found', p_source_id;
 END IF;
 IF v_archived THEN
  RETURN jsonb_build_object('archived', true, 'merged', false, 'movedQuantity', 0, 'siblingId', NULL);
 END IF;
 SELECT count(*) INTO v_open_count
  FROM public.quartermaster_issuances
  WHERE inventory_id = p_source_id
  AND status IN ('requested', 'active');
 IF v_open_count > 0 THEN
  RAISE EXCEPTION 'Inventory % has outstanding issuances', p_source_id;
 END IF;
 IF p_sibling_id IS NOT NULL THEN
  IF p_sibling_id = p_source_id THEN
   RAISE EXCEPTION 'Sibling must differ from source';
  END IF;
  PERFORM 1
   FROM public.quartermaster_inventory
   WHERE id = p_sibling_id
   AND organization_id = v_org_id
   AND is_archived = false
   FOR UPDATE;
  IF NOT FOUND THEN
   p_sibling_id := NULL;
  END IF;
 END IF;
 SELECT COALESCE(SUM(delta), 0) INTO v_on_hand
  FROM public.quartermaster_inventory_movements
  WHERE inventory_id = p_source_id;
 IF p_sibling_id IS NOT NULL AND v_on_hand <> 0 THEN
  INSERT INTO public.quartermaster_inventory_movements
   (organization_id, inventory_id, delta, reason, actor_user_id, notes)
  VALUES
   (v_org_id, p_source_id, -v_on_hand, 'adjust', p_actor_id,
    'Merged into inventory #' || p_sibling_id || ' on removal');
  INSERT INTO public.quartermaster_inventory_movements
   (organization_id, inventory_id, delta, reason, actor_user_id, notes)
  VALUES
   (v_org_id, p_sibling_id, v_on_hand, 'adjust', p_actor_id,
    'Merged from inventory #' || p_source_id || ' on removal');
  v_moved := v_on_hand;
  v_merged := true;
 END IF;
 UPDATE public.quartermaster_inventory
  SET is_archived = true, updated_at = now()
  WHERE id = p_source_id;
 RETURN jsonb_build_object(
  'archived', true,
  'merged', v_merged,
  'movedQuantity', v_moved,
  'siblingId', p_sibling_id
 );
END;
$$;

CREATE FUNCTION qm_overview_stats(p_org_id uuid) RETURNS TABLE(total_items bigint, items_on_issue bigint, distinct_skus bigint, pending_requests bigint, overdue_count bigint) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 RETURN QUERY
 SELECT
  COALESCE((
   SELECT SUM(m.delta)::bigint
   FROM public.quartermaster_inventory_movements m
   JOIN public.quartermaster_inventory i ON i.id = m.inventory_id
   WHERE i.organization_id = p_org_id AND i.is_archived = false
  ), 0) AS total_items,
  COALESCE((
   SELECT SUM(quantity)::bigint
   FROM public.quartermaster_issuances
   WHERE organization_id = p_org_id AND status = 'active'
  ), 0) AS items_on_issue,
  (
   SELECT COUNT(*)::bigint
   FROM public.quartermaster_inventory
   WHERE organization_id = p_org_id AND is_archived = false
  ) AS distinct_skus,
  (
   SELECT COUNT(*)::bigint
   FROM public.quartermaster_issuances
   WHERE organization_id = p_org_id AND status = 'requested'
  ) AS pending_requests,
  (
   SELECT COUNT(*)::bigint
   FROM public.quartermaster_issuances
   WHERE organization_id = p_org_id
    AND status = 'active'
    AND due_back_at IS NOT NULL
    AND due_back_at < now()
  ) AS overdue_count;
END;
$$;

CREATE FUNCTION qm_record_counts(p_org uuid, p_user_ids int[]) RETURNS TABLE(user_id int, era int, on_time bigint, late bigint, damaged bigint, written_off bigint, wiped bigint, holding bigint, overdue bigint) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 IF p_org IS NULL OR p_user_ids IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'qm_record_counts: an argument is missing';
 END IF;
 IF cardinality(p_user_ids) > 200 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'qm_record_counts: at most 200 members';
 END IF;
 RETURN QUERY
 WITH eras AS (
  SELECT e.number, e.started_at
   FROM public.org_eras e
   WHERE e.organization_id = p_org AND e.reversed_at IS NULL
 ), issued AS (
  SELECT x.issued_to_user_id AS uid, x.status, x.outcome, x.due_back_at,
    COALESCE((SELECT max(e.number) FROM eras e WHERE e.started_at <= x.issued_at), 1) AS era_no
   FROM public.quartermaster_issuances x
   WHERE x.organization_id = p_org
   AND x.issued_to_user_id = ANY (p_user_ids)
   AND x.issued_at IS NOT NULL
 )
 SELECT i.uid, i.era_no,
   count(*) FILTER (WHERE i.outcome = 'returned_on_time'),
   count(*) FILTER (WHERE i.outcome = 'returned_late'),
   count(*) FILTER (WHERE i.outcome = 'returned_damaged'),
   count(*) FILTER (WHERE i.outcome IN ('lost', 'destroyed_in_action')),
   count(*) FILTER (WHERE i.status = 'wiped'),
   count(*) FILTER (WHERE i.status = 'active'),
   count(*) FILTER (WHERE i.status = 'active' AND i.due_back_at IS NOT NULL AND i.due_back_at < now())
  FROM issued i
  GROUP BY i.uid, i.era_no
  ORDER BY i.uid, i.era_no;
END
$$;

CREATE FUNCTION qm_return_bulk(p_actor_id int, p_notes text, p_lines jsonb) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_line jsonb;
 v_iss_id bigint;
 v_qty integer;
 v_outcome text;
 v_count integer := 0;
 v_result integer;
BEGIN
 IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
  RAISE EXCEPTION 'Lines must be a non-empty JSON array';
 END IF;
 FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
 LOOP
  v_iss_id := NULLIF(v_line->>'issuance_id', '')::bigint;
  v_qty := NULLIF(v_line->>'returned_quantity', '')::integer;
  v_outcome := v_line->>'outcome';
  IF v_iss_id IS NULL THEN RAISE EXCEPTION 'Each line needs issuance_id'; END IF;
  IF v_qty IS NULL THEN RAISE EXCEPTION 'Each line needs returned_quantity'; END IF;
  IF v_outcome IS NULL OR v_outcome = '' THEN RAISE EXCEPTION 'Each line needs outcome'; END IF;
  v_result := public.qm_return_issuance(v_iss_id, v_qty, v_outcome, p_actor_id, p_notes);
  v_count := v_count + v_result;
 END LOOP;
 RETURN v_count;
END;
$$;

CREATE FUNCTION qm_return_issuance(p_issuance_id bigint, p_returned_qty int, p_outcome text, p_actor_id int, p_notes text) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_inv_id bigint;
 v_org_id uuid;
 v_qty integer;
 v_rows integer;
BEGIN
 IF p_outcome NOT IN ('returned_on_time', 'returned_late', 'returned_damaged') THEN
  RAISE EXCEPTION 'Invalid return outcome: %', p_outcome;
 END IF;
 SELECT inventory_id, organization_id, quantity
  INTO v_inv_id, v_org_id, v_qty
  FROM public.quartermaster_issuances
  WHERE id = p_issuance_id;
 IF v_inv_id IS NULL THEN RETURN 0; END IF;
 IF p_returned_qty IS NULL OR p_returned_qty < 0 OR p_returned_qty > v_qty THEN
  RAISE EXCEPTION 'Returned quantity % is outside issued range [0, %]', p_returned_qty, v_qty;
 END IF;
 PERFORM 1 FROM public.quartermaster_inventory WHERE id = v_inv_id FOR UPDATE;
 UPDATE public.quartermaster_issuances
  SET status = 'returned',
   returned_at = now(),
   returned_quantity = p_returned_qty,
   outcome = p_outcome,
   closed_by_user_id = p_actor_id,
   notes = CASE WHEN p_notes IS NOT NULL AND p_notes <> ''
         THEN COALESCE(notes, '') ||
           CASE WHEN notes IS NOT NULL AND notes <> '' THEN E'\n' ELSE '' END ||
           '[return] ' || p_notes
         ELSE notes END,
   updated_at = now()
  WHERE id = p_issuance_id AND status = 'active';
 GET DIAGNOSTICS v_rows = ROW_COUNT;
 IF v_rows = 0 THEN RETURN 0; END IF;
 IF p_returned_qty > 0 THEN
  INSERT INTO public.quartermaster_inventory_movements
   (organization_id, inventory_id, delta, reason, actor_user_id, related_issuance_id)
  VALUES
   (v_org_id, v_inv_id, p_returned_qty, 'return', p_actor_id, p_issuance_id);
 END IF;
 RETURN 1;
END;
$$;

CREATE FUNCTION qm_transfer_inventory(p_org uuid, p_source bigint, p_quantity int, p_to_place bigint, p_condition text, p_actor int) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_catalog bigint;
 v_custom text;
 v_place bigint;
 v_cond text;
 v_archived boolean;
 v_to_cond text;
 v_place_off timestamptz;
 v_on_hand integer;
 v_held integer;
 v_target bigint;
 v_created boolean := false;
BEGIN
 IF p_org IS NULL OR p_source IS NULL OR p_quantity IS NULL OR p_actor IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'qm_transfer_inventory: p_org, p_source, p_quantity and p_actor are required';
 END IF;
 IF p_quantity < 1 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'qm_transfer_inventory: p_quantity is a whole number from 1';
 END IF;
 IF p_condition IS NOT NULL AND p_condition NOT IN ('pristine', 'used', 'damaged', 'broken') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'qm_transfer_inventory: p_condition is not a condition';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'qm_transfer_inventory: p_actor is not a member of the org';
 END IF;
 SELECT i.catalog_id, i.custom_name, i.location_id, i.condition, coalesce(i.is_archived, false)
  INTO v_catalog, v_custom, v_place, v_cond, v_archived
  FROM public.quartermaster_inventory i
  WHERE i.id = p_source AND i.organization_id = p_org
  FOR UPDATE;
 IF NOT FOUND OR v_archived THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'line_gone';
 END IF;
 v_to_cond := coalesce(p_condition, v_cond);
 IF p_to_place IS NOT DISTINCT FROM v_place AND v_to_cond = v_cond THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'same_line';
 END IF;
 IF p_to_place IS NOT NULL THEN
  SELECT p.archived_at INTO v_place_off
   FROM public.quartermaster_locations p
   WHERE p.id = p_to_place AND p.organization_id = p_org
   FOR KEY SHARE;
  IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'place_gone';
  END IF;
  IF v_place_off IS NOT NULL THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'place_archived';
  END IF;
 END IF;
 SELECT v.quantity_on_hand, v.quantity_held INTO v_on_hand, v_held
  FROM public.v_qm_inventory_with_qty v WHERE v.id = p_source;
 IF p_quantity > coalesce(v_on_hand, 0) - 1 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'over_on_hand';
 END IF;
 IF coalesce(v_held, 0) > 0 AND v_on_hand - p_quantity < v_held THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Some of this is sold and held for a buyer.';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
  'qm_line:' || p_org::text || ':' || coalesce(v_catalog::text, '') || ':' || coalesce(v_custom, '') || ':'
  || coalesce(p_to_place::text, '') || ':' || v_to_cond, 0));
 SELECT i.id INTO v_target
  FROM public.quartermaster_inventory i
  WHERE i.organization_id = p_org
  AND NOT coalesce(i.is_archived, false)
  AND i.id <> p_source
  AND i.catalog_id IS NOT DISTINCT FROM v_catalog
  AND i.custom_name IS NOT DISTINCT FROM v_custom
  AND i.location_id IS NOT DISTINCT FROM p_to_place
  AND i.condition = v_to_cond
  ORDER BY i.id
  LIMIT 1
  FOR UPDATE;
 IF v_target IS NULL THEN
  INSERT INTO public.quartermaster_inventory (organization_id, catalog_id, custom_name, location_id, condition)
  VALUES (p_org, v_catalog, v_custom, p_to_place, v_to_cond)
  RETURNING id INTO v_target;
  v_created := true;
 END IF;
 INSERT INTO public.quartermaster_inventory_movements (organization_id, inventory_id, delta, reason, actor_user_id)
 VALUES (p_org, p_source, -p_quantity, 'transfer', p_actor),
   (p_org, v_target, p_quantity, 'transfer', p_actor);
 UPDATE public.quartermaster_inventory SET updated_at = now()
  WHERE id IN (p_source, v_target) AND organization_id = p_org;
 RETURN jsonb_build_object('targetId', v_target, 'created', v_created, 'left', v_on_hand - p_quantity);
END
$$;

CREATE FUNCTION qm_write_off_issuance(p_issuance_id bigint, p_outcome text, p_actor_id int, p_notes text) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_rows integer;
BEGIN
 IF p_outcome NOT IN ('lost', 'destroyed_in_action') THEN
  RAISE EXCEPTION 'Invalid write-off outcome: %', p_outcome;
 END IF;
 UPDATE public.quartermaster_issuances
  SET status = 'written_off',
   returned_at = now(),
   returned_quantity = 0,
   outcome = p_outcome,
   closed_by_user_id = p_actor_id,
   notes = CASE WHEN p_notes IS NOT NULL AND p_notes <> ''
         THEN COALESCE(notes, '') ||
           CASE WHEN notes IS NOT NULL AND notes <> '' THEN E'\n' ELSE '' END ||
           '[write-off] ' || p_notes
         ELSE notes END,
   updated_at = now()
  WHERE id = p_issuance_id AND status = 'active';
 GET DIAGNOSTICS v_rows = ROW_COUNT;
 RETURN v_rows;
END;
$$;

CREATE FUNCTION release_cron_lock(p_job_name text, p_worker_id text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
 UPDATE public.cron_locks
  SET locked_until = now(),
   updated_at = now()
  WHERE job_name = p_job_name
  AND worker_id = p_worker_id;
$$;

CREATE FUNCTION settings_member_value(s settings) RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT CASE
  WHEN s.key = 'brandingConfig' AND jsonb_typeof(s.value) = 'object'
   THEN (s.value - 'termsOfService' - 'termsOfServiceSet')
     || jsonb_build_object('termsOfServiceSet',
      coalesce(jsonb_typeof(s.value -> 'termsOfService') = 'string'
         AND (s.value ->> 'termsOfService') ~ '[^\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]',
         false))
  ELSE s.value
 END
$$;

CREATE FUNCTION settings_replace_if_unchanged(p_org uuid, p_key text, p_expected jsonb, p_next jsonb) RETURNS bool LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF p_org IS NULL OR p_key IS NULL OR p_expected IS NULL OR p_next IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'settings_replace_if_unchanged: an argument is missing';
 END IF;
 UPDATE public.settings s
  SET value = p_next
  WHERE s.organization_id = p_org
  AND s.key = p_key
  AND s.value = p_expected;
 RETURN FOUND;
END
$$;

CREATE FUNCTION structure_reorder(p_org uuid, p_kind text, p_ids int[], p_parent int DEFAULT NULL::int) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_set integer[];
 v_n integer;
BEGIN
 IF p_org IS NULL OR p_kind IS NULL OR p_ids IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'structure_reorder: an argument is missing';
 END IF;
 IF p_kind NOT IN ('ranks', 'units') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'structure_reorder: unknown kind';
 END IF;
 IF p_kind = 'ranks' AND p_parent IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'structure_reorder: a rank has no parent';
 END IF;
 IF p_kind = 'ranks' THEN
  SELECT array_agg(s.id ORDER BY s.id) INTO v_set
   FROM (SELECT r.id FROM public.ranks r WHERE r.organization_id = p_org ORDER BY r.id FOR UPDATE) s;
 ELSE
  SELECT array_agg(s.id ORDER BY s.id) INTO v_set
   FROM (SELECT u.id FROM public.units u
     WHERE u.organization_id = p_org AND u.parent_unit_id IS NOT DISTINCT FROM p_parent
     ORDER BY u.id FOR UPDATE) s;
 END IF;
 IF v_set IS NULL
  OR cardinality(p_ids) <> cardinality(v_set)
  OR array_position(p_ids, NULL) IS NOT NULL
  OR (SELECT count(DISTINCT x) FROM unnest(p_ids) AS x) <> cardinality(p_ids)
  OR NOT (p_ids <@ v_set AND v_set <@ p_ids) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'reorder_set_changed';
 END IF;
 IF p_kind = 'ranks' THEN
  UPDATE public.ranks r
   SET sort_order = 10 * o.ord
   FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
   WHERE r.id = o.id AND r.organization_id = p_org;
 ELSE
  UPDATE public.units u
   SET sort_order = 10 * o.ord
   FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
   WHERE u.id = o.id AND u.organization_id = p_org;
 END IF;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 RETURN v_n;
END
$$;

CREATE FUNCTION support_cast_voice(p_org uuid, p_user int, p_thread uuid) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
 v_kind text;
 v_state text;
 v_votable boolean;
 v_card uuid;
 v_used integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('support_voice:' || p_org::text || ':' || p_user::text, 0));
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That member is not in this organisation.';
 END IF;
 SELECT t.kind, t.state, t.votable, t.roadmap_item_id INTO v_kind, v_state, v_votable, v_card
  FROM public.support_threads t WHERE t.id = p_thread FOR UPDATE;
 IF NOT FOUND OR NOT v_votable THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That card is not open to voices.';
 END IF;
 IF v_kind = 'fault' THEN
  IF v_state <> 'reproduced' THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A fault takes voices only once the platform has confirmed it.';
  END IF;
 ELSIF v_kind = 'ask' THEN
  IF v_state NOT IN ('considering', 'on_roadmap')
   OR NOT EXISTS (SELECT 1 FROM public.platform_roadmap_items c WHERE c.id = v_card AND c.publish_status = 'published') THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'An ask takes voices only once the platform has published it.';
  END IF;
 ELSE
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That kind of thread takes no voices.';
 END IF;
 IF EXISTS (SELECT 1 FROM public.support_voices v WHERE v.thread_id = p_thread AND v.organization_id = p_org AND v.user_id = p_user) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Your voice is already on this card.';
 END IF;
 SELECT count(*)::integer INTO v_used FROM public.support_voices v
  WHERE v.organization_id = p_org AND v.user_id = p_user AND v.month = v_month;
 IF v_used >= 5 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'You have used your five voices this month. They come back on the first.';
 END IF;
 INSERT INTO public.support_voices (organization_id, user_id, thread_id, month) VALUES (p_org, p_user, p_thread, v_month);
 RETURN 5 - v_used - 1;
END
$$;

CREATE FUNCTION support_decide_thread(p_thread uuid, p_state text, p_words text, p_build text, p_line text, p_actor text) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_closes boolean := p_state = ANY (ARRAY['answered', 'fixed', 'not_a_bug', 'shipped', 'not_planned', 'declined', 'by_email', 'closed']);
 v_count integer;
BEGIN
 IF p_actor IS NULL OR p_actor NOT IN ('platform', 'system') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A thread is decided by the platform, never by a member.';
 END IF;
 IF p_state IS NULL OR p_state NOT IN ('with_platform', 'answered', 'reproduced', 'fixed', 'not_a_bug', 'cant_reproduce',
           'considering', 'on_roadmap', 'shipped', 'not_planned', 'declined', 'closed') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That is not a state a thread can take.';
 END IF;
 IF p_state IN ('answered', 'not_a_bug', 'not_planned', 'declined', 'by_email') AND btrim(coalesce(p_words, '')) = '' THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That decision needs its words.';
 END IF;
 IF char_length(p_words) > 1000 THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'The words on a decision are at most 1000 characters.';
 END IF;
 IF p_state = 'fixed' AND (btrim(coalesce(p_build, '')) = '' OR btrim(coalesce(p_line, '')) = '') THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'A fixed thread names its build and its changelog line.';
 END IF;
 PERFORM 1 FROM public.support_threads t WHERE t.id = p_thread FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That thread is not there.';
 END IF;
 WITH RECURSIVE kin (organization_id, id) AS (
  SELECT r.organization_id, r.id FROM public.support_reports r WHERE r.thread_id = p_thread
  UNION
  SELECT c.organization_id, c.id FROM public.support_reports c
   JOIN kin k ON c.organization_id = k.organization_id AND c.merged_into = k.id
 ), decided AS (
  UPDATE public.support_threads t
   SET state = p_state,
    fixed_in_build = coalesce(p_build, t.fixed_in_build),
    release_line = coalesce(p_line, t.release_line),
    votable = t.votable AND NOT v_closes,
    updated_at = now()
   WHERE t.id = p_thread
 ), moved AS (
  UPDATE public.support_reports r
   SET state = p_state,
    state_words = p_words,
    last_moved_at = now(),
    closed_at = CASE WHEN v_closes THEN coalesce(r.closed_at, now()) END
   FROM kin k
   WHERE r.organization_id = k.organization_id AND r.id = k.id
   AND (r.state <> p_state OR r.state_words IS DISTINCT FROM p_words)
  RETURNING r.organization_id, r.id
 ), told AS (
  INSERT INTO public.support_report_events (organization_id, report_id, actor, act, words)
  SELECT m.organization_id, m.id, p_actor, CASE WHEN p_state = 'shipped' THEN 'shipped' ELSE 'decided' END, p_words
   FROM moved m
  RETURNING 1
 )
 SELECT count(*)::integer INTO v_count FROM told;
 RETURN v_count;
END
$$;

CREATE FUNCTION support_withdraw_voice(p_org uuid, p_user int, p_thread uuid) RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
 v_votable boolean;
 v_used integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('support_voice:' || p_org::text || ':' || p_user::text, 0));
 SELECT t.votable INTO v_votable FROM public.support_threads t WHERE t.id = p_thread FOR UPDATE;
 IF EXISTS (SELECT 1 FROM public.support_voices v WHERE v.thread_id = p_thread AND v.organization_id = p_org AND v.user_id = p_user) THEN
  IF NOT v_votable THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'That card has moved on, so your voice stays on its history.';
  END IF;
  DELETE FROM public.support_voices v WHERE v.thread_id = p_thread AND v.organization_id = p_org AND v.user_id = p_user;
 END IF;
 SELECT count(*)::integer INTO v_used FROM public.support_voices v
  WHERE v.organization_id = p_org AND v.user_id = p_user AND v.month = v_month;
 RETURN greatest(5 - v_used, 0);
END
$$;

CREATE FUNCTION trusted_intel_feed_key_replace_if_unchanged(p_org uuid, p_feed uuid, p_expected text, p_next text) RETURNS bool LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF p_org IS NULL OR p_feed IS NULL OR p_expected IS NULL OR p_next IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'trusted_intel_feed_key_replace_if_unchanged: an argument is missing';
 END IF;
 UPDATE public.trusted_intel_feeds f
  SET api_key = p_next
  WHERE f.id = p_feed
  AND f.organization_id = p_org
  AND f.api_key = p_expected;
 RETURN FOUND;
END
$$;

CREATE FUNCTION try_acquire_cron_lock(p_job_name text, p_worker_id text, p_hold_seconds int) RETURNS bool LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
 INSERT INTO public.cron_locks AS cl (job_name, locked_until, locked_at, worker_id, updated_at)
 VALUES (
  p_job_name,
  now() + make_interval(secs => p_hold_seconds),
  now(),
  p_worker_id,
  now()
 )
 ON CONFLICT (job_name) DO UPDATE
  SET locked_until = now() + make_interval(secs => p_hold_seconds),
   locked_at = now(),
   worker_id = p_worker_id,
   updated_at = now()
  WHERE cl.locked_until < now()
 RETURNING (cl.worker_id = p_worker_id);
$$;

CREATE FUNCTION user_presence_create_for_new_user() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 INSERT INTO public.user_presence (user_id, organization_id)
 VALUES (NEW.id, NEW.organization_id)
 ON CONFLICT (user_id) DO NOTHING;
 RETURN NEW;
END;
$$;

CREATE FUNCTION warehouse_adjust_stock(p_stock_id bigint, p_delta int, p_reason text, p_actor_id int, p_notes text) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_org_id uuid;
 v_current integer;
 v_new_id uuid;
BEGIN
 IF p_delta = 0 THEN
  RAISE EXCEPTION 'Delta cannot be zero';
 END IF;
 IF p_reason NOT IN ('initial', 'adjust', 'restock', 'loss', 'destruction') THEN
  RAISE EXCEPTION 'Invalid adjustment reason: %', p_reason;
 END IF;
 SELECT organization_id INTO v_org_id
  FROM public.warehouse_stock WHERE id = p_stock_id FOR UPDATE;
 IF v_org_id IS NULL THEN
  RAISE EXCEPTION 'Warehouse stock % not found', p_stock_id;
 END IF;
 SELECT COALESCE(SUM(delta), 0) INTO v_current
  FROM public.warehouse_movements
  WHERE stock_id = p_stock_id;
 IF v_current + p_delta < 0 THEN
  RAISE EXCEPTION 'WAREHOUSE_INSUFFICIENT_STOCK: current %, delta %', v_current, p_delta;
 END IF;
 INSERT INTO public.warehouse_movements
  (organization_id, stock_id, delta, reason, actor_user_id, notes)
 VALUES
  (v_org_id, p_stock_id, p_delta, p_reason, p_actor_id, p_notes)
 RETURNING id INTO v_new_id;
 UPDATE public.warehouse_stock SET updated_at = now() WHERE id = p_stock_id;
 RETURN v_new_id;
END;
$$;

CREATE FUNCTION warehouse_ask_withdrawal(p_org uuid, p_stock bigint, p_quantity int, p_category text, p_notes text, p_member int, p_member_max int, p_asking_org uuid, p_asking_label text, p_term uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_free integer;
 v_row public.warehouse_requests%ROWTYPE;
BEGIN
 IF p_org IS NULL OR p_stock IS NULL OR p_quantity IS NULL OR p_category IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'warehouse_ask_withdrawal: an argument is missing';
 END IF;
 IF (p_member IS NULL) = (p_asking_org IS NULL) OR (p_member IS NOT NULL AND p_member_max IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'warehouse_ask_withdrawal: one requester, a member with their limit or an org';
 END IF;
 IF p_quantity < 1 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'warehouse_ask_withdrawal: a quantity is at least 1';
 END IF;
 IF p_member IS NOT NULL THEN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('withdrawal_ask:' || p_org::text || ':' || p_member::text, 0));
  IF (SELECT count(*) FROM public.warehouse_requests r
    WHERE r.organization_id = p_org AND r.requested_by_user_id = p_member AND r.status IN ('pending', 'approved')) >= p_member_max THEN
   RETURN jsonb_build_object('result', 'too_many');
  END IF;
 END IF;
 PERFORM 1 FROM public.warehouse_stock s WHERE s.id = p_stock AND s.organization_id = p_org FOR UPDATE;
 IF NOT FOUND THEN
  RETURN jsonb_build_object('result', 'no_stock');
 END IF;
 SELECT v.quantity_on_hand - v.quantity_reserved INTO v_free FROM public.v_warehouse_stock_with_qty v WHERE v.id = p_stock;
 IF p_quantity > coalesce(v_free, 0) THEN
  RETURN jsonb_build_object('result', 'over_free');
 END IF;
 INSERT INTO public.warehouse_requests
  (organization_id, stock_id, requested_by_user_id, requester_org_id, requester_label, alliance_term_id,
   requested_quantity, reason_category, reason_notes)
 VALUES
  (p_org, p_stock, p_member, p_asking_org, CASE WHEN p_asking_org IS NULL THEN NULL ELSE p_asking_label END,
   CASE WHEN p_asking_org IS NULL THEN NULL ELSE p_term END, p_quantity, p_category, p_notes)
 RETURNING * INTO v_row;
 RETURN jsonb_build_object('result', 'filed', 'id', v_row.id, 'status', v_row.status,
        'created_at', v_row.created_at, 'updated_at', v_row.updated_at);
END
$$;

CREATE FUNCTION warehouse_fulfil_request(p_request_id uuid, p_actor_id int) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_org_id uuid;
 v_stock_id bigint;
 v_qty integer;
 v_category text;
 v_status text;
 v_current integer;
 v_movement_id uuid;
BEGIN
 SELECT r.organization_id, r.stock_id, COALESCE(r.approved_quantity, r.requested_quantity), r.reason_category, r.status
  INTO v_org_id, v_stock_id, v_qty, v_category, v_status
  FROM public.warehouse_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;
 IF v_org_id IS NULL THEN
  RAISE EXCEPTION 'Request % not found', p_request_id;
 END IF;
 IF v_status NOT IN ('pending', 'approved') THEN
  RAISE EXCEPTION 'Request % is not fulfilable (status=%)', p_request_id, v_status;
 END IF;
 PERFORM 1 FROM public.warehouse_stock s WHERE s.id = v_stock_id FOR UPDATE;
 SELECT COALESCE(SUM(m.delta), 0) INTO v_current
  FROM public.warehouse_movements m
  WHERE m.stock_id = v_stock_id;
 IF v_current < v_qty THEN
  RAISE EXCEPTION 'WAREHOUSE_INSUFFICIENT_STOCK: have %, need %', v_current, v_qty;
 END IF;
 INSERT INTO public.warehouse_movements
  (organization_id, stock_id, delta, reason, actor_user_id, related_request_id, notes)
 VALUES
  (v_org_id, v_stock_id, -v_qty, 'withdraw_' || v_category, p_actor_id, p_request_id,
   'Fulfilled request ' || p_request_id::text)
 RETURNING id INTO v_movement_id;
 UPDATE public.warehouse_requests
  SET status = 'fulfilled',
   fulfilled_movement_id = v_movement_id,
   fulfilled_at = now(),
   approved_by_user_id = COALESCE(approved_by_user_id, p_actor_id),
   approved_at = COALESCE(approved_at, now()),
   updated_at = now()
  WHERE id = p_request_id AND status IN ('pending', 'approved');
 UPDATE public.warehouse_stock SET updated_at = now() WHERE id = v_stock_id;
 RETURN v_movement_id;
END
$$;

CREATE FUNCTION warehouse_marketplace_deliver(p_contract_id uuid, p_actor_id int) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_stock_id bigint;
 v_org_id uuid;
 v_quantity integer;
 v_listing_type text;
 v_listing_id uuid;
 v_current integer;
 v_existing_id uuid;
 v_new_id uuid;
 v_reason text;
 v_delta integer;
BEGIN
 SELECT c.warehouse_stock_id, c.quantity, c.listing_id, l.listing_type
  INTO v_stock_id, v_quantity, v_listing_id, v_listing_type
  FROM public.marketplace_contracts c
  LEFT JOIN public.marketplace_listings l ON l.id = c.listing_id
  WHERE c.id = p_contract_id;
 IF v_stock_id IS NULL THEN
  RAISE EXCEPTION 'Contract % has no linked warehouse stock', p_contract_id;
 END IF;
 IF v_quantity IS NULL OR v_quantity <= 0 THEN
  RAISE EXCEPTION 'Contract % has invalid quantity', p_contract_id;
 END IF;
 IF v_listing_type NOT IN ('sell', 'buy') THEN
  RAISE EXCEPTION 'Contract %: only sell/buy listings move warehouse stock (got %)', p_contract_id, v_listing_type;
 END IF;
 IF v_listing_type = 'sell' THEN
  v_reason := 'withdraw_sale';
  v_delta := -v_quantity;
 ELSE
  v_reason := 'restock';
  v_delta := v_quantity;
 END IF;
 SELECT id INTO v_existing_id
  FROM public.warehouse_movements
  WHERE related_contract_id = p_contract_id
  AND reason = v_reason
  LIMIT 1;
 IF v_existing_id IS NOT NULL THEN
  RETURN v_existing_id;
 END IF;
 SELECT organization_id INTO v_org_id
  FROM public.warehouse_stock WHERE id = v_stock_id FOR UPDATE;
 IF v_org_id IS NULL THEN
  RAISE EXCEPTION 'Warehouse stock % not found', v_stock_id;
 END IF;
 IF v_listing_type = 'sell' THEN
  SELECT COALESCE(SUM(delta), 0) INTO v_current
   FROM public.warehouse_movements
   WHERE stock_id = v_stock_id;
  IF v_current + v_delta < 0 THEN
   RAISE EXCEPTION 'WAREHOUSE_INSUFFICIENT_STOCK: current %, delta %', v_current, v_delta;
  END IF;
 END IF;
 INSERT INTO public.warehouse_movements
  (organization_id, stock_id, delta, reason, actor_user_id, related_contract_id, notes)
 VALUES
  (v_org_id, v_stock_id, v_delta, v_reason, p_actor_id, p_contract_id,
   '[marketplace] Delivered against contract ' || p_contract_id::text)
 RETURNING id INTO v_new_id;
 UPDATE public.warehouse_stock SET updated_at = now() WHERE id = v_stock_id;
 RETURN v_new_id;
END;
$$;

CREATE FUNCTION warehouse_marketplace_reverse(p_contract_id uuid, p_actor_id int, p_reason_text text) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_orig_id uuid;
 v_orig_reason text;
 v_orig_delta integer;
 v_stock_id bigint;
 v_org_id uuid;
 v_existing_id uuid;
 v_new_id uuid;
 v_reverse_reason text;
 v_reverse_delta integer;
 v_current integer;
BEGIN
 SELECT m.id, m.reason, m.delta, m.stock_id, m.organization_id
  INTO v_orig_id, v_orig_reason, v_orig_delta, v_stock_id, v_org_id
  FROM public.warehouse_movements m
  WHERE m.related_contract_id = p_contract_id
  AND m.reason IN ('withdraw_sale', 'restock')
  ORDER BY m.created_at ASC
  LIMIT 1;
 IF v_orig_id IS NULL THEN
  RAISE EXCEPTION 'No delivery movement found for contract %', p_contract_id;
 END IF;
 IF v_orig_reason = 'withdraw_sale' THEN
  v_reverse_reason := 'restock';
  v_reverse_delta := -v_orig_delta;
 ELSE
  v_reverse_reason := 'loss';
  v_reverse_delta := -v_orig_delta;
 END IF;
 SELECT id INTO v_existing_id
  FROM public.warehouse_movements
  WHERE related_contract_id = p_contract_id
  AND related_movement_id = v_orig_id
  LIMIT 1;
 IF v_existing_id IS NOT NULL THEN
  RETURN v_existing_id;
 END IF;
 PERFORM 1 FROM public.warehouse_stock WHERE id = v_stock_id FOR UPDATE;
 IF v_reverse_reason = 'loss' THEN
  SELECT COALESCE(SUM(delta), 0) INTO v_current
   FROM public.warehouse_movements WHERE stock_id = v_stock_id;
  IF v_current + v_reverse_delta < 0 THEN
   RAISE EXCEPTION 'WAREHOUSE_INSUFFICIENT_STOCK: current %, reverse delta %', v_current, v_reverse_delta;
  END IF;
 END IF;
 INSERT INTO public.warehouse_movements
  (organization_id, stock_id, delta, reason, actor_user_id,
   related_contract_id, related_movement_id, notes)
 VALUES
  (v_org_id, v_stock_id, v_reverse_delta, v_reverse_reason, p_actor_id,
   p_contract_id, v_orig_id,
   '[marketplace] Reversal: ' || COALESCE(p_reason_text, 'contract cancelled after delivery'))
 RETURNING id INTO v_new_id;
 UPDATE public.warehouse_stock SET updated_at = now() WHERE id = v_stock_id;
 RETURN v_new_id;
END;
$$;

CREATE FUNCTION warehouse_overview_stats(p_org_id uuid) RETURNS TABLE(total_stocks bigint, total_on_hand bigint, total_reserved bigint, low_stock_count bigint, open_request_count bigint) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
 RETURN QUERY
 WITH stock_qty AS (
  SELECT
   s.id AS stock_id,
   COALESCE((SELECT SUM(m.delta)::bigint
      FROM public.warehouse_movements m
      WHERE m.stock_id = s.id), 0) AS qty_on_hand,
   COALESCE((SELECT SUM(r.requested_quantity)::bigint
      FROM public.warehouse_requests r
      WHERE r.stock_id = s.id
      AND r.status IN ('pending', 'approved')), 0) AS qty_reserved
  FROM public.warehouse_stock s
  WHERE s.organization_id = p_org_id
 )
 SELECT
  COUNT(*)::bigint AS total_stocks,
  COALESCE(SUM(qty_on_hand), 0)::bigint AS total_on_hand,
  COALESCE(SUM(qty_reserved), 0)::bigint AS total_reserved,
  COUNT(*) FILTER (WHERE qty_on_hand = 0)::bigint AS low_stock_count,
  (
   SELECT COUNT(*)::bigint
   FROM public.warehouse_requests
   WHERE organization_id = p_org_id
    AND status IN ('pending', 'approved')
  ) AS open_request_count
 FROM stock_qty;
END;
$$;

CREATE FUNCTION warehouse_transfer_stock(p_from_stock_id bigint, p_to_stock_id bigint, p_quantity int, p_actor_id int, p_notes text) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_from_org uuid;
 v_to_org uuid;
 v_from_cat bigint;
 v_to_cat bigint;
 v_current integer;
 v_out_id uuid;
 v_in_id uuid;
BEGIN
 IF p_quantity IS NULL OR p_quantity <= 0 THEN
  RAISE EXCEPTION 'Transfer quantity must be positive';
 END IF;
 IF p_from_stock_id = p_to_stock_id THEN
  RAISE EXCEPTION 'Cannot transfer to the same stock row';
 END IF;
 IF p_from_stock_id < p_to_stock_id THEN
  SELECT organization_id, catalog_id INTO v_from_org, v_from_cat
   FROM public.warehouse_stock WHERE id = p_from_stock_id FOR UPDATE;
  SELECT organization_id, catalog_id INTO v_to_org, v_to_cat
   FROM public.warehouse_stock WHERE id = p_to_stock_id FOR UPDATE;
 ELSE
  SELECT organization_id, catalog_id INTO v_to_org, v_to_cat
   FROM public.warehouse_stock WHERE id = p_to_stock_id FOR UPDATE;
  SELECT organization_id, catalog_id INTO v_from_org, v_from_cat
   FROM public.warehouse_stock WHERE id = p_from_stock_id FOR UPDATE;
 END IF;
 IF v_from_org IS NULL OR v_to_org IS NULL THEN
  RAISE EXCEPTION 'One or both stock rows not found';
 END IF;
 IF v_from_org <> v_to_org THEN
  RAISE EXCEPTION 'Transfer across organizations is not permitted';
 END IF;
 IF v_from_cat <> v_to_cat THEN
  RAISE EXCEPTION 'Transfer must be between the same commodity (catalog_id)';
 END IF;
 SELECT COALESCE(SUM(delta), 0) INTO v_current
  FROM public.warehouse_movements WHERE stock_id = p_from_stock_id;
 IF v_current < p_quantity THEN
  RAISE EXCEPTION 'WAREHOUSE_INSUFFICIENT_STOCK: have %, need %', v_current, p_quantity;
 END IF;
 INSERT INTO public.warehouse_movements
  (organization_id, stock_id, delta, reason, actor_user_id, notes)
 VALUES
  (v_from_org, p_from_stock_id, -p_quantity, 'transfer_out', p_actor_id, p_notes)
 RETURNING id INTO v_out_id;
 INSERT INTO public.warehouse_movements
  (organization_id, stock_id, delta, reason, actor_user_id, related_movement_id, notes)
 VALUES
  (v_to_org, p_to_stock_id, p_quantity, 'transfer_in', p_actor_id, v_out_id, p_notes)
 RETURNING id INTO v_in_id;
 UPDATE public.warehouse_movements SET related_movement_id = v_in_id WHERE id = v_out_id;
 UPDATE public.warehouse_stock SET updated_at = now() WHERE id IN (p_from_stock_id, p_to_stock_id);
 RETURN v_out_id;
END;
$$;

CREATE FUNCTION wiki_search(p_org uuid, p_level int, p_held int[], p_q text, p_limit int) RETURNS TABLE(page_id uuid, title text, template text, classification_level int, caveat_codes text[], heading_id text, heading text, snippet text) LANGUAGE sql STABLE SET search_path = '' AS $$
 WITH q AS (
  SELECT websearch_to_tsquery('english', left(coalesce(p_q, ''), 200)) AS tsq
 ),
 cand AS (
  SELECT s.page_id, s.ord FROM public.wiki_page_sections s, q
   WHERE s.organization_id = p_org AND s.search_tsv @@ q.tsq
  UNION
  SELECT p.id, 0::smallint FROM public.wiki_pages p, q
   WHERE p.organization_id = p_org AND p.search_tsv @@ q.tsq
 ),
 best AS (
  SELECT DISTINCT ON (p.id)
    p.id, p.title, p.template, coalesce(p.classification_level, 0) AS lvl, p.updated_at,
    s.heading_id, s.heading, s.body_text,
    ts_rank(p.search_tsv || coalesce(s.search_tsv, ''::tsvector), q.tsq) AS rank
   FROM cand c
   JOIN public.wiki_pages p ON p.id = c.page_id AND p.organization_id = p_org
   LEFT JOIN public.wiki_page_sections s ON s.page_id = c.page_id AND s.ord = c.ord AND s.organization_id = p_org
   CROSS JOIN q
   WHERE private.wiki_page_readable(p.id, p.classification_level, p_level, p_held)
   ORDER BY p.id, rank DESC, c.ord
 ),
 top AS (
  SELECT b.* FROM best b
   ORDER BY b.rank DESC, b.updated_at DESC, b.id
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 50) + 1
 )
 SELECT t.id, t.title, t.template, t.lvl,
   ARRAY(SELECT lm.code FROM public.wiki_page_limiting_markers m
     JOIN public.security_limiting_markers lm ON lm.id = m.marker_id
     WHERE m.page_id = t.id ORDER BY lm.code),
   t.heading_id, t.heading,
   ts_headline('english', translate(coalesce(t.body_text, ''), chr(57344) || chr(57345), ''), q.tsq,
      'MaxFragments=1, MaxWords=30, MinWords=12, StartSel=' || chr(57344) || ', StopSel=' || chr(57345))
  FROM top t CROSS JOIN q
  ORDER BY t.rank DESC, t.updated_at DESC, t.id
$$;

CREATE FUNCTION wiki_wanted(p_org uuid, p_level int, p_held int[], p_after_count int, p_after_label text, p_limit int) RETURNS TABLE(label text, page_count int, source_ids uuid[]) LANGUAGE sql STABLE SET search_path = '' AS $$
 WITH red AS (
  SELECT DISTINCT ON (lower(l.label), l.from_page_id)
    lower(l.label) AS k, l.label AS words, l.from_page_id, p.updated_at
   FROM public.wiki_page_links l
   JOIN public.wiki_pages p ON p.id = l.from_page_id AND p.organization_id = p_org
   WHERE l.organization_id = p_org AND l.from_kind = 'page' AND l.to_kind = 'page'
   AND l.to_id IS NULL AND NOT l.removed AND l.label IS NOT NULL
   AND private.wiki_page_readable(p.id, p.classification_level, p_level, p_held)
   ORDER BY lower(l.label), l.from_page_id, l.label
 ),
 grouped AS (
  SELECT r.k, min(r.words) AS words, count(*)::integer AS n,
    (array_agg(r.from_page_id ORDER BY r.updated_at DESC, r.from_page_id))[1:3] AS ids
   FROM red r
   GROUP BY r.k
 )
 SELECT g.words, g.n, g.ids
  FROM grouped g
  WHERE p_after_count IS NULL
  OR g.n < p_after_count
  OR (g.n = p_after_count AND g.k > lower(coalesce(p_after_label, '')))
  ORDER BY g.n DESC, g.k
  LIMIT least(greatest(coalesce(p_limit, 20), 1), 50) + 1
$$;

CREATE FUNCTION wiki_write_page(p_org uuid, p_page uuid, p_actor int, p_reader_level int, p_reader_held int[], p_seen_level int, p_seen_caveats int[], p_expected timestamptz, p_overwrite bool, p_fields jsonb, p_caveats int[], p_sections jsonb, p_excerpt text, p_word_count int, p_links jsonb, p_from_wanted text, p_now timestamptz DEFAULT NULL::timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_now timestamptz := coalesce(p_now, now());
 v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
 v_page uuid;
 v_row record;
 v_cur integer[];
 v_seen integer[];
 v_held integer[] := array_remove(coalesce(p_reader_held, '{}'::integer[]), NULL);
 v_caveats integer[];
 v_level integer;
 v_parent uuid;
 v_bad text;
 v_updated timestamptz;
BEGIN
 IF p_org IS NULL OR p_actor IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'wiki_write_page: p_org and p_actor are required';
 END IF;
 IF p_now IS NOT NULL AND (p_now > now() + interval '2 minutes' OR p_now < now() - interval '2 minutes') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_now is the server clock';
 END IF;
 IF jsonb_typeof(v_fields) <> 'object' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_fields is an object';
 END IF;
 SELECT k INTO v_bad FROM jsonb_object_keys(v_fields) AS k
  WHERE k NOT IN ('title', 'slug', 'content', 'classification_level', 'parent_page_id', 'sort_order', 'menu_structure_locked',
      'template', 'summary', 'cover_image_url', 'facts', 'doctrine_status', 'reading_minutes')
  LIMIT 1;
 IF v_bad IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_fields has no column ' || v_bad;
 END IF;
 IF (p_page IS NULL OR v_fields ? 'content') AND (p_sections IS NULL OR p_excerpt IS NULL OR p_word_count IS NULL OR p_links IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'wiki_write_page: a create, or new content, needs its sections, excerpt, word count and links';
 END IF;
 IF p_sections IS NOT NULL AND (jsonb_typeof(p_sections) <> 'array' OR p_excerpt IS NULL OR p_word_count IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_sections is an array, with the excerpt and the word count';
 END IF;
 IF p_links IS NOT NULL AND jsonb_typeof(p_links) <> 'array' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_links is an array';
 END IF;
 IF p_page IS NOT NULL AND p_from_wanted IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_from_wanted is a create''s';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_actor AND u.organization_id = p_org) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF p_page IS NOT NULL THEN
  IF p_seen_level IS NULL OR p_seen_caveats IS NULL THEN
   RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'wiki_write_page: an update needs the level and caveats the check saw';
  END IF;
  IF NOT coalesce(p_overwrite, false) AND p_expected IS NULL THEN
   RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'wiki_write_page: an update needs p_expected unless p_overwrite';
  END IF;
  SELECT p.id, p.classification_level, p.updated_at, p.updated_by_id INTO v_row
   FROM public.wiki_pages p
   WHERE p.id = p_page AND p.organization_id = p_org
   FOR UPDATE;
  IF NOT FOUND THEN
   RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_page := v_row.id;
  SELECT coalesce(array_agg(m.marker_id ORDER BY m.marker_id), '{}'::integer[]) INTO v_cur
   FROM public.wiki_page_limiting_markers m WHERE m.page_id = v_page;
  v_seen := ARRAY(SELECT DISTINCT x FROM unnest(p_seen_caveats) AS x WHERE x IS NOT NULL ORDER BY x);
  IF coalesce(v_row.classification_level, 0) <> p_seen_level OR v_cur <> v_seen THEN
   RETURN jsonb_build_object('status', 'conflict', 'at', v_row.updated_at, 'byId', v_row.updated_by_id, 'reclassified', true);
  END IF;
  IF NOT coalesce(p_overwrite, false) AND v_row.updated_at IS DISTINCT FROM p_expected THEN
   RETURN jsonb_build_object('status', 'conflict', 'at', v_row.updated_at, 'byId', v_row.updated_by_id, 'reclassified', false);
  END IF;
  IF NOT private.wiki_page_readable(v_page, v_row.classification_level, p_reader_level, v_held) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_CLEARED';
  END IF;
  v_level := CASE WHEN v_fields ? 'classification_level' THEN (v_fields ->> 'classification_level')::integer
      ELSE coalesce(v_row.classification_level, 0) END;
  v_caveats := coalesce(p_caveats, v_cur);
 ELSE
  IF NOT (v_fields ? 'title' AND v_fields ? 'slug') THEN
   RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'wiki_write_page: a create needs a title and a slug';
  END IF;
  v_level := coalesce((v_fields ->> 'classification_level')::integer, 0);
  v_caveats := coalesce(p_caveats, '{}'::integer[]);
 END IF;
 IF v_level < 0 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: classification_level is at least 0';
 END IF;
 v_caveats := ARRAY(SELECT DISTINCT x FROM unnest(v_caveats) AS x WHERE x IS NOT NULL ORDER BY x);
 IF v_level > greatest(coalesce(p_reader_level, 0), 0) OR NOT (v_caveats <@ v_held) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_CLEARED';
 END IF;
 IF EXISTS (SELECT 1 FROM unnest(v_caveats) AS x
    WHERE NOT EXISTS (SELECT 1 FROM public.security_limiting_markers lm WHERE lm.id = x AND lm.organization_id = p_org)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF v_fields ? 'parent_page_id' AND jsonb_typeof(v_fields -> 'parent_page_id') <> 'null' THEN
  v_parent := (v_fields ->> 'parent_page_id')::uuid;
  IF v_parent IS NOT DISTINCT FROM v_page
   OR NOT EXISTS (SELECT 1 FROM public.wiki_pages p WHERE p.id = v_parent AND p.organization_id = p_org) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
  END IF;
 END IF;
 IF p_page IS NULL THEN
  INSERT INTO public.wiki_pages (
   organization_id, parent_page_id, title, slug, content, classification_level, sort_order, created_by_id,
   updated_by_id, created_at, updated_at, menu_structure_locked, template, summary, cover_image_url, facts,
   doctrine_status, reading_minutes)
  VALUES (
   p_org, v_parent, v_fields ->> 'title', v_fields ->> 'slug',
   coalesce(v_fields -> 'content', '{"type": "doc", "content": []}'::jsonb), v_level,
   coalesce((v_fields ->> 'sort_order')::integer,
      (SELECT coalesce(max(s.sort_order) + 1, 0) FROM public.wiki_pages s
      WHERE s.organization_id = p_org AND s.parent_page_id IS NOT DISTINCT FROM v_parent)),
   p_actor, p_actor, v_now, v_now, coalesce((v_fields ->> 'menu_structure_locked')::boolean, false),
   coalesce(v_fields ->> 'template', 'plain'), v_fields ->> 'summary', v_fields ->> 'cover_image_url',
   coalesce(v_fields -> 'facts', '[]'::jsonb), v_fields ->> 'doctrine_status', (v_fields ->> 'reading_minutes')::smallint)
  RETURNING id INTO v_page;
 ELSE
  UPDATE public.wiki_pages p SET
   title = CASE WHEN v_fields ? 'title' THEN v_fields ->> 'title' ELSE p.title END,
   slug = CASE WHEN v_fields ? 'slug' THEN v_fields ->> 'slug' ELSE p.slug END,
   content = CASE WHEN v_fields ? 'content' THEN v_fields -> 'content' ELSE p.content END,
   classification_level = CASE WHEN v_fields ? 'classification_level' THEN v_level ELSE p.classification_level END,
   parent_page_id = CASE WHEN v_fields ? 'parent_page_id' THEN v_parent ELSE p.parent_page_id END,
   sort_order = CASE WHEN v_fields ? 'sort_order' THEN (v_fields ->> 'sort_order')::integer ELSE p.sort_order END,
   menu_structure_locked = CASE WHEN v_fields ? 'menu_structure_locked' THEN (v_fields ->> 'menu_structure_locked')::boolean ELSE p.menu_structure_locked END,
   template = CASE WHEN v_fields ? 'template' THEN v_fields ->> 'template' ELSE p.template END,
   summary = CASE WHEN v_fields ? 'summary' THEN v_fields ->> 'summary' ELSE p.summary END,
   cover_image_url = CASE WHEN v_fields ? 'cover_image_url' THEN v_fields ->> 'cover_image_url' ELSE p.cover_image_url END,
   facts = CASE WHEN v_fields ? 'facts' THEN v_fields -> 'facts' ELSE p.facts END,
   doctrine_status = CASE WHEN v_fields ? 'doctrine_status' THEN v_fields ->> 'doctrine_status' ELSE p.doctrine_status END,
   reading_minutes = CASE WHEN v_fields ? 'reading_minutes' THEN (v_fields ->> 'reading_minutes')::smallint ELSE p.reading_minutes END,
   updated_by_id = p_actor,
   updated_at = v_now
   WHERE p.id = v_page AND p.organization_id = p_org;
 END IF;
 IF p_caveats IS NOT NULL THEN
  DELETE FROM public.wiki_page_limiting_markers m WHERE m.page_id = v_page AND NOT (m.marker_id = ANY (v_caveats));
  INSERT INTO public.wiki_page_limiting_markers (page_id, marker_id)
  SELECT v_page, x FROM unnest(v_caveats) AS x
  ON CONFLICT DO NOTHING;
 END IF;
 IF p_sections IS NOT NULL THEN
  IF (SELECT count(*) <> coalesce(max(x.ord) + 1, -1) OR min(x.ord) <> 0 OR count(DISTINCT x.ord) <> count(*)
     OR coalesce(sum(char_length(x.body_text)), 0) > 100000
    FROM jsonb_to_recordset(p_sections) AS x(ord integer, heading_id text, heading text, body_text text)) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: p_sections is sections 0 to n, at most 100,000 characters in all';
  END IF;
  DELETE FROM public.wiki_page_sections s WHERE s.organization_id = p_org AND s.page_id = v_page;
  INSERT INTO public.wiki_page_sections (organization_id, page_id, ord, heading_id, heading, body_text)
  SELECT p_org, v_page, x.ord, x.heading_id, x.heading, coalesce(x.body_text, '')
   FROM jsonb_to_recordset(p_sections) AS x(ord smallint, heading_id text, heading text, body_text text);
  UPDATE public.wiki_pages p SET excerpt = p_excerpt, word_count = p_word_count
   WHERE p.id = v_page AND p.organization_id = p_org;
 END IF;
 IF p_links IS NOT NULL THEN
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_links) AS x(nid text, to_kind text, to_id text)
     WHERE x.to_kind = 'page' AND x.to_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.wiki_pages t
          WHERE t.organization_id = p_org
           AND t.id = CASE WHEN x.to_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               THEN x.to_id::uuid END)) THEN
   RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
  END IF;
  IF (SELECT count(*) <> count(DISTINCT x.nid) FROM jsonb_to_recordset(p_links) AS x(nid text)) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_page: a nid appears twice in p_links';
  END IF;
  DELETE FROM public.wiki_page_links l
   WHERE l.organization_id = p_org AND l.from_kind = 'page' AND l.from_id = v_page::text
   AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_links) AS x(nid text) WHERE x.nid = l.nid);
  INSERT INTO public.wiki_page_links AS l (organization_id, from_kind, from_page_id, from_id, nid, to_kind, to_id, label, removed)
  SELECT p_org, 'page', v_page, v_page::text, x.nid, x.to_kind, x.to_id, x.label, coalesce(x.removed, false)
   FROM jsonb_to_recordset(p_links) AS x(nid text, to_kind text, to_id text, label text, removed boolean)
  ON CONFLICT (organization_id, from_kind, from_id, nid) DO UPDATE
   SET to_kind = EXCLUDED.to_kind, to_id = EXCLUDED.to_id, label = EXCLUDED.label, removed = EXCLUDED.removed;
 END IF;
 INSERT INTO public.wiki_page_contributors AS c (organization_id, page_id, user_id, first_at, last_at, seeded)
 VALUES (p_org, v_page, p_actor, v_now, v_now, false)
 ON CONFLICT (page_id, user_id) DO UPDATE SET last_at = greatest(EXCLUDED.last_at, c.last_at);
 IF p_page IS NULL AND p_from_wanted IS NOT NULL THEN
  PERFORM 1 FROM public.wiki_pages sp
   WHERE sp.organization_id = p_org AND sp.id <> v_page
   AND sp.id IN (SELECT l.from_page_id FROM public.wiki_page_links l
       WHERE l.organization_id = p_org AND l.from_kind = 'page' AND l.to_kind = 'page'
       AND l.to_id IS NULL AND NOT l.removed AND lower(l.label) = lower(p_from_wanted))
   ORDER BY sp.id
   FOR UPDATE;
  UPDATE public.wiki_page_links l
   SET to_id = v_page::text, label = NULL
   FROM public.wiki_pages sp
   WHERE l.organization_id = p_org AND l.from_kind = 'page' AND l.to_kind = 'page'
   AND l.to_id IS NULL AND NOT l.removed AND lower(l.label) = lower(p_from_wanted)
   AND sp.id = l.from_page_id AND sp.organization_id = p_org AND sp.id <> v_page
   AND private.wiki_page_readable(sp.id, sp.classification_level, p_reader_level, v_held)
   AND greatest(coalesce(sp.classification_level, 0), 0) >= v_level
   AND NOT EXISTS (SELECT 1 FROM unnest(v_caveats) AS x
       WHERE NOT EXISTS (SELECT 1 FROM public.wiki_page_limiting_markers m
            WHERE m.page_id = sp.id AND m.marker_id = x));
 END IF;
 SELECT p.updated_at INTO v_updated FROM public.wiki_pages p WHERE p.id = v_page;
 RETURN jsonb_build_object('status', 'written', 'id', v_page, 'updatedAt', v_updated);
END
$$;

CREATE FUNCTION wiki_write_text_source(p_org uuid, p_from_kind text, p_from_id text, p_texts jsonb, p_links jsonb, p_expected jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
 v_cols text[];
 v_key text;
 v_op uuid;
 v_member integer;
 v_held jsonb;
BEGIN
 IF p_org IS NULL OR p_from_kind IS NULL OR p_from_id IS NULL OR p_texts IS NULL OR p_links IS NULL OR p_expected IS NULL THEN
  RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'wiki_write_text_source: every argument is required';
 END IF;
 IF jsonb_typeof(p_texts) <> 'object' OR p_texts = '{}'::jsonb THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: p_texts is an object naming at least one text';
 END IF;
 IF jsonb_typeof(p_expected) <> 'object' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: p_expected is an object';
 END IF;
 IF jsonb_typeof(p_links) <> 'array' THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: p_links is an array';
 END IF;
 IF jsonb_array_length(p_links) > 1000 THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: a source holds at most 1,000 links';
 END IF;
 IF p_from_kind IN ('op_order', 'debrief') THEN
  IF p_from_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: p_from_id is not an operation id';
  END IF;
  v_op := p_from_id::uuid;
  v_cols := CASE p_from_kind WHEN 'op_order' THEN ARRAY['description', 'situation', 'roe'] ELSE ARRAY['aar_summary'] END;
 ELSIF p_from_kind = 'staff_note' THEN
  IF p_from_id !~ '^(admin|personnel):[1-9][0-9]{0,8}$' THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: p_from_id is not a staff note';
  END IF;
  v_member := split_part(p_from_id, ':', 2)::integer;
  v_cols := ARRAY[CASE split_part(p_from_id, ':', 1) WHEN 'admin' THEN 'admin_notes' ELSE 'personnel_notes' END];
 ELSE
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: ' || p_from_kind || ' is not a text source';
 END IF;
 FOR v_key IN SELECT jsonb_object_keys(p_texts) LOOP
  IF NOT (v_key = ANY (v_cols)) THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: ' || p_from_kind || ' has no text ' || v_key;
  END IF;
  IF jsonb_typeof(p_texts -> v_key) NOT IN ('string', 'null') THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: ' || v_key || ' is text or null';
  END IF;
 END LOOP;
 FOR v_key IN SELECT jsonb_object_keys(p_expected) LOOP
  IF NOT (v_key = ANY (v_cols)) OR p_texts ? v_key THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: ' || v_key || ' is not a text this save leaves';
  END IF;
  IF jsonb_typeof(p_expected -> v_key) NOT IN ('string', 'null') THEN
   RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: ' || v_key || ' is text or null';
  END IF;
 END LOOP;
 IF EXISTS (SELECT 1 FROM unnest(v_cols) AS c(col) WHERE NOT (p_texts ? c.col) AND NOT (p_expected ? c.col)) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: every text of the source is written or expected';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_links) AS e(v) WHERE jsonb_typeof(e.v) <> 'object') THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: each link row is an object';
 END IF;
 IF (SELECT count(x.nid) <> count(DISTINCT x.nid) FROM jsonb_to_recordset(p_links) AS x(nid text)) THEN
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'wiki_write_text_source: a nid appears twice in p_links';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_links) AS x(to_kind text, to_id text)
    WHERE x.to_kind = 'page' AND x.to_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.wiki_pages t
         WHERE t.organization_id = p_org
          AND t.id = CASE WHEN x.to_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN x.to_id::uuid END)) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF v_member IS NOT NULL THEN
  PERFORM 1 FROM public.users u WHERE u.id = v_member AND u.organization_id = p_org FOR UPDATE;
 ELSE
  SELECT jsonb_build_object('description', o.description, 'situation', o.situation, 'roe', o.roe, 'aar_summary', o.aar_summary)
   INTO v_held
   FROM public.operations o WHERE o.id = v_op AND o.organization_id = p_org FOR UPDATE;
 END IF;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'NOT_IN_ORG';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_each(p_expected) AS x(k, v) WHERE (v_held -> x.k) IS DISTINCT FROM x.v) THEN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TEXT_MOVED';
 END IF;
 IF p_from_kind = 'staff_note' AND v_cols[1] = 'admin_notes' THEN
  UPDATE public.users u SET admin_notes = p_texts ->> 'admin_notes'
   WHERE u.id = v_member AND u.organization_id = p_org AND p_texts ? 'admin_notes';
 ELSIF p_from_kind = 'staff_note' THEN
  UPDATE public.users u SET personnel_notes = p_texts ->> 'personnel_notes'
   WHERE u.id = v_member AND u.organization_id = p_org AND p_texts ? 'personnel_notes';
 ELSIF p_from_kind = 'debrief' THEN
  UPDATE public.operations o SET aar_summary = p_texts ->> 'aar_summary'
   WHERE o.id = v_op AND o.organization_id = p_org AND p_texts ? 'aar_summary';
 ELSE
  UPDATE public.operations o
   SET description = CASE WHEN p_texts ? 'description' THEN p_texts ->> 'description' ELSE o.description END,
    situation = CASE WHEN p_texts ? 'situation' THEN p_texts ->> 'situation' ELSE o.situation END,
    roe = CASE WHEN p_texts ? 'roe' THEN p_texts ->> 'roe' ELSE o.roe END
   WHERE o.id = v_op AND o.organization_id = p_org;
 END IF;
 DELETE FROM public.wiki_page_links l
  WHERE l.organization_id = p_org AND l.from_kind = p_from_kind AND l.from_id = p_from_id
  AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_links) AS x(nid text) WHERE x.nid = l.nid);
 INSERT INTO public.wiki_page_links AS l (organization_id, from_kind, from_page_id, from_id, nid, to_kind, to_id, label, removed, required)
 SELECT p_org, p_from_kind, NULL, p_from_id, x.nid, x.to_kind, x.to_id, x.label, coalesce(x.removed, false), false
  FROM jsonb_to_recordset(p_links) AS x(nid text, to_kind text, to_id text, label text, removed boolean)
 ON CONFLICT (organization_id, from_kind, from_id, nid) DO UPDATE
  SET to_kind = EXCLUDED.to_kind, to_id = EXCLUDED.to_id, label = EXCLUDED.label, removed = EXCLUDED.removed, required = false;
 RETURN jsonb_build_object('status', 'written', 'links', jsonb_array_length(p_links));
END
$$;

CREATE FUNCTION wiki_writers(p_org uuid, p_level int, p_held int[], p_limit int) RETURNS TABLE(user_id int, page_count int, last_at timestamptz) LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT c.user_id, count(*)::integer, max(c.last_at)
  FROM public.wiki_page_contributors c
  JOIN public.wiki_pages p ON p.id = c.page_id AND p.organization_id = p_org
  WHERE c.organization_id = p_org
  AND private.wiki_page_readable(p.id, p.classification_level, p_level, p_held)
  GROUP BY c.user_id
  ORDER BY max(c.last_at) DESC, c.user_id
  LIMIT least(greatest(coalesce(p_limit, 20), 1), 50) + 1
$$;

-- Votes. A secret vote keeps its result and nothing that could name a voter: no time, no order, and, once the vote is over, no mark
-- that could be worked back to a person. The safety copy is cleaned the same way
DO $$
DECLARE v_n bigint;
BEGIN
 -- The first 15.x versions marked a ballot in a way anyone could work out. Those marks go even while the vote is open, and the list of who
 -- voted in an open motion is filled from them
 CREATE TEMP TABLE plain ON COMMIT DROP AS
 SELECT 'e' AS k, e.id AS vote, u.id AS user_id, encode(sha256(convert_to(e.id || ':' || u.id, 'UTF8')), 'hex') AS mark FROM government_elections e, users u WHERE e.status = 'Voting'
 UNION ALL SELECT 'm', m.id, u.id, encode(sha256(convert_to(m.id || ':' || u.id, 'UTF8')), 'hex') FROM government_motions m, users u WHERE m.status = 'Voting';
 CREATE TEMP TABLE marks ON COMMIT DROP AS
 SELECT x.*, replace(gen_random_uuid()::text, '-', '') AS token, coalesce(e.status, m.status) <> 'Voting' OR EXISTS (SELECT 1 FROM plain p WHERE p.k = x.k AND p.vote = x.vote AND p.mark = x.mark) AS gone
  FROM (SELECT DISTINCT 'e' AS k, election_id AS vote, voter_hash AS mark FROM before_v16.government_election_votes
   UNION ALL SELECT DISTINCT 'm', motion_id, voter_hash FROM before_v16.government_motion_votes WHERE voter_hash IS NOT NULL) x
  LEFT JOIN government_elections e ON x.k = 'e' AND e.id = x.vote LEFT JOIN government_motions m ON x.k = 'm' AND m.id = x.vote;
 INSERT INTO government_motion_voter_registry (motion_id, user_id, voted_at)
 SELECT p.vote, p.user_id, m.created_at FROM plain p JOIN marks k ON k.k = 'm' AND p.k = 'm' AND k.vote = p.vote AND k.mark = p.mark JOIN government_motions m ON m.id = p.vote ORDER BY random();
 -- For the others only the server can work it out: list_motion_voters, at its first start
 INSERT INTO settings (key, value) SELECT 'open_secret_motions', jsonb_agg(DISTINCT vote) FROM marks WHERE k = 'm' AND NOT gone AND mark ~ '^[0-9a-f]{64}$' HAVING count(*) > 0;

 -- Somebody who withdrew and stood again is one candidate now, and the votes go with the person
 CREATE TEMP TABLE runs ON COMMIT DROP AS
 SELECT id, first_value(id) OVER (PARTITION BY election_id, user_id ORDER BY withdrawn_at IS NULL DESC, is_winner DESC, id DESC) AS kept FROM government_election_candidates;
 UPDATE government_election_candidates c SET platform_statement = o.platform_statement FROM runs r JOIN government_election_candidates o ON o.id = r.id
  WHERE r.kept = c.id AND r.id <> c.id AND c.platform_statement IS NULL AND o.platform_statement IS NOT NULL;
 DELETE FROM government_election_candidates c USING runs r WHERE r.id = c.id AND r.kept <> r.id;

 -- One vote for each candidate on a ballot, one candidate for each rank
 INSERT INTO government_election_votes (election_id, voter_hash, candidate_id, rank_order, cast_at)
 SELECT x.election_id, k.token, x.candidate_id, CASE WHEN x.twice THEN x.pos ELSE x.rank_order END, e.created_at
  FROM (SELECT d.*, CASE WHEN rank_order IS NOT NULL THEN row_number() OVER (PARTITION BY election_id, voter_hash, rank_order IS NULL ORDER BY rank_order, id) END AS pos,
     count(rank_order) OVER w > (SELECT count(DISTINCT z.rank_order) FROM before_v16.government_election_votes z WHERE z.election_id = d.election_id AND z.voter_hash = d.voter_hash) AS twice
    FROM (SELECT DISTINCT ON (b.election_id, b.voter_hash, r.kept) b.id, b.election_id, b.voter_hash, r.kept AS candidate_id, b.rank_order FROM before_v16.government_election_votes b JOIN runs r ON r.id = b.candidate_id ORDER BY b.election_id, b.voter_hash, r.kept, b.rank_order, b.id) d
    WINDOW w AS (PARTITION BY election_id, voter_hash)) x
  JOIN government_elections e ON e.id = x.election_id JOIN marks k ON k.k = 'e' AND k.vote = x.election_id AND k.mark = x.voter_hash ORDER BY random();
 -- One vote for each member: the first one given
 INSERT INTO government_motion_votes (id, motion_id, user_id, voter_hash, vote, cast_at) OVERRIDING SYSTEM VALUE
 SELECT CASE WHEN x.voter_hash IS NULL THEN x.id ELSE -1 - (row_number() OVER (ORDER BY random())) * 1000 - floor(random() * 1000)::bigint END,
   x.motion_id, x.user_id, coalesce(k.token, x.voter_hash), x.vote, CASE WHEN x.voter_hash IS NULL THEN x.cast_at ELSE m.created_at END
  FROM (SELECT DISTINCT ON (motion_id, user_id, voter_hash) * FROM before_v16.government_motion_votes ORDER BY motion_id, user_id, voter_hash, id) x
  JOIN government_motions m ON m.id = x.motion_id LEFT JOIN marks k ON k.gone AND k.k = 'm' AND k.vote = x.motion_id AND k.mark = x.voter_hash ORDER BY random();
 SELECT (SELECT count(*) FROM before_v16.government_motion_votes) - (SELECT count(*) FROM government_motion_votes) INTO v_n;
 DELETE FROM government_legislation_votes v USING government_legislation_votes k WHERE k.legislation_id = v.legislation_id AND k.user_id = v.user_id AND k.id < v.id;
 PERFORM before_v16.note(v_n + (SELECT count(*) FROM before_v16.government_legislation_votes) - (SELECT count(*) FROM government_legislation_votes), 'second vote by one member in the same motion or law was removed. The first one counts.', 'second votes by one member in the same motion or law were removed. The first one counts.');
 -- What is still being voted on shows what is now in it. A finished vote keeps its result
 UPDATE government_motions m SET votes_for = x.f, votes_against = x.a, votes_abstain = x.n
  FROM (SELECT motion_id, count(*) FILTER (WHERE vote = 'for') AS f, count(*) FILTER (WHERE vote = 'against') AS a, count(*) FILTER (WHERE vote = 'abstain') AS n FROM government_motion_votes GROUP BY 1) x WHERE x.motion_id = m.id AND m.status = 'Voting';
 UPDATE government_legislation m SET votes_for = x.f, votes_against = x.a, votes_abstain = x.n
  FROM (SELECT legislation_id, count(*) FILTER (WHERE vote = 'for') AS f, count(*) FILTER (WHERE vote = 'against') AS a, count(*) FILTER (WHERE vote = 'abstain') AS n FROM government_legislation_votes GROUP BY 1) x WHERE x.legislation_id = m.id AND m.status = 'Voting';
 INSERT INTO government_election_voter_registry (id, election_id, user_id, voted_at) OVERRIDING SYSTEM VALUE
 SELECT r.id, r.election_id, r.user_id, e.created_at FROM before_v16.government_election_voter_registry r JOIN government_elections e ON e.id = r.election_id;

 -- The safety copy: emptied and filled again, not edited, so the old times are not left lying in the table
 CREATE TEMP TABLE e_kept ON COMMIT DROP AS SELECT x.id, x.election_id, coalesce(k.token, x.voter_hash) AS voter_hash, x.candidate_id, x.rank_order, e.created_at AS cast_at
  FROM before_v16.government_election_votes x JOIN government_elections e ON e.id = x.election_id LEFT JOIN marks k ON k.gone AND k.k = 'e' AND k.vote = x.election_id AND k.mark = x.voter_hash;
 CREATE TEMP TABLE m_kept ON COMMIT DROP AS SELECT CASE WHEN x.voter_hash IS NULL THEN x.id ELSE -1 - (row_number() OVER (ORDER BY random())) * 1000 - floor(random() * 1000)::bigint END AS id,
   x.motion_id, x.user_id, coalesce(k.token, x.voter_hash) AS voter_hash, x.vote, CASE WHEN x.voter_hash IS NULL THEN x.cast_at ELSE m.created_at END AS cast_at
  FROM before_v16.government_motion_votes x JOIN government_motions m ON m.id = x.motion_id LEFT JOIN marks k ON k.gone AND k.k = 'm' AND k.vote = x.motion_id AND k.mark = x.voter_hash;
 TRUNCATE before_v16.government_election_votes, before_v16.government_motion_votes, before_v16.government_election_voter_registry;
 INSERT INTO before_v16.government_election_votes (id, election_id, voter_hash, candidate_id, rank_order, cast_at) SELECT id, election_id, voter_hash, candidate_id, rank_order, cast_at FROM e_kept ORDER BY random();
 INSERT INTO before_v16.government_motion_votes (id, motion_id, user_id, voter_hash, vote, cast_at) OVERRIDING SYSTEM VALUE SELECT id, motion_id, user_id, voter_hash, vote, cast_at FROM m_kept ORDER BY random();
 INSERT INTO before_v16.government_election_voter_registry (id, election_id, user_id, voted_at) OVERRIDING SYSTEM VALUE
 SELECT id, election_id, user_id, voted_at FROM government_election_voter_registry;
END $$;
ANALYZE before_v16.government_election_votes, before_v16.government_motion_votes, before_v16.government_election_voter_registry;

-- Texts longer than MyRSI 16 allows are shortened, and each is named
DO $$
DECLARE
 r record;
 v_ids text[];
 v_all text[] := '{}';
 v_n int := 0;
 v_what text;
BEGIN
 FOR r IN SELECT split_part(x, '.', 1) AS t, split_part(x, '.', 2) AS c, split_part(x, '.', 3)::int AS n FROM regexp_split_to_table(
 'government_branches.name.200 government_branches.description.4000 government_branches.icon.160 government_branches.branch_type.160 government_configs.name.200
 government_configs.description.2000 government_election_candidates.platform_statement.1000 government_elections.title.400 government_elections.description.4000
 government_elections.election_type.160 government_legislation.title.400 government_legislation.summary.1200 government_legislation.veto_reason.1000
 government_legislation_comments.content.4000 government_motions.title.400 government_orders.number.80 government_orders.title.360 government_orders.preamble.1200
 government_orders.body.20000 government_orders.rationale.4000 government_orders.revoked_reason.1000 government_positions.name.200 government_positions.description.4000
 government_positions.icon.160 government_positions.fill_method.160 service_requests.party_info.500 warehouse_requests.reason_notes.300 quartermaster_issuances.notes.500', '\s+') x LOOP
  EXECUTE format('WITH u AS (UPDATE public.%I SET %2$I = left(%2$I, %3$s - 3) || ''...'' WHERE char_length(%2$I) > %3$s RETURNING id) SELECT array_agg(id::text ORDER BY id) FROM u', r.t, r.c, r.n) INTO v_ids;
  v_n := v_n + coalesce(cardinality(v_ids), 0);
  v_what := CASE r.t WHEN 'government_configs' THEN 'government settings' ELSE replace(r.t, '_', ' ') END;
  -- A long id says nothing to a reader: those are counted, not listed
  v_all := v_all || CASE WHEN length(v_ids[1]) = 36 THEN ARRAY[format('%s (%s%s)', v_what, replace(r.c, '_', ' '), CASE WHEN cardinality(v_ids) > 1 THEN ' of ' || cardinality(v_ids) ELSE '' END)]
   ELSE ARRAY(SELECT format('%s %s (%s)', v_what, x, replace(r.c, '_', ' ')) FROM unnest(v_ids) x) END;
 END LOOP;
 WITH u AS (UPDATE government_elections SET conclusion_reason = left(btrim(conclusion_reason, E' \t\r\n'), 497) || '...' WHERE status IN ('Void', 'Cancelled') AND char_length(btrim(conclusion_reason, E' \t\r\n')) > 500 RETURNING id)
 SELECT v_all || coalesce(array_agg(format('government elections %s (conclusion reason)', id) ORDER BY id), '{}'), v_n + count(*) INTO v_all, v_n FROM u;
 PERFORM before_v16.note(v_n, 'text was longer than this version allows and was shortened: ' || before_v16.named(v_all) || '. The full text is ' || before_v16.kept_where() || '.',
  'texts were longer than this version allows and were shortened: ' || before_v16.named(v_all) || '. The full texts are ' || before_v16.kept_where() || '.');
END $$;

-- People: one live account for each Discord login, member numbers, probation, positions
DO $$
DECLARE
 v_n bigint;
 v_days numeric;
BEGIN
 UPDATE users u SET deleted_at = now() FROM users k WHERE u.discord_id = k.discord_id AND k.id < u.id AND u.deleted_at IS NULL AND k.deleted_at IS NULL;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'second account with the same Discord login was closed. The first one stays.', 'second accounts with the same Discord login were closed. The first one stays.');
 -- One proven owner for each RSI handle: the account that had it first. The others keep the name, unproven
 UPDATE users u SET rsi_verified = false FROM users k WHERE lower(k.rsi_handle) = lower(u.rsi_handle) AND k.id < u.id AND u.rsi_handle <> ''
  AND u.deleted_at IS NULL AND k.deleted_at IS NULL AND u.rsi_verified AND k.rsi_verified;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'member has the same RSI handle as an earlier member. Ask them whose it is.', 'members have the same RSI handle as an earlier member. Ask them whose it is.');
 SELECT count(*) INTO v_n FROM before_v16.users WHERE avatar_url IS NOT NULL AND avatar_url !~ '^https://cdn\.discordapp\.com/' AND deleted_at IS NULL;
 PERFORM before_v16.note(v_n, 'profile picture did not come from Discord and was cleared. It returns the next time that member signs in.', 'profile pictures did not come from Discord and were cleared. Each returns the next time that member signs in.');
 UPDATE users u SET former_member_no = n.rn FROM (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM users WHERE deleted_at IS NOT NULL) n WHERE n.id = u.id;

 SELECT CASE WHEN jsonb_typeof(value) = 'object' AND jsonb_typeof(value -> 'probationDays') = 'number' THEN floor((value ->> 'probationDays')::numeric) END INTO v_days FROM settings WHERE key = 'hrConfig';
 INSERT INTO hr_settings (organization_id, probation_days) VALUES ('00000000-0000-4000-8000-000000000001', CASE WHEN v_days >= 1 THEN least(v_days, 365) ELSE 30 END);
 PERFORM before_v16.note(CASE WHEN v_days >= 1 THEN 'Probation was ' || v_days || ' days. The longest this version allows is 365, so it is 365 now.' ELSE 'Probation was switched off. This version always has one, so whoever is accepted from now on has 30 days. You can change that in the Admin Console, under People, Onboarding and cases.' END)
  WHERE v_days > 365 OR coalesce(v_days, 0) < 1;
 INSERT INTO hr_onboarding_tracks (user_id, accepted_at, started_at, ends_at)
 SELECT u.id, least(coalesce(u.probation_start, now()), now()), least(coalesce(u.probation_start, now()), now()), u.probation_end
  FROM users u WHERE u.deleted_at IS NULL AND u.probation_end > now() AND u.role_id IS DISTINCT FROM before_v16.role_slot('client');

 -- A position held twice at once is held once, since the earlier day
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY user_id, position_id ORDER BY started_at, id) AS rn FROM user_hr_position_history WHERE ended_at IS NULL)
 UPDATE user_hr_position_history h SET ended_at = now(), end_reason = 'Closed by the upgrade: held twice' FROM d WHERE h.id = d.id AND d.rn > 1;
 UPDATE user_hr_position_history h SET position_label = p.name FROM personnel_positions p WHERE p.id = h.position_id AND h.position_label IS NULL;
 INSERT INTO user_hr_position_history (user_id, position_id, position_label, started_at, reason)
 SELECT DISTINCT u.id, p.id, p.name, now(), 'Held before v16; the start was not recorded.'
  FROM users u CROSS JOIN LATERAL (VALUES (u.position_id), (u.secondary_position_id)) s(pid) JOIN personnel_positions p ON p.id = s.pid
  WHERE u.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM user_hr_position_history h WHERE h.user_id = u.id AND h.position_id = s.pid AND h.ended_at IS NULL);
 UPDATE users SET position_id = NULL, secondary_position_id = NULL WHERE position_id IS NOT NULL OR secondary_position_id IS NOT NULL;
END $$;

-- Recruitment: applications, transfers, vettings and cases become one kind of file, each at its step
DO $$
DECLARE v_n bigint;
BEGIN
 INSERT INTO hr_pipeline_stages (name, stage_type, position)
 SELECT CASE WHEN EXISTS (SELECT 1 FROM hr_applications WHERE kind = 'application') THEN v.old_name ELSE v.name END, v.stage_type, v.position
  FROM (VALUES (1, 'review', 'Applied', 'Applied'), (2, 'screening', 'Screening', 'Read'), (3, 'conversation', 'Interviewing', 'Chat'), (4, 'decision', 'Decided', 'Decided')) v(position, stage_type, old_name, name);
 UPDATE hr_application_logs SET entry_kind = CASE WHEN upper(action_type) LIKE '%STATUS%' OR upper(action_type) LIKE '%STAGE%' THEN 'stage' ELSE 'note' END;

 WITH p AS (
  SELECT a.id, a.kind, a.status::text AS st,
   coalesce(a.kind = 'application' AND (a.referral_source = 'INTERNAL_JOB' OR a.referral_source LIKE 'Internal Application:%' OR a.referral_source LIKE 'Job:%'), false) AS internal
  FROM hr_applications a
 ), q AS (
  SELECT p.*,
   CASE WHEN kind = 'application' THEN CASE WHEN st = 'Screening' THEN 'screening' WHEN st = 'Interviewing' THEN 'conversation' WHEN st IN ('Offered', 'Accepted', 'Hired', 'Rejected') THEN 'decision' ELSE 'review' END END AS stage_type,
   CASE kind
    WHEN 'vetting' THEN CASE WHEN st = 'Screening' THEN 'references_out' WHEN st = 'Interviewing' THEN 'panel' WHEN st IN ('Offered', 'Hired', 'Accepted', 'Rejected') THEN 'sign_off' ELSE 'requested' END
    WHEN 'conduct' THEN CASE WHEN st IN ('Screening', 'Interviewing') THEN 'statement_taken' WHEN st IN ('Offered', 'Hired', 'Accepted') THEN 'finding' ELSE 'reported' END
    WHEN 'transfer' THEN CASE WHEN st IN ('Hired', 'Accepted') THEN 'gaining_unit' ELSE 'losing_unit' END END AS ladder,
   CASE WHEN st = 'Withdrawn' THEN 'withdrawn' WHEN st = 'On Hold' THEN CASE kind WHEN 'vetting' THEN 'deferred' ELSE 'on_hold' END
    WHEN st = 'Hired' OR (st = 'Accepted' AND kind <> 'application') THEN CASE kind WHEN 'application' THEN 'accepted' WHEN 'vetting' THEN 'granted' WHEN 'conduct' THEN 'closed' WHEN 'transfer' THEN 'posted' END
    WHEN st = 'Rejected' THEN CASE kind WHEN 'vetting' THEN 'refused' WHEN 'conduct' THEN 'closed' ELSE 'declined' END END AS outcome
  FROM p
 )
 UPDATE hr_applications a SET internal = q.internal,
  source = CASE WHEN q.kind <> 'application' THEN NULL WHEN a.referral_source = 'WEBSITE_APPLICATION' THEN 'public_page' WHEN a.referral_source = 'NEW_USER' THEN 'discord'
   WHEN a.referral_source = 'REFERRAL' OR q.internal THEN 'member' ELSE 'unknown' END,
  origin = CASE q.kind WHEN 'transfer' THEN 'self' WHEN 'vetting' THEN 'self' WHEN 'conduct' THEN 'staff' END,
  subject_user_id = CASE WHEN q.kind <> 'application' THEN a.linked_user_id END,
  stage_id = (SELECT s.id FROM hr_pipeline_stages s WHERE s.stage_type = q.stage_type),
  ladder_stage = q.ladder, outcome = q.outcome,
  decided_at = CASE WHEN q.outcome <> 'on_hold' THEN a.updated_at END, stage_entered_at = a.updated_at
  FROM q WHERE q.id = a.id;
 INSERT INTO hr_application_logs (application_id, action_type, message, entry_kind, internal)
 SELECT id, 'system', 'Closed in v15 as ' || CASE status::text WHEN 'Rejected' THEN 'Rejected' ELSE 'Resolved' END || '; no finding was recorded.', 'system', true
  FROM hr_applications WHERE kind = 'conduct' AND status::text IN ('Hired', 'Accepted', 'Rejected');

 -- Transfer requests: tied to the file opened with them, or given one
 CREATE TEMP TABLE moves ON COMMIT DROP AS
 WITH cand AS (
  SELECT t.id AS tid, a.id AS aid FROM hr_transfer_requests t JOIN hr_applications a ON a.linked_user_id = t.user_id AND a.kind = 'transfer' AND abs(extract(epoch FROM a.created_at - t.created_at)) <= 300
 ), pair AS (
  SELECT tid, aid FROM cand c WHERE (SELECT count(*) FROM cand x WHERE x.tid = c.tid) = 1 AND (SELECT count(*) FROM cand x WHERE x.aid = c.aid) = 1
 )
 SELECT t.id AS tid, coalesce(p.aid, gen_random_uuid()) AS aid, p.aid IS NULL AS fresh, coalesce(t.updated_at, t.created_at) AS at,
  CASE t.status::text WHEN 'Approved' THEN 'gaining_unit' ELSE 'losing_unit' END AS ladder,
  CASE t.status::text WHEN 'Approved' THEN 'posted' WHEN 'Denied' THEN 'declined' WHEN 'Cancelled' THEN 'withdrawn' END AS outcome
  FROM hr_transfer_requests t LEFT JOIN pair p ON p.tid = t.id;
 UPDATE hr_applications a SET ladder_stage = m.ladder, outcome = m.outcome, decided_at = CASE WHEN m.outcome IS NOT NULL THEN m.at END, stage_entered_at = m.at FROM moves m WHERE NOT m.fresh AND m.aid = a.id;
 INSERT INTO hr_applications (id, applicant_name, applicant_discord_id, rsi_handle, status, referral_source, notes, linked_user_id, kind, origin, subject_user_id, ladder_stage, outcome, decided_at, stage_entered_at, created_at)
 SELECT m.aid, coalesce(u.name, 'Unknown'), coalesce(u.discord_id, 'Unknown'), coalesce(u.rsi_handle, ''), NULL, 'INTERNAL_TRANSFER', t.reason, t.user_id, 'transfer', 'self', t.user_id, m.ladder, m.outcome,
  CASE WHEN m.outcome IS NOT NULL THEN m.at END, m.at, t.created_at
  FROM moves m JOIN hr_transfer_requests t ON t.id = m.tid LEFT JOIN users u ON u.id = t.user_id WHERE m.fresh;
 INSERT INTO hr_application_logs (application_id, action_type, message, entry_kind, internal, created_at)
 SELECT m.aid, 'note', 'Transfer note (v15): ' || btrim(t.admin_notes), 'note', true, m.at FROM moves m JOIN hr_transfer_requests t ON t.id = m.tid WHERE btrim(t.admin_notes) <> '';
 UPDATE hr_transfer_requests t SET case_id = m.aid FROM moves m WHERE m.tid = t.id;

 WITH one AS (
  SELECT a.id AS aid, (array_agg(p.id))[1] AS pid FROM hr_applications a JOIN hr_job_applications j ON j.applicant_id = a.linked_user_id
   JOIN hr_job_postings p ON p.id = j.job_id AND a.referral_source = 'Internal Application: ' || p.title
   WHERE a.kind = 'application' AND a.internal GROUP BY a.id HAVING count(DISTINCT p.id) = 1
 ) UPDATE hr_applications a SET vacancy_id = one.pid FROM one WHERE a.id = one.aid;

 CREATE TEMP TABLE appeals ON COMMIT DROP AS SELECT id, gen_random_uuid() AS cid FROM organization_ban_appeals;
 INSERT INTO hr_applications (id, applicant_name, applicant_discord_id, rsi_handle, status, notes, linked_user_id, subject_user_id, kind, origin, sensitivity, ban_id, ladder_stage,
  outcome, outcome_reason, outcome_shown, decided_by, decided_at, stage_entered_at, created_at)
 SELECT x.cid, coalesce(u.name, 'Unknown'), coalesce(b.discord_id, u.discord_id, 'Unknown'), coalesce(u.rsi_handle, ''), NULL, ap.statement, u.id, u.id, 'ban_appeal', 'self', 'restricted', b.id, 'submitted',
  CASE ap.status WHEN 'accepted' THEN 'appeal_upheld' WHEN 'rejected' THEN 'appeal_declined' END, CASE WHEN ap.status <> 'pending' THEN left(nullif(btrim(ap.review_note), ''), 500) END,
  CASE ap.status WHEN 'rejected' THEN coalesce(left(nullif(btrim(ap.review_note), ''), 280), 'No reason recorded') WHEN 'accepted' THEN left(nullif(btrim(ap.review_note), ''), 280) END,
  CASE WHEN ap.status <> 'pending' THEN ap.reviewed_by END, CASE WHEN ap.status <> 'pending' THEN coalesce(ap.reviewed_at, ap.created_at) END, coalesce(ap.reviewed_at, ap.created_at), ap.created_at
  FROM appeals x JOIN organization_ban_appeals ap ON ap.id = x.id JOIN organization_bans b ON b.id = ap.ban_id LEFT JOIN users u ON u.id = b.user_id;
 UPDATE organization_ban_appeals ap SET case_id = x.cid FROM appeals x WHERE x.id = ap.id;

 -- One answer to a question from each interviewer: the latest
 UPDATE hr_interview_responses r SET scorer_id = i.interviewer_id FROM hr_interviews i WHERE i.id = r.interview_id AND r.scorer_id IS NULL;
 DELETE FROM hr_interview_responses r USING hr_interview_responses k WHERE k.interview_id = r.interview_id AND k.question_id = r.question_id AND k.scorer_id = r.scorer_id AND k.id > r.id;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'interview answer was removed because the same interviewer wrote a later one to the same question. It is ' || before_v16.kept_where() || '.', 'interview answers were removed because the same interviewer wrote a later one to the same question. They are ' || before_v16.kept_where() || '.');
 -- Each interviewer once on a panel
 DELETE FROM hr_interview_panel p USING hr_interview_panel k WHERE k.interview_id = p.interview_id AND k.user_id = p.user_id AND k.id < p.id;
 -- Somebody who asked for one job twice has asked once, with everything they wrote
 CREATE TEMP TABLE asked ON COMMIT DROP AS
 SELECT (array_agg(id ORDER BY created_at DESC, id))[1] AS kept, applicant_id, job_id, string_agg(DISTINCT nullif(btrim(statement), ''), E'\n\n') AS words
  FROM hr_job_applications WHERE applicant_id IS NOT NULL AND job_id IS NOT NULL GROUP BY applicant_id, job_id HAVING count(*) > 1;
 UPDATE hr_job_applications j SET statement = x.words FROM asked x WHERE x.kept = j.id;
 DELETE FROM hr_job_applications j USING asked x WHERE x.applicant_id = j.applicant_id AND x.job_id = j.job_id AND x.kept <> j.id;
END $$;

-- Requests, notices and operations
DO $$
DECLARE
 v_n bigint;
 v_ids text[];
BEGIN
 SELECT array_agg(id ORDER BY created_at, id) INTO v_ids FROM service_requests WHERE cardinality(secondary_client_handles) > 10;
 PERFORM before_v16.note(cardinality(v_ids), 'request named more than ten people beside the client, and keeps the first ten: ' || before_v16.named(v_ids) || '. The full list is ' || before_v16.kept_where() || '.', 'requests named more than ten people beside the client, and keep the first ten: ' || before_v16.named(v_ids) || '. The full lists are ' || before_v16.kept_where() || '.');
 UPDATE notifications SET category = CASE WHEN type IN ('responder', 'operation_assigned', 'operation_removed') THEN 'ops_duty' ELSE 'work' END
  WHERE category = 'about_me' AND type IN ('responder', 'operation_assigned', 'operation_removed', 'hr_assignment', 'academy_request', 'academy_recommended', 'admin');

 WITH h AS (
  SELECT request_id, min(updated_at) FILTER (WHERE status = 'Triaged') AS triaged, min(updated_at) FILTER (WHERE status = 'Accepted') AS accepted,
   min(updated_at) FILTER (WHERE status IN ('Success', 'Failed', 'Cancelled', 'Refused', 'Aborted', 'GameError')) AS closed,
   (array_agg(note ORDER BY updated_at, id) FILTER (WHERE status = 'Refused' AND btrim(note) <> ''))[1] AS why, bool_or(status = 'Submitted' AND note = 'Ad-hoc request logged') AS adhoc
  FROM status_history GROUP BY request_id
 )
 UPDATE service_requests r SET door = CASE WHEN h.adhoc IS NOT TRUE AND r.client_id IS NOT NULL THEN 'client_home' ELSE 'logged_by_member' END, triaged_at = h.triaged, accepted_at = h.accepted,
  closed_at = CASE WHEN r.status IN ('Success', 'Failed', 'Cancelled', 'Refused', 'Aborted', 'GameError') THEN h.closed END,
  stood_down_reason = CASE WHEN r.status = 'Refused' THEN left(btrim(h.why), 500) END,
  secondary_client_handles = r.secondary_client_handles[1:10]
  FROM service_requests s LEFT JOIN h ON h.request_id = s.id WHERE s.id = r.id;
 UPDATE status_history s SET client_visible = true
  FROM (SELECT id, status, lag(status) OVER (PARTITION BY request_id ORDER BY updated_at, id) AS before FROM status_history) o
  WHERE o.id = s.id AND o.before IS DISTINCT FROM o.status AND (coalesce(btrim(s.note), '') = '' OR s.note IN ('Request created', 'Ad-hoc request logged', 'Request accepted', 'Mission started.',
   'Request cancelled by client.', 'Request cancelled by dispatch.'));

 -- One open request that a client made alone, the latest. The earlier ones stay open, as if staff had written them down for that client
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY client_id ORDER BY created_at DESC, id DESC) AS rn FROM service_requests
   WHERE client_id IS NOT NULL AND unregistered_client_rsi_handle IS NULL AND status IN ('Submitted', 'Triaged', 'Accepted', 'In-Progress'))
 UPDATE service_requests r SET unregistered_client_rsi_handle = left(coalesce(nullif(btrim(u.rsi_handle), ''), u.name), 100) FROM d, users u WHERE d.id = r.id AND d.rn > 1 AND u.id = r.client_id;

 -- Two open asks, or two seats, on one operation: the latest stays
 WITH d AS (SELECT id, status, row_number() OVER (PARTITION BY operation_id, user_id, status ORDER BY created_at DESC, id DESC) AS rn FROM operation_slot_assignments)
 DELETE FROM operation_slot_assignments a USING d WHERE d.id = a.id AND d.rn > 1;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'extra seat or seat request was removed: a member now has one of each on an operation, and the latest stays.', 'extra seats or seat requests were removed: a member now has one of each on an operation, and the latest stays.');
 UPDATE operation_ship_slots s SET ask_first = true WHERE EXISTS (SELECT 1 FROM operation_slot_assignments a WHERE a.slot_id = s.id AND a.status = 'applied');
 WITH d AS (SELECT ctid AS row, row_number() OVER (PARTITION BY operation_id ORDER BY created_at DESC, location_id DESC) AS rn FROM operation_locations WHERE is_primary)
 UPDATE operation_locations l SET is_primary = false FROM d WHERE d.row = l.ctid AND d.rn > 1;
 UPDATE operation_logistics SET quantity_fulfilled = 0 WHERE quantity_fulfilled < 0;

 -- Maybe and Cannot come, on an operation still ahead, are answers now and not a place on the roster
 WITH gone AS (
  DELETE FROM operation_participants p USING operations o WHERE o.id = p.operation_id AND o.status::text IN ('Planning', 'Scheduled') AND p.rsvp_status IN ('Tentative', 'Declined')
   AND coalesce(p.attendance_status, 'Pending') IN ('Pending', 'Registered') AND p.payout_share_percent IS NULL
   AND NOT EXISTS (SELECT 1 FROM operation_slot_assignments a WHERE a.operation_id = p.operation_id AND a.user_id = p.user_id AND a.status = 'assigned') RETURNING p.*
 ) INSERT INTO operation_intents (operation_id, user_id, intent, updated_at) SELECT operation_id, user_id, CASE rsvp_status WHEN 'Tentative' THEN 'maybe' ELSE 'cant' END, coalesce(rsvp_at, now()) FROM gone;
END $$;

-- Intelligence
DO $$
DECLARE v_now timestamptz := now();
BEGIN
 INSERT INTO intel_clock (organization_id, decay_floor) VALUES ('00000000-0000-4000-8000-000000000001', v_now);
 WITH rep AS (
  SELECT CASE subject_type::text WHEN 'Organization' THEN 'org' ELSE 'person' END AS kind, btrim(left(btrim(target_id), 200)) AS handle, created_at AS at FROM intel_reports WHERE btrim(target_id) <> ''
 ), only_org AS (SELECT lower(handle) AS key FROM rep GROUP BY 1 HAVING bool_and(kind = 'org')
 ), src AS (
  SELECT kind, handle, at, false AS asked FROM rep
  UNION ALL SELECT CASE WHEN lower(w.h) IN (SELECT key FROM only_org) THEN 'org' ELSE 'person' END, w.h, w.created_at, false
   FROM (SELECT btrim(left(btrim(target_rsi_handle), 200)) AS h, created_at FROM warrants) w WHERE w.h <> ''
  UNION ALL SELECT 'person', btrim(left(coalesce(nullif(btrim(u.rsi_handle), ''), btrim(r.unregistered_client_rsi_handle)), 200)), r.created_at, true
   FROM service_requests r LEFT JOIN users u ON u.id = r.client_id WHERE r.status::text IN ('Success', 'Failed', 'GameError') AND coalesce(nullif(btrim(u.rsi_handle), ''), nullif(btrim(r.unregistered_client_rsi_handle), '')) IS NOT NULL
 ) INSERT INTO intel_subjects (kind, handle, request_only, stale_at)
 SELECT kind, (array_agg(handle ORDER BY asked, at DESC))[1], bool_and(asked), v_now FROM src GROUP BY kind, lower(handle);
 ANALYZE intel_subjects;
 UPDATE intel_reports r SET subject_id = s.id FROM intel_subjects s
  WHERE s.kind = CASE r.subject_type::text WHEN 'Organization' THEN 'org' ELSE 'person' END AND s.handle_key = lower(btrim(left(btrim(r.target_id), 200)));
 UPDATE warrants w SET subject_id = s.id FROM intel_subjects s WHERE s.handle_key = lower(btrim(left(btrim(w.target_rsi_handle), 200)))
  AND s.kind = CASE WHEN s.handle_key IN (SELECT lower(btrim(left(btrim(target_id), 200))) FROM intel_reports GROUP BY 1 HAVING bool_and(subject_type::text = 'Organization')) THEN 'org' ELSE 'person' END;
 UPDATE intel_reports SET review_state = 'accepted', accepted_at = created_at, origin = CASE WHEN source_feed_id IS NOT NULL AND created_by_id IS NULL THEN 'ext' ELSE 'v15' END,
  carried_threat = lower(threat_level::text), weightless = threat_level::text = 'None' OR starts_with(coalesce(summary, ''), '[AUTOMATED REPORT FROM CAUTION NOTE]');

 WITH t AS (
  SELECT w.id, w.live, w.keep, row_number() OVER (PARTITION BY w.keep ORDER BY w.created_at, w.id) AS n, count(*) OVER (PARTITION BY w.keep) AS total,
   (SELECT btrim(left(btrim(f.label), 200)) FROM trusted_intel_feeds f WHERE f.id = w.source_feed_id) AS label
  FROM (SELECT id, created_at, source_feed_id, status::text IN ('Active', 'Standing') AS live, status::text IN ('Active', 'Standing') AND btrim(coalesce(target_rsi_handle, '')) <> '' AS keep FROM warrants) w
 ) UPDATE warrants w SET severity = CASE w.action::text WHEN 'Extreme Caution' THEN 'extreme' WHEN 'High Caution' THEN 'high' ELSE 'caution' END,
  review_due_at = CASE WHEN t.keep THEN v_now + make_interval(days => (30 + ((t.n - 1) * 30) / t.total)::int) END,
  closed_at = CASE WHEN t.keep THEN NULL WHEN t.live THEN v_now ELSE coalesce(w.claimed_at, w.updated_at) END,
  closed_reason = CASE WHEN t.keep THEN NULL WHEN t.live THEN 'Closed in v16: it names no one.' ELSE 'Closed before v16.' END, source_label = nullif(t.label, '')
  FROM t WHERE t.id = w.id;

 UPDATE intel_bulletins SET duration_minutes = CASE WHEN expires_at > v_now THEN 0 ELSE least(greatest(duration_minutes, 1), 10080) END WHERE duration_minutes NOT BETWEEN 0 AND 10080;
 UPDATE intel_bulletins SET duration_minutes = 0 WHERE duration_minutes <> 0 AND expires_at > v_now AND expires_at > created_at + interval '7 days 1 hour';
 UPDATE intel_bulletins SET filed_at = expires_at WHERE duration_minutes <> 0 AND expires_at <= v_now;
 UPDATE intel_bulletins b SET source_feed_id = f.id FROM trusted_intel_feeds f WHERE b.source_feed_id IS NULL AND b.created_by_id IS NULL AND f.label = b.source_organization_name
  AND (SELECT count(*) FROM trusted_intel_feeds g WHERE g.label = f.label) = 1;
 -- A source that is no longer here is remembered by its name alone
 UPDATE intel_bulletins x SET source_feed_id = NULL WHERE source_feed_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM trusted_intel_feeds f WHERE f.id = x.source_feed_id);
 UPDATE intel_reports x SET source_feed_id = NULL WHERE source_feed_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM trusted_intel_feeds f WHERE f.id = x.source_feed_id);
 UPDATE warrants x SET source_feed_id = NULL WHERE source_feed_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM trusted_intel_feeds f WHERE f.id = x.source_feed_id);
 -- One advisory for each id a source gave: the latest keeps the id
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY source_feed_id, external_id ORDER BY created_at DESC, id) AS rn FROM warrants WHERE source_feed_id IS NOT NULL AND external_id IS NOT NULL)
 UPDATE warrants w SET external_id = NULL FROM d WHERE d.id = w.id AND d.rn > 1;
 INSERT INTO intel_source_tiers (feed_id, tier) SELECT id, 'accepted' FROM trusted_intel_feeds;
END $$;

-- Government: one configuration, one name for each branch and position, one seat won by each winner
DO $$
DECLARE v_n bigint;
BEGIN
 DELETE FROM government_configs c USING government_configs k WHERE (k.updated_at, k.id) > (c.updated_at, c.id);
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'older government configuration was left out, because there is one now. It is ' || before_v16.kept_where() || '.', 'older government configurations were left out, because there is one now. They are ' || before_v16.kept_where() || '.');
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY name ORDER BY id) AS rn FROM government_branches)
 UPDATE government_branches b SET name = left(b.name, 180) || ' (' || d.id || ')' FROM d WHERE d.id = b.id AND d.rn > 1;
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY name ORDER BY id) AS rn FROM government_positions)
 UPDATE government_positions p SET name = left(p.name, 180) || ' (' || d.id || ')' FROM d WHERE d.id = p.id AND d.rn > 1;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'government position shared its name with another and got a number.', 'government positions shared a name with another and got a number.');
 UPDATE government_elections e SET parent_election_id = NULL FROM government_elections k WHERE k.parent_election_id = e.parent_election_id AND k.id > e.id;
 UPDATE government_position_holders h SET election_id = NULL FROM government_position_holders k WHERE k.election_id = h.election_id AND k.user_id = h.user_id AND k.id > h.id;
 UPDATE government_elections SET conclusion_reason = 'Ended before version 16; no reason was recorded.' WHERE status IN ('Void', 'Cancelled') AND btrim(coalesce(conclusion_reason, ''), E' \t\r\n') = '';
END $$;

-- The marketplace and the stores
DO $$
DECLARE v_n bigint;
BEGIN
 -- One offer waiting from each buyer on a listing: the latest
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY listing_id, proposed_by_id ORDER BY created_at DESC, id) AS rn FROM marketplace_contracts WHERE status = 'proposed' AND listing_id IS NOT NULL AND proposed_by_id IS NOT NULL)
 UPDATE marketplace_contracts c SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'Replaced by a later offer on the same listing.' FROM d WHERE d.id = c.id AND d.rn > 1;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'trade offer was cancelled because the same member made a later one on the same listing.', 'trade offers were cancelled because the same member made a later one on the same listing.');
 -- A ship is in a group once
 DELETE FROM fleet_group_ships s USING fleet_group_ships k WHERE k.fleet_group_id = s.fleet_group_id AND k.user_ship_id = s.user_ship_id AND k.id < s.id;
 UPDATE marketplace_contracts SET quantity = CASE WHEN quantity > 0 THEN quantity END, agreed_price_uec = CASE WHEN agreed_price_uec IS NOT NULL THEN least(greatest(agreed_price_uec, 0), 1000000000000) END,
  delivered_at = CASE WHEN status = 'delivered' THEN coalesce(delivered_at, updated_at) ELSE delivered_at END WHERE status IN ('proposed', 'accepted', 'in_progress', 'delivered');
 UPDATE marketplace_contracts SET seller_org_id = '00000000-0000-4000-8000-000000000001', buyer_org_id = '00000000-0000-4000-8000-000000000001', listing_org_id = CASE WHEN listing_id IS NOT NULL THEN '00000000-0000-4000-8000-000000000001'::uuid END,
  seller_org_name = (SELECT name FROM organizations), buyer_org_name = (SELECT name FROM organizations);
 INSERT INTO marketplace_contract_milestones (contract_id, title, sort_order, quantity, amount_uec, delivered_at)
 SELECT c.id, 'The whole trade', coalesce((SELECT max(m.sort_order) + 1 FROM marketplace_contract_milestones m WHERE m.contract_id = c.id), 0), c.quantity,
  CASE WHEN c.quantity IS NULL THEN coalesce(c.agreed_price_uec, 0) ELSE c.agreed_price_uec END, CASE WHEN c.status = 'delivered' THEN c.delivered_at END
  FROM marketplace_contracts c WHERE c.status IN ('proposed', 'accepted', 'in_progress', 'delivered') ORDER BY c.id;
 UPDATE warehouse_movements w SET related_stage_id = st.id FROM marketplace_contracts c JOIN marketplace_contract_milestones st ON st.contract_id = c.id AND (st.quantity IS NOT NULL OR st.amount_uec IS NOT NULL)
  WHERE w.related_contract_id = c.id AND c.status = 'delivered' AND w.reason IN ('withdraw_sale', 'restock') AND w.related_movement_id IS NULL;
 UPDATE marketplace_listings SET listed_by_id = seller_id;
 UPDATE marketplace_listings l SET platform_location_id = p.id FROM (SELECT min(id) AS id, name FROM platform_locations GROUP BY name HAVING count(*) = 1) p WHERE l.location = p.name;
 DELETE FROM marketplace_ratings r USING marketplace_ratings k WHERE k.contract_id = r.contract_id AND k.rater_role = r.rater_role AND k.id > r.id;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'trade rating was removed because its side rated the same trade again later. It is ' || before_v16.kept_where() || '.', 'trade ratings were removed because their side rated the same trade again later. They are ' || before_v16.kept_where() || '.');
 -- Every report waits for the org's own staff: there is nobody above them
 UPDATE marketplace_reports SET reporter_org_id = '00000000-0000-4000-8000-000000000001', listing_org_id = '00000000-0000-4000-8000-000000000001', queue = 'org';
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY reporter_id, listing_id ORDER BY (status = 'reviewing') DESC, created_at, id) AS rn
   FROM marketplace_reports WHERE listing_id IS NOT NULL AND reporter_id IS NOT NULL AND status IN ('open', 'reviewing'))
 UPDATE marketplace_reports r SET status = 'dismissed', decided_at = now(), decision_words = 'Closed as a repeat of your earlier report on this listing.' FROM d WHERE d.id = r.id AND d.rn > 1;

 UPDATE warehouse_requests SET approved_quantity = CASE WHEN approved_quantity > requested_quantity THEN requested_quantity END WHERE approved_quantity NOT BETWEEN 1 AND requested_quantity;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 PERFORM before_v16.note(v_n, 'warehouse request was approved for more than was asked, or for nothing, and was put right. No stock moved.', 'warehouse requests were approved for more than was asked, or for nothing, and were put right. No stock moved.');
 UPDATE quartermaster_locations SET type = 'ship' WHERE user_ship_id IS NOT NULL AND type <> 'ship';
 INSERT INTO fleet_loans (user_ship_id, source) SELECT id, 'unrecorded' FROM user_ships WHERE status = 'Lent';

 -- A transfer has one line out and one in. An odd third line keeps its money and loses the tie
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY transfer_group_id, amount < 0 ORDER BY created_at, id) AS rn FROM treasury_ledger_entries WHERE entry_type = 'transfer' AND transfer_group_id IS NOT NULL)
 UPDATE treasury_ledger_entries e SET transfer_group_id = NULL FROM d WHERE d.id = e.id AND d.rn > 1;
 WITH d AS (SELECT id, row_number() OVER (PARTITION BY related_entry_id ORDER BY created_at, id) AS rn FROM treasury_ledger_entries WHERE entry_type = 'deposit' AND related_entry_id IS NOT NULL AND status IN ('pending', 'confirmed'))
 UPDATE treasury_ledger_entries e SET related_entry_id = NULL FROM d WHERE d.id = e.id AND d.rn > 1;
END $$;

-- Academy and wiki
DO $$
BEGIN
 UPDATE academy_enrollments e SET awarded_at = e.completed_at, awarded_by = e.certified_by FROM academy_sessions s JOIN academy_courses c ON c.id = s.course_id
  WHERE s.id = e.session_id AND e.status = 'completed' AND e.completed_at IS NOT NULL AND c.certification_id IS NOT NULL;
 CREATE TEMP TABLE pages ON COMMIT DROP AS SELECT id, private.wiki_page_text(content) AS t FROM wiki_pages;
 INSERT INTO wiki_page_sections (page_id, ord, heading_id, heading, body_text)
 SELECT p.id, x.ord, x.heading_id, x.heading, x.body_text FROM pages p, jsonb_to_recordset(p.t -> 'sections') AS x(ord smallint, heading_id text, heading text, body_text text);
 UPDATE wiki_pages p SET excerpt = d.t ->> 'excerpt', word_count = (d.t ->> 'word_count')::int FROM pages d WHERE d.id = p.id;
 INSERT INTO wiki_page_contributors (page_id, user_id, first_at, last_at, seeded)
 SELECT p.id, x.user_id, min(x.at), max(x.at), true FROM wiki_pages p CROSS JOIN LATERAL (VALUES (p.created_by_id, p.created_at), (p.updated_by_id, p.updated_at)) x(user_id, at)
  JOIN users u ON u.id = x.user_id GROUP BY p.id, x.user_id;
END $$;

-- Settings: what moved out of them, and what brought us here
DO $$
BEGIN
 -- Everybody signs in again: a session of 15.x opens nothing here
 INSERT INTO platform_settings (key, value) VALUES ('force_logout_timestamp', to_jsonb(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
 DELETE FROM settings WHERE key IN ('orgFeatures', 'platformSettings', 'schema_version', 'upgraded_from', 'upgrade_notes');
 INSERT INTO settings (key, value) SELECT 'upgraded_from', to_jsonb(from_version) FROM before_v16.upgrade_info;
 UPDATE organizations SET member_count = (SELECT count(*) FROM users WHERE deleted_at IS NULL AND role_id IS DISTINCT FROM before_v16.role_slot('client')), member_count_last_updated = now();
END $$;

-- What a role may be allowed to do: names, words, and the new rights each role is due
CREATE TEMP TABLE wanted (name text, description text, category text) ON COMMIT DROP;
INSERT INTO wanted VALUES
('admin:access','Access the Admin Dashboard','System'),
('admin:config:branding','Manage Branding & System Config','System'),
('admin:config:theme','Manage Custom Theme','System'),
('admin:config:settings','Manage Client Dashboard Settings','System'),
('admin:config:discord','Manage Discord Integration','System'),
('admin:config:metadata','Manage SEO & Metadata','System'),
('admin:config:ai','Manage AI Configuration','System'),
('admin:config:api','Manage API Keys','System'),
('admin:config:tools','Manage External Tools','System'),
('admin:config:notices','Manage Announcements','System'),
('admin:config:roles','Manage Roles & Permissions','System'),
('admin:config:servicetypes','Manage Service Types','System'),
('admin:config:features','Toggle modules','System Config'),
('admin:config:units','Manage Units','Organization'),
('admin:config:ranks','Manage Ranks','Organization'),
('admin:config:locations','Manage Locations','Organization'),
('org:places:view','View Places','Organization'),
('org:places:manage','Manage Places','Organization'),
('admin:config:clearance','Manage Security Clearances','Organization'),
('admin:config:specializations','Manage Specializations','Organization'),
('admin:config:certifications','Manage Certifications','Organization'),
('admin:config:commendations','Manage Commendations','Organization'),
('admin:view:roster','View Member Roster','User Management'),
('admin:view:clients','View Client Registry','User Management'),
('admin:user:update','Edit User Details','User Management'),
('admin:user:update_role','Promote/Demote Users','User Management'),
('admin:user:manage_clearance','Change User Clearance','User Management'),
('admin:user:adjust_reputation','Adjust User Reputation','User Management'),
('admin:user:view_history','View User History','User Management'),
('admin:user:ban','Ban and Unban Members','User Management'),
('user:manage:conduct_record','Add/Remove Conduct Entries','User Management'),
('user:manage:personnel_notes','View/Edit Personnel Notes','User Management'),
('user:toggle_duty','Go on and off duty','User Management'),
('admin:award:certification','Award Certification','User Management'),
('admin:revoke:certification','Revoke Certification','User Management'),
('admin:award:commendation','Award Commendation','User Management'),
('admin:revoke:commendation','Revoke Commendation','User Management'),
('user:view:roster','View Duty Roster','User Management'),
('hr:view','View HR Dashboard','HR'),
('hr:recruiter','Manage Recruitment Cases','HR'),
('hr:manager','Manage HR Department','HR'),
('hr:admin','Full HR Administration','HR'),
('hr:manage:positions','Manage Job Roles','HR'),
('admin:manage:documents','Manage Documents','HR'),
('intel:view','View Intelligence Hub','Intelligence'),
('intel:view:clearance','View Intelligence (legacy)','Intelligence'),
('intel:create','Create Intelligence Reports','Intelligence'),
('intel:manage','Manage/Delete Reports','Intelligence'),
('intel:verify','Accept and review intel','Intelligence'),
('warrant:view','View Caution Notes','Intelligence'),
('warrant:create','Issue advisories','Intelligence'),
('warrant:manage','Amend and rescind advisories','Intelligence'),
('operations:view','View Operations Center','Operations'),
('operations:create','Create Operations','Operations'),
('operations:manage','Manage Any Operation','Operations'),
('request:create','Create Service Requests','Requests'),
('request:create_adhoc','Log Ad-Hoc Requests','Requests'),
('request:triage','Triage Incoming Requests','Requests'),
('request:dispatch','Dispatch Units','Requests'),
('request:accept','Accept Requests','Requests'),
('request:start','Start Mission','Requests'),
('request:complete','Complete Mission','Requests'),
('request:cancel','Cancel Own Request','Requests'),
('request:delete','Delete Request','Requests'),
('request:manage_responders','Manage Responders','Requests'),
('request:set_lead','Assign Lead Responder','Requests'),
('request:update','Update Request Status','Requests'),
('request:rate','Rate Completed Service','Requests'),
('request:view:feedback','View Client Feedback','Requests'),
('radio:manage','Manage Radio Frequencies','Communications'),
('comms:manage','Manage comms','Communications'),
('admin:broadcast:eam','Send an emergency message','Communications'),
('user:manage:self','Manage Own Profile','User Management'),
('user:receive:eam','Receive EAM Alerts','Communications'),
('unit:manage:own','Manage Own Unit','Organization'),
('units:view_all','View All Restricted Units','Organization'),
('fleet:view','View Fleet Manager','Fleet'),
('fleet:manage_own','Manage Own Ship Hangar','Fleet'),
('fleet:manage','Manage Fleet Groups & Assignments','Fleet'),
('alliance:view','See partners and what they show us','Alliance'),
('alliance:manage','Keep our card and sync with partners','Alliance'),
('alliance:sign','Sign for the org: pair with partners, change what we share, end a partnership','Alliance'),
('marketplace:sell_as_org','Sell for the org: list org stock, armoury lines and builds, and answer the org''s trades','Marketplace'),
('wiki:view','View Org Wiki','Wiki'),
('wiki:add_page','Create Wiki Pages','Wiki'),
('wiki:edit_page','Edit Wiki Pages & Settings','Wiki'),
('wiki:delete_page','Delete Wiki Pages','Wiki'),
('gov:view','View Government','Government'),
('gov:participate','Vote & Run for Office','Government'),
('gov:elected_official','Propose/Vote on Legislation','Government'),
('gov:electoral_officer','Manage Elections','Government'),
('gov:manage','Manage Governance','Government'),
('gov:admin','Configure Government Structure','Government'),
('admin:data:purge','Delete old records','System'),
('admin:data:era','Start or undo an era','System'),
('hr:case:break_glass','Open sealed cases with a reason','HR'),
('hr:case:override_recusal','Act on a case you are recused from, with a reason','HR'),
('personnel:record_departure','Record a departure','User Management'),
('support:triage','Answer member reports for the org','Help'),
('admin:audit:view','Read the audit log','System'),
('academy:view','Use the Academy (browse, enrol, learn)','Academy'),
('academy:instruct','Instruct Courses & Run Sessions','Academy'),
('academy:manage','Manage Academy (approve, certify, award)','Academy'),
('blueprint:view','Browse Blueprint Registry','Blueprints'),
('blueprint:register','Register & Manage Own Blueprints','Blueprints'),
('blueprint:request','Raise Crafting Requests','Blueprints'),
('blueprint:craft','Claim & Fulfil Crafting Requests','Blueprints'),
('blueprint:manage','Moderate Org Blueprints','Blueprints'),
('finance:view','View Org Finances','Finances'),
('finance:deposit','Submit Deposit Claims','Finances'),
('finance:withdraw_request','Request Withdrawals','Finances'),
('finance:approve','Approve / Reject Pending Entries','Finances'),
('finance:manage','Manage Accounts, Adjustments, Reversals','Finances'),
('finance:admin','Configure Finances Module','Finances'),
('marketplace:view','Browse Marketplace','Marketplace'),
('marketplace:list','Create & Manage Own Listings','Marketplace'),
('marketplace:contract','Propose & Accept Contracts','Marketplace'),
('marketplace:admin','Moderate Org Marketplace','Marketplace'),
('qm:view','View Org Armoury','Quartermaster'),
('qm:request','Request Issuance of Items','Quartermaster'),
('qm:manage','Manage Inventory & Issuances','Quartermaster'),
('qm:admin','Configure Catalog, Locations, Module','Quartermaster'),
('warehouse:view','View Org Warehouse','Warehouse'),
('warehouse:request','Request Withdrawal of Bulk Stock','Warehouse'),
('warehouse:manage','Manage Stock, Transfers & Withdrawals','Warehouse'),
('warehouse:admin','Configure Commodity Catalog','Warehouse');
DO $$
DECLARE r record;
BEGIN
 CREATE TEMP TABLE was ON COMMIT DROP AS SELECT name FROM permissions;
 CREATE TEMP TABLE had ON COMMIT DROP AS SELECT rp.role_id, p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id;
 CREATE TEMP TABLE kind ON COMMIT DROP AS
 SELECT o.id, o.id = s.admin AS admin,
   -- While nobody can tell which one is the client's, the first role under a name of its own may be
   coalesce(o.id = s.client, lower(btrim(o.name)) NOT IN ('member', 'dispatcher', 'admin') AND o.id = (SELECT min(id) FROM roles)) OR lower(btrim(o.name)) = 'client' AS client
  FROM roles o, (SELECT before_v16.role_slot('client') AS client, before_v16.role_slot('admin') AS admin) s;
 UPDATE permissions p SET description = w.description, category = w.category FROM wanted w WHERE w.name = p.name;
 INSERT INTO permissions (name, description, category) SELECT * FROM wanted w WHERE NOT EXISTS (SELECT 1 FROM permissions p WHERE p.name = w.name);
 -- Whoever held the first may now also do the second, clients never. Only for a right this database did not know
 FOR r IN SELECT * FROM (VALUES ('admin:config:roles', 'admin:data:purge'), ('admin:config:roles', 'admin:data:era'), ('admin:config:roles', 'admin:audit:view'), ('admin:security:view_audit', 'admin:audit:view'),
   ('admin:config:roles', 'hr:case:break_glass'), ('admin:config:roles', 'hr:case:override_recusal'), ('admin:user:update_role', 'personnel:record_departure'), ('intel:manage', 'intel:verify'), ('alliance:manage', 'alliance:sign')) v(held, due)
   WHERE v.due NOT IN (SELECT name FROM was) LOOP
  INSERT INTO role_permissions (role_id, permission_id) SELECT h.role_id, p.id FROM had h JOIN kind k ON k.id = h.role_id AND NOT k.client JOIN permissions p ON p.name = r.due
   WHERE h.name = r.held AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = h.role_id AND x.permission_id = p.id);
 END LOOP;
 INSERT INTO role_permissions (role_id, permission_id) SELECT k.id, p.id FROM kind k JOIN permissions p ON p.name IN ('org:places:view', 'org:places:manage', 'comms:manage')
  WHERE k.admin AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = k.id AND x.permission_id = p.id);
 DELETE FROM role_permissions rp USING permissions p, kind k WHERE p.id = rp.permission_id AND k.id = rp.role_id AND p.name = 'alliance:view' AND 'alliance:sign' NOT IN (SELECT name FROM was) AND k.client;
 -- Rights nothing asks for any more
 DELETE FROM role_permissions rp USING permissions p WHERE p.id = rp.permission_id AND p.name IN ('admin:config:catalog', 'admin:db:destroy', 'admin:security:view_audit', 'gov:issue_orders');
 DELETE FROM permissions WHERE name IN ('admin:config:catalog', 'admin:db:destroy', 'admin:security:view_audit', 'gov:issue_orders');
END $$;

-- Marketplace categories
WITH v(slug, name, parent, kind, icon, pos) AS (VALUES
('ship-components','Ship Components',NULL,'item','microchip',10),
('ship-weapons','Ship Weapons',NULL,'item','crosshairs',20),
('personal-weapons','Personal Weapons',NULL,'item','gun',30),
('armor-apparel','Armor & Apparel',NULL,'item','shield',40),
('consumables','Consumables',NULL,'item','pills',50),
('commodities','Commodities',NULL,'item','box',60),
('services','Services',NULL,'service','wrench',70),
('comp-power-plant','Power Plant','ship-components','item',NULL,10),
('comp-shield','Shield Generator','ship-components','item',NULL,20),
('comp-cooler','Cooler','ship-components','item',NULL,30),
('comp-quantum-drive','Quantum Drive','ship-components','item',NULL,40),
('comp-jump-module','Jump Module','ship-components','item',NULL,50),
('comp-weapon-mount','Weapon Mount','ship-components','item',NULL,60),
('comp-missile-rack','Missile Rack','ship-components','item',NULL,70),
('comp-tractor-beam','Tractor Beam','ship-components','item',NULL,80),
('comp-qed','QED','ship-components','item',NULL,90),
('comp-emp','EMP','ship-components','item',NULL,100),
('sw-ballistic','Ballistic','ship-weapons','item',NULL,10),
('sw-energy','Energy','ship-weapons','item',NULL,20),
('sw-distortion','Distortion','ship-weapons','item',NULL,30),
('sw-missiles','Missiles','ship-weapons','item',NULL,40),
('sw-torpedoes','Torpedoes','ship-weapons','item',NULL,50),
('sw-turrets','Turrets','ship-weapons','item',NULL,60),
('pw-rifle','Rifle','personal-weapons','item',NULL,10),
('pw-pistol','Pistol','personal-weapons','item',NULL,20),
('pw-smg','SMG','personal-weapons','item',NULL,30),
('pw-shotgun','Shotgun','personal-weapons','item',NULL,40),
('pw-sniper','Sniper','personal-weapons','item',NULL,50),
('pw-melee','Melee','personal-weapons','item',NULL,60),
('pw-grenade','Grenade','personal-weapons','item',NULL,70),
('arm-undersuit','Undersuit','armor-apparel','item',NULL,10),
('arm-light','Light Armor','armor-apparel','item',NULL,20),
('arm-medium','Medium Armor','armor-apparel','item',NULL,30),
('arm-heavy','Heavy Armor','armor-apparel','item',NULL,40),
('arm-helmet','Helmet','armor-apparel','item',NULL,50),
('arm-eva','EVA Suit','armor-apparel','item',NULL,60),
('cons-medpens','Medpens','consumables','item',NULL,10),
('cons-food-drink','Food & Drink','consumables','item',NULL,20),
('cons-ammo','Ammo','consumables','item',NULL,30),
('cons-fuel-hydro','Fuel (Hydrogen)','consumables','item',NULL,40),
('cons-fuel-quantum','Fuel (Quantum)','consumables','item',NULL,50),
('com-raw-minerals','Raw Minerals','commodities','item',NULL,10),
('com-refined','Refined Metals','commodities','item',NULL,20),
('com-gases','Gases','commodities','item',NULL,30),
('com-agricultural','Agricultural','commodities','item',NULL,40),
('com-medical','Medical Supplies','commodities','item',NULL,50),
('com-scrap','Scrap','commodities','item',NULL,60),
('com-illicit','Illicit','commodities','item',NULL,70),
('svc-combat','Combat','services','service',NULL,10),
('svc-escort','Escort','services','service',NULL,20),
('svc-cargo','Cargo Hauling','services','service',NULL,30),
('svc-mining','Mining','services','service',NULL,40),
('svc-salvage','Salvage','services','service',NULL,50),
('svc-medical','Medical','services','service',NULL,60),
('svc-refuel','Refueling','services','service',NULL,70),
('svc-repair','Repair','services','service',NULL,80),
('svc-recon','Reconnaissance','services','service',NULL,90),
('svc-training','Training','services','service',NULL,100),
('svc-bounty','Bounty Hunting','services','service',NULL,110),
('svc-crewing','Crewing','services','service',NULL,120)
), tops AS (
 INSERT INTO marketplace_categories (slug, name, listing_kind, icon, sort_order)
 SELECT slug, name, kind, icon, pos FROM v WHERE parent IS NULL AND NOT EXISTS (SELECT 1 FROM marketplace_categories c WHERE c.slug = v.slug)
 RETURNING id, slug
), known AS (
 SELECT id, slug FROM tops UNION ALL SELECT id, slug FROM marketplace_categories
)
INSERT INTO marketplace_categories (slug, name, parent_id, listing_kind, icon, sort_order)
SELECT v.slug, v.name, k.id, v.kind, v.icon, v.pos FROM v JOIN known k ON k.slug = v.parent
 WHERE NOT EXISTS (SELECT 1 FROM marketplace_categories c WHERE c.slug = v.slug) ORDER BY k.id, v.pos;

-- Keys, checks, indexes and links. A row that fits none of them is named
DO $rules$
DECLARE
 v_code text; v_table text; v_rule text; v_detail text; v_msg text; v_ctx text; v_line text; v_expr text; v_row jsonb;
BEGIN
-- Keys and checks
ALTER TABLE academy_course_instructors
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_course_instructors_unique UNIQUE (course_id, user_id);
ALTER TABLE academy_course_requirements
ADD PRIMARY KEY (id),
ADD CHECK (kind IN ('certification','specialisation','tenure_days')),
ADD CONSTRAINT academy_course_requirements_kind_shape CHECK (((kind = 'certification') = (certification_id IS NOT NULL)) AND ((kind = 'specialisation') = (specialisation_id IS NOT NULL)) AND ((kind = 'tenure_days') = (tenure_days IS NOT NULL))),
ADD CONSTRAINT academy_course_requirements_tenure_days_range CHECK ((tenure_days IS NULL) OR (tenure_days BETWEEN 1 AND 3650));
ALTER TABLE academy_course_reviews
ADD PRIMARY KEY (id),
ADD CHECK (decision IN ('approved','rejected'));
ALTER TABLE academy_course_watches
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_course_watches_one UNIQUE NULLS NOT DISTINCT (course_id, session_id, user_id);
ALTER TABLE academy_courses
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_courses_org_id_key UNIQUE (organization_id, id),
ADD CHECK (access IN ('open','gated')),
ADD CONSTRAINT academy_courses_delivery_v2 CHECK (delivery IN ('cohort','self_paced','assessment')),
ADD CHECK (status IN ('draft','pending_approval','published','archived'));
ALTER TABLE academy_enrollment_requests
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_enrollment_requests_status_v2 CHECK (status IN ('pending','approved','denied','withdrawn','closed'));
ALTER TABLE academy_enrollments
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_enrollments_unique UNIQUE (session_id, student_id),
ADD CHECK ((attendance IS NULL) OR (attendance IN ('present','late','absent','excused'))),
ADD CONSTRAINT academy_enrollments_attendance_pair CHECK ((attendance IS NULL) = (attendance_at IS NULL)),
ADD CONSTRAINT academy_enrollments_present_minutes_check CHECK ((present_minutes IS NULL) OR ((present_minutes BETWEEN 0 AND 1440) AND (attendance IS NOT NULL) AND (attendance IN ('present','late')))),
ADD CHECK ((rsvp IS NULL) OR (rsvp IN ('yes','no'))),
ADD CONSTRAINT academy_enrollments_rsvp_pair CHECK ((rsvp IS NULL) = (rsvp_at IS NULL)),
ADD CHECK (source IN ('self','assigned')),
ADD CHECK (status IN ('enrolled','in_progress','completed','withdrawn'));
ALTER TABLE academy_lesson_notes
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_lesson_notes_one UNIQUE (user_id, lesson_id),
ADD CHECK ((char_length(body) <= 4000) AND (body ~ '[^ \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'));
ALTER TABLE academy_lesson_outcomes
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_lesson_outcomes_pair_key UNIQUE (lesson_id, outcome_id);
ALTER TABLE academy_lesson_progress
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_lesson_progress_unique UNIQUE (enrollment_id, lesson_id);
ALTER TABLE academy_lessons
ADD PRIMARY KEY (id);
ALTER TABLE academy_modules
ADD PRIMARY KEY (id);
ALTER TABLE academy_outcome_results
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_outcome_results_unique UNIQUE (enrollment_id, outcome_id),
ADD CONSTRAINT academy_outcome_results_not_yet_note CHECK ((verdict <> 'not_yet_competent') OR (note IS NOT NULL)) NOT VALID,
ADD CHECK ((note IS NULL) OR ((char_length(note) <= 1000) AND (note ~ '[^ \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'))),
ADD CHECK (verdict IN ('competent','not_yet_competent'));
ALTER TABLE academy_outcomes
ADD PRIMARY KEY (id);
ALTER TABLE academy_session_instructors
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_session_instructors_unique UNIQUE (session_id, user_id);
ALTER TABLE academy_sessions
ADD PRIMARY KEY (id),
ADD CONSTRAINT academy_sessions_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((capacity IS NULL) OR (capacity > 0)),
ADD CHECK (status IN ('scheduled','in_progress','completed','cancelled'));
ALTER TABLE access_asks
ADD PRIMARY KEY (id),
ADD CONSTRAINT access_asks_declined_shape CHECK ((status = 'declined') = (decline_words IS NOT NULL)),
ADD CONSTRAINT access_asks_key_check CHECK (ask_key ~ '^[a-z][a-z0-9_:.-]{0,79}$'),
ADD CONSTRAINT access_asks_open_shape CHECK ((status = 'open') = (closed_at IS NULL)),
ADD CHECK ((char_length(reason) BETWEEN 1 AND 300) AND (reason = btrim(reason))),
ADD CHECK (status IN ('open','granted','declined','withdrawn','closed')),
ADD CONSTRAINT access_asks_words_check CHECK ((decline_words IS NULL) OR (char_length(decline_words) BETWEEN 1 AND 300));
ALTER TABLE alliance_member_lines
ADD PRIMARY KEY (organization_id, partner_org_id),
ADD CHECK (char_length(line) BETWEEN 1 AND 140),
ADD CONSTRAINT alliance_member_lines_partner_check CHECK (partner_org_id <> organization_id);
ALTER TABLE alliance_partner_clients
ADD PRIMARY KEY (organization_id, user_id),
ADD CONSTRAINT alliance_partner_clients_partner_check CHECK (partner_org_id <> organization_id);
ALTER TABLE alliance_peer_directory_cache
ADD PRIMARY KEY (peer_id);
ALTER TABLE alliance_peers
ADD PRIMARY KEY (id);
ALTER TABLE alliance_records_deleted
ADD PRIMARY KEY (partner_id, record);
ALTER TABLE alliance_share_ledger
ADD PRIMARY KEY (id),
ADD CONSTRAINT alliance_share_ledger_once UNIQUE NULLS NOT DISTINCT (organization_id, partner_org_id, record_kind, record_id, outcome, reason),
ADD CHECK (level >= 0),
ADD CHECK (outcome IN ('sent','withheld')),
ADD CONSTRAINT alliance_share_ledger_partner_check CHECK (partner_org_id <> organization_id),
ADD CHECK ((reason IS NULL) OR (reason IN ('ceiling','caveat','kind_off','word_off','places_stripped','member','client','unsigned'))),
ADD CONSTRAINT alliance_share_ledger_reason_pair CHECK (((outcome = 'sent') AND ((reason IS NULL) OR (reason = 'places_stripped'))) OR ((outcome = 'withheld') AND (reason IS NOT NULL) AND (reason <> 'places_stripped'))),
ADD CHECK (record_kind IN ('report','advisory','bulletin'));
ALTER TABLE alliance_shared_certifications
ADD PRIMARY KEY (organization_id, certification_id);
ALTER TABLE alliance_sharing
ADD PRIMARY KEY (id),
ADD CONSTRAINT alliance_sharing_alliance_key UNIQUE (organization_id, alliance_id),
ADD CHECK (ceiling BETWEEN 0 AND 10),
ADD CONSTRAINT alliance_sharing_live_check CHECK ((state <> 'live') OR (signed_at IS NOT NULL) OR inherited),
ADD CONSTRAINT alliance_sharing_partner_check CHECK (partner_org_id <> organization_id),
ADD CHECK (report_words <@ ARRAY['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted']),
ADD CONSTRAINT alliance_sharing_signed_check CHECK ((signed_by IS NULL) OR (signed_at IS NOT NULL)),
ADD CHECK (state IN ('unsigned','live','withdrawn')),
ADD CONSTRAINT alliance_sharing_withdrawn_check CHECK ((state = 'withdrawn') = (withdrawn_at IS NOT NULL));
ALTER TABLE alliance_term_pages
ADD PRIMARY KEY (term_id, page_id);
ALTER TABLE alliance_term_stockrooms
ADD PRIMARY KEY (term_id, location_id);
ALTER TABLE alliance_terms
ADD PRIMARY KEY (id),
ADD CONSTRAINT alliance_terms_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT alliance_terms_org_id_partner_key UNIQUE (organization_id, id, partner_org_id),
ADD CONSTRAINT alliance_terms_body_check CHECK (((kind = 'written') = (body IS NOT NULL)) AND ((body IS NULL) OR (char_length(body) BETWEEN 1 AND 140))),
ADD CONSTRAINT alliance_terms_ceiling_check CHECK (((kind = 'wiki_pages') = (ceiling IS NOT NULL)) AND ((ceiling IS NULL) OR (ceiling BETWEEN 0 AND 10))),
ADD CONSTRAINT alliance_terms_dropped_check CHECK (((state = 'dropped') = (dropped_at IS NOT NULL)) AND ((dropped_by_org IS NULL) = (dropped_at IS NULL)) AND ((dropped_by_org IS NULL) OR (dropped_by_org = organization_id) OR (dropped_by_org = partner_org_id))),
ADD CHECK (kind IN ('intel_exchange','partner_priority','kit_on_request','wiki_pages','allied_trade','joint_ops','hull_loans','written')),
ADD CONSTRAINT alliance_terms_partner_check CHECK (partner_org_id <> organization_id),
ADD CHECK (state IN ('proposed','in_force','declined','dropped','withdrawn','ended'));
ALTER TABLE announcements
ADD PRIMARY KEY (id);
ALTER TABLE api_keys
ADD PRIMARY KEY (id),
ADD CONSTRAINT api_keys_org_id_key UNIQUE (organization_id, id);
ALTER TABLE blueprint_materials
ADD PRIMARY KEY (id),
ADD CONSTRAINT blueprint_materials_catalog_key UNIQUE (blueprint_id, qm_catalog_id),
ADD CONSTRAINT blueprint_materials_commodity_key UNIQUE (blueprint_id, platform_commodity_id),
ADD CONSTRAINT blueprint_materials_one_line CHECK (num_nonnulls(qm_catalog_id, platform_commodity_id) = 1),
ADD CHECK (quantity BETWEEN 1 AND 1000000),
ADD CHECK (sort_order >= 0);
ALTER TABLE blueprint_requests
ADD PRIMARY KEY (id),
ADD CONSTRAINT blueprint_requests_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((offer_price_uec IS NULL) OR (offer_price_uec BETWEEN 0 AND '1000000000000'::bigint)),
ADD CHECK ((quantity > 0) AND (quantity <= 10000)),
ADD CHECK (status IN ('open','claimed','ready','delivered','completed','cancelled'));
ALTER TABLE blueprints
ADD PRIMARY KEY (id),
ADD CONSTRAINT blueprints_org_id_key UNIQUE (organization_id, id);
ALTER TABLE bot_interaction_claims
ADD PRIMARY KEY (interaction_id),
ADD CONSTRAINT bot_interaction_claims_id_check CHECK (interaction_id ~ '^[0-9]{17,20}$');
ALTER TABLE certifications
ADD PRIMARY KEY (id),
ADD CONSTRAINT certifications_org_id_key UNIQUE (organization_id, id),
ADD UNIQUE (organization_id, name),
ADD CHECK ((refresh_months IS NULL) OR (refresh_months BETWEEN 1 AND 60)),
ADD CONSTRAINT certifications_refresh_pair CHECK ((refresh_months IS NULL) = (refresh_set_at IS NULL));
ALTER TABLE clearance_history
ADD PRIMARY KEY (id);
ALTER TABLE commendations
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id, name),
ADD CHECK (reputation_value >= 0),
ADD CHECK (ribbon IN ('accent','ok','info','risk','violet'));
ALTER TABLE comms_discord_links
ADD PRIMARY KEY (organization_id),
ADD CONSTRAINT comms_discord_links_application_key UNIQUE (application_id),
ADD CONSTRAINT comms_discord_links_application_shape CHECK (application_id ~ '^[0-9]{17,20}$'),
ADD CONSTRAINT comms_discord_links_counts CHECK ((commands_rev >= 0) AND (reconnects >= 0)),
ADD CONSTRAINT comms_discord_links_guild_shape CHECK (guild_id ~ '^[0-9]{17,20}$'),
ADD CONSTRAINT comms_discord_links_public_key_shape CHECK (public_key ~ '^[0-9a-f]{64}$'),
ADD CHECK (state IN ('connecting','live','unavailable','token_rejected','url_lost'));
ALTER TABLE comms_discord_voice
ADD PRIMARY KEY (organization_id, discord_user_id),
ADD CONSTRAINT comms_discord_voice_channel_shape CHECK (channel_id ~ '^[0-9]{17,20}$'),
ADD CONSTRAINT comms_discord_voice_user_shape CHECK (discord_user_id ~ '^[0-9]{17,20}$');
ALTER TABLE comms_log
ADD PRIMARY KEY (id),
ADD CHECK ((carrier IS NULL) OR (carrier IN ('livekit','starcomms','discord_voice','discord_text','teamspeak','mumble','simple_radio','dcs_srs','in_game','external','other'))),
ADD CONSTRAINT comms_log_from_net_name_shape CHECK ((from_net_name IS NULL) OR ((kind IN ('moved','asked')) AND ((char_length(btrim(from_net_name)) >= 1) AND (char_length(btrim(from_net_name)) <= 80)))),
ADD CHECK (kind IN ('net_opened','joined','left','moved','asked','invited','accepted','declined','undone','withdrawn','lapsed','all_stations','client_on','cut_off','hailed')),
ADD CHECK ((listen IS NULL) OR (listen IN ('talk','monitor'))),
ADD CHECK (char_length(net_key) BETWEEN 1 AND 250),
ADD CHECK ((char_length(btrim(net_name)) >= 1) AND (char_length(btrim(net_name)) <= 80)),
ADD CHECK ((reached IS NULL) OR (reached >= 0)),
ADD CONSTRAINT comms_log_words_shape CHECK ((words IS NULL) OR ((kind = 'all_stations') AND (char_length(words) BETWEEN 1 AND 140)));
ALTER TABLE comms_log_sessions
ADD PRIMARY KEY (id),
ADD CONSTRAINT comms_log_sessions_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT comms_log_sessions_discord_shape CHECK (((discord_channel_id IS NULL) OR (discord_channel_id ~ '^[0-9]{17,20}$')) AND ((discord_message_id IS NULL) OR (discord_message_id ~ '^[0-9]{17,20}$'))),
ADD CONSTRAINT comms_log_sessions_mirrored_pair CHECK ((mirrored_through_at IS NULL) = (mirrored_through_id IS NULL)),
ADD CHECK (char_length(net_key) BETWEEN 1 AND 250);
ALTER TABLE comms_moves
ADD PRIMARY KEY (id),
ADD CONSTRAINT comms_moves_answered CHECK ((state = 'open') = (answered_at IS NULL)),
ADD CONSTRAINT comms_moves_expiry CHECK (expires_at > created_at),
ADD CONSTRAINT comms_moves_from_room_shape CHECK ((from_room IS NULL) OR (((from_room ~ '^(radio-|op-radio-)') OR (from_room ~ '^discord-voice-[0-9]{17,20}$')) AND (char_length(from_room) <= 250))),
ADD CONSTRAINT comms_moves_net_name_length CHECK ((char_length(btrim(net_name)) >= 1) AND (char_length(btrim(net_name)) <= 100)),
ADD CONSTRAINT comms_moves_not_self CHECK ((actor_id IS NULL) OR (actor_id <> target_user_id)),
ADD CHECK (outcome IN ('moved','asked','invited')),
ADD CONSTRAINT comms_moves_reason_shape CHECK ((reason IS NULL) OR ((char_length(reason) BETWEEN 1 AND 140) AND (reason = btrim(reason)) AND (reason !~ '[\u0001-\u001f\u007f-\u009f]'))),
ADD CONSTRAINT comms_moves_room_shape CHECK (((room ~ '^radio-') OR (room ~ '^discord-voice-[0-9]{17,20}$')) AND (char_length(room) <= 250)),
ADD CHECK (state IN ('open','accepted','declined','undone','lapsed','withdrawn')),
ADD CONSTRAINT comms_moves_state_fits_outcome CHECK (((state <> 'undone') OR (outcome = 'moved')) AND ((state <> 'declined') OR (outcome <> 'moved')));
ALTER TABLE comms_net_access
ADD PRIMARY KEY (id),
ADD CONSTRAINT comms_net_access_rule_key UNIQUE NULLS NOT DISTINCT (net_id, mode, preset, unit_id, permission, role_id),
ADD CHECK (mode IN ('hear','speak')),
ADD CONSTRAINT comms_net_access_permission_shape CHECK ((permission IS NULL) OR ((char_length(permission) <= 64) AND (permission ~ '^[a-z_]+(:[a-z_]+)+$'))),
ADD CHECK (preset IN ('everyone','on_duty','unit','permission','role')),
ADD CONSTRAINT comms_net_access_shape CHECK (((preset = 'unit') = (unit_id IS NOT NULL)) AND ((preset = 'permission') = (permission IS NOT NULL)) AND ((preset = 'role') = (role_id IS NOT NULL)));
ALTER TABLE comms_net_calls
ADD PRIMARY KEY (id),
ADD CONSTRAINT comms_net_calls_body_shape CHECK ((char_length(body) BETWEEN 1 AND 140) AND (body = btrim(body)) AND (body !~ '[\u0001-\u001f\u007f-\u009f]')),
ADD CONSTRAINT comms_net_calls_expiry CHECK (expires_at > created_at),
ADD CONSTRAINT comms_net_calls_net_name_length CHECK ((char_length(btrim(net_name)) >= 1) AND (char_length(btrim(net_name)) <= 100)),
ADD CHECK (reached >= 0),
ADD CONSTRAINT comms_net_calls_room_shape CHECK ((room ~ '^(radio-|op-radio-)') AND (char_length(room) <= 250));
ALTER TABLE comms_nets
ADD PRIMARY KEY (id),
ADD CONSTRAINT comms_nets_channel_key UNIQUE (organization_id, channel_slug),
ADD CONSTRAINT comms_nets_id_org_key UNIQUE (id, organization_id),
ADD CONSTRAINT comms_nets_request_key UNIQUE (request_id),
ADD CONSTRAINT comms_nets_unit_key UNIQUE (unit_id),
ADD CONSTRAINT comms_nets_address_length CHECK ((address IS NULL) OR (char_length(address) <= 253)),
ADD CONSTRAINT comms_nets_binding CHECK (((scope <> 'standing') OR ((unit_id IS NULL) AND (operation_id IS NULL) AND (request_id IS NULL) AND ((carrier = 'livekit') = (channel_slug IS NOT NULL)))) AND ((scope <> 'unit') OR ((carrier = 'livekit') AND (unit_id IS NOT NULL) AND (channel_slug IS NULL) AND (operation_id IS NULL) AND (request_id IS NULL))) AND ((scope <> 'operation') OR ((operation_id IS NOT NULL) AND (channel_slug IS NULL) AND (unit_id IS NULL) AND (request_id IS NULL))) AND ((scope <> 'request') OR ((carrier = 'livekit') AND (request_id IS NOT NULL) AND (channel_slug IS NULL) AND (unit_id IS NULL) AND (operation_id IS NULL)))),
ADD CONSTRAINT comms_nets_callsign_length CHECK ((callsign IS NULL) OR (char_length(callsign) <= 32)),
ADD CHECK (carrier IN ('livekit','starcomms','discord_voice','discord_text','teamspeak','mumble','simple_radio','dcs_srs','in_game','external','other')),
ADD CONSTRAINT comms_nets_channel_slug_shape CHECK ((channel_slug IS NULL) OR ((channel_slug !~ '^(unit|req)-') AND (channel_slug ~ '^[^"\\\u0001-\u001f\u007f]{1,200}$'))),
ADD CONSTRAINT comms_nets_discord_channel_id_shape CHECK ((discord_channel_id IS NULL) OR (discord_channel_id ~ '^[0-9]{17,20}$')),
ADD CONSTRAINT comms_nets_discord_note_shape CHECK ((discord_note_message_id IS NULL) OR (discord_note_message_id ~ '^[0-9]{17,20}$')),
ADD CONSTRAINT comms_nets_frequency_length CHECK ((frequency IS NULL) OR (char_length(frequency) <= 32)),
ADD CONSTRAINT comms_nets_legacy_name_length CHECK ((legacy_name IS NULL) OR (char_length(legacy_name) <= 60)),
ADD CONSTRAINT comms_nets_legacy_name_scope CHECK ((legacy_name IS NULL) OR (scope IN ('unit','request'))),
ADD CONSTRAINT comms_nets_name_length CHECK ((name IS NULL) OR ((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 60))),
ADD CONSTRAINT comms_nets_named CHECK ((name IS NOT NULL) OR ((carrier = 'livekit') AND (scope IN ('standing','unit')))),
ADD CONSTRAINT comms_nets_port_range CHECK ((port IS NULL) OR (port BETWEEN 1 AND 65535)),
ADD CONSTRAINT comms_nets_purpose_length CHECK ((purpose IS NULL) OR (char_length(purpose) <= 140)),
ADD CHECK (scope IN ('standing','unit','operation','request')),
ADD CONSTRAINT comms_nets_url_length CHECK ((url IS NULL) OR (char_length(url) <= 500));
ALTER TABLE comms_voice_leases
ADD PRIMARY KEY (user_id, room),
ADD CHECK (listen IN ('talk','monitor')),
ADD CONSTRAINT comms_voice_leases_room_shape CHECK ((room ~ '^(radio-|op-radio-)') AND (char_length(room) <= 250));
ALTER TABLE conduct_records
ADD PRIMARY KEY (id),
ADD CONSTRAINT conduct_records_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT conduct_records_withdrawn_check CHECK ((withdrawn_by_id IS NULL) OR (withdrawn_at IS NOT NULL));
ALTER TABLE content_reports
ADD PRIMARY KEY (id),
ADD CHECK (content_type IN ('intel','caution')),
ADD CHECK (reason_category IN ('pii','harassment','rmt','other')),
ADD CHECK (status IN ('open','reviewing','actioned','dismissed'));
ALTER TABLE cron_locks
ADD PRIMARY KEY (job_name);
ALTER TABLE diplomatic_conversation_claims
ADD PRIMARY KEY (organization_id, conversation_id);
ALTER TABLE diplomatic_events
ADD PRIMARY KEY (id),
ADD CHECK (event_type IN ('alliance_requested','alliance_accepted','alliance_declined','alliance_canceled','alliance_type_changed','alliance_dissolved','health_set'));
ALTER TABLE diplomatic_health_ratings
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id, target_org_id),
ADD CHECK (rating IN ('Excellent','Good','Neutral','Poor','Hostile')),
ADD CHECK ((reading IS NULL) OR (reading IN ('working_well','no_opinion','needs_attention','avoid')));
ALTER TABLE diplomatic_messages
ADD PRIMARY KEY (id);
ALTER TABLE diplomatic_notes
ADD PRIMARY KEY (id);
ALTER TABLE diplomatic_reads
ADD PRIMARY KEY (organization_id, conversation_id, user_id);
ALTER TABLE dossier_summaries
ADD PRIMARY KEY (organization_id, target_id);
ALTER TABLE duty_element_members
ADD PRIMARY KEY (id),
ADD CONSTRAINT duty_element_members_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT duty_element_members_left_check CHECK ((left_at IS NULL) OR (left_at >= joined_at)),
ADD CHECK (seat IN ('pilot','crew'));
ALTER TABLE duty_elements
ADD PRIMARY KEY (id),
ADD CONSTRAINT duty_elements_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT duty_elements_callsign_check CHECK (
CASE
    WHEN (kind = 'crew') THEN ((callsign IS NOT NULL) AND (char_length(callsign) BETWEEN 2 AND 24) AND (callsign ~ '^[A-Za-z0-9]([A-Za-z0-9 ._''-]*[A-Za-z0-9])?$'))
    ELSE (callsign IS NULL)
END),
ADD CONSTRAINT duty_elements_capability_check CHECK ((capability IS NULL) OR ((kind = 'crew') AND (char_length(capability) <= 80))),
ADD CHECK (kind IN ('solo','crew')),
ADD CONSTRAINT duty_elements_net_check CHECK ((net IS NULL) OR ((kind = 'crew') AND (char_length(net) <= 80))),
ADD CONSTRAINT duty_elements_stood_down_by_check CHECK ((stood_down_by IS NULL) OR (stood_down_reason IN ('lead','dispatch'))),
ADD CONSTRAINT duty_elements_stood_down_pair CHECK (((stood_down_at IS NULL) = (stood_down_reason IS NULL)) AND ((stood_down_at IS NULL) OR (stood_down_at >= formed_at))),
ADD CHECK ((stood_down_reason IS NULL) OR (stood_down_reason IN ('empty','lead','dispatch','mode')));
ALTER TABLE duty_shifts
ADD PRIMARY KEY (id),
ADD CONSTRAINT duty_shifts_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT duty_shifts_cleared_by_only_when_cleared CHECK ((cleared_by IS NULL) OR (ended_reason = 'cleared')),
ADD CONSTRAINT duty_shifts_ended_pair CHECK ((ended_at IS NULL) = (ended_reason IS NULL)),
ADD CHECK ((ended_reason IS NULL) OR (ended_reason IN ('off','cleared','expired'))),
ADD CONSTRAINT duty_shifts_ends_after_start CHECK (ends_at > started_at),
ADD CONSTRAINT duty_shifts_text_caps CHECK (((capability IS NULL) OR (char_length(capability) <= 80)) AND ((channel IS NULL) OR (char_length(channel) <= 80)) AND ((location IS NULL) OR (char_length(location) <= 120)));
ALTER TABLE duty_watches
ADD PRIMARY KEY (id),
ADD CONSTRAINT duty_watches_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((capability IS NULL) OR (char_length(capability) <= 80)),
ADD CONSTRAINT duty_watches_claimed_check CHECK ((holder_id IS NULL) OR (claimed_at IS NOT NULL)),
ADD CONSTRAINT duty_watches_window_check CHECK ((ends_at > starts_at) AND (((ends_at - starts_at) >= '00:30:00'::interval) AND ((ends_at - starts_at) <= '12:00:00'::interval))),
ADD CONSTRAINT duty_watches_one_place EXCLUDE USING gist (int4range(holder_id, holder_id, '[]'::text) WITH &&, tstzrange(starts_at, ends_at, '[)'::text) WITH &&) WHERE ((holder_id IS NOT NULL));
ALTER TABLE eam_messages
ADD PRIMARY KEY (id),
ADD CONSTRAINT eam_messages_id_org_key UNIQUE (id, organization_id),
ADD CONSTRAINT eam_messages_request_key UNIQUE (organization_id, request_id),
ADD CONSTRAINT eam_messages_body_shape CHECK ((char_length(body) BETWEEN 1 AND 140) AND (body = btrim(body)) AND (body !~ '[\u0001-\u001f\u007f-\u009f]')),
ADD CONSTRAINT eam_messages_discord_ids CHECK (((discord_channel_id IS NULL) OR (discord_channel_id ~ '^[0-9]{17,20}$')) AND ((discord_message_id IS NULL) OR (discord_message_id ~ '^[0-9]{17,20}$'))),
ADD CONSTRAINT eam_messages_discord_outcome CHECK ((discord_outcome IS NULL) OR (discord_outcome IN ('posted','failed','not_set','no_bot'))),
ADD CONSTRAINT eam_messages_discord_ping CHECK ((discord_ping IS NULL) OR (discord_ping IN ('none','here','everyone')) OR (discord_ping ~ '^[0-9]{17,20}$')),
ADD CONSTRAINT eam_messages_fan_out_claim_head_only CHECK ((head_id IS NULL) OR (fan_out_claimed_at IS NULL)),
ADD CONSTRAINT eam_messages_head_only CHECK ((head_id IS NULL) OR ((current_rev IS NULL) AND (last_line_at IS NULL) AND (recipients IS NULL) AND (over_cap IS NULL) AND (fanned_out_at IS NULL) AND (stood_down_at IS NULL) AND (stood_down_by IS NULL) AND (operation_id IS NULL) AND (discord_channel_id IS NULL) AND (discord_message_id IS NULL) AND (discord_ping IS NULL) AND (discord_outcome IS NULL))),
ADD CONSTRAINT eam_messages_head_shape CHECK ((kind = 'send') = (head_id IS NULL)),
ADD CONSTRAINT eam_messages_head_state CHECK ((head_id IS NOT NULL) OR ((current_rev IS NOT NULL) AND (current_rev >= 1) AND (last_line_at IS NOT NULL) AND (recipients IS NOT NULL) AND (recipients >= 0) AND (over_cap IS NOT NULL) AND (over_cap >= 0))),
ADD CHECK (kind IN ('send','update','stand_down')),
ADD CONSTRAINT eam_messages_reach_check CHECK ((reach IN ('org','wing')) AND ((reach = 'wing') OR (reach_unit_id IS NULL)) AND ((head_id IS NULL) OR (reach = 'org'))),
ADD CONSTRAINT eam_messages_rev_check CHECK ((rev >= 1) AND ((kind = 'send') = (rev = 1))),
ADD CONSTRAINT eam_messages_stood_down_pair CHECK ((stood_down_by IS NULL) OR (stood_down_at IS NOT NULL)),
ADD CONSTRAINT eam_messages_template_check CHECK ((template_key IS NULL) OR (template_key IN ('rtb','abort','regroup','medical','hostile','stand_down')));
ALTER TABLE eam_recipients
ADD PRIMARY KEY (eam_id, user_id),
ADD CHECK ((acked_rev IS NULL) OR (acked_rev >= 1)),
ADD CHECK (app IN ('none','delivered','seen')),
ADD CHECK (push IN ('pending','accepted','no_device','gone','failed','unknown'));
ALTER TABLE external_tools
ADD PRIMARY KEY (id);
ALTER TABLE fleet_berths
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_berths_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT fleet_berths_capacity_range CHECK (capacity BETWEEN 1 AND 500),
ADD CHECK (max_size IN ('vehicle','snub','small','medium','large','capital')),
ADD CONSTRAINT fleet_berths_name_shape CHECK ((char_length(name) BETWEEN 1 AND 60) AND (name = btrim(name)));
ALTER TABLE fleet_bookings
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_bookings_approved_pair CHECK ((approved_by IS NULL) OR (approved_at IS NOT NULL)),
ADD CONSTRAINT fleet_bookings_ended_by_only_when_ended CHECK ((ended_by IS NULL) OR (ended_at IS NOT NULL)),
ADD CONSTRAINT fleet_bookings_ended_pair CHECK ((ended_at IS NULL) = (ended_reason IS NULL)),
ADD CONSTRAINT fleet_bookings_ended_reason_v2 CHECK ((ended_reason IS NULL) OR (ended_reason IN ('cancelled','released','operation_concluded','operation_deleted','hull_removed','owner_left','declined','lapsed','withdrawn','hull_retired','stood_down'))),
ADD CONSTRAINT fleet_bookings_has_hull_v2 CHECK ((state NOT IN ('requested','held')) OR (user_ship_id IS NOT NULL)),
ADD CONSTRAINT fleet_bookings_holder_id_shape CHECK (((holder_kind <> 'operation') OR (holder_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) AND ((holder_kind <> 'owner_reserved') OR (holder_id ~ '^[1-9][0-9]{0,9}$')) AND ((holder_kind <> 'element') OR (holder_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) AND ((holder_kind <> 'loan') OR (holder_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))),
ADD CHECK (holder_kind IN ('operation','owner_reserved','element','loan')),
ADD CONSTRAINT fleet_bookings_open_v2 CHECK ((state IN ('requested','held')) = (ended_at IS NULL)),
ADD CONSTRAINT fleet_bookings_request_holder_v2 CHECK ((state <> 'requested') OR (holder_kind = 'operation')),
ADD CONSTRAINT fleet_bookings_requested_until_v2 CHECK ((state <> 'requested') OR (requested_until IS NOT NULL)),
ADD CONSTRAINT fleet_bookings_state_v2 CHECK (state IN ('requested','held','cancelled','released','declined','lapsed')),
ADD CONSTRAINT fleet_bookings_window CHECK (ends_at > starts_at),
ADD CONSTRAINT fleet_bookings_no_overlap EXCLUDE USING gist (int4range(user_ship_id, user_ship_id, '[]'::text) WITH &&, tstzrange(starts_at, ends_at, '[)'::text) WITH &&) WHERE ((state = 'held'::text));
ALTER TABLE fleet_diagram_editors
ADD PRIMARY KEY (organization_id, diagram_id, user_id);
ALTER TABLE fleet_diagram_elements
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_diagram_elements_org_diagram_id_key UNIQUE (organization_id, diagram_id, id),
ADD CONSTRAINT fleet_diagram_elements_area_check CHECK ((cols BETWEEN 1 AND 24) AND (rows BETWEEN 1 AND 24)),
ADD CONSTRAINT fleet_diagram_elements_cell_check CHECK ((col BETWEEN 0 AND 47) AND ("row" BETWEEN 0 AND 47)),
ADD CONSTRAINT fleet_diagram_elements_inside_check CHECK (((col + cols) <= 48) AND (("row" + rows) <= 48)),
ADD CHECK (char_length(name) BETWEEN 1 AND 40),
ADD CHECK (char_length(purpose) BETWEEN 0 AND 40);
ALTER TABLE fleet_diagram_nodes
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_diagram_nodes_cell_key UNIQUE (diagram_id, col, "row"),
ADD CONSTRAINT fleet_diagram_nodes_cell_check CHECK ((col BETWEEN 0 AND 47) AND ("row" BETWEEN 0 AND 47)),
ADD CHECK ((want_capability IS NULL) OR (want_capability IN ('medical','search_recovery','transport_salvage','escort','industrial','other'))),
ADD CHECK (want_size IN ('vehicle','snub','small','medium','large','capital'));
ALTER TABLE fleet_diagrams
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_diagrams_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT fleet_diagrams_archived_pair CHECK ((archived_by IS NULL) OR (archived_at IS NOT NULL)),
ADD CHECK (kind IN ('formation','task')),
ADD CHECK (char_length(name) BETWEEN 1 AND 60),
ADD CONSTRAINT fleet_diagrams_template_key_check CHECK ((from_template IS NULL) OR (char_length(from_template) BETWEEN 1 AND 40));
ALTER TABLE fleet_group_ships
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_group_ships_unique UNIQUE (fleet_group_id, user_ship_id);
ALTER TABLE fleet_groups
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_groups_org_id_key UNIQUE (organization_id, id);
ALTER TABLE fleet_hull_events
ADD PRIMARY KEY (id),
ADD CHECK (kind IN ('registered','claim','condition','berth','cover','lent','storage','name','booked','released','flown','retired','loan','repair','insurance')),
ADD CONSTRAINT fleet_hull_events_label_length CHECK (((from_label IS NULL) OR (char_length(from_label) <= 80)) AND ((to_label IS NULL) OR (char_length(to_label) <= 80)));
ALTER TABLE fleet_loans
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_loans_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((condition_back IS NULL) OR (condition_back IN ('flyable','needs_work','in_repair','destroyed'))),
ADD CONSTRAINT fleet_loans_condition_back_when_returned CHECK ((condition_back IS NULL) OR (returned_at IS NOT NULL)),
ADD CHECK ((condition_out IS NULL) OR (condition_out IN ('flyable','needs_work','in_repair','destroyed'))),
ADD CONSTRAINT fleet_loans_due_after_issue CHECK ((due_at IS NULL) OR (issued_at IS NULL) OR (due_at > issued_at)),
ADD CONSTRAINT fleet_loans_extended_check CHECK (extended_count BETWEEN 0 AND 20),
ADD CONSTRAINT fleet_loans_guest_needs_org CHECK ((borrower_guest_user_id IS NULL) OR (borrower_org_id IS NOT NULL)),
ADD CONSTRAINT fleet_loans_issued_shape CHECK ((source <> 'issued') OR ((issued_at IS NOT NULL) AND (due_at IS NOT NULL) AND (condition_out IS NOT NULL))),
ADD CONSTRAINT fleet_loans_label_check CHECK ((borrower_label IS NULL) OR (char_length(borrower_label) BETWEEN 1 AND 80)),
ADD CONSTRAINT fleet_loans_note_check CHECK ((handover_note IS NULL) OR (char_length(handover_note) BETWEEN 1 AND 500)),
ADD CONSTRAINT fleet_loans_nudge_check CHECK (nudge_count >= 0),
ADD CONSTRAINT fleet_loans_one_borrower CHECK ((borrower_user_id IS NULL) OR (borrower_org_id IS NULL)),
ADD CONSTRAINT fleet_loans_org_label_pair CHECK ((borrower_org_id IS NULL) = (borrower_label IS NULL)),
ADD CHECK (overdue_told BETWEEN 0 AND 2),
ADD CONSTRAINT fleet_loans_partner_not_self CHECK ((borrower_org_id IS NULL) OR (borrower_org_id <> organization_id)),
ADD CHECK ((return_outcome IS NULL) OR (return_outcome IN ('as_left','needs_work','did_not','retired'))),
ADD CONSTRAINT fleet_loans_returned_by_when_returned CHECK ((returned_by IS NULL) OR (returned_at IS NOT NULL)),
ADD CONSTRAINT fleet_loans_returned_pair CHECK ((returned_at IS NULL) = (return_outcome IS NULL)),
ADD CHECK (source IN ('issued','unrecorded')),
ADD CONSTRAINT fleet_loans_term_needs_org CHECK ((alliance_term_id IS NULL) OR (borrower_org_id IS NOT NULL));
ALTER TABLE fleet_repairs
ADD PRIMARY KEY (id),
ADD CONSTRAINT fleet_repairs_assigned_by_when_assigned CHECK ((assigned_by IS NULL) OR (assigned_at IS NOT NULL)),
ADD CONSTRAINT fleet_repairs_charge_when_closed CHECK ((charge_posted_at IS NULL) OR (state = 'closed')),
ADD CONSTRAINT fleet_repairs_closed_by_when_closed CHECK ((closed_by IS NULL) OR (closed_at IS NOT NULL)),
ADD CONSTRAINT fleet_repairs_closed_pair CHECK ((state IN ('closed','withdrawn')) = (closed_at IS NOT NULL)),
ADD CHECK ((cost IS NULL) OR (cost BETWEEN 0 AND '1000000000000'::bigint)),
ADD CHECK ((estimate IS NULL) OR (estimate BETWEEN 0 AND '1000000000000'::bigint)),
ADD CHECK ((fault IS NULL) OR (char_length(fault) BETWEEN 1 AND 140)),
ADD CHECK (char_length(report) BETWEEN 1 AND 500),
ADD CHECK (state IN ('open','in_hand','closed','withdrawn')),
ADD CHECK (version >= 0);
ALTER TABLE government_branches
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_branches_text_bounds CHECK ((char_length(name) <= 200) AND (char_length(description) <= 4000) AND (char_length(icon) <= 160) AND (char_length(branch_type) <= 160));
ALTER TABLE government_case_bench
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_case_bench_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_case_bench_left_check CHECK (((left_at IS NULL) = (left_reason IS NULL)) AND ((left_at IS NULL) OR (left_at >= seated_at))),
ADD CHECK (left_reason IN ('seat_ended','conflicted','left_org','case_ended'));
ALTER TABLE government_case_draws
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_case_draws_draw_no_key UNIQUE (case_id, draw_no),
ADD CONSTRAINT government_case_draws_org_id_key UNIQUE (organization_id, id),
ADD CHECK (draw_no >= 1),
ADD CONSTRAINT government_case_draws_drawn_check CHECK ((array_ndims(drawn) = 1) AND (cardinality(drawn) >= 1) AND (array_position(drawn, NULL::int) IS NULL) AND (drawn <@ eligible)),
ADD CHECK ((array_ndims(eligible) = 1) AND (cardinality(eligible) >= 1) AND (array_position(eligible, NULL::int) IS NULL)),
ADD CHECK (reason IN ('opening','seat_ended','conflicted')),
ADD CHECK (recused_count >= 0);
ALTER TABLE government_case_statements
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_case_statements_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((char_length(body) BETWEEN 1 AND 8000) AND (btrim(body) <> '')),
ADD CONSTRAINT government_case_statements_edited_check CHECK ((edited_at IS NULL) OR (edited_at >= created_at)),
ADD CHECK (role IN ('case','member','advocate','called','reply','bench','answer','proceed')),
ADD CHECK (turn BETWEEN 1 AND 16);
ALTER TABLE government_cases
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_cases_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_cases_ref_key UNIQUE (organization_id, ref_year, ref_seq),
ADD CONSTRAINT government_cases_advocate_check CHECK (((advocate_id IS NULL) = (advocate_state IS NULL)) AND ((advocate_state IS NULL) OR (advocate_state IN ('asked','accepted','declined'))) AND ((advocate_id IS NULL) OR ((mode = 'court') AND (advocate_id IS DISTINCT FROM accused_id))) AND ((NOT advocate_answers) OR (advocate_id IS NOT NULL))),
ADD CHECK ((char_length(allegation) BETWEEN 1 AND 4000) AND (btrim(allegation) <> '')),
ADD CHECK (basis IN ('hr','subject','party','seat','appeal')),
ADD CONSTRAINT government_cases_basis_kind_check CHECK (((basis NOT IN ('hr','subject')) OR (kind = 'contested_conduct')) AND ((basis <> 'party') OR (kind = 'member_dispute')) AND ((basis <> 'seat') OR (kind IN ('order_or_election','office_removal')))),
ADD CONSTRAINT government_cases_basis_shape_check CHECK (((basis = 'appeal') = (appeal_of_judgment_id IS NOT NULL)) AND ((basis <> 'subject') OR (conduct_record_id IS NOT NULL)) AND ((basis <> 'hr') OR (hr_case_id IS NOT NULL))),
ADD CONSTRAINT government_cases_called_check CHECK ((called_id IS NULL) OR (called_id IS DISTINCT FROM accused_id)),
ADD CONSTRAINT government_cases_ended_check CHECK (((state IN ('withdrawn','ended')) = (ended_at IS NOT NULL)) AND ((ended_at IS NULL) = (end_reason IS NULL)) AND ((state <> 'withdrawn') OR (end_reason = 'withdrawn')) AND ((state <> 'ended') OR (end_reason = 'member_left')) AND ((end_note IS NULL) OR ((end_reason IS NOT NULL) AND (char_length(end_note) <= 500)))),
ADD CHECK (in_game),
ADD CHECK (kind IN ('contested_conduct','member_dispute','order_or_election','office_removal')),
ADD CONSTRAINT government_cases_kind_shape_check CHECK (((kind <> 'contested_conduct') OR (accused_id IS NOT NULL)) AND ((kind <> 'member_dispute') OR ((accused_id IS NOT NULL) AND (other_party_id IS NOT NULL) AND (accused_id <> other_party_id))) AND
CASE
    WHEN (kind = 'order_or_election') THEN (num_nonnulls(order_id, election_id) = 1)
    ELSE (num_nonnulls(order_id, election_id) = 0)
END AND
CASE
    WHEN (kind = 'office_removal') THEN ((holder_id IS NOT NULL) AND (accused_id IS NOT NULL))
    ELSE (holder_id IS NULL)
END),
ADD CHECK ((jsonb_typeof(links) = 'array') AND (jsonb_array_length(links) <= 10) AND (NOT jsonb_path_exists(links, '$[*]?((@.type() != "object" || !(@."kind".type() == "string")) || !(exists (@."id")))'::jsonpath))),
ADD CHECK (mode IN ('tribunal','court')),
ADD CONSTRAINT government_cases_ref_check CHECK ((ref_year BETWEEN 2000 AND 9999) AND (ref_seq >= 1)),
ADD CHECK (state IN ('hearing','decided','concluded','lapsed','withdrawn','ended')),
ADD CHECK (subject_key ~ '^(member|order|election|seat|appeal):[A-Za-z0-9-]{1,64}$'),
ADD CHECK (turn BETWEEN 1 AND 16);
ALTER TABLE government_clock
ADD PRIMARY KEY (organization_id);
ALTER TABLE government_configs
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id),
ADD CHECK (justice_mode IN ('off','tribunal','court')),
ADD CONSTRAINT government_configs_tabs_known CHECK ((tabs IS NULL) OR ((cardinality(tabs) BETWEEN 1 AND 6) AND (array_ndims(tabs) = 1) AND (array_position(tabs, NULL::text) IS NULL) AND (tabs <@ ARRAY['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution']))),
ADD CONSTRAINT government_configs_text_bounds CHECK ((char_length(name) <= 200) AND (char_length(description) <= 2000) AND (octet_length((constitution_content)::text) <= 1048576));
ALTER TABLE government_election_candidates
ADD PRIMARY KEY (id),
ADD UNIQUE (election_id, user_id),
ADD CONSTRAINT government_election_candidates_text_bounds CHECK (char_length(platform_statement) <= 1000);
ALTER TABLE government_election_count_seen
ADD PRIMARY KEY (organization_id, election_id, user_id);
ALTER TABLE government_election_voter_registry
ADD PRIMARY KEY (id),
ADD UNIQUE (election_id, user_id);
ALTER TABLE government_election_votes
ADD PRIMARY KEY (id);
ALTER TABLE government_elections
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_elections_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_elections_candidacy_opened_by_actor CHECK ((candidacy_opened_by IS NULL) OR (candidacy_opened_by ~ '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$')) NOT VALID,
ADD CONSTRAINT government_elections_count_outcome_known CHECK ((count_outcome IS NULL) OR (count_outcome IN ('elected','runoff','no_quorum','no_votes','inconclusive','tie'))) NOT VALID,
ADD CONSTRAINT government_elections_end_needs_reason CHECK ((status NOT IN ('Void','Cancelled')) OR ((conclusion_reason IS NOT NULL) AND ((char_length(btrim(conclusion_reason, E' \t\r\n')) >= 1) AND (char_length(btrim(conclusion_reason, E' \t\r\n')) <= 500)))) NOT VALID,
ADD CONSTRAINT government_elections_ended_by_actor CHECK ((ended_by IS NULL) OR (ended_by ~ '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$')) NOT VALID,
ADD CONSTRAINT government_elections_flag_reason_known CHECK ((flag_reason IS NULL) OR (flag_reason IN ('missed','too_few_candidates','electorate_unknown','count_failed','runoff_unscheduled'))) NOT VALID,
ADD CONSTRAINT government_elections_nominations_closed_by_actor CHECK ((nominations_closed_by IS NULL) OR (nominations_closed_by ~ '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$')) NOT VALID,
ADD CONSTRAINT government_elections_polls_closed_by_actor CHECK ((polls_closed_by IS NULL) OR (polls_closed_by ~ '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$')) NOT VALID,
ADD CONSTRAINT government_elections_status_known CHECK (status IN ('Draft','Candidacy','Voting','Counting','Counted','Concluded','Void','Cancelled','Runoff')) NOT VALID,
ADD CONSTRAINT government_elections_text_bounds CHECK ((char_length(title) <= 400) AND (char_length(description) <= 4000) AND (char_length(election_type) <= 160)),
ADD CONSTRAINT government_elections_voting_opened_by_actor CHECK ((voting_opened_by IS NULL) OR (voting_opened_by ~ '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$')) NOT VALID;
ALTER TABLE government_judgment_signatures
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_judgment_signatures_one_key UNIQUE (judgment_id, member_id, version),
ADD CONSTRAINT government_judgment_signatures_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_judgment_signatures_dissent_check CHECK (((kind = 'dissent') = (dissent IS NOT NULL)) AND ((dissent IS NULL) OR ((char_length(dissent) BETWEEN 1 AND 4000) AND (btrim(dissent) <> '')))),
ADD CHECK (kind IN ('sign','dissent')),
ADD CHECK (char_length(office_label) BETWEEN 1 AND 200),
ADD CHECK (version >= 1);
ALTER TABLE government_judgments
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_judgments_case_key UNIQUE (case_id),
ADD CONSTRAINT government_judgments_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_judgments_appeal_due_check CHECK ((appeal_due_at IS NULL) OR ((state = 'entered') AND (appeal_due_at > entered_at))),
ADD CHECK ((appeal_outcome IS NULL) OR (appeal_outcome IN ('upheld','replaced'))),
ADD CONSTRAINT government_judgments_body_check CHECK (
CASE
    WHEN lapsed THEN (body IS NULL)
    ELSE ((body IS NOT NULL) AND (char_length(body) BETWEEN 1 AND 12000) AND (btrim(body) <> ''))
END),
ADD CONSTRAINT government_judgments_entered_check CHECK ((state = 'entered') = (entered_at IS NOT NULL)),
ADD CHECK (finding IN ('not_proven','proven','proven_no_sanction')),
ADD CONSTRAINT government_judgments_lapsed_check CHECK ((NOT lapsed) OR ((state = 'entered') AND (finding = 'not_proven') AND (drafted_by IS NULL))),
ADD CONSTRAINT government_judgments_replaced_check CHECK ((replaced_by_judgment_id IS NULL) OR ((state = 'entered') AND (replaced_by_judgment_id <> id))),
ADD CHECK (state IN ('draft','entered')),
ADD CHECK (version >= 1);
ALTER TABLE government_legislation
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_legislation_parent_action_known CHECK ((parent_action IS NULL) OR (parent_action IN ('amends','repeals'))),
ADD CONSTRAINT government_legislation_repeal_reason_shape CHECK ((repeal_reason IS NULL) OR ((repealed_at IS NOT NULL) AND (char_length(btrim(repeal_reason)) >= 1) AND (char_length(repeal_reason) <= 500))),
ADD CONSTRAINT government_legislation_text_bounds CHECK ((char_length(title) <= 400) AND (char_length(summary) <= 1200) AND (char_length(veto_reason) <= 1000) AND (octet_length((body)::text) <= 1048576));
ALTER TABLE government_legislation_comments
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_legislation_comments_text_bounds CHECK (char_length(content) <= 4000);
ALTER TABLE government_legislation_votes
ADD PRIMARY KEY (id),
ADD UNIQUE (legislation_id, user_id),
ADD CHECK (vote IN ('for','against','abstain'));
ALTER TABLE government_motion_voter_registry
ADD PRIMARY KEY (id),
ADD UNIQUE (motion_id, user_id);
ALTER TABLE government_motion_votes
ADD PRIMARY KEY (id),
ADD CHECK (vote IN ('for','against','abstain'));
ALTER TABLE government_motions
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_motions_concluded_by_actor CHECK ((concluded_by IS NULL) OR (concluded_by ~ '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$')) NOT VALID,
ADD CONSTRAINT government_motions_text_bounds CHECK ((char_length(title) <= 400) AND (octet_length(description) <= 1048576));
ALTER TABLE government_order_scopes
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_order_scopes_order_unit_key UNIQUE (order_id, unit_id),
ADD CONSTRAINT government_order_scopes_unit_label_length CHECK ((char_length(btrim(unit_label)) >= 1) AND (char_length(btrim(unit_label)) <= 80));
ALTER TABLE government_orders
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_orders_org_id_key UNIQUE (organization_id, id),
ADD CHECK (status IN ('draft','active','expired','revoked')),
ADD CONSTRAINT government_orders_text_bounds CHECK ((char_length(number) <= 80) AND (char_length(title) <= 360) AND (char_length(preamble) <= 1200) AND (char_length(body) <= 20000) AND (char_length(rationale) <= 4000) AND (char_length(revoked_reason) <= 1000));
ALTER TABLE government_position_holders
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_position_holders_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_position_holders_term_after_start CHECK ((term_ends_at IS NULL) OR (term_ends_at > started_at)) NOT VALID;
ALTER TABLE government_positions
ADD PRIMARY KEY (id),
ADD CONSTRAINT government_positions_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT government_positions_archived_by_with_at CHECK ((archived_by_id IS NULL) OR (archived_at IS NOT NULL)),
ADD CONSTRAINT government_positions_text_bounds CHECK ((char_length(name) <= 200) AND (char_length(description) <= 4000) AND (char_length(icon) <= 160) AND (char_length(fill_method) <= 160));
ALTER TABLE help_answer_marks
ADD PRIMARY KEY (organization_id, user_id, answer_id, build),
ADD CHECK (char_length(answer_id) BETWEEN 1 AND 40),
ADD CHECK (char_length(build) BETWEEN 1 AND 64),
ADD CHECK (mark IN ('yes','outdated'));
ALTER TABLE hr_application_logs
ADD PRIMARY KEY (id),
ADD CHECK (entry_kind IN ('note','statement','response','link','stage','decision','system','break_glass')),
ADD CONSTRAINT hr_application_logs_link_check CHECK (((link_source IS NULL) AND (link_id IS NULL)) OR ((link_source ~ '^[a-z][a-z_]{0,39}$') AND (char_length(link_id) BETWEEN 1 AND 64))),
ADD CONSTRAINT hr_application_logs_named_check CHECK ((named_user_ids IS NULL) OR ((cardinality(named_user_ids) BETWEEN 1 AND 10) AND (array_ndims(named_user_ids) = 1) AND (array_position(named_user_ids, NULL::int) IS NULL)));
ALTER TABLE hr_applications
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_applications_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT hr_applications_court_check CHECK (((outcome IS DISTINCT FROM 'referred_court') OR (kind = 'conduct')) AND ((court_from_stage IS NULL) OR ((kind = 'conduct') AND (court_from_stage IN ('reported','statement_taken','finding'))))),
ADD CHECK (kind IN ('application','transfer','vetting','conduct','ban_appeal')),
ADD CONSTRAINT hr_applications_kind_columns_check CHECK (((vacancy_id IS NULL) OR (kind = 'application')) AND ((NOT internal) OR (kind = 'application')) AND ((ban_id IS NULL) OR (kind = 'ban_appeal'))),
ADD CONSTRAINT hr_applications_ladder_check CHECK (((kind = 'application') AND (ladder_stage IS NULL)) OR ((kind = 'transfer') AND (stage_id IS NULL) AND (ladder_stage IN ('requested','losing_unit','gaining_unit'))) OR ((kind = 'vetting') AND (stage_id IS NULL) AND (ladder_stage IN ('requested','references_out','panel','sign_off'))) OR ((kind = 'conduct') AND (stage_id IS NULL) AND (ladder_stage IN ('reported','statement_taken','finding','with_court'))) OR ((kind = 'ban_appeal') AND (stage_id IS NULL) AND (ladder_stage IN ('submitted','in_review')))),
ADD CONSTRAINT hr_applications_match_check CHECK (((match_met IS NULL) AND (match_total IS NULL)) OR ((match_total >= 0) AND (match_met >= 0) AND (match_met <= match_total))),
ADD CONSTRAINT hr_applications_origin_check CHECK (((origin IS NULL) OR (origin IN ('self','staff','lead','hr_case','judgment'))) AND ((origin_id IS NULL) OR ((origin IS NOT NULL) AND (char_length(origin_id) BETWEEN 1 AND 64)))),
ADD CHECK ((outcome IS NULL) OR (outcome IN ('accepted','declined','withdrawn','on_hold','closed','referred_command','upheld','not_upheld','upheld_no_sanction','granted','refused','deferred','posted','appeal_upheld','appeal_declined','referred_court'))),
ADD CONSTRAINT hr_applications_outcome_words_check CHECK (((outcome_reason IS NULL) OR (char_length(outcome_reason) <= 500)) AND ((outcome_shown IS NULL) OR (char_length(outcome_shown) <= 280))),
ADD CHECK (sensitivity IN ('routine','restricted','sealed')),
ADD CHECK ((source IS NULL) OR (source IN ('discord','public_page','nomination','walk_in','member','unknown'))),
ADD CHECK (sponsorship IN ('none','referred','recommended','asked','accepted','declined'));
ALTER TABLE hr_case_access
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_case_access_reasons_check CHECK (((added_reason IS NULL) OR (char_length(added_reason) <= 500)) AND ((removed_reason IS NULL) OR (char_length(removed_reason) <= 500))),
ADD CONSTRAINT hr_case_access_removed_check CHECK (((removed_by IS NULL) OR (removed_at IS NOT NULL)) AND ((removed_reason IS NULL) OR (removed_at IS NOT NULL)));
ALTER TABLE hr_case_glass
ADD PRIMARY KEY (id),
ADD CHECK ((char_length(btrim(reason)) >= 20) AND (char_length(reason) <= 500));
ALTER TABLE hr_case_overrides
ADD PRIMARY KEY (id),
ADD CHECK ((char_length(btrim(reason)) >= 1) AND (char_length(reason) <= 500));
ALTER TABLE hr_interview_panel
ADD PRIMARY KEY (id),
ADD UNIQUE (interview_id, user_id);
ALTER TABLE hr_interview_questions
ADD PRIMARY KEY (id);
ALTER TABLE hr_interview_responses
ADD PRIMARY KEY (id);
ALTER TABLE hr_interview_templates
ADD PRIMARY KEY (id);
ALTER TABLE hr_interviews
ADD PRIMARY KEY (id);
ALTER TABLE hr_job_applications
ADD PRIMARY KEY (id);
ALTER TABLE hr_job_postings
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_job_postings_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT hr_job_postings_vacancy_check CHECK ((mode IN ('open','nomination')) AND ((seats IS NULL) OR (seats > 0)) AND ((commitment IS NULL) OR (char_length(commitment) <= 120)) AND ((reader_label IS NULL) OR ((reader_label = btrim(reader_label)) AND (char_length(reader_label) BETWEEN 1 AND 60))));
ALTER TABLE hr_onboarding_checklist_items
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_onboarding_checklist_items_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((label = btrim(label)) AND (char_length(label) BETWEEN 1 AND 80)),
ADD CHECK ("position" >= 1);
ALTER TABLE hr_onboarding_ticks
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_onboarding_ticks_one UNIQUE (track_id, item_id);
ALTER TABLE hr_onboarding_tracks
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_onboarding_tracks_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT hr_onboarding_tracks_extension_check CHECK (((extended_at IS NULL) AND (extended_by IS NULL) AND (extension_reason IS NULL)) OR ((extended_at IS NOT NULL) AND (started_at IS NOT NULL) AND (extension_reason IS NOT NULL) AND (char_length(btrim(extension_reason)) >= 1) AND (char_length(extension_reason) <= 500))),
ADD CONSTRAINT hr_onboarding_tracks_sponsor_set_check CHECK ((sponsor_set_by IS NULL) OR (sponsor_set_at IS NOT NULL)),
ADD CONSTRAINT hr_onboarding_tracks_sponsor_word_check CHECK (((sponsor_word IS NULL) AND (sponsor_word_at IS NULL)) OR ((sponsor_word IS NOT NULL) AND (sponsor_word_at IS NOT NULL) AND (char_length(btrim(sponsor_word)) >= 1) AND (char_length(sponsor_word) <= 500))),
ADD CONSTRAINT hr_onboarding_tracks_started_check CHECK (((started_by IS NULL) OR (started_at IS NOT NULL)) AND ((started_at IS NULL) OR (ends_at IS NOT NULL)) AND ((started_at IS NULL) OR (ends_at >= started_at))),
ADD CONSTRAINT hr_onboarding_tracks_verdict_check CHECK (((verdict IS NULL) AND (verdict_at IS NULL) AND (verdict_reason IS NULL)) OR ((verdict IN ('confirm','part_ways')) AND (verdict_at IS NOT NULL))),
ADD CHECK ((verdict_reason IS NULL) OR (char_length(verdict_reason) <= 500));
ALTER TABLE hr_pipeline_stages
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_pipeline_stages_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT hr_pipeline_stages_org_position_key UNIQUE (organization_id, "position") DEFERRABLE INITIALLY DEFERRED,
ADD CHECK ((due_days IS NULL) OR (due_days BETWEEN 1 AND 365)),
ADD CHECK ((name = btrim(name)) AND (char_length(name) BETWEEN 1 AND 40)),
ADD CHECK ("position" BETWEEN 1 AND 10),
ADD CHECK (stage_type IN ('review','screening','conversation','decision','trial'));
ALTER TABLE hr_settings
ADD PRIMARY KEY (organization_id),
ADD CHECK (case_sla_days BETWEEN 1 AND 90),
ADD CHECK (decline_cooldown_days BETWEEN 0 AND 365),
ADD CONSTRAINT hr_settings_default_tiers_check CHECK ((default_tier_application IN ('routine','restricted')) AND (default_tier_vetting IN ('routine','restricted')) AND (default_tier_transfer IN ('routine','restricted')) AND (default_tier_ban_appeal IN ('routine','restricted')) AND (default_tier_conduct IN ('routine','restricted','sealed'))),
ADD CHECK (openings_model IN ('named','named_and_general','general')),
ADD CHECK (probation_days BETWEEN 1 AND 365),
ADD CHECK (sponsorship_mode IN ('not_required','referral','recommended','required')),
ADD CONSTRAINT hr_settings_versions_check CHECK ((version >= 0) AND (pipeline_version >= 0));
ALTER TABLE hr_transfer_requests
ADD PRIMARY KEY (id),
ADD CONSTRAINT hr_transfer_requests_answers_check CHECK (((losing_answer IS NULL) OR (losing_answer IN ('approved','declined'))) AND ((gaining_answer IS NULL) OR (gaining_answer IN ('approved','declined'))) AND ((losing_answer IS NULL) = (losing_at IS NULL)) AND ((gaining_answer IS NULL) = (gaining_at IS NULL)) AND ((losing_reason IS NULL) OR (char_length(losing_reason) <= 500)) AND ((gaining_reason IS NULL) OR (char_length(gaining_reason) <= 500)));
ALTER TABLE intel_ai_reads
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_ai_reads_generator_key UNIQUE (subject_id, generated_by),
ADD CONSTRAINT intel_ai_reads_model CHECK ((char_length(btrim(model)) >= 1) AND (char_length(btrim(model)) <= 100)),
ADD CONSTRAINT intel_ai_reads_summary CHECK ((char_length(btrim(summary)) >= 1) AND (char_length(btrim(summary)) <= 20000)),
ADD CONSTRAINT intel_ai_reads_used CHECK ((used_max_level >= 0) AND (array_position(used_markers, NULL::int) IS NULL));
ALTER TABLE intel_bulletin_limiting_markers
ADD PRIMARY KEY (bulletin_id, marker_id);
ALTER TABLE intel_bulletins
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_bulletins_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT intel_bulletins_duration_window CHECK (duration_minutes BETWEEN 0 AND 10080),
ADD CONSTRAINT intel_bulletins_renewals CHECK ((renewals >= 0) AND (renewals_unsighted >= 0) AND (renewals_unsighted <= renewals) AND ((last_renewed_by IS NULL) OR (last_renewed_at IS NOT NULL))),
ADD CONSTRAINT intel_bulletins_subject_shape CHECK (((subject_kind IS NULL) = (subject_handle IS NULL)) AND ((subject_kind IS NULL) OR (subject_kind IN ('person','org'))) AND ((subject_handle IS NULL) OR ((subject_handle = btrim(subject_handle)) AND (char_length(subject_handle) BETWEEN 1 AND 200))));
ALTER TABLE intel_clock
ADD PRIMARY KEY (organization_id);
ALTER TABLE intel_collection_tasks
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_collection_tasks_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT intel_collection_tasks_closed_shape CHECK (((closed_reason IS NULL) OR ((closed_at IS NOT NULL) AND (closed_reason IN ('answered','expired','withdrawn')))) AND ((closed_by IS NULL) OR (closed_at IS NOT NULL))),
ADD CONSTRAINT intel_collection_tasks_detail CHECK ((detail IS NULL) OR (char_length(detail) <= 2000)),
ADD CONSTRAINT intel_collection_tasks_level CHECK (classification_level >= 0),
ADD CONSTRAINT intel_collection_tasks_priority CHECK (priority IN ('priority','standing')),
ADD CONSTRAINT intel_collection_tasks_question CHECK ((char_length(btrim(question)) >= 1) AND (char_length(btrim(question)) <= 200)),
ADD CONSTRAINT intel_collection_tasks_window CHECK (((window_ends_at IS NOT NULL) OR (priority = 'standing')) AND ((window_ends_at IS NULL) OR (window_ends_at > window_starts_at)));
ALTER TABLE intel_eyes_requests
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_eyes_requests_note CHECK ((char_length(btrim(note)) >= 1) AND (char_length(btrim(note)) <= 500)),
ADD CONSTRAINT intel_eyes_requests_settled_shape CHECK ((NOT ((answered_at IS NOT NULL) AND (dismissed_at IS NOT NULL))) AND ((answered_by IS NULL) OR (answered_at IS NOT NULL)) AND ((answer_task_id IS NULL) OR (answered_at IS NOT NULL)) AND ((dismissed_by IS NULL) OR (dismissed_at IS NOT NULL)));
ALTER TABLE intel_report_limiting_markers
ADD PRIMARY KEY (report_id, marker_id);
ALTER TABLE intel_report_questions
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_report_questions_answer CHECK (((answer IS NULL) = (answered_at IS NULL)) AND ((answer IS NULL) OR ((char_length(btrim(answer)) >= 1) AND (char_length(btrim(answer)) <= 2000))) AND ((answered_by IS NULL) OR (answered_at IS NOT NULL))),
ADD CONSTRAINT intel_report_questions_question CHECK ((char_length(btrim(question)) >= 1) AND (char_length(btrim(question)) <= 1000));
ALTER TABLE intel_reports
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_reports_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT intel_reports_carried_threat CHECK ((carried_threat IS NULL) OR (carried_threat IN ('none','low','medium','high','critical'))),
ADD CONSTRAINT intel_reports_origin CHECK (origin IN ('local','ext','v15')),
ADD CONSTRAINT intel_reports_place_text CHECK ((place_text IS NULL) OR (char_length(place_text) <= 200)),
ADD CONSTRAINT intel_reports_record_kind CHECK (record_kind IN ('report','encounter','decision','bulletin')),
ADD CONSTRAINT intel_reports_review_shape CHECK (((review_state <> 'accepted') OR (accepted_at IS NOT NULL)) AND ((review_state <> 'rejected') OR ((rejected_at IS NOT NULL) AND (rejected_reason IS NOT NULL))) AND ((review_state <> 'withdrawn') OR (withdrawn_at IS NOT NULL)) AND ((rejected_reason IS NULL) OR ((review_state = 'rejected') AND ((char_length(btrim(rejected_reason)) >= 1) AND (char_length(btrim(rejected_reason)) <= 500)))) AND ((accepted_by IS NULL) OR (accepted_at IS NOT NULL)) AND ((rejected_by IS NULL) OR (rejected_at IS NOT NULL))),
ADD CONSTRAINT intel_reports_review_state CHECK (review_state IN ('unverified','accepted','rejected','withdrawn')),
ADD CONSTRAINT intel_reports_suggested_level CHECK ((suggested_level IS NULL) OR (suggested_level >= 0)),
ADD CONSTRAINT intel_reports_sureness CHECK ((sureness IS NULL) OR (sureness IN ('first_hand','second_hand','rumour')));
ALTER TABLE intel_source_tiers
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_source_tiers_feed_key UNIQUE (organization_id, feed_id),
ADD CONSTRAINT intel_source_tiers_partner_key UNIQUE (organization_id, partner_organization_id),
ADD CONSTRAINT intel_source_tiers_agreement CHECK (((agreement_rate IS NULL) OR ((agreement_rate >= (0)::numeric) AND (agreement_rate <= (1)::numeric))) AND ((agreement_overlap IS NULL) OR (agreement_overlap >= 0))),
ADD CONSTRAINT intel_source_tiers_drift CHECK ((drift_reason IS NULL) OR ((drifted_at IS NOT NULL) AND ((char_length(btrim(drift_reason)) >= 1) AND (char_length(btrim(drift_reason)) <= 500)))),
ADD CONSTRAINT intel_source_tiers_not_self CHECK ((partner_organization_id IS NULL) OR (partner_organization_id <> organization_id)),
ADD CONSTRAINT intel_source_tiers_one_source CHECK (num_nonnulls(partner_organization_id, feed_id) = 1),
ADD CONSTRAINT intel_source_tiers_tier CHECK (tier IN ('trusted','accepted','review','blocked'));
ALTER TABLE intel_standing_changes
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_standing_changes_cause CHECK (cause IN ('accept','decay','override','clear','advisory','record','feed','commercial','purge','tier','recompute')),
ADD CONSTRAINT intel_standing_changes_draws CHECK ((cause_max_level >= 0) AND (array_position(cause_markers, NULL::int) IS NULL)),
ADD CONSTRAINT intel_standing_changes_words CHECK ((to_word IN ('hostile','caution','watch','unknown','clear','trusted')) AND ((from_word IS NULL) OR (from_word IN ('hostile','caution','watch','unknown','clear','trusted'))));
ALTER TABLE intel_standings
ADD PRIMARY KEY (subject_id),
ADD CONSTRAINT intel_standings_confidence CHECK (confidence IN ('unconfirmed','single_source','corroborated','confirmed')),
ADD CONSTRAINT intel_standings_draws CHECK ((max_level >= 0) AND (array_position(markers, NULL::int) IS NULL)),
ADD CONSTRAINT intel_standings_lines CHECK (jsonb_typeof(lines) = 'array'),
ADD CONSTRAINT intel_standings_override_word CHECK ((override_word IS NULL) OR (override_word IN ('hostile','caution','watch','unknown','clear','trusted'))),
ADD CONSTRAINT intel_standings_path CHECK ((cardinality(decay_words) >= 1) AND (cardinality(decay_words) = cardinality(decay_at)) AND (decay_words <@ ARRAY['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted']) AND (array_position(decay_at, NULL::timestamptz) IS NULL)),
ADD CONSTRAINT intel_standings_reporters CHECK (reporters >= (0)::numeric),
ADD CONSTRAINT intel_standings_rev CHECK (rev >= 0),
ADD CONSTRAINT intel_standings_score CHECK (score >= (0)::numeric);
ALTER TABLE intel_subjects
ADD PRIMARY KEY (id),
ADD CONSTRAINT intel_subjects_handle_unique UNIQUE (organization_id, kind, handle_key),
ADD CONSTRAINT intel_subjects_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT intel_subjects_handle CHECK ((handle = btrim(handle)) AND (char_length(handle) BETWEEN 1 AND 200)),
ADD CONSTRAINT intel_subjects_kind CHECK (kind IN ('person','org')),
ADD CONSTRAINT intel_subjects_override_shape CHECK (((override_word IS NULL) AND (override_reason IS NULL) AND (override_level IS NULL) AND (override_at IS NULL) AND (override_by IS NULL)) OR ((override_word IN ('hostile','caution','watch','unknown','clear','trusted')) AND ((char_length(btrim(override_reason)) >= 1) AND (char_length(btrim(override_reason)) <= 500)) AND (override_level >= 0) AND (override_at IS NOT NULL))),
ADD CONSTRAINT intel_subjects_standing_rev CHECK (standing_rev >= 0);
ALTER TABLE intel_task_takers
ADD PRIMARY KEY (task_id, user_id);
ALTER TABLE intel_watch
ADD PRIMARY KEY (subject_id, user_id);
ALTER TABLE locations
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id, name);
ALTER TABLE logistics_supply_asks
ADD PRIMARY KEY (id),
ADD CONSTRAINT logistics_supply_asks_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT logistics_supply_asks_closed_shape CHECK ((status = 'open') = (closed_at IS NULL)),
ADD CONSTRAINT logistics_supply_asks_quantity_check CHECK (quantity_wanted BETWEEN 1 AND 100000000),
ADD CHECK (status IN ('open','closed')),
ADD CONSTRAINT logistics_supply_asks_store_shape CHECK (((store = 'kit') AND (qm_catalog_id IS NOT NULL) AND (location_id IS NOT NULL) AND (warehouse_stock_id IS NULL)) OR ((store = 'commodity') AND (warehouse_stock_id IS NOT NULL) AND (qm_catalog_id IS NULL) AND (location_id IS NULL)));
ALTER TABLE logistics_supply_offers
ADD PRIMARY KEY (id),
ADD CONSTRAINT logistics_supply_offers_decline_reason_length CHECK ((decline_reason IS NULL) OR ((char_length(decline_reason) BETWEEN 1 AND 300) AND (btrim(decline_reason) <> ''))),
ADD CONSTRAINT logistics_supply_offers_decline_shape CHECK ((status = 'declined') = (decline_reason IS NOT NULL)),
ADD CHECK (quantity BETWEEN 1 AND 100000000),
ADD CONSTRAINT logistics_supply_offers_received_shape CHECK ((status = 'received') OR (received_by IS NULL)),
ADD CHECK (status IN ('offered','received','declined','withdrawn'));
ALTER TABLE marketplace_categories
ADD PRIMARY KEY (id),
ADD UNIQUE (slug),
ADD CHECK (listing_kind IN ('item','service','both'));
ALTER TABLE marketplace_contract_acts
ADD PRIMARY KEY (id),
ADD CHECK (act IN ('proposed','accepted','stage_delivered','stage_received','received','cancelled','rated')),
ADD CHECK (side IN ('seller','buyer')),
ADD CONSTRAINT marketplace_contract_acts_stage_check CHECK ((stage_id IS NULL) OR (act IN ('stage_delivered','stage_received')));
ALTER TABLE marketplace_contract_considerations
ADD PRIMARY KEY (id),
ADD CHECK (component_type IN ('item','commodity')),
ADD CHECK (quantity > 0),
ADD CONSTRAINT mcc_catalog_matches_kind CHECK (((component_type = 'item') AND (commodity_id IS NULL)) OR ((component_type = 'commodity') AND (qm_catalog_id IS NULL)));
ALTER TABLE marketplace_contract_messages
ADD PRIMARY KEY (id),
ADD CHECK (char_length(body) BETWEEN 1 AND 2000);
ALTER TABLE marketplace_contract_milestones
ADD PRIMARY KEY (id),
ADD CONSTRAINT marketplace_contract_milestones_amount_check CHECK ((amount_uec IS NULL) OR (amount_uec BETWEEN 0 AND '1000000000000'::bigint)),
ADD CHECK ((quantity IS NULL) OR (quantity > 0)),
ADD CONSTRAINT marketplace_contract_milestones_stage_shape CHECK (((quantity IS NOT NULL) OR (amount_uec IS NOT NULL) OR ((delivered_at IS NULL) AND (received_at IS NULL) AND (unwound_at IS NULL))) AND ((completed_at IS NULL) OR ((quantity IS NULL) AND (amount_uec IS NULL))) AND ((received_at IS NULL) OR (delivered_at IS NOT NULL)) AND ((unwound_at IS NULL) OR (delivered_at IS NOT NULL)));
ALTER TABLE marketplace_contracts
ADD PRIMARY KEY (id),
ADD CONSTRAINT marketplace_contracts_buyer_org_named CHECK ((buyer_org_id IS NOT NULL) OR ((buyer_id IS NULL) AND (buyer_account_id IS NULL))),
ADD CONSTRAINT marketplace_contracts_buyer_side CHECK ((NOT (buyer_is_org AND (buyer_id IS NOT NULL))) AND ((buyer_account_id IS NULL) OR buyer_is_org)),
ADD CHECK (kind IN ('item','service')),
ADD CONSTRAINT marketplace_contracts_listing_org_named CHECK ((listing_id IS NULL) OR (listing_org_id IS NOT NULL)),
ADD CONSTRAINT marketplace_contracts_listing_org_side CHECK ((listing_org_id IS NULL) OR (NOT (listing_org_id IS DISTINCT FROM seller_org_id)) OR (NOT (listing_org_id IS DISTINCT FROM buyer_org_id))),
ADD CONSTRAINT marketplace_contracts_one_source CHECK (num_nonnulls(warehouse_stock_id, qm_inventory_id, blueprint_id) <= 1),
ADD CONSTRAINT marketplace_contracts_seller_org_named CHECK ((seller_org_id IS NOT NULL) OR ((seller_id IS NULL) AND (seller_account_id IS NULL))),
ADD CONSTRAINT marketplace_contracts_seller_side CHECK ((NOT (seller_is_org AND (seller_id IS NOT NULL))) AND ((seller_account_id IS NULL) OR seller_is_org)),
ADD CONSTRAINT marketplace_contracts_snapshot_org_named CHECK ((listing_org_id IS NOT NULL) OR ((qm_inventory_id IS NULL) AND (blueprint_id IS NULL))),
ADD CHECK (status IN ('proposed','accepted','in_progress','delivered','completed','cancelled'));
ALTER TABLE marketplace_listing_considerations
ADD PRIMARY KEY (id),
ADD CHECK (component_type IN ('item','commodity')),
ADD CHECK (quantity > 0),
ADD CONSTRAINT mlc_catalog_matches_kind CHECK (((component_type = 'item') AND (commodity_id IS NULL)) OR ((component_type = 'commodity') AND (qm_catalog_id IS NULL)));
ALTER TABLE marketplace_listings
ADD PRIMARY KEY (id),
ADD CONSTRAINT marketplace_listings_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((build_capacity IS NULL) OR (build_capacity BETWEEN 1 AND 20)),
ADD CONSTRAINT marketplace_listings_build_terms CHECK ((blueprint_id IS NOT NULL) OR ((lead_time_days IS NULL) AND (build_capacity IS NULL) AND (buyer_supplies_note IS NULL))),
ADD CHECK ((buyer_supplies_note IS NULL) OR (char_length(buyer_supplies_note) BETWEEN 1 AND 200)),
ADD CHECK (kind IN ('item','service')),
ADD CHECK ((lead_time_days IS NULL) OR (lead_time_days BETWEEN 1 AND 90)),
ADD CHECK (listing_type IN ('sell','buy','offer','request')),
ADD CONSTRAINT marketplace_listings_one_owner CHECK (by_org = (seller_id IS NULL)),
ADD CONSTRAINT marketplace_listings_one_source CHECK (num_nonnulls(warehouse_stock_id, qm_inventory_id, blueprint_id) <= 1),
ADD CONSTRAINT marketplace_listings_org_only CHECK (by_org OR ((account_id IS NULL) AND (qm_inventory_id IS NULL) AND (blueprint_id IS NULL))),
ADD CHECK (price_type IN ('fixed','negotiable','per_unit','hourly')),
ADD CONSTRAINT marketplace_listings_quantity_claimed_valid CHECK ((quantity IS NULL) OR (quantity_claimed BETWEEN 0 AND quantity)),
ADD CONSTRAINT marketplace_listings_quantity_valid CHECK (((kind = 'item') AND (quantity IS NOT NULL) AND (quantity > 0)) OR ((kind = 'service') AND (quantity IS NULL))),
ADD CHECK (status IN ('draft','active','paused','closed','expired')),
ADD CHECK (visibility IN ('internal','allied','platform'));
ALTER TABLE marketplace_ratings
ADD PRIMARY KEY (id),
ADD UNIQUE (contract_id, rater_id),
ADD CONSTRAINT marketplace_ratings_one_per_side UNIQUE (contract_id, rater_role),
ADD CONSTRAINT marketplace_ratings_one_ratee CHECK (NOT ((ratee_id IS NOT NULL) AND (ratee_org_id IS NOT NULL))),
ADD CHECK (rater_role IN ('buyer','seller')),
ADD CHECK (stars BETWEEN 1 AND 5);
ALTER TABLE marketplace_reports
ADD PRIMARY KEY (id),
ADD CONSTRAINT marketplace_reports_decided_words CHECK ((status NOT IN ('actioned','dismissed')) OR (decision_words IS NOT NULL)) NOT VALID,
ADD CHECK ((decision_words IS NULL) OR (char_length(decision_words) BETWEEN 1 AND 1000)),
ADD CONSTRAINT marketplace_reports_desk_org_named CHECK ((listing_org_id IS NOT NULL) OR ((decided_by_user_id IS NULL) AND (escalated_by_user_id IS NULL))),
ADD CONSTRAINT marketplace_reports_listing_org_named CHECK ((listing_id IS NULL) OR (listing_org_id IS NOT NULL)),
ADD CHECK (queue IN ('org','platform')),
ADD CONSTRAINT marketplace_reports_reporter_org_named CHECK ((reporter_org_id IS NOT NULL) OR (reporter_id IS NULL)),
ADD CONSTRAINT marketplace_reports_stamps_check CHECK (((escalated_at IS NULL) OR (queue = 'platform')) AND ((escalated_by_user_id IS NULL) OR (escalated_at IS NOT NULL)) AND ((decided_by_user_id IS NULL) OR (decided_at IS NOT NULL))),
ADD CHECK (status IN ('open','reviewing','actioned','dismissed')),
ADD CONSTRAINT marketplace_reports_target_not_empty CHECK ((listing_id IS NOT NULL) OR (contract_id IS NOT NULL));
ALTER TABLE member_absences
ADD PRIMARY KEY (id),
ADD CONSTRAINT member_absences_created_by_member CHECK (created_by = user_id),
ADD CONSTRAINT member_absences_ended_by_with_end CHECK ((ended_by IS NULL) OR (ended_at IS NOT NULL)),
ADD CONSTRAINT member_absences_span CHECK ((ends_on >= starts_on) AND ((ends_on - starts_on) < 365));
ALTER TABLE member_profiles
ADD PRIMARY KEY (user_id),
ADD CONSTRAINT member_profiles_callsign_length CHECK ((callsign IS NULL) OR (char_length(callsign) BETWEEN 2 AND 24)),
ADD CONSTRAINT member_profiles_callsign_shape CHECK ((callsign IS NULL) OR (callsign ~ '^[A-Za-z0-9]([A-Za-z0-9 ._''-]*[A-Za-z0-9])?$')),
ADD CONSTRAINT member_profiles_craft_length CHECK ((craft IS NULL) OR ((char_length(btrim(craft)) >= 1) AND (char_length(craft) <= 120))),
ADD CONSTRAINT member_profiles_intro_length CHECK ((intro IS NULL) OR ((char_length(btrim(intro)) >= 1) AND (char_length(intro) <= 160))),
ADD CONSTRAINT member_profiles_languages_count CHECK ((languages IS NULL) OR ((cardinality(languages) BETWEEN 1 AND 8) AND (array_ndims(languages) = 1) AND (array_position(languages, NULL::text) IS NULL))),
ADD CONSTRAINT member_profiles_languages_items CHECK ((languages IS NULL) OR ((array_to_string(languages, chr(10)) ~ '^[^[:space:]]([^\n]{0,30}[^[:space:]])?(\n[^[:space:]]([^\n]{0,30}[^[:space:]])?)*$') AND (cardinality(string_to_array(array_to_string(languages, chr(10)), chr(10))) = cardinality(languages)))),
ADD CONSTRAINT member_profiles_week_days_range CHECK ((week_days IS NULL) OR (week_days BETWEEN 1 AND 16383)),
ADD CONSTRAINT member_profiles_week_days_states CHECK ((week_days IS NULL) OR (((week_days & (week_days >> 1)) & 5461) = 0)),
ADD CONSTRAINT member_profiles_week_note_length CHECK ((week_note IS NULL) OR ((char_length(btrim(week_note)) >= 1) AND (char_length(week_note) <= 40)));
ALTER TABLE member_record_events
ADD PRIMARY KEY (id),
ADD CHECK (actor_system IN ('discord_roles','hr_transfer','hr_hire')),
ADD CHECK (field IN ('callsign','intro','week_note','name','avatar','job_title','tenure_start','probation')),
ADD CONSTRAINT member_record_events_field_kind CHECK ((kind = 'profile') = (field IS NOT NULL)),
ADD CONSTRAINT member_record_events_from_label_length CHECK ((from_label IS NULL) OR (char_length(from_label) <= 120)),
ADD CHECK (kind IN ('rank','unit','position','profile','commendation','away','conduct_withdrawn','departure','rejoin','probation','clearance','certification')),
ADD CHECK ((reason IS NULL) OR (char_length(reason) BETWEEN 1 AND 500)),
ADD CHECK (seat IN ('primary','secondary')),
ADD CONSTRAINT member_record_events_seat_kind CHECK ((seat IS NULL) OR (kind = 'position')),
ADD CHECK (source IN ('admin','bulk','hr_transfer','hr_hire','discord_sync','profile_clear','self')),
ADD CONSTRAINT member_record_events_to_label_length CHECK ((to_label IS NULL) OR (char_length(to_label) <= 120));
ALTER TABLE member_suspensions
ADD PRIMARY KEY (id),
ADD CONSTRAINT member_suspensions_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT member_suspensions_lifted_check CHECK (((lifted_by IS NULL) OR (lifted_at IS NOT NULL)) AND ((lifted_reason IS NULL) OR (lifted_at IS NOT NULL)) AND ((lifted_reason IS NULL) OR (char_length(lifted_reason) <= 500))),
ADD CHECK (privilege IN ('kit','marketplace_listing','hull_loan')),
ADD CHECK (source IN ('hr_case','judgment')),
ADD CONSTRAINT member_suspensions_span_check CHECK ((ends_at >= (starts_at + '1 day'::interval)) AND (ends_at <= (starts_at + '90 days'::interval)));
ALTER TABLE mirrored_operation_participation
ADD PRIMARY KEY (mirror_op_id, user_id);
ALTER TABLE mirrored_operations
ADD PRIMARY KEY (id);
ALTER TABLE notification_digest_subscriptions
ADD PRIMARY KEY (organization_id, user_id),
ADD CONSTRAINT notification_digest_subscriptions_address_when_live CHECK ((state IN ('pending','active')) = (email_ciphertext IS NOT NULL)),
ADD CONSTRAINT notification_digest_subscriptions_ciphertext_shape CHECK ((email_ciphertext IS NULL) OR starts_with(email_ciphertext, 'enc:')),
ADD CONSTRAINT notification_digest_subscriptions_ciphertext_whole CHECK ((email_ciphertext IS NULL) OR (email_ciphertext ~ '^enc:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{22}==:([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$')),
ADD CHECK (confirm_sends BETWEEN 0 AND 5),
ADD CONSTRAINT notification_digest_subscriptions_hmac_shape CHECK ((email_hmac IS NULL) OR (length(email_hmac) > 0)),
ADD CONSTRAINT notification_digest_subscriptions_hmac_when_live CHECK ((state IN ('pending','active')) = (email_hmac IS NOT NULL)),
ADD CHECK (state IN ('pending','active','stopped')),
ADD CONSTRAINT notification_digest_subscriptions_stopped_pair CHECK ((state = 'stopped') = (stopped_reason IS NOT NULL)),
ADD CHECK ((stopped_reason IS NULL) OR (stopped_reason IN ('unsubscribed','bounced','complained','unreadable')));
ALTER TABLE notification_preferences
ADD PRIMARY KEY (organization_id, user_id),
ADD CONSTRAINT notification_preferences_dm_channel_shape CHECK ((discord_dm_channel_id IS NULL) OR (discord_dm_channel_id ~ '^[0-9]{17,20}$')),
ADD CONSTRAINT notification_preferences_quiet_window CHECK (((quiet_start IS NULL) AND (quiet_end IS NULL)) OR ((quiet_start IS NOT NULL) AND (quiet_end IS NOT NULL) AND (quiet_start BETWEEN 0 AND 1439) AND (quiet_end BETWEEN 0 AND 1439) AND (quiet_start <> quiet_end)));
ALTER TABLE notification_push_holds
ADD PRIMARY KEY (id);
ALTER TABLE notifications
ADD PRIMARY KEY (id),
ADD CONSTRAINT notifications_action_has_subject CHECK ((kind <> 'action') OR ((source IS NOT NULL) AND (source_id IS NOT NULL))),
ADD CHECK (category IN ('emergency','work','about_me','ops_duty','org_business','trade')),
ADD CHECK (kind IN ('fyi','action')),
ADD CONSTRAINT notifications_resolved_pair CHECK ((resolved_at IS NULL) = (resolved_by IS NULL)),
ADD CHECK ((voice IS NULL) OR (voice IN ('org','platform','build')));
ALTER TABLE office_grant_policy
ADD PRIMARY KEY (organization_id),
ADD CONSTRAINT office_grant_policy_released_alliance_sign CHECK (NOT (released && ARRAY['alliance:sign'])) NOT VALID,
ADD CONSTRAINT office_grant_policy_released_era CHECK (NOT (released && ARRAY['admin:data:era'])),
ADD CONSTRAINT office_grant_policy_released_grantable CHECK (NOT (released && ARRAY['admin:config:roles', 'admin:user:update_role', 'admin:user:manage_clearance', 'admin:user:ban', 'admin:config:features', 'admin:config:api', 'admin:config:discord', 'gov:admin', 'gov:manage', 'gov:electoral_officer', 'hr:admin', 'finance:admin', 'admin:access', 'request:dispatch', 'request:triage'])),
ADD CONSTRAINT office_grant_policy_released_marketplace CHECK (NOT (released && ARRAY['marketplace:sell_as_org'])) NOT VALID,
ADD CONSTRAINT office_grant_policy_released_max CHECK (cardinality(released) <= 64),
ADD CONSTRAINT office_grant_policy_released_people_ops CHECK (NOT (released && ARRAY['hr:case:break_glass', 'hr:case:override_recusal', 'personnel:record_departure'])) NOT VALID,
ADD CONSTRAINT office_grant_policy_released_purge_eam CHECK (NOT (released && ARRAY['admin:data:purge', 'admin:broadcast:eam', 'user:receive:eam'])) NOT VALID,
ADD CONSTRAINT office_grant_policy_released_shape CHECK ((cardinality(released) = 0) OR ((array_ndims(released) = 1) AND (array_to_string(released, ',', '*') ~ '^[a-z_]+(:[a-z_]+)+(,[a-z_]+(:[a-z_]+)+)*$') AND ((char_length(array_to_string(released, ',', '*')) - char_length(replace(array_to_string(released, ',', '*'), ',', ''))) = (cardinality(released) - 1)))),
ADD CONSTRAINT office_grant_policy_released_user_update CHECK (NOT (released && ARRAY['admin:user:update']));
ALTER TABLE operation_aar_entries
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_aar_entries_assignee_kind CHECK ((assignee_id IS NULL) OR (category = 'action_item')),
ADD CONSTRAINT operation_aar_entries_done_pair CHECK ((done_by IS NULL) OR (done_at IS NOT NULL));
ALTER TABLE operation_alerts
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_alerts_message_length CHECK (char_length(message) BETWEEN 1 AND 500) NOT VALID;
ALTER TABLE operation_allied_orgs
ADD PRIMARY KEY (id),
ADD UNIQUE (operation_id, organization_id);
ALTER TABLE operation_allied_participants
ADD PRIMARY KEY (operation_id, peer_id, remote_user_handle);
ALTER TABLE operation_award_nominations
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_award_nominations_decided_shape CHECK ((state = 'open') = (decided_at IS NULL)),
ADD CHECK (state IN ('open','issued','dropped')),
ADD CHECK (char_length(why) BETWEEN 1 AND 120);
ALTER TABLE operation_board_elements
ADD PRIMARY KEY (id);
ALTER TABLE operation_command_nodes
ADD PRIMARY KEY (id);
ALTER TABLE operation_comms_record
ADD PRIMARY KEY (source_line_id),
ADD CONSTRAINT operation_comms_record_from_net_name_shape CHECK ((from_net_name IS NULL) OR ((kind IN ('moved','asked')) AND ((char_length(btrim(from_net_name)) >= 1) AND (char_length(btrim(from_net_name)) <= 80)))),
ADD CHECK (kind IN ('net_opened','joined','left','moved','asked','invited','accepted','declined','undone','withdrawn','lapsed','all_stations','client_on','cut_off','hailed')),
ADD CHECK ((char_length(btrim(net_name)) >= 1) AND (char_length(btrim(net_name)) <= 80)),
ADD CHECK ((reached IS NULL) OR (reached >= 0)),
ADD CONSTRAINT operation_comms_record_words_shape CHECK ((words IS NULL) OR ((kind = 'all_stations') AND (char_length(words) BETWEEN 1 AND 140)));
ALTER TABLE operation_federated_orgs
ADD PRIMARY KEY (id),
ADD UNIQUE (operation_id, peer_id);
ALTER TABLE operation_grants
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_grants_one_per_scope UNIQUE (operation_id, user_id, scope),
ADD CHECK (scope = 'run');
ALTER TABLE operation_guest_certifications
ADD PRIMARY KEY (operation_id, ally_org_id, certification_id),
ADD CONSTRAINT operation_guest_certifications_ally_check CHECK (ally_org_id <> organization_id);
ALTER TABLE operation_intents
ADD PRIMARY KEY (operation_id, user_id),
ADD CHECK (intent IN ('maybe','cant'));
ALTER TABLE operation_limiting_markers
ADD PRIMARY KEY (operation_id, marker_id);
ALTER TABLE operation_locations
ADD PRIMARY KEY (operation_id, location_id);
ALTER TABLE operation_log_entries
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_log_entries_log_entry_length CHECK (char_length(log_entry) <= 2000) NOT VALID,
ADD CHECK ((section IS NULL) OR (section IN ('situation','mission','execution','admin','command'))) NOT VALID;
ALTER TABLE operation_logistics
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_logistics_quantity_fulfilled_nonneg CHECK (quantity_fulfilled >= 0);
ALTER TABLE operation_participants
ADD PRIMARY KEY (operation_id, user_id);
ALTER TABLE operation_phases
ADD PRIMARY KEY (id);
ALTER TABLE operation_reminders
ADD PRIMARY KEY (id);
ALTER TABLE operation_schedule_entries
ADD PRIMARY KEY (id);
ALTER TABLE operation_seat_events
ADD PRIMARY KEY (id),
ADD CHECK (kind IN ('claim','release'));
ALTER TABLE operation_series
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_series_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT operation_series_duration_check CHECK (duration_minutes > 0),
ADD CHECK (every_weeks = ANY (ARRAY[1, 2, 4])),
ADD CONSTRAINT operation_series_made_check CHECK (made BETWEEN 0 AND occurrences),
ADD CHECK (occurrences BETWEEN 2 AND 52),
ADD CONSTRAINT operation_series_payload_shape CHECK ((jsonb_typeof(payload) = 'object') AND (octet_length((payload)::text) <= 262144)),
ADD CHECK (rev >= 1),
ADD CHECK (char_length(time_zone) BETWEEN 1 AND 64),
ADD CHECK (weekday BETWEEN 0 AND 6);
ALTER TABLE operation_ship_slots
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_ship_slots_capacity_positive CHECK (capacity >= 1),
ADD CHECK ((live_status IS NULL) OR (live_status IN ('Holding','Engaged','Regrouping','Disengaging','RTB','Standby')));
ALTER TABLE operation_slot_assignments
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_slot_assignments_slot_user_uq UNIQUE (slot_id, user_id),
ADD CONSTRAINT operation_slot_assignments_status_chk CHECK (status IN ('applied','assigned'));
ALTER TABLE operation_tasks
ADD PRIMARY KEY (id);
ALTER TABLE operation_templates
ADD PRIMARY KEY (id),
ADD CONSTRAINT operation_templates_org_name_unique UNIQUE (organization_id, name);
ALTER TABLE operations
ADD PRIMARY KEY (id),
ADD CONSTRAINT operations_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT operations_closed_hulls_shape CHECK ((closed_hulls IS NULL) OR (jsonb_typeof(closed_hulls) = 'array')),
ADD CONSTRAINT operations_closed_spans_shape CHECK (jsonb_typeof(closed_spans) = 'array'),
ADD CONSTRAINT operations_payout_mode_v16 CHECK (payout_mode IN ('equal','weighted','role','custom')),
ADD CONSTRAINT operations_settled_by_needs_at_v16 CHECK ((settled_by IS NULL) OR (settled_at IS NOT NULL)),
ADD CONSTRAINT operations_settled_needs_ready_v16 CHECK ((settled_at IS NULL) OR (settle_ready_at IS NOT NULL)),
ADD CONSTRAINT operations_situation_length CHECK ((situation IS NULL) OR (char_length(situation) BETWEEN 1 AND 4000)),
ADD CONSTRAINT operations_split_basis_shape CHECK ((split_basis IS NULL) OR ((jsonb_typeof(split_basis) = 'object') AND ((split_basis -> 'v') = '1'::jsonb)));
ALTER TABLE org_alliances
ADD PRIMARY KEY (id),
ADD CONSTRAINT org_alliances_ally_asked_pair CHECK (((ally_asked_by IS NULL) = (ally_asked_at IS NULL)) AND ((ally_asked_by IS NULL) OR (ally_asked_by = org_a_id) OR (ally_asked_by = org_b_id))),
ADD CONSTRAINT org_alliances_closed_pair CHECK ((closed_reason IS NULL) = (closed_at IS NULL)),
ADD CHECK ((closed_reason IS NULL) OR (closed_reason IN ('declined','expired','withdrawn','ended','reclassified_out'))),
ADD CHECK ((decline_line IS NULL) OR (char_length(decline_line) BETWEEN 1 AND 200)),
ADD CONSTRAINT org_alliances_different CHECK (org_a_id <> org_b_id),
ADD CONSTRAINT org_alliances_ordered CHECK (org_a_id < org_b_id);
ALTER TABLE org_audit_log
ADD PRIMARY KEY (id),
ADD CHECK ((char_length(action) BETWEEN 3 AND 64) AND (action ~ '^[a-z_]+(\.[a-z_]+)+$')),
ADD CONSTRAINT org_audit_log_actor_check CHECK (((actor_kind = 'member') AND (actor_user_id IS NOT NULL) AND (actor_user_id > 0)) OR ((actor_kind IN ('account_owner','platform')) AND (actor_user_id IS NULL))),
ADD CHECK ((detail IS NULL) OR (char_length(detail) BETWEEN 1 AND 200)),
ADD CONSTRAINT org_audit_log_target_check CHECK (((target_kind IS NULL) AND (target_id IS NULL)) OR ((target_kind IS NOT NULL) AND (target_id IS NOT NULL) AND (target_kind IN ('member','unit','rank','permission_set','position','certification','commendation','specialisation','clearance','marker','service_type','link','api_key','ban','appeal','protocol')) AND (target_id ~ '^[A-Za-z0-9_-]{1,64}$')));
ALTER TABLE org_directory_profiles
ADD PRIMARY KEY (organization_id);
ALTER TABLE org_eras
ADD PRIMARY KEY (id),
ADD CONSTRAINT org_eras_org_number_key UNIQUE (organization_id, number),
ADD CONSTRAINT org_eras_name_shape CHECK ((char_length(name) BETWEEN 1 AND 60) AND (name = btrim(name)) AND (name !~ '[\u0001-\u001f\u007f-\u009f]')),
ADD CONSTRAINT org_eras_number_range CHECK (number BETWEEN 2 AND 100000),
ADD CONSTRAINT org_eras_reversed_shape CHECK (((reversed_by_id IS NULL) OR (reversed_at IS NOT NULL)) AND ((reversed_at IS NULL) OR (reversed_at >= started_at)));
ALTER TABLE org_event_answers
ADD PRIMARY KEY (event_id, user_id),
ADD CHECK (answer IN ('going','maybe','cant'));
ALTER TABLE org_events
ADD PRIMARY KEY (id),
ADD CONSTRAINT org_events_org_id_key UNIQUE (organization_id, id),
ADD CHECK (audience IN ('org','unit','allies')),
ADD CONSTRAINT org_events_cancel_pair CHECK ((cancelled_by IS NULL) OR (cancelled_at IS NOT NULL)),
ADD CHECK (kind IN ('event','patch_day')),
ADD CHECK ((offer_state IS NULL) OR (offer_state IN ('offered','declined','taken','superseded','withdrawn'))),
ADD CHECK ((patch_label IS NULL) OR (char_length(patch_label) BETWEEN 1 AND 40)),
ADD CONSTRAINT org_events_place_check CHECK ((place_label IS NULL) OR (char_length(place_label) BETWEEN 1 AND 120)),
ADD CONSTRAINT org_events_public_wide CHECK ((NOT on_public_page) OR (audience <> 'unit')),
ADD CONSTRAINT org_events_shape CHECK (((kind = 'event') AND (place_label IS NOT NULL) AND (patch_label IS NULL) AND (offer_state IS NULL) AND (era_id IS NULL)) OR ((kind = 'patch_day') AND (patch_label IS NOT NULL) AND (offer_state IS NOT NULL) AND (audience = 'org') AND (NOT on_public_page) AND (cancelled_at IS NULL) AND ((offer_state = 'taken') = (era_id IS NOT NULL)))),
ADD CHECK (char_length(title) BETWEEN 1 AND 120),
ADD CONSTRAINT org_events_unit_pair CHECK ((audience = 'unit') = (unit_id IS NOT NULL));
ALTER TABLE org_released_subscriptions
ADD PRIMARY KEY (organization_id, stripe_subscription_id),
ADD CONSTRAINT org_released_subscriptions_sub_check CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$');
ALTER TABLE org_secrets
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id, name);
ALTER TABLE org_setup_answers
ADD PRIMARY KEY (organization_id, release, decision_key),
ADD CONSTRAINT org_setup_answers_decision_key_shape CHECK (decision_key ~ '^[a-z][a-z0-9_.]{1,63}$'),
ADD CONSTRAINT org_setup_answers_release_shape CHECK (release ~ '^[0-9]{1,3}\.[0-9]{1,3}$');
ALTER TABLE org_transfer_requests
ADD PRIMARY KEY (id),
ADD CHECK (status IN ('pending_acceptance','accepted','completed','cancelled_initiator','declined_recipient','cancelled_recipient_deleted','expired','failed')),
ADD CONSTRAINT orgxfer_distinct_users CHECK (from_user_id <> to_user_id);
ALTER TABLE organization_ban_appeals
ADD PRIMARY KEY (id),
ADD CHECK (status IN ('pending','accepted','rejected'));
ALTER TABLE organization_bans
ADD PRIMARY KEY (id),
ADD CONSTRAINT organization_bans_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT organization_bans_subject_present CHECK ((discord_id IS NOT NULL) OR (user_id IS NOT NULL));
ALTER TABLE organizations
ADD PRIMARY KEY (id),
ADD UNIQUE (slug),
ADD CHECK ((billing_interval IS NULL) OR (billing_interval IN ('month','year')));
ALTER TABLE permissions
ADD PRIMARY KEY (id),
ADD UNIQUE (name);
ALTER TABLE personnel_positions
ADD PRIMARY KEY (id),
ADD CONSTRAINT personnel_positions_want_check CHECK (((want IS NULL) OR (want > 0)) AND (advertise IN ('none','internal','external','both')));
ALTER TABLE platform_admin_notes
ADD PRIMARY KEY (id),
ADD UNIQUE (target_type, target_id);
ALTER TABLE platform_announcements
ADD PRIMARY KEY (id),
ADD CHECK (audience IN ('portal','members','clients','all')),
ADD CONSTRAINT platform_announcements_billing_portal CHECK ((kind IS NULL) OR (kind <> 'billing') OR (audience = 'portal')),
ADD CHECK ((component IS NULL) OR (component IN ('discord','voice','push','catalogue','database','platform'))),
ADD CONSTRAINT platform_announcements_component_shape CHECK ((kind IS NULL) OR (((kind NOT IN ('incident','degraded','maintenance','resolved')) OR (component IS NOT NULL)) AND ((kind <> 'billing') OR (component IS NULL)))),
ADD CHECK ((kind IS NULL) OR (kind IN ('incident','maintenance','degraded','resolved','release','policy','billing'))),
ADD CONSTRAINT platform_announcements_kind_columns CHECK (((resolved_at IS NULL) OR (kind IN ('incident','degraded'))) AND ((resolves_id IS NULL) OR (kind = 'resolved')) AND ((policy_path IS NULL) OR (kind = 'policy'))),
ADD CONSTRAINT platform_announcements_maintenance_window CHECK ((kind IS NULL) OR (kind <> 'maintenance') OR ((starts_at IS NOT NULL) AND (ends_at IS NOT NULL) AND (ends_at > starts_at))),
ADD CHECK ((policy_path IS NULL) OR (policy_path IN ('/terms','/privacy','/disclaimers'))),
ADD CONSTRAINT platform_announcements_policy_shape CHECK ((kind IS NULL) OR (kind <> 'policy') OR ((starts_at IS NOT NULL) AND (policy_path IS NOT NULL))),
ADD CONSTRAINT platform_announcements_resolved_shape CHECK ((kind IS NULL) OR (kind <> 'resolved') OR ((starts_at IS NOT NULL) AND (ends_at IS NOT NULL) AND (expires_at IS NOT NULL))),
ADD CONSTRAINT platform_announcements_still_works_check CHECK ((kind IS NULL) OR ((still_works IS NOT NULL) AND ((char_length(btrim(still_works)) >= 1) AND (char_length(btrim(still_works)) <= 400)))),
ADD CONSTRAINT platform_announcements_title_length CHECK ((kind IS NULL) OR ((char_length(btrim(title)) >= 1) AND (char_length(btrim(title)) <= 140))),
ADD CONSTRAINT platform_announcements_until_resolved CHECK ((kind IS NULL) OR (kind NOT IN ('incident','degraded')) OR (expires_at IS NULL) OR (resolved_at IS NOT NULL));
ALTER TABLE platform_audit_log
ADD PRIMARY KEY (id);
ALTER TABLE platform_banned_discord_ids
ADD PRIMARY KEY (id),
ADD UNIQUE (discord_id);
ALTER TABLE platform_banned_subdomains
ADD PRIMARY KEY (id),
ADD UNIQUE (subdomain);
ALTER TABLE platform_locations
ADD PRIMARY KEY (id),
ADD CONSTRAINT uq_platform_locations_kind_external UNIQUE (kind, external_id),
ADD CHECK (kind IN ('star_system','orbit','planet','moon','space_station','city','outpost','poi'));
ALTER TABLE platform_metrics_snapshot
ADD PRIMARY KEY (id);
ALTER TABLE platform_news_posts
ADD PRIMARY KEY (id),
ADD CHECK ((category IS NULL) OR (category IN ('release','notice','platform'))),
ADD CHECK (status IN ('draft','published'));
ALTER TABLE platform_onlycitizens_feed
ADD PRIMARY KEY (id);
ALTER TABLE platform_roadmap_items
ADD PRIMARY KEY (id),
ADD CHECK (accent IN ('sky','amber','green','red','violet','slate')),
ADD CHECK (origin IN ('platform','asked')),
ADD CONSTRAINT platform_roadmap_items_points_is_array CHECK (jsonb_typeof(points) = 'array'),
ADD CHECK (publish_status IN ('draft','published')),
ADD CHECK (status IN ('investigating','planned','in_progress','shipped','on_hold','dropped'));
ALTER TABLE platform_settings
ADD PRIMARY KEY (key);
ALTER TABLE platform_ships
ADD PRIMARY KEY (id),
ADD UNIQUE (external_uuid),
ADD CONSTRAINT uq_platform_ships_external_api_id UNIQUE (external_api_id);
ALTER TABLE platform_users
ADD PRIMARY KEY (id);
ALTER TABLE position_requirements
ADD PRIMARY KEY (id),
ADD CHECK (kind IN ('certification','specialisation','tenure_days')),
ADD CONSTRAINT position_requirements_kind_shape CHECK (((kind = 'certification') = (certification_id IS NOT NULL)) AND ((kind = 'specialisation') = (specialisation_id IS NOT NULL)) AND ((kind = 'tenure_days') = (tenure_days IS NOT NULL))),
ADD CONSTRAINT position_requirements_tenure_days_range CHECK ((tenure_days IS NULL) OR (tenure_days BETWEEN 1 AND 3650));
ALTER TABLE pricing_tiers
ADD PRIMARY KEY (id),
ADD UNIQUE (tier_name);
ALTER TABLE processed_stripe_events
ADD PRIMARY KEY (event_id);
ALTER TABLE push_subscriptions
ADD PRIMARY KEY (id),
ADD UNIQUE (endpoint);
ALTER TABLE qm_unit_ask_lines
ADD PRIMARY KEY (id),
ADD CONSTRAINT qm_unit_ask_lines_ask_inventory_key UNIQUE (ask_id, inventory_id),
ADD CONSTRAINT qm_unit_ask_lines_quantity_check CHECK (quantity_each BETWEEN 1 AND 1000);
ALTER TABLE qm_unit_asks
ADD PRIMARY KEY (id),
ADD CONSTRAINT qm_unit_asks_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT qm_unit_asks_decided_shape CHECK ((status = 'requested') = (decided_at IS NULL)),
ADD CONSTRAINT qm_unit_asks_decline_reason_length CHECK ((decline_reason IS NULL) OR ((char_length(decline_reason) BETWEEN 1 AND 300) AND (btrim(decline_reason) <> ''))),
ADD CONSTRAINT qm_unit_asks_decline_shape CHECK ((status = 'declined') = (decline_reason IS NOT NULL)),
ADD CHECK ((char_length(reason) BETWEEN 1 AND 140) AND (btrim(reason) <> '')),
ADD CHECK (status IN ('requested','issued','declined','withdrawn','wiped'));
ALTER TABLE quartermaster_catalog
ADD PRIMARY KEY (id),
ADD CONSTRAINT uq_qm_catalog_external_id_constraint UNIQUE (external_id),
ADD CONSTRAINT uq_qm_catalog_external_uuid_constraint UNIQUE (external_uuid),
ADD CONSTRAINT qm_catalog_platform_null_org CHECK (((source = 'platform') AND (organization_id IS NULL)) OR ((source = 'custom') AND (organization_id IS NOT NULL))),
ADD CHECK (category IN ('weapon','armor','component','consumable','misc')),
ADD CHECK (source IN ('platform','custom'));
ALTER TABLE quartermaster_inventory
ADD PRIMARY KEY (id),
ADD CONSTRAINT quartermaster_inventory_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT qm_inventory_has_name CHECK ((catalog_id IS NOT NULL) OR ((custom_name IS NOT NULL) AND (custom_name <> ''))),
ADD CHECK (condition IN ('pristine','used','damaged','broken'));
ALTER TABLE quartermaster_inventory_movements
ADD PRIMARY KEY (id),
ADD CHECK (delta <> 0),
ADD CONSTRAINT quartermaster_inventory_movements_era_shape CHECK ((reason IN ('era_wipe','era_restore')) = (era_id IS NOT NULL)),
ADD CONSTRAINT quartermaster_inventory_movements_reason_v16 CHECK (reason IN ('initial','issue','return','adjust','loss','destruction','era_wipe','era_restore','sale','sale_reversal','supply','transfer'));
ALTER TABLE quartermaster_issuances
ADD PRIMARY KEY (id),
ADD CONSTRAINT quartermaster_issuances_chase_shape CHECK ((chase_count >= 0) AND ((chase_count = 0) = (last_chased_at IS NULL))),
ADD CONSTRAINT quartermaster_issuances_decline_reason_length CHECK ((decline_reason IS NULL) OR ((char_length(decline_reason) BETWEEN 1 AND 300) AND (btrim(decline_reason) <> ''))),
ADD CONSTRAINT quartermaster_issuances_decline_shape CHECK (((status = 'declined') = (declined_at IS NOT NULL)) AND ((status = 'declined') = (decline_reason IS NOT NULL))),
ADD CONSTRAINT quartermaster_issuances_notes_length CHECK ((notes IS NULL) OR (char_length(notes) <= 500) OR ((status IN ('returned','written_off')) AND (char_length(notes) <= 1013))),
ADD CHECK (outcome IN ('returned_on_time','returned_late','returned_damaged','lost','destroyed_in_action')),
ADD CHECK (quantity > 0),
ADD CONSTRAINT quartermaster_issuances_status_v16 CHECK (status IN ('requested','active','returned','written_off','declined','wiped')),
ADD CONSTRAINT quartermaster_issuances_wiped_shape CHECK ((status = 'wiped') = (wiped_era_id IS NOT NULL));
ALTER TABLE quartermaster_levels
ADD PRIMARY KEY (id),
ADD CONSTRAINT quartermaster_levels_custom_name_shape CHECK ((custom_name IS NULL) OR ((char_length(custom_name) BETWEEN 1 AND 200) AND (custom_name = btrim(custom_name)))),
ADD CONSTRAINT quartermaster_levels_item_shape CHECK ((catalog_id IS NULL) <> (custom_name IS NULL)),
ADD CONSTRAINT quartermaster_levels_min_level_range CHECK (min_level BETWEEN 1 AND 1000000);
ALTER TABLE quartermaster_locations
ADD PRIMARY KEY (id),
ADD CONSTRAINT quartermaster_locations_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT quartermaster_locations_archived_by_needs_at CHECK ((archived_by_id IS NULL) OR (archived_at IS NOT NULL)),
ADD CHECK (type IN ('hangar','ship','station','custom')),
ADD CONSTRAINT quartermaster_locations_user_ship_shape CHECK ((user_ship_id IS NULL) OR (type = 'ship'));
ALTER TABLE quartermaster_platform_categories
ADD PRIMARY KEY (id),
ADD UNIQUE (uex_category_id);
ALTER TABLE radio_channels
ADD PRIMARY KEY (organization_id, id);
ALTER TABLE rank_mappings
ADD PRIMARY KEY (organization_id, discord_role_id);
ALTER TABLE ranks
ADD PRIMARY KEY (id),
ADD CONSTRAINT ranks_org_id_key UNIQUE (organization_id, id),
ADD UNIQUE (organization_id, name),
ADD CONSTRAINT ranks_abbreviation_shape CHECK ((abbreviation IS NULL) OR ((char_length(abbreviation) BETWEEN 1 AND 8) AND (abbreviation = btrim(abbreviation)) AND (abbreviation !~ '[\u0001-\u001f\u007f-\u009f]')));
ALTER TABLE release_notices
ADD PRIMARY KEY (id),
ADD CONSTRAINT release_notices_action_id_shape CHECK ((action_id IS NULL) OR (action_id ~ '^[A-Za-z0-9:_.-]{1,128}$')),
ADD CONSTRAINT release_notices_action_needs_audience CHECK ((action_source IS NULL) OR (audience_permission IS NOT NULL)),
ADD CONSTRAINT release_notices_action_pair CHECK ((action_source IS NULL) = (action_id IS NULL)),
ADD CONSTRAINT release_notices_action_source_shape CHECK ((action_source IS NULL) OR (action_source ~ '^[a-z][a-z0-9_]{0,39}$')),
ADD CONSTRAINT release_notices_audience_shape CHECK ((audience_permission IS NULL) OR ((char_length(audience_permission) <= 64) AND (audience_permission ~ '^[a-z_]+(:[a-z_]+)+$'))),
ADD CONSTRAINT release_notices_body_shape CHECK ((char_length(body) BETWEEN 1 AND 600) AND (btrim(body, E' \t\r\n') <> '')),
ADD CONSTRAINT release_notices_key_shape CHECK (key ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
ADD CONSTRAINT release_notices_link_label_needs_link CHECK ((link_label IS NULL) OR (link IS NOT NULL)),
ADD CONSTRAINT release_notices_link_label_shape CHECK ((link_label IS NULL) OR ((char_length(link_label) BETWEEN 1 AND 40) AND (btrim(link_label, E' \t\r\n') <> ''))),
ADD CONSTRAINT release_notices_link_shape CHECK ((link IS NULL) OR ((char_length(link) <= 200) AND ((link ~ '^[a-z][a-z0-9-]{0,40}$') OR (link ~ '^\?(?:[a-z][a-z0-9_-]{0,40}=[A-Za-z0-9-]{1,64})(?:&[a-z][a-z0-9_-]{0,40}=[A-Za-z0-9-]{1,64}){0,3}$')))),
ADD CONSTRAINT release_notices_module_shape CHECK (module ~ '^[a-z][a-z0-9_]{0,31}$'),
ADD CONSTRAINT release_notices_priority_range CHECK (priority BETWEEN 0 AND 100),
ADD CONSTRAINT release_notices_title_shape CHECK ((char_length(title) BETWEEN 1 AND 120) AND (btrim(title, E' \t\r\n') <> '')),
ADD CONSTRAINT release_notices_version_shape CHECK (version ~ '^[0-9]{1,3}\.[0-9]{1,3}$');
ALTER TABLE reputation_history
ADD PRIMARY KEY (id);
ALTER TABLE request_responders
ADD PRIMARY KEY (request_id, user_id),
ADD CONSTRAINT request_responders_crew_callsign_length CHECK ((crew_callsign IS NULL) OR (char_length(crew_callsign) <= 24));
ALTER TABLE role_permissions
ADD PRIMARY KEY (role_id, permission_id);
ALTER TABLE roles
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id, name);
ALTER TABLE sanction_actions
ADD PRIMARY KEY (id),
ADD CONSTRAINT sanction_actions_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT sanction_actions_answered_check CHECK (((answered_by IS NULL) OR (answered_at IS NOT NULL)) AND ((answered_reason IS NULL) OR (answered_at IS NOT NULL)) AND ((answered_reason IS NULL) OR (char_length(answered_reason) <= 500))),
ADD CHECK (item_key ~ '^[a-z0-9][a-z0-9_:.-]{0,63}$'),
ADD CHECK (kind IN ('conduct','fine','suspension','seat_removal','order_revoke','election_void','org_removal','rank_demotion','unit_transfer','reseat','ban_review','rank_restore','fine_refund')),
ADD CHECK (mode IN ('does','owes')),
ADD CONSTRAINT sanction_actions_org_removal_owed CHECK ((kind <> 'org_removal') OR (mode = 'owes')),
ADD CHECK (jsonb_typeof(params) = 'object'),
ADD CONSTRAINT sanction_actions_source_check CHECK (((source = 'hr_case') AND (hr_case_id IS NOT NULL) AND (judgment_id IS NULL)) OR ((source = 'judgment') AND (judgment_id IS NOT NULL) AND (hr_case_id IS NULL))),
ADD CHECK (state IN ('planned','due','done','failed','owed','accepted','refused','withdrawn','undone'));
ALTER TABLE security_clearances
ADD PRIMARY KEY (id),
ADD UNIQUE (organization_id, level),
ADD UNIQUE (organization_id, name);
ALTER TABLE security_events
ADD PRIMARY KEY (id);
ALTER TABLE security_limiting_markers
ADD PRIMARY KEY (id),
ADD CONSTRAINT security_limiting_markers_org_id_key UNIQUE (organization_id, id);
ALTER TABLE service_requests
ADD PRIMARY KEY (id),
ADD CONSTRAINT service_requests_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((door IS NULL) OR (door IN ('public_page','directory','client_home','logged_by_member'))),
ADD CONSTRAINT service_requests_party_handles_bound CHECK ((secondary_client_handles IS NULL) OR (cardinality(secondary_client_handles) <= 10)),
ADD CONSTRAINT service_requests_party_info_length CHECK ((party_info IS NULL) OR (char_length(party_info) <= 500)),
ADD CHECK ((queued_reason IS NULL) OR (queued_reason IN ('no_units','duty_off'))),
ADD CONSTRAINT service_requests_stood_down_reason_len CHECK ((stood_down_reason IS NULL) OR (char_length(stood_down_reason) <= 500));
ALTER TABLE service_types
ADD PRIMARY KEY (id),
ADD CONSTRAINT service_types_org_name_key UNIQUE (organization_id, name);
ALTER TABLE settings
ADD PRIMARY KEY (organization_id, key);
ALTER TABLE specialization_tags
ADD PRIMARY KEY (id),
ADD CONSTRAINT specialization_tags_org_id_key UNIQUE (organization_id, id),
ADD UNIQUE (organization_id, name);
ALTER TABLE status_history
ADD PRIMARY KEY (id);
ALTER TABLE support_report_events
ADD PRIMARY KEY (id),
ADD CHECK (act IN ('filed','witnessed','moved','merged','answered','escalated','endorsed','declined','valve_offered','went_direct','asked','replied','decided','published','shipped','frame_deleted','by_email')),
ADD CHECK (actor IN ('member','platform','system')),
ADD CHECK ((words IS NULL) OR (char_length(words) <= 2000));
ALTER TABLE support_reports
ADD PRIMARY KEY (id),
ADD UNIQUE (frame_path),
ADD CONSTRAINT support_reports_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((answer IS NULL) OR (char_length(answer) <= 2000)),
ADD CHECK (cardinality(billing_invoices) <= 12),
ADD CHECK (billing_kind IN ('charge','plan','refund','access','data','closing')),
ADD CHECK ((checklist IS NULL) OR ((jsonb_typeof(checklist) = 'object') AND (octet_length((checklist)::text) <= 2048))),
ADD CHECK ((envelope IS NULL) OR ((jsonb_typeof(envelope) = 'object') AND (octet_length((envelope)::text) <= 8192))),
ADD CHECK ((fingerprint IS NULL) OR (char_length(fingerprint) BETWEEN 1 AND 128)),
ADD CHECK ((frame_bytes IS NULL) OR (frame_bytes BETWEEN 1 AND 409600)),
ADD CONSTRAINT support_reports_frame_path_check CHECK ((frame_path IS NULL) OR (frame_path ~~ (('org/' || (organization_id)::text) || '/support/%'))),
ADD CONSTRAINT support_reports_frame_reach_shape CHECK ((frame_reach IS NULL) OR COALESCE(((jsonb_typeof(frame_reach) = 'object') AND (jsonb_typeof((frame_reach -> 'permissions')) = 'array') AND (jsonb_typeof((frame_reach -> 'clearance')) = 'number') AND (jsonb_typeof((frame_reach -> 'markers')) = 'array')), false)),
ADD CHECK (kind IN ('bug','ask','billing')),
ADD CONSTRAINT support_reports_kind_shape CHECK (((kind = 'billing') AND (portal_user_id IS NOT NULL) AND (reporter_id IS NULL) AND (billing_kind IS NOT NULL) AND (lane IS NULL) AND (thread_id IS NULL) AND (merged_into IS NULL)) OR ((kind IN ('bug','ask')) AND (portal_user_id IS NULL) AND (billing_kind IS NULL) AND (lane IS NOT NULL) AND (cardinality(billing_invoices) = 0) AND (checklist IS NULL))),
ADD CHECK (lane IN ('ours','app','ask')),
ADD CONSTRAINT support_reports_not_merged_into_self CHECK ((merged_into IS NULL) OR (merged_into <> id)),
ADD CHECK (origin IN ('org','valve','help')),
ADD CHECK ((question IS NULL) OR (char_length(question) <= 1000)),
ADD CHECK ((screen IS NULL) OR (char_length(screen) BETWEEN 1 AND 60)),
ADD CHECK (state IN ('with_org','with_platform','answered','reproduced','fixed','not_a_bug','cant_reproduce','considering','on_roadmap','shipped','not_planned','declined','by_email','closed')),
ADD CONSTRAINT support_reports_state_words_check CHECK (((state_words IS NULL) OR (char_length(state_words) <= 1000)) AND ((state NOT IN ('answered','not_a_bug','not_planned','declined','by_email')) OR (btrim(COALESCE(state_words, '')) <> ''))),
ADD CONSTRAINT support_reports_what_instead_check CHECK ((what_instead IS NULL) OR ((kind = 'ask') AND (char_length(what_instead) <= 1000))),
ADD CHECK (witness_count >= 1),
ADD CHECK ((btrim(words) <> '') AND (char_length(words) <= 2000));
ALTER TABLE support_threads
ADD PRIMARY KEY (id),
ADD UNIQUE (roadmap_item_id),
ADD CONSTRAINT support_threads_counts_check CHECK ((org_count >= 0) AND (voice_orgs >= 0) AND (voice_members >= voice_orgs)),
ADD CHECK ((fingerprint IS NULL) OR (char_length(fingerprint) BETWEEN 1 AND 128)),
ADD CHECK ((fixed_in_build IS NULL) OR (char_length(fixed_in_build) BETWEEN 1 AND 64)),
ADD CHECK ((help_answer_id IS NULL) OR (char_length(help_answer_id) BETWEEN 1 AND 40)),
ADD CHECK (kind IN ('fault','ask')),
ADD CHECK ((release_line IS NULL) OR (char_length(release_line) BETWEEN 1 AND 120)),
ADD CHECK (size IN ('S','M','L','XL')),
ADD CHECK (state IN ('with_platform','answered','reproduced','fixed','not_a_bug','cant_reproduce','considering','on_roadmap','shipped','not_planned','declined','closed')),
ADD CHECK ((title IS NULL) OR ((btrim(title) <> '') AND (char_length(title) <= 140)));
ALTER TABLE support_voices
ADD PRIMARY KEY (thread_id, organization_id, user_id),
ADD CHECK (month = (date_trunc('month', (month)::timestamp without time zone))::date);
ALTER TABLE sweep_actions
ADD PRIMARY KEY (id),
ADD CONSTRAINT sweep_actions_count_positive CHECK (count >= 1),
ADD CONSTRAINT sweep_actions_duty_counts_only CHECK ((record_id IS NULL) OR ((job !~ '^duty') AND ((subject IS NULL) OR (subject !~ '^duty')))),
ADD CONSTRAINT sweep_actions_job_shape CHECK (job ~ '^[a-z][a-z0-9_]{0,39}$'),
ADD CONSTRAINT sweep_actions_outcome_known CHECK (outcome IN ('advanced','counted','voided','runoff','concluded','flagged','told','told_nobody','expired','warned','lapsed','vacated','pruned','failed','deferred')),
ADD CONSTRAINT sweep_actions_record_id_shape CHECK ((record_id IS NULL) OR (record_id ~ '^[A-Za-z0-9:_.-]{1,128}$')),
ADD CONSTRAINT sweep_actions_subject_shape CHECK ((subject IS NULL) OR (subject ~ '^[a-z][a-z0-9_]{0,39}$'));
ALTER TABLE synced_discord_roles
ADD PRIMARY KEY (organization_id, id);
ALTER TABLE treasury_accounts
ADD PRIMARY KEY (id),
ADD CONSTRAINT treasury_accounts_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT treasury_accounts_balance_safe CHECK (balance_cached BETWEEN '-9007199254740991'::bigint AND '9007199254740991'::bigint),
ADD CONSTRAINT treasury_accounts_drift_shape CHECK (((drift_seen_at IS NULL) AND (drift_cached IS NULL) AND (drift_computed IS NULL)) OR ((drift_seen_at IS NOT NULL) AND (drift_cached IS NOT NULL) AND (drift_computed IS NOT NULL) AND (drift_cached <> drift_computed))),
ADD CHECK ((game_handle IS NULL) OR (game_handle ~ '^[A-Za-z0-9_-]{1,60}$')),
ADD CHECK (type IN ('general','reserve','project','ops'));
ALTER TABLE treasury_ledger_entries
ADD PRIMARY KEY (id),
ADD CONSTRAINT treasury_ledger_entries_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT treasury_ledger_adjustment_v16 CHECK ((entry_type <> 'adjustment') OR (category IS NULL) OR (category = 'correction')),
ADD CONSTRAINT treasury_ledger_amount_nonzero CHECK (amount <> 0),
ADD CONSTRAINT treasury_ledger_cat_sign_v16 CHECK ((category IS NULL) OR (category NOT IN ('op_earnings','cargo_sale','contract','dues_gifts','fine','payout','repairs','insurance','kit_supply')) OR ((category IN ('op_earnings','cargo_sale','contract','dues_gifts','fine')) AND (amount > 0)) OR ((category IN ('payout','repairs','insurance','kit_supply')) AND (amount < 0))),
ADD CONSTRAINT treasury_ledger_category_v16 CHECK ((category IS NULL) OR (category IN ('op_earnings','cargo_sale','contract','dues_gifts','fine','payout','repairs','insurance','kit_supply','correction'))),
ADD CHECK (entry_type IN ('deposit','withdrawal','transfer','payout','adjustment')),
ADD CONSTRAINT treasury_ledger_receivable_v16 CHECK ((status NOT IN ('receivable','collected')) OR ((entry_type = 'deposit') AND (amount > 0) AND (source IS NOT NULL))),
ADD CONSTRAINT treasury_ledger_sign_matches_type CHECK (((entry_type = 'deposit') AND (amount > 0)) OR ((entry_type = 'withdrawal') AND (amount < 0)) OR (entry_type IN ('transfer','payout','adjustment'))),
ADD CONSTRAINT treasury_ledger_source_pair_v16 CHECK (((source IS NULL) = (source_id IS NULL)) AND ((source_id IS NULL) OR (source_id ~ '^[A-Za-z0-9:_.-]{1,128}$'))),
ADD CONSTRAINT treasury_ledger_source_v16 CHECK ((source IS NULL) OR (source IN ('operation','fleet','logistics','blueprint','request','marketplace','government','hr_case'))),
ADD CONSTRAINT treasury_ledger_status_v16 CHECK (status IN ('pending','confirmed','rejected','reversed','receivable','collected')),
ADD CONSTRAINT treasury_ledger_transfer_v16 CHECK ((entry_type <> 'transfer') OR (category IS NULL));
ALTER TABLE treasury_statements
ADD PRIMARY KEY (id),
ADD CONSTRAINT treasury_statements_correction_once UNIQUE (correction_entry_id),
ADD CONSTRAINT treasury_statements_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT treasury_statements_request_once UNIQUE (organization_id, request_id),
ADD CONSTRAINT treasury_statements_accounts_shape CHECK (jsonb_typeof(accounts) = 'array'),
ADD CONSTRAINT treasury_statements_agreed_shape CHECK ((difference <> 0) OR ((reason IS NULL) AND (correction_account_id IS NULL) AND (correction_entry_id IS NULL) AND (closed_at IS NULL))),
ADD CHECK ((close_note IS NULL) OR (char_length(close_note) BETWEEN 1 AND 500)),
ADD CONSTRAINT treasury_statements_close_pair CHECK ((closed_at IS NULL) = (close_note IS NULL)),
ADD CONSTRAINT treasury_statements_corrected_shape CHECK ((difference = 0) OR ((reason IS NOT NULL) AND (correction_account_id IS NOT NULL) AND (correction_entry_id IS NOT NULL))),
ADD CONSTRAINT treasury_statements_difference_check CHECK (difference = (typed_total - ledger_total)),
ADD CHECK (entry_count >= 0),
ADD CONSTRAINT treasury_statements_handle_shape CHECK (game_handle ~ '^[A-Za-z0-9_-]{1,60}$'),
ADD CHECK ((reason IS NULL) OR (reason IN ('unrecorded_spend','deposit_never_arrived','game_reset','unknown'))),
ADD CONSTRAINT treasury_statements_typed_check CHECK (typed_total >= 0);
ALTER TABLE trusted_intel_feeds
ADD PRIMARY KEY (id),
ADD CONSTRAINT trusted_intel_feeds_org_id_key UNIQUE (organization_id, id),
ADD CHECK ((last_pull_outcome IS NULL) OR (last_pull_outcome IN ('ok','failed','refused')));
ALTER TABLE unit_posts
ADD PRIMARY KEY (id);
ALTER TABLE units
ADD PRIMARY KEY (id),
ADD CONSTRAINT units_org_id_key UNIQUE (organization_id, id),
ADD UNIQUE (organization_id, name);
ALTER TABLE user_certifications
ADD PRIMARY KEY (user_id, certification_id),
ADD CONSTRAINT user_certifications_reviewed_check CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL));
ALTER TABLE user_commendations
ADD PRIMARY KEY (id);
ALTER TABLE user_hr_position_history
ADD PRIMARY KEY (id),
ADD CHECK ((reason IS NULL) OR (char_length(reason) <= 500));
ALTER TABLE user_limiting_markers
ADD PRIMARY KEY (user_id, marker_id);
ALTER TABLE user_presence
ADD PRIMARY KEY (user_id);
ALTER TABLE user_ships
ADD PRIMARY KEY (id),
ADD CONSTRAINT user_ships_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT user_ships_archive_pair CHECK ((archived_at IS NULL) = (archive_reason IS NULL)),
ADD CHECK ((archive_reason IS NULL) OR (archive_reason IN ('sold','destroyed'))),
ADD CONSTRAINT user_ships_archived_by_only_when_archived CHECK ((archived_by IS NULL) OR (archived_at IS NOT NULL)),
ADD CHECK (claim_level IN ('private','visible','pledged','loanable')),
ADD CHECK ((condition IS NULL) OR (condition IN ('flyable','needs_work','in_repair','destroyed'))),
ADD CONSTRAINT user_ships_cover_shape CHECK (NOT (cover_lti AND (cover_until IS NOT NULL))),
ADD CONSTRAINT user_ships_cover_told_range CHECK (cover_told BETWEEN 0 AND 2),
ADD CONSTRAINT user_ships_insurance_shape CHECK (((insurance_due_at IS NULL) OR (insurance_opened_at IS NOT NULL)) AND ((insurance_opened_at IS NULL) OR COALESCE((condition = 'destroyed'), false))),
ADD CONSTRAINT user_ships_org_owned_loanable CHECK ((NOT org_owned) OR (claim_level = 'loanable'));
ALTER TABLE user_specializations
ADD PRIMARY KEY (user_id, specialization_id);
ALTER TABLE users
ADD PRIMARY KEY (id),
ADD CONSTRAINT users_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT users_avatar_url_discord_cdn CHECK ((avatar_url IS NULL) OR (avatar_url ~ '^https://cdn\.discordapp\.com/')),
ADD CONSTRAINT users_departure_check CHECK (((departed_by_id IS NULL) OR (departed_at IS NOT NULL)) AND ((departed_reason IS NULL) OR ((departed_at IS NOT NULL) AND (char_length(departed_reason) <= 500)))),
ADD CHECK ((former_member_no IS NULL) OR (former_member_no > 0)),
ADD CONSTRAINT users_home_layout_shape CHECK ((home_layout IS NULL) OR ((jsonb_typeof(home_layout) = 'object') AND (pg_column_size(home_layout) <= 4096))),
ADD CONSTRAINT users_release_seen_version_shape CHECK ((release_seen_version IS NULL) OR (release_seen_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'));
ALTER TABLE warehouse_catalog
ADD PRIMARY KEY (id),
ADD CHECK (category IN ('ore','refined','fuel','rmc','munition','consumable','misc')),
ADD CONSTRAINT warehouse_catalog_price_range CHECK ((price_per_unit_uec IS NULL) OR (price_per_unit_uec BETWEEN 0 AND '1000000000000'::bigint)),
ADD CONSTRAINT warehouse_catalog_price_shape CHECK ((price_per_unit_uec IS NULL) = (price_set_at IS NULL));
ALTER TABLE warehouse_movements
ADD PRIMARY KEY (id),
ADD CHECK (delta <> 0),
ADD CONSTRAINT warehouse_movements_era_shape CHECK ((reason IN ('era_wipe','era_restore')) = (era_id IS NOT NULL)),
ADD CONSTRAINT warehouse_movements_reason_v16 CHECK (reason IN ('initial','adjust','restock','withdraw_sale','withdraw_craft','withdraw_transport','withdraw_other','transfer_in','transfer_out','loss','destruction','era_wipe','era_restore','supply'));
ALTER TABLE warehouse_platform_categories
ADD PRIMARY KEY (id),
ADD UNIQUE (slug);
ALTER TABLE warehouse_platform_commodities
ADD PRIMARY KEY (id),
ADD UNIQUE (external_id),
ADD UNIQUE (slug);
ALTER TABLE warehouse_requests
ADD PRIMARY KEY (id),
ADD CONSTRAINT warehouse_requests_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT warehouse_requests_approved_quantity_range CHECK ((approved_quantity IS NULL) OR (approved_quantity BETWEEN 1 AND requested_quantity)),
ADD CHECK (reason_category IN ('sale','craft','transport','other')),
ADD CONSTRAINT warehouse_requests_reason_notes_length CHECK ((reason_notes IS NULL) OR (char_length(reason_notes) <= 300)),
ADD CHECK (requested_quantity > 0),
ADD CONSTRAINT warehouse_requests_requester_check CHECK (((requested_by_user_id IS NULL) <> (requester_org_id IS NULL)) AND ((requester_org_id IS NULL) OR (requester_org_id <> organization_id)) AND ((alliance_term_id IS NULL) OR (requester_org_id IS NOT NULL))),
ADD CONSTRAINT warehouse_requests_requester_label_check CHECK ((requester_label IS NULL) OR ((requester_org_id IS NOT NULL) AND (char_length(requester_label) BETWEEN 1 AND 80))),
ADD CHECK (status IN ('pending','approved','denied','fulfilled','cancelled'));
ALTER TABLE warehouse_stock
ADD PRIMARY KEY (id),
ADD CONSTRAINT warehouse_stock_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT warehouse_stock_min_level_range CHECK ((min_level IS NULL) OR (min_level BETWEEN 1 AND 100000000)),
ADD CONSTRAINT warehouse_stock_min_level_shape CHECK (((min_level IS NULL) = (min_level_set_at IS NULL)) AND ((min_level_set_by_id IS NULL) OR (min_level IS NOT NULL)));
ALTER TABLE warrant_limiting_markers
ADD PRIMARY KEY (warrant_id, marker_id);
ALTER TABLE warrant_notes
ADD PRIMARY KEY (id);
ALTER TABLE warrants
ADD PRIMARY KEY (id),
ADD CONSTRAINT warrants_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT warrants_classification_level CHECK (classification_level >= 0),
ADD CONSTRAINT warrants_closed_shape CHECK (((closed_reason IS NULL) OR ((closed_at IS NOT NULL) AND ((char_length(btrim(closed_reason)) >= 1) AND (char_length(btrim(closed_reason)) <= 500)))) AND ((closed_by IS NULL) OR (closed_at IS NOT NULL))),
ADD CONSTRAINT warrants_instruction CHECK ((instruction IS NULL) OR ((char_length(btrim(instruction)) >= 1) AND (char_length(btrim(instruction)) <= 500))),
ADD CONSTRAINT warrants_severity CHECK ((severity IS NULL) OR (severity IN ('extreme','high','caution','notice'))),
ADD CONSTRAINT warrants_source_label CHECK ((source_label IS NULL) OR (char_length(source_label) <= 200));
ALTER TABLE wiki_page_contributors
ADD PRIMARY KEY (page_id, user_id),
ADD CONSTRAINT wiki_page_contributors_span_check CHECK (last_at >= first_at);
ALTER TABLE wiki_page_drafts
ADD PRIMARY KEY (id),
ADD CONSTRAINT wiki_page_drafts_base_check CHECK ((page_id IS NOT NULL) OR (base_updated_at IS NULL)),
ADD CHECK (octet_length((content)::text) <= 524288),
ADD CHECK (template IN ('plain','doctrine','lore','reference','onboarding')),
ADD CHECK ((title IS NULL) OR (char_length(title) <= 200));
ALTER TABLE wiki_page_edit_claims
ADD PRIMARY KEY (page_id, user_id);
ALTER TABLE wiki_page_limiting_markers
ADD PRIMARY KEY (page_id, marker_id);
ALTER TABLE wiki_page_links
ADD PRIMARY KEY (id),
ADD CONSTRAINT wiki_page_links_nid_key UNIQUE (organization_id, from_kind, from_id, nid),
ADD CONSTRAINT wiki_page_links_from_id_check CHECK ((char_length(from_id) BETWEEN 1 AND 128) AND ((from_kind <> 'page') OR (from_id = (from_page_id)::text))),
ADD CHECK (from_kind IN ('page','lesson','op_order','debrief','staff_note','comms_message')),
ADD CONSTRAINT wiki_page_links_from_page_pair CHECK ((from_kind = 'page') = (from_page_id IS NOT NULL)),
ADD CHECK ((label IS NULL) OR (char_length(label) BETWEEN 1 AND 200)),
ADD CHECK (nid ~ '^[A-Za-z0-9_-]{6,32}$'),
ADD CONSTRAINT wiki_page_links_red_check CHECK ((label IS NULL) OR ((to_kind = 'page') AND (to_id IS NULL))),
ADD CONSTRAINT wiki_page_links_removed_check CHECK ((NOT removed) OR ((label IS NULL) AND (to_id IS NULL))),
ADD CONSTRAINT wiki_page_links_required_check CHECK ((NOT required) OR (from_kind = 'lesson')),
ADD CONSTRAINT wiki_page_links_target_check CHECK ((to_id IS NOT NULL) OR (label IS NOT NULL) OR removed),
ADD CONSTRAINT wiki_page_links_to_id_check CHECK ((to_id IS NULL) OR ((char_length(to_id) BETWEEN 1 AND 128) AND ((to_kind <> 'page') OR (to_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))),
ADD CHECK (to_kind IN ('page','operation','member','unit','hull','subject','record','request','course','ship','blueprint','item'));
ALTER TABLE wiki_page_marks
ADD PRIMARY KEY (page_id, user_id, kind),
ADD CHECK (kind IN ('helped','stale')),
ADD CONSTRAINT wiki_page_marks_note_check CHECK ((note IS NULL) OR ((kind = 'stale') AND (char_length(note) <= 280))),
ADD CONSTRAINT wiki_page_marks_reason_check CHECK ((reason IS NULL) OR ((kind = 'stale') AND (reason IN ('game_changed','not_how_we_do_it','specific'))));
ALTER TABLE wiki_page_sections
ADD PRIMARY KEY (page_id, ord),
ADD CONSTRAINT wiki_page_sections_body_check CHECK (char_length(body_text) <= 100000),
ADD CHECK ((heading IS NULL) OR (char_length(heading) <= 200)),
ADD CHECK ((heading_id IS NULL) OR (heading_id ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$')),
ADD CONSTRAINT wiki_page_sections_heading_pair CHECK (((ord = 0) = (heading_id IS NULL)) AND ((heading_id IS NULL) = (heading IS NULL))),
ADD CHECK (ord >= 0);
ALTER TABLE wiki_pages
ADD PRIMARY KEY (id),
ADD CONSTRAINT wiki_pages_org_id_key UNIQUE (organization_id, id),
ADD CONSTRAINT wiki_pages_slug_org_unique UNIQUE (organization_id, slug),
ADD CONSTRAINT wiki_pages_checked_check CHECK ((checked_by_id IS NULL) OR (checked_at IS NOT NULL)),
ADD CONSTRAINT wiki_pages_counts_check CHECK ((word_count >= 0) AND (helped_count >= 0) AND (stale_count >= 0)),
ADD CHECK ((cover_image_url IS NULL) OR (char_length(cover_image_url) BETWEEN 1 AND 2048)),
ADD CHECK ((doctrine_status IS NULL) OR (doctrine_status IN ('current','superseded','draft'))),
ADD CHECK (char_length(excerpt) <= 200),
ADD CHECK (
CASE
    WHEN (jsonb_typeof(facts) = 'array') THEN (jsonb_array_length(facts) <= 12)
    ELSE false
END),
ADD CHECK (cardinality(help_answers) <= 5),
ADD CHECK ((help_screen IS NULL) OR (char_length(help_screen) BETWEEN 1 AND 60)),
ADD CHECK ((reading_minutes IS NULL) OR (reading_minutes BETWEEN 1 AND 240)),
ADD CHECK ((summary IS NULL) OR (char_length(summary) <= 280)),
ADD CHECK (template IN ('plain','doctrine','lore','reference','onboarding'));
ALTER TABLE wiki_path_progress
ADD PRIMARY KEY (user_id, path_page_id, step_page_id);

-- Indexes
CREATE INDEX idx_academy_course_instructors_course ON academy_course_instructors (course_id);
CREATE INDEX idx_academy_course_instructors_user ON academy_course_instructors (user_id);
CREATE INDEX idx_academy_course_requirements_certification ON academy_course_requirements (organization_id, certification_id) WHERE certification_id IS NOT NULL;
CREATE INDEX idx_academy_course_requirements_course ON academy_course_requirements (organization_id, course_id);
CREATE INDEX idx_academy_course_requirements_specialisation ON academy_course_requirements (organization_id, specialisation_id) WHERE specialisation_id IS NOT NULL;
CREATE UNIQUE INDEX uq_academy_course_requirements_certification ON academy_course_requirements (course_id, certification_id) WHERE kind = 'certification';
CREATE UNIQUE INDEX uq_academy_course_requirements_specialisation ON academy_course_requirements (course_id, specialisation_id) WHERE kind = 'specialisation';
CREATE UNIQUE INDEX uq_academy_course_requirements_tenure ON academy_course_requirements (course_id) WHERE kind = 'tenure_days';
CREATE INDEX idx_academy_course_reviews_course ON academy_course_reviews (course_id, created_at DESC);
CREATE INDEX idx_academy_course_reviews_org ON academy_course_reviews (organization_id);
CREATE INDEX idx_academy_course_watches_session ON academy_course_watches (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX idx_academy_courses_min_rank ON academy_courses (min_rank_id) WHERE min_rank_id IS NOT NULL;
CREATE INDEX idx_academy_courses_org ON academy_courses (organization_id, status);
CREATE INDEX idx_academy_courses_unit ON academy_courses (unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX idx_academy_enrollment_requests_org_status ON academy_enrollment_requests (organization_id, status);
CREATE INDEX idx_academy_enrollment_requests_session ON academy_enrollment_requests (session_id);
CREATE INDEX idx_academy_enrollment_requests_student ON academy_enrollment_requests (student_id);
CREATE UNIQUE INDEX uq_academy_enrollment_requests_pending ON academy_enrollment_requests (session_id, student_id) WHERE status = 'pending';
CREATE INDEX idx_academy_enrollments_attendance_by ON academy_enrollments (attendance_by) WHERE attendance_by IS NOT NULL;
CREATE INDEX idx_academy_enrollments_awarded_by ON academy_enrollments (awarded_by) WHERE awarded_by IS NOT NULL;
CREATE INDEX idx_academy_enrollments_org ON academy_enrollments (organization_id, status);
CREATE INDEX idx_academy_enrollments_session ON academy_enrollments (session_id);
CREATE INDEX idx_academy_enrollments_session_attendance ON academy_enrollments (session_id, attendance);
CREATE INDEX idx_academy_enrollments_student ON academy_enrollments (student_id);
CREATE INDEX idx_academy_lesson_notes_lesson ON academy_lesson_notes (lesson_id);
CREATE INDEX idx_academy_lesson_outcomes_outcome ON academy_lesson_outcomes (outcome_id);
CREATE INDEX idx_academy_lesson_progress_enrollment ON academy_lesson_progress (enrollment_id);
CREATE INDEX idx_academy_lessons_module ON academy_lessons (module_id, sort_order);
CREATE INDEX idx_academy_modules_course ON academy_modules (course_id, sort_order);
CREATE INDEX idx_academy_outcome_results_enrollment ON academy_outcome_results (enrollment_id);
CREATE INDEX idx_academy_outcomes_course ON academy_outcomes (course_id, sort_order);
CREATE INDEX idx_academy_session_instructors_session ON academy_session_instructors (session_id);
CREATE INDEX idx_academy_session_instructors_user ON academy_session_instructors (user_id);
CREATE INDEX idx_academy_sessions_course ON academy_sessions (course_id);
CREATE INDEX idx_academy_sessions_course_implicit ON academy_sessions (course_id, is_implicit);
CREATE INDEX idx_academy_sessions_org ON academy_sessions (organization_id, status);
CREATE INDEX idx_academy_sessions_reminder_due ON academy_sessions (starts_at) WHERE (status = 'scheduled') AND (reminded_at IS NULL) AND (NOT is_implicit);
CREATE UNIQUE INDEX access_asks_one_open ON access_asks (organization_id, member_id, ask_key) WHERE status = 'open';
CREATE INDEX idx_access_asks_member ON access_asks (organization_id, member_id, created_at DESC);
CREATE INDEX idx_access_asks_open ON access_asks (organization_id, created_at, id) WHERE status = 'open';
CREATE INDEX idx_alliance_member_lines_alliance ON alliance_member_lines (alliance_id) WHERE alliance_id IS NOT NULL;
CREATE INDEX idx_alliance_partner_clients_partner ON alliance_partner_clients (organization_id, partner_org_id);
CREATE INDEX idx_alliance_peers_status ON alliance_peers (status, type);
CREATE UNIQUE INDEX uq_alliance_peers_base_url ON alliance_peers (lower(base_url));
CREATE INDEX idx_alliance_share_ledger_alliance ON alliance_share_ledger (alliance_id) WHERE alliance_id IS NOT NULL;
CREATE INDEX idx_alliance_share_ledger_partner ON alliance_share_ledger (organization_id, partner_org_id, at DESC);
CREATE INDEX idx_alliance_sharing_alliance ON alliance_sharing (alliance_id) WHERE alliance_id IS NOT NULL;
CREATE INDEX idx_alliance_term_pages_page ON alliance_term_pages (organization_id, page_id);
CREATE INDEX idx_alliance_term_stockrooms_location ON alliance_term_stockrooms (organization_id, location_id);
CREATE UNIQUE INDEX alliance_terms_one_open ON alliance_terms (organization_id, alliance_id, kind) WHERE (state IN ('proposed','in_force')) AND (kind <> 'written');
CREATE INDEX idx_alliance_terms_alliance ON alliance_terms (alliance_id);
CREATE INDEX idx_alliance_terms_grant ON alliance_terms (organization_id, partner_org_id, kind);
CREATE INDEX idx_announcements_org_id ON announcements (organization_id);
CREATE INDEX api_keys_active_hash_idx ON api_keys (key_hash) WHERE revoked_at IS NULL;
CREATE INDEX idx_api_keys_alliance ON api_keys (alliance_id) WHERE alliance_id IS NOT NULL;
CREATE INDEX idx_api_keys_org_id ON api_keys (organization_id);
CREATE INDEX idx_blueprint_materials_org ON blueprint_materials (organization_id, blueprint_id);
CREATE INDEX idx_blueprint_requests_blueprint ON blueprint_requests (blueprint_id) WHERE blueprint_id IS NOT NULL;
CREATE INDEX idx_blueprint_requests_crafter ON blueprint_requests (organization_id, crafter_id);
CREATE INDEX idx_blueprint_requests_marketplace_stage ON blueprint_requests (marketplace_stage_id) WHERE marketplace_stage_id IS NOT NULL;
CREATE INDEX idx_blueprint_requests_org_status ON blueprint_requests (organization_id, status);
CREATE INDEX idx_blueprint_requests_qm_catalog ON blueprint_requests (qm_catalog_id) WHERE qm_catalog_id IS NOT NULL;
CREATE INDEX idx_blueprint_requests_requester ON blueprint_requests (organization_id, requester_id);
CREATE INDEX idx_blueprints_org_craftable ON blueprints (organization_id, offers_crafting);
CREATE UNIQUE INDEX idx_blueprints_owner_item ON blueprints (organization_id, owner_id, lower(item_name));
CREATE INDEX idx_blueprints_qm_catalog ON blueprints (qm_catalog_id) WHERE qm_catalog_id IS NOT NULL;
CREATE INDEX bot_interaction_claims_org_claimed_idx ON bot_interaction_claims (organization_id, claimed_at);
CREATE INDEX idx_clearance_history_admin_id ON clearance_history (admin_id);
CREATE INDEX idx_clearance_history_new_level_id ON clearance_history (new_level_id);
CREATE INDEX idx_clearance_history_old_level_id ON clearance_history (old_level_id);
CREATE INDEX idx_clearance_history_org_id ON clearance_history (organization_id);
CREATE INDEX idx_clearance_history_user_id ON clearance_history (user_id);
CREATE INDEX idx_comms_discord_voice_net ON comms_discord_voice (organization_id, net_id);
CREATE INDEX idx_comms_discord_voice_user ON comms_discord_voice (organization_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX idx_comms_log_at ON comms_log (at, id);
CREATE INDEX idx_comms_log_net ON comms_log (organization_id, net_key, at DESC);
CREATE INDEX idx_comms_log_operation ON comms_log (organization_id, operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_comms_log_org_at ON comms_log (organization_id, at DESC, id DESC);
CREATE INDEX idx_comms_log_request ON comms_log (organization_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX idx_comms_log_session ON comms_log (organization_id, session_id) WHERE session_id IS NOT NULL;
CREATE INDEX idx_comms_log_subject ON comms_log (organization_id, subject_id, at DESC);
CREATE UNIQUE INDEX comms_log_sessions_one_open ON comms_log_sessions (organization_id, net_key) WHERE closed_at IS NULL;
CREATE INDEX idx_comms_log_sessions_opened ON comms_log_sessions (opened_at, id);
CREATE INDEX idx_comms_moves_actor ON comms_moves (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX idx_comms_moves_batch ON comms_moves (batch_id);
CREATE INDEX idx_comms_moves_open_expiry ON comms_moves (expires_at) WHERE state = 'open';
CREATE INDEX idx_comms_moves_org_created ON comms_moves (organization_id, created_at);
CREATE INDEX idx_comms_moves_target ON comms_moves (target_user_id);
CREATE INDEX idx_comms_moves_target_open ON comms_moves (organization_id, target_user_id) WHERE state = 'open';
CREATE INDEX idx_comms_net_access_net ON comms_net_access (net_id);
CREATE INDEX idx_comms_net_access_role ON comms_net_access (role_id) WHERE role_id IS NOT NULL;
CREATE INDEX idx_comms_net_access_unit ON comms_net_access (unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX idx_comms_net_calls_org_created ON comms_net_calls (organization_id, created_at);
CREATE INDEX idx_comms_net_calls_org_room_expiry ON comms_net_calls (organization_id, room, expires_at);
CREATE INDEX idx_comms_net_calls_sender ON comms_net_calls (sender_id) WHERE sender_id IS NOT NULL;
CREATE UNIQUE INDEX comms_nets_discord_channel_once ON comms_nets (organization_id, discord_channel_id) WHERE discord_channel_id IS NOT NULL;
CREATE INDEX idx_comms_nets_operation ON comms_nets (operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_comms_nets_org_scope ON comms_nets (organization_id, scope);
CREATE UNIQUE INDEX comms_voice_leases_one_talk ON comms_voice_leases (user_id) WHERE listen = 'talk';
CREATE INDEX idx_comms_voice_leases_expiry ON comms_voice_leases (expires_at);
CREATE INDEX idx_comms_voice_leases_org_room ON comms_voice_leases (organization_id, room);
CREATE INDEX idx_conduct_records_entered_by_id ON conduct_records (entered_by_id);
CREATE INDEX idx_conduct_records_org_id ON conduct_records (organization_id);
CREATE INDEX idx_conduct_records_user_id ON conduct_records (user_id);
CREATE INDEX idx_content_reports_status ON content_reports (status, created_at DESC);
CREATE INDEX idx_diplomatic_conversation_claims_user ON diplomatic_conversation_claims (organization_id, claimed_by);
CREATE INDEX idx_diplomatic_events_org_target ON diplomatic_events (organization_id, target_org_id, created_at DESC);
CREATE INDEX idx_diplomatic_messages_conversation ON diplomatic_messages (conversation_id);
CREATE INDEX idx_diplomatic_messages_org ON diplomatic_messages (organization_id);
CREATE INDEX idx_diplomatic_messages_partner ON diplomatic_messages (organization_id, partner_org_id);
CREATE INDEX idx_diplomatic_notes_org ON diplomatic_notes (organization_id);
CREATE INDEX idx_diplomatic_notes_target ON diplomatic_notes (organization_id, target_org_id);
CREATE INDEX idx_diplomatic_reads_user ON diplomatic_reads (organization_id, user_id);
CREATE UNIQUE INDEX duty_element_members_one_lead ON duty_element_members (element_id) WHERE (left_at IS NULL) AND is_lead;
CREATE UNIQUE INDEX duty_element_members_one_open_per_shift ON duty_element_members (shift_id) WHERE left_at IS NULL;
CREATE UNIQUE INDEX duty_element_members_one_pilot ON duty_element_members (element_id) WHERE (left_at IS NULL) AND (seat = 'pilot');
CREATE INDEX idx_duty_element_members_element ON duty_element_members (organization_id, element_id, joined_at);
CREATE INDEX idx_duty_element_members_shift ON duty_element_members (organization_id, shift_id);
CREATE UNIQUE INDEX duty_elements_one_live_callsign ON duty_elements (organization_id, lower(callsign)) WHERE (kind = 'crew') AND (stood_down_at IS NULL);
CREATE INDEX idx_duty_elements_live_by_org ON duty_elements (organization_id, kind) WHERE stood_down_at IS NULL;
CREATE INDEX idx_duty_elements_stood_down ON duty_elements (stood_down_at) WHERE stood_down_at IS NOT NULL;
CREATE INDEX idx_duty_shifts_ended_at ON duty_shifts (ended_at) WHERE ended_at IS NOT NULL;
CREATE INDEX idx_duty_shifts_expired_by_org ON duty_shifts (organization_id, ended_at DESC) WHERE ended_reason = 'expired';
CREATE INDEX idx_duty_shifts_live_by_org ON duty_shifts (organization_id, ends_at) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX uq_duty_shifts_one_live_per_member ON duty_shifts (organization_id, user_id) WHERE ended_at IS NULL;
CREATE INDEX idx_duty_watches_holder ON duty_watches (holder_id, starts_at) WHERE holder_id IS NOT NULL;
CREATE INDEX idx_duty_watches_org_window ON duty_watches (organization_id, starts_at);
CREATE INDEX idx_eam_messages_discord_message ON eam_messages (organization_id, discord_message_id) WHERE discord_message_id IS NOT NULL;
CREATE INDEX idx_eam_messages_expiry ON eam_messages (created_at, id) WHERE head_id IS NULL;
CREATE INDEX idx_eam_messages_operation ON eam_messages (operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_eam_messages_org_heads ON eam_messages (organization_id, created_at DESC, id DESC) WHERE head_id IS NULL;
CREATE INDEX idx_eam_messages_reach_unit ON eam_messages (reach_unit_id) WHERE reach_unit_id IS NOT NULL;
CREATE INDEX idx_eam_messages_sender ON eam_messages (sender_id) WHERE sender_id IS NOT NULL;
CREATE INDEX idx_eam_messages_stander ON eam_messages (stood_down_by) WHERE stood_down_by IS NOT NULL;
CREATE INDEX idx_eam_messages_thread ON eam_messages (head_id, rev) WHERE head_id IS NOT NULL;
CREATE INDEX idx_eam_recipients_state ON eam_recipients (eam_id, state_rank, user_id);
CREATE INDEX idx_eam_recipients_user ON eam_recipients (user_id, eam_id);
CREATE INDEX idx_ext_tools_org_id ON external_tools (organization_id);
CREATE INDEX idx_external_tools_org_sort ON external_tools (organization_id, sort_order, id);
CREATE INDEX idx_fleet_berths_created_by ON fleet_berths (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX idx_fleet_berths_location ON fleet_berths (platform_location_id) WHERE platform_location_id IS NOT NULL;
CREATE INDEX idx_fleet_berths_org_sort ON fleet_berths (organization_id, sort_order, id);
CREATE UNIQUE INDEX uq_fleet_berths_site_name ON fleet_berths (organization_id, COALESCE(platform_location_id, (0)::bigint), lower(name));
CREATE INDEX idx_fleet_bookings_approved_by ON fleet_bookings (approved_by) WHERE approved_by IS NOT NULL;
CREATE INDEX idx_fleet_bookings_held_by_holder ON fleet_bookings (organization_id, holder_kind, holder_id) WHERE state = 'held';
CREATE INDEX idx_fleet_bookings_hull ON fleet_bookings (user_ship_id, starts_at);
CREATE INDEX idx_fleet_bookings_org_window ON fleet_bookings (organization_id, starts_at);
CREATE INDEX idx_fleet_bookings_requested_hull ON fleet_bookings (user_ship_id) WHERE state = 'requested';
CREATE INDEX idx_fleet_bookings_requested_until ON fleet_bookings (organization_id, requested_until) WHERE state = 'requested';
CREATE INDEX idx_fleet_diagram_editors_seen ON fleet_diagram_editors (seen_at);
CREATE INDEX idx_fleet_diagram_editors_user ON fleet_diagram_editors (organization_id, user_id);
CREATE INDEX idx_fleet_diagram_elements_group ON fleet_diagram_elements (organization_id, fleet_group_id) WHERE fleet_group_id IS NOT NULL;
CREATE UNIQUE INDEX fleet_diagram_nodes_one_hull ON fleet_diagram_nodes (diagram_id, user_ship_id) WHERE user_ship_id IS NOT NULL;
CREATE INDEX idx_fleet_diagram_nodes_element ON fleet_diagram_nodes (organization_id, diagram_id, element_id) WHERE element_id IS NOT NULL;
CREATE INDEX idx_fleet_diagram_nodes_hull ON fleet_diagram_nodes (organization_id, user_ship_id) WHERE user_ship_id IS NOT NULL;
CREATE UNIQUE INDEX fleet_diagrams_one_per_operation ON fleet_diagrams (operation_id) WHERE (operation_id IS NOT NULL) AND (archived_at IS NULL);
CREATE INDEX idx_fleet_diagrams_org ON fleet_diagrams (organization_id, updated_at DESC) WHERE archived_at IS NULL;
CREATE INDEX idx_fleet_group_ships_group ON fleet_group_ships (fleet_group_id);
CREATE INDEX idx_fleet_group_ships_group_sort ON fleet_group_ships (fleet_group_id, sort_order);
CREATE INDEX idx_fleet_group_ships_ship ON fleet_group_ships (user_ship_id);
CREATE INDEX idx_fleet_groups_commander ON fleet_groups (commander_id);
CREATE INDEX idx_fleet_groups_org ON fleet_groups (organization_id);
CREATE INDEX idx_fleet_groups_parent ON fleet_groups (parent_id);
CREATE INDEX idx_fleet_hull_events_actor ON fleet_hull_events (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX idx_fleet_hull_events_hull ON fleet_hull_events (user_ship_id, created_at DESC, id DESC);
CREATE INDEX idx_fleet_hull_events_operation ON fleet_hull_events (operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_fleet_hull_events_org ON fleet_hull_events (organization_id);
CREATE UNIQUE INDEX fleet_loans_one_open ON fleet_loans (user_ship_id) WHERE returned_at IS NULL;
CREATE INDEX idx_fleet_loans_borrower ON fleet_loans (organization_id, borrower_user_id) WHERE returned_at IS NULL;
CREATE INDEX idx_fleet_loans_due ON fleet_loans (organization_id, due_at) WHERE returned_at IS NULL;
CREATE INDEX idx_fleet_loans_hull ON fleet_loans (organization_id, user_ship_id);
CREATE INDEX idx_fleet_loans_partner ON fleet_loans (borrower_org_id) WHERE borrower_org_id IS NOT NULL;
CREATE UNIQUE INDEX fleet_repairs_one_open ON fleet_repairs (user_ship_id) WHERE state IN ('open','in_hand');
CREATE INDEX idx_fleet_repairs_hull ON fleet_repairs (organization_id, user_ship_id);
CREATE INDEX idx_fleet_repairs_loan ON fleet_repairs (organization_id, loan_id) WHERE loan_id IS NOT NULL;
CREATE INDEX idx_fleet_repairs_operation ON fleet_repairs (organization_id, operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_fleet_repairs_state ON fleet_repairs (organization_id, state, raised_at);
CREATE INDEX idx_gov_branches_org ON government_branches (organization_id);
CREATE INDEX idx_government_branches_org_sort ON government_branches (organization_id, sort_order);
CREATE UNIQUE INDEX uq_government_branches_live_name ON government_branches (organization_id, name) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX government_case_bench_one_live ON government_case_bench (case_id, member_id) WHERE left_at IS NULL;
CREATE INDEX idx_government_case_bench_member_live ON government_case_bench (organization_id, member_id) WHERE left_at IS NULL;
CREATE INDEX idx_government_case_statements_order ON government_case_statements (case_id, turn, created_at);
CREATE UNIQUE INDEX government_cases_one_appeal ON government_cases (organization_id, appeal_of_judgment_id) WHERE appeal_of_judgment_id IS NOT NULL;
CREATE UNIQUE INDEX government_cases_one_open ON government_cases (organization_id, subject_key) WHERE state = 'hearing';
CREATE INDEX idx_government_cases_list ON government_cases (organization_id, state, opened_at DESC, id);
CREATE INDEX idx_government_cases_respondent ON government_cases (organization_id, respondent_id) WHERE respondent_id IS NOT NULL;
CREATE INDEX idx_gov_configs_org ON government_configs (organization_id);
CREATE INDEX idx_gov_candidates_election ON government_election_candidates (election_id);
CREATE INDEX idx_gov_candidates_user ON government_election_candidates (user_id);
CREATE INDEX idx_government_election_count_seen_user ON government_election_count_seen (organization_id, user_id);
CREATE INDEX idx_gov_voter_registry_election ON government_election_voter_registry (election_id);
CREATE INDEX idx_gov_votes_candidate ON government_election_votes (candidate_id);
CREATE INDEX idx_gov_votes_election ON government_election_votes (election_id);
CREATE UNIQUE INDEX idx_gov_votes_ranked ON government_election_votes (election_id, voter_hash, rank_order) WHERE rank_order IS NOT NULL;
CREATE UNIQUE INDEX uq_gov_election_vote_candidate ON government_election_votes (election_id, candidate_id, voter_hash);
CREATE INDEX idx_gov_elections_clock ON government_elections (organization_id, status) WHERE (status IN ('Draft','Candidacy','Voting','Counting')) AND (flag_reason IS NULL);
CREATE INDEX idx_gov_elections_org ON government_elections (organization_id);
CREATE INDEX idx_gov_elections_position ON government_elections (position_id);
CREATE INDEX idx_gov_elections_status ON government_elections (organization_id, status);
CREATE UNIQUE INDEX uq_gov_elections_one_runoff ON government_elections (parent_election_id) WHERE parent_election_id IS NOT NULL;
CREATE INDEX idx_government_judgments_entered ON government_judgments (organization_id, entered_at DESC, id) WHERE state = 'entered';
CREATE INDEX idx_gov_legislation_org ON government_legislation (organization_id);
CREATE INDEX idx_gov_legislation_parent ON government_legislation (parent_legislation_id);
CREATE INDEX idx_gov_legislation_status ON government_legislation (organization_id, status);
CREATE INDEX idx_gov_legislation_voting ON government_legislation (organization_id, voting_start) WHERE (status = 'Voting') AND (stalled_flagged_at IS NULL);
CREATE INDEX idx_gov_leg_comments_legislation ON government_legislation_comments (legislation_id);
CREATE INDEX idx_gov_leg_votes_legislation ON government_legislation_votes (legislation_id);
CREATE INDEX idx_gov_motion_registry_motion ON government_motion_voter_registry (motion_id);
CREATE INDEX idx_gov_motion_votes_motion ON government_motion_votes (motion_id);
CREATE UNIQUE INDEX idx_gov_motion_votes_public ON government_motion_votes (motion_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX idx_gov_motion_votes_secret ON government_motion_votes (motion_id, voter_hash) WHERE voter_hash IS NOT NULL;
CREATE INDEX idx_gov_motions_closing ON government_motions (organization_id, closes_at) WHERE (status = 'Voting') AND (closes_at IS NOT NULL);
CREATE INDEX idx_gov_motions_org ON government_motions (organization_id);
CREATE INDEX idx_gov_motions_status ON government_motions (organization_id, status);
CREATE INDEX idx_gov_order_scopes_unit ON government_order_scopes (organization_id, unit_id);
CREATE INDEX idx_gov_orders_active ON government_orders (organization_id, effective_at DESC) WHERE status = 'active';
CREATE INDEX idx_gov_orders_expiring ON government_orders (organization_id, expires_at) WHERE (status = 'active') AND (expires_at IS NOT NULL);
CREATE INDEX idx_gov_orders_issuer_position ON government_orders (issuer_position_id);
CREATE INDEX idx_gov_orders_issuer_user ON government_orders (issuer_user_id);
CREATE INDEX idx_gov_orders_org ON government_orders (organization_id, status);
CREATE INDEX idx_gov_orders_related_bill ON government_orders (related_bill_id) WHERE related_bill_id IS NOT NULL;
CREATE INDEX idx_gov_holders_active ON government_position_holders (organization_id, position_id) WHERE ended_at IS NULL;
CREATE INDEX idx_gov_holders_org ON government_position_holders (organization_id);
CREATE INDEX idx_gov_holders_term_open ON government_position_holders (organization_id, term_ends_at) WHERE (ended_at IS NULL) AND (term_ends_at IS NOT NULL);
CREATE INDEX idx_gov_holders_user ON government_position_holders (user_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX uq_gov_holders_one_seat_per_election ON government_position_holders (election_id, user_id) WHERE election_id IS NOT NULL;
CREATE INDEX idx_gov_positions_branch ON government_positions (branch_id);
CREATE INDEX idx_gov_positions_org ON government_positions (organization_id);
CREATE INDEX idx_government_positions_branch_sort ON government_positions (branch_id, sort_order);
CREATE UNIQUE INDEX uq_government_positions_live_name ON government_positions (organization_id, name) WHERE archived_at IS NULL;
CREATE INDEX idx_help_answer_marks_answer ON help_answer_marks (answer_id, build, mark);
CREATE INDEX idx_hr_app_logs_app_id ON hr_application_logs (application_id);
CREATE INDEX idx_hr_app_logs_user_id ON hr_application_logs (user_id);
CREATE INDEX idx_hr_application_logs_case ON hr_application_logs (organization_id, application_id, created_at);
CREATE INDEX idx_hr_apps_assigned_recruiter ON hr_applications (assigned_recruiter_id);
CREATE INDEX idx_hr_apps_linked_user ON hr_applications (linked_user_id);
CREATE INDEX idx_hr_apps_org_id ON hr_applications (organization_id);
CREATE UNIQUE INDEX hr_case_access_one_open ON hr_case_access (case_id, user_id) WHERE removed_at IS NULL;
CREATE INDEX idx_hr_case_access_member ON hr_case_access (organization_id, user_id) WHERE removed_at IS NULL;
CREATE INDEX idx_hr_case_glass_case ON hr_case_glass (case_id, created_at);
CREATE INDEX idx_hr_case_overrides_case ON hr_case_overrides (case_id, created_at);
CREATE INDEX idx_interview_panel_interview ON hr_interview_panel (interview_id);
CREATE INDEX idx_interview_panel_user ON hr_interview_panel (user_id);
CREATE INDEX idx_hr_int_quest_template ON hr_interview_questions (template_id);
CREATE UNIQUE INDEX hr_interview_responses_one_per_scorer ON hr_interview_responses (interview_id, question_id, scorer_id);
CREATE INDEX idx_hr_int_resp_interview ON hr_interview_responses (interview_id);
CREATE INDEX idx_hr_int_resp_question ON hr_interview_responses (question_id);
CREATE INDEX idx_hr_int_templates_org ON hr_interview_templates (organization_id);
CREATE INDEX idx_hr_interviews_app_id ON hr_interviews (application_id);
CREATE INDEX idx_hr_interviews_interviewer ON hr_interviews (interviewer_id);
CREATE INDEX idx_hr_interviews_template ON hr_interviews (template_id);
CREATE INDEX idx_hr_job_apps_applicant ON hr_job_applications (applicant_id);
CREATE INDEX idx_hr_job_apps_job ON hr_job_applications (job_id);
CREATE UNIQUE INDEX uq_hr_job_application_per_user ON hr_job_applications (applicant_id, job_id) WHERE applicant_id IS NOT NULL;
CREATE INDEX idx_hr_job_postings_creator ON hr_job_postings (created_by_id);
CREATE INDEX idx_hr_job_postings_org ON hr_job_postings (organization_id);
CREATE INDEX idx_hr_job_postings_pos ON hr_job_postings (position_id);
CREATE UNIQUE INDEX hr_onboarding_tracks_one_open ON hr_onboarding_tracks (user_id) WHERE verdict IS NULL;
CREATE UNIQUE INDEX hr_onboarding_tracks_one_per_case ON hr_onboarding_tracks (case_id) WHERE case_id IS NOT NULL;
CREATE INDEX idx_hr_onboarding_tracks_member ON hr_onboarding_tracks (organization_id, user_id);
CREATE INDEX idx_hr_onboarding_tracks_sponsor ON hr_onboarding_tracks (organization_id, sponsor_user_id) WHERE sponsor_user_id IS NOT NULL;
CREATE UNIQUE INDEX hr_transfer_requests_one_per_case ON hr_transfer_requests (case_id) WHERE case_id IS NOT NULL;
CREATE INDEX idx_hr_transfer_curr_unit ON hr_transfer_requests (current_unit_id);
CREATE INDEX idx_hr_transfer_org ON hr_transfer_requests (organization_id);
CREATE INDEX idx_hr_transfer_target_unit ON hr_transfer_requests (target_unit_id);
CREATE INDEX idx_hr_transfer_user ON hr_transfer_requests (user_id);
CREATE INDEX idx_intel_ai_reads_generated_by ON intel_ai_reads (generated_by) WHERE generated_by IS NOT NULL;
CREATE INDEX idx_intel_bulletin_lim_markers_marker ON intel_bulletin_limiting_markers (marker_id);
CREATE INDEX idx_intel_bulletins_created_by ON intel_bulletins (created_by_id);
CREATE INDEX idx_intel_bulletins_org_created ON intel_bulletins (organization_id, created_at DESC);
CREATE INDEX idx_intel_bulletins_org_expires ON intel_bulletins (organization_id, expires_at);
CREATE INDEX idx_intel_bulletins_source ON intel_bulletins (source_bulletin_id);
CREATE INDEX idx_intel_bulletins_source_feed ON intel_bulletins (source_feed_id) WHERE source_feed_id IS NOT NULL;
CREATE INDEX idx_intel_bulletins_source_org ON intel_bulletins (source_organization_id);
CREATE INDEX idx_intel_bulletins_subject ON intel_bulletins (organization_id, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX idx_intel_tasks_closed_by ON intel_collection_tasks (closed_by) WHERE closed_by IS NOT NULL;
CREATE INDEX idx_intel_tasks_open ON intel_collection_tasks (organization_id, window_ends_at) WHERE closed_at IS NULL;
CREATE INDEX idx_intel_tasks_place ON intel_collection_tasks (platform_location_id) WHERE platform_location_id IS NOT NULL;
CREATE INDEX idx_intel_tasks_posted_by ON intel_collection_tasks (posted_by) WHERE posted_by IS NOT NULL;
CREATE INDEX idx_intel_tasks_subject ON intel_collection_tasks (organization_id, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX idx_intel_eyes_answered_by ON intel_eyes_requests (answered_by) WHERE answered_by IS NOT NULL;
CREATE INDEX idx_intel_eyes_asked_by ON intel_eyes_requests (asked_by) WHERE asked_by IS NOT NULL;
CREATE INDEX idx_intel_eyes_dismissed_by ON intel_eyes_requests (dismissed_by) WHERE dismissed_by IS NOT NULL;
CREATE INDEX idx_intel_eyes_open ON intel_eyes_requests (organization_id, subject_id) WHERE (answered_at IS NULL) AND (dismissed_at IS NULL);
CREATE INDEX idx_intel_eyes_subject ON intel_eyes_requests (organization_id, subject_id);
CREATE INDEX idx_intel_eyes_task ON intel_eyes_requests (organization_id, answer_task_id) WHERE answer_task_id IS NOT NULL;
CREATE INDEX idx_intel_lim_markers_marker ON intel_report_limiting_markers (marker_id);
CREATE INDEX idx_intel_report_questions_answered_by ON intel_report_questions (answered_by) WHERE answered_by IS NOT NULL;
CREATE INDEX idx_intel_report_questions_asked_by ON intel_report_questions (asked_by) WHERE asked_by IS NOT NULL;
CREATE INDEX idx_intel_report_questions_report ON intel_report_questions (report_id);
CREATE INDEX idx_intel_reports_affiliated_org_org ON intel_reports (organization_id, affiliated_org) WHERE affiliated_org IS NOT NULL;
CREATE INDEX idx_intel_reports_bulletin ON intel_reports (bulletin_id) WHERE bulletin_id IS NOT NULL;
CREATE INDEX idx_intel_reports_creator ON intel_reports (created_by_id);
CREATE INDEX idx_intel_reports_org ON intel_reports (organization_id);
CREATE INDEX idx_intel_reports_org_created_id ON intel_reports (organization_id, created_at DESC, id DESC);
CREATE INDEX idx_intel_reports_place ON intel_reports (platform_location_id) WHERE platform_location_id IS NOT NULL;
CREATE INDEX idx_intel_reports_request ON intel_reports (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX idx_intel_reports_source_feed ON intel_reports (source_feed_id);
CREATE INDEX idx_intel_reports_source_org ON intel_reports (source_organization_id) WHERE source_organization_id IS NOT NULL;
CREATE INDEX idx_intel_reports_subject ON intel_reports (organization_id, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX idx_intel_reports_target_id_org ON intel_reports (organization_id, target_id);
CREATE INDEX idx_intel_reports_task ON intel_reports (organization_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX idx_intel_reports_unverified ON intel_reports (organization_id, created_at) WHERE review_state = 'unverified';
CREATE UNIQUE INDEX uq_intel_reports_feed_external ON intel_reports (source_feed_id, external_id) WHERE source_feed_id IS NOT NULL;
CREATE INDEX idx_intel_source_tiers_feed ON intel_source_tiers (feed_id) WHERE feed_id IS NOT NULL;
CREATE INDEX idx_intel_source_tiers_partner ON intel_source_tiers (partner_organization_id) WHERE partner_organization_id IS NOT NULL;
CREATE INDEX idx_intel_source_tiers_set_by ON intel_source_tiers (set_by) WHERE set_by IS NOT NULL;
CREATE INDEX idx_intel_standing_changes_by ON intel_standing_changes (by) WHERE by IS NOT NULL;
CREATE INDEX idx_intel_standing_changes_subject ON intel_standing_changes (organization_id, subject_id, at DESC);
CREATE INDEX idx_intel_standings_org ON intel_standings (organization_id);
CREATE INDEX idx_intel_subjects_override_by ON intel_subjects (override_by) WHERE override_by IS NOT NULL;
CREATE INDEX idx_intel_subjects_stale ON intel_subjects (organization_id, stale_at) WHERE stale_at IS NOT NULL;
CREATE INDEX idx_intel_task_takers_user ON intel_task_takers (user_id);
CREATE INDEX idx_intel_watch_user ON intel_watch (organization_id, user_id);
CREATE INDEX idx_locations_org ON locations (organization_id);
CREATE INDEX idx_locations_parent ON locations (parent_id);
CREATE INDEX idx_logistics_supply_asks_catalog ON logistics_supply_asks (qm_catalog_id) WHERE qm_catalog_id IS NOT NULL;
CREATE INDEX idx_logistics_supply_asks_open ON logistics_supply_asks (organization_id, created_at) WHERE status = 'open';
CREATE UNIQUE INDEX logistics_supply_asks_one_open_commodity ON logistics_supply_asks (organization_id, warehouse_stock_id) WHERE (status = 'open') AND (store = 'commodity');
CREATE UNIQUE INDEX logistics_supply_asks_one_open_kit ON logistics_supply_asks (organization_id, qm_catalog_id, location_id) WHERE (status = 'open') AND (store = 'kit');
CREATE INDEX idx_logistics_supply_offers_ask ON logistics_supply_offers (organization_id, ask_id, created_at);
CREATE INDEX idx_logistics_supply_offers_member ON logistics_supply_offers (organization_id, member_id);
CREATE UNIQUE INDEX logistics_supply_offers_one_live ON logistics_supply_offers (ask_id, member_id) WHERE status = 'offered';
CREATE INDEX idx_marketplace_categories_active ON marketplace_categories (active, sort_order);
CREATE INDEX idx_marketplace_categories_parent ON marketplace_categories (parent_id);
CREATE INDEX idx_marketplace_contract_acts_contract ON marketplace_contract_acts (contract_id, id);
CREATE INDEX idx_marketplace_contract_considerations_contract ON marketplace_contract_considerations (contract_id, sort_order);
CREATE INDEX idx_marketplace_contract_messages_contract ON marketplace_contract_messages (contract_id, id);
CREATE INDEX idx_marketplace_milestones_contract ON marketplace_contract_milestones (contract_id, sort_order);
CREATE INDEX idx_marketplace_contracts_buyer_org ON marketplace_contracts (buyer_org_id, status);
CREATE INDEX idx_marketplace_contracts_buyer_user ON marketplace_contracts (buyer_id, status);
CREATE INDEX idx_marketplace_contracts_listing ON marketplace_contracts (listing_id);
CREATE INDEX idx_marketplace_contracts_proposed_by ON marketplace_contracts (proposed_by_id);
CREATE INDEX idx_marketplace_contracts_qm_inventory ON marketplace_contracts (qm_inventory_id) WHERE qm_inventory_id IS NOT NULL;
CREATE INDEX idx_marketplace_contracts_seller_org ON marketplace_contracts (seller_org_id, status);
CREATE INDEX idx_marketplace_contracts_seller_user ON marketplace_contracts (seller_id, status);
CREATE INDEX idx_marketplace_contracts_warehouse_stock ON marketplace_contracts (warehouse_stock_id) WHERE warehouse_stock_id IS NOT NULL;
CREATE UNIQUE INDEX uq_marketplace_contracts_one_offer ON marketplace_contracts (listing_id, proposed_by_id) WHERE (listing_id IS NOT NULL) AND (status = 'proposed');
CREATE INDEX idx_marketplace_listing_considerations_listing ON marketplace_listing_considerations (listing_id, sort_order);
CREATE INDEX idx_marketplace_listings_category ON marketplace_listings (category_id, status) WHERE status = 'active';
CREATE INDEX idx_marketplace_listings_org ON marketplace_listings (organization_id, status);
CREATE INDEX idx_marketplace_listings_platform ON marketplace_listings (status, created_at DESC) WHERE (visibility = 'platform') AND (status = 'active');
CREATE INDEX idx_marketplace_listings_seller ON marketplace_listings (seller_id, status);
CREATE INDEX idx_marketplace_listings_warehouse_stock ON marketplace_listings (warehouse_stock_id) WHERE warehouse_stock_id IS NOT NULL;
CREATE INDEX idx_marketplace_ratings_ratee ON marketplace_ratings (ratee_id, created_at DESC);
CREATE INDEX idx_marketplace_reports_status ON marketplace_reports (status, created_at DESC);
CREATE UNIQUE INDEX marketplace_reports_one_waiting_per_member ON marketplace_reports (reporter_id, listing_id) WHERE (listing_id IS NOT NULL) AND (reporter_id IS NOT NULL) AND (status IN ('open','reviewing'));
CREATE INDEX idx_member_absences_due ON member_absences (ends_on) WHERE (ended_at IS NULL) AND (notified_at IS NULL);
CREATE INDEX idx_member_absences_ended_by ON member_absences (ended_by) WHERE ended_by IS NOT NULL;
CREATE INDEX idx_member_absences_member ON member_absences (organization_id, user_id, starts_on DESC);
CREATE UNIQUE INDEX member_absences_one_open ON member_absences (user_id) WHERE ended_at IS NULL;
CREATE INDEX idx_member_profiles_org ON member_profiles (organization_id);
CREATE INDEX idx_member_profiles_updated_by ON member_profiles (updated_by) WHERE updated_by IS NOT NULL;
CREATE UNIQUE INDEX member_profiles_org_callsign_key ON member_profiles (organization_id, lower(callsign)) WHERE callsign IS NOT NULL;
CREATE INDEX idx_member_record_events_actor ON member_record_events (actor_user_id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX idx_member_record_events_org ON member_record_events (organization_id);
CREATE INDEX idx_member_record_events_subject ON member_record_events (user_id, created_at DESC, id DESC);
CREATE INDEX idx_member_suspensions_live ON member_suspensions (organization_id, user_id, privilege) WHERE lifted_at IS NULL;
CREATE INDEX idx_member_suspensions_source ON member_suspensions (organization_id, source, source_id);
CREATE INDEX idx_mirrored_operations_peer ON mirrored_operations (host_peer_id);
CREATE INDEX idx_notification_digest_hmac ON notification_digest_subscriptions (email_hmac);
CREATE UNIQUE INDEX notification_digest_confirm_token_once ON notification_digest_subscriptions (confirm_token_hash) WHERE confirm_token_hash IS NOT NULL;
CREATE UNIQUE INDEX notification_digest_mail_tag_once ON notification_digest_subscriptions (mail_tag) WHERE mail_tag IS NOT NULL;
CREATE UNIQUE INDEX notification_digest_unsubscribe_token_once ON notification_digest_subscriptions (unsubscribe_token_hash) WHERE unsubscribe_token_hash IS NOT NULL;
CREATE INDEX idx_notification_push_holds_member ON notification_push_holds (organization_id, user_id, held_at);
CREATE INDEX idx_notifications_action_subject ON notifications (organization_id, source, source_id) WHERE kind = 'action';
CREATE INDEX idx_notifications_open_action_subject ON notifications (organization_id, source, source_id) WHERE (kind = 'action') AND (resolved_at IS NULL);
CREATE INDEX idx_notifications_user_created ON notifications (user_id, created_at DESC);
CREATE INDEX idx_notifications_user_open_action ON notifications (user_id) WHERE (kind = 'action') AND (resolved_at IS NULL);
CREATE INDEX idx_notifications_user_unread ON notifications (user_id) WHERE read_at IS NULL;
CREATE INDEX idx_op_aar_entries_op ON operation_aar_entries (operation_id);
CREATE INDEX idx_operation_aar_entries_assignee ON operation_aar_entries (assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX idx_operation_aar_entries_done_by ON operation_aar_entries (done_by) WHERE done_by IS NOT NULL;
CREATE INDEX idx_operation_alerts_operation ON operation_alerts (operation_id, created_at DESC);
CREATE INDEX idx_op_allied_orgs_accepted ON operation_allied_orgs (operation_id, accepted);
CREATE INDEX idx_op_allied_orgs_op ON operation_allied_orgs (operation_id);
CREATE INDEX idx_op_allied_orgs_org ON operation_allied_orgs (organization_id);
CREATE INDEX idx_operation_award_nominations_member ON operation_award_nominations (organization_id, member_id);
CREATE INDEX idx_operation_award_nominations_operation ON operation_award_nominations (organization_id, operation_id, created_at);
CREATE INDEX idx_operation_award_nominations_pending ON operation_award_nominations (organization_id, created_at) WHERE state = 'open';
CREATE UNIQUE INDEX operation_award_nominations_one_open ON operation_award_nominations (operation_id, member_id, nominated_by) WHERE state = 'open';
CREATE INDEX idx_op_board_elements_op ON operation_board_elements (operation_id);
CREATE INDEX idx_op_cmd_nodes_fleet_group ON operation_command_nodes (fleet_group_id);
CREATE INDEX idx_op_cmd_nodes_op ON operation_command_nodes (operation_id);
CREATE INDEX idx_op_cmd_nodes_parent ON operation_command_nodes (parent_id);
CREATE INDEX idx_operation_comms_record_operation ON operation_comms_record (organization_id, operation_id, at, source_line_id);
CREATE INDEX idx_operation_grants_org_user ON operation_grants (organization_id, user_id);
CREATE INDEX idx_operation_guest_certifications_shared ON operation_guest_certifications (ally_org_id, certification_id);
CREATE INDEX idx_operation_intents_user ON operation_intents (user_id);
CREATE INDEX idx_op_lim_markers_marker ON operation_limiting_markers (marker_id);
CREATE INDEX idx_op_locations_loc ON operation_locations (location_id);
CREATE UNIQUE INDEX idx_op_locations_one_primary ON operation_locations (operation_id) WHERE is_primary = true;
CREATE INDEX idx_op_locations_op ON operation_locations (operation_id);
CREATE INDEX idx_op_log_author ON operation_log_entries (author_id);
CREATE INDEX idx_op_log_operation ON operation_log_entries (operation_id);
CREATE INDEX idx_op_logistics_op ON operation_logistics (operation_id);
CREATE INDEX idx_op_participants_op_id ON operation_participants (operation_id);
CREATE INDEX idx_op_participants_ship ON operation_participants (ship_id);
CREATE INDEX idx_op_participants_user ON operation_participants (user_id);
CREATE INDEX idx_op_participants_user_ship ON operation_participants (user_ship_id);
CREATE INDEX idx_op_phases_op ON operation_phases (operation_id);
CREATE INDEX idx_op_reminders_operation ON operation_reminders (operation_id);
CREATE INDEX idx_op_reminders_pending ON operation_reminders (remind_at) WHERE sent = false;
CREATE INDEX idx_op_schedule_op ON operation_schedule_entries (operation_id);
CREATE INDEX idx_op_schedule_phase ON operation_schedule_entries (phase_id);
CREATE INDEX idx_operation_seat_events_op_time ON operation_seat_events (operation_id, created_at, id);
CREATE INDEX idx_operation_seat_events_slot ON operation_seat_events (slot_id) WHERE slot_id IS NOT NULL;
CREATE INDEX idx_operation_series_due ON operation_series (next_make_at) WHERE (stopped_at IS NULL) AND (next_make_at IS NOT NULL);
CREATE INDEX idx_operation_series_org ON operation_series (organization_id, created_at);
CREATE INDEX idx_op_ship_slots_operation ON operation_ship_slots (operation_id);
CREATE INDEX idx_op_ship_slots_parent ON operation_ship_slots (parent_slot_id) WHERE parent_slot_id IS NOT NULL;
CREATE INDEX idx_operation_ship_slots_fleet_booking ON operation_ship_slots (fleet_booking_id) WHERE fleet_booking_id IS NOT NULL;
CREATE INDEX idx_operation_ship_slots_required_certification ON operation_ship_slots (required_certification_id) WHERE required_certification_id IS NOT NULL;
CREATE INDEX idx_op_slot_assignments_operation ON operation_slot_assignments (operation_id);
CREATE INDEX idx_op_slot_assignments_slot ON operation_slot_assignments (slot_id);
CREATE INDEX idx_op_slot_assignments_user ON operation_slot_assignments (user_id);
CREATE UNIQUE INDEX operation_slot_assignments_one_ask ON operation_slot_assignments (operation_id, user_id) WHERE status = 'applied';
CREATE UNIQUE INDEX operation_slot_assignments_one_seat ON operation_slot_assignments (operation_id, user_id) WHERE status = 'assigned';
CREATE INDEX idx_op_tasks_op ON operation_tasks (operation_id);
CREATE INDEX idx_op_tasks_phase ON operation_tasks (phase_id);
CREATE INDEX idx_op_templates_org ON operation_templates (organization_id);
CREATE INDEX idx_operations_location ON operations (location_id);
CREATE INDEX idx_operations_org ON operations (organization_id);
CREATE INDEX idx_operations_org_start ON operations (organization_id, scheduled_start, created_at DESC);
CREATE INDEX idx_operations_org_status_end ON operations (organization_id, status, active_end_time DESC NULLS LAST, created_at DESC);
CREATE INDEX idx_operations_owner ON operations (owner_id);
CREATE INDEX idx_operations_pending_start_notice ON operations (scheduled_start) WHERE discord_start_notice AND (discord_start_notice_sent_at IS NULL);
CREATE INDEX idx_operations_settle_ready ON operations (organization_id, settle_ready_at) WHERE (settle_ready_at IS NOT NULL) AND (settled_at IS NULL);
CREATE INDEX idx_operations_settled_by ON operations (settled_by) WHERE settled_by IS NOT NULL;
CREATE INDEX idx_operations_unit ON operations (unit_id);
CREATE UNIQUE INDEX operations_series_seq_once ON operations (series_id, series_seq) WHERE series_id IS NOT NULL;
CREATE INDEX idx_org_alliances_initiated_by ON org_alliances (initiated_by);
CREATE INDEX idx_org_alliances_org_a ON org_alliances (org_a_id);
CREATE INDEX idx_org_alliances_org_a_api_key ON org_alliances (org_a_api_key_id);
CREATE INDEX idx_org_alliances_org_a_feed ON org_alliances (org_a_feed_id);
CREATE INDEX idx_org_alliances_org_b ON org_alliances (org_b_id);
CREATE INDEX idx_org_alliances_org_b_api_key ON org_alliances (org_b_api_key_id);
CREATE INDEX idx_org_alliances_org_b_feed ON org_alliances (org_b_feed_id);
CREATE UNIQUE INDEX org_alliances_one_live_pair ON org_alliances (org_a_id, org_b_id) WHERE status = ANY (ARRAY['Pending'::alliance_status, 'Active'::alliance_status]);
CREATE INDEX org_audit_log_org_created_idx ON org_audit_log (organization_id, created_at DESC, id DESC);
CREATE INDEX idx_org_dir_profiles_listed ON org_directory_profiles (is_listed) WHERE is_listed = true;
CREATE INDEX idx_org_eras_reversed_by ON org_eras (reversed_by_id) WHERE reversed_by_id IS NOT NULL;
CREATE INDEX idx_org_eras_started_by ON org_eras (started_by_id) WHERE started_by_id IS NOT NULL;
CREATE INDEX idx_org_event_answers_member ON org_event_answers (organization_id, user_id);
CREATE INDEX idx_org_event_answers_word ON org_event_answers (event_id, answer, answered_at);
CREATE INDEX idx_org_events_allies ON org_events (organization_id, starts_at) WHERE (audience = 'allies') AND (cancelled_at IS NULL);
CREATE INDEX idx_org_events_era ON org_events (era_id) WHERE era_id IS NOT NULL;
CREATE INDEX idx_org_events_list ON org_events (organization_id, starts_at, id);
CREATE INDEX idx_org_events_public ON org_events (organization_id, starts_at) WHERE on_public_page AND (cancelled_at IS NULL);
CREATE INDEX idx_org_events_unit ON org_events (organization_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE UNIQUE INDEX org_events_one_open_offer ON org_events (organization_id) WHERE offer_state = 'offered';
CREATE UNIQUE INDEX org_events_patch_once ON org_events (organization_id, patch_label) WHERE patch_label IS NOT NULL;
CREATE INDEX idx_org_released_subscriptions_owner ON org_released_subscriptions (owner_id, released_at DESC);
CREATE INDEX idx_org_setup_answers_answered_by ON org_setup_answers (answered_by) WHERE answered_by IS NOT NULL;
CREATE INDEX orgxfer_expiry_sweep ON org_transfer_requests (expires_at) WHERE status = 'pending_acceptance';
CREATE INDEX orgxfer_from_pending ON org_transfer_requests (from_user_id) WHERE status = 'pending_acceptance';
CREATE UNIQUE INDEX orgxfer_one_pending_per_org ON org_transfer_requests (organization_id) WHERE status = 'pending_acceptance';
CREATE INDEX orgxfer_to_pending ON org_transfer_requests (to_user_id) WHERE status = 'pending_acceptance';
CREATE UNIQUE INDEX idx_org_ban_appeals_one_per_ban ON organization_ban_appeals (ban_id);
CREATE INDEX idx_org_ban_appeals_org_status ON organization_ban_appeals (organization_id, status, created_at DESC);
CREATE UNIQUE INDEX idx_org_bans_active_discord ON organization_bans (organization_id, discord_id) WHERE (lifted_at IS NULL) AND (discord_id IS NOT NULL);
CREATE UNIQUE INDEX idx_org_bans_active_user ON organization_bans (organization_id, user_id) WHERE (lifted_at IS NULL) AND (user_id IS NOT NULL);
CREATE INDEX idx_org_bans_org_banned_at ON organization_bans (organization_id, banned_at DESC);
CREATE INDEX idx_organizations_owner_id ON organizations (owner_id);
CREATE INDEX idx_orgs_member_count ON organizations (member_count);
CREATE INDEX idx_orgs_pricing_tier ON organizations (pricing_tier);
CREATE INDEX organizations_over_cap_grace_until_idx ON organizations (over_cap_grace_until) WHERE over_cap_grace_until IS NOT NULL;
CREATE INDEX organizations_payment_failed_at_idx ON organizations (payment_failed_at) WHERE payment_failed_at IS NOT NULL;
CREATE INDEX organizations_status_tier_idx ON organizations (subscription_status, pricing_tier);
CREATE INDEX organizations_suspended_at_idx ON organizations (suspended_at) WHERE suspended_at IS NOT NULL;
CREATE INDEX idx_personnel_pos_org ON personnel_positions (organization_id);
CREATE INDEX idx_personnel_positions_min_rank ON personnel_positions (min_rank_id) WHERE min_rank_id IS NOT NULL;
CREATE INDEX idx_personnel_positions_unit ON personnel_positions (unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX idx_platform_announcements_active ON platform_announcements (is_active, created_at DESC);
CREATE INDEX platform_audit_log_target_idx ON platform_audit_log (target_type, target_id);
CREATE INDEX platform_audit_log_ts_idx ON platform_audit_log (ts DESC);
CREATE INDEX idx_platform_banned_discord_ids_lookup ON platform_banned_discord_ids (discord_id);
CREATE INDEX idx_platform_banned_subdomains_lookup ON platform_banned_subdomains (subdomain);
CREATE INDEX idx_platform_locations_kind_name ON platform_locations (kind, name);
CREATE INDEX idx_platform_locations_parent ON platform_locations (parent_id);
CREATE INDEX idx_platform_locations_system_kind ON platform_locations (star_system_id, kind);
CREATE INDEX idx_platform_locations_visible ON platform_locations (kind) WHERE (is_internal = false) AND (is_hidden = false);
CREATE INDEX platform_metrics_snapshot_captured_idx ON platform_metrics_snapshot (captured_at DESC);
CREATE INDEX idx_platform_news_posts_published ON platform_news_posts (status, display_order, published_at DESC);
CREATE UNIQUE INDEX idx_platform_news_posts_slug ON platform_news_posts (slug);
CREATE UNIQUE INDEX platform_news_posts_one_featured ON platform_news_posts (featured) WHERE featured;
CREATE INDEX platform_news_posts_published_category ON platform_news_posts (category, published_at DESC) WHERE status = 'published';
CREATE INDEX idx_platform_onlycitizens_feed_active ON platform_onlycitizens_feed (is_active, display_order, created_at DESC);
CREATE INDEX idx_platform_roadmap_items_board ON platform_roadmap_items (publish_status, status, display_order);
CREATE INDEX idx_platform_ships_manufacturer ON platform_ships (manufacturer);
CREATE INDEX idx_platform_ships_manufacturer_name ON platform_ships (manufacturer, name);
CREATE INDEX platform_users_created_idx ON platform_users (created_at DESC);
CREATE UNIQUE INDEX platform_users_email_unique ON platform_users (lower(email));
CREATE INDEX platform_users_reviewed_idx ON platform_users (reviewed_at);
CREATE INDEX platform_users_suspended_idx ON platform_users (suspended_at) WHERE suspended_at IS NOT NULL;
CREATE INDEX idx_position_requirements_certification ON position_requirements (certification_id) WHERE certification_id IS NOT NULL;
CREATE INDEX idx_position_requirements_org ON position_requirements (organization_id);
CREATE INDEX idx_position_requirements_position ON position_requirements (position_id);
CREATE INDEX idx_position_requirements_specialisation ON position_requirements (specialisation_id) WHERE specialisation_id IS NOT NULL;
CREATE UNIQUE INDEX uq_position_requirements_certification ON position_requirements (position_id, certification_id) WHERE kind = 'certification';
CREATE UNIQUE INDEX uq_position_requirements_specialisation ON position_requirements (position_id, specialisation_id) WHERE kind = 'specialisation';
CREATE UNIQUE INDEX uq_position_requirements_tenure ON position_requirements (position_id) WHERE kind = 'tenure_days';
CREATE INDEX idx_pricing_tiers_active ON pricing_tiers (is_active) WHERE is_active = true;
CREATE INDEX processed_stripe_events_processed_at_idx ON processed_stripe_events (processed_at);
CREATE INDEX idx_push_subs_user ON push_subscriptions (user_id);
CREATE INDEX idx_qm_unit_ask_lines_inventory ON qm_unit_ask_lines (organization_id, inventory_id);
CREATE INDEX idx_qm_unit_asks_open ON qm_unit_asks (organization_id, created_at) WHERE status = 'requested';
CREATE INDEX idx_qm_unit_asks_operation ON qm_unit_asks (organization_id, operation_uuid) WHERE operation_uuid IS NOT NULL;
CREATE INDEX idx_qm_unit_asks_requester ON qm_unit_asks (organization_id, requested_by_user_id, created_at);
CREATE INDEX idx_qm_unit_asks_unit ON qm_unit_asks (organization_id, unit_id);
CREATE INDEX idx_qm_catalog_attributes_gin ON quartermaster_catalog USING gin (attributes);
CREATE INDEX idx_qm_catalog_org_category ON quartermaster_catalog (organization_id, category);
CREATE INDEX idx_qm_catalog_platform_category ON quartermaster_catalog (platform_category_id) WHERE platform_category_id IS NOT NULL;
CREATE UNIQUE INDEX uq_qm_catalog_org_slug ON quartermaster_catalog (organization_id, slug) WHERE organization_id IS NOT NULL;
CREATE UNIQUE INDEX uq_qm_catalog_platform_slug ON quartermaster_catalog (slug) WHERE organization_id IS NULL;
CREATE INDEX idx_qm_inventory_catalog ON quartermaster_inventory (catalog_id);
CREATE INDEX idx_qm_inventory_location ON quartermaster_inventory (location_id);
CREATE INDEX idx_qm_inventory_org ON quartermaster_inventory (organization_id, is_archived);
CREATE INDEX idx_qm_inventory_movements_related_stage ON quartermaster_inventory_movements (related_stage_id) WHERE related_stage_id IS NOT NULL;
CREATE INDEX idx_qm_movements_era ON quartermaster_inventory_movements (era_id) WHERE era_id IS NOT NULL;
CREATE INDEX idx_qm_movements_inventory ON quartermaster_inventory_movements (inventory_id, created_at DESC);
CREATE INDEX idx_qm_movements_issuance ON quartermaster_inventory_movements (related_issuance_id) WHERE related_issuance_id IS NOT NULL;
CREATE INDEX idx_qm_movements_org ON quartermaster_inventory_movements (organization_id, created_at DESC);
CREATE INDEX idx_qm_issuances_due ON quartermaster_issuances (due_back_at) WHERE (status = 'active') AND (due_back_at IS NOT NULL);
CREATE INDEX idx_qm_issuances_inventory ON quartermaster_issuances (inventory_id, status);
CREATE INDEX idx_qm_issuances_operation ON quartermaster_issuances (operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_qm_issuances_operation_uuid ON quartermaster_issuances (operation_uuid) WHERE operation_uuid IS NOT NULL;
CREATE INDEX idx_qm_issuances_org_created ON quartermaster_issuances (organization_id, created_at DESC);
CREATE INDEX idx_qm_issuances_org_status ON quartermaster_issuances (organization_id, status);
CREATE INDEX idx_qm_issuances_user ON quartermaster_issuances (issued_to_user_id, status);
CREATE INDEX idx_qm_issuances_wiped_era ON quartermaster_issuances (wiped_era_id) WHERE wiped_era_id IS NOT NULL;
CREATE INDEX idx_quartermaster_issuances_unit_ask ON quartermaster_issuances (organization_id, unit_ask_id) WHERE unit_ask_id IS NOT NULL;
CREATE INDEX idx_qm_levels_catalog ON quartermaster_levels (catalog_id) WHERE catalog_id IS NOT NULL;
CREATE INDEX idx_qm_levels_location ON quartermaster_levels (location_id);
CREATE INDEX idx_qm_levels_set_by ON quartermaster_levels (set_by_id) WHERE set_by_id IS NOT NULL;
CREATE UNIQUE INDEX uq_qm_levels_place_catalog ON quartermaster_levels (organization_id, location_id, catalog_id) WHERE catalog_id IS NOT NULL;
CREATE UNIQUE INDEX uq_qm_levels_place_custom ON quartermaster_levels (organization_id, location_id, custom_name) WHERE custom_name IS NOT NULL;
CREATE INDEX idx_qm_locations_org ON quartermaster_locations (organization_id, sort_order);
CREATE INDEX idx_qm_locations_org_active ON quartermaster_locations (organization_id, sort_order) WHERE archived_at IS NULL;
CREATE INDEX idx_qm_locations_parent ON quartermaster_locations (parent_id);
CREATE INDEX idx_qm_locations_platform_location ON quartermaster_locations (platform_location_id) WHERE platform_location_id IS NOT NULL;
CREATE INDEX idx_quartermaster_locations_user_ship ON quartermaster_locations (organization_id, user_ship_id) WHERE user_ship_id IS NOT NULL;
CREATE INDEX idx_qm_platform_categories_sort ON quartermaster_platform_categories (sort_order, display_name);
CREATE INDEX idx_rank_mappings_rank ON rank_mappings (rank_id);
CREATE UNIQUE INDEX uq_release_notices_org_version_module_key ON release_notices (organization_id, version, module, key);
CREATE INDEX idx_rep_hist_admin ON reputation_history (admin_user_id);
CREATE INDEX idx_rep_hist_org ON reputation_history (organization_id);
CREATE INDEX idx_rep_hist_user ON reputation_history (user_id);
CREATE INDEX idx_req_responders_user ON request_responders (user_id);
CREATE INDEX idx_request_responders_element ON request_responders (element_id) WHERE element_id IS NOT NULL;
CREATE INDEX idx_request_responders_req_id ON request_responders (request_id);
CREATE INDEX request_responders_user_recent_idx ON request_responders (user_id, created_at DESC);
CREATE INDEX idx_role_perms_perm ON role_permissions (permission_id);
CREATE INDEX idx_sanction_actions_open ON sanction_actions (organization_id, state) WHERE state IN ('due','owed');
CREATE INDEX idx_sanction_actions_target ON sanction_actions (organization_id, target_user_id);
CREATE UNIQUE INDEX sanction_actions_hr_case_item ON sanction_actions (organization_id, hr_case_id, item_key) WHERE source = 'hr_case';
CREATE UNIQUE INDEX sanction_actions_judgment_item ON sanction_actions (organization_id, judgment_id, item_key) WHERE source = 'judgment';
CREATE INDEX security_events_actor_idx ON security_events (actor_user_id, ts DESC);
CREATE INDEX security_events_event_idx ON security_events (event, ts DESC);
CREATE INDEX security_events_ip_idx ON security_events (actor_ip, ts DESC);
CREATE INDEX security_events_ts_idx ON security_events (ts DESC);
CREATE INDEX idx_sec_lim_markers_org ON security_limiting_markers (organization_id);
CREATE INDEX idx_service_requests_org_closed ON service_requests (organization_id, closed_at DESC) WHERE closed_at IS NOT NULL;
CREATE INDEX idx_service_requests_org_operation ON service_requests (organization_id, operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_srv_req_client ON service_requests (client_id);
CREATE INDEX idx_srv_req_completed_stats ON service_requests (organization_id, updated_at) WHERE status = 'Success'::service_request_status;
CREATE INDEX idx_srv_req_lead ON service_requests (lead_responder_id);
CREATE INDEX idx_srv_req_org ON service_requests (organization_id);
CREATE INDEX idx_srv_req_org_created ON service_requests (organization_id, created_at DESC);
CREATE UNIQUE INDEX uq_one_active_self_request ON service_requests (client_id) WHERE (client_id IS NOT NULL) AND (unregistered_client_rsi_handle IS NULL) AND (status = ANY (ARRAY['Submitted'::service_request_status, 'Triaged'::service_request_status, 'Accepted'::service_request_status, 'In-Progress'::service_request_status]));
CREATE INDEX idx_stat_hist_req ON status_history (request_id);
CREATE INDEX idx_stat_hist_updated_by ON status_history (updated_by);
CREATE INDEX idx_support_report_events_actor ON support_report_events (organization_id, actor_user_id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX idx_support_report_events_report ON support_report_events (organization_id, report_id, at);
CREATE INDEX idx_support_reports_escalated ON support_reports (escalated_at) WHERE escalated_at IS NOT NULL;
CREATE INDEX idx_support_reports_escalated_by ON support_reports (organization_id, escalated_by) WHERE escalated_by IS NOT NULL;
CREATE INDEX idx_support_reports_filing_rate ON support_reports (reporter_id, created_at);
CREATE INDEX idx_support_reports_frame_expiry ON support_reports (closed_at) WHERE frame_path IS NOT NULL;
CREATE INDEX idx_support_reports_merged_into ON support_reports (organization_id, merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX idx_support_reports_mine ON support_reports (organization_id, reporter_id, last_moved_at DESC);
CREATE INDEX idx_support_reports_thread ON support_reports (thread_id);
CREATE INDEX idx_support_reports_triage ON support_reports (organization_id, state, lane);
CREATE INDEX idx_support_threads_fingerprint ON support_threads (fingerprint) WHERE fingerprint IS NOT NULL;
CREATE INDEX idx_support_threads_queue ON support_threads (kind, state, updated_at);
CREATE INDEX idx_support_voices_member ON support_voices (organization_id, user_id, month);
CREATE INDEX idx_sweep_actions_created_at ON sweep_actions (created_at);
CREATE INDEX idx_treasury_accounts_org ON treasury_accounts (organization_id, is_active);
CREATE UNIQUE INDEX uq_treasury_accounts_first_run ON treasury_accounts (organization_id) WHERE first_run;
CREATE INDEX idx_treasury_ledger_account_created ON treasury_ledger_entries (account_id, created_at DESC);
CREATE INDEX idx_treasury_ledger_booked_approved ON treasury_ledger_entries (organization_id, approved_at) WHERE status IN ('confirmed','reversed');
CREATE INDEX idx_treasury_ledger_counterparty ON treasury_ledger_entries (counterparty_user_id) WHERE counterparty_user_id IS NOT NULL;
CREATE INDEX idx_treasury_ledger_operation ON treasury_ledger_entries (operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_treasury_ledger_operation_uuid ON treasury_ledger_entries (operation_uuid) WHERE operation_uuid IS NOT NULL;
CREATE INDEX idx_treasury_ledger_org_created ON treasury_ledger_entries (organization_id, created_at DESC);
CREATE INDEX idx_treasury_ledger_org_recorder ON treasury_ledger_entries (organization_id, created_by_user_id);
CREATE INDEX idx_treasury_ledger_org_status ON treasury_ledger_entries (organization_id, status, created_at DESC);
CREATE INDEX idx_treasury_ledger_pending ON treasury_ledger_entries (organization_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX idx_treasury_ledger_related_entry ON treasury_ledger_entries (related_entry_id) WHERE related_entry_id IS NOT NULL;
CREATE INDEX idx_treasury_ledger_source ON treasury_ledger_entries (organization_id, source, source_id) WHERE source IS NOT NULL;
CREATE INDEX idx_treasury_ledger_transfer_group ON treasury_ledger_entries (transfer_group_id) WHERE transfer_group_id IS NOT NULL;
CREATE UNIQUE INDEX uq_treasury_ledger_finished_request ON treasury_ledger_entries (organization_id, finished_request_id) WHERE finished_request_id IS NOT NULL;
CREATE UNIQUE INDEX uq_treasury_ledger_fleet_repair_charge ON treasury_ledger_entries (organization_id, source_id) WHERE (source = 'fleet') AND (category = 'repairs');
CREATE UNIQUE INDEX uq_treasury_ledger_op_earnings ON treasury_ledger_entries (operation_uuid) WHERE (entry_type = 'deposit') AND (source = 'operation') AND (category = 'op_earnings') AND (operation_uuid IS NOT NULL);
CREATE UNIQUE INDEX uq_treasury_ledger_op_payout ON treasury_ledger_entries (operation_uuid, counterparty_user_id) WHERE (entry_type = 'payout') AND (source = 'operation') AND (status IN ('pending','confirmed')) AND (operation_uuid IS NOT NULL) AND (counterparty_user_id IS NOT NULL);
CREATE UNIQUE INDEX uq_treasury_ledger_pending_dedup ON treasury_ledger_entries (account_id, memo, amount) WHERE (status = 'pending') AND (memo IS NOT NULL);
CREATE UNIQUE INDEX uq_treasury_ledger_posted_out ON treasury_ledger_entries (organization_id, source, source_id) WHERE (source IS NOT NULL) AND (transfer_group_id IS NULL) AND (entry_type IN ('withdrawal','payout')) AND (status IN ('pending','confirmed'));
CREATE UNIQUE INDEX uq_treasury_ledger_receivable_claim ON treasury_ledger_entries (related_entry_id) WHERE (entry_type = 'deposit') AND (related_entry_id IS NOT NULL) AND (status IN ('pending','confirmed'));
CREATE UNIQUE INDEX uq_treasury_ledger_receivable_source ON treasury_ledger_entries (organization_id, source, source_id) WHERE status IN ('receivable','collected');
CREATE UNIQUE INDEX uq_treasury_ledger_transfer_debit ON treasury_ledger_entries (organization_id, transfer_group_id) WHERE (entry_type = 'transfer') AND (amount < 0);
CREATE UNIQUE INDEX uq_treasury_ledger_transfer_leg ON treasury_ledger_entries (organization_id, transfer_group_id, account_id) WHERE entry_type = 'transfer';
CREATE INDEX idx_treasury_statements_alt ON treasury_statements (organization_id, lower(game_handle), filed_at DESC);
CREATE INDEX idx_treasury_statements_open ON treasury_statements (organization_id, filed_at) WHERE (difference <> 0) AND (closed_at IS NULL);
CREATE INDEX idx_trust_feeds_org ON trusted_intel_feeds (organization_id);
CREATE INDEX idx_trusted_feeds_partner ON trusted_intel_feeds (partner_organization_id) WHERE partner_organization_id IS NOT NULL;
CREATE INDEX idx_unit_posts_author ON unit_posts (author_id);
CREATE INDEX idx_unit_posts_unit ON unit_posts (unit_id);
CREATE INDEX idx_units_parent ON units (parent_unit_id);
CREATE INDEX idx_units_restricted ON units (is_restricted) WHERE is_restricted = true;
CREATE INDEX idx_user_certifications_reviewed_by ON user_certifications (reviewed_by) WHERE reviewed_by IS NOT NULL;
CREATE INDEX idx_user_certs_awarded_by ON user_certifications (awarded_by);
CREATE INDEX idx_user_certs_cert_id ON user_certifications (certification_id);
CREATE INDEX idx_user_comm_awarded_by ON user_commendations (awarded_by);
CREATE INDEX idx_user_comm_comm_id ON user_commendations (commendation_id);
CREATE INDEX idx_user_commendations_user ON user_commendations (user_id);
CREATE UNIQUE INDEX user_commendations_operation_once ON user_commendations (operation_uuid, commendation_id, user_id) WHERE operation_uuid IS NOT NULL;
CREATE INDEX idx_user_hr_pos_history_open ON user_hr_position_history (user_id) WHERE ended_at IS NULL;
CREATE INDEX idx_user_hr_pos_history_org ON user_hr_position_history (organization_id);
CREATE INDEX idx_user_hr_pos_history_user ON user_hr_position_history (user_id, started_at DESC);
CREATE UNIQUE INDEX user_hr_position_history_one_open ON user_hr_position_history (user_id, position_id) WHERE ended_at IS NULL;
CREATE INDEX idx_user_lim_markers_marker ON user_limiting_markers (marker_id);
CREATE INDEX user_presence_org_active_idx ON user_presence (organization_id, last_active_at DESC);
CREATE INDEX idx_user_ships_archived_by ON user_ships (archived_by) WHERE archived_by IS NOT NULL;
CREATE INDEX idx_user_ships_berth ON user_ships (berth_id) WHERE berth_id IS NOT NULL;
CREATE INDEX idx_user_ships_cover ON user_ships (organization_id, cover_until) WHERE (archived_at IS NULL) AND (cover_until IS NOT NULL);
CREATE INDEX idx_user_ships_org ON user_ships (organization_id);
CREATE INDEX idx_user_ships_org_claim ON user_ships (organization_id, claim_level) WHERE archived_at IS NULL;
CREATE INDEX idx_user_ships_ship ON user_ships (ship_id);
CREATE INDEX idx_user_ships_user ON user_ships (user_id);
CREATE INDEX idx_user_specs_spec_id ON user_specializations (specialization_id);
CREATE INDEX idx_users_auth_user ON users (auth_user_id);
CREATE INDEX idx_users_clearance ON users (clearance_level_id);
CREATE INDEX idx_users_org ON users (organization_id);
CREATE INDEX idx_users_position ON users (position_id);
CREATE INDEX idx_users_probation_end ON users (probation_end) WHERE probation_end IS NOT NULL;
CREATE INDEX idx_users_rank ON users (rank_id);
CREATE INDEX idx_users_role ON users (role_id);
CREATE INDEX idx_users_rsi_handle_org ON users (organization_id, rsi_handle);
CREATE INDEX idx_users_sec_pos ON users (secondary_position_id);
CREATE INDEX idx_users_unit ON users (unit_id);
CREATE UNIQUE INDEX uq_users_rsi_handle_verified ON users (lower((rsi_handle)::text)) WHERE (deleted_at IS NULL) AND (departed_at IS NULL) AND rsi_verified AND ((rsi_handle)::text <> '');
CREATE UNIQUE INDEX users_former_member_no_key ON users (organization_id, former_member_no) WHERE former_member_no IS NOT NULL;
CREATE UNIQUE INDEX users_org_discord_live_unique ON users (organization_id, discord_id) WHERE (discord_id IS NOT NULL) AND (deleted_at IS NULL);
CREATE INDEX idx_warehouse_catalog_org_category ON warehouse_catalog (organization_id, category) WHERE archived_at IS NULL;
CREATE INDEX idx_warehouse_catalog_platform_commodity ON warehouse_catalog (platform_commodity_id) WHERE platform_commodity_id IS NOT NULL;
CREATE UNIQUE INDEX uq_warehouse_catalog_org_name_quality ON warehouse_catalog (organization_id, name, COALESCE(quality_label, ''::text));
CREATE INDEX idx_warehouse_movements_contract ON warehouse_movements (related_contract_id) WHERE related_contract_id IS NOT NULL;
CREATE INDEX idx_warehouse_movements_era ON warehouse_movements (era_id) WHERE era_id IS NOT NULL;
CREATE INDEX idx_warehouse_movements_org ON warehouse_movements (organization_id, created_at DESC);
CREATE INDEX idx_warehouse_movements_related_stage ON warehouse_movements (related_stage_id) WHERE related_stage_id IS NOT NULL;
CREATE INDEX idx_warehouse_movements_request ON warehouse_movements (related_request_id) WHERE related_request_id IS NOT NULL;
CREATE INDEX idx_warehouse_movements_stock ON warehouse_movements (stock_id, created_at DESC);
CREATE INDEX idx_warehouse_platform_categories_sort ON warehouse_platform_categories (sort_order, display_name);
CREATE INDEX idx_warehouse_platform_commodities_category ON warehouse_platform_commodities (platform_category_id) WHERE platform_category_id IS NOT NULL;
CREATE INDEX idx_warehouse_platform_commodities_name ON warehouse_platform_commodities (name);
CREATE INDEX idx_warehouse_requests_alliance_term ON warehouse_requests (organization_id, alliance_term_id) WHERE alliance_term_id IS NOT NULL;
CREATE INDEX idx_warehouse_requests_org_status ON warehouse_requests (organization_id, status);
CREATE INDEX idx_warehouse_requests_stock ON warehouse_requests (stock_id, status);
CREATE INDEX idx_warehouse_requests_user ON warehouse_requests (requested_by_user_id, status);
CREATE INDEX idx_warehouse_stock_catalog ON warehouse_stock (catalog_id);
CREATE INDEX idx_warehouse_stock_location ON warehouse_stock (location_id);
CREATE INDEX idx_warehouse_stock_min_level_set_by ON warehouse_stock (min_level_set_by_id) WHERE min_level_set_by_id IS NOT NULL;
CREATE UNIQUE INDEX uq_warehouse_stock_org_catalog_location ON warehouse_stock (organization_id, catalog_id, location_id);
CREATE INDEX idx_warrant_limiting_markers_marker ON warrant_limiting_markers (marker_id);
CREATE INDEX idx_warrant_limiting_markers_org ON warrant_limiting_markers (organization_id);
CREATE INDEX idx_warrant_notes_warrant_created ON warrant_notes (warrant_id, created_at DESC);
CREATE INDEX idx_warrants_active_status_org ON warrants (organization_id) WHERE status = ANY (ARRAY['Active'::warrant_status, 'Standing'::warrant_status]);
CREATE INDEX idx_warrants_claimed_by ON warrants (claimed_by);
CREATE INDEX idx_warrants_issued_by ON warrants (issued_by);
CREATE INDEX idx_warrants_org ON warrants (organization_id);
CREATE INDEX idx_warrants_review_due ON warrants (organization_id, review_due_at) WHERE (closed_at IS NULL) AND (review_due_at IS NOT NULL);
CREATE INDEX idx_warrants_source_feed ON warrants (source_feed_id);
CREATE INDEX idx_warrants_subject ON warrants (organization_id, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX idx_warrants_target_rsi_handle_org ON warrants (organization_id, target_rsi_handle);
CREATE UNIQUE INDEX uq_warrants_feed_external ON warrants (source_feed_id, external_id) WHERE (source_feed_id IS NOT NULL) AND (external_id IS NOT NULL);
CREATE INDEX idx_wiki_page_contributors_user ON wiki_page_contributors (organization_id, user_id, last_at);
CREATE INDEX idx_wiki_page_drafts_page ON wiki_page_drafts (organization_id, page_id) WHERE page_id IS NOT NULL;
CREATE INDEX idx_wiki_page_drafts_parent ON wiki_page_drafts (organization_id, parent_page_id) WHERE parent_page_id IS NOT NULL;
CREATE INDEX idx_wiki_page_drafts_saved ON wiki_page_drafts (saved_at);
CREATE INDEX idx_wiki_page_drafts_user ON wiki_page_drafts (organization_id, user_id, saved_at);
CREATE UNIQUE INDEX wiki_page_drafts_one_per_page ON wiki_page_drafts (user_id, page_id) WHERE page_id IS NOT NULL;
CREATE INDEX idx_wiki_page_edit_claims_heartbeat ON wiki_page_edit_claims (heartbeat_at);
CREATE INDEX idx_wiki_page_edit_claims_user ON wiki_page_edit_claims (organization_id, user_id);
CREATE INDEX idx_wiki_page_lim_markers_marker ON wiki_page_limiting_markers (marker_id);
CREATE INDEX idx_wiki_page_links_from_page ON wiki_page_links (organization_id, from_page_id) WHERE from_page_id IS NOT NULL;
CREATE INDEX idx_wiki_page_links_target ON wiki_page_links (organization_id, to_kind, to_id);
CREATE INDEX idx_wiki_page_links_wanted ON wiki_page_links (organization_id, lower(label)) WHERE (to_id IS NULL) AND (NOT removed);
CREATE INDEX idx_wiki_page_marks_user ON wiki_page_marks (organization_id, user_id);
CREATE INDEX idx_wiki_page_sections_search ON wiki_page_sections USING gin (search_tsv);
CREATE INDEX idx_wiki_pages_created_by ON wiki_pages (created_by_id);
CREATE INDEX idx_wiki_pages_help_screen ON wiki_pages (organization_id, help_screen) WHERE show_in_help;
CREATE INDEX idx_wiki_pages_menu_locked ON wiki_pages (menu_structure_locked) WHERE menu_structure_locked = true;
CREATE INDEX idx_wiki_pages_org ON wiki_pages (organization_id);
CREATE INDEX idx_wiki_pages_parent ON wiki_pages (parent_page_id);
CREATE INDEX idx_wiki_pages_search ON wiki_pages USING gin (search_tsv);
CREATE INDEX idx_wiki_pages_slug ON wiki_pages (organization_id, slug);
CREATE INDEX idx_wiki_pages_updated_by ON wiki_pages (updated_by_id);
CREATE INDEX idx_wiki_path_progress_path ON wiki_path_progress (organization_id, path_page_id);
CREATE INDEX idx_wiki_path_progress_step ON wiki_path_progress (organization_id, step_page_id);

-- Links between tables
ALTER TABLE academy_course_instructors
ADD FOREIGN KEY (assigned_by) REFERENCES users,
ADD FOREIGN KEY (course_id) REFERENCES academy_courses ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE academy_course_requirements
ADD CONSTRAINT academy_course_requirements_certification_fkey FOREIGN KEY (organization_id, certification_id) REFERENCES certifications (organization_id, id) ON DELETE RESTRICT,
ADD CONSTRAINT academy_course_requirements_course_fkey FOREIGN KEY (organization_id, course_id) REFERENCES academy_courses (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT academy_course_requirements_specialisation_fkey FOREIGN KEY (organization_id, specialisation_id) REFERENCES specialization_tags (organization_id, id) ON DELETE RESTRICT;
ALTER TABLE academy_course_reviews
ADD FOREIGN KEY (course_id) REFERENCES academy_courses ON DELETE CASCADE,
ADD FOREIGN KEY (reviewed_by) REFERENCES users ON DELETE CASCADE;
ALTER TABLE academy_course_watches
ADD CONSTRAINT academy_course_watches_course_fkey FOREIGN KEY (organization_id, course_id) REFERENCES academy_courses (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT academy_course_watches_session_fkey FOREIGN KEY (organization_id, session_id) REFERENCES academy_sessions (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT academy_course_watches_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE academy_courses
ADD FOREIGN KEY (approved_by) REFERENCES users,
ADD FOREIGN KEY (certification_id) REFERENCES certifications ON DELETE SET NULL,
ADD FOREIGN KEY (created_by) REFERENCES users,
ADD CONSTRAINT academy_courses_min_rank_id_fkey FOREIGN KEY (organization_id, min_rank_id) REFERENCES ranks (organization_id, id) ON DELETE RESTRICT,
ADD CONSTRAINT academy_courses_unit_id_fkey FOREIGN KEY (organization_id, unit_id) REFERENCES units (organization_id, id) ON DELETE SET NULL (unit_id);
ALTER TABLE academy_enrollment_requests
ADD FOREIGN KEY (decided_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (session_id) REFERENCES academy_sessions ON DELETE CASCADE,
ADD FOREIGN KEY (student_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE academy_enrollments
ADD FOREIGN KEY (assigned_by) REFERENCES users,
ADD CONSTRAINT academy_enrollments_attendance_by_fkey FOREIGN KEY (organization_id, attendance_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (attendance_by),
ADD CONSTRAINT academy_enrollments_awarded_by_fkey FOREIGN KEY (organization_id, awarded_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (awarded_by),
ADD FOREIGN KEY (certified_by) REFERENCES users,
ADD FOREIGN KEY (recommended_by) REFERENCES users,
ADD FOREIGN KEY (session_id) REFERENCES academy_sessions ON DELETE CASCADE,
ADD FOREIGN KEY (student_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE academy_lesson_notes
ADD CONSTRAINT academy_lesson_notes_lesson_fkey FOREIGN KEY (lesson_id) REFERENCES academy_lessons ON DELETE CASCADE,
ADD CONSTRAINT academy_lesson_notes_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE academy_lesson_outcomes
ADD CONSTRAINT academy_lesson_outcomes_lesson_fkey FOREIGN KEY (lesson_id) REFERENCES academy_lessons ON DELETE CASCADE,
ADD CONSTRAINT academy_lesson_outcomes_outcome_fkey FOREIGN KEY (outcome_id) REFERENCES academy_outcomes ON DELETE CASCADE;
ALTER TABLE academy_lesson_progress
ADD FOREIGN KEY (completed_by) REFERENCES users,
ADD FOREIGN KEY (enrollment_id) REFERENCES academy_enrollments ON DELETE CASCADE,
ADD FOREIGN KEY (lesson_id) REFERENCES academy_lessons ON DELETE CASCADE;
ALTER TABLE academy_lessons
ADD FOREIGN KEY (module_id) REFERENCES academy_modules ON DELETE CASCADE;
ALTER TABLE academy_modules
ADD FOREIGN KEY (course_id) REFERENCES academy_courses ON DELETE CASCADE;
ALTER TABLE academy_outcome_results
ADD FOREIGN KEY (assessed_by) REFERENCES users,
ADD FOREIGN KEY (enrollment_id) REFERENCES academy_enrollments ON DELETE CASCADE,
ADD FOREIGN KEY (outcome_id) REFERENCES academy_outcomes ON DELETE CASCADE;
ALTER TABLE academy_outcomes
ADD FOREIGN KEY (course_id) REFERENCES academy_courses ON DELETE CASCADE;
ALTER TABLE academy_session_instructors
ADD FOREIGN KEY (assigned_by) REFERENCES users,
ADD FOREIGN KEY (session_id) REFERENCES academy_sessions ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE academy_sessions
ADD FOREIGN KEY (course_id) REFERENCES academy_courses ON DELETE CASCADE,
ADD FOREIGN KEY (created_by) REFERENCES users;
ALTER TABLE access_asks
ADD CONSTRAINT access_asks_member_fkey FOREIGN KEY (organization_id, member_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE alliance_member_lines
ADD CONSTRAINT alliance_member_lines_alliance_fkey FOREIGN KEY (alliance_id) REFERENCES org_alliances ON DELETE SET NULL,
ADD CONSTRAINT alliance_member_lines_set_by_fkey FOREIGN KEY (organization_id, set_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (set_by);
ALTER TABLE alliance_partner_clients
ADD CONSTRAINT alliance_partner_clients_marked_by_fkey FOREIGN KEY (organization_id, marked_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (marked_by),
ADD CONSTRAINT alliance_partner_clients_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE alliance_peer_directory_cache
ADD FOREIGN KEY (peer_id) REFERENCES alliance_peers ON DELETE CASCADE;
ALTER TABLE alliance_peers
ADD FOREIGN KEY (inbound_key_id) REFERENCES api_keys ON DELETE SET NULL;
ALTER TABLE alliance_records_deleted
ADD FOREIGN KEY (partner_id) REFERENCES trusted_intel_feeds ON DELETE CASCADE;
ALTER TABLE alliance_share_ledger
ADD CONSTRAINT alliance_share_ledger_alliance_fkey FOREIGN KEY (alliance_id) REFERENCES org_alliances ON DELETE SET NULL,
ADD CONSTRAINT alliance_share_ledger_api_key_fkey FOREIGN KEY (organization_id, api_key_id) REFERENCES api_keys (organization_id, id) ON DELETE SET NULL (api_key_id);
ALTER TABLE alliance_shared_certifications
ADD CONSTRAINT alliance_shared_certifications_certification_fkey FOREIGN KEY (organization_id, certification_id) REFERENCES certifications (organization_id, id) ON DELETE CASCADE;
ALTER TABLE alliance_sharing
ADD CONSTRAINT alliance_sharing_alliance_fkey FOREIGN KEY (alliance_id) REFERENCES org_alliances ON DELETE SET NULL,
ADD CONSTRAINT alliance_sharing_signed_by_fkey FOREIGN KEY (organization_id, signed_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (signed_by);
ALTER TABLE alliance_term_pages
ADD CONSTRAINT alliance_term_pages_page_fkey FOREIGN KEY (organization_id, page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT alliance_term_pages_term_fkey FOREIGN KEY (organization_id, term_id) REFERENCES alliance_terms (organization_id, id) ON DELETE CASCADE;
ALTER TABLE alliance_term_stockrooms
ADD CONSTRAINT alliance_term_stockrooms_location_fkey FOREIGN KEY (organization_id, location_id) REFERENCES quartermaster_locations (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT alliance_term_stockrooms_term_fkey FOREIGN KEY (organization_id, term_id) REFERENCES alliance_terms (organization_id, id) ON DELETE CASCADE;
ALTER TABLE alliance_terms
ADD CONSTRAINT alliance_terms_alliance_fkey FOREIGN KEY (alliance_id) REFERENCES org_alliances ON DELETE CASCADE,
ADD CONSTRAINT alliance_terms_proposed_by_fkey FOREIGN KEY (organization_id, proposed_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (proposed_by);
ALTER TABLE api_keys
ADD CONSTRAINT api_keys_alliance_fkey FOREIGN KEY (alliance_id) REFERENCES org_alliances ON DELETE SET NULL,
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT api_keys_org_created_by_fkey FOREIGN KEY (organization_id, created_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (created_by),
ADD FOREIGN KEY (revoked_by) REFERENCES users;
ALTER TABLE blueprint_materials
ADD CONSTRAINT blueprint_materials_blueprint_fkey FOREIGN KEY (organization_id, blueprint_id) REFERENCES blueprints (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT blueprint_materials_platform_commodity_fkey FOREIGN KEY (platform_commodity_id) REFERENCES warehouse_platform_commodities ON DELETE RESTRICT,
ADD CONSTRAINT blueprint_materials_qm_catalog_fkey FOREIGN KEY (qm_catalog_id) REFERENCES quartermaster_catalog;
ALTER TABLE blueprint_requests
ADD FOREIGN KEY (blueprint_id) REFERENCES blueprints ON DELETE SET NULL,
ADD FOREIGN KEY (crafter_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT blueprint_requests_marketplace_contract_fkey FOREIGN KEY (marketplace_contract_id) REFERENCES marketplace_contracts ON DELETE SET NULL,
ADD CONSTRAINT blueprint_requests_marketplace_stage_fkey FOREIGN KEY (marketplace_stage_id) REFERENCES marketplace_contract_milestones ON DELETE SET NULL,
ADD FOREIGN KEY (qm_catalog_id) REFERENCES quartermaster_catalog ON DELETE SET NULL,
ADD FOREIGN KEY (requester_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE blueprints
ADD FOREIGN KEY (owner_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (qm_catalog_id) REFERENCES quartermaster_catalog ON DELETE SET NULL;
ALTER TABLE clearance_history
ADD FOREIGN KEY (admin_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (new_level_id) REFERENCES security_clearances,
ADD FOREIGN KEY (old_level_id) REFERENCES security_clearances,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE comms_discord_links
ADD CONSTRAINT comms_discord_links_updated_by_fkey FOREIGN KEY (organization_id, updated_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (updated_by);
ALTER TABLE comms_discord_voice
ADD CONSTRAINT comms_discord_voice_net_fkey FOREIGN KEY (net_id, organization_id) REFERENCES comms_nets (id, organization_id) ON DELETE CASCADE,
ADD CONSTRAINT comms_discord_voice_user_id_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (user_id);
ALTER TABLE comms_log
ADD CONSTRAINT comms_log_actor_id_fkey FOREIGN KEY (organization_id, actor_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (actor_id),
ADD CONSTRAINT comms_log_operation_id_fkey FOREIGN KEY (organization_id, operation_id) REFERENCES operations (organization_id, id) ON DELETE SET NULL (operation_id),
ADD CONSTRAINT comms_log_request_id_fkey FOREIGN KEY (organization_id, request_id) REFERENCES service_requests (organization_id, id) ON DELETE SET NULL (request_id),
ADD CONSTRAINT comms_log_session_id_fkey FOREIGN KEY (organization_id, session_id) REFERENCES comms_log_sessions (organization_id, id) ON DELETE SET NULL (session_id),
ADD CONSTRAINT comms_log_subject_id_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (subject_id);
ALTER TABLE comms_moves
ADD FOREIGN KEY (actor_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (target_user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE comms_net_access
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT comms_net_access_net_fk FOREIGN KEY (net_id, organization_id) REFERENCES comms_nets (id, organization_id) ON DELETE CASCADE,
ADD FOREIGN KEY (role_id) REFERENCES roles ON DELETE CASCADE,
ADD FOREIGN KEY (unit_id) REFERENCES units ON DELETE CASCADE;
ALTER TABLE comms_net_calls
ADD FOREIGN KEY (sender_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE comms_nets
ADD CONSTRAINT comms_nets_channel_fk FOREIGN KEY (organization_id, channel_slug) REFERENCES radio_channels ON DELETE CASCADE,
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (request_id) REFERENCES service_requests ON DELETE CASCADE,
ADD FOREIGN KEY (unit_id) REFERENCES units ON DELETE CASCADE;
ALTER TABLE comms_voice_leases
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE conduct_records
ADD CONSTRAINT conduct_records_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE SET NULL (case_id),
ADD FOREIGN KEY (entered_by_id) REFERENCES users ON DELETE CASCADE,
ADD CONSTRAINT conduct_records_judgment_fkey FOREIGN KEY (organization_id, judgment_id) REFERENCES government_judgments (organization_id, id),
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (withdrawn_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE content_reports
ADD FOREIGN KEY (content_author_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (content_org_id) REFERENCES organizations ON DELETE CASCADE,
ADD FOREIGN KEY (reporter_id) REFERENCES users,
ADD FOREIGN KEY (reporter_org_id) REFERENCES organizations;
ALTER TABLE diplomatic_conversation_claims
ADD CONSTRAINT diplomatic_conversation_claims_claimed_by_fkey FOREIGN KEY (organization_id, claimed_by) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE diplomatic_events
ADD FOREIGN KEY (actor_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (target_org_id) REFERENCES organizations ON DELETE CASCADE;
ALTER TABLE diplomatic_health_ratings
ADD FOREIGN KEY (set_by_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (target_org_id) REFERENCES organizations ON DELETE CASCADE;
ALTER TABLE diplomatic_messages
ADD FOREIGN KEY (partner_org_id) REFERENCES organizations ON DELETE CASCADE,
ADD FOREIGN KEY (sender_org_id) REFERENCES organizations ON DELETE CASCADE,
ADD FOREIGN KEY (sender_user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE diplomatic_notes
ADD FOREIGN KEY (author_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (target_org_id) REFERENCES organizations ON DELETE CASCADE;
ALTER TABLE diplomatic_reads
ADD CONSTRAINT diplomatic_reads_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE duty_element_members
ADD CONSTRAINT duty_element_members_element_fkey FOREIGN KEY (organization_id, element_id) REFERENCES duty_elements (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT duty_element_members_shift_fkey FOREIGN KEY (organization_id, shift_id) REFERENCES duty_shifts (organization_id, id) ON DELETE CASCADE;
ALTER TABLE duty_elements
ADD FOREIGN KEY (formed_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (stood_down_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE duty_shifts
ADD FOREIGN KEY (cleared_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE duty_watches
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT duty_watches_holder_fkey FOREIGN KEY (organization_id, holder_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (holder_id);
ALTER TABLE eam_messages
ADD CONSTRAINT eam_messages_head_fk FOREIGN KEY (head_id, organization_id) REFERENCES eam_messages (id, organization_id) ON DELETE CASCADE,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE SET NULL,
ADD CONSTRAINT eam_messages_reach_unit_fk FOREIGN KEY (organization_id, reach_unit_id) REFERENCES units (organization_id, id) ON DELETE SET NULL (reach_unit_id),
ADD FOREIGN KEY (sender_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (stood_down_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE eam_recipients
ADD CONSTRAINT eam_recipients_eam_fk FOREIGN KEY (eam_id, organization_id) REFERENCES eam_messages (id, organization_id) ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE fleet_berths
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (platform_location_id) REFERENCES platform_locations ON DELETE RESTRICT;
ALTER TABLE fleet_bookings
ADD FOREIGN KEY (approved_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (ended_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (user_ship_id) REFERENCES user_ships ON DELETE SET NULL;
ALTER TABLE fleet_diagram_editors
ADD CONSTRAINT fleet_diagram_editors_diagram_fkey FOREIGN KEY (organization_id, diagram_id) REFERENCES fleet_diagrams (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT fleet_diagram_editors_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE fleet_diagram_elements
ADD CONSTRAINT fleet_diagram_elements_diagram_fkey FOREIGN KEY (organization_id, diagram_id) REFERENCES fleet_diagrams (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT fleet_diagram_elements_group_fkey FOREIGN KEY (organization_id, fleet_group_id) REFERENCES fleet_groups (organization_id, id) ON DELETE SET NULL (fleet_group_id);
ALTER TABLE fleet_diagram_nodes
ADD CONSTRAINT fleet_diagram_nodes_diagram_fkey FOREIGN KEY (organization_id, diagram_id) REFERENCES fleet_diagrams (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT fleet_diagram_nodes_element_fkey FOREIGN KEY (organization_id, diagram_id, element_id) REFERENCES fleet_diagram_elements (organization_id, diagram_id, id) ON DELETE SET NULL (element_id),
ADD CONSTRAINT fleet_diagram_nodes_hull_fkey FOREIGN KEY (organization_id, user_ship_id) REFERENCES user_ships (organization_id, id) ON DELETE SET NULL (user_ship_id);
ALTER TABLE fleet_diagrams
ADD CONSTRAINT fleet_diagrams_archived_by_fkey FOREIGN KEY (organization_id, archived_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (archived_by),
ADD CONSTRAINT fleet_diagrams_created_by_fkey FOREIGN KEY (organization_id, created_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (created_by),
ADD CONSTRAINT fleet_diagrams_operation_fkey FOREIGN KEY (organization_id, operation_id) REFERENCES operations (organization_id, id) ON DELETE SET NULL (operation_id),
ADD CONSTRAINT fleet_diagrams_updated_by_fkey FOREIGN KEY (organization_id, updated_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (updated_by);
ALTER TABLE fleet_group_ships
ADD FOREIGN KEY (fleet_group_id) REFERENCES fleet_groups ON DELETE CASCADE,
ADD FOREIGN KEY (user_ship_id) REFERENCES user_ships ON DELETE CASCADE;
ALTER TABLE fleet_groups
ADD FOREIGN KEY (commander_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (parent_id) REFERENCES fleet_groups ON DELETE SET NULL;
ALTER TABLE fleet_hull_events
ADD FOREIGN KEY (actor_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE SET NULL,
ADD FOREIGN KEY (user_ship_id) REFERENCES user_ships ON DELETE CASCADE;
ALTER TABLE fleet_loans
ADD CONSTRAINT fleet_loans_borrower_fkey FOREIGN KEY (organization_id, borrower_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (borrower_user_id),
ADD CONSTRAINT fleet_loans_guest_fkey FOREIGN KEY (borrower_org_id, borrower_guest_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (borrower_guest_user_id),
ADD CONSTRAINT fleet_loans_hull_fkey FOREIGN KEY (organization_id, user_ship_id) REFERENCES user_ships (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT fleet_loans_issued_by_fkey FOREIGN KEY (organization_id, issued_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (issued_by),
ADD CONSTRAINT fleet_loans_returned_by_fkey FOREIGN KEY (organization_id, returned_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (returned_by),
ADD CONSTRAINT fleet_loans_term_fkey FOREIGN KEY (organization_id, alliance_term_id) REFERENCES alliance_terms (organization_id, id) ON DELETE SET NULL (alliance_term_id);
ALTER TABLE fleet_repairs
ADD CONSTRAINT fleet_repairs_account_fkey FOREIGN KEY (organization_id, account_id) REFERENCES treasury_accounts (organization_id, id) ON DELETE SET NULL (account_id),
ADD CONSTRAINT fleet_repairs_assigned_by_fkey FOREIGN KEY (organization_id, assigned_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (assigned_by),
ADD CONSTRAINT fleet_repairs_assignee_fkey FOREIGN KEY (organization_id, assignee_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (assignee_user_id),
ADD CONSTRAINT fleet_repairs_closed_by_fkey FOREIGN KEY (organization_id, closed_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (closed_by),
ADD CONSTRAINT fleet_repairs_hull_fkey FOREIGN KEY (organization_id, user_ship_id) REFERENCES user_ships (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT fleet_repairs_loan_fkey FOREIGN KEY (organization_id, loan_id) REFERENCES fleet_loans (organization_id, id) ON DELETE SET NULL (loan_id),
ADD CONSTRAINT fleet_repairs_names_user_fkey FOREIGN KEY (organization_id, names_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (names_user_id),
ADD CONSTRAINT fleet_repairs_operation_fkey FOREIGN KEY (organization_id, operation_id) REFERENCES operations (organization_id, id) ON DELETE SET NULL (operation_id),
ADD CONSTRAINT fleet_repairs_parts_fkey FOREIGN KEY (organization_id, parts_request_id) REFERENCES warehouse_requests (organization_id, id) ON DELETE SET NULL (parts_request_id),
ADD CONSTRAINT fleet_repairs_raised_by_fkey FOREIGN KEY (organization_id, raised_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (raised_by);
ALTER TABLE government_case_bench
ADD CONSTRAINT government_case_bench_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES government_cases (organization_id, id),
ADD CONSTRAINT government_case_bench_draw_fkey FOREIGN KEY (organization_id, draw_id) REFERENCES government_case_draws (organization_id, id),
ADD CONSTRAINT government_case_bench_holder_fkey FOREIGN KEY (organization_id, holder_id) REFERENCES government_position_holders (organization_id, id),
ADD CONSTRAINT government_case_bench_member_fkey FOREIGN KEY (organization_id, member_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_case_bench_position_fkey FOREIGN KEY (organization_id, position_id) REFERENCES government_positions (organization_id, id);
ALTER TABLE government_case_draws
ADD CONSTRAINT government_case_draws_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES government_cases (organization_id, id);
ALTER TABLE government_case_statements
ADD CONSTRAINT government_case_statements_author_fkey FOREIGN KEY (organization_id, author_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_case_statements_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES government_cases (organization_id, id);
ALTER TABLE government_cases
ADD CONSTRAINT government_cases_accused_fkey FOREIGN KEY (organization_id, accused_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_cases_advocate_fkey FOREIGN KEY (organization_id, advocate_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_cases_appeal_of_fkey FOREIGN KEY (organization_id, appeal_of_judgment_id) REFERENCES government_judgments (organization_id, id),
ADD CONSTRAINT government_cases_called_fkey FOREIGN KEY (organization_id, called_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_cases_conduct_record_fkey FOREIGN KEY (organization_id, conduct_record_id) REFERENCES conduct_records (organization_id, id),
ADD CONSTRAINT government_cases_election_fkey FOREIGN KEY (organization_id, election_id) REFERENCES government_elections (organization_id, id),
ADD CONSTRAINT government_cases_holder_fkey FOREIGN KEY (organization_id, holder_id) REFERENCES government_position_holders (organization_id, id),
ADD CONSTRAINT government_cases_hr_case_fkey FOREIGN KEY (organization_id, hr_case_id) REFERENCES hr_applications (organization_id, id),
ADD CONSTRAINT government_cases_order_fkey FOREIGN KEY (organization_id, order_id) REFERENCES government_orders (organization_id, id),
ADD CONSTRAINT government_cases_other_party_fkey FOREIGN KEY (organization_id, other_party_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_cases_putter_fkey FOREIGN KEY (organization_id, putter_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_cases_referred_by_fkey FOREIGN KEY (organization_id, referred_by_id) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_cases_respondent_fkey FOREIGN KEY (organization_id, respondent_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (respondent_id);
ALTER TABLE government_election_candidates
ADD FOREIGN KEY (election_id) REFERENCES government_elections ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_election_count_seen
ADD CONSTRAINT government_election_count_seen_election_fkey FOREIGN KEY (organization_id, election_id) REFERENCES government_elections (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT government_election_count_seen_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE government_election_voter_registry
ADD FOREIGN KEY (election_id) REFERENCES government_elections ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_election_votes
ADD FOREIGN KEY (candidate_id) REFERENCES government_election_candidates ON DELETE CASCADE,
ADD FOREIGN KEY (election_id) REFERENCES government_elections ON DELETE CASCADE;
ALTER TABLE government_elections
ADD FOREIGN KEY (certified_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (created_by_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (parent_election_id) REFERENCES government_elections ON DELETE SET NULL,
ADD FOREIGN KEY (position_id) REFERENCES government_positions ON DELETE CASCADE;
ALTER TABLE government_judgment_signatures
ADD CONSTRAINT government_judgment_signatures_judgment_fkey FOREIGN KEY (organization_id, judgment_id) REFERENCES government_judgments (organization_id, id),
ADD CONSTRAINT government_judgment_signatures_member_fkey FOREIGN KEY (organization_id, member_id) REFERENCES users (organization_id, id);
ALTER TABLE government_judgments
ADD CONSTRAINT government_judgments_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES government_cases (organization_id, id),
ADD CONSTRAINT government_judgments_drafted_by_fkey FOREIGN KEY (organization_id, drafted_by) REFERENCES users (organization_id, id),
ADD CONSTRAINT government_judgments_replaced_by_fkey FOREIGN KEY (organization_id, replaced_by_judgment_id) REFERENCES government_judgments (organization_id, id);
ALTER TABLE government_legislation
ADD FOREIGN KEY (author_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (parent_legislation_id) REFERENCES government_legislation ON DELETE SET NULL,
ADD FOREIGN KEY (repealed_by_legislation_id) REFERENCES government_legislation ON DELETE SET NULL,
ADD FOREIGN KEY (sponsor_position_id) REFERENCES government_positions ON DELETE SET NULL,
ADD FOREIGN KEY (vetoed_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE government_legislation_comments
ADD FOREIGN KEY (legislation_id) REFERENCES government_legislation ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_legislation_votes
ADD FOREIGN KEY (legislation_id) REFERENCES government_legislation ON DELETE CASCADE,
ADD FOREIGN KEY (position_id) REFERENCES government_positions ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_motion_voter_registry
ADD FOREIGN KEY (motion_id) REFERENCES government_motions ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_motion_votes
ADD FOREIGN KEY (motion_id) REFERENCES government_motions ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_motions
ADD FOREIGN KEY (created_by_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_order_scopes
ADD FOREIGN KEY (order_id) REFERENCES government_orders ON DELETE CASCADE,
ADD FOREIGN KEY (unit_id) REFERENCES units;
ALTER TABLE government_orders
ADD FOREIGN KEY (issuer_position_id) REFERENCES government_positions ON DELETE RESTRICT,
ADD FOREIGN KEY (issuer_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (related_bill_id) REFERENCES government_legislation ON DELETE SET NULL,
ADD FOREIGN KEY (revoked_by_position_id) REFERENCES government_positions ON DELETE SET NULL,
ADD FOREIGN KEY (revoked_by_user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE government_position_holders
ADD FOREIGN KEY (appointed_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (election_id) REFERENCES government_elections ON DELETE SET NULL,
ADD FOREIGN KEY (position_id) REFERENCES government_positions ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE government_positions
ADD FOREIGN KEY (archived_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (branch_id) REFERENCES government_branches ON DELETE SET NULL;
ALTER TABLE help_answer_marks
ADD CONSTRAINT help_answer_marks_member_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE hr_application_logs
ADD CONSTRAINT hr_application_logs_case_fkey FOREIGN KEY (organization_id, application_id) REFERENCES hr_applications (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT hr_application_logs_statement_by_fkey FOREIGN KEY (organization_id, statement_by_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (statement_by_user_id),
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE hr_applications
ADD FOREIGN KEY (assigned_recruiter_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT hr_applications_ban_fkey FOREIGN KEY (organization_id, ban_id) REFERENCES organization_bans (organization_id, id) ON DELETE SET NULL (ban_id),
ADD CONSTRAINT hr_applications_complainant_fkey FOREIGN KEY (organization_id, complainant_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (complainant_user_id),
ADD FOREIGN KEY (decided_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (linked_user_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT hr_applications_sponsor_fkey FOREIGN KEY (organization_id, sponsor_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (sponsor_user_id),
ADD CONSTRAINT hr_applications_stage_fkey FOREIGN KEY (organization_id, stage_id) REFERENCES hr_pipeline_stages (organization_id, id) ON DELETE SET NULL (stage_id),
ADD CONSTRAINT hr_applications_subject_fkey FOREIGN KEY (organization_id, subject_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (subject_user_id),
ADD CONSTRAINT hr_applications_vacancy_fkey FOREIGN KEY (organization_id, vacancy_id) REFERENCES hr_job_postings (organization_id, id) ON DELETE SET NULL (vacancy_id);
ALTER TABLE hr_case_access
ADD FOREIGN KEY (added_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT hr_case_access_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT hr_case_access_member_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (removed_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE hr_case_glass
ADD FOREIGN KEY (actor_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT hr_case_glass_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE CASCADE;
ALTER TABLE hr_case_overrides
ADD CONSTRAINT hr_case_overrides_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE hr_interview_panel
ADD FOREIGN KEY (interview_id) REFERENCES hr_interviews ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE hr_interview_questions
ADD FOREIGN KEY (template_id) REFERENCES hr_interview_templates ON DELETE CASCADE;
ALTER TABLE hr_interview_responses
ADD FOREIGN KEY (interview_id) REFERENCES hr_interviews ON DELETE CASCADE,
ADD FOREIGN KEY (question_id) REFERENCES hr_interview_questions,
ADD FOREIGN KEY (scorer_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE hr_interviews
ADD FOREIGN KEY (application_id) REFERENCES hr_applications ON DELETE CASCADE,
ADD FOREIGN KEY (interviewer_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (template_id) REFERENCES hr_interview_templates;
ALTER TABLE hr_job_applications
ADD FOREIGN KEY (applicant_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (job_id) REFERENCES hr_job_postings ON DELETE CASCADE;
ALTER TABLE hr_job_postings
ADD FOREIGN KEY (created_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (position_id) REFERENCES personnel_positions;
ALTER TABLE hr_onboarding_ticks
ADD CONSTRAINT hr_onboarding_ticks_item_fkey FOREIGN KEY (organization_id, item_id) REFERENCES hr_onboarding_checklist_items (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (ticked_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT hr_onboarding_ticks_track_fkey FOREIGN KEY (organization_id, track_id) REFERENCES hr_onboarding_tracks (organization_id, id) ON DELETE CASCADE;
ALTER TABLE hr_onboarding_tracks
ADD CONSTRAINT hr_onboarding_tracks_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (extended_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT hr_onboarding_tracks_member_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT hr_onboarding_tracks_sponsor_fkey FOREIGN KEY (organization_id, sponsor_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (sponsor_user_id),
ADD FOREIGN KEY (sponsor_set_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (started_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (verdict_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE hr_settings
ADD FOREIGN KEY (updated_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE hr_transfer_requests
ADD CONSTRAINT hr_transfer_requests_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE SET NULL (case_id),
ADD FOREIGN KEY (current_unit_id) REFERENCES units ON DELETE SET NULL,
ADD FOREIGN KEY (gaining_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (losing_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (target_unit_id) REFERENCES units ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE intel_ai_reads
ADD FOREIGN KEY (generated_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_ai_reads_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE CASCADE;
ALTER TABLE intel_bulletin_limiting_markers
ADD FOREIGN KEY (bulletin_id) REFERENCES intel_bulletins ON DELETE CASCADE,
ADD FOREIGN KEY (marker_id) REFERENCES security_limiting_markers ON DELETE CASCADE;
ALTER TABLE intel_bulletins
ADD FOREIGN KEY (created_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (last_renewed_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (source_bulletin_id) REFERENCES intel_bulletins ON DELETE CASCADE,
ADD CONSTRAINT intel_bulletins_source_feed_fkey FOREIGN KEY (organization_id, source_feed_id) REFERENCES trusted_intel_feeds (organization_id, id) ON DELETE SET NULL (source_feed_id),
ADD FOREIGN KEY (source_organization_id) REFERENCES organizations,
ADD CONSTRAINT intel_bulletins_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE SET NULL (subject_id);
ALTER TABLE intel_collection_tasks
ADD FOREIGN KEY (closed_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (platform_location_id) REFERENCES platform_locations ON DELETE RESTRICT,
ADD FOREIGN KEY (posted_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_collection_tasks_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE SET NULL (subject_id);
ALTER TABLE intel_eyes_requests
ADD FOREIGN KEY (answered_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (asked_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (dismissed_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_eyes_requests_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT intel_eyes_requests_task_fkey FOREIGN KEY (organization_id, answer_task_id) REFERENCES intel_collection_tasks (organization_id, id) ON DELETE SET NULL (answer_task_id);
ALTER TABLE intel_report_limiting_markers
ADD FOREIGN KEY (marker_id) REFERENCES security_limiting_markers ON DELETE CASCADE,
ADD FOREIGN KEY (report_id) REFERENCES intel_reports ON DELETE CASCADE;
ALTER TABLE intel_report_questions
ADD FOREIGN KEY (answered_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (asked_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_report_questions_report_id_fkey FOREIGN KEY (organization_id, report_id) REFERENCES intel_reports (organization_id, id) ON DELETE CASCADE;
ALTER TABLE intel_reports
ADD FOREIGN KEY (accepted_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_reports_bulletin_id_fkey FOREIGN KEY (organization_id, bulletin_id) REFERENCES intel_bulletins (organization_id, id) ON DELETE SET NULL (bulletin_id),
ADD FOREIGN KEY (created_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (platform_location_id) REFERENCES platform_locations ON DELETE RESTRICT,
ADD FOREIGN KEY (rejected_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_reports_request_id_fkey FOREIGN KEY (organization_id, request_id) REFERENCES service_requests (organization_id, id) ON DELETE SET NULL (request_id),
ADD FOREIGN KEY (source_feed_id) REFERENCES trusted_intel_feeds,
ADD CONSTRAINT intel_reports_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE SET NULL (subject_id),
ADD CONSTRAINT intel_reports_task_fkey FOREIGN KEY (organization_id, task_id) REFERENCES intel_collection_tasks (organization_id, id) ON DELETE SET NULL (task_id);
ALTER TABLE intel_source_tiers
ADD CONSTRAINT intel_source_tiers_feed_id_fkey FOREIGN KEY (organization_id, feed_id) REFERENCES trusted_intel_feeds (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (set_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE intel_standing_changes
ADD FOREIGN KEY (by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT intel_standing_changes_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE CASCADE;
ALTER TABLE intel_standings
ADD CONSTRAINT intel_standings_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE CASCADE;
ALTER TABLE intel_subjects
ADD FOREIGN KEY (override_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE intel_task_takers
ADD CONSTRAINT intel_task_takers_task_fkey FOREIGN KEY (organization_id, task_id) REFERENCES intel_collection_tasks (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE intel_watch
ADD CONSTRAINT intel_watch_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE locations
ADD FOREIGN KEY (parent_id) REFERENCES locations;
ALTER TABLE logistics_supply_asks
ADD CONSTRAINT logistics_supply_asks_catalog_fkey FOREIGN KEY (qm_catalog_id) REFERENCES quartermaster_catalog ON DELETE CASCADE,
ADD CONSTRAINT logistics_supply_asks_closed_by_fkey FOREIGN KEY (organization_id, closed_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (closed_by),
ADD CONSTRAINT logistics_supply_asks_created_by_fkey FOREIGN KEY (organization_id, created_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (created_by),
ADD CONSTRAINT logistics_supply_asks_era_fkey FOREIGN KEY (era_id) REFERENCES org_eras ON DELETE SET NULL,
ADD CONSTRAINT logistics_supply_asks_location_fkey FOREIGN KEY (organization_id, location_id) REFERENCES quartermaster_locations (organization_id, id),
ADD CONSTRAINT logistics_supply_asks_stock_fkey FOREIGN KEY (organization_id, warehouse_stock_id) REFERENCES warehouse_stock (organization_id, id) ON DELETE CASCADE;
ALTER TABLE logistics_supply_offers
ADD CONSTRAINT logistics_supply_offers_ask_fkey FOREIGN KEY (organization_id, ask_id) REFERENCES logistics_supply_asks (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT logistics_supply_offers_member_fkey FOREIGN KEY (organization_id, member_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (member_id),
ADD CONSTRAINT logistics_supply_offers_received_by_fkey FOREIGN KEY (organization_id, received_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (received_by);
ALTER TABLE marketplace_categories
ADD FOREIGN KEY (parent_id) REFERENCES marketplace_categories ON DELETE CASCADE;
ALTER TABLE marketplace_contract_acts
ADD CONSTRAINT marketplace_contract_acts_actor_fkey FOREIGN KEY (organization_id, actor_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (actor_id),
ADD CONSTRAINT marketplace_contract_acts_contract_fkey FOREIGN KEY (contract_id) REFERENCES marketplace_contracts ON DELETE CASCADE,
ADD CONSTRAINT marketplace_contract_acts_stage_fkey FOREIGN KEY (stage_id) REFERENCES marketplace_contract_milestones ON DELETE SET NULL;
ALTER TABLE marketplace_contract_considerations
ADD FOREIGN KEY (commodity_id) REFERENCES warehouse_platform_commodities ON DELETE SET NULL,
ADD FOREIGN KEY (contract_id) REFERENCES marketplace_contracts ON DELETE CASCADE,
ADD FOREIGN KEY (qm_catalog_id) REFERENCES quartermaster_catalog ON DELETE SET NULL;
ALTER TABLE marketplace_contract_messages
ADD CONSTRAINT marketplace_contract_messages_author_fkey FOREIGN KEY (organization_id, author_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (author_id),
ADD CONSTRAINT marketplace_contract_messages_contract_fkey FOREIGN KEY (contract_id) REFERENCES marketplace_contracts ON DELETE CASCADE;
ALTER TABLE marketplace_contract_milestones
ADD FOREIGN KEY (completed_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (contract_id) REFERENCES marketplace_contracts ON DELETE CASCADE;
ALTER TABLE marketplace_contracts
ADD CONSTRAINT marketplace_contracts_blueprint_fkey FOREIGN KEY (listing_org_id, blueprint_id) REFERENCES blueprints (organization_id, id),
ADD CONSTRAINT marketplace_contracts_buyer_account_fkey FOREIGN KEY (buyer_org_id, buyer_account_id) REFERENCES treasury_accounts (organization_id, id),
ADD CONSTRAINT marketplace_contracts_buyer_id_fkey FOREIGN KEY (buyer_org_id, buyer_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (buyer_id),
ADD FOREIGN KEY (buyer_org_id) REFERENCES organizations ON DELETE SET NULL (buyer_org_id),
ADD CONSTRAINT marketplace_contracts_listing_id_fkey FOREIGN KEY (listing_org_id, listing_id) REFERENCES marketplace_listings (organization_id, id) ON DELETE SET NULL (listing_id),
ADD CONSTRAINT marketplace_contracts_listing_org_fkey FOREIGN KEY (listing_org_id) REFERENCES organizations ON DELETE SET NULL (listing_org_id),
ADD FOREIGN KEY (proposed_by_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT marketplace_contracts_qm_inventory_fkey FOREIGN KEY (listing_org_id, qm_inventory_id) REFERENCES quartermaster_inventory (organization_id, id),
ADD CONSTRAINT marketplace_contracts_seller_account_fkey FOREIGN KEY (seller_org_id, seller_account_id) REFERENCES treasury_accounts (organization_id, id),
ADD CONSTRAINT marketplace_contracts_seller_id_fkey FOREIGN KEY (seller_org_id, seller_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (seller_id),
ADD FOREIGN KEY (seller_org_id) REFERENCES organizations ON DELETE SET NULL (seller_org_id),
ADD FOREIGN KEY (warehouse_stock_id) REFERENCES warehouse_stock ON DELETE SET NULL;
ALTER TABLE marketplace_listing_considerations
ADD FOREIGN KEY (commodity_id) REFERENCES warehouse_platform_commodities ON DELETE SET NULL,
ADD FOREIGN KEY (listing_id) REFERENCES marketplace_listings ON DELETE CASCADE,
ADD FOREIGN KEY (qm_catalog_id) REFERENCES quartermaster_catalog ON DELETE SET NULL;
ALTER TABLE marketplace_listings
ADD CONSTRAINT marketplace_listings_account_fkey FOREIGN KEY (organization_id, account_id) REFERENCES treasury_accounts (organization_id, id),
ADD CONSTRAINT marketplace_listings_blueprint_fkey FOREIGN KEY (organization_id, blueprint_id) REFERENCES blueprints (organization_id, id),
ADD FOREIGN KEY (category_id) REFERENCES marketplace_categories ON DELETE SET NULL,
ADD CONSTRAINT marketplace_listings_listed_by_fkey FOREIGN KEY (organization_id, listed_by_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (listed_by_id),
ADD CONSTRAINT marketplace_listings_platform_location_fkey FOREIGN KEY (platform_location_id) REFERENCES platform_locations ON DELETE RESTRICT,
ADD CONSTRAINT marketplace_listings_qm_inventory_fkey FOREIGN KEY (organization_id, qm_inventory_id) REFERENCES quartermaster_inventory (organization_id, id),
ADD FOREIGN KEY (seller_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (warehouse_stock_id) REFERENCES warehouse_stock ON DELETE SET NULL;
ALTER TABLE marketplace_ratings
ADD FOREIGN KEY (contract_id) REFERENCES marketplace_contracts ON DELETE CASCADE,
ADD FOREIGN KEY (ratee_id) REFERENCES users ON DELETE SET NULL (ratee_id),
ADD CONSTRAINT marketplace_ratings_ratee_org_fkey FOREIGN KEY (ratee_org_id) REFERENCES organizations ON DELETE CASCADE,
ADD FOREIGN KEY (rater_id) REFERENCES users ON DELETE SET NULL (rater_id);
ALTER TABLE marketplace_reports
ADD FOREIGN KEY (contract_id) REFERENCES marketplace_contracts ON DELETE CASCADE,
ADD CONSTRAINT marketplace_reports_decided_by_fkey FOREIGN KEY (listing_org_id, decided_by_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (decided_by_user_id),
ADD CONSTRAINT marketplace_reports_escalated_by_fkey FOREIGN KEY (listing_org_id, escalated_by_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (escalated_by_user_id),
ADD CONSTRAINT marketplace_reports_listing_id_fkey FOREIGN KEY (listing_org_id, listing_id) REFERENCES marketplace_listings (organization_id, id),
ADD CONSTRAINT marketplace_reports_listing_org_fkey FOREIGN KEY (listing_org_id) REFERENCES organizations ON DELETE CASCADE,
ADD CONSTRAINT marketplace_reports_reporter_id_fkey FOREIGN KEY (reporter_org_id, reporter_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (reporter_id),
ADD FOREIGN KEY (reporter_org_id) REFERENCES organizations ON DELETE SET NULL (reporter_org_id);
ALTER TABLE member_absences
ADD FOREIGN KEY (ended_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT member_absences_member_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE member_profiles
ADD FOREIGN KEY (updated_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE member_record_events
ADD FOREIGN KEY (actor_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE member_suspensions
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (lifted_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT member_suspensions_member_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE mirrored_operation_participation
ADD FOREIGN KEY (mirror_op_id) REFERENCES mirrored_operations ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE mirrored_operations
ADD FOREIGN KEY (host_peer_id) REFERENCES alliance_peers ON DELETE CASCADE;
ALTER TABLE notification_digest_subscriptions
ADD CONSTRAINT notification_digest_subscriptions_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE notification_preferences
ADD CONSTRAINT notification_preferences_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE notification_push_holds
ADD CONSTRAINT notification_push_holds_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE notifications
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE office_grant_policy
ADD FOREIGN KEY (updated_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE operation_aar_entries
ADD FOREIGN KEY (assignee_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (author_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (done_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_alerts
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_allied_orgs
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_allied_participants
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (peer_id) REFERENCES alliance_peers ON DELETE CASCADE;
ALTER TABLE operation_award_nominations
ADD CONSTRAINT operation_award_nominations_decided_by_fkey FOREIGN KEY (organization_id, decided_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (decided_by),
ADD CONSTRAINT operation_award_nominations_member_fkey FOREIGN KEY (organization_id, member_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (member_id),
ADD CONSTRAINT operation_award_nominations_nominated_by_fkey FOREIGN KEY (organization_id, nominated_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (nominated_by),
ADD CONSTRAINT operation_award_nominations_operation_fkey FOREIGN KEY (organization_id, operation_id) REFERENCES operations (organization_id, id) ON DELETE CASCADE;
ALTER TABLE operation_board_elements
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_command_nodes
ADD FOREIGN KEY (assigned_unit_id) REFERENCES units ON DELETE SET NULL,
ADD FOREIGN KEY (assigned_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (fleet_group_id) REFERENCES fleet_groups ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (parent_id) REFERENCES operation_command_nodes ON DELETE CASCADE;
ALTER TABLE operation_comms_record
ADD CONSTRAINT operation_comms_record_actor_id_fkey FOREIGN KEY (organization_id, actor_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (actor_id),
ADD CONSTRAINT operation_comms_record_operation_id_fkey FOREIGN KEY (organization_id, operation_id) REFERENCES operations (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT operation_comms_record_subject_id_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (subject_id);
ALTER TABLE operation_federated_orgs
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (peer_id) REFERENCES alliance_peers ON DELETE CASCADE;
ALTER TABLE operation_grants
ADD FOREIGN KEY (granted_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE operation_guest_certifications
ADD CONSTRAINT operation_guest_certifications_operation_fkey FOREIGN KEY (organization_id, operation_id) REFERENCES operations (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT operation_guest_certifications_shared_fkey FOREIGN KEY (ally_org_id, certification_id) REFERENCES alliance_shared_certifications ON DELETE CASCADE;
ALTER TABLE operation_intents
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE operation_limiting_markers
ADD FOREIGN KEY (marker_id) REFERENCES security_limiting_markers ON DELETE CASCADE,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_locations
ADD FOREIGN KEY (location_id) REFERENCES locations ON DELETE CASCADE,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_log_entries
ADD FOREIGN KEY (author_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_logistics
ADD FOREIGN KEY (fulfilled_by_org_id) REFERENCES organizations ON DELETE SET NULL,
ADD FOREIGN KEY (fulfilled_by_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_participants
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (payout_paid_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (ship_id) REFERENCES platform_ships,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (user_ship_id) REFERENCES user_ships ON DELETE SET NULL;
ALTER TABLE operation_phases
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_reminders
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE;
ALTER TABLE operation_schedule_entries
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (phase_id) REFERENCES operation_phases ON DELETE SET NULL;
ALTER TABLE operation_seat_events
ADD FOREIGN KEY (actor_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (slot_id) REFERENCES operation_ship_slots ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE operation_series
ADD CONSTRAINT operation_series_created_by_fkey FOREIGN KEY (organization_id, created_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (created_by),
ADD CONSTRAINT operation_series_stopped_by_fkey FOREIGN KEY (organization_id, stopped_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (stopped_by);
ALTER TABLE operation_ship_slots
ADD FOREIGN KEY (fleet_booking_id) REFERENCES fleet_bookings ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (parent_slot_id) REFERENCES operation_ship_slots ON DELETE CASCADE,
ADD FOREIGN KEY (required_certification_id) REFERENCES certifications ON DELETE SET NULL,
ADD FOREIGN KEY (ship_id) REFERENCES platform_ships ON DELETE SET NULL;
ALTER TABLE operation_slot_assignments
ADD FOREIGN KEY (assigned_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (slot_id) REFERENCES operation_ship_slots ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (user_ship_id) REFERENCES user_ships ON DELETE SET NULL;
ALTER TABLE operation_tasks
ADD FOREIGN KEY (assigned_unit_id) REFERENCES units ON DELETE SET NULL,
ADD FOREIGN KEY (assigned_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE CASCADE,
ADD FOREIGN KEY (phase_id) REFERENCES operation_phases ON DELETE SET NULL;
ALTER TABLE operation_templates
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE operations
ADD FOREIGN KEY (aar_submitted_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (location_id) REFERENCES locations,
ADD FOREIGN KEY (owner_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT operations_series_fkey FOREIGN KEY (organization_id, series_id) REFERENCES operation_series (organization_id, id) ON DELETE SET NULL (series_id),
ADD FOREIGN KEY (settled_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (unit_id) REFERENCES units ON DELETE SET NULL;
ALTER TABLE org_alliances
ADD CONSTRAINT org_alliances_ally_asked_by_fkey FOREIGN KEY (ally_asked_by, ally_asked_by_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (ally_asked_by_user_id),
ADD FOREIGN KEY (initiated_by) REFERENCES organizations,
ADD FOREIGN KEY (org_a_api_key_id) REFERENCES api_keys ON DELETE SET NULL,
ADD FOREIGN KEY (org_a_feed_id) REFERENCES trusted_intel_feeds ON DELETE SET NULL,
ADD FOREIGN KEY (org_a_id) REFERENCES organizations ON DELETE CASCADE,
ADD FOREIGN KEY (org_b_api_key_id) REFERENCES api_keys ON DELETE SET NULL,
ADD FOREIGN KEY (org_b_feed_id) REFERENCES trusted_intel_feeds ON DELETE SET NULL,
ADD FOREIGN KEY (org_b_id) REFERENCES organizations ON DELETE CASCADE,
ADD CONSTRAINT org_alliances_sent_by_fkey FOREIGN KEY (initiated_by, sent_by_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (sent_by_user_id);
ALTER TABLE org_eras
ADD FOREIGN KEY (reversed_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (started_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE org_event_answers
ADD CONSTRAINT org_event_answers_event_fkey FOREIGN KEY (organization_id, event_id) REFERENCES org_events (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT org_event_answers_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE org_events
ADD CONSTRAINT org_events_cancelled_by_fkey FOREIGN KEY (organization_id, cancelled_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (cancelled_by),
ADD FOREIGN KEY (era_id) REFERENCES org_eras ON DELETE CASCADE,
ADD CONSTRAINT org_events_posted_by_fkey FOREIGN KEY (organization_id, posted_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (posted_by),
ADD CONSTRAINT org_events_unit_fkey FOREIGN KEY (organization_id, unit_id) REFERENCES units (organization_id, id) ON DELETE CASCADE;
ALTER TABLE org_released_subscriptions
ADD FOREIGN KEY (owner_id) REFERENCES platform_users ON DELETE CASCADE;
ALTER TABLE org_setup_answers
ADD FOREIGN KEY (answered_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE org_transfer_requests
ADD FOREIGN KEY (from_user_id) REFERENCES platform_users ON DELETE CASCADE,
ADD FOREIGN KEY (to_user_id) REFERENCES platform_users ON DELETE CASCADE;
ALTER TABLE organization_ban_appeals
ADD FOREIGN KEY (ban_id) REFERENCES organization_bans ON DELETE CASCADE,
ADD CONSTRAINT organization_ban_appeals_case_fkey FOREIGN KEY (organization_id, case_id) REFERENCES hr_applications (organization_id, id) ON DELETE SET NULL (case_id),
ADD FOREIGN KEY (reviewed_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE organization_bans
ADD FOREIGN KEY (banned_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (lifted_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE organizations
ADD FOREIGN KEY (owner_id) REFERENCES platform_users ON DELETE SET NULL,
ADD FOREIGN KEY (previous_owner_id) REFERENCES platform_users ON DELETE SET NULL;
ALTER TABLE personnel_positions
ADD FOREIGN KEY (min_rank_id) REFERENCES ranks ON DELETE RESTRICT,
ADD FOREIGN KEY (unit_id) REFERENCES units ON DELETE SET NULL;
ALTER TABLE platform_announcements
ADD FOREIGN KEY (resolves_id) REFERENCES platform_announcements ON DELETE SET NULL;
ALTER TABLE platform_locations
ADD FOREIGN KEY (parent_id) REFERENCES platform_locations ON DELETE SET NULL,
ADD FOREIGN KEY (star_system_id) REFERENCES platform_locations ON DELETE CASCADE;
ALTER TABLE position_requirements
ADD FOREIGN KEY (certification_id) REFERENCES certifications ON DELETE RESTRICT,
ADD FOREIGN KEY (position_id) REFERENCES personnel_positions ON DELETE CASCADE,
ADD FOREIGN KEY (specialisation_id) REFERENCES specialization_tags ON DELETE RESTRICT;
ALTER TABLE push_subscriptions
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE qm_unit_ask_lines
ADD CONSTRAINT qm_unit_ask_lines_ask_fkey FOREIGN KEY (organization_id, ask_id) REFERENCES qm_unit_asks (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT qm_unit_ask_lines_inventory_fkey FOREIGN KEY (organization_id, inventory_id) REFERENCES quartermaster_inventory (organization_id, id);
ALTER TABLE qm_unit_asks
ADD CONSTRAINT qm_unit_asks_decided_by_fkey FOREIGN KEY (organization_id, decided_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (decided_by),
ADD CONSTRAINT qm_unit_asks_operation_fkey FOREIGN KEY (organization_id, operation_uuid) REFERENCES operations (organization_id, id) ON DELETE SET NULL (operation_uuid),
ADD CONSTRAINT qm_unit_asks_requested_by_fkey FOREIGN KEY (organization_id, requested_by_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (requested_by_user_id),
ADD CONSTRAINT qm_unit_asks_unit_fkey FOREIGN KEY (organization_id, unit_id) REFERENCES units (organization_id, id) ON DELETE CASCADE;
ALTER TABLE quartermaster_catalog
ADD FOREIGN KEY (platform_category_id) REFERENCES quartermaster_platform_categories ON DELETE SET NULL;
ALTER TABLE quartermaster_inventory
ADD FOREIGN KEY (catalog_id) REFERENCES quartermaster_catalog ON DELETE SET NULL,
ADD FOREIGN KEY (location_id) REFERENCES quartermaster_locations ON DELETE SET NULL;
ALTER TABLE quartermaster_inventory_movements
ADD CONSTRAINT qm_movements_related_issuance_fk FOREIGN KEY (related_issuance_id) REFERENCES quartermaster_issuances ON DELETE SET NULL,
ADD FOREIGN KEY (actor_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (era_id) REFERENCES org_eras ON DELETE RESTRICT,
ADD FOREIGN KEY (inventory_id) REFERENCES quartermaster_inventory ON DELETE RESTRICT,
ADD CONSTRAINT quartermaster_inventory_movements_related_contract_fkey FOREIGN KEY (related_contract_id) REFERENCES marketplace_contracts ON DELETE SET NULL,
ADD CONSTRAINT quartermaster_inventory_movements_related_stage_fkey FOREIGN KEY (related_stage_id) REFERENCES marketplace_contract_milestones ON DELETE SET NULL;
ALTER TABLE quartermaster_issuances
ADD CONSTRAINT quartermaster_issuances_blueprint_request_fkey FOREIGN KEY (organization_id, blueprint_request_id) REFERENCES blueprint_requests (organization_id, id) ON DELETE SET NULL (blueprint_request_id),
ADD FOREIGN KEY (closed_by_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (inventory_id) REFERENCES quartermaster_inventory ON DELETE RESTRICT,
ADD FOREIGN KEY (issued_by_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (issued_to_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (operation_uuid) REFERENCES operations ON DELETE SET NULL,
ADD FOREIGN KEY (requested_by_user_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT quartermaster_issuances_unit_ask_fkey FOREIGN KEY (organization_id, unit_ask_id) REFERENCES qm_unit_asks (organization_id, id) ON DELETE SET NULL (unit_ask_id),
ADD FOREIGN KEY (wiped_era_id) REFERENCES org_eras ON DELETE RESTRICT;
ALTER TABLE quartermaster_levels
ADD FOREIGN KEY (catalog_id) REFERENCES quartermaster_catalog ON DELETE RESTRICT,
ADD FOREIGN KEY (location_id) REFERENCES quartermaster_locations ON DELETE RESTRICT,
ADD FOREIGN KEY (set_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE quartermaster_locations
ADD FOREIGN KEY (archived_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (parent_id) REFERENCES quartermaster_locations ON DELETE SET NULL,
ADD FOREIGN KEY (platform_location_id) REFERENCES platform_locations ON DELETE RESTRICT,
ADD CONSTRAINT quartermaster_locations_user_ship_fkey FOREIGN KEY (organization_id, user_ship_id) REFERENCES user_ships (organization_id, id) ON DELETE SET NULL (user_ship_id);
ALTER TABLE rank_mappings
ADD FOREIGN KEY (rank_id) REFERENCES ranks,
ADD FOREIGN KEY (role_id) REFERENCES roles,
ADD FOREIGN KEY (written_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE reputation_history
ADD FOREIGN KEY (admin_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE request_responders
ADD CONSTRAINT request_responders_element_fkey FOREIGN KEY (element_id) REFERENCES duty_elements ON DELETE SET NULL,
ADD FOREIGN KEY (request_id) REFERENCES service_requests ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE role_permissions
ADD FOREIGN KEY (permission_id) REFERENCES permissions ON DELETE CASCADE,
ADD FOREIGN KEY (role_id) REFERENCES roles ON DELETE CASCADE;
ALTER TABLE sanction_actions
ADD FOREIGN KEY (answered_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT sanction_actions_conduct_fkey FOREIGN KEY (organization_id, conduct_id) REFERENCES conduct_records (organization_id, id) ON DELETE SET NULL (conduct_id),
ADD FOREIGN KEY (created_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT sanction_actions_election_fkey FOREIGN KEY (organization_id, election_id) REFERENCES government_elections (organization_id, id),
ADD CONSTRAINT sanction_actions_holder_fkey FOREIGN KEY (organization_id, holder_id) REFERENCES government_position_holders (organization_id, id) ON DELETE SET NULL (holder_id),
ADD CONSTRAINT sanction_actions_hr_case_fkey FOREIGN KEY (organization_id, hr_case_id) REFERENCES hr_applications (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT sanction_actions_judgment_fkey FOREIGN KEY (organization_id, judgment_id) REFERENCES government_judgments (organization_id, id),
ADD CONSTRAINT sanction_actions_order_fkey FOREIGN KEY (organization_id, order_id) REFERENCES government_orders (organization_id, id),
ADD CONSTRAINT sanction_actions_suspension_fkey FOREIGN KEY (organization_id, suspension_id) REFERENCES member_suspensions (organization_id, id) ON DELETE SET NULL (suspension_id),
ADD CONSTRAINT sanction_actions_target_fkey FOREIGN KEY (organization_id, target_user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT sanction_actions_transfer_case_fkey FOREIGN KEY (organization_id, transfer_case_id) REFERENCES hr_applications (organization_id, id) ON DELETE SET NULL (transfer_case_id),
ADD CONSTRAINT sanction_actions_undoes_fkey FOREIGN KEY (organization_id, undoes_action_id) REFERENCES sanction_actions (organization_id, id) ON DELETE SET NULL (undoes_action_id);
ALTER TABLE service_requests
ADD FOREIGN KEY (client_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (lead_responder_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (operation_id) REFERENCES operations ON DELETE SET NULL;
ALTER TABLE status_history
ADD FOREIGN KEY (request_id) REFERENCES service_requests ON DELETE CASCADE,
ADD FOREIGN KEY (updated_by) REFERENCES users ON DELETE SET NULL;
ALTER TABLE support_report_events
ADD CONSTRAINT support_report_events_actor_fkey FOREIGN KEY (organization_id, actor_user_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (actor_user_id),
ADD CONSTRAINT support_report_events_report_fkey FOREIGN KEY (organization_id, report_id) REFERENCES support_reports (organization_id, id) ON DELETE CASCADE;
ALTER TABLE support_reports
ADD CONSTRAINT support_reports_escalated_by_fkey FOREIGN KEY (organization_id, escalated_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (escalated_by),
ADD CONSTRAINT support_reports_merged_into_fkey FOREIGN KEY (organization_id, merged_into) REFERENCES support_reports (organization_id, id) ON DELETE SET NULL (merged_into),
ADD CONSTRAINT support_reports_reporter_fkey FOREIGN KEY (organization_id, reporter_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (reporter_id),
ADD FOREIGN KEY (thread_id) REFERENCES support_threads ON DELETE SET NULL;
ALTER TABLE support_threads
ADD FOREIGN KEY (roadmap_item_id) REFERENCES platform_roadmap_items ON DELETE SET NULL;
ALTER TABLE support_voices
ADD CONSTRAINT support_voices_member_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE,
ADD FOREIGN KEY (thread_id) REFERENCES support_threads ON DELETE CASCADE;
ALTER TABLE treasury_ledger_entries
ADD FOREIGN KEY (account_id) REFERENCES treasury_accounts ON DELETE RESTRICT,
ADD FOREIGN KEY (approved_by_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (counterparty_user_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (created_by_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (operation_uuid) REFERENCES operations ON DELETE SET NULL,
ADD FOREIGN KEY (related_entry_id) REFERENCES treasury_ledger_entries ON DELETE RESTRICT;
ALTER TABLE treasury_statements
ADD CONSTRAINT treasury_statements_closed_by_fkey FOREIGN KEY (organization_id, closed_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (closed_by),
ADD CONSTRAINT treasury_statements_correction_account_fkey FOREIGN KEY (organization_id, correction_account_id) REFERENCES treasury_accounts (organization_id, id),
ADD CONSTRAINT treasury_statements_correction_entry_fkey FOREIGN KEY (organization_id, correction_entry_id) REFERENCES treasury_ledger_entries (organization_id, id),
ADD CONSTRAINT treasury_statements_filed_by_fkey FOREIGN KEY (organization_id, filed_by) REFERENCES users (organization_id, id) ON DELETE SET NULL (filed_by);
ALTER TABLE unit_posts
ADD FOREIGN KEY (author_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (unit_id) REFERENCES units ON DELETE CASCADE;
ALTER TABLE units
ADD FOREIGN KEY (parent_unit_id) REFERENCES units;
ALTER TABLE user_certifications
ADD FOREIGN KEY (awarded_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (certification_id) REFERENCES certifications ON DELETE CASCADE,
ADD FOREIGN KEY (reviewed_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE user_commendations
ADD FOREIGN KEY (awarded_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (commendation_id) REFERENCES commendations ON DELETE CASCADE,
ADD FOREIGN KEY (operation_uuid) REFERENCES operations ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE user_hr_position_history
ADD FOREIGN KEY (assigned_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (position_id) REFERENCES personnel_positions ON DELETE SET NULL,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE user_limiting_markers
ADD FOREIGN KEY (marker_id) REFERENCES security_limiting_markers ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE user_presence
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE user_ships
ADD FOREIGN KEY (archived_by) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT user_ships_berth_fkey FOREIGN KEY (organization_id, berth_id) REFERENCES fleet_berths (organization_id, id) ON DELETE SET NULL (berth_id),
ADD FOREIGN KEY (ship_id) REFERENCES platform_ships ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE user_specializations
ADD FOREIGN KEY (specialization_id) REFERENCES specialization_tags ON DELETE CASCADE,
ADD FOREIGN KEY (user_id) REFERENCES users ON DELETE CASCADE;
ALTER TABLE users
ADD FOREIGN KEY (clearance_level_id) REFERENCES security_clearances,
ADD FOREIGN KEY (departed_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (position_id) REFERENCES personnel_positions,
ADD FOREIGN KEY (rank_id) REFERENCES ranks,
ADD FOREIGN KEY (role_id) REFERENCES roles,
ADD FOREIGN KEY (secondary_position_id) REFERENCES personnel_positions,
ADD FOREIGN KEY (unit_id) REFERENCES units;
ALTER TABLE warehouse_catalog
ADD FOREIGN KEY (platform_commodity_id) REFERENCES warehouse_platform_commodities ON DELETE RESTRICT;
ALTER TABLE warehouse_movements
ADD FOREIGN KEY (actor_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (era_id) REFERENCES org_eras ON DELETE RESTRICT,
ADD FOREIGN KEY (related_contract_id) REFERENCES marketplace_contracts ON DELETE SET NULL,
ADD FOREIGN KEY (related_movement_id) REFERENCES warehouse_movements ON DELETE SET NULL,
ADD CONSTRAINT warehouse_movements_related_request_fk FOREIGN KEY (related_request_id) REFERENCES warehouse_requests ON DELETE SET NULL,
ADD CONSTRAINT warehouse_movements_related_stage_fkey FOREIGN KEY (related_stage_id) REFERENCES marketplace_contract_milestones ON DELETE SET NULL,
ADD FOREIGN KEY (stock_id) REFERENCES warehouse_stock ON DELETE RESTRICT;
ALTER TABLE warehouse_platform_commodities
ADD FOREIGN KEY (platform_category_id) REFERENCES warehouse_platform_categories ON DELETE SET NULL;
ALTER TABLE warehouse_requests
ADD CONSTRAINT warehouse_requests_alliance_term_fkey FOREIGN KEY (organization_id, alliance_term_id, requester_org_id) REFERENCES alliance_terms (organization_id, id, partner_org_id) ON DELETE SET NULL (alliance_term_id),
ADD FOREIGN KEY (approved_by_user_id) REFERENCES users ON DELETE SET NULL,
ADD CONSTRAINT warehouse_requests_blueprint_request_fkey FOREIGN KEY (organization_id, blueprint_request_id) REFERENCES blueprint_requests (organization_id, id) ON DELETE SET NULL (blueprint_request_id),
ADD FOREIGN KEY (fulfilled_movement_id) REFERENCES warehouse_movements ON DELETE SET NULL,
ADD FOREIGN KEY (requested_by_user_id) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (stock_id) REFERENCES warehouse_stock ON DELETE RESTRICT;
ALTER TABLE warehouse_stock
ADD FOREIGN KEY (catalog_id) REFERENCES warehouse_catalog ON DELETE RESTRICT,
ADD FOREIGN KEY (location_id) REFERENCES quartermaster_locations ON DELETE RESTRICT,
ADD FOREIGN KEY (min_level_set_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE warrant_limiting_markers
ADD CONSTRAINT warrant_limiting_markers_marker_id_fkey FOREIGN KEY (organization_id, marker_id) REFERENCES security_limiting_markers (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT warrant_limiting_markers_warrant_id_fkey FOREIGN KEY (organization_id, warrant_id) REFERENCES warrants (organization_id, id) ON DELETE CASCADE;
ALTER TABLE warrant_notes
ADD FOREIGN KEY (author_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (warrant_id) REFERENCES warrants ON DELETE CASCADE;
ALTER TABLE warrants
ADD FOREIGN KEY (claimed_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (closed_by) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (issued_by) REFERENCES users ON DELETE CASCADE,
ADD FOREIGN KEY (source_feed_id) REFERENCES trusted_intel_feeds,
ADD CONSTRAINT warrants_subject_fkey FOREIGN KEY (organization_id, subject_id) REFERENCES intel_subjects (organization_id, id) ON DELETE SET NULL (subject_id);
ALTER TABLE wiki_page_contributors
ADD CONSTRAINT wiki_page_contributors_page_fkey FOREIGN KEY (organization_id, page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT wiki_page_contributors_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE wiki_page_drafts
ADD CONSTRAINT wiki_page_drafts_page_fkey FOREIGN KEY (organization_id, page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT wiki_page_drafts_parent_fkey FOREIGN KEY (organization_id, parent_page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE SET NULL (parent_page_id),
ADD CONSTRAINT wiki_page_drafts_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE wiki_page_edit_claims
ADD CONSTRAINT wiki_page_edit_claims_page_fkey FOREIGN KEY (organization_id, page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT wiki_page_edit_claims_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE wiki_page_limiting_markers
ADD FOREIGN KEY (marker_id) REFERENCES security_limiting_markers ON DELETE CASCADE,
ADD FOREIGN KEY (page_id) REFERENCES wiki_pages ON DELETE CASCADE;
ALTER TABLE wiki_page_links
ADD CONSTRAINT wiki_page_links_from_page_fkey FOREIGN KEY (organization_id, from_page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE;
ALTER TABLE wiki_page_marks
ADD CONSTRAINT wiki_page_marks_page_fkey FOREIGN KEY (organization_id, page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT wiki_page_marks_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
ALTER TABLE wiki_page_sections
ADD CONSTRAINT wiki_page_sections_page_fkey FOREIGN KEY (organization_id, page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE;
ALTER TABLE wiki_pages
ADD CONSTRAINT wiki_pages_checked_by_id_fkey FOREIGN KEY (organization_id, checked_by_id) REFERENCES users (organization_id, id) ON DELETE SET NULL (checked_by_id),
ADD FOREIGN KEY (created_by_id) REFERENCES users ON DELETE SET NULL,
ADD FOREIGN KEY (parent_page_id) REFERENCES wiki_pages ON DELETE SET NULL,
ADD FOREIGN KEY (updated_by_id) REFERENCES users ON DELETE SET NULL;
ALTER TABLE wiki_path_progress
ADD CONSTRAINT wiki_path_progress_path_fkey FOREIGN KEY (organization_id, path_page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT wiki_path_progress_step_fkey FOREIGN KEY (organization_id, step_page_id) REFERENCES wiki_pages (organization_id, id) ON DELETE CASCADE,
ADD CONSTRAINT wiki_path_progress_user_fkey FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id) ON DELETE CASCADE;
EXCEPTION WHEN integrity_constraint_violation OR duplicate_table OR duplicate_object OR program_limit_exceeded THEN
 GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE, v_table = TABLE_NAME, v_rule = CONSTRAINT_NAME, v_detail = PG_EXCEPTION_DETAIL, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
 IF v_code = '23514' THEN
  FOREACH v_line IN ARRAY string_to_array(v_ctx, chr(10)) LOOP
   v_expr := (regexp_match(v_line, '^ADD (?:CONSTRAINT \S+ )?CHECK (\(.*\)),?;?"?$'))[1];
   IF v_expr IS NOT NULL AND v_row IS NULL THEN
    EXECUTE format('SELECT to_jsonb(x) FROM public.%I x WHERE NOT %s LIMIT 1', v_table, v_expr) INTO v_row;
    IF v_row IS NOT NULL THEN v_detail := 'It asks for: ' || v_expr; END IF;
   END IF;
  END LOOP;
  RAISE EXCEPTION 'A row of the table "%"% does not fit version 16. %. Change that row and run this again. Nothing was changed.', v_table,
   coalesce(' (id ' || (v_row ->> 'id') || ')', ''), left(coalesce(v_detail, v_msg), 500);
 END IF;
 RAISE EXCEPTION 'Something in the table "%" does not fit version 16: %. % Change it and run this again. Nothing was changed.', coalesce(nullif(v_table, ''), '?'), v_msg, left(coalesce(v_detail, ''), 500);
END $rules$;

-- Every row belongs to the organisation
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY string_to_array(regexp_replace('academy_course_requirements academy_course_reviews academy_course_watches academy_courses academy_enrollment_requests academy_enrollments
academy_lesson_notes academy_lesson_outcomes academy_sessions access_asks alliance_member_lines alliance_partner_clients alliance_peer_directory_cache
alliance_peers alliance_records_deleted alliance_share_ledger alliance_shared_certifications alliance_sharing alliance_term_pages
alliance_term_stockrooms alliance_terms announcements api_keys blueprint_materials blueprint_requests blueprints bot_interaction_claims certifications
clearance_history commendations comms_discord_links comms_discord_voice comms_log comms_log_sessions comms_moves comms_net_access comms_net_calls
comms_nets comms_voice_leases conduct_records diplomatic_conversation_claims diplomatic_events diplomatic_health_ratings diplomatic_messages
diplomatic_notes diplomatic_reads dossier_summaries duty_element_members duty_elements duty_shifts duty_watches eam_messages eam_recipients
external_tools fleet_berths fleet_bookings fleet_diagram_editors fleet_diagram_elements fleet_diagram_nodes fleet_diagrams fleet_groups
fleet_hull_events fleet_loans fleet_repairs government_branches government_case_bench government_case_draws government_case_statements
government_cases government_clock government_configs government_election_candidates government_election_count_seen government_election_voter_registry
government_election_votes government_elections government_judgment_signatures government_judgments government_legislation
government_legislation_comments government_legislation_votes government_motion_voter_registry government_motion_votes government_motions
government_order_scopes government_orders government_position_holders government_positions help_answer_marks hr_applications hr_case_access
hr_case_glass hr_case_overrides hr_interview_templates hr_job_postings hr_onboarding_checklist_items hr_onboarding_ticks hr_onboarding_tracks
hr_pipeline_stages hr_settings hr_transfer_requests intel_ai_reads intel_bulletins intel_clock intel_collection_tasks intel_eyes_requests
intel_report_questions intel_reports intel_source_tiers intel_standing_changes intel_standings intel_subjects intel_task_takers intel_watch locations
logistics_supply_asks logistics_supply_offers marketplace_contract_acts marketplace_contract_messages marketplace_listings member_absences
member_profiles member_record_events member_suspensions mirrored_operation_participation mirrored_operations notification_digest_subscriptions
notification_preferences notification_push_holds notifications office_grant_policy operation_allied_orgs operation_allied_participants
operation_award_nominations operation_comms_record operation_federated_orgs operation_grants operation_guest_certifications operation_intents
operation_seat_events operation_series operation_templates operations org_audit_log org_directory_profiles org_eras org_event_answers org_events
org_released_subscriptions org_secrets org_setup_answers org_transfer_requests organization_ban_appeals organization_bans personnel_positions
position_requirements qm_unit_ask_lines qm_unit_asks quartermaster_catalog quartermaster_inventory quartermaster_inventory_movements
quartermaster_issuances quartermaster_levels quartermaster_locations radio_channels rank_mappings ranks release_notices reputation_history roles
sanction_actions security_clearances security_limiting_markers service_requests service_types settings specialization_tags support_report_events
support_reports support_voices sweep_actions synced_discord_roles treasury_accounts treasury_ledger_entries treasury_statements trusted_intel_feeds
units user_hr_position_history user_presence user_ships users warehouse_catalog warehouse_movements warehouse_requests warehouse_stock
warrant_limiting_markers warrants wiki_page_contributors wiki_page_drafts wiki_page_edit_claims wiki_page_links wiki_page_marks wiki_page_sections
wiki_pages wiki_path_progress', '\s+', ' ', 'g'), ' ') LOOP
  EXECUTE format('ALTER TABLE public.%I ADD FOREIGN KEY (organization_id) REFERENCES public.organizations ON DELETE CASCADE', t);
 END LOOP;
END $$;

-- Views
CREATE VIEW user_position_history_unified WITH (security_invoker=true) AS
SELECT 'hr'::text AS kind,
h.id,
h.organization_id,
h.user_id,
h.position_id,
p.name AS position_name,
p.description AS position_description,
p.icon AS position_icon,
h.started_at,
h.ended_at,
h.end_reason
FROM (user_hr_position_history h
JOIN personnel_positions p ON ((p.id = h.position_id)))
UNION ALL
SELECT 'government'::text AS kind,
gph.id,
gph.organization_id,
gph.user_id,
gph.position_id,
gp.name AS position_name,
gp.description AS position_description,
gp.icon AS position_icon,
gph.started_at,
gph.ended_at,
gph.end_reason
FROM (government_position_holders gph
JOIN government_positions gp ON ((gp.id = gph.position_id)));
CREATE VIEW v_warehouse_stock_with_qty WITH (security_invoker=true) AS
SELECT id,
organization_id,
catalog_id,
location_id,
notes,
created_at,
updated_at,
(LEAST(GREATEST(COALESCE(( SELECT sum(m.delta) AS sum
FROM warehouse_movements m
WHERE (m.stock_id = s.id)), (0)::bigint), ('-1000000000'::integer)::bigint), (1000000000)::bigint))::integer AS quantity_on_hand,
(LEAST(((COALESCE(( SELECT sum(COALESCE(r.approved_quantity, r.requested_quantity)) AS sum
FROM warehouse_requests r
WHERE ((r.stock_id = s.id) AND (r.status = ANY (ARRAY['pending'::text, 'approved'::text])))), (0)::bigint) + COALESCE(( SELECT sum(c.quantity) AS sum
FROM (marketplace_contracts c
JOIN marketplace_listings l ON ((l.id = c.listing_id)))
WHERE ((c.warehouse_stock_id = s.id) AND (c.status = ANY (ARRAY['accepted'::text, 'in_progress'::text])) AND (l.listing_type = 'sell'::text) AND (c.quantity IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
FROM marketplace_contract_milestones sx
WHERE ((sx.contract_id = c.id) AND ((sx.quantity IS NOT NULL) OR (sx.amount_uec IS NOT NULL)))))))), (0)::bigint)) + COALESCE(( SELECT sum(st.quantity) AS sum
FROM ((marketplace_contracts c
JOIN marketplace_listings l ON ((l.id = c.listing_id)))
JOIN marketplace_contract_milestones st ON ((st.contract_id = c.id)))
WHERE ((c.warehouse_stock_id = s.id) AND (c.status = ANY (ARRAY['accepted'::text, 'in_progress'::text])) AND (l.listing_type = 'sell'::text) AND (st.quantity IS NOT NULL) AND (st.delivered_at IS NULL))), (0)::bigint)), (1100000000)::bigint))::integer AS quantity_reserved,
min_level,
( SELECT max(m.created_at) AS max
FROM warehouse_movements m
WHERE ((m.stock_id = s.id) AND (m.reason <> ALL (ARRAY['era_wipe'::text, 'era_restore'::text])))) AS last_counted_at
FROM warehouse_stock s;
CREATE VIEW v_qm_inventory_with_qty WITH (security_invoker=true) AS
SELECT id,
organization_id,
catalog_id,
custom_name,
location_id,
condition,
is_archived,
(LEAST(GREATEST(COALESCE(( SELECT sum(m.delta) AS sum
FROM quartermaster_inventory_movements m
WHERE (m.inventory_id = i.id)), (0)::bigint), ('-1000000000'::integer)::bigint), (1000000000)::bigint))::integer AS quantity_on_hand,
(LEAST(COALESCE(( SELECT sum(x.quantity) AS sum
FROM quartermaster_issuances x
WHERE ((x.inventory_id = i.id) AND (x.status = 'active'::text))), (0)::bigint), (1000000000)::bigint))::integer AS quantity_on_issue,
( SELECT max(m.created_at) AS max
FROM quartermaster_inventory_movements m
WHERE ((m.inventory_id = i.id) AND (m.reason <> ALL (ARRAY['era_wipe'::text, 'era_restore'::text])))) AS last_counted_at,
(LEAST((COALESCE(( SELECT sum(c.quantity) AS sum
FROM (marketplace_contracts c
JOIN marketplace_listings l ON ((l.id = c.listing_id)))
WHERE ((c.qm_inventory_id = i.id) AND (c.status = ANY (ARRAY['accepted'::text, 'in_progress'::text])) AND (l.listing_type = 'sell'::text) AND (c.quantity IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
FROM marketplace_contract_milestones sx
WHERE ((sx.contract_id = c.id) AND ((sx.quantity IS NOT NULL) OR (sx.amount_uec IS NOT NULL)))))))), (0)::bigint) + COALESCE(( SELECT sum(st.quantity) AS sum
FROM ((marketplace_contracts c
JOIN marketplace_listings l ON ((l.id = c.listing_id)))
JOIN marketplace_contract_milestones st ON ((st.contract_id = c.id)))
WHERE ((c.qm_inventory_id = i.id) AND (c.status = ANY (ARRAY['accepted'::text, 'in_progress'::text])) AND (l.listing_type = 'sell'::text) AND (st.quantity IS NOT NULL) AND (st.delivered_at IS NULL))), (0)::bigint)), (1100000000)::bigint))::integer AS quantity_held
FROM quartermaster_inventory i;

-- Triggers
CREATE TRIGGER alliance_member_lines_party_guard BEFORE INSERT OR UPDATE OF organization_id, partner_org_id, alliance_id ON alliance_member_lines FOR EACH ROW EXECUTE FUNCTION private.alliance_party_guard();
CREATE TRIGGER alliance_peer_feed_trg AFTER INSERT OR DELETE OR UPDATE OF label, base_url, inbound_max_clearance ON alliance_peers FOR EACH ROW EXECUTE FUNCTION private.alliance_peer_feed();
CREATE TRIGGER alliance_share_ledger_party_guard BEFORE INSERT OR UPDATE OF organization_id, partner_org_id, alliance_id ON alliance_share_ledger FOR EACH ROW EXECUTE FUNCTION private.alliance_party_guard();
CREATE TRIGGER alliance_sharing_party_guard BEFORE INSERT OR UPDATE OF organization_id, partner_org_id, alliance_id ON alliance_sharing FOR EACH ROW EXECUTE FUNCTION private.alliance_party_guard();
CREATE TRIGGER alliance_terms_party_guard BEFORE INSERT OR UPDATE OF organization_id, partner_org_id, alliance_id ON alliance_terms FOR EACH ROW EXECUTE FUNCTION private.alliance_party_guard();
CREATE TRIGGER api_keys_party_guard BEFORE INSERT OR UPDATE OF organization_id, alliance_id ON api_keys FOR EACH ROW EXECUTE FUNCTION private.alliance_party_guard();
CREATE TRIGGER blueprint_materials_catalog_guard BEFORE INSERT OR UPDATE OF organization_id, qm_catalog_id ON blueprint_materials FOR EACH ROW EXECUTE FUNCTION private.blueprint_materials_guard();
CREATE TRIGGER blueprint_requests_party_guard BEFORE INSERT OR UPDATE OF organization_id, marketplace_contract_id, marketplace_stage_id ON blueprint_requests FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER duty_element_stood_down AFTER UPDATE OF stood_down_at ON duty_elements FOR EACH ROW WHEN (((old.stood_down_at IS NULL) AND (new.stood_down_at IS NOT NULL))) EXECUTE FUNCTION private.duty_element_stood_down();
CREATE TRIGGER duty_shift_closed AFTER UPDATE OF ended_at ON duty_shifts FOR EACH ROW WHEN (((old.ended_at IS NULL) AND (new.ended_at IS NOT NULL))) EXECUTE FUNCTION private.duty_shift_closed();
CREATE TRIGGER duty_shift_opened AFTER INSERT ON duty_shifts FOR EACH ROW WHEN ((new.ended_at IS NULL)) EXECUTE FUNCTION private.duty_shift_opened();
CREATE TRIGGER trg_fleet_groups_updated_at BEFORE UPDATE ON fleet_groups FOR EACH ROW EXECUTE FUNCTION _fleet_set_updated_at();
CREATE TRIGGER government_branches_seat_rules BEFORE INSERT OR UPDATE OF branch_type, archived_at ON government_branches FOR EACH ROW EXECUTE FUNCTION private.gov_branch_seat_rules();
CREATE TRIGGER government_case_statements_locked BEFORE DELETE OR UPDATE ON government_case_statements FOR EACH ROW EXECUTE FUNCTION private.gov_case_statement_locked();
CREATE TRIGGER government_cases_respondent BEFORE INSERT ON government_cases FOR EACH ROW EXECUTE FUNCTION private.gov_case_respondent();
CREATE TRIGGER gov_ballot_requires_open_poll BEFORE INSERT ON government_election_voter_registry FOR EACH ROW EXECUTE FUNCTION private.gov_ballot_requires_open_poll();
CREATE TRIGGER gov_secret_ballot_time BEFORE INSERT OR UPDATE ON government_election_voter_registry FOR EACH ROW EXECUTE FUNCTION private.gov_secret_ballot_time();
CREATE TRIGGER gov_ballot_requires_open_poll BEFORE INSERT ON government_election_votes FOR EACH ROW EXECUTE FUNCTION private.gov_ballot_requires_open_poll();
CREATE TRIGGER gov_secret_ballot_shuffle AFTER INSERT ON government_election_votes REFERENCING NEW TABLE AS new_ballots FOR EACH STATEMENT EXECUTE FUNCTION private.gov_secret_ballot_shuffle();
CREATE TRIGGER gov_secret_ballot_time BEFORE INSERT OR UPDATE ON government_election_votes FOR EACH ROW EXECUTE FUNCTION private.gov_secret_ballot_time();
CREATE TRIGGER gov_secret_ballot_time BEFORE INSERT OR UPDATE ON government_motion_voter_registry FOR EACH ROW EXECUTE FUNCTION private.gov_secret_ballot_time();
CREATE TRIGGER gov_secret_ballot_shuffle AFTER INSERT ON government_motion_votes REFERENCING NEW TABLE AS new_ballots FOR EACH STATEMENT EXECUTE FUNCTION private.gov_secret_ballot_shuffle();
CREATE TRIGGER gov_secret_ballot_time BEFORE INSERT OR UPDATE ON government_motion_votes FOR EACH ROW EXECUTE FUNCTION private.gov_secret_ballot_time();
CREATE TRIGGER government_position_holders_seat_rules BEFORE INSERT OR UPDATE OF position_id, user_id, ended_at, term_ends_at ON government_position_holders FOR EACH ROW EXECUTE FUNCTION private.gov_holder_seat_rules();
CREATE TRIGGER government_positions_seat_rules BEFORE INSERT OR UPDATE OF max_holders, branch_id, archived_at ON government_positions FOR EACH ROW EXECUTE FUNCTION private.gov_position_seat_rules();
CREATE TRIGGER hr_case_log_locked BEFORE DELETE OR UPDATE OF message, internal, entry_kind, statement_by_user_id, named_user_ids, action_type, link_source, link_id, created_at, application_id, organization_id, user_id ON hr_application_logs FOR EACH ROW EXECUTE FUNCTION private.hr_case_log_locked();
CREATE TRIGGER hr_case_sensitivity_raise_only BEFORE UPDATE OF sensitivity ON hr_applications FOR EACH ROW EXECUTE FUNCTION private.hr_case_sensitivity_raise_only();
CREATE TRIGGER trg_hr_applications_updated_at BEFORE UPDATE ON hr_applications FOR EACH ROW EXECUTE FUNCTION _hr_set_updated_at();
CREATE TRIGGER hr_case_glass_append_only BEFORE DELETE OR UPDATE OF organization_id, case_id, actor_id, reason, created_at ON hr_case_glass FOR EACH ROW EXECUTE FUNCTION private.hr_case_append_only();
CREATE TRIGGER hr_case_overrides_append_only BEFORE DELETE OR UPDATE OF organization_id, case_id, user_id, reason, created_at ON hr_case_overrides FOR EACH ROW EXECUTE FUNCTION private.hr_case_append_only();
CREATE TRIGGER trg_hr_interview_templates_updated_at BEFORE UPDATE ON hr_interview_templates FOR EACH ROW EXECUTE FUNCTION _hr_set_updated_at();
CREATE TRIGGER trg_hr_interviews_updated_at BEFORE UPDATE ON hr_interviews FOR EACH ROW EXECUTE FUNCTION _hr_set_updated_at();
CREATE TRIGGER trg_hr_job_postings_updated_at BEFORE UPDATE ON hr_job_postings FOR EACH ROW EXECUTE FUNCTION _hr_set_updated_at();
CREATE TRIGGER alliance_record_deleted_trg AFTER DELETE ON intel_bulletins REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION private.alliance_record_deleted('bulletins', 'id');
CREATE TRIGGER alliance_record_deleted_trg AFTER DELETE ON intel_reports REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION private.alliance_record_deleted('reports', 'external_id');
CREATE TRIGGER marketplace_contract_acts_party_guard BEFORE INSERT OR UPDATE OF contract_id, organization_id, side, stage_id ON marketplace_contract_acts FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER marketplace_contract_messages_party_guard BEFORE INSERT OR UPDATE OF contract_id, organization_id ON marketplace_contract_messages FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER marketplace_contracts_party_guard BEFORE INSERT OR UPDATE OF proposed_by_id, seller_org_id, buyer_org_id, listing_org_id ON marketplace_contracts FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER marketplace_contracts_side_gone BEFORE UPDATE OF seller_org_id, buyer_org_id, listing_org_id ON marketplace_contracts FOR EACH ROW EXECUTE FUNCTION private.marketplace_side_gone();
CREATE TRIGGER marketplace_ratings_party_guard BEFORE INSERT OR UPDATE OF contract_id, rater_role, rater_id, ratee_id, ratee_org_id ON marketplace_ratings FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER marketplace_reports_party_guard BEFORE INSERT OR UPDATE OF contract_id, listing_id, listing_org_id ON marketplace_reports FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER marketplace_reports_side_gone BEFORE UPDATE OF reporter_org_id ON marketplace_reports FOR EACH ROW EXECUTE FUNCTION private.marketplace_side_gone();
CREATE TRIGGER operation_guest_certifications_party_guard BEFORE INSERT OR UPDATE OF organization_id, ally_org_id ON operation_guest_certifications FOR EACH ROW EXECUTE FUNCTION private.alliance_party_guard();
CREATE TRIGGER operation_slot_left_live BEFORE INSERT OR UPDATE ON operation_ship_slots FOR EACH ROW EXECUTE FUNCTION private.operation_slot_left_live();
CREATE TRIGGER operation_slot_assignments_capacity BEFORE INSERT OR UPDATE OF status, slot_id ON operation_slot_assignments FOR EACH ROW EXECUTE FUNCTION private.operation_seat_capacity_guard();
CREATE TRIGGER trg_operation_templates_updated_at BEFORE UPDATE ON operation_templates FOR EACH ROW EXECUTE FUNCTION _operation_templates_set_updated_at();
CREATE TRIGGER operations_settlement_guard BEFORE UPDATE ON operations FOR EACH ROW EXECUTE FUNCTION private.operations_settlement_guard();
CREATE TRIGGER org_audit_log_append_only BEFORE DELETE OR UPDATE ON org_audit_log FOR EACH ROW EXECUTE FUNCTION private.org_audit_log_append_only();
CREATE TRIGGER trg_personnel_positions_updated_at BEFORE UPDATE ON personnel_positions FOR EACH ROW EXECUTE FUNCTION _hr_set_updated_at();
CREATE TRIGGER qm_catalog_platform_readonly BEFORE DELETE OR UPDATE ON quartermaster_catalog FOR EACH ROW EXECUTE FUNCTION qm_catalog_platform_readonly_trg();
CREATE TRIGGER quartermaster_catalog_org_fixed BEFORE UPDATE OF organization_id ON quartermaster_catalog FOR EACH ROW EXECUTE FUNCTION private.qm_catalog_org_fixed();
CREATE TRIGGER quartermaster_inventory_place_live BEFORE INSERT OR UPDATE OF location_id ON quartermaster_inventory FOR EACH ROW EXECUTE FUNCTION private.place_live_for_stock();
CREATE TRIGGER quartermaster_inventory_movements_line_ceiling BEFORE INSERT ON quartermaster_inventory_movements FOR EACH ROW EXECUTE FUNCTION private.stock_line_ceiling();
CREATE TRIGGER quartermaster_inventory_movements_party_guard BEFORE INSERT OR UPDATE OF organization_id, related_contract_id, related_stage_id ON quartermaster_inventory_movements FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER quartermaster_inventory_movements_place_live BEFORE INSERT ON quartermaster_inventory_movements FOR EACH ROW EXECUTE FUNCTION private.place_live_for_stock();
CREATE TRIGGER duty_responder_element_in_org BEFORE INSERT OR UPDATE OF element_id, request_id ON request_responders FOR EACH ROW WHEN ((new.element_id IS NOT NULL)) EXECUTE FUNCTION private.duty_responder_element_in_org();
CREATE TRIGGER support_report_events_append_only BEFORE DELETE OR UPDATE ON support_report_events FOR EACH ROW EXECUTE FUNCTION private.support_report_events_append_only();
CREATE TRIGGER support_reports_org_count_delete AFTER DELETE ON support_reports REFERENCING OLD TABLE AS reports_old FOR EACH STATEMENT EXECUTE FUNCTION private.support_thread_org_count();
CREATE TRIGGER support_reports_org_count_insert AFTER INSERT ON support_reports REFERENCING NEW TABLE AS reports_new FOR EACH STATEMENT EXECUTE FUNCTION private.support_thread_org_count();
CREATE TRIGGER support_reports_org_count_update AFTER UPDATE ON support_reports REFERENCING OLD TABLE AS reports_old NEW TABLE AS reports_new FOR EACH STATEMENT EXECUTE FUNCTION private.support_thread_org_count();
CREATE TRIGGER support_voices_counts_delete AFTER DELETE ON support_voices REFERENCING OLD TABLE AS voices_old FOR EACH STATEMENT EXECUTE FUNCTION private.support_thread_voice_counts();
CREATE TRIGGER support_voices_counts_insert AFTER INSERT ON support_voices REFERENCING NEW TABLE AS voices_new FOR EACH STATEMENT EXECUTE FUNCTION private.support_thread_voice_counts();
CREATE TRIGGER support_voices_counts_update AFTER UPDATE ON support_voices REFERENCING OLD TABLE AS voices_old NEW TABLE AS voices_new FOR EACH STATEMENT EXECUTE FUNCTION private.support_thread_voice_counts();
CREATE TRIGGER trg_treasury_accounts_updated_at BEFORE UPDATE ON treasury_accounts FOR EACH ROW EXECUTE FUNCTION _treasury_set_updated_at();
CREATE TRIGGER finance_ledger_account_open BEFORE INSERT ON treasury_ledger_entries FOR EACH ROW WHEN ((new.status = ANY (ARRAY['pending'::text, 'receivable'::text, 'confirmed'::text]))) EXECUTE FUNCTION private.finance_ledger_account_open();
CREATE TRIGGER finance_ledger_after_status AFTER UPDATE OF status ON treasury_ledger_entries FOR EACH ROW WHEN (((old.status IS DISTINCT FROM new.status) AND (((new.entry_type = 'payout'::text) AND (new.source = 'operation'::text)) OR ((new.entry_type = 'deposit'::text) AND (new.related_entry_id IS NOT NULL)) OR ((new.entry_type = 'adjustment'::text) AND (new.related_entry_id IS NOT NULL))))) EXECUTE FUNCTION private.finance_ledger_after_status();
CREATE TRIGGER finance_ledger_before_insert BEFORE INSERT ON treasury_ledger_entries FOR EACH ROW WHEN (((new.entry_type = 'adjustment'::text) AND (new.related_entry_id IS NOT NULL))) EXECUTE FUNCTION private.finance_ledger_before_insert();
CREATE TRIGGER treasury_statement_correction_final BEFORE UPDATE OF status ON treasury_ledger_entries FOR EACH ROW WHEN (((old.entry_type = 'adjustment'::text) AND (new.status IS DISTINCT FROM old.status))) EXECUTE FUNCTION private.treasury_statement_correction_final();
CREATE TRIGGER treasury_statement_guard BEFORE DELETE OR UPDATE ON treasury_statements FOR EACH ROW EXECUTE FUNCTION private.treasury_statement_guard();
CREATE TRIGGER trg_user_ships_updated_at BEFORE UPDATE ON user_ships FOR EACH ROW EXECUTE FUNCTION _fleet_set_updated_at();
CREATE TRIGGER user_presence_create_for_new_user AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION user_presence_create_for_new_user();
CREATE TRIGGER users_rsi_handle_proven BEFORE UPDATE OF rsi_handle ON users FOR EACH ROW EXECUTE FUNCTION private.rsi_handle_proven();
CREATE TRIGGER users_rsi_handle_return BEFORE UPDATE OF deleted_at, departed_at ON users FOR EACH ROW EXECUTE FUNCTION private.rsi_handle_return();
CREATE TRIGGER warehouse_movements_line_ceiling BEFORE INSERT ON warehouse_movements FOR EACH ROW EXECUTE FUNCTION private.stock_line_ceiling();
CREATE TRIGGER warehouse_movements_party_guard BEFORE INSERT OR UPDATE OF organization_id, related_contract_id, related_stage_id ON warehouse_movements FOR EACH ROW EXECUTE FUNCTION private.marketplace_party_guard();
CREATE TRIGGER warehouse_movements_place_live BEFORE INSERT ON warehouse_movements FOR EACH ROW EXECUTE FUNCTION private.place_live_for_stock();
CREATE TRIGGER warehouse_stock_place_live BEFORE INSERT OR UPDATE OF location_id ON warehouse_stock FOR EACH ROW EXECUTE FUNCTION private.place_live_for_stock();
CREATE TRIGGER alliance_record_deleted_trg AFTER DELETE ON warrants REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION private.alliance_record_deleted('warrants', 'external_id');
CREATE TRIGGER wiki_page_marks_counts AFTER INSERT OR DELETE OR UPDATE OF organization_id, page_id, kind ON wiki_page_marks FOR EACH ROW EXECUTE FUNCTION private.wiki_page_marks_counts();
CREATE TRIGGER wiki_pages_before_delete BEFORE DELETE ON wiki_pages FOR EACH ROW EXECUTE FUNCTION private.wiki_pages_before_delete();

-- A second lock on every table: the public roles are refused by policy as well as by privilege
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY regexp_split_to_array(current_setting('myrsi.tables'), '\s+') LOOP
  EXECUTE format('CREATE POLICY deny_all ON public.%I AS RESTRICTIVE FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)', t);
 END LOOP;
END $$;

-- Pictures and files
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES
('org-public-media','org-public-media',true,10485760,'{image/webp}'),
('org-media','org-media',false,10485760,'{image/webp}'),
('platform-media','platform-media',true,5242880,'{image/png,image/jpeg,image/webp,image/gif,image/avif}')
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = greatest(storage.buckets.file_size_limit, EXCLUDED.file_size_limit), allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Everyone on duty stays on duty: a shift of three hours, from now
INSERT INTO user_presence (user_id, organization_id) SELECT id, '00000000-0000-4000-8000-000000000001' FROM users u WHERE NOT EXISTS (SELECT 1 FROM user_presence p WHERE p.user_id = u.id);
INSERT INTO duty_shifts (user_id, started_at, ends_at) SELECT id, now(), now() + interval '3 hours' FROM users WHERE is_duty AND deleted_at IS NULL;

-- Your own additions, back on the new tables
DO $$
DECLARE
 y record;
 v text;
BEGIN
 PERFORM set_config('search_path', '', true);
 DELETE FROM before_v16.yours z WHERE z.kind IN ('rule', 'index', 'trigger') AND (to_regclass(format('public.%I', z.on_table)) IS NULL
  OR EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = to_regclass(format('public.%I', z.on_table)) AND k.conname = z.name)
  OR EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = to_regclass(format('public.%I', z.on_table)) AND c.relname = z.name)
  OR EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass(format('public.%I', z.on_table)) AND t.tgname = z.name));
 FOR y IN SELECT * FROM before_v16.yours WHERE kind <> 'column' ORDER BY position(left(kind, 1) IN 'rilvt'), id LOOP
  BEGIN
   EXECUTE y.sql;
  EXCEPTION WHEN OTHERS THEN
   RAISE EXCEPTION 'Your own % "%"% could not be put on the new version: %. Remove it, run this again, then make it anew. Nothing was changed.', y.kind, y.name, coalesce(' on "' || y.on_table || '"', ''), SQLERRM;
  END;
 END LOOP;
 SELECT string_agg(x, ', ') INTO v FROM (SELECT coalesce(on_table || '.', '') || name AS x FROM before_v16.yours ORDER BY id LIMIT 30) q;
 PERFORM before_v16.note('Your own additions were carried over and are yours to check: ' || v || '.');
 SELECT string_agg(z.on_table || '.' || z.name, ', ' ORDER BY z.id) INTO v FROM before_v16.yours z JOIN pg_attribute o ON o.attrelid = to_regclass(format('before_v16.%I', z.on_table)) AND o.attname = z.name AND o.attnotnull
  JOIN pg_attribute n ON n.attrelid = to_regclass(format('public.%I', z.on_table)) AND n.attname = z.name AND NOT n.attnotnull WHERE z.kind = 'column';
 PERFORM before_v16.note('These columns of yours always had to be filled in. They may now be empty, because MyRSI 16 does not know them and could not add a row otherwise: ' || v || '.');

 v := before_v16.leaners('before_v16');
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'Something still leans on the old tables: %. Nothing was changed.', left(v, 800);
 END IF;
 PERFORM set_config('search_path', 'public, pg_temp', true);
END $$;

-- What is your own in "public" is shut to the old browser key as well: MyRSI 15 sent that key to every visitor, and nothing here uses it.
-- Nothing of yours is changed or dropped. What was open is written down, and the undo file opens exactly that again
CREATE FUNCTION before_v16.rights(p_what text, p_oid oid) RETURNS TABLE (col text, privilege text, again boolean, who text, browser boolean) LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT x.col, x.privilege, x.again, CASE x.grantee WHEN 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END, x.grantee IN (0, 'anon'::regrole, 'authenticated'::regrole) FROM (
  SELECT NULL::text, c.relowner, a.grantee, a.privilege_type, a.is_grantable FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE p_what <> 'ROUTINE' AND c.oid = p_oid
  UNION ALL SELECT t.attname::text, c.relowner, a.grantee, a.privilege_type, a.is_grantable FROM pg_class c JOIN pg_attribute t ON t.attrelid = c.oid CROSS JOIN LATERAL aclexplode(t.attacl) a WHERE p_what = 'TABLE' AND c.oid = p_oid AND NOT t.attisdropped
  UNION ALL SELECT NULL, p.proowner, a.grantee, a.privilege_type, a.is_grantable FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p_what = 'ROUTINE' AND p.oid = p_oid
 ) x (col, owner, grantee, privilege, again) WHERE x.grantee <> x.owner
$$;
-- Those rights, of the browser's roles or of everybody else, as the commands that give them
CREATE FUNCTION before_v16.grants(p_what text, p_oid oid, p_name text, p_browser boolean) RETURNS SETOF text LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT format('GRANT %s ON %s %s TO %s%s', string_agg(DISTINCT g.privilege || coalesce('(' || quote_ident(g.col) || ')', ''), ', '), p_what, p_name, g.who, CASE WHEN g.again THEN ' WITH GRANT OPTION' ELSE '' END)
  FROM before_v16.rights(p_what, p_oid) g WHERE g.browser = p_browser GROUP BY g.who, g.again, g.col
$$;
DO $$
DECLARE
 r record;
 v_back text[];
 v_keep text[];
 v_server text;
 v_ours boolean;
 v_shut text[] := '{}';
 v_stuck text[] := '{}';
 s text;
BEGIN
 PERFORM set_config('search_path', '', true);
 -- MyRSI's own functions out of the browser's sight, should this database open every new one to everybody
 FOR r IN SELECT p.oid::regprocedure AS f FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname = ANY (regexp_split_to_array(current_setting('myrsi.functions'), '\s+')) LOOP
  EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.f);
 END LOOP;
 SELECT coalesce(array_agg(z.name ORDER BY z.name), '{}') INTO v_shut FROM before_v16.yours z WHERE z.kind = 'view' AND EXISTS (SELECT 1 FROM before_v16.rights('TABLE', to_regclass(format('before_v16.%I', z.name))) WHERE browser);
 -- A view of yours was made again: who else could read it still can
 FOR s IN SELECT g FROM before_v16.yours z CROSS JOIN LATERAL before_v16.grants('TABLE', to_regclass(format('before_v16.%I', z.name)), format('public.%I', z.name), false) g WHERE z.kind = 'view' LOOP
  EXECUTE s;
 END LOOP;
 FOR r IN SELECT * FROM (
  SELECT c.oid, CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS what, format('public.%I', c.relname) AS name, c.relname::text AS short, c.relkind <> 'S' AS told, c.relname::text AS bare
   FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  UNION ALL
  SELECT p.oid, 'ROUTINE', p.oid::regprocedure::text, p.proname || '()', p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype), p.proname::text
   FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
 ) x WHERE EXISTS (SELECT 1 FROM before_v16.rights(x.what, x.oid) WHERE browser) ORDER BY x.what DESC, x.short LOOP
  -- MyRSI's own are shut and that is all: 15.x's come back with their own rights. So do the views of yours that were made again
  v_ours := r.bare = ANY (regexp_split_to_array(CASE r.what WHEN 'ROUTINE' THEN current_setting('myrsi.functions') ELSE current_setting('myrsi.tables') || ' user_position_history_unified v_warehouse_stock_with_qty v_qm_inventory_with_qty academy_course_instructors_id_seq academy_course_reviews_id_seq
academy_lesson_progress_id_seq academy_lessons_id_seq academy_modules_id_seq academy_outcome_results_id_seq academy_outcomes_id_seq
academy_session_instructors_id_seq alliance_share_ledger_id_seq blueprint_materials_id_seq blueprint_requests_id_seq blueprints_id_seq
certifications_id_seq clearance_history_id_seq commendations_id_seq comms_net_access_id_seq conduct_records_id_seq content_reports_id_seq
external_tools_id_seq fleet_berths_id_seq fleet_group_ships_id_seq fleet_groups_id_seq fleet_hull_events_id_seq government_branches_id_seq
government_election_candidates_id_seq government_election_voter_registry_id_seq government_elections_id_seq government_legislation_comments_id_seq
government_legislation_id_seq government_legislation_votes_id_seq government_motion_voter_registry_id_seq government_motion_votes_id_seq
government_motions_id_seq government_order_scopes_id_seq government_position_holders_id_seq government_positions_id_seq hr_interview_panel_id_seq
hr_interview_questions_id_seq hr_interview_responses_id_seq hr_interview_templates_id_seq intel_report_questions_id_seq intel_standing_changes_id_seq
locations_id_seq marketplace_categories_id_seq marketplace_contract_acts_id_seq marketplace_contract_messages_id_seq
marketplace_contract_milestones_id_seq marketplace_ratings_id_seq marketplace_reports_id_seq notification_push_holds_id_seq notifications_id_seq
operation_aar_entries_id_seq operation_allied_orgs_id_seq operation_board_elements_id_seq operation_command_nodes_id_seq
operation_federated_orgs_id_seq operation_grants_id_seq operation_log_entries_id_seq operation_logistics_id_seq operation_phases_id_seq
operation_schedule_entries_id_seq operation_seat_events_id_seq operation_ship_slots_id_seq operation_slot_assignments_id_seq operation_tasks_id_seq
operation_templates_id_seq org_eras_id_seq organization_ban_appeals_id_seq organization_bans_id_seq permissions_id_seq personnel_positions_id_seq
platform_admin_notes_id_seq platform_audit_log_id_seq platform_banned_discord_ids_id_seq platform_banned_subdomains_id_seq platform_locations_id_seq
platform_metrics_snapshot_id_seq platform_ships_id_seq position_requirements_id_seq pricing_tiers_id_seq quartermaster_catalog_id_seq
quartermaster_inventory_id_seq quartermaster_issuances_id_seq quartermaster_levels_id_seq quartermaster_locations_id_seq
quartermaster_platform_categories_id_seq ranks_id_seq reputation_history_id_seq roles_id_seq security_clearances_id_seq security_events_id_seq
security_limiting_markers_id_seq service_types_id_seq specialization_tags_id_seq status_history_id_seq sweep_actions_id_seq treasury_accounts_id_seq
units_id_seq user_commendations_id_seq user_hr_position_history_id_seq user_ships_id_seq users_id_seq warehouse_catalog_id_seq
warehouse_platform_categories_id_seq warehouse_platform_commodities_id_seq warehouse_stock_id_seq warrant_notes_id_seq wiki_page_links_id_seq' END, '\s+'))
   OR (r.what = 'TABLE' AND EXISTS (SELECT 1 FROM before_v16.yours z WHERE z.kind = 'view' AND z.name = r.bare));
  BEGIN
   v_back := ARRAY(SELECT before_v16.grants(r.what, r.oid, r.name, true));
   v_keep := ARRAY(SELECT before_v16.grants(r.what, r.oid, r.name, false));
   -- What the server could do only because everybody could, it may still do
   SELECT string_agg(o.privilege, ', ') INTO v_server FROM before_v16.rights(r.what, r.oid) o WHERE o.who = 'PUBLIC' AND o.col IS NULL AND NOT EXISTS (
    SELECT 1 FROM before_v16.rights(r.what, r.oid) a WHERE a.who = 'service_role' AND a.col IS NULL AND a.privilege = o.privilege);
   IF v_server IS NOT NULL THEN
    v_keep := v_keep || format('GRANT %s ON %s %s TO service_role', v_server, r.what, r.name);
    v_back := v_back || format('REVOKE %s ON %s %s FROM service_role', v_server, r.what, r.name);
   END IF;
   -- A right may have been handed on. So all but the owner's are taken away, and the other logins get theirs again from the owner
   EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC, anon, authenticated%s CASCADE', r.what, r.name, (SELECT string_agg(DISTINCT ', ' || who, '') FROM before_v16.rights(r.what, r.oid) WHERE NOT browser));
   FOREACH s IN ARRAY v_keep LOOP EXECUTE s; END LOOP;
   IF EXISTS (SELECT 1 FROM before_v16.rights(r.what, r.oid) WHERE browser) THEN
    RAISE EXCEPTION 'still open';
   END IF;
   CONTINUE WHEN v_ours;
   PERFORM before_v16.step(b, r.short) FROM unnest(v_back) b;
   IF r.told THEN v_shut := v_shut || r.short; END IF;
  EXCEPTION WHEN OTHERS THEN
   v_stuck := v_stuck || r.short;
  END;
 END LOOP;
 PERFORM before_v16.note('The old Supabase key that version 15 sent to every visitor no longer opens anything of your own: ' || before_v16.named(v_shut) || '. MyRSI itself still reaches all of it. If a website or a bot of yours used that key for one of these, see "Your own tables" in UPGRADE_TO_V16.md. A database login of your own that says "permission denied for function ..." needs GRANT EXECUTE ON FUNCTION ... TO that login.') WHERE v_shut <> '{}';
 PERFORM before_v16.note('These belong to another database role, so this file could not shut them to the old Supabase key: ' || before_v16.named(v_stuck) || '. See "Your own tables" in UPGRADE_TO_V16.md.') WHERE v_stuck <> '{}';
 PERFORM before_v16.note('These database logins of your own had rights or row rules on MyRSI''s own tables: ' || before_v16.named(array_agg(DISTINCT w.who ORDER BY w.who)) || '. The tables are new ones, so give them again what they need. See "Your own tables" in UPGRADE_TO_V16.md.') FROM (
  SELECT x.who FROM before_v16.moved m CROSS JOIN LATERAL before_v16.rights('TABLE', to_regclass(format('before_v16.%I', m.name))) x WHERE m.kind IN ('table', 'view') AND NOT x.browser AND NOT EXISTS (SELECT 1 FROM before_v16.yours z WHERE z.kind = 'view' AND z.name = m.name)
  UNION SELECT o::regrole::text FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid CROSS JOIN LATERAL unnest(p.polroles) o WHERE c.relnamespace = 'before_v16'::regnamespace AND o <> 0
 ) w WHERE w.who !~ '^"?(PUBLIC|anon|authenticated|service_role|postgres|authenticator|dashboard_user|pgbouncer|supabase_.*)"?$' HAVING count(*) > 0;
 PERFORM set_config('search_path', 'public, pg_temp', true);
END $$;
DROP FUNCTION before_v16.rights(text, oid), before_v16.grants(text, oid, text, boolean);

-- The stamp, the notes, and what the undo file must know
DO $$
DECLARE
 v_kept boolean;
 v_notes text[];
BEGIN
 PERFORM set_config('search_path', '', true);
 INSERT INTO before_v16.made SELECT CASE c.relkind WHEN 'v' THEN 'view' WHEN 'S' THEN 'sequence' ELSE 'table' END, format('%I', c.relname), 'public' FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'S')
  AND (c.relname = ANY (regexp_split_to_array(current_setting('myrsi.tables') || ' ' || 'user_position_history_unified v_warehouse_stock_with_qty v_qm_inventory_with_qty', '\s+')) OR c.relname = ANY (regexp_split_to_array('', '\s+')));
 INSERT INTO before_v16.made SELECT 'function', format('%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid)), p.pronamespace::regnamespace::text FROM pg_proc p
  WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.proname = ANY (regexp_split_to_array(current_setting('myrsi.functions'), '\s+'));
 SELECT kept, notes INTO v_kept, v_notes FROM before_v16.upgrade_info;
 IF NOT v_kept THEN
  v_notes := v_notes || 'Your database is large, so no safety copy was kept. Only your own backup can take you back.'::text;
  -- Emptied, not dropped: letting go of every old table as well would need more locks than a small database has
  EXECUTE (SELECT 'TRUNCATE ' || string_agg(format('before_v16.%I', name), ', ') FROM before_v16.moved WHERE kind = 'table');
 END IF;
 DROP FUNCTION before_v16.note(text), before_v16.note(bigint, text, text), before_v16.role_slot(text), before_v16.kept_where(), before_v16.named(text[]), before_v16.step(text, text, text), before_v16.need_type(text, text[]), before_v16.leaners(text);
 DROP TABLE before_v16.yours;
 PERFORM set_config('search_path', 'public, pg_temp', true);
 INSERT INTO settings (key, value) VALUES ('upgrade_notes', to_jsonb(v_notes)), ('schema_version', '"16.0.10-open"');
END $$;

-- The file checks its own work. Any fault here undoes all of it
DO $$
DECLARE
 v text;
 t text;
BEGIN
 FOREACH t IN ARRAY regexp_split_to_array(current_setting('myrsi.tables'), '\s+') LOOP
  IF to_regclass('public.' || quote_ident(t)) IS NULL THEN
   RAISE EXCEPTION 'The table "%" was not made. Nothing was changed.', t;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
   RAISE EXCEPTION 'Supabase still sends the table "%" out live. In Supabase open Database, Publications, turn off supabase_realtime for all tables, then run this again. Nothing was changed.', t;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || quote_ident(t)))
   OR has_any_column_privilege('anon', 'public.' || quote_ident(t), 'SELECT, INSERT, UPDATE, REFERENCES') OR has_any_column_privilege('authenticated', 'public.' || quote_ident(t), 'SELECT, INSERT, UPDATE, REFERENCES')
   OR has_table_privilege('anon', 'public.' || quote_ident(t), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
   OR has_table_privilege('authenticated', 'public.' || quote_ident(t), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
   RAISE EXCEPTION 'The table "%" could still be read with the public key. Nothing was changed.', t;
  END IF;
  IF NOT has_table_privilege('service_role', 'public.' || quote_ident(t), 'SELECT') THEN
   RAISE EXCEPTION 'The MyRSI server could not read the table "%". Nothing was changed.', t;
  END IF;
 END LOOP;
 FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (regexp_split_to_array('user_position_history_unified v_warehouse_stock_with_qty v_qm_inventory_with_qty academy_course_instructors_id_seq academy_course_reviews_id_seq
academy_lesson_progress_id_seq academy_lessons_id_seq academy_modules_id_seq academy_outcome_results_id_seq academy_outcomes_id_seq
academy_session_instructors_id_seq alliance_share_ledger_id_seq blueprint_materials_id_seq blueprint_requests_id_seq blueprints_id_seq
certifications_id_seq clearance_history_id_seq commendations_id_seq comms_net_access_id_seq conduct_records_id_seq content_reports_id_seq
external_tools_id_seq fleet_berths_id_seq fleet_group_ships_id_seq fleet_groups_id_seq fleet_hull_events_id_seq government_branches_id_seq
government_election_candidates_id_seq government_election_voter_registry_id_seq government_elections_id_seq government_legislation_comments_id_seq
government_legislation_id_seq government_legislation_votes_id_seq government_motion_voter_registry_id_seq government_motion_votes_id_seq
government_motions_id_seq government_order_scopes_id_seq government_position_holders_id_seq government_positions_id_seq hr_interview_panel_id_seq
hr_interview_questions_id_seq hr_interview_responses_id_seq hr_interview_templates_id_seq intel_report_questions_id_seq intel_standing_changes_id_seq
locations_id_seq marketplace_categories_id_seq marketplace_contract_acts_id_seq marketplace_contract_messages_id_seq
marketplace_contract_milestones_id_seq marketplace_ratings_id_seq marketplace_reports_id_seq notification_push_holds_id_seq notifications_id_seq
operation_aar_entries_id_seq operation_allied_orgs_id_seq operation_board_elements_id_seq operation_command_nodes_id_seq
operation_federated_orgs_id_seq operation_grants_id_seq operation_log_entries_id_seq operation_logistics_id_seq operation_phases_id_seq
operation_schedule_entries_id_seq operation_seat_events_id_seq operation_ship_slots_id_seq operation_slot_assignments_id_seq operation_tasks_id_seq
operation_templates_id_seq org_eras_id_seq organization_ban_appeals_id_seq organization_bans_id_seq permissions_id_seq personnel_positions_id_seq
platform_admin_notes_id_seq platform_audit_log_id_seq platform_banned_discord_ids_id_seq platform_banned_subdomains_id_seq platform_locations_id_seq
platform_metrics_snapshot_id_seq platform_ships_id_seq position_requirements_id_seq pricing_tiers_id_seq quartermaster_catalog_id_seq
quartermaster_inventory_id_seq quartermaster_issuances_id_seq quartermaster_levels_id_seq quartermaster_locations_id_seq
quartermaster_platform_categories_id_seq ranks_id_seq reputation_history_id_seq roles_id_seq security_clearances_id_seq security_events_id_seq
security_limiting_markers_id_seq service_types_id_seq specialization_tags_id_seq status_history_id_seq sweep_actions_id_seq treasury_accounts_id_seq
units_id_seq user_commendations_id_seq user_hr_position_history_id_seq user_ships_id_seq users_id_seq warehouse_catalog_id_seq
warehouse_platform_categories_id_seq warehouse_platform_commodities_id_seq warehouse_stock_id_seq warrant_notes_id_seq wiki_page_links_id_seq', '\s+')) LOOP
  IF (CASE (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.' || quote_ident(t))) WHEN 'S' THEN has_sequence_privilege('anon', 'public.' || quote_ident(t), 'USAGE, SELECT, UPDATE') OR has_sequence_privilege('authenticated', 'public.' || quote_ident(t), 'USAGE, SELECT, UPDATE')
    WHEN 'v' THEN has_table_privilege('anon', 'public.' || quote_ident(t), 'SELECT, INSERT, UPDATE, DELETE') OR has_table_privilege('authenticated', 'public.' || quote_ident(t), 'SELECT, INSERT, UPDATE, DELETE') END) THEN
   RAISE EXCEPTION 'The table "%" could still be read with the public key. Nothing was changed.', t;
  END IF;
 END LOOP;
 SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v FROM pg_proc p
  WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.proname = ANY (regexp_split_to_array(current_setting('myrsi.functions'), '\s+'))
   AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));
 IF v IS NOT NULL THEN
  RAISE EXCEPTION 'These functions are open to the wrong role: %. Nothing was changed.', v;
 END IF;
 IF (SELECT count(*) FROM public.organizations) <> 1 OR NOT EXISTS (
   SELECT 1 FROM public.organizations o JOIN public.pricing_tiers p ON p.tier_name = o.pricing_tier AND p.is_active AND p.max_members IS NULL) THEN
  RAISE EXCEPTION 'The organisation row is not right. Nothing was changed.';
 END IF;
END $$;

NOTIFY pgrst, 'reload schema';
SELECT 'Your database is on MyRSI 16.0.10-open.' || coalesce((SELECT string_agg(' ' || n, '') FROM settings, jsonb_array_elements_text(value) n WHERE key = 'upgrade_notes'), '')
 || CASE WHEN NOT (SELECT kept FROM before_v16.upgrade_info) THEN '' ELSE ' Your old tables are kept in "before_v16" for about a month, and v16-undo.sql puts them back.' END AS result;
