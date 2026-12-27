-- MyRSI: bring an org from myrsi.org
--
-- Paste this whole file into the SQL editor of your Supabase project and run it. It changes none of your data. For two days it lets your MyRSI server take one
-- org's export file, and only into a server that is new. After the import, or after the two days, all of it removes itself.
-- Then go back to your MyRSI site: Admin, Data & maintenance.

DO $$
DECLARE v text;
BEGIN
  IF to_regclass('public.settings') IS NOT NULL THEN
    EXECUTE $q$SELECT value #>> '{}' FROM public.settings WHERE key = 'schema_version' LIMIT 1$q$ INTO v;
  END IF;
  IF v IS NULL OR v NOT LIKE '16.%' THEN RAISE EXCEPTION 'This database is not on MyRSI 16 yet. Set up your server first. Nothing was changed.'; END IF;
END $$;

-- Run a second time, it begins anew
DROP SCHEMA IF EXISTS myrsi_import CASCADE;
DROP FUNCTION IF EXISTS public.myrsi_import_state(), public.myrsi_import_put(uuid, integer, text, text, jsonb), public.myrsi_import_check(integer), public.myrsi_import_run(integer, uuid, text, jsonb, jsonb),
  public.myrsi_import_clear(), public.myrsi_import_remove();
CREATE SCHEMA myrsi_import;
REVOKE ALL ON SCHEMA myrsi_import FROM PUBLIC, anon, authenticated, service_role;

-- What is done with everything in a file: the lists of lib/orgImport, which the server reads too
CREATE TABLE myrsi_import.rulings (one boolean PRIMARY KEY DEFAULT true CHECK (one), r jsonb NOT NULL);
INSERT INTO myrsi_import.rulings (r) VALUES ($rulings${"tables":[{"t":"announcements","is":"announcements","cols":"audience author body expiry_date id publish_date title type","needs":"audience"},
{"t":"certifications","is":"certifications","cols":"description icon id image_url name refresh_months refresh_set_at"},
{"t":"commendations","is":"commendations","cols":"catalogued description icon id image_url name reputation_value ribbon"},
{"t":"external_tools","is":"external links","cols":"audience category created_at description icon id sort_order title url","needs":"audience"},
{"t":"government_branches","is":"government branches","cols":"archived_at branch_type created_at description icon id name sort_order"},
{"t":"government_configs","is":"government settings","cols":"constitution_content created_at description government_type id justice_hears_removal justice_mode name tabs updated_at"},
{"t":"hr_interview_templates","is":"interview templates","cols":"description id name updated_at"},
{"t":"hr_onboarding_checklist_items","is":"onboarding steps","cols":"archived_at created_at id label position"},
{"t":"hr_pipeline_stages","is":"hiring steps","cols":"created_at due_days id name position stage_type updated_at"},
{"t":"locations","is":"locations","cols":"id name parent_id type"},
{"t":"quartermaster_catalog","is":"custom kit items","cols":"attributes category color color2 company_name created_at external_id external_uuid game_version id is_commodity is_harvestable is_vehicle_item last_synced_at name platform_category_id quality screenshot_url size_label slug source store_url subcategory thumbnail_url updated_at vehicle_name wiki_url","empties":"platform_category_id","sets":{"organization_id":"'00000000-0000-4000-8000-000000000001'"}},
{"t":"radio_channels","is":"radio channels","cols":"color id name sort_order type"},
{"t":"ranks","is":"ranks","cols":"abbreviation icon_url id name sort_order"},
{"t":"roles","is":"roles","cols":"description id is_system name"},
{"t":"security_clearances","is":"clearances","cols":"description id level name","needs":"level"},
{"t":"security_limiting_markers","is":"markers","cols":"code description id name sync_restricted","needs":"code"},
{"t":"service_types","is":"service types","cols":"color created_at description discord_channel_id icon id is_active name","empties":"discord_channel_id"},
{"t":"settings","is":"settings","cols":"key value"},
{"t":"specialization_tags","is":"specialisations","cols":"description icon id image_url name"},
{"t":"synced_discord_roles","is":"Discord roles","cols":"color id name","stays":true},
{"t":"treasury_accounts","is":"accounts","cols":"balance_cached created_at description drift_cached drift_checked_at drift_computed drift_seen_at first_run game_handle id is_active name type updated_at","needs":"balance_cached is_active"},
{"t":"trusted_intel_feeds","is":"intelligence feeds","cols":"api_key created_at id inbound_max_clearance label last_pull_at last_pull_outcome last_synced_at partner_organization_id pull_claimed_at sync_bulletins sync_reports sync_warrants url","empties":"pull_claimed_at","sets":{"api_key":"''","url":"'imported:' || x.url"},"beside":"live","needs":"inbound_max_clearance"},
{"t":"units","is":"units","cols":"banner_url description has_radio_channel id is_restricted leader_id linked_channel_id logo_url motto name parent_unit_id sort_order","needs":"is_restricted"},
{"t":"warehouse_catalog","is":"warehouse items","cols":"archived_at category created_at description id name platform_commodity_id price_per_unit_uec price_set_at quality_label unit updated_at","beside":"warehouse_platform_commodities"},
{"t":"alliance_shared_certifications","is":"shared certifications","cols":"certification_id created_at"},
{"t":"hr_interview_questions","is":"interview questions","cols":"id order_index question_text template_id"},
{"t":"personnel_positions","is":"positions","cols":"advertise created_at department description icon id min_rank_id name unit_id updated_at want"},
{"t":"role_permissions","is":"permissions","cols":"permission_id role_id","beside":"permissions"},
{"t":"position_requirements","is":"position requirements","cols":"certification_id created_at id kind position_id specialisation_id tenure_days"},
{"t":"users","is":"members","cols":"admin_notes avatar_refreshed_at avatar_url clearance_level_id clearance_reviewed_at created_at deleted_at departed_at discord_id discord_synced_at display_name former_member_no id is_affiliate is_duty is_vip job_title name personnel_notes position_id probation_end probation_start rank_id reputation role_id rsi_handle secondary_position_id tenure_start_date unit_id","empties":"discord_synced_at","sets":{"tokens_valid_from":"now()","rsi_verified":"coalesce(x.rsi_verified, true)","is_duty":"false"},"needs":"discord_id role_id clearance_level_id deleted_at departed_at is_affiliate"},
{"t":"academy_courses","is":"courses","cols":"access approved_by certification_id created_at created_by delivery description icon id image_url min_rank_id published_at sort_order status title unit_id updated_at","needs":"access status"},
{"t":"blueprints","is":"blueprints","cols":"category created_at id item_name notes offers_crafting owner_id qm_catalog_id reference_url updated_at","beside":"quartermaster_catalog"},
{"t":"clearance_history","is":"clearance history","cols":"admin_id changes_description created_at id new_level_id old_level_id user_id"},
{"t":"fleet_berths","is":"berths","cols":"capacity created_at created_by id max_size name platform_location_id sort_order storage_only updated_at","beside":"platform_locations"},
{"t":"fleet_groups","is":"fleet groups","cols":"commander_id created_at description icon id name parent_id sort_order type updated_at"},
{"t":"government_motions","is":"motions","cols":"closes_at concluded_at concluded_by created_at created_by_id description flagged_at id is_secret_ballot restricted_to_position_ids status title updated_at votes_abstain votes_against votes_for voting_end voting_start","needs":"is_secret_ballot restricted_to_position_ids"},
{"t":"government_positions","is":"offices","cols":"archived_at archived_by_id branch_id can_call_elections can_issue_orders can_judge can_propose_legislation can_veto_legislation can_vote_legislation created_at description fill_method icon id max_holders name permissions_granted sort_order term_length_days"},
{"t":"hr_job_postings","is":"job postings","cols":"closes_at commitment created_at created_by_id department description id mode position_id reader_label requirements seats status title updated_at"},
{"t":"hr_settings","is":"People Ops settings","cols":"case_sla_days decline_cooldown_days default_tier_application default_tier_ban_appeal default_tier_conduct default_tier_transfer default_tier_vetting openings_model pipeline_version probation_days sponsorship_mode updated_at updated_by version"},
{"t":"intel_subjects","is":"intelligence subjects","cols":"created_at handle id kind override_at override_by override_level override_reason override_word request_only stale_at standing_rev updated_at","needs":"override_level request_only"},
{"t":"member_profiles","is":"profiles","cols":"callsign craft craft_shown intro intro_shown languages languages_shown tz_shown updated_at updated_by user_id week_days week_note week_shown","needs":"craft_shown intro_shown languages_shown tz_shown week_shown"},
{"t":"member_record_events","is":"service records","cols":"actor_system actor_user_id created_at field from_label id kind reason seat source to_label user_id"},
{"t":"member_suspensions","is":"suspensions","cols":"created_at created_by ends_at id lifted_at lifted_by lifted_reason privilege source source_id starts_at user_id"},
{"t":"notifications","is":"required actions","cols":"body category created_at id kind link metadata read_at resolved_at resolved_by source source_id title type user_id voice"},
{"t":"operation_templates","is":"operation templates","cols":"created_at created_by description id name payload updated_at"},
{"t":"operations","is":"operations","cols":"aar_ai_generated_at aar_lessons_learned aar_submitted_at aar_submitted_by aar_summary active_end_time active_start_time additional_location_texts clearance_level closed_hulls closed_spans commander_notes comms_plan created_at debrief_locks_at description discord_announcement_channel_id discord_announcement_message_id discord_event_id discord_start_notice discord_start_notice_channel_id discord_start_notice_message_id discord_start_notice_sent_at id is_joint is_special is_training join_code live_status location_id location_text max_participants name owner_id payout_mode roe scheduled_end scheduled_start settle_ready_at settled_at settled_by situation split_basis status total_costs total_uec tracks_uec type unit_id updated_at","empties":"discord_announcement_channel_id discord_announcement_message_id discord_event_id discord_start_notice_channel_id discord_start_notice_message_id","needs":"clearance_level","sets":{"is_joint":"x.is_joint AND x.status NOT IN ('Planning', 'Scheduled', 'Active')"}},
{"t":"org_eras","is":"eras","cols":"id name number reversed_at reversed_by_id started_at started_by_id"},
{"t":"organization_bans","is":"bans","cols":"banned_at banned_by discord_id expires_at id reason user_id","needs":"discord_id user_id"},
{"t":"rank_mappings","is":"Discord rank links","cols":"discord_role_id rank_id role_id written_by","stays":true},
{"t":"reputation_history","is":"reputation history","cols":"admin_user_id change_date id new_reputation old_reputation reason user_id"},
{"t":"support_reports","is":"help reports","cols":"answer answered_at blocking closed_at created_at credit_ok envelope escalated_at escalated_by fingerprint id kind lane last_moved_at merged_into origin question reporter_id screen state state_words thread_id valve_offered_at what_instead witness_count words","needs":"reporter_id kind"},
{"t":"unit_posts","is":"unit posts","cols":"author_id content created_at id pinned unit_id"},
{"t":"user_certifications","is":"certifications held","cols":"announced_at awarded_at awarded_by certification_id reviewed_at reviewed_by user_id"},
{"t":"user_hr_position_history","is":"position history","cols":"assigned_by created_at end_reason ended_at id position_id position_label reason started_at user_id"},
{"t":"user_limiting_markers","is":"markers held","cols":"marker_id user_id"},
{"t":"user_specializations","is":"specialisations held","cols":"specialization_id user_id"},
{"t":"wiki_pages","is":"wiki pages","cols":"checked_at checked_by_id classification_level content cover_image_url created_at created_by_id doctrine_status excerpt facts help_answers help_screen id menu_structure_locked parent_page_id reading_minutes show_in_help slug sort_order summary template title updated_at updated_by_id word_count","needs":"classification_level"},
{"t":"academy_course_instructors","is":"course instructors","cols":"assigned_by course_id created_at id user_id"},
{"t":"academy_course_requirements","is":"course requirements","cols":"certification_id course_id created_at id kind specialisation_id tenure_days"},
{"t":"academy_modules","is":"course modules","cols":"course_id created_at description id sort_order title"},
{"t":"academy_outcomes","is":"course outcomes","cols":"course_id created_at description id required sort_order title"},
{"t":"academy_sessions","is":"course sessions","cols":"capacity course_id created_at created_by ends_at enrollment_open id is_implicit location nudged_at reminded_at starts_at status title updated_at"},
{"t":"blueprint_materials","is":"blueprint materials","cols":"blueprint_id id platform_commodity_id qm_catalog_id quantity sort_order","beside":"quartermaster_catalog warehouse_platform_commodities"},
{"t":"blueprint_requests","is":"blueprint requests","cols":"blueprint_id cancel_reason cancelled_at claimed_at completed_at crafter_id created_at delivered_at id item_name marketplace_contract_id marketplace_stage_id materials_note offer_price_uec qm_catalog_id quantity ready_at requester_id status updated_at","beside":"quartermaster_catalog"},
{"t":"fleet_diagrams","is":"fleet diagrams","cols":"archived_at archived_by created_at created_by from_template id is_template kind name operation_id updated_at updated_by"},
{"t":"government_elections","is":"elections","cols":"allow_runoff candidacy_end candidacy_opened_at candidacy_opened_by candidacy_start certified_at certified_by_id concluded_at conclusion_reason count_outcome counted_at counting_started_at created_at created_by_id description election_type eligible_voter_count ended_by flag_reason flagged_at id is_by_election max_winners min_candidates min_vote_threshold_pct min_voter_turnout_pct nominations_closed_at nominations_closed_by parent_election_id polls_closed_at polls_closed_by position_id remaining_term_days runoff_top_n status title total_votes_cast updated_at voting_end voting_opened_at voting_opened_by voting_start"},
{"t":"government_legislation","is":"legislation","cols":"author_id body created_at id is_constitutional_amendment parent_action parent_legislation_id passed_at repeal_reason repealed_at repealed_by_legislation_id sponsor_position_id stalled_flagged_at status summary title updated_at veto_reason vetoed_at vetoed_by_id votes_abstain votes_against votes_for voting_end voting_start"},
{"t":"government_motion_voter_registry","is":"motion voter lists","cols":"id motion_id user_id voted_at"},
{"t":"government_motion_votes","is":"motion votes","cols":"motion_id user_id vote","sets":{"voter_hash":"CASE WHEN user_id IS NULL THEN encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex') END","id":"row_number() OVER (ORDER BY random())"}},
{"t":"hr_applications","is":"People Ops cases","cols":"applicant_discord_id applicant_name assigned_recruiter_id ban_id claimed_at complainant_user_id complainant_withheld court_from_stage created_at decided_at decided_by id internal kind ladder_stage linked_user_id match_met match_total notes origin origin_id outcome outcome_reason outcome_shown reapply_after referral_source rsi_handle sensitivity source sponsor_user_id sponsorship stage_due_at stage_entered_at stage_id status subject_user_id updated_at vacancy_id vetting_data","needs":"sensitivity complainant_withheld"},
{"t":"hr_job_applications","is":"job applications","cols":"applicant_id created_at id job_id statement status"},
{"t":"intel_bulletins","is":"bulletins","cols":"body classification_level created_at created_by_id duration_minutes expires_at filed_at id last_renewed_at last_renewed_by location renewals renewals_unsighted shared_with_allies source_bulletin_id source_feed_id source_organization_id source_organization_name subject_handle subject_id subject_kind threat_level title","needs":"classification_level shared_with_allies"},
{"t":"intel_collection_tasks","is":"collection tasks","cols":"classification_level closed_at closed_by closed_reason detail id platform_location_id posted_at posted_by priority question subject_id window_ends_at window_starts_at","beside":"platform_locations","needs":"classification_level"},
{"t":"operation_aar_entries","is":"debriefs","cols":"assignee_id author_id category content created_at done_at done_by id operation_id upvotes"},
{"t":"operation_board_elements","is":"operation boards","cols":"color created_at data element_type height id label layer operation_id pos_x pos_y rotation sort_order width"},
{"t":"operation_command_nodes","is":"operation command","cols":"assigned_unit_id assigned_user_id color created_at fleet_group_id icon id label live_status node_type operation_id parent_id pos_x pos_y sort_order"},
{"t":"operation_comms_record","is":"operation comms records","cols":"actor_id at from_net_name kind net_name operation_id reached source_line_id subject_id words"},
{"t":"operation_grants","is":"operation deputies","cols":"created_at granted_by id operation_id scope user_id","needs":"scope"},
{"t":"operation_limiting_markers","is":"operation markers","cols":"marker_id operation_id"},
{"t":"operation_locations","is":"operation locations","cols":"created_at is_primary location_id operation_id"},
{"t":"operation_log_entries","is":"operation logs","cols":"author_id cost_category cost_description created_at entry_type id log_entry operation_id section uec_amount"},
{"t":"operation_logistics","is":"operation supplies","cols":"category created_at fulfilled_by_org_id fulfilled_by_user_id id item_name notes operation_id quantity_fulfilled quantity_needed status"},
{"t":"operation_phases","is":"operation phases","cols":"color created_at description id name operation_id phase_type sort_order status"},
{"t":"operation_reminders","is":"operation reminders","cols":"created_at id operation_id remind_at sent"},
{"t":"org_events","is":"events","cols":"audience cancelled_at cancelled_by era_id id kind offer_state on_public_page patch_label place_label posted_at posted_by starts_at title unit_id updated_at","needs":"audience unit_id"},
{"t":"service_requests","is":"requests","cols":"accepted_at client_feedback client_id client_rating closed_at created_at description discord_message_id door id lead_responder_id location medigel_consumed notes operation_id partner_org_id partner_stamped_at party_info queued_reason rated rating_dismissed_at secondary_client_handles service_type status stood_down_reason threat_level triaged_at uec_earned unregistered_client_rsi_handle updated_at urgency","empties":"discord_message_id"},
{"t":"support_report_events","is":"help report history","cols":"act actor actor_user_id at id report_id words"},
{"t":"treasury_ledger_entries","is":"ledger entries","cols":"account_id amount approved_at approved_by_user_id category counterparty_text counterparty_user_id created_at created_by_user_id entry_type finished_request_id id memo notes operation_id operation_uuid related_entry_id related_inventory_id source source_id status transfer_group_id updated_at","needs":"amount entry_type status account_id source source_id"},
{"t":"user_commendations","is":"commendations given","cols":"awarded_at awarded_by commendation_id id operation_uuid reason reputation_value user_id"},
{"t":"user_ships","is":"ships","cols":"archive_reason archived_at archived_by berth_id claim_level condition cover_lti cover_until created_at custom_name id in_storage insurance_due_at insurance_opened_at is_primary lent_out loadout_notes org_owned ship_id status updated_at user_id","beside":"platform_ships","needs":"claim_level"},
{"t":"warrants","is":"advisories","cols":"action claimed_at claimed_by classification_level closed_at closed_by closed_reason created_at external_id id instruction issued_by notes reason review_due_at severity source_feed_id source_label status subject_id target_rsi_handle uec_reward updated_at","needs":"classification_level"},
{"t":"wiki_page_contributors","is":"page contributors","cols":"first_at last_at page_id seeded user_id"},
{"t":"wiki_page_limiting_markers","is":"page markers","cols":"marker_id page_id"},
{"t":"wiki_page_links","is":"page links","cols":"created_at from_id from_kind from_page_id id label nid removed required to_id to_kind"},
{"t":"wiki_page_sections","is":"page sections","cols":"body_text heading heading_id ord page_id"},
{"t":"academy_enrollments","is":"enrolments","cols":"assigned_by attendance attendance_at attendance_by awarded_at awarded_by certified_by completed_at enrolled_at id present_minutes recommended_at recommended_by rsvp rsvp_at session_id source status student_id"},
{"t":"academy_lessons","is":"lessons","cols":"content created_at estimated_minutes id module_id sort_order title video_url"},
{"t":"academy_session_instructors","is":"session instructors","cols":"assigned_by created_at id session_id user_id"},
{"t":"comms_nets","is":"comms nets","cols":"address callsign carrier channel_slug created_at created_by discord_channel_id discord_channel_ours discord_note_message_id frequency id legacy_name name operation_id port purpose request_id scope sort_order unit_id updated_at url","empties":"discord_channel_id discord_note_message_id","sets":{"discord_channel_ours":"false"},"needs":"scope"},
{"t":"fleet_bookings","is":"loan holds","cols":"approved_at approved_by created_at created_by ended_at ended_by ended_reason ends_at holder_id holder_kind id requested_until starts_at state user_ship_id"},
{"t":"fleet_diagram_elements","is":"diagram elements","cols":"col cols diagram_id fleet_group_id id name purpose row rows sort_order"},
{"t":"fleet_group_ships","is":"ships in groups","cols":"assigned_at fleet_group_id id sort_order user_ship_id"},
{"t":"fleet_hull_events","is":"ship history","cols":"actor_id created_at from_label id kind operation_id to_label user_ship_id"},
{"t":"fleet_loans","is":"loans","cols":"alliance_term_id borrower_guest_user_id borrower_label borrower_org_id borrower_user_id condition_back condition_out created_at due_at extended_count handover_note id issued_at issued_by nudge_count nudged_at return_outcome returned_at returned_by source user_ship_id"},
{"t":"government_election_candidates","is":"candidates","cols":"declared_at election_id id is_winner platform_statement user_id vote_count vote_percentage withdrawn_at"},
{"t":"government_election_voter_registry","is":"election voter lists","cols":"election_id id user_id voted_at"},
{"t":"government_legislation_comments","is":"legislation comments","cols":"content created_at id legislation_id user_id"},
{"t":"government_legislation_votes","is":"legislation votes","cols":"cast_at id legislation_id position_id user_id vote"},
{"t":"government_orders","is":"orders","cols":"applies_to_all body created_at effective_at expires_at id issued_at issuer_position_id issuer_user_id number preamble rationale related_bill_id related_legislation_id revoked_at revoked_by_position_id revoked_by_user_id revoked_reason status title updated_at"},
{"t":"government_position_holders","is":"office holders","cols":"appointed_by_id created_at election_id end_reason ended_at id position_id started_at term_ends_at user_id"},
{"t":"conduct_records","is":"conduct records","cols":"case_id created_at entered_by_id id judgment_id reason type user_id withdrawn_at withdrawn_by_id","together":"court"},
{"t":"government_cases","is":"court cases","cols":"accused_id advocate_answers advocate_id advocate_state allegation answer_due_at appeal_of_judgment_id basis called_id conduct_record_id election_id end_note end_reason ended_at hearing_closed holder_id hr_case_id id in_game kind lapse_due_at links mode opened_at order_id other_party_id paused_at putter_id ref_seq ref_year referred_by_id respondent_id state subject_key turn turn_due_at turn_flagged_at","together":"court","needs":"hearing_closed"},
{"t":"government_judgments","is":"judgments","cols":"appeal_due_at appeal_outcome body case_id created_at drafted_by entered_at finding id lapsed replaced_by_judgment_id state updated_at version","together":"court"},
{"t":"government_judgment_signatures","is":"judgment signatures","cols":"dissent id judgment_id kind member_id office_label signed_at version"},
{"t":"hr_application_logs","is":"case logs","cols":"action_type application_id created_at edited_at entry_kind id internal link_id link_source message named_user_ids statement_by_user_id user_id","needs":"internal"},
{"t":"hr_case_access","is":"case access","cols":"added_at added_by added_reason can_write case_id id removed_at removed_by removed_reason user_id","needs":"can_write removed_at"},
{"t":"hr_interviews","is":"interviews","cols":"application_id completed_at final_score id interviewer_id is_recommended overall_notes scheduled_at status template_id updated_at"},
{"t":"hr_onboarding_tracks","is":"onboarding","cols":"accepted_at case_id created_at ends_at extended_at extended_by extension_reason id sponsor_set_at sponsor_set_by sponsor_user_id sponsor_word sponsor_word_at started_at started_by user_id verdict verdict_at verdict_by verdict_reason"},
{"t":"hr_transfer_requests","is":"transfer requests","cols":"admin_notes case_id created_at current_unit_id gaining_answer gaining_at gaining_by gaining_by_hr gaining_reason id losing_answer losing_at losing_by losing_by_hr losing_reason reason status target_unit_id updated_at user_id"},
{"t":"intel_bulletin_limiting_markers","is":"bulletin markers","cols":"bulletin_id marker_id"},
{"t":"intel_eyes_requests","is":"requests for eyes","cols":"answer_task_id answered_at answered_by asked_at asked_by dismissed_at dismissed_by id note subject_id"},
{"t":"intel_reports","is":"intelligence reports","cols":"accepted_at accepted_by affiliated_org arrived_at bulletin_id carried_threat classification_level created_at created_by_id ends_at evidence_urls external_author external_id id occurred_at origin place_text platform_location_id record_kind rejected_at rejected_by rejected_reason request_id review_state source_feed_id source_organization_id subject_id subject_type suggested_level summary sureness tags target_id task_id threat_level weightless withdrawn_at","beside":"platform_locations","needs":"classification_level review_state weightless withdrawn_at"},
{"t":"intel_task_takers","is":"task takers","cols":"taken_at task_id user_id"},
{"t":"operation_participants","is":"operation sign-ups","cols":"attendance_status is_ready joined_at live_status operation_id payout_paid_at payout_paid_by payout_share_percent role_requested rsvp_at rsvp_status ship_id ship_utilized user_id user_ship_id","beside":"platform_ships"},
{"t":"operation_schedule_entries","is":"operation schedules","cols":"created_at id label notes operation_id phase_id scheduled_time sort_order status"},
{"t":"operation_tasks","is":"operation tasks","cols":"assigned_unit_id assigned_user_id created_at description id operation_id phase_id priority sort_order status task_type title"},
{"t":"quartermaster_locations","is":"storage places","cols":"archived_at archived_by_id created_at description id name parent_id platform_location_id sort_order type updated_at user_ship_id","beside":"platform_locations"},
{"t":"request_responders","is":"responders","cols":"created_at crew_callsign request_id user_id"},
{"t":"status_history","is":"request history","cols":"client_visible id note request_id status updated_at updated_by","needs":"client_visible"},
{"t":"treasury_statements","is":"statements","cols":"accounts close_note closed_at closed_by correction_account_id correction_entry_id difference entry_count filed_at filed_by game_handle id ledger_total reason request_id typed_total","needs":"ledger_total typed_total difference closed_at"},
{"t":"warrant_notes","is":"advisory notes","cols":"author_id content created_at id warrant_id"},
{"t":"academy_lesson_outcomes","is":"lesson outcomes","cols":"created_at id lesson_id outcome_id"},
{"t":"academy_lesson_progress","is":"lesson progress","cols":"completed_at completed_by enrollment_id id lesson_id"},
{"t":"academy_outcome_results","is":"course results","cols":"assessed_at assessed_by enrollment_id id note outcome_id verdict"},
{"t":"comms_net_access","is":"net access","cols":"created_at created_by id mode net_id permission preset role_id unit_id","needs":"mode preset unit_id permission role_id"},
{"t":"fleet_diagram_nodes","is":"diagram ships","cols":"col diagram_id element_id id row sort_order user_ship_id want_capability want_size"},
{"t":"government_election_votes","is":"election votes","cols":"candidate_id election_id rank_order","sets":{"voter_hash":"encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex')"}},
{"t":"government_order_scopes","is":"order scopes","cols":"created_at id order_id unit_id unit_label"},
{"t":"hr_interview_panel","is":"interview panels","cols":"created_at id interview_id user_id"},
{"t":"hr_interview_responses","is":"interview answers","cols":"id interview_id question_id response_body score scorer_id updated_at"},
{"t":"hr_onboarding_ticks","is":"onboarding ticks","cols":"id item_id ticked_at ticked_by track_id"},
{"t":"intel_report_limiting_markers","is":"report markers","cols":"marker_id report_id"},
{"t":"intel_report_questions","is":"report questions","cols":"answer answered_at answered_by asked_at asked_by id question report_id"},
{"t":"operation_ship_slots","is":"operation ships","cols":"ask_first capacity created_at id label live_status notes operation_id parent_slot_id required_certification_id seat_role ship_id sort_order updated_at","beside":"platform_ships"},
{"t":"quartermaster_inventory","is":"kit lines","cols":"acquired_at catalog_id condition created_at custom_name id is_archived location_id notes updated_at","beside":"quartermaster_catalog"},
{"t":"quartermaster_levels","is":"kit levels","cols":"catalog_id custom_name id location_id min_level set_at set_by_id","beside":"quartermaster_catalog"},
{"t":"sanction_actions","is":"sanctions","cols":"answered_at answered_by answered_reason conduct_id created_at created_by election_id holder_id hr_case_id id item_key judgment_id kind ledger_entry_id mode notified_at order_id params source state suspension_id target_user_id transfer_case_id undoes_action_id updated_at"},
{"t":"warehouse_stock","is":"warehouse stock","cols":"catalog_id created_at id location_id min_level min_level_set_at min_level_set_by_id notes updated_at"},
{"t":"warehouse_requests","is":"warehouse requests","cols":"alliance_term_id approved_at approved_by_user_id approved_quantity blueprint_request_id created_at denial_reason fulfilled_at fulfilled_movement_id id reason_category reason_notes requested_by_user_id requested_quantity requester_label requester_org_id status stock_id updated_at","together":"stores"},
{"t":"warehouse_movements","is":"warehouse movements","cols":"actor_user_id created_at delta era_id id notes reason related_contract_id related_movement_id related_request_id related_stage_id stock_id","together":"stores","needs":"delta"},
{"t":"government_case_draws","is":"court draws","cols":"case_id draw_no drawn drawn_at eligible id reason recused_count"},
{"t":"government_case_statements","is":"court statements","cols":"author_id body case_id created_at edited_at id role turn"},
{"t":"marketplace_listings","is":"listings","cols":"account_id blueprint_id build_capacity buyer_supplies_note by_org category_id created_at description expires_at gone_closed_at id kind lead_time_days listed_by_id listing_type location platform_location_id price_type price_uec qm_inventory_id quantity quantity_claimed seller_id status tags title updated_at warehouse_stock_id","beside":"marketplace_categories platform_locations","needs":"status"},
{"t":"operation_seat_events","is":"seat history","cols":"actor_id created_at id kind operation_id slot_id user_id"},
{"t":"operation_slot_assignments","is":"operation seats","cols":"assigned_by created_at id operation_id slot_id status updated_at user_id user_ship_id"},
{"t":"quartermaster_issuances","is":"kit issued","cols":"blueprint_request_id chase_count closed_by_user_id created_at decline_reason declined_at due_back_at id inventory_id issued_at issued_by_user_id issued_to_user_id last_chased_at notes operation_id operation_uuid outcome quantity requested_at requested_by_user_id returned_at returned_quantity status unit_ask_id updated_at wiped_era_id"},
{"t":"fleet_repairs","is":"repairs","cols":"account_id assigned_at assigned_by assignee_user_id charge_posted_at closed_at closed_by cost estimate fault id loan_id names_user_id operation_id parts_request_id raised_at raised_by ready_by report state user_ship_id version"},
{"t":"government_case_bench","is":"benches","cols":"case_id draw_id holder_id id left_at left_reason member_id position_id seated_at"},
{"t":"quartermaster_inventory_movements","is":"kit movements","cols":"actor_user_id created_at delta era_id id inventory_id notes reason related_contract_id related_issuance_id related_stage_id","needs":"delta"}],"links":{"user_limiting_markers.marker_id":"stop","operation_limiting_markers.marker_id":"stop","intel_bulletin_limiting_markers.marker_id":"stop","intel_report_limiting_markers.marker_id":"stop","wiki_page_limiting_markers.marker_id":"stop","users.clearance_level_id":"stop","users.role_id":"stop","role_permissions.role_id":"stop","hr_case_access.user_id":"stop","comms_net_access.unit_id":"stop","comms_net_access.role_id":"stop","academy_course_requirements.certification_id":"stop","academy_course_requirements.specialisation_id":"stop","position_requirements.certification_id":"stop","position_requirements.specialisation_id":"stop","treasury_ledger_entries.account_id":"stop","treasury_ledger_entries.approved_by_user_id":"stop","treasury_ledger_entries.counterparty_user_id":"stop","treasury_ledger_entries.created_by_user_id":"stop","treasury_ledger_entries.operation_uuid":"stop","treasury_ledger_entries.related_entry_id":"stop","treasury_statements.closed_by":"stop","treasury_statements.correction_account_id":"stop","treasury_statements.correction_entry_id":"stop","treasury_statements.filed_by":"stop","quartermaster_inventory.location_id":"stop","quartermaster_inventory_movements.inventory_id":"stop","quartermaster_inventory_movements.actor_user_id":"stop","quartermaster_inventory_movements.era_id":"stop","quartermaster_inventory_movements.related_issuance_id":"stop","quartermaster_issuances.wiped_era_id":"stop","warehouse_stock.catalog_id":"stop","warehouse_stock.location_id":"stop","warehouse_stock.min_level_set_by_id":"stop","warehouse_movements.stock_id":"stop","warehouse_movements.actor_user_id":"stop","warehouse_movements.era_id":"stop","warehouse_movements.related_movement_id":"stop","warehouse_movements.related_request_id":"stop","sanction_actions.hr_case_id":"leave","sanction_actions.judgment_id":"leave","government_cases.hr_case_id":"leave","government_cases.order_id":"leave","government_cases.election_id":"leave","government_cases.holder_id":"leave","government_cases.accused_id":"leave","government_cases.other_party_id":"leave","government_cases.conduct_record_id":"leave","government_cases.appeal_of_judgment_id":"leave","org_events.unit_id":"leave","org_events.era_id":"leave","wiki_page_links.from_page_id":"leave","government_order_scopes.unit_id":"leave","comms_nets.unit_id":"leave","comms_nets.operation_id":"leave","comms_nets.request_id":"leave","comms_nets.channel_slug":"leave","government_cases.advocate_id":"leave","marketplace_listings.seller_id":"leave","marketplace_listings.blueprint_id":"leave","warehouse_requests.requested_by_user_id":"leave","fleet_bookings.user_ship_id":"leave"},"loose":{"units.leader_id":{"to":"users","answer":"empty"},"government_orders.related_legislation_id":{"to":"government_legislation","answer":"empty"},"government_motions.restricted_to_position_ids":{"to":"government_positions","answer":"keep"},"sanction_actions.ledger_entry_id":{"to":"treasury_ledger_entries","answer":"stop"},"hr_application_logs.named_user_ids":{"to":"users","answer":"drop"},"government_case_draws.eligible":{"to":"users","answer":"drop"},"government_case_draws.drawn":{"to":"users","answer":"drop"},"government_elections.candidacy_opened_by":{"to":"users","answer":"actor"},"government_elections.nominations_closed_by":{"to":"users","answer":"actor"},"government_elections.voting_opened_by":{"to":"users","answer":"actor"},"government_elections.polls_closed_by":{"to":"users","answer":"actor"},"government_elections.ended_by":{"to":"users","answer":"actor"},"government_motions.concluded_by":{"to":"users","answer":"actor"}},"lists":{"user_ships.ship_id":{"list":"platform_ships","missing":"leave"},"operation_participants.ship_id":{"list":"platform_ships","missing":"empty"},"operation_ship_slots.ship_id":{"list":"platform_ships","missing":"empty"},"fleet_berths.platform_location_id":{"list":"platform_locations","missing":"empty"},"quartermaster_locations.platform_location_id":{"list":"platform_locations","missing":"empty"},"intel_reports.platform_location_id":{"list":"platform_locations","missing":"empty"},"intel_collection_tasks.platform_location_id":{"list":"platform_locations","missing":"empty"},"marketplace_listings.platform_location_id":{"list":"platform_locations","missing":"empty"},"marketplace_listings.category_id":{"list":"marketplace_categories","missing":"empty"},"quartermaster_inventory.catalog_id":{"list":"quartermaster_catalog","missing":"name"},"quartermaster_levels.catalog_id":{"list":"quartermaster_catalog","missing":"name"},"blueprints.qm_catalog_id":{"list":"quartermaster_catalog","missing":"empty"},"blueprint_requests.qm_catalog_id":{"list":"quartermaster_catalog","missing":"empty"},"blueprint_materials.qm_catalog_id":{"list":"quartermaster_catalog","missing":"leave"},"blueprint_materials.platform_commodity_id":{"list":"warehouse_platform_commodities","missing":"leave"},"warehouse_catalog.platform_commodity_id":{"list":"warehouse_platform_commodities","missing":"empty"}},"trees":"locations.parent_id units.parent_unit_id fleet_groups.parent_id operation_command_nodes.parent_id operation_ship_slots.parent_slot_id quartermaster_locations.parent_id wiki_pages.parent_page_id government_legislation.parent_legislation_id government_elections.parent_election_id","guarded":"hr_applications hr_transfer_requests government_cases government_judgments conduct_records sanction_actions member_suspensions intel_reports intel_bulletins trusted_intel_feeds","settings":"brandingConfig themeConfig heroCardConfig openGraphConfig publicPageConfig wikiHomeConfig fleetConfig governmentsConfig operationsConfig hrConfig financesConfig peopleOpsRecusal","pictures":"ranks.icon_url units.logo_url units.banner_url specialization_tags.image_url certifications.image_url commendations.image_url quartermaster_catalog.thumbnail_url quartermaster_catalog.screenshot_url academy_courses.image_url wiki_pages.cover_image_url wiki_pages.content government_configs.constitution_content government_legislation.body government_legislation_comments.content government_motions.description brandingConfig.iconUrl openGraphConfig.imageUrl openGraphConfig.faviconUrl openGraphConfig.pwaIconUrl publicPageConfig.heroImageUrl publicPageConfig.profileImageUrl publicPageConfig.blurb heroCardConfig.backgroundImageUrl wikiHomeConfig.welcomeContent","modules":"marketplace warehouse academy starcomms finances quartermaster blueprints logistics operations hr wiki alliances fleet intel","new":{"replaced":"roles role_permissions ranks security_clearances service_types specialization_tags certifications commendations units radio_channels hr_pipeline_stages hr_settings users","cleared":"government_clock intel_clock user_presence sweep_actions org_audit_log notifications notification_preferences push_subscriptions member_record_events org_setup_answers notification_push_holds release_notices rank_mappings comms_voice_leases comms_log comms_log_sessions comms_discord_voice bot_interaction_claims duty_element_members duty_elements duty_shifts","kept":"organizations org_directory_profiles platform_settings pricing_tiers permissions platform_ships platform_locations warehouse_platform_commodities warehouse_platform_categories quartermaster_catalog quartermaster_platform_categories marketplace_categories settings cron_locks security_events myrsi_ally_state synced_discord_roles comms_discord_links"},"discord":"newRequestChannelId intelChannelId eamChannelId defaultOperationAnnounceChannelId craftingRequestChannelId eamPingRoleId operationAnnouncePingRoleId noticeWorkChannelId noticeAboutMeChannelId noticeOpsDutyChannelId noticeOrgBusinessChannelId noticeTradeChannelId commsLogChannelId opChannelCategoryId","sensitive":["admin:access","admin:audit:view","admin:award:certification","admin:award:commendation","admin:broadcast:eam","blueprint:manage","admin:config:ai","admin:config:api","admin:config:branding","admin:config:certifications","admin:config:clearance","admin:config:commendations","admin:config:discord","admin:config:features","admin:config:locations","admin:config:metadata","admin:config:notices","admin:config:ranks","admin:config:roles","admin:config:servicetypes","admin:config:settings","admin:config:specializations","admin:config:theme","admin:config:tools","admin:config:units","admin:data:era","admin:data:purge","admin:manage:documents","admin:revoke:certification","admin:revoke:commendation","admin:user:adjust_reputation","admin:user:ban","admin:user:manage_clearance","admin:user:update","admin:user:update_role","admin:user:view_history","admin:view:clients","admin:view:roster","academy:manage","alliance:manage","alliance:sign","comms:manage","finance:admin","finance:approve","finance:manage","fleet:manage","gov:admin","gov:electoral_officer","gov:manage","hr:admin","hr:case:break_glass","hr:case:override_recusal","hr:manage:positions","hr:manager","hr:recruiter","intel:manage","intel:verify","marketplace:admin","marketplace:sell_as_org","operations:manage","org:places:manage","personnel:record_departure","qm:admin","qm:manage","radio:manage","request:delete","request:dispatch","request:triage","support:triage","units:view_all","user:manage:conduct_record","user:manage:personnel_notes","warehouse:admin","warehouse:manage","warrant:create","warrant:manage","wiki:delete_page","wiki:edit_page"],"ordinary":["academy:instruct","academy:view","alliance:view","blueprint:craft","blueprint:register","blueprint:request","blueprint:view","finance:deposit","finance:view","finance:withdraw_request","fleet:manage_own","fleet:view","gov:participate","gov:view","hr:view","intel:create","intel:view","intel:view:clearance","marketplace:contract","marketplace:list","marketplace:view","operations:create","operations:view","org:places:view","qm:request","qm:view","request:accept","request:cancel","request:complete","request:create","request:create_adhoc","request:manage_responders","request:rate","request:set_lead","request:start","request:update","request:view:feedback","unit:manage:own","user:manage:self","user:receive:eam","user:toggle_duty","user:view:roster","warehouse:request","warehouse:view","wiki:add_page","wiki:view"],"retired":["gov:elected_official","gov:issue_orders","warrant:view"],"client":["request:create","request:cancel","request:rate","marketplace:view","marketplace:contract","blueprint:view","blueprint:request"]}$rulings$);

CREATE TABLE myrsi_import.tables (at integer NOT NULL, t text PRIMARY KEY, said text NOT NULL, cols text[] NOT NULL, empties text[] NOT NULL, sets jsonb NOT NULL, beside text[] NOT NULL,
  needs text[] NOT NULL, together text, stays boolean NOT NULL, keys text[] NOT NULL DEFAULT '{}');
INSERT INTO myrsi_import.tables SELECT x.at, x.v ->> 't', x.v ->> 'is', string_to_array(x.v ->> 'cols', ' '), string_to_array(coalesce(x.v ->> 'empties', ''), ' '), coalesce(x.v -> 'sets', '{}'),
  string_to_array(coalesce(x.v ->> 'beside', ''), ' '), string_to_array(coalesce(x.v ->> 'needs', ''), ' '), x.v ->> 'together', coalesce((x.v ->> 'stays')::boolean, false)
  FROM myrsi_import.rulings, jsonb_array_elements(r -> 'tables') WITH ORDINALITY AS x(v, at);
CREATE TABLE myrsi_import.rights (name text PRIMARY KEY, kind text NOT NULL);
INSERT INTO myrsi_import.rights SELECT x, k FROM myrsi_import.rulings, unnest(ARRAY['sensitive', 'ordinary', 'retired']) k, jsonb_array_elements_text(r -> k) x;
-- Where a picture can stand: a column of a table, or an entry of a setting
CREATE TABLE myrsi_import.places (t text NOT NULL, c text NOT NULL, PRIMARY KEY (t, c));
INSERT INTO myrsi_import.places SELECT split_part(x, '.', 1), split_part(x, '.', 2) FROM myrsi_import.rulings, regexp_split_to_table(r ->> 'pictures', ' ') x;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(t.t || '.' || c, ', ' ORDER BY t.t, c) INTO v FROM myrsi_import.tables t, unnest(t.cols) c
    WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || t.t) AND a.attname = c AND a.attnum > 0 AND NOT a.attisdropped);
  IF v IS NOT NULL THEN RAISE EXCEPTION 'This query and your database are from different MyRSI versions. Update your server, then copy the query again. Nothing was changed.' USING DETAIL = left(v, 500); END IF;
END $$;

-- The links the database itself watches. `c` leads to column `f` of `ft`; `also` holds the other pairs of a link of two columns
CREATE TABLE myrsi_import.links (t text NOT NULL, c text NOT NULL, ft text NOT NULL, f text NOT NULL, also jsonb NOT NULL, inside boolean NOT NULL, answer text NOT NULL, PRIMARY KEY (t, c, ft));
INSERT INTO myrsi_import.links
SELECT DISTINCT ON (k.t, k.c, k.ft) k.t, k.c, k.ft, k.f, k.also, y.t IS NOT NULL, coalesce(l.r -> 'links' ->> (k.t || '.' || k.c), CASE WHEN a.attnotnull THEN 'leave' ELSE 'empty' END)
FROM (
  SELECT c.oid, s.relname::text AS t, g.relname::text AS ft, (p.pairs -> -1 ->> 0) AS c, (p.pairs -> -1 ->> 1) AS f, p.pairs - (jsonb_array_length(p.pairs) - 1) AS also
  FROM pg_constraint c JOIN pg_class s ON s.oid = c.conrelid JOIN pg_class g ON g.oid = c.confrelid
  CROSS JOIN LATERAL (SELECT jsonb_agg(jsonb_build_array(a.attname, b.attname) ORDER BY (b.attname = 'id'), u.n) AS pairs FROM unnest(c.conkey, c.confkey) WITH ORDINALITY AS u(a, b, n)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.a JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = u.b WHERE b.attname <> 'organization_id' AND a.attname <> 'organization_id') p
  WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace AND p.pairs IS NOT NULL
) k JOIN myrsi_import.tables x ON x.t = k.t AND k.c = ANY (x.cols) LEFT JOIN myrsi_import.tables y ON y.t = k.ft CROSS JOIN myrsi_import.rulings l
JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || k.t) AND a.attname = k.c
ORDER BY k.t, k.c, k.ft, jsonb_array_length(k.also);

-- The columns that name a row or lead to one are kept apart from the rest, so that looking for a link never has to open a long text
UPDATE myrsi_import.tables t SET keys = ARRAY(SELECT DISTINCT c FROM (
  SELECT a.attname::text FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = to_regclass('public.' || t.t) AND i.indisprimary
  UNION SELECT l.c FROM myrsi_import.links l WHERE l.t = t.t UNION SELECT l.f FROM myrsi_import.links l WHERE l.ft = t.t
  UNION SELECT v ->> 0 FROM myrsi_import.links l, jsonb_array_elements(l.also) v WHERE l.t = t.t UNION SELECT v ->> 1 FROM myrsi_import.links l, jsonb_array_elements(l.also) v WHERE l.ft = t.t
  UNION SELECT split_part(k, '.', 2) FROM myrsi_import.rulings, jsonb_object_keys(r -> 'loose') k WHERE split_part(k, '.', 1) = t.t
) x(c) WHERE c = ANY (t.cols));

-- What has been sent, and what the check made of it
CREATE TABLE myrsi_import.state (one boolean PRIMARY KEY DEFAULT true CHECK (one), opened_at timestamptz NOT NULL DEFAULT now(), export uuid, header jsonb, ended jsonb, last_at timestamptz,
  bytes bigint NOT NULL DEFAULT 0, digest text, checked_by integer, summary jsonb);
INSERT INTO myrsi_import.state DEFAULT VALUES;
CREATE TABLE myrsi_import.parts (n integer PRIMARY KEY, t text NOT NULL, seal text NOT NULL, rows integer NOT NULL);
-- r: the row, each value as its column will hold it. k: its keys and links. e: what stood beside it. pic: it may name a picture
CREATE TABLE myrsi_import.rows (i bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, t text NOT NULL, k jsonb NOT NULL, r jsonb NOT NULL, e jsonb NOT NULL, pic boolean NOT NULL);
CREATE INDEX ON myrsi_import.rows (t);
CREATE TABLE myrsi_import.pictures (name text PRIMARY KEY);
-- p: values that take the place of the row's. x: why the row stays out
CREATE TABLE myrsi_import.fixes (i bigint PRIMARY KEY, t text NOT NULL, p jsonb NOT NULL DEFAULT '{}', x text);
CREATE TABLE myrsi_import.told (code text NOT NULL, quiet boolean NOT NULL, n bigint NOT NULL, PRIMARY KEY (code, quiet));
CREATE VIEW myrsi_import.now AS SELECT r.i, r.t, r.r || coalesce(f.p, '{}') AS r, r.e FROM myrsi_import.rows r LEFT JOIN myrsi_import.fixes f ON f.i = r.i WHERE f.x IS NULL;
CREATE VIEW myrsi_import.keyed AS SELECT r.i, r.t, r.k || coalesce(f.p, '{}') AS k, r.e FROM myrsi_import.rows r LEFT JOIN myrsi_import.fixes f ON f.i = r.i WHERE f.x IS NULL;

-- Nothing of this is anybody's but the functions'
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = 'myrsi_import'::regnamespace AND relkind IN ('r', 'v') LOOP
    EXECUTE format('REVOKE ALL ON myrsi_import.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = 'myrsi_import'::regnamespace AND relkind = 'r' LOOP
    EXECUTE format('ALTER TABLE myrsi_import.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

CREATE FUNCTION myrsi_import.leave() RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DROP FUNCTION IF EXISTS public.myrsi_import_state(), public.myrsi_import_put(uuid, integer, text, text, jsonb), public.myrsi_import_check(integer),
    public.myrsi_import_run(integer, uuid, text, jsonb, jsonb), public.myrsi_import_clear(), public.myrsi_import_remove();
  DROP SCHEMA IF EXISTS myrsi_import CASCADE;
  NOTIFY pgrst, 'reload schema';
END $$;

CREATE FUNCTION myrsi_import.empty() RETURNS void LANGUAGE sql SET search_path = '' AS $$
  TRUNCATE myrsi_import.parts, myrsi_import.rows, myrsi_import.pictures, myrsi_import.fixes, myrsi_import.told RESTART IDENTITY;
  UPDATE myrsi_import.state SET export = NULL, header = NULL, ended = NULL, last_at = NULL, bytes = 0, digest = NULL, checked_by = NULL, summary = NULL;
$$;

-- Each call begins here. False: the two days are over and everything here has just been removed
CREATE FUNCTION myrsi_import.open() RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE s myrsi_import.state;
BEGIN
  IF NOT pg_try_advisory_xact_lock(160010, 2) THEN RAISE EXCEPTION 'The import is busy. Try again in a minute.' USING DETAIL = 'busy'; END IF;
  SELECT * INTO STRICT s FROM myrsi_import.state;
  IF s.opened_at < now() - make_interval(hours => 48) THEN PERFORM myrsi_import.leave(); RETURN false; END IF;
  IF s.last_at < now() - make_interval(hours => 24) THEN PERFORM myrsi_import.empty(); END IF;
  RETURN true;
END $$;

CREATE FUNCTION myrsi_import.note(p_code text, p_n bigint, p_quiet boolean DEFAULT false) RETURNS void LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO myrsi_import.told AS o (code, quiet, n) SELECT p_code, p_quiet, p_n WHERE p_n > 0 ON CONFLICT (code, quiet) DO UPDATE SET n = o.n + excluded.n;
$$;

-- The refusals more than one place has. DETAIL is for the log and for tests: a table, a column or a rule, never a value
CREATE FUNCTION myrsi_import.refuse(p_why text, p_detail text DEFAULT '') RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION USING MESSAGE = CASE p_why
    WHEN 'newer' THEN 'This file is from a newer MyRSI version. Update your server first.'
    WHEN 'file' THEN 'This is not a current myrsi.org export, or the file was changed or cut off. Export your org again at manage.myrsi.org.'
    WHEN 'moved' THEN 'The org changed during the export. Export it again at a quiet time.'
    WHEN 'again' THEN 'Check the file again before importing.'
    ELSE p_why END, DETAIL = p_why || ':' || p_detail;
END $$;

-- What stands in tables that a new server leaves empty: their names, in the order of the alphabet
CREATE FUNCTION myrsi_import.in_use() RETURNS text[] LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_ok text[];
  v_t text;
  v_some boolean;
  v_in text[] := '{}';
BEGIN
  SELECT string_to_array(concat_ws(' ', r -> 'new' ->> 'replaced', r -> 'new' ->> 'cleared', r -> 'new' ->> 'kept'), ' ') INTO v_ok FROM myrsi_import.rulings;
  FOR v_t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> ALL (v_ok) ORDER BY 1 LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', v_t) INTO v_some;
    IF v_some THEN v_in := v_in || v_t; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.quartermaster_catalog WHERE organization_id IS NOT NULL) THEN v_in := v_in || 'quartermaster_catalog'::text; END IF;
  RETURN v_in;
END $$;

-- The same in words, at most six kinds. A table no file has is called by its name. Requests come from anybody who signs in, and the Admin can delete them
CREATE FUNCTION myrsi_import.in_use_said(p_members bigint, p_in text[]) RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_members <= 1 AND p_in <> '{}' AND p_in <@ '{service_requests,status_history,request_responders}' THEN 'This server has requests. Answer and delete them, then import the org.'
    ELSE format('This server is already in use: %s. An org can only be imported into a new server.', string_agg(CASE WHEN o = 7 THEN 'other records' ELSE x END, ', ' ORDER BY o)) END
  FROM (SELECT x, row_number() OVER (ORDER BY min(o)) AS o FROM (
    SELECT p_members || ' members' AS x, 0::bigint AS o WHERE p_members > 1
    UNION ALL SELECT coalesce((SELECT k.said FROM myrsi_import.tables k WHERE k.t = u.t), CASE WHEN u.t ~ '^(alliance_|myrsi_ally_|org_alliances)' THEN 'alliances' ELSE replace(u.t, '_', ' ') END), u.o FROM unnest(p_in) WITH ORDINALITY u(t, o)) z GROUP BY x) y WHERE o < 8
$$;

-- Whether this server is new. Answers how many signed in early
CREATE FUNCTION myrsi_import.only_new(p_by integer) RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_in text[];
  v_members bigint;
  v_early integer;
BEGIN
  -- Somebody who signed in early is still a client. Anybody else was let in
  SELECT count(*) FILTER (WHERE u.id <> p_by AND NOT (r.is_system AND lower(btrim(r.name)) = 'client')), count(*) FILTER (WHERE u.id <> p_by) INTO v_members, v_early
    FROM public.users u JOIN public.roles r ON r.id = u.role_id;
  IF EXISTS (SELECT 1 FROM public.settings WHERE key = 'imported_org') THEN RAISE EXCEPTION 'An org was already imported into this server.' USING DETAIL = 'in_use:imported_org'; END IF;
  v_in := myrsi_import.in_use();
  IF v_in <> '{}' OR v_members > 0 THEN RAISE EXCEPTION USING MESSAGE = myrsi_import.in_use_said(v_members + 1, v_in), DETAIL = 'in_use:' || coalesce(v_in[1], 'users'); END IF;
  RETURN v_early;
END $$;

-- The places of a row that name a picture, by hosted's own list of where one can stand. The same words anywhere else are what somebody typed, and stay
CREATE FUNCTION myrsi_import.pictures_of(p_t text, p_r jsonb) RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(z.c, z.v), '{}') FROM (SELECT x.c, CASE WHEN p_t = 'settings' THEN p_r -> 'value' ELSE p_r END -> x.c AS v FROM myrsi_import.places x WHERE x.t = CASE WHEN p_t = 'settings' THEN p_r ->> 'key' ELSE p_t END) z
    WHERE strpos(z.v::text, 'myrsi-picture:') > 0
$$;

-- Pictures: a name becomes the address this server stored it under. One without an address goes, in a document with the whole image
CREATE FUNCTION myrsi_import.pictures_in(p_v jsonb, p_map jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_s text;
  v_m text;
BEGIN
  IF strpos(p_v::text, 'myrsi-picture:') = 0 THEN RETURN p_v; END IF;
  CASE jsonb_typeof(p_v)
  WHEN 'object' THEN RETURN (SELECT jsonb_object_agg(key, myrsi_import.pictures_in(value, p_map)) FROM jsonb_each(p_v));
  WHEN 'array' THEN RETURN (SELECT coalesce(jsonb_agg(myrsi_import.pictures_in(value, p_map) ORDER BY o), '[]') FROM jsonb_array_elements(p_v) WITH ORDINALITY AS x(value, o)
    WHERE NOT (jsonb_typeof(value) = 'object' AND value ->> 'type' = 'image' AND value #>> '{attrs,src}' LIKE 'myrsi-picture:%' AND NOT p_map ? substr(value #>> '{attrs,src}', 15)));
  ELSE NULL;
  END CASE;
  v_s := p_v #>> '{}';
  IF v_s ~ '^\s*[\[{]' THEN
    BEGIN
      RETURN to_jsonb(myrsi_import.pictures_in(v_s::jsonb, p_map)::text);
    EXCEPTION WHEN data_exception THEN NULL;
    END;
  END IF;
  IF v_s ~ '^myrsi-picture:[a-z-]+/[A-Za-z0-9._-]+$' THEN RETURN coalesce(p_map -> substr(v_s, 15), 'null'); END IF;
  FOR v_m IN SELECT DISTINCT m[1] FROM regexp_matches(v_s, 'myrsi-picture:([a-z-]+/[A-Za-z0-9._-]+)', 'g') m ORDER BY 1 DESC LOOP
    IF p_map ? v_m THEN v_s := replace(v_s, 'myrsi-picture:' || v_m, p_map ->> v_m);
    ELSE v_s := replace(regexp_replace(v_s, '<img[^>]*myrsi-picture:' || replace(v_m, '.', '\.') || '[^>]*>', '', 'gi'), 'myrsi-picture:' || v_m, ''); END IF;
  END LOOP;
  RETURN to_jsonb(v_s);
END $$;

-- What a table's columns are filled from: the row, a value of ours, nothing, or the column's own default where the file is silent
CREATE FUNCTION myrsi_import.values_of(p_t text, OUT cols text, OUT vals text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum),
    string_agg(CASE WHEN t.sets ? a.attname::text THEN format('(%s)::%s', t.sets ->> a.attname::text, format_type(a.atttypid, a.atttypmod))
      WHEN a.attname = ANY (t.empties) THEN format('NULL::%s', format_type(a.atttypid, a.atttypmod))
      WHEN a.attname <> ALL (t.cols) THEN format('(%s)::%s', coalesce(pg_get_expr(d.adbin, d.adrelid), 'NULL'), format_type(a.atttypid, a.atttypmod))
      WHEN d.adbin IS NULL THEN format('x.%I', a.attname)
      ELSE format('CASE WHEN n.r ? %L THEN x.%I ELSE %s END', a.attname, a.attname, pg_get_expr(d.adbin, d.adrelid)) END, ', ' ORDER BY a.attnum)
  FROM myrsi_import.tables t JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || t.t) AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE t.t = p_t AND a.attgenerated = '' AND (a.attidentity = '' OR a.attname = ANY (t.cols) OR t.sets ? a.attname::text)
$$;

-- The words for a server that holds something already, or null. For the page, which asks often: a table somebody has locked is not waited for
CREATE FUNCTION myrsi_import.used() RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' SET lock_timeout = '200ms' AS $$
DECLARE v_in text[];
BEGIN
  v_in := myrsi_import.in_use();
  RETURN CASE WHEN v_in <> '{}' THEN myrsi_import.in_use_said(0, v_in) END;
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $$;

CREATE FUNCTION public.myrsi_import_state() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s myrsi_import.state;
BEGIN
  IF NOT myrsi_import.open() THEN RETURN '{"gone":true}'; END IF;
  SELECT * INTO STRICT s FROM myrsi_import.state;
  RETURN jsonb_build_object('gone', false, 'closes_at', s.opened_at + make_interval(hours => 48), 'export', s.export, 'header', s.header, 'next', (SELECT count(*) FROM myrsi_import.parts), 'whole', s.ended IS NOT NULL,
    'bytes', s.bytes, 'digest', s.digest, 'checked_by', s.checked_by, 'summary', s.summary, 'used', myrsi_import.used(), 'database_bytes', pg_database_size(current_database()));
END $$;

-- Takes one part of the file, checked by the server before. Parts come in order; the same part again is answered and not taken twice
CREATE FUNCTION public.myrsi_import_put(p_export uuid, p_n integer, p_table text, p_seal text, p_rows jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET statement_timeout = '300s' AS $$
DECLARE
  s myrsi_import.state;
  t myrsi_import.tables;
  v_next integer;
  v_n integer;
  v_bad text;
BEGIN
  IF NOT myrsi_import.open() THEN RETURN '{"gone":true}'; END IF;
  SELECT * INTO STRICT s FROM myrsi_import.state;
  SELECT count(*) INTO v_next FROM myrsi_import.parts;
  IF p_export IS NULL OR p_n IS NULL OR p_n < 0 OR p_table IS NULL OR coalesce(p_seal, '') = '' OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN PERFORM myrsi_import.refuse('file', 'part'); END IF;
  IF s.export IS NOT NULL AND s.export <> p_export THEN RAISE EXCEPTION 'Another file is already uploaded. Press Start over first.' USING DETAIL = 'other_file'; END IF;
  IF p_n < v_next THEN
    IF NOT EXISTS (SELECT 1 FROM myrsi_import.parts p WHERE p.n = p_n AND p.seal = p_seal AND p.t = p_table) THEN PERFORM myrsi_import.refuse('file', 'order'); END IF;
    RETURN jsonb_build_object('gone', false, 'next', v_next);
  END IF;
  IF p_n > v_next OR s.ended IS NOT NULL OR (p_n = 0) <> (p_table = 'header') THEN PERFORM myrsi_import.refuse('file', 'order'); END IF;
  v_n := jsonb_array_length(p_rows);
  s.bytes := s.bytes + octet_length(p_rows::text);
  IF s.bytes > 100000000 OR (SELECT count(*) FROM myrsi_import.rows) + v_n > 500000 THEN
    RAISE EXCEPTION 'This org exceeds the import limit of 500,000 records and 100 MB. Open an issue on GitHub for help.' USING DETAIL = 'too_large';
  END IF;
  IF p_table = 'header' THEN
    s.header := p_rows -> 0;
    IF s.header ->> 'version' ~ '^\d{1,9}$' AND (s.header ->> 'version')::integer > 2 THEN PERFORM myrsi_import.refuse('newer', 'version'); END IF;
    IF v_n <> 1 OR s.header ->> 'version' IS DISTINCT FROM '2' OR s.header -> 'sealed' IS DISTINCT FROM 'true' OR s.header ->> 'exportId' IS DISTINCT FROM p_export::text OR jsonb_typeof(s.header -> 'sourceOrg') IS DISTINCT FROM 'object'
      OR jsonb_typeof(s.header -> 'tableOrder') IS DISTINCT FROM 'array' THEN PERFORM myrsi_import.refuse('file', 'header'); END IF;
    SELECT string_agg(x, ' ') INTO v_bad FROM jsonb_array_elements_text(s.header -> 'tableOrder') x WHERE NOT EXISTS (SELECT 1 FROM myrsi_import.tables k WHERE k.t = x);
    IF v_bad IS NOT NULL THEN PERFORM myrsi_import.refuse('newer', left(v_bad, 200)); END IF;
  ELSIF p_table = 'pictures' THEN
    INSERT INTO myrsi_import.pictures SELECT x ->> 'name' FROM jsonb_array_elements(p_rows) x ON CONFLICT DO NOTHING;
  ELSIF p_table = 'end' THEN
    s.ended := coalesce(p_rows -> 0, '{}');
  ELSE
    SELECT * INTO t FROM myrsi_import.tables k WHERE k.t = p_table;
    IF NOT FOUND THEN PERFORM myrsi_import.refuse('newer', left(p_table, 60)); END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE jsonb_typeof(x) <> 'object') THEN PERFORM myrsi_import.refuse('file', p_table); END IF;
    SELECT string_agg(DISTINCT c, ' ') INTO v_bad FROM jsonb_array_elements(p_rows) x, jsonb_object_keys(x) c WHERE c <> ALL (t.cols) AND c <> ALL (t.beside);
    IF v_bad IS NOT NULL THEN PERFORM myrsi_import.refuse('newer', p_table || '.' || left(v_bad, 200)); END IF;
    -- One that guards something, or is money or stock, never falls back to a default
    SELECT string_agg(DISTINCT c, ' ') INTO v_bad FROM jsonb_array_elements(p_rows) x, unnest(t.needs) c WHERE NOT x ? c;
    IF v_bad IS NOT NULL THEN PERFORM myrsi_import.refuse('file', p_table || '.' || v_bad); END IF;
    IF NOT t.stays THEN
      BEGIN
        -- OFFSET 0: a row is turned into its types once, not once for each of its columns
        EXECUTE format($q$
          INSERT INTO myrsi_import.rows (t, k, r, e, pic)
          SELECT %1$L, (SELECT coalesce(jsonb_object_agg(c, y.r -> c), '{}') FROM unnest($2) c WHERE y.r ? c), y.r, y.e, strpos(y.r::text, 'myrsi-picture:') > 0
          FROM (SELECT x.o, x.v, (SELECT coalesce(jsonb_object_agg(c, x.v -> c), '{}') FROM unnest($3) c WHERE x.v ? c) AS e,
            (SELECT jsonb_object_agg(c, j.v -> c) FROM jsonb_object_keys(x.v - $3) c) AS r
            FROM jsonb_array_elements($1) WITH ORDINALITY AS x(v, o) CROSS JOIN LATERAL (SELECT to_jsonb(jsonb_populate_record(NULL::public.%1$I, x.v - $3)) AS v OFFSET 0) j OFFSET 0) y ORDER BY y.o $q$, p_table)
          USING p_rows, t.keys, t.beside;
      EXCEPTION WHEN data_exception OR datatype_mismatch OR statement_too_complex THEN
        PERFORM myrsi_import.refuse('file', p_table || ' ' || SQLSTATE);
      END;
    END IF;
  END IF;
  INSERT INTO myrsi_import.parts VALUES (p_n, p_table, p_seal, v_n);
  UPDATE myrsi_import.state SET export = p_export, header = s.header, ended = s.ended, bytes = s.bytes, last_at = now(), digest = NULL, checked_by = NULL, summary = NULL;
  RETURN jsonb_build_object('gone', false, 'next', v_next + 1);
END $$;

-- Which of the file's own roles is Client, Member, Dispatcher and Admin: by name, a renamed one by what is left, as the app places them
CREATE FUNCTION myrsi_import.system_roles(OUT client integer, OUT member integer, OUT dispatcher integer, OUT admin integer) LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_ids integer[];
  v_names text[];
  v_all integer[] := ARRAY[NULL, NULL, NULL, NULL]::integer[];
  v_seed CONSTANT text[] := ARRAY['client', 'member', 'dispatcher', 'admin'];
BEGIN
  SELECT array_agg((r ->> 'id')::integer ORDER BY (r ->> 'id')::integer), array_agg(lower(btrim(r ->> 'name')) ORDER BY (r ->> 'id')::integer) INTO v_ids, v_names
    FROM myrsi_import.now WHERE t = 'roles' AND r -> 'is_system' = 'true';
  FOR k IN 1..4 LOOP
    IF cardinality(array_positions(v_names, v_seed[k])) > 1 THEN v_ids := NULL; EXIT; END IF;
    v_all[k] := v_ids[array_position(v_names, v_seed[k])];
  END LOOP;
  IF cardinality(v_ids) = 4 THEN
    IF cardinality(array_remove(v_all, NULL)) = 3 THEN v_all[array_position(v_all, NULL)] := (SELECT x FROM unnest(v_ids) x WHERE x <> ALL (array_remove(v_all, NULL)));
    ELSIF v_all[1] IS NOT NULL THEN
      FOR k IN 2..4 LOOP IF v_all[k] IS NULL AND v_names[k] <> ALL (v_seed) THEN v_all[k] := v_ids[k]; END IF; END LOOP;
    END IF;
  END IF;
  IF cardinality(array_remove(v_all, NULL)) IS DISTINCT FROM 4 OR (SELECT count(DISTINCT x) FROM unnest(v_all) x) <> 4 THEN
    RAISE EXCEPTION 'The org needs one Client, one Member, one Dispatcher and one Admin role. Correct its roles at myrsi.org and export it again.' USING DETAIL = 'roles';
  END IF;
  client := v_all[1]; member := v_all[2]; dispatcher := v_all[3]; admin := v_all[4];
END $$;

-- The rights each role will have here. Admin has all there are, Client what a client is given, Member nothing that is sensitive
CREATE FUNCTION myrsi_import.granted() RETURNS TABLE (role_id integer, permission_id integer, sensitive boolean) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT DISTINCT g.role_id, p.id::integer, coalesce(k.kind, 'sensitive') = 'sensitive'
  FROM myrsi_import.system_roles() s CROSS JOIN public.permissions p LEFT JOIN myrsi_import.rights k ON k.name = p.name CROSS JOIN LATERAL (
    SELECT s.admin AS role_id UNION SELECT s.client WHERE (SELECT r -> 'client' ? p.name::text FROM myrsi_import.rulings)
    UNION SELECT (n.r ->> 'role_id')::integer FROM myrsi_import.now n WHERE n.t = 'role_permissions' AND n.e #>> '{permissions,name}' = p.name AND (n.r ->> 'role_id')::integer NOT IN (s.admin, s.client)
      AND NOT ((n.r ->> 'role_id')::integer = s.member AND coalesce(k.kind, 'sensitive') = 'sensitive')
  ) g WHERE coalesce(k.kind, '') <> 'retired'
$$;

-- An entry of the lists of the game is found by its outside key
CREATE TABLE myrsi_import.game (list text NOT NULL, j jsonb NOT NULL, id bigint, PRIMARY KEY (list, j));
REVOKE ALL ON myrsi_import.game FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE myrsi_import.game ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION myrsi_import.match() RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v record;
  v_n bigint;
BEGIN
  TRUNCATE myrsi_import.game;
  INSERT INTO myrsi_import.game (list, j) SELECT DISTINCT k.key, k.value FROM myrsi_import.rows r, jsonb_each(r.e) k WHERE r.t <> 'role_permissions' AND jsonb_typeof(k.value) = 'object';
  UPDATE myrsi_import.game g SET id = coalesce((SELECT min(s.id) FROM public.platform_ships s WHERE s.external_uuid::text = g.j ->> 'external_uuid'), (SELECT min(s.id) FROM public.platform_ships s WHERE s.external_api_id::text = g.j ->> 'external_api_id')) WHERE g.list = 'platform_ships';
  UPDATE myrsi_import.game g SET id = (SELECT min(s.id) FROM public.platform_locations s WHERE s.kind = g.j ->> 'kind' AND s.external_id::text = g.j ->> 'external_id') WHERE g.list = 'platform_locations';
  UPDATE myrsi_import.game g SET id = (SELECT min(s.id) FROM public.warehouse_platform_commodities s WHERE s.external_id::text = g.j ->> 'external_id') WHERE g.list = 'warehouse_platform_commodities';
  UPDATE myrsi_import.game g SET id = (SELECT min(s.id) FROM public.marketplace_categories s WHERE s.slug = g.j ->> 'slug') WHERE g.list = 'marketplace_categories';
  UPDATE myrsi_import.game g SET id = m.id FROM (SELECT g2.j, min(s.id) AS id FROM myrsi_import.game g2 JOIN public.quartermaster_catalog s ON s.organization_id IS NULL AND (s.external_uuid::text = g2.j ->> 'external_uuid' OR s.external_id::text = g2.j ->> 'external_id')
    WHERE g2.list = 'quartermaster_catalog' AND g2.j ->> 'source' IS DISTINCT FROM 'custom' GROUP BY g2.j) m WHERE g.list = 'quartermaster_catalog' AND g.j = m.j;
  IF EXISTS (SELECT 1 FROM myrsi_import.game WHERE list = 'platform_ships') AND NOT EXISTS (SELECT 1 FROM public.platform_ships) THEN
    RAISE EXCEPTION 'Update game data first. Without it, your ships cannot be imported.' USING DETAIL = 'no_lists';
  END IF;
  -- The org's own items, numbered after those that are here
  INSERT INTO myrsi_import.fixes (i, t, p) SELECT r.i, r.t, jsonb_build_object('id', (SELECT coalesce(max(id), 0) FROM public.quartermaster_catalog) + row_number() OVER (ORDER BY r.i)) FROM myrsi_import.rows r WHERE r.t = 'quartermaster_catalog';
  IF EXISTS (SELECT 1 FROM myrsi_import.rows WHERE t = 'quartermaster_catalog' AND r ->> 'source' IS DISTINCT FROM 'custom') THEN PERFORM myrsi_import.refuse('file', 'quartermaster_catalog.source'); END IF;
  FOR v IN SELECT split_part(key, '.', 1) AS t, split_part(key, '.', 2) AS c, value ->> 'list' AS list, value ->> 'missing' AS missing FROM myrsi_import.rulings, jsonb_each(r -> 'lists') ORDER BY key LOOP
    INSERT INTO myrsi_import.fixes AS f (i, t, p, x)
      SELECT r.i, r.t, jsonb_build_object(v.c, coalesce(own.id, g.id)) || CASE WHEN v.missing = 'name' AND own.id IS NULL AND g.id IS NULL AND r.e -> v.list ->> 'name' <> '' AND coalesce(r.r ->> 'custom_name', '') = ''
          THEN jsonb_build_object('custom_name', r.e -> v.list ->> 'name') ELSE '{}' END,
        CASE WHEN v.missing = 'leave' AND own.id IS NULL AND g.id IS NULL AND (g.j IS NOT NULL OR jsonb_typeof(r.k -> v.c) <> 'null') THEN 'list' END
      FROM myrsi_import.rows r LEFT JOIN myrsi_import.game g ON g.list = v.list AND g.j = r.e -> v.list
      LEFT JOIN (SELECT o.k -> 'id' AS was, (f2.p ->> 'id')::bigint AS id FROM myrsi_import.rows o JOIN myrsi_import.fixes f2 ON f2.i = o.i WHERE o.t = 'quartermaster_catalog') own ON v.list = 'quartermaster_catalog' AND own.was = r.k -> v.c
      WHERE r.t = v.t AND (g.j IS NOT NULL OR jsonb_typeof(r.k -> v.c) <> 'null')
      ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p, x = coalesce(f.x, excluded.x);
    SELECT count(*) INTO v_n FROM myrsi_import.rows r JOIN myrsi_import.fixes f ON f.i = r.i WHERE r.t = v.t AND f.p ? v.c AND f.p ->> v.c IS NULL;
    PERFORM myrsi_import.note('list:' || v.t || '.' || v.c, v_n);
  END LOOP;
  -- A template names ships by myrsi.org's own numbers. The hangars in the same file say which ship a number is
  INSERT INTO myrsi_import.fixes AS f (i, t, p)
    SELECT r.i, r.t, jsonb_build_object('payload', jsonb_set(r.r -> 'payload', '{elements}', (SELECT jsonb_agg(CASE WHEN NOT z.el ? 'shipId' THEN z.el WHEN m.id IS NULL THEN z.el - 'shipId' ELSE jsonb_set(z.el, '{shipId}', to_jsonb(m.id)) END ORDER BY z.o)
      FROM jsonb_array_elements(r.r #> '{payload,elements}') WITH ORDINALITY AS z(el, o)
      LEFT JOIN (SELECT DISTINCT ON (s.k -> 'ship_id') s.k -> 'ship_id' AS was, g.id FROM myrsi_import.rows s JOIN myrsi_import.game g ON g.list = 'platform_ships' AND g.j = s.e -> 'platform_ships' WHERE s.t = 'user_ships' ORDER BY s.k -> 'ship_id') m ON m.was = z.el -> 'shipId')))
    FROM myrsi_import.rows r WHERE r.t = 'operation_templates' AND jsonb_typeof(r.r #> '{payload,elements}') = 'array' AND jsonb_array_length(r.r #> '{payload,elements}') > 0
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.r #> '{payload,elements}') z WHERE jsonb_typeof(z) <> 'object')
    ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  SELECT count(*) INTO v_n FROM myrsi_import.rows r JOIN myrsi_import.fixes f ON f.i = r.i, jsonb_array_elements(r.r #> '{payload,elements}') WITH ORDINALITY AS z(el, o)
    WHERE r.t = 'operation_templates' AND f.p ? 'payload' AND z.el ? 'shipId' AND NOT (f.p #> ARRAY['payload', 'elements', (z.o - 1)::text]) ? 'shipId';
  PERFORM myrsi_import.note('list:operation_templates.payload', v_n);
END $$;

-- What older rows need before the rules of this version take them, in the words the upgrade from 15.x uses
CREATE FUNCTION myrsi_import.repair() RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v record;
  v_n bigint;
  v_actor CONSTANT text := '^(user:[0-9]{1,12}|system:[a-z][a-z0-9_-]{0,39})$';
  v_space CONSTANT text := E' \t\r\n';
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('election_reason', 'government_elections', $q$'conclusion_reason', CASE WHEN btrim(coalesce(r ->> 'conclusion_reason', ''), $2) = '' THEN 'Ended before version 16; no reason was recorded.' ELSE left(btrim(r ->> 'conclusion_reason', $2), 497) || '...' END$q$,
      $q$r ->> 'status' IN ('Void', 'Cancelled') AND char_length(btrim(coalesce(r ->> 'conclusion_reason', ''), $2)) NOT BETWEEN 1 AND 500$q$),
    ('old_words', 'government_elections', $q$'candidacy_opened_by', CASE WHEN r ->> 'candidacy_opened_by' ~ $1 THEN r ->> 'candidacy_opened_by' END, 'nominations_closed_by', CASE WHEN r ->> 'nominations_closed_by' ~ $1 THEN r ->> 'nominations_closed_by' END,
      'voting_opened_by', CASE WHEN r ->> 'voting_opened_by' ~ $1 THEN r ->> 'voting_opened_by' END, 'polls_closed_by', CASE WHEN r ->> 'polls_closed_by' ~ $1 THEN r ->> 'polls_closed_by' END, 'ended_by', CASE WHEN r ->> 'ended_by' ~ $1 THEN r ->> 'ended_by' END,
      'count_outcome', CASE WHEN r ->> 'count_outcome' IN ('elected', 'runoff', 'no_quorum', 'no_votes', 'inconclusive', 'tie') THEN r ->> 'count_outcome' END,
      'flag_reason', CASE WHEN r ->> 'flag_reason' IN ('missed', 'too_few_candidates', 'electorate_unknown', 'count_failed', 'runoff_unscheduled') THEN r ->> 'flag_reason' END$q$,
      $q$NOT (coalesce(r ->> 'candidacy_opened_by', 'user:1') ~ $1 AND coalesce(r ->> 'nominations_closed_by', 'user:1') ~ $1 AND coalesce(r ->> 'voting_opened_by', 'user:1') ~ $1 AND coalesce(r ->> 'polls_closed_by', 'user:1') ~ $1 AND coalesce(r ->> 'ended_by', 'user:1') ~ $1
      AND coalesce(r ->> 'count_outcome', 'tie') IN ('elected', 'runoff', 'no_quorum', 'no_votes', 'inconclusive', 'tie') AND coalesce(r ->> 'flag_reason', 'missed') IN ('missed', 'too_few_candidates', 'electorate_unknown', 'count_failed', 'runoff_unscheduled'))$q$),
    ('old_words', 'government_motions', $q$'concluded_by', NULL$q$, $q$r ->> 'concluded_by' !~ $1$q$),
    ('term_end', 'government_position_holders', $q$'term_ends_at', NULL$q$, $q$(r ->> 'term_ends_at')::timestamptz <= (r ->> 'started_at')::timestamptz$q$),
    ('verdict_note', 'academy_outcome_results', $q$'note', 'No note was recorded before version 16.'$q$, $q$r ->> 'verdict' = 'not_yet_competent' AND r ->> 'note' IS NULL$q$),
    ('long_text', 'operation_log_entries', $q$'log_entry', left(r ->> 'log_entry', 1997) || '...'$q$, $q$char_length(r ->> 'log_entry') > 2000$q$),
    ('old_words', 'operation_log_entries', $q$'section', NULL$q$, $q$r ->> 'section' NOT IN ('situation', 'mission', 'execution', 'admin', 'command')$q$),
    -- One proven owner for each RSI handle: the account that had it first
    ('same_handle', 'users', $q$'rsi_verified', false$q$, $q$i IN (SELECT i FROM (SELECT i, row_number() OVER (PARTITION BY lower(r ->> 'rsi_handle') ORDER BY (r ->> 'id')::integer) AS n FROM myrsi_import.now WHERE t = 'users' AND r ->> 'rsi_handle' <> '' AND r ->> 'deleted_at' IS NULL AND r ->> 'departed_at' IS NULL) d WHERE d.n > 1)$q$),
    -- One report and one advisory for each id a source gave: the latest keeps the id
    ('same_source', 'intel_reports', $q$'external_id', NULL$q$, $q$i IN (SELECT i FROM (SELECT i, row_number() OVER (PARTITION BY r ->> 'source_feed_id', r ->> 'external_id' ORDER BY (r ->> 'created_at')::timestamptz DESC, i) AS n FROM myrsi_import.now WHERE t = 'intel_reports' AND r ->> 'source_feed_id' IS NOT NULL AND r ->> 'external_id' IS NOT NULL) d WHERE d.n > 1)$q$),
    ('same_source', 'warrants', $q$'external_id', NULL$q$, $q$i IN (SELECT i FROM (SELECT i, row_number() OVER (PARTITION BY r ->> 'source_feed_id', r ->> 'external_id' ORDER BY (r ->> 'created_at')::timestamptz DESC, i) AS n FROM myrsi_import.now WHERE t = 'warrants' AND r ->> 'source_feed_id' IS NOT NULL AND r ->> 'external_id' IS NOT NULL) d WHERE d.n > 1)$q$),
    -- One open request for each person: the one that has come furthest stays open
    ('second_request', 'service_requests', $q$'status', 'Cancelled', 'closed_at', now()$q$, $q$i IN (SELECT i FROM (SELECT i, row_number() OVER (PARTITION BY r ->> 'client_id' ORDER BY array_position(ARRAY['In-Progress', 'Accepted', 'Triaged', 'Submitted'], r ->> 'status'), (r ->> 'created_at')::timestamptz DESC, i) AS n
      FROM myrsi_import.now WHERE t = 'service_requests' AND r ->> 'client_id' IS NOT NULL AND r ->> 'unregistered_client_rsi_handle' IS NULL AND r ->> 'status' IN ('Submitted', 'Triaged', 'Accepted', 'In-Progress')) d WHERE d.n > 1)$q$)
  ) AS x(code, t, sets, hit) LOOP
    EXECUTE format('INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT i, t, jsonb_build_object(%s) FROM myrsi_import.now WHERE t = %L AND $1 IS NOT NULL AND $2 IS NOT NULL AND (%s) ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p', v.sets, v.t, v.hit) USING v_actor, v_space;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    PERFORM myrsi_import.note('repair:' || v.code, v_n);
  END LOOP;

  -- Somebody who asked for one job twice has asked once, with everything they wrote
  INSERT INTO myrsi_import.fixes AS f (i, t, p, x)
    SELECT i, 'hr_job_applications', CASE WHEN n = 1 AND words IS NOT NULL THEN jsonb_build_object('statement', words) ELSE '{}' END, CASE WHEN n > 1 THEN 'twice' END FROM (
      SELECT i, row_number() OVER w AS n, count(*) OVER (PARTITION BY r ->> 'applicant_id', r ->> 'job_id') AS all_n,
        (SELECT string_agg(DISTINCT nullif(btrim(y.r ->> 'statement'), ''), E'\n\n') FROM myrsi_import.now y WHERE y.t = 'hr_job_applications' AND y.r ->> 'applicant_id' = z.r ->> 'applicant_id' AND y.r ->> 'job_id' = z.r ->> 'job_id') AS words
      FROM myrsi_import.now z WHERE t = 'hr_job_applications' AND r ->> 'applicant_id' IS NOT NULL AND r ->> 'job_id' IS NOT NULL WINDOW w AS (PARTITION BY r ->> 'applicant_id', r ->> 'job_id' ORDER BY (r ->> 'created_at')::timestamptz DESC, i)) d WHERE all_n > 1
    ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p, x = coalesce(f.x, excluded.x);
  SELECT count(*) INTO v_n FROM myrsi_import.fixes WHERE t = 'hr_job_applications' AND x = 'twice';
  PERFORM myrsi_import.note('repair:second_application', v_n);
  -- Two lost items of one name, or two numbers of one item, are one level
  INSERT INTO myrsi_import.fixes AS f (i, t, x) SELECT i, 'quartermaster_levels', 'twice' FROM (SELECT i, row_number() OVER (PARTITION BY r ->> 'location_id', r ->> 'catalog_id', r ->> 'custom_name' ORDER BY i) AS n FROM myrsi_import.now WHERE t = 'quartermaster_levels') d WHERE n > 1
    ON CONFLICT (i) DO UPDATE SET x = coalesce(f.x, excluded.x);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM myrsi_import.note('repair:same_level', v_n);
  -- Who broke the glass is on the list of the case only as a record of it, and the glass itself does not travel. Without this the record would open the case for good
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT a.i, a.t, jsonb_build_object('removed_at', now(), 'removed_reason', 'They broke the glass at myrsi.org. That ended with the import.') FROM myrsi_import.now a
    WHERE a.t = 'hr_case_access' AND a.r ->> 'removed_at' IS NULL AND a.r -> 'can_write' = 'false' AND EXISTS (SELECT 1 FROM myrsi_import.now l WHERE l.t = 'hr_application_logs' AND l.r ->> 'entry_kind' = 'break_glass' AND l.r -> 'application_id' = a.r -> 'case_id' AND l.r -> 'user_id' = a.r -> 'user_id')
    ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM myrsi_import.note('repair:glass', v_n, true);
END $$;

-- Every link has to lead to a row that comes. What leads nowhere is answered as ruled, until nothing changes any more
CREATE FUNCTION myrsi_import.follow() RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  l record;
  v_out text[];
  v_new text[];
  v_n bigint;
  v_also text;
  v_guarded text[];
  v_hit boolean;
BEGIN
  SELECT string_to_array(r ->> 'guarded', ' ') INTO v_guarded FROM myrsi_import.rulings;
  -- Into a table that does not travel: myrsi.org empties these, so a number there is somebody else's
  FOR l IN SELECT k.* FROM myrsi_import.links k JOIN myrsi_import.tables t ON t.t = k.t WHERE NOT k.inside AND k.c <> ALL (t.empties) AND NOT t.stays AND NOT EXISTS (SELECT 1 FROM myrsi_import.rulings u WHERE u.r -> 'lists' ? (k.t || '.' || k.c) OR k.t = 'role_permissions') LOOP
    SELECT EXISTS (SELECT 1 FROM myrsi_import.rows r WHERE r.t = l.t AND r.k ->> l.c IS NOT NULL) INTO v_hit;
    IF v_hit THEN PERFORM myrsi_import.refuse('file', l.t || '.' || l.c); END IF;
  END LOOP;
  LOOP
    v_new := '{}';
    FOR l IN SELECT k.* FROM myrsi_import.links k JOIN myrsi_import.tables t ON t.t = k.t WHERE k.inside AND NOT t.stays AND (v_out IS NULL OR k.ft = ANY (v_out)) AND NOT EXISTS (SELECT 1 FROM myrsi_import.rulings u WHERE u.r -> 'lists' ? (k.t || '.' || k.c)) ORDER BY t.at, k.c, k.ft LOOP
      SELECT coalesce(string_agg(format(' AND (n.k ->> %1$L IS NULL OR g.k -> %2$L = n.k -> %1$L)', v ->> 0, v ->> 1), ''), '') INTO v_also FROM jsonb_array_elements(l.also) v;
      EXECUTE format('INSERT INTO myrsi_import.fixes AS f (i, t, p, x) SELECT n.i, n.t, %5$s, %6$s FROM myrsi_import.keyed n LEFT JOIN myrsi_import.keyed g ON g.t = %3$L AND g.k -> %4$L = n.k -> %2$L%7$s WHERE n.t = %1$L AND n.k ->> %2$L IS NOT NULL AND g.i IS NULL ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p, x = coalesce(f.x, excluded.x)',
        l.t, l.c, l.ft, l.f, CASE WHEN l.answer = 'empty' THEN format('jsonb_build_object(%L, NULL)', l.c) ELSE '''{}''::jsonb' END, CASE WHEN l.answer = 'empty' THEN 'NULL' ELSE '''link''' END, v_also);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN CONTINUE; END IF;
      IF l.answer = 'stop' THEN PERFORM myrsi_import.refuse('moved', l.t || '.' || l.c); END IF;
      PERFORM myrsi_import.note(l.answer || ':' || l.t || '.' || l.c, v_n, l.ft = ANY (v_guarded) OR l.t = ANY (v_guarded));
      IF l.answer = 'leave' THEN v_new := v_new || l.t; END IF;
    END LOOP;
    EXIT WHEN v_new = '{}';
    v_out := v_new;
  END LOOP;

  FOR l IN SELECT split_part(key, '.', 1) AS t, split_part(key, '.', 2) AS c, value ->> 'to' AS ft, value ->> 'answer' AS answer,
      EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || split_part(key, '.', 1)) AND a.attname = split_part(key, '.', 2) AND format_type(a.atttypid, NULL) NOT LIKE '%[]') AS alone FROM myrsi_import.rulings, jsonb_each(r -> 'loose') ORDER BY key LOOP
    EXECUTE CASE WHEN l.alone THEN format('INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT n.i, n.t, jsonb_build_object(%2$L, NULL) FROM myrsi_import.keyed n LEFT JOIN myrsi_import.keyed g ON g.t = %3$L AND %4$s || (g.k ->> ''id'') = n.k ->> %2$L
        WHERE n.t = %1$L AND n.k ->> %2$L LIKE %4$s || ''%%'' AND g.i IS NULL ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p', l.t, l.c, l.ft, CASE WHEN l.answer = 'actor' THEN '''user:''' ELSE '''''' END)
      ELSE format('INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT n.i, n.t, jsonb_build_object(%2$L, (SELECT coalesce(jsonb_agg(v ORDER BY o), %4$L) FROM jsonb_array_elements(n.k -> %2$L) WITH ORDINALITY AS z(v, o) WHERE v IN (SELECT g.k -> ''id'' FROM myrsi_import.keyed g WHERE g.t = %3$L)))
        FROM myrsi_import.keyed n WHERE n.t = %1$L AND jsonb_typeof(n.k -> %2$L) = ''array'' AND EXISTS (SELECT 1 FROM jsonb_array_elements(n.k -> %2$L) v WHERE v NOT IN (SELECT g.k -> ''id'' FROM myrsi_import.keyed g WHERE g.t = %3$L)) ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p', l.t, l.c, l.ft, CASE WHEN l.answer = 'keep' THEN '[2147483647]' ELSE '[]' END) END;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 AND l.answer = 'stop' THEN PERFORM myrsi_import.refuse('moved', l.t || '.' || l.c); END IF;
    PERFORM myrsi_import.note('empty:' || l.t || '.' || l.c, v_n, l.t = ANY (v_guarded));
  END LOOP;

  FOR l IN SELECT split_part(x, '.', 1) AS t, split_part(x, '.', 2) AS c FROM myrsi_import.rulings, regexp_split_to_table(r ->> 'trees', ' ') x LOOP
    EXECUTE format('WITH RECURSIVE k AS MATERIALIZED (SELECT i, k -> ''id'' AS id, k -> %2$L AS up FROM myrsi_import.keyed WHERE t = %1$L), ok AS (SELECT id FROM k WHERE jsonb_typeof(up) = ''null'' UNION SELECT k.id FROM k JOIN ok ON k.up = ok.id)
      INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT i, %1$L, jsonb_build_object(%2$L, NULL) FROM k WHERE id NOT IN (SELECT id FROM ok) ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p', l.t, l.c);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    PERFORM myrsi_import.note('circle:' || l.t || '.' || l.c, v_n);
  END LOOP;
END $$;

-- Holds the waiting rows to the rules of their tables, before anything is written
CREATE FUNCTION myrsi_import.rules() RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  t myrsi_import.tables;
  c record;
  v_sql text;
  v_bad text[];
  v_seq record;
BEGIN
  FOR t IN SELECT * FROM myrsi_import.tables k WHERE NOT k.stays AND k.t <> 'role_permissions' AND EXISTS (SELECT 1 FROM myrsi_import.rows r WHERE r.t = k.t) ORDER BY k.at LOOP
    v_sql := NULL;
    FOR c IN SELECT conname AS n, pg_get_expr(conbin, conrelid) AS e FROM pg_constraint WHERE conrelid = to_regclass('public.' || t.t) AND contype = 'c'
      UNION ALL SELECT a.attname, format('%I IS NOT NULL', a.attname) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || t.t) AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND a.attgenerated = '' AND (a.attidentity = '' OR a.attname = ANY (t.cols))
      -- What the database can hold and a page cannot show: a day without end, a number that is none
      UNION ALL SELECT a.attname, CASE WHEN a.atttypid IN ('numeric'::regtype, 'float8'::regtype, 'float4'::regtype) THEN format('%I::text NOT IN (''NaN'', ''Infinity'', ''-Infinity'')', a.attname) ELSE format('%I BETWEEN ''0001-01-01'' AND ''9999-12-31''', a.attname) END
        FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || t.t) AND a.attnum > 0 AND NOT a.attisdropped AND a.attname = ANY (t.cols) AND a.atttypid IN ('numeric'::regtype, 'float8'::regtype, 'float4'::regtype, 'timestamptz'::regtype, 'timestamp'::regtype, 'date'::regtype) LOOP
      v_sql := concat_ws(', ', v_sql, format('CASE WHEN bool_or((%s) IS FALSE) THEN %L END', c.e, c.n));
    END LOOP;
    IF v_sql IS NULL THEN CONTINUE; END IF;
    BEGIN
      EXECUTE format('SELECT array_remove(ARRAY[%s], NULL) FROM (SELECT %s FROM myrsi_import.now n CROSS JOIN LATERAL jsonb_populate_record(NULL::public.%I, n.r) x WHERE n.t = %L) y(%s)',
        v_sql, (SELECT v.vals FROM myrsi_import.values_of(t.t) v), t.t, t.t, (SELECT v.cols FROM myrsi_import.values_of(t.t) v)) INTO v_bad;
    EXCEPTION WHEN data_exception THEN v_bad := ARRAY[SQLSTATE];
    END;
    IF v_bad <> '{}' THEN PERFORM myrsi_import.unfit(t.t, array_to_string(v_bad, ' ')); END IF;
    -- A number at the end of its column's range would leave no room for the next record, one past 2^53 is read wrong by a browser
    FOR v_seq IN SELECT a.attname AS c, a.atttypid = 'int4'::regtype AS small FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || t.t) AND a.attnum > 0 AND NOT a.attisdropped AND pg_get_serial_sequence('public.' || t.t, a.attname) IS NOT NULL LOOP
      IF EXISTS (SELECT 1 FROM myrsi_import.keyed n WHERE n.t = t.t AND (n.k ->> v_seq.c)::numeric NOT BETWEEN 1 AND CASE WHEN v_seq.small THEN 2000000000 ELSE 9000000000000000 END) THEN PERFORM myrsi_import.unfit(t.t, v_seq.c); END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE FUNCTION myrsi_import.unfit(p_t text, p_detail text) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'The file''s % are not compatible with this server. Nothing was changed. Update your server, or export the org again.', (SELECT said FROM myrsi_import.tables WHERE t = p_t) USING DETAIL = 'rule:' || p_t || ' ' || left(p_detail, 300);
END $$;

-- Whether a member of the file is banned, or suspended today
CREATE FUNCTION myrsi_import.banned(p_u jsonb) RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM myrsi_import.now b WHERE b.t = 'organization_bans' AND (b.r -> 'discord_id' = p_u -> 'discord_id' OR b.r -> 'user_id' = p_u -> 'id'))
$$;
CREATE FUNCTION myrsi_import.suspended(p_u jsonb) RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM myrsi_import.now b WHERE b.t = 'member_suspensions' AND b.r -> 'user_id' = p_u -> 'id' AND b.r ->> 'lifted_at' IS NULL AND (b.r ->> 'ends_at')::timestamptz > now())
$$;

-- Reads the whole file over and answers what would come and what would not. Nothing outside this schema is written
CREATE FUNCTION public.myrsi_import_check(p_by integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET statement_timeout = '300s' SET work_mem = '32MB' AS $$
DECLARE
  s myrsi_import.state;
  v_early integer;
  v_days integer;
  v_roles record;
  v_me record;
  v_discord text;
  v_you jsonb;
  v_digest text;
  v_sum jsonb;
  v_bad text;
  v_sensitive integer[];
BEGIN
  IF NOT myrsi_import.open() THEN RETURN '{"gone":true}'; END IF;
  SELECT * INTO STRICT s FROM myrsi_import.state;
  IF s.export IS NULL OR s.ended IS NULL THEN PERFORM myrsi_import.refuse('file', 'cut_off'); END IF;
  SELECT discord_id INTO v_discord FROM public.users WHERE id = p_by;
  IF v_discord IS NULL THEN RAISE EXCEPTION 'Sign in again first.' USING DETAIL = 'who'; END IF;
  v_early := myrsi_import.only_new(p_by);
  BEGIN
    v_days := extract(day FROM now() - (s.header ->> 'exportedAt')::timestamptz);
  EXCEPTION WHEN data_exception THEN PERFORM myrsi_import.refuse('file', 'exportedAt');
  END;
  IF v_days IS NULL OR v_days < -1 THEN PERFORM myrsi_import.refuse('file', 'exportedAt'); END IF;
  IF v_days > 90 THEN RAISE EXCEPTION 'This file is % days old. A file can be imported for 90 days. Export your org again at manage.myrsi.org.', v_days USING DETAIL = 'old'; END IF;
  TRUNCATE myrsi_import.fixes, myrsi_import.told;
  UPDATE myrsi_import.state SET digest = NULL, checked_by = NULL, summary = NULL;
  ANALYZE myrsi_import.rows;

  -- Votes. A count of its own could seat somebody else, and a secret vote with a name on it is none
  IF EXISTS (SELECT 1 FROM myrsi_import.rows WHERE t = 'government_elections' AND r ->> 'status' IN ('Voting', 'Counting'))
    OR EXISTS (SELECT 1 FROM myrsi_import.rows WHERE t = 'government_motions' AND r ->> 'status' = 'Voting' AND r -> 'is_secret_ballot' = 'true') THEN
    RAISE EXCEPTION 'A vote is open in this file. Export the org again when it is over and counted.' USING DETAIL = 'vote';
  END IF;
  IF EXISTS (SELECT 1 FROM myrsi_import.rows v JOIN myrsi_import.rows m ON m.t = 'government_motions' AND m.k -> 'id' = v.k -> 'motion_id' WHERE v.t = 'government_motion_votes' AND v.k ->> 'user_id' IS NOT NULL AND m.r -> 'is_secret_ballot' = 'true') THEN
    PERFORM myrsi_import.refuse('file', 'government_motion_votes.user_id');
  END IF;

  -- Rights are known by name
  SELECT string_agg(DISTINCT coalesce(r.e #>> '{permissions,name}', '?'), ' ') INTO v_bad FROM myrsi_import.rows r WHERE r.t = 'role_permissions'
    AND NOT EXISTS (SELECT 1 FROM public.permissions p WHERE p.name = r.e #>> '{permissions,name}') AND NOT EXISTS (SELECT 1 FROM myrsi_import.rights k WHERE k.kind = 'retired' AND k.name = r.e #>> '{permissions,name}');
  IF v_bad IS NOT NULL THEN PERFORM myrsi_import.refuse('newer', left(v_bad, 200)); END IF;
  SELECT * INTO v_roles FROM myrsi_import.system_roles();
  PERFORM myrsi_import.note('retired_right', (SELECT count(*) FROM myrsi_import.rows r JOIN myrsi_import.rights k ON k.kind = 'retired' AND k.name = r.e #>> '{permissions,name}' WHERE r.t = 'role_permissions'));

  INSERT INTO myrsi_import.fixes (i, t, x) SELECT r.i, r.t, 'setting' FROM myrsi_import.rows r, myrsi_import.rulings u WHERE r.t = 'settings' AND r.r ->> 'key' <> ALL (string_to_array(u.r ->> 'settings', ' '));
  PERFORM myrsi_import.match();
  ANALYZE myrsi_import.fixes;
  PERFORM myrsi_import.repair();
  PERFORM myrsi_import.follow();
  ANALYZE myrsi_import.fixes;
  PERFORM myrsi_import.rules();
  INSERT INTO myrsi_import.told AS o SELECT 'table:' || p.t, false, sum(p.rows) FROM myrsi_import.parts p JOIN myrsi_import.tables t ON t.t = p.t AND t.stays GROUP BY p.t HAVING sum(p.rows) > 0;

  -- The one who imports, as the file knows them
  SELECT n.r INTO v_me FROM myrsi_import.now n WHERE n.t = 'users' AND n.r ->> 'discord_id' = v_discord ORDER BY (n.r ->> 'deleted_at' IS NULL) DESC, (n.r ->> 'id')::integer DESC LIMIT 1;
  IF NOT FOUND THEN v_you := '{"in_file":false}';
  ELSE v_you := jsonb_build_object('in_file', true, 'id', v_me.r -> 'id', 'name', coalesce(v_me.r ->> 'display_name', v_me.r ->> 'name'), 'client', (v_me.r ->> 'role_id')::integer = v_roles.client, 'left', v_me.r ->> 'departed_at' IS NOT NULL, 'deleted', v_me.r ->> 'deleted_at' IS NOT NULL,
    'banned', myrsi_import.banned(v_me.r), 'suspended', myrsi_import.suspended(v_me.r));
  END IF;
  SELECT array_agg(DISTINCT role_id) INTO v_sensitive FROM myrsi_import.granted() WHERE sensitive;

  SELECT encode(sha256(convert_to(p_by || E'\n' || s.export || E'\n' || string_agg(n || ' ' || t || ' ' || seal, E'\n' ORDER BY n), 'UTF8')), 'hex') INTO v_digest FROM myrsi_import.parts;
  v_sum := jsonb_build_object('digest', v_digest, 'days', v_days, 'early', v_early, 'you', v_you,
    'comes', (SELECT coalesce(jsonb_object_agg(z.t, z.n), '{}') FROM (SELECT t, count(*) AS n FROM myrsi_import.keyed WHERE t <> 'settings' GROUP BY t) z),
    'left', (SELECT coalesce(jsonb_object_agg(code, n), '{}') FROM myrsi_import.told WHERE NOT quiet), 'quiet', (SELECT coalesce(jsonb_object_agg(code, n), '{}') FROM myrsi_import.told WHERE quiet),
    'left_there', s.ended -> 'leftOut', 'settings_left', (SELECT coalesce(jsonb_agg(r.r -> 'key' ORDER BY r.r ->> 'key'), '[]') FROM myrsi_import.rows r JOIN myrsi_import.fixes f ON f.i = r.i WHERE f.x = 'setting'),
    'pictures', (SELECT count(*) FROM myrsi_import.pictures),
    'feeds', (SELECT coalesce(jsonb_agg(jsonb_build_object('label', r ->> 'label', 'url', r ->> 'url') ORDER BY r ->> 'label'), '[]') FROM myrsi_import.now WHERE t = 'trusted_intel_feeds' AND e -> 'live' = 'true'),
    -- Rights the Member role loses, and whether the Client role had more or less than a client is given
    'member_loses', (SELECT coalesce(jsonb_agg(DISTINCT n.e #>> '{permissions,name}'), '[]') FROM myrsi_import.now n LEFT JOIN myrsi_import.rights k ON k.name = n.e #>> '{permissions,name}' WHERE n.t = 'role_permissions' AND (n.r ->> 'role_id')::integer = v_roles.member AND coalesce(k.kind, 'sensitive') = 'sensitive'),
    'client_changes', (SELECT array_agg(DISTINCT n.e #>> '{permissions,name}' ORDER BY n.e #>> '{permissions,name}') FROM myrsi_import.now n WHERE n.t = 'role_permissions' AND (n.r ->> 'role_id')::integer = v_roles.client)
      IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM myrsi_import.rulings, jsonb_array_elements_text(r -> 'client') x),
    -- Everybody whose role holds a sensitive right. They arrive as Member unless they are ticked
    'holders', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.r -> 'id', 'discord_id', n.r -> 'discord_id', 'name', coalesce(n.r ->> 'display_name', n.r ->> 'name'), 'handle', n.r -> 'rsi_handle', 'role', o.r -> 'name', 'clearance', c.r -> 'name',
        'left', n.r ->> 'departed_at' IS NOT NULL, 'banned', myrsi_import.banned(n.r), 'suspended', myrsi_import.suspended(n.r)) ORDER BY o.r ->> 'name', lower(n.r ->> 'name'), (n.r ->> 'id')::integer), '[]')
      FROM myrsi_import.now n JOIN myrsi_import.now o ON o.t = 'roles' AND o.r -> 'id' = n.r -> 'role_id' LEFT JOIN myrsi_import.now c ON c.t = 'security_clearances' AND c.r -> 'id' = n.r -> 'clearance_level_id'
      WHERE n.t = 'users' AND n.r ->> 'deleted_at' IS NULL AND n.r -> 'id' IS DISTINCT FROM v_you -> 'id' AND (n.r ->> 'role_id')::integer = ANY (v_sensitive)),
    -- Everybody else comes as they are: how many of them have a clearance above the lowest, and how many a seat in the Government
    'others', (SELECT jsonb_build_object('clearance', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM myrsi_import.now c WHERE c.t = 'security_clearances' AND c.r -> 'id' = n.r -> 'clearance_level_id'
          AND (c.r ->> 'level')::integer > (SELECT min((l.r ->> 'level')::integer) FROM myrsi_import.now l WHERE l.t = 'security_clearances'))),
        'office', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM myrsi_import.now h WHERE h.t = 'government_position_holders' AND h.r -> 'user_id' = n.r -> 'id' AND h.r ->> 'ended_at' IS NULL)))
      FROM myrsi_import.now n WHERE n.t = 'users' AND n.r ->> 'deleted_at' IS NULL AND n.r ->> 'departed_at' IS NULL AND n.r -> 'id' IS DISTINCT FROM v_you -> 'id' AND (n.r ->> 'role_id')::integer <> ALL (v_sensitive)));
  UPDATE myrsi_import.state SET digest = v_digest, checked_by = p_by, summary = v_sum;
  RETURN jsonb_build_object('gone', false, 'header', s.header) || v_sum;
END $$;

-- Makes a member one who can sign in and work here: not departed, not deleted, no ban, no suspension
CREATE FUNCTION myrsi_import.usable(p_id integer, p_more jsonb) RETURNS void LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT n.i, n.t, '{"deleted_at":null,"departed_at":null}'::jsonb || p_more FROM myrsi_import.now n WHERE n.t = 'users' AND (n.r ->> 'id')::integer = p_id ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  INSERT INTO myrsi_import.fixes AS f (i, t, x) SELECT b.i, b.t, 'person' FROM myrsi_import.now b WHERE b.t = 'organization_bans' AND ((b.r ->> 'user_id')::integer = p_id OR b.r ->> 'discord_id' = (SELECT n.r ->> 'discord_id' FROM myrsi_import.now n WHERE n.t = 'users' AND (n.r ->> 'id')::integer = p_id))
    ON CONFLICT (i) DO UPDATE SET x = coalesce(f.x, excluded.x);
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT b.i, b.t, jsonb_build_object('lifted_at', now(), 'lifted_reason', 'Ended when the org was imported.') FROM myrsi_import.now b
    WHERE b.t = 'member_suspensions' AND (b.r ->> 'user_id')::integer = p_id AND b.r ->> 'lifted_at' IS NULL AND (b.r ->> 'ends_at')::timestamptz > now() ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
$$;

-- Who arrives as what. Answers the importer's number in the org
CREATE FUNCTION myrsi_import.people(p_by integer, p_ticks jsonb) RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_roles record;
  v_discord text;
  v_me integer;
  v record;
BEGIN
  SELECT * INTO v_roles FROM myrsi_import.system_roles();
  SELECT discord_id INTO STRICT v_discord FROM public.users WHERE id = p_by;
  SELECT (n.r ->> 'id')::integer INTO v_me FROM myrsi_import.now n WHERE n.t = 'users' AND n.r ->> 'discord_id' = v_discord ORDER BY (n.r ->> 'deleted_at' IS NULL) DESC, (n.r ->> 'id')::integer DESC LIMIT 1;
  IF v_me IS NULL THEN
    SELECT greatest(coalesce(max((n.r ->> 'id')::integer), 0), p_by) + 1 INTO v_me FROM myrsi_import.now n WHERE n.t = 'users';
    INSERT INTO myrsi_import.rows (t, k, r, e, pic) SELECT 'users', jsonb_build_object('id', v_me), jsonb_build_object('id', v_me, 'discord_id', u.discord_id, 'name', u.name, 'display_name', u.display_name, 'avatar_url', u.avatar_url, 'rsi_handle', u.rsi_handle,
      'role_id', v_roles.admin, 'created_at', u.created_at, 'clearance_level_id', NULL, 'rsi_verified', u.rsi_verified AND NOT EXISTS (SELECT 1 FROM myrsi_import.now n WHERE n.t = 'users' AND lower(n.r ->> 'rsi_handle') = lower(u.rsi_handle) AND n.r ->> 'deleted_at' IS NULL)), '{}', false
      FROM public.users u WHERE u.id = p_by;
  END IF;

  -- A tick is a number and a Discord id, and both have to be one row's of the list that was shown
  IF jsonb_typeof(p_ticks) IS DISTINCT FROM 'array' THEN PERFORM myrsi_import.refuse('again', 'ticks'); END IF;
  FOR v IN SELECT x -> 'id' AS id, x -> 'discord_id' AS discord FROM jsonb_array_elements(p_ticks) x LOOP
    IF NOT EXISTS (SELECT 1 FROM myrsi_import.state s, jsonb_array_elements(s.summary -> 'holders') h WHERE h -> 'id' = v.id AND h -> 'discord_id' = v.discord) THEN PERFORM myrsi_import.refuse('again', 'ticks'); END IF;
  END LOOP;

  -- Nobody has a sensitive role through the file alone
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT n.i, n.t, jsonb_build_object('role_id', v_roles.member, 'clearance_level_id', NULL, 'clearance_reviewed_at', NULL)
    FROM myrsi_import.now n WHERE n.t = 'users' AND (n.r ->> 'id')::integer <> v_me AND (n.r ->> 'role_id')::integer IN (SELECT role_id FROM myrsi_import.granted() WHERE sensitive)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_ticks) x WHERE x -> 'id' = n.r -> 'id')
    ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p, x = coalesce(f.x, excluded.x);
  CREATE TEMP TABLE imp_held ON COMMIT DROP AS SELECT n.r -> 'id' AS id FROM myrsi_import.now n JOIN myrsi_import.rows w ON w.i = n.i WHERE n.t = 'users' AND n.r -> 'role_id' IS DISTINCT FROM w.r -> 'role_id';
  INSERT INTO myrsi_import.fixes AS f (i, t, x) SELECT m.i, m.t, 'person' FROM myrsi_import.now m WHERE m.t = 'user_limiting_markers' AND m.r -> 'user_id' IN (SELECT id FROM pg_temp.imp_held) ON CONFLICT (i) DO UPDATE SET x = coalesce(f.x, excluded.x);
  -- A name on the access list of a case opens it without any right
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT a.i, a.t, jsonb_build_object('removed_at', now(), 'removed_reason', 'Not confirmed when the org was imported.') FROM myrsi_import.now a
    WHERE a.t = 'hr_case_access' AND a.r ->> 'removed_at' IS NULL AND a.r -> 'user_id' IN (SELECT id FROM pg_temp.imp_held) ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  -- So does what is held beside a role: a seat in the Government with its own powers, the lead of a unit or a fleet group, a hand in an operation
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT h.i, h.t, jsonb_build_object('ended_at', now(), 'end_reason', 'Not confirmed when the org was imported.') FROM myrsi_import.now h
    WHERE h.t = 'government_position_holders' AND h.r ->> 'ended_at' IS NULL AND h.r -> 'user_id' IN (SELECT id FROM pg_temp.imp_held) ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT g.i, g.t, jsonb_build_object(l.c, NULL) FROM (VALUES ('units', 'leader_id'), ('fleet_groups', 'commander_id')) l(t, c) JOIN myrsi_import.now g ON g.t = l.t
    WHERE g.r -> l.c IN (SELECT id FROM pg_temp.imp_held) ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  INSERT INTO myrsi_import.fixes AS f (i, t, x) SELECT g.i, g.t, 'person' FROM myrsi_import.now g WHERE g.t = 'operation_grants' AND g.r -> 'user_id' IN (SELECT id FROM pg_temp.imp_held) ON CONFLICT (i) DO UPDATE SET x = coalesce(f.x, excluded.x);

  FOR v IN SELECT (x ->> 'id')::integer AS id FROM jsonb_array_elements(p_ticks) x LOOP PERFORM myrsi_import.usable(v.id, '{}'); END LOOP;
  PERFORM myrsi_import.usable(v_me, jsonb_build_object('role_id', v_roles.admin));
  RETURN v_me;
END $$;

-- Writes the rows, table by table. Answers how many went into each
CREATE FUNCTION myrsi_import.load() RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v record;
  v_sql text;
  v_said text;
  v_rule text;
  v_counts jsonb := '{}';
  v_n bigint;
BEGIN
  FOR v IN SELECT coalesce(together, t) AS g, array_agg(t ORDER BY at) AS ts, min(at) AS at FROM myrsi_import.tables WHERE NOT stays AND t <> 'role_permissions' GROUP BY 1 ORDER BY 3 LOOP
    -- The order of the ballots is nobody's business
    SELECT string_agg(format('%s AS (INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM myrsi_import.now n CROSS JOIN LATERAL jsonb_populate_record(NULL::public.%I, n.r) x WHERE n.t = %L ORDER BY %s RETURNING 1)',
      'q' || o, t, c.cols, c.vals, t, t, CASE WHEN t IN ('government_election_votes', 'government_motion_votes') THEN 'random()' ELSE 'n.i' END), ', ' ORDER BY o) INTO v_sql
      FROM unnest(v.ts) WITH ORDINALITY AS z(t, o) CROSS JOIN LATERAL myrsi_import.values_of(t) c;
    BEGIN
      EXECUTE 'WITH ' || v_sql || ' SELECT 1';
    EXCEPTION WHEN integrity_constraint_violation OR data_exception THEN
      GET STACKED DIAGNOSTICS v_said = TABLE_NAME, v_rule = CONSTRAINT_NAME;
      PERFORM myrsi_import.unfit(CASE WHEN v_said = ANY (v.ts) THEN v_said ELSE v.ts[1] END, v_rule || ' ' || SQLSTATE);
    END;
  END LOOP;
  INSERT INTO public.role_permissions (role_id, permission_id) SELECT role_id, permission_id FROM myrsi_import.granted();
  FOR v IN SELECT t.t, (SELECT count(*) FROM myrsi_import.keyed k WHERE k.t = t.t) AS n FROM myrsi_import.tables t WHERE NOT t.stays AND t.t NOT IN ('role_permissions', 'settings') LOOP
    EXECUTE format('SELECT count(*) FROM public.%I%s', v.t, CASE WHEN v.t = 'quartermaster_catalog' THEN ' WHERE organization_id IS NOT NULL' ELSE '' END) INTO v_n;
    IF v_n <> v.n THEN PERFORM myrsi_import.unfit(v.t, 'count'); END IF;
    IF v_n > 0 THEN v_counts := v_counts || jsonb_build_object(v.t, v_n); END IF;
  END LOOP;
  -- To the last line: what the file says of money and of stock, and what is here now
  IF EXISTS (SELECT 1 FROM (SELECT k.r ->> 'account_id' AS a, k.r ->> 'status' AS s, count(*) AS n, sum((k.r ->> 'amount')::numeric) AS m FROM myrsi_import.now k WHERE k.t = 'treasury_ledger_entries' GROUP BY 1, 2) f
      FULL JOIN (SELECT account_id::text AS a, status::text AS s, count(*) AS n, sum(amount) AS m FROM public.treasury_ledger_entries GROUP BY 1, 2) h USING (a, s) WHERE f.n IS DISTINCT FROM h.n OR f.m IS DISTINCT FROM h.m)
    OR EXISTS (SELECT 1 FROM (SELECT k.r ->> 'id' AS a, (k.r ->> 'balance_cached')::numeric AS m FROM myrsi_import.now k WHERE k.t = 'treasury_accounts') f FULL JOIN (SELECT id::text AS a, balance_cached AS m FROM public.treasury_accounts) h USING (a) WHERE f.m IS DISTINCT FROM h.m) THEN
    RAISE EXCEPTION 'Treasury totals would not match the file. Nothing was changed.' USING DETAIL = 'money';
  END IF;
  IF EXISTS (SELECT 1 FROM (SELECT k.r ->> 'inventory_id' AS a, count(*) AS n, sum((k.r ->> 'delta')::numeric) AS m FROM myrsi_import.now k WHERE k.t = 'quartermaster_inventory_movements' GROUP BY 1) f
      FULL JOIN (SELECT inventory_id::text AS a, count(*) AS n, sum(delta) AS m FROM public.quartermaster_inventory_movements GROUP BY 1) h USING (a) WHERE f.n IS DISTINCT FROM h.n OR f.m IS DISTINCT FROM h.m)
    OR EXISTS (SELECT 1 FROM (SELECT k.r ->> 'stock_id' AS a, count(*) AS n, sum((k.r ->> 'delta')::numeric) AS m FROM myrsi_import.now k WHERE k.t = 'warehouse_movements' GROUP BY 1) f
      FULL JOIN (SELECT stock_id::text AS a, count(*) AS n, sum(delta) AS m FROM public.warehouse_movements GROUP BY 1) h USING (a) WHERE f.n IS DISTINCT FROM h.n OR f.m IS DISTINCT FROM h.m) THEN
    RAISE EXCEPTION 'Stock levels would not match the file. Nothing was changed.' USING DETAIL = 'stock';
  END IF;
  RETURN v_counts;
END $$;

-- The first hour: what was news months ago is marked as told, work that somebody still owes is not
CREATE FUNCTION myrsi_import.settle() RETURNS void LANGUAGE sql SET search_path = '' AS $$
  UPDATE public.user_ships SET cover_told = 2 WHERE cover_until <= now();
  UPDATE public.fleet_loans SET overdue_told = 2 WHERE returned_at IS NULL AND due_at <= now();
  UPDATE public.operation_reminders SET sent = true WHERE remind_at <= now() AND sent IS NOT TRUE;
  UPDATE public.operations SET discord_start_notice_sent_at = now() WHERE discord_start_notice AND discord_start_notice_sent_at IS NULL AND scheduled_start <= now();
  UPDATE public.government_elections SET flag_told_at = now(), certify_told_at = now() WHERE status IN ('Concluded', 'Void', 'Cancelled');
  UPDATE public.government_position_holders SET term_warned_at = now() WHERE ended_at IS NULL AND term_ends_at <= now();
  UPDATE public.marketplace_listings SET expiry_warned_at = now() WHERE expires_at <= now();
  UPDATE public.fleet_diagrams d SET unachievable_told_at = now() FROM public.operations o WHERE o.id = d.operation_id AND o.scheduled_start <= now();
  UPDATE public.wiki_pages SET stale_told_at = now();
  UPDATE public.academy_sessions SET reminded_at = coalesce(reminded_at, now()), nudged_at = coalesce(nudged_at, now()) WHERE starts_at <= now();
  UPDATE public.intel_subjects SET stale_at = now();
$$;

-- The import: one transaction, all of it or none, and only what was checked
CREATE FUNCTION public.myrsi_import_run(p_by integer, p_export uuid, p_digest text, p_ticks jsonb, p_pictures jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET statement_timeout = '300s' SET lock_timeout = '10s' SET work_mem = '32MB' AS $$
DECLARE
  s myrsi_import.state;
  v record;
  v_me integer;
  v_roles record;
  v_counts jsonb;
  v_left jsonb;
  v_tables text[];
  v_off jsonb;
  v_discord text;
  v_n bigint;
BEGIN
  IF NOT myrsi_import.open() THEN RETURN '{"gone":true}'; END IF;
  SELECT * INTO STRICT s FROM myrsi_import.state;
  IF s.digest IS NULL OR s.digest IS DISTINCT FROM p_digest OR s.export IS DISTINCT FROM p_export OR s.checked_by IS DISTINCT FROM p_by THEN PERFORM myrsi_import.refuse('again', 'digest'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.roles r ON r.id = u.role_id WHERE u.id = p_by AND u.deleted_at IS NULL AND u.departed_at IS NULL AND r.is_system AND lower(btrim(r.name)) = 'admin') THEN RAISE EXCEPTION 'Admin role required.' USING DETAIL = 'who'; END IF;

  -- Nobody writes from here on. The tables' own triggers rest: they keep history from being changed, refuse closed votes and archived places, and date things today.
  -- Links and rules are the database's and stay on
  SELECT array_agg(t ORDER BY t) INTO v_tables FROM (SELECT k.t FROM myrsi_import.tables k WHERE NOT k.stays
    UNION SELECT x FROM myrsi_import.rulings, regexp_split_to_table(concat_ws(' ', r -> 'new' ->> 'replaced', r -> 'new' ->> 'cleared'), ' ') x) z(t);
  SELECT coalesce(jsonb_agg(jsonb_build_array(c.relname, g.tgname, g.tgenabled)), '[]') INTO v_off FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (v_tables) AND NOT g.tgisinternal AND g.tgenabled <> 'O';
  FOR v IN SELECT x AS t FROM unnest(v_tables) x ORDER BY 1 LOOP EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', v.t); END LOOP;
  LOCK TABLE public.organizations, public.settings, public.quartermaster_catalog, public.platform_ships, public.permissions IN SHARE ROW EXCLUSIVE MODE;
  PERFORM myrsi_import.only_new(p_by);

  SELECT discord_id INTO STRICT v_discord FROM public.users WHERE id = p_by;
  v_me := myrsi_import.people(p_by, p_ticks);
  SELECT * INTO v_roles FROM myrsi_import.system_roles();
  IF jsonb_typeof(p_pictures) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_each(p_pictures) x WHERE jsonb_typeof(x.value) <> 'string' OR NOT EXISTS (SELECT 1 FROM myrsi_import.pictures p WHERE p.name = x.key)) THEN PERFORM myrsi_import.refuse('again', 'pictures'); END IF;
  SELECT count(DISTINCT m[1]) INTO v_n FROM myrsi_import.now n, myrsi_import.pictures_of(n.t, n.r) g, regexp_matches(g::text, 'myrsi-picture:([a-z-]+/[A-Za-z0-9._-]+)', 'g') m WHERE n.i IN (SELECT i FROM myrsi_import.rows WHERE pic) AND NOT p_pictures ? m[1];
  PERFORM myrsi_import.note('picture', v_n);
  INSERT INTO myrsi_import.fixes AS f (i, t, p) SELECT n.i, n.t, CASE WHEN n.t = 'settings' THEN jsonb_build_object('value', (n.r -> 'value') || myrsi_import.pictures_in(g, p_pictures)) ELSE myrsi_import.pictures_in(g, p_pictures) END
    FROM myrsi_import.now n, myrsi_import.pictures_of(n.t, n.r) g WHERE n.i IN (SELECT i FROM myrsi_import.rows WHERE pic) AND g <> '{}' ON CONFLICT (i) DO UPDATE SET p = f.p || excluded.p;
  ANALYZE myrsi_import.rows;
  ANALYZE myrsi_import.fixes;

  FOR v IN SELECT x.t FROM myrsi_import.rulings, regexp_split_to_table(concat_ws(' ', r -> 'new' ->> 'cleared', r -> 'new' ->> 'replaced'), ' ') x(t) LEFT JOIN myrsi_import.tables k ON k.t = x.t ORDER BY (x.t = 'users'), k.at DESC NULLS FIRST LOOP
    IF v.t NOT IN ('users', 'roles', 'ranks', 'security_clearances', 'units') THEN EXECUTE format('DELETE FROM public.%I', v.t); END IF;
  END LOOP;
  DELETE FROM public.users;
  DELETE FROM public.units;
  DELETE FROM public.ranks;
  DELETE FROM public.security_clearances;
  DELETE FROM public.roles;
  DELETE FROM public.settings WHERE key IN (SELECT n.r ->> 'key' FROM myrsi_import.now n WHERE n.t = 'settings');

  v_counts := myrsi_import.load();
  PERFORM myrsi_import.settle();
  INSERT INTO public.user_presence (user_id, organization_id) SELECT id, organization_id FROM public.users;
  UPDATE public.settings SET value = value - (SELECT string_to_array(r ->> 'discord', ' ') FROM myrsi_import.rulings) WHERE key = 'discordConfig' AND jsonb_typeof(value) = 'object';
  UPDATE public.settings SET value = jsonb_set(value, '{userId}', to_jsonb(v_me)) WHERE key = 'licence_accepted' AND value -> 'userId' = to_jsonb(p_by);
  UPDATE public.organizations SET name = coalesce(nullif(btrim(s.header #>> '{sourceOrg,name}'), ''), name), updated_at = now(), member_count_last_updated = now(),
    member_count = (SELECT count(*) FROM public.users WHERE deleted_at IS NULL AND role_id <> v_roles.client),
    features = features || (SELECT coalesce(jsonb_object_agg(x.key, CASE WHEN jsonb_typeof(features -> x.key) = 'object' THEN features -> x.key ELSE '{}' END || jsonb_build_object('enabled', x.value)), '{}')
      FROM jsonb_each(CASE WHEN jsonb_typeof(s.header #> '{sourceOrg,features}') = 'object' THEN s.header #> '{sourceOrg,features}' ELSE '{}' END) x, myrsi_import.rulings u WHERE jsonb_typeof(x.value) = 'boolean' AND x.key = ANY (string_to_array(u.r ->> 'modules', ' ')));

  SELECT coalesce(jsonb_object_agg(code, n), '{}') INTO v_left FROM myrsi_import.told WHERE NOT quiet;
  INSERT INTO public.org_audit_log (actor_kind, actor_user_id, action, detail) VALUES ('member', v_me, 'org.imported', left(format('From %s, exported %s', coalesce(nullif(regexp_replace(s.header #>> '{sourceOrg,address}', '[^A-Za-z0-9.-]', '', 'g'), ''), 'myrsi.org'), to_char((s.header ->> 'exportedAt')::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')), 200));
  INSERT INTO public.settings (key, value) VALUES ('imported_org', jsonb_build_object('address', s.header #> '{sourceOrg,address}', 'name', s.header #> '{sourceOrg,name}', 'exportId', p_export, 'exportedAt', s.header -> 'exportedAt', 'at', now(), 'by', v_me, 'counts', v_counts, 'left', v_left));

  SET CONSTRAINTS ALL IMMEDIATE;
  FOR v IN SELECT x AS t FROM unnest(v_tables) x ORDER BY 1 LOOP EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', v.t); END LOOP;
  FOR v IN SELECT x ->> 0 AS t, x ->> 1 AS g, x ->> 2 AS how FROM jsonb_array_elements(v_off) x LOOP EXECUTE format('ALTER TABLE public.%I %s TRIGGER %I', v.t, CASE v.how WHEN 'D' THEN 'DISABLE' WHEN 'A' THEN 'ENABLE ALWAYS' ELSE 'ENABLE REPLICA' END, v.g); END LOOP;

  -- The last question: can the one who imported sign in as Admin, once
  SELECT count(*) INTO v_n FROM public.users WHERE discord_id = v_discord AND deleted_at IS NULL;
  IF v_n <> 1 OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_me AND u.discord_id = v_discord AND u.deleted_at IS NULL AND u.departed_at IS NULL AND u.role_id = v_roles.admin
      AND NOT EXISTS (SELECT 1 FROM public.organization_bans b WHERE b.lifted_at IS NULL AND (b.user_id = u.id OR b.discord_id = u.discord_id))
      AND NOT EXISTS (SELECT 1 FROM public.member_suspensions m WHERE m.user_id = u.id AND m.lifted_at IS NULL AND m.ends_at > now())) THEN
    RAISE EXCEPTION 'You would not be an Admin after the import. Nothing was changed.' USING DETAIL = 'last_question';
  END IF;
  -- New records are numbered after the ones that came. Last, because a counter does not go back when the rest does
  FOR v IN SELECT k.t, a.attname AS c, pg_get_serial_sequence('public.' || k.t, a.attname) AS q FROM myrsi_import.tables k JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || k.t) AND a.attnum > 0 AND NOT a.attisdropped WHERE NOT k.stays AND pg_get_serial_sequence('public.' || k.t, a.attname) IS NOT NULL LOOP
    EXECUTE format('SELECT setval(%L, m) FROM (SELECT max(%I) AS m FROM public.%I) z WHERE m > (SELECT last_value FROM %s)', v.q, v.c, v.t, v.q);
  END LOOP;
  PERFORM myrsi_import.leave();
  RETURN jsonb_build_object('gone', false, 'done', true, 'you', v_me, 'counts', v_counts, 'left', v_left);
END $$;

-- Start over: what was sent goes, the way in stays
CREATE FUNCTION public.myrsi_import_clear() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT myrsi_import.open() THEN RETURN '{"gone":true}'; END IF;
  PERFORM myrsi_import.empty();
  RETURN '{"gone":false}';
END $$;

-- Close the import: all of this goes
CREATE FUNCTION public.myrsi_import_remove() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(160010, 2) THEN RAISE EXCEPTION 'The import is busy. Try again in a minute.' USING DETAIL = 'busy'; END IF;
  PERFORM myrsi_import.leave();
  RETURN '{"gone":true}';
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA myrsi_import FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.myrsi_import_state(), public.myrsi_import_put(uuid, integer, text, text, jsonb), public.myrsi_import_check(integer), public.myrsi_import_run(integer, uuid, text, jsonb, jsonb),
  public.myrsi_import_clear(), public.myrsi_import_remove() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.myrsi_import_state(), public.myrsi_import_put(uuid, integer, text, text, jsonb), public.myrsi_import_check(integer), public.myrsi_import_run(integer, uuid, text, jsonb, jsonb),
  public.myrsi_import_clear(), public.myrsi_import_remove() TO service_role;
NOTIFY pgrst, 'reload schema';

SELECT 'Ready. Return to your MyRSI site and press Continue.' AS result;
