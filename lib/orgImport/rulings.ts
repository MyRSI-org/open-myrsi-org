// What becomes of everything an export of myrsi.org holds: each table and column, each link, each setting. Plain data and no imports: db/import.mjs writes it
// into import.sql, and the server reads the same lists.

/** What can be imported at all. The database holds to these itself; the measure is proof/import/large.mjs. */
export const LIMITS = { rows: 500_000, bytes: 100_000_000, partBytes: 4_000_000, days: 90, openHours: 48, partHours: 24 } as const;

export interface TableRuling {
    /** What the table holds, in the words of the app, in the plural. */
    is: string;
    cols: string;
    /** Columns that arrive empty whatever the file says. */
    empties?: string;
    /** Columns that get a value of ours instead: SQL, `x` is the row. */
    sets?: Readonly<Record<string, string>>;
    /** What hosted puts beside the columns: the outside keys of an entry of the lists of the game. */
    beside?: string;
    /** Columns that guard something, or are money or stock: a row without one is refused, never given a default. */
    needs?: string;
    /** Tables that name each other go in with one statement, as links are checked at its end. */
    together?: string;
    /** Not taken at all. */
    stays?: true;
}

const RANDOM_MARK = "encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex')";

/** Every table of an export, in the order the rows go in: what a row names is there before it. */
export const TABLES = {
    announcements: {
        is: 'announcements', cols: 'audience author body expiry_date id publish_date title type',
        needs: 'audience',
    },
    certifications: {
        is: 'certifications', cols: 'description icon id image_url name refresh_months refresh_set_at',
    },
    commendations: {
        is: 'commendations', cols: 'catalogued description icon id image_url name reputation_value ribbon',
    },
    external_tools: {
        is: 'external links', cols: 'audience category created_at description icon id sort_order title url',
        needs: 'audience',
    },
    government_branches: {
        is: 'government branches', cols: 'archived_at branch_type created_at description icon id name sort_order',
    },
    government_configs: {
        is: 'government settings', cols: 'constitution_content created_at description government_type id justice_hears_removal justice_mode name tabs updated_at',
    },
    hr_interview_templates: {
        is: 'interview templates', cols: 'description id name updated_at',
    },
    hr_onboarding_checklist_items: {
        is: 'onboarding steps', cols: 'archived_at created_at id label position',
    },
    hr_pipeline_stages: {
        is: 'hiring steps', cols: 'created_at due_days id name position stage_type updated_at',
    },
    locations: {
        is: 'locations', cols: 'id name parent_id type',
    },
    quartermaster_catalog: {
        is: 'custom kit items', cols: 'attributes category color color2 company_name created_at external_id external_uuid game_version id is_commodity is_harvestable is_vehicle_item last_synced_at name platform_category_id quality screenshot_url size_label slug source store_url subcategory thumbnail_url updated_at vehicle_name wiki_url',
        empties: 'platform_category_id', sets: { organization_id: "'00000000-0000-4000-8000-000000000001'" },
    },
    radio_channels: {
        is: 'radio channels', cols: 'color id name sort_order type',
    },
    ranks: {
        is: 'ranks', cols: 'abbreviation icon_url id name sort_order',
    },
    roles: {
        is: 'roles', cols: 'description id is_system name',
    },
    security_clearances: {
        is: 'clearances', cols: 'description id level name',
        needs: 'level',
    },
    security_limiting_markers: {
        is: 'markers', cols: 'code description id name sync_restricted',
        needs: 'code',
    },
    service_types: {
        is: 'service types', cols: 'color created_at description discord_channel_id icon id is_active name',
        empties: 'discord_channel_id',
    },
    settings: {
        is: 'settings', cols: 'key value',
    },
    specialization_tags: {
        is: 'specialisations', cols: 'description icon id image_url name',
    },
    synced_discord_roles: {
        is: 'Discord roles', cols: 'color id name',
        stays: true,
    },
    treasury_accounts: {
        is: 'accounts', cols: 'balance_cached created_at description drift_cached drift_checked_at drift_computed drift_seen_at first_run game_handle id is_active name type updated_at',
        needs: 'balance_cached is_active',
    },
    trusted_intel_feeds: {
        is: 'intelligence feeds', cols: 'api_key created_at id inbound_max_clearance label last_pull_at last_pull_outcome last_synced_at partner_organization_id pull_claimed_at sync_bulletins sync_reports sync_warrants url',
        empties: 'pull_claimed_at', sets: { api_key: "''", url: "'imported:' || x.url" }, beside: 'live', needs: 'inbound_max_clearance',
    },
    units: {
        is: 'units', cols: 'banner_url description has_radio_channel id is_restricted leader_id linked_channel_id logo_url motto name parent_unit_id sort_order',
        needs: 'is_restricted',
    },
    warehouse_catalog: {
        is: 'warehouse items', cols: 'archived_at category created_at description id name platform_commodity_id price_per_unit_uec price_set_at quality_label unit updated_at',
        beside: 'warehouse_platform_commodities',
    },
    alliance_shared_certifications: {
        is: 'shared certifications', cols: 'certification_id created_at',
    },
    hr_interview_questions: {
        is: 'interview questions', cols: 'id order_index question_text template_id',
    },
    personnel_positions: {
        is: 'positions', cols: 'advertise created_at department description icon id min_rank_id name unit_id updated_at want',
    },
    role_permissions: {
        is: 'permissions', cols: 'permission_id role_id',
        beside: 'permissions',
    },
    position_requirements: {
        is: 'position requirements', cols: 'certification_id created_at id kind position_id specialisation_id tenure_days',
    },
    users: {
        is: 'members', cols: 'admin_notes avatar_refreshed_at avatar_url clearance_level_id clearance_reviewed_at created_at deleted_at departed_at discord_id discord_synced_at display_name former_member_no id is_affiliate is_duty is_vip job_title name personnel_notes position_id probation_end probation_start rank_id reputation role_id rsi_handle secondary_position_id tenure_start_date unit_id',
        empties: 'discord_synced_at', sets: { tokens_valid_from: 'now()', rsi_verified: 'coalesce(x.rsi_verified, true)', is_duty: 'false' }, needs: 'discord_id role_id clearance_level_id deleted_at departed_at is_affiliate',
    },
    academy_courses: {
        is: 'courses', cols: 'access approved_by certification_id created_at created_by delivery description icon id image_url min_rank_id published_at sort_order status title unit_id updated_at',
        needs: 'access status',
    },
    blueprints: {
        is: 'blueprints', cols: 'category created_at id item_name notes offers_crafting owner_id qm_catalog_id reference_url updated_at',
        beside: 'quartermaster_catalog',
    },
    clearance_history: {
        is: 'clearance history', cols: 'admin_id changes_description created_at id new_level_id old_level_id user_id',
    },
    fleet_berths: {
        is: 'berths', cols: 'capacity created_at created_by id max_size name platform_location_id sort_order storage_only updated_at',
        beside: 'platform_locations',
    },
    fleet_groups: {
        is: 'fleet groups', cols: 'commander_id created_at description icon id name parent_id sort_order type updated_at',
    },
    government_motions: {
        is: 'motions', cols: 'closes_at concluded_at concluded_by created_at created_by_id description flagged_at id is_secret_ballot restricted_to_position_ids status title updated_at votes_abstain votes_against votes_for voting_end voting_start',
        needs: 'is_secret_ballot restricted_to_position_ids',
    },
    government_positions: {
        is: 'offices', cols: 'archived_at archived_by_id branch_id can_call_elections can_issue_orders can_judge can_propose_legislation can_veto_legislation can_vote_legislation created_at description fill_method icon id max_holders name permissions_granted sort_order term_length_days',
    },
    hr_job_postings: {
        is: 'job postings', cols: 'closes_at commitment created_at created_by_id department description id mode position_id reader_label requirements seats status title updated_at',
    },
    hr_settings: {
        is: 'People Ops settings', cols: 'case_sla_days decline_cooldown_days default_tier_application default_tier_ban_appeal default_tier_conduct default_tier_transfer default_tier_vetting openings_model pipeline_version probation_days sponsorship_mode updated_at updated_by version',
    },
    intel_subjects: {
        is: 'intelligence subjects', cols: 'created_at handle id kind override_at override_by override_level override_reason override_word request_only stale_at standing_rev updated_at',
        needs: 'override_level request_only',
    },
    member_profiles: {
        is: 'profiles', cols: 'callsign craft craft_shown intro intro_shown languages languages_shown tz_shown updated_at updated_by user_id week_days week_note week_shown',
        needs: 'craft_shown intro_shown languages_shown tz_shown week_shown',
    },
    member_record_events: {
        is: 'service records', cols: 'actor_system actor_user_id created_at field from_label id kind reason seat source to_label user_id',
    },
    member_suspensions: {
        is: 'suspensions', cols: 'created_at created_by ends_at id lifted_at lifted_by lifted_reason privilege source source_id starts_at user_id',
    },
    notifications: {
        is: 'required actions', cols: 'body category created_at id kind link metadata read_at resolved_at resolved_by source source_id title type user_id voice',
    },
    operation_templates: {
        is: 'operation templates', cols: 'created_at created_by description id name payload updated_at',
    },
    operations: {
        is: 'operations', cols: 'aar_ai_generated_at aar_lessons_learned aar_submitted_at aar_submitted_by aar_summary active_end_time active_start_time additional_location_texts clearance_level closed_hulls closed_spans commander_notes comms_plan created_at debrief_locks_at description discord_announcement_channel_id discord_announcement_message_id discord_event_id discord_start_notice discord_start_notice_channel_id discord_start_notice_message_id discord_start_notice_sent_at id is_joint is_special is_training join_code live_status location_id location_text max_participants name owner_id payout_mode roe scheduled_end scheduled_start settle_ready_at settled_at settled_by situation split_basis status total_costs total_uec tracks_uec type unit_id updated_at',
        empties: 'discord_announcement_channel_id discord_announcement_message_id discord_event_id discord_start_notice_channel_id discord_start_notice_message_id', needs: 'clearance_level',
        // No ally comes along: one that is not over is joint with nobody, and could never be repeated
        sets: { is_joint: "x.is_joint AND x.status NOT IN ('Planning', 'Scheduled', 'Active')" },
    },
    org_eras: {
        is: 'eras', cols: 'id name number reversed_at reversed_by_id started_at started_by_id',
    },
    organization_bans: {
        is: 'bans', cols: 'banned_at banned_by discord_id expires_at id reason user_id',
        needs: 'discord_id user_id',
    },
    rank_mappings: {
        is: 'Discord rank links', cols: 'discord_role_id rank_id role_id written_by',
        stays: true,
    },
    reputation_history: {
        is: 'reputation history', cols: 'admin_user_id change_date id new_reputation old_reputation reason user_id',
    },
    support_reports: {
        is: 'help reports', cols: 'answer answered_at blocking closed_at created_at credit_ok envelope escalated_at escalated_by fingerprint id kind lane last_moved_at merged_into origin question reporter_id screen state state_words thread_id valve_offered_at what_instead witness_count words',
        needs: 'reporter_id kind',
    },
    unit_posts: {
        is: 'unit posts', cols: 'author_id content created_at id pinned unit_id',
    },
    user_certifications: {
        is: 'certifications held', cols: 'announced_at awarded_at awarded_by certification_id reviewed_at reviewed_by user_id',
    },
    user_hr_position_history: {
        is: 'position history', cols: 'assigned_by created_at end_reason ended_at id position_id position_label reason started_at user_id',
    },
    user_limiting_markers: {
        is: 'markers held', cols: 'marker_id user_id',
    },
    user_specializations: {
        is: 'specialisations held', cols: 'specialization_id user_id',
    },
    wiki_pages: {
        is: 'wiki pages', cols: 'checked_at checked_by_id classification_level content cover_image_url created_at created_by_id doctrine_status excerpt facts help_answers help_screen id menu_structure_locked parent_page_id reading_minutes show_in_help slug sort_order summary template title updated_at updated_by_id word_count',
        needs: 'classification_level',
    },
    academy_course_instructors: {
        is: 'course instructors', cols: 'assigned_by course_id created_at id user_id',
    },
    academy_course_requirements: {
        is: 'course requirements', cols: 'certification_id course_id created_at id kind specialisation_id tenure_days',
    },
    academy_modules: {
        is: 'course modules', cols: 'course_id created_at description id sort_order title',
    },
    academy_outcomes: {
        is: 'course outcomes', cols: 'course_id created_at description id required sort_order title',
    },
    academy_sessions: {
        is: 'course sessions', cols: 'capacity course_id created_at created_by ends_at enrollment_open id is_implicit location nudged_at reminded_at starts_at status title updated_at',
    },
    blueprint_materials: {
        is: 'blueprint materials', cols: 'blueprint_id id platform_commodity_id qm_catalog_id quantity sort_order',
        beside: 'quartermaster_catalog warehouse_platform_commodities',
    },
    blueprint_requests: {
        is: 'blueprint requests', cols: 'blueprint_id cancel_reason cancelled_at claimed_at completed_at crafter_id created_at delivered_at id item_name marketplace_contract_id marketplace_stage_id materials_note offer_price_uec qm_catalog_id quantity ready_at requester_id status updated_at',
        beside: 'quartermaster_catalog',
    },
    fleet_diagrams: {
        is: 'fleet diagrams', cols: 'archived_at archived_by created_at created_by from_template id is_template kind name operation_id updated_at updated_by',
    },
    government_elections: {
        is: 'elections', cols: 'allow_runoff candidacy_end candidacy_opened_at candidacy_opened_by candidacy_start certified_at certified_by_id concluded_at conclusion_reason count_outcome counted_at counting_started_at created_at created_by_id description election_type eligible_voter_count ended_by flag_reason flagged_at id is_by_election max_winners min_candidates min_vote_threshold_pct min_voter_turnout_pct nominations_closed_at nominations_closed_by parent_election_id polls_closed_at polls_closed_by position_id remaining_term_days runoff_top_n status title total_votes_cast updated_at voting_end voting_opened_at voting_opened_by voting_start',
    },
    government_legislation: {
        is: 'legislation', cols: 'author_id body created_at id is_constitutional_amendment parent_action parent_legislation_id passed_at repeal_reason repealed_at repealed_by_legislation_id sponsor_position_id stalled_flagged_at status summary title updated_at veto_reason vetoed_at vetoed_by_id votes_abstain votes_against votes_for voting_end voting_start',
    },
    government_motion_voter_registry: {
        is: 'motion voter lists', cols: 'id motion_id user_id voted_at',
    },
    government_motion_votes: {
        is: 'motion votes', cols: 'motion_id user_id vote',
        sets: { voter_hash: `CASE WHEN user_id IS NULL THEN ${RANDOM_MARK} END`, id: 'row_number() OVER (ORDER BY random())' },
    },
    hr_applications: {
        is: 'People Ops cases', cols: 'applicant_discord_id applicant_name assigned_recruiter_id ban_id claimed_at complainant_user_id complainant_withheld court_from_stage created_at decided_at decided_by id internal kind ladder_stage linked_user_id match_met match_total notes origin origin_id outcome outcome_reason outcome_shown reapply_after referral_source rsi_handle sensitivity source sponsor_user_id sponsorship stage_due_at stage_entered_at stage_id status subject_user_id updated_at vacancy_id vetting_data',
        needs: 'sensitivity complainant_withheld',
    },
    hr_job_applications: {
        is: 'job applications', cols: 'applicant_id created_at id job_id statement status',
    },
    intel_bulletins: {
        is: 'bulletins', cols: 'body classification_level created_at created_by_id duration_minutes expires_at filed_at id last_renewed_at last_renewed_by location renewals renewals_unsighted shared_with_allies source_bulletin_id source_feed_id source_organization_id source_organization_name subject_handle subject_id subject_kind threat_level title',
        needs: 'classification_level shared_with_allies',
    },
    intel_collection_tasks: {
        is: 'collection tasks', cols: 'classification_level closed_at closed_by closed_reason detail id platform_location_id posted_at posted_by priority question subject_id window_ends_at window_starts_at',
        beside: 'platform_locations', needs: 'classification_level',
    },
    operation_aar_entries: {
        is: 'debriefs', cols: 'assignee_id author_id category content created_at done_at done_by id operation_id upvotes',
    },
    operation_board_elements: {
        is: 'operation boards', cols: 'color created_at data element_type height id label layer operation_id pos_x pos_y rotation sort_order width',
    },
    operation_command_nodes: {
        is: 'operation command', cols: 'assigned_unit_id assigned_user_id color created_at fleet_group_id icon id label live_status node_type operation_id parent_id pos_x pos_y sort_order',
    },
    operation_comms_record: {
        is: 'operation comms records', cols: 'actor_id at from_net_name kind net_name operation_id reached source_line_id subject_id words',
    },
    operation_grants: {
        is: 'operation deputies', cols: 'created_at granted_by id operation_id scope user_id',
        needs: 'scope',
    },
    operation_limiting_markers: {
        is: 'operation markers', cols: 'marker_id operation_id',
    },
    operation_locations: {
        is: 'operation locations', cols: 'created_at is_primary location_id operation_id',
    },
    operation_log_entries: {
        is: 'operation logs', cols: 'author_id cost_category cost_description created_at entry_type id log_entry operation_id section uec_amount',
    },
    operation_logistics: {
        is: 'operation supplies', cols: 'category created_at fulfilled_by_org_id fulfilled_by_user_id id item_name notes operation_id quantity_fulfilled quantity_needed status',
    },
    operation_phases: {
        is: 'operation phases', cols: 'color created_at description id name operation_id phase_type sort_order status',
    },
    operation_reminders: {
        is: 'operation reminders', cols: 'created_at id operation_id remind_at sent',
    },
    org_events: {
        is: 'events', cols: 'audience cancelled_at cancelled_by era_id id kind offer_state on_public_page patch_label place_label posted_at posted_by starts_at title unit_id updated_at',
        needs: 'audience unit_id',
    },
    service_requests: {
        is: 'requests', cols: 'accepted_at client_feedback client_id client_rating closed_at created_at description discord_message_id door id lead_responder_id location medigel_consumed notes operation_id partner_org_id partner_stamped_at party_info queued_reason rated rating_dismissed_at secondary_client_handles service_type status stood_down_reason threat_level triaged_at uec_earned unregistered_client_rsi_handle updated_at urgency',
        empties: 'discord_message_id',
    },
    support_report_events: {
        is: 'help report history', cols: 'act actor actor_user_id at id report_id words',
    },
    treasury_ledger_entries: {
        is: 'ledger entries', cols: 'account_id amount approved_at approved_by_user_id category counterparty_text counterparty_user_id created_at created_by_user_id entry_type finished_request_id id memo notes operation_id operation_uuid related_entry_id related_inventory_id source source_id status transfer_group_id updated_at',
        needs: 'amount entry_type status account_id source source_id',
    },
    user_commendations: {
        is: 'commendations given', cols: 'awarded_at awarded_by commendation_id id operation_uuid reason reputation_value user_id',
    },
    user_ships: {
        is: 'ships', cols: 'archive_reason archived_at archived_by berth_id claim_level condition cover_lti cover_until created_at custom_name id in_storage insurance_due_at insurance_opened_at is_primary lent_out loadout_notes org_owned ship_id status updated_at user_id',
        beside: 'platform_ships', needs: 'claim_level',
    },
    warrants: {
        is: 'advisories', cols: 'action claimed_at claimed_by classification_level closed_at closed_by closed_reason created_at external_id id instruction issued_by notes reason review_due_at severity source_feed_id source_label status subject_id target_rsi_handle uec_reward updated_at',
        needs: 'classification_level',
    },
    wiki_page_contributors: {
        is: 'page contributors', cols: 'first_at last_at page_id seeded user_id',
    },
    wiki_page_limiting_markers: {
        is: 'page markers', cols: 'marker_id page_id',
    },
    wiki_page_links: {
        is: 'page links', cols: 'created_at from_id from_kind from_page_id id label nid removed required to_id to_kind',
    },
    wiki_page_sections: {
        is: 'page sections', cols: 'body_text heading heading_id ord page_id',
    },
    academy_enrollments: {
        is: 'enrolments', cols: 'assigned_by attendance attendance_at attendance_by awarded_at awarded_by certified_by completed_at enrolled_at id present_minutes recommended_at recommended_by rsvp rsvp_at session_id source status student_id',
    },
    academy_lessons: {
        is: 'lessons', cols: 'content created_at estimated_minutes id module_id sort_order title video_url',
    },
    academy_session_instructors: {
        is: 'session instructors', cols: 'assigned_by created_at id session_id user_id',
    },
    comms_nets: {
        is: 'comms nets', cols: 'address callsign carrier channel_slug created_at created_by discord_channel_id discord_channel_ours discord_note_message_id frequency id legacy_name name operation_id port purpose request_id scope sort_order unit_id updated_at url',
        empties: 'discord_channel_id discord_note_message_id', sets: { discord_channel_ours: 'false' }, needs: 'scope',
    },
    fleet_bookings: {
        is: 'loan holds', cols: 'approved_at approved_by created_at created_by ended_at ended_by ended_reason ends_at holder_id holder_kind id requested_until starts_at state user_ship_id',
    },
    fleet_diagram_elements: {
        is: 'diagram elements', cols: 'col cols diagram_id fleet_group_id id name purpose row rows sort_order',
    },
    fleet_group_ships: {
        is: 'ships in groups', cols: 'assigned_at fleet_group_id id sort_order user_ship_id',
    },
    fleet_hull_events: {
        is: 'ship history', cols: 'actor_id created_at from_label id kind operation_id to_label user_ship_id',
    },
    fleet_loans: {
        is: 'loans', cols: 'alliance_term_id borrower_guest_user_id borrower_label borrower_org_id borrower_user_id condition_back condition_out created_at due_at extended_count handover_note id issued_at issued_by nudge_count nudged_at return_outcome returned_at returned_by source user_ship_id',
    },
    government_election_candidates: {
        is: 'candidates', cols: 'declared_at election_id id is_winner platform_statement user_id vote_count vote_percentage withdrawn_at',
    },
    government_election_voter_registry: {
        is: 'election voter lists', cols: 'election_id id user_id voted_at',
    },
    government_legislation_comments: {
        is: 'legislation comments', cols: 'content created_at id legislation_id user_id',
    },
    government_legislation_votes: {
        is: 'legislation votes', cols: 'cast_at id legislation_id position_id user_id vote',
    },
    government_orders: {
        is: 'orders', cols: 'applies_to_all body created_at effective_at expires_at id issued_at issuer_position_id issuer_user_id number preamble rationale related_bill_id related_legislation_id revoked_at revoked_by_position_id revoked_by_user_id revoked_reason status title updated_at',
    },
    government_position_holders: {
        is: 'office holders', cols: 'appointed_by_id created_at election_id end_reason ended_at id position_id started_at term_ends_at user_id',
    },
    conduct_records: {
        is: 'conduct records', cols: 'case_id created_at entered_by_id id judgment_id reason type user_id withdrawn_at withdrawn_by_id',
        together: 'court',
    },
    government_cases: {
        is: 'court cases', cols: 'accused_id advocate_answers advocate_id advocate_state allegation answer_due_at appeal_of_judgment_id basis called_id conduct_record_id election_id end_note end_reason ended_at hearing_closed holder_id hr_case_id id in_game kind lapse_due_at links mode opened_at order_id other_party_id paused_at putter_id ref_seq ref_year referred_by_id respondent_id state subject_key turn turn_due_at turn_flagged_at',
        together: 'court', needs: 'hearing_closed',
    },
    government_judgments: {
        is: 'judgments', cols: 'appeal_due_at appeal_outcome body case_id created_at drafted_by entered_at finding id lapsed replaced_by_judgment_id state updated_at version',
        together: 'court',
    },
    government_judgment_signatures: {
        is: 'judgment signatures', cols: 'dissent id judgment_id kind member_id office_label signed_at version',
    },
    hr_application_logs: {
        is: 'case logs', cols: 'action_type application_id created_at edited_at entry_kind id internal link_id link_source message named_user_ids statement_by_user_id user_id',
        needs: 'internal',
    },
    hr_case_access: {
        is: 'case access', cols: 'added_at added_by added_reason can_write case_id id removed_at removed_by removed_reason user_id',
        needs: 'can_write removed_at',
    },
    hr_interviews: {
        is: 'interviews', cols: 'application_id completed_at final_score id interviewer_id is_recommended overall_notes scheduled_at status template_id updated_at',
    },
    hr_onboarding_tracks: {
        is: 'onboarding', cols: 'accepted_at case_id created_at ends_at extended_at extended_by extension_reason id sponsor_set_at sponsor_set_by sponsor_user_id sponsor_word sponsor_word_at started_at started_by user_id verdict verdict_at verdict_by verdict_reason',
    },
    hr_transfer_requests: {
        is: 'transfer requests', cols: 'admin_notes case_id created_at current_unit_id gaining_answer gaining_at gaining_by gaining_by_hr gaining_reason id losing_answer losing_at losing_by losing_by_hr losing_reason reason status target_unit_id updated_at user_id',
    },
    intel_bulletin_limiting_markers: {
        is: 'bulletin markers', cols: 'bulletin_id marker_id',
    },
    intel_eyes_requests: {
        is: 'requests for eyes', cols: 'answer_task_id answered_at answered_by asked_at asked_by dismissed_at dismissed_by id note subject_id',
    },
    intel_reports: {
        is: 'intelligence reports', cols: 'accepted_at accepted_by affiliated_org arrived_at bulletin_id carried_threat classification_level created_at created_by_id ends_at evidence_urls external_author external_id id occurred_at origin place_text platform_location_id record_kind rejected_at rejected_by rejected_reason request_id review_state source_feed_id source_organization_id subject_id subject_type suggested_level summary sureness tags target_id task_id threat_level weightless withdrawn_at',
        beside: 'platform_locations', needs: 'classification_level review_state weightless withdrawn_at',
    },
    intel_task_takers: {
        is: 'task takers', cols: 'taken_at task_id user_id',
    },
    operation_participants: {
        is: 'operation sign-ups', cols: 'attendance_status is_ready joined_at live_status operation_id payout_paid_at payout_paid_by payout_share_percent role_requested rsvp_at rsvp_status ship_id ship_utilized user_id user_ship_id',
        beside: 'platform_ships',
    },
    operation_schedule_entries: {
        is: 'operation schedules', cols: 'created_at id label notes operation_id phase_id scheduled_time sort_order status',
    },
    operation_tasks: {
        is: 'operation tasks', cols: 'assigned_unit_id assigned_user_id created_at description id operation_id phase_id priority sort_order status task_type title',
    },
    quartermaster_locations: {
        is: 'storage places', cols: 'archived_at archived_by_id created_at description id name parent_id platform_location_id sort_order type updated_at user_ship_id',
        beside: 'platform_locations',
    },
    request_responders: {
        is: 'responders', cols: 'created_at crew_callsign request_id user_id',
    },
    status_history: {
        is: 'request history', cols: 'client_visible id note request_id status updated_at updated_by',
        needs: 'client_visible',
    },
    treasury_statements: {
        is: 'statements', cols: 'accounts close_note closed_at closed_by correction_account_id correction_entry_id difference entry_count filed_at filed_by game_handle id ledger_total reason request_id typed_total',
        needs: 'ledger_total typed_total difference closed_at',
    },
    warrant_notes: {
        is: 'advisory notes', cols: 'author_id content created_at id warrant_id',
    },
    academy_lesson_outcomes: {
        is: 'lesson outcomes', cols: 'created_at id lesson_id outcome_id',
    },
    academy_lesson_progress: {
        is: 'lesson progress', cols: 'completed_at completed_by enrollment_id id lesson_id',
    },
    academy_outcome_results: {
        is: 'course results', cols: 'assessed_at assessed_by enrollment_id id note outcome_id verdict',
    },
    comms_net_access: {
        is: 'net access', cols: 'created_at created_by id mode net_id permission preset role_id unit_id',
        needs: 'mode preset unit_id permission role_id',
    },
    fleet_diagram_nodes: {
        is: 'diagram ships', cols: 'col diagram_id element_id id row sort_order user_ship_id want_capability want_size',
    },
    government_election_votes: {
        is: 'election votes', cols: 'candidate_id election_id rank_order',
        sets: { voter_hash: RANDOM_MARK },
    },
    government_order_scopes: {
        is: 'order scopes', cols: 'created_at id order_id unit_id unit_label',
    },
    hr_interview_panel: {
        is: 'interview panels', cols: 'created_at id interview_id user_id',
    },
    hr_interview_responses: {
        is: 'interview answers', cols: 'id interview_id question_id response_body score scorer_id updated_at',
    },
    hr_onboarding_ticks: {
        is: 'onboarding ticks', cols: 'id item_id ticked_at ticked_by track_id',
    },
    intel_report_limiting_markers: {
        is: 'report markers', cols: 'marker_id report_id',
    },
    intel_report_questions: {
        is: 'report questions', cols: 'answer answered_at answered_by asked_at asked_by id question report_id',
    },
    operation_ship_slots: {
        is: 'operation ships', cols: 'ask_first capacity created_at id label live_status notes operation_id parent_slot_id required_certification_id seat_role ship_id sort_order updated_at',
        beside: 'platform_ships',
    },
    quartermaster_inventory: {
        is: 'kit lines', cols: 'acquired_at catalog_id condition created_at custom_name id is_archived location_id notes updated_at',
        beside: 'quartermaster_catalog',
    },
    quartermaster_levels: {
        is: 'kit levels', cols: 'catalog_id custom_name id location_id min_level set_at set_by_id',
        beside: 'quartermaster_catalog',
    },
    sanction_actions: {
        is: 'sanctions', cols: 'answered_at answered_by answered_reason conduct_id created_at created_by election_id holder_id hr_case_id id item_key judgment_id kind ledger_entry_id mode notified_at order_id params source state suspension_id target_user_id transfer_case_id undoes_action_id updated_at',
    },
    warehouse_stock: {
        is: 'warehouse stock', cols: 'catalog_id created_at id location_id min_level min_level_set_at min_level_set_by_id notes updated_at',
    },
    warehouse_requests: {
        is: 'warehouse requests', cols: 'alliance_term_id approved_at approved_by_user_id approved_quantity blueprint_request_id created_at denial_reason fulfilled_at fulfilled_movement_id id reason_category reason_notes requested_by_user_id requested_quantity requester_label requester_org_id status stock_id updated_at',
        together: 'stores',
    },
    warehouse_movements: {
        is: 'warehouse movements', cols: 'actor_user_id created_at delta era_id id notes reason related_contract_id related_movement_id related_request_id related_stage_id stock_id',
        together: 'stores', needs: 'delta',
    },
    government_case_draws: {
        is: 'court draws', cols: 'case_id draw_no drawn drawn_at eligible id reason recused_count',
    },
    government_case_statements: {
        is: 'court statements', cols: 'author_id body case_id created_at edited_at id role turn',
    },
    marketplace_listings: {
        is: 'listings', cols: 'account_id blueprint_id build_capacity buyer_supplies_note by_org category_id created_at description expires_at gone_closed_at id kind lead_time_days listed_by_id listing_type location platform_location_id price_type price_uec qm_inventory_id quantity quantity_claimed seller_id status tags title updated_at warehouse_stock_id',
        beside: 'marketplace_categories platform_locations', needs: 'status',
    },
    operation_seat_events: {
        is: 'seat history', cols: 'actor_id created_at id kind operation_id slot_id user_id',
    },
    operation_slot_assignments: {
        is: 'operation seats', cols: 'assigned_by created_at id operation_id slot_id status updated_at user_id user_ship_id',
    },
    quartermaster_issuances: {
        is: 'kit issued', cols: 'blueprint_request_id chase_count closed_by_user_id created_at decline_reason declined_at due_back_at id inventory_id issued_at issued_by_user_id issued_to_user_id last_chased_at notes operation_id operation_uuid outcome quantity requested_at requested_by_user_id returned_at returned_quantity status unit_ask_id updated_at wiped_era_id',
    },
    fleet_repairs: {
        is: 'repairs', cols: 'account_id assigned_at assigned_by assignee_user_id charge_posted_at closed_at closed_by cost estimate fault id loan_id names_user_id operation_id parts_request_id raised_at raised_by ready_by report state user_ship_id version',
    },
    government_case_bench: {
        is: 'benches', cols: 'case_id draw_id holder_id id left_at left_reason member_id position_id seated_at',
    },
    quartermaster_inventory_movements: {
        is: 'kit movements', cols: 'actor_user_id created_at delta era_id id inventory_id notes reason related_contract_id related_issuance_id related_stage_id',
        needs: 'delta',
    },} as const satisfies Readonly<Record<string, TableRuling>>;

/**
 * A link that leads nowhere. Not named here: emptied where the column may be empty, else the row is left out, and counted.
 * `stop`: the row guards something, or is money or stock, so nothing is taken. `leave`: the row is left out, as an empty link would break a rule of its table
 * or mean something else.
 */
export const LINKS: Readonly<Record<string, 'stop' | 'leave'>> = {
    // What guards a record
    'user_limiting_markers.marker_id': 'stop', 'operation_limiting_markers.marker_id': 'stop', 'intel_bulletin_limiting_markers.marker_id': 'stop',
    'intel_report_limiting_markers.marker_id': 'stop', 'wiki_page_limiting_markers.marker_id': 'stop',
    'users.clearance_level_id': 'stop', 'users.role_id': 'stop', 'role_permissions.role_id': 'stop', 'hr_case_access.user_id': 'stop',
    'comms_net_access.unit_id': 'stop', 'comms_net_access.role_id': 'stop',
    'academy_course_requirements.certification_id': 'stop', 'academy_course_requirements.specialisation_id': 'stop',
    'position_requirements.certification_id': 'stop', 'position_requirements.specialisation_id': 'stop',
    // Money and stock
    'treasury_ledger_entries.account_id': 'stop', 'treasury_ledger_entries.approved_by_user_id': 'stop', 'treasury_ledger_entries.counterparty_user_id': 'stop',
    'treasury_ledger_entries.created_by_user_id': 'stop', 'treasury_ledger_entries.operation_uuid': 'stop', 'treasury_ledger_entries.related_entry_id': 'stop',
    'treasury_statements.closed_by': 'stop', 'treasury_statements.correction_account_id': 'stop', 'treasury_statements.correction_entry_id': 'stop', 'treasury_statements.filed_by': 'stop',
    'quartermaster_inventory.location_id': 'stop', 'quartermaster_inventory_movements.inventory_id': 'stop', 'quartermaster_inventory_movements.actor_user_id': 'stop',
    'quartermaster_inventory_movements.era_id': 'stop', 'quartermaster_inventory_movements.related_issuance_id': 'stop', 'quartermaster_issuances.wiped_era_id': 'stop',
    'warehouse_stock.catalog_id': 'stop', 'warehouse_stock.location_id': 'stop', 'warehouse_stock.min_level_set_by_id': 'stop',
    'warehouse_movements.stock_id': 'stop', 'warehouse_movements.actor_user_id': 'stop', 'warehouse_movements.era_id': 'stop',
    'warehouse_movements.related_movement_id': 'stop', 'warehouse_movements.related_request_id': 'stop',
    // Rows that are nothing without it
    'sanction_actions.hr_case_id': 'leave', 'sanction_actions.judgment_id': 'leave',
    'government_cases.hr_case_id': 'leave', 'government_cases.order_id': 'leave', 'government_cases.election_id': 'leave', 'government_cases.holder_id': 'leave',
    'government_cases.accused_id': 'leave', 'government_cases.other_party_id': 'leave', 'government_cases.conduct_record_id': 'leave', 'government_cases.appeal_of_judgment_id': 'leave',
    'org_events.unit_id': 'leave', 'org_events.era_id': 'leave', 'wiki_page_links.from_page_id': 'leave', 'government_order_scopes.unit_id': 'leave',
    'comms_nets.unit_id': 'leave', 'comms_nets.operation_id': 'leave', 'comms_nets.request_id': 'leave', 'comms_nets.channel_slug': 'leave',
    'government_cases.advocate_id': 'leave', 'marketplace_listings.seller_id': 'leave', 'marketplace_listings.blueprint_id': 'leave',
    'warehouse_requests.requested_by_user_id': 'leave', 'fleet_bookings.user_ship_id': 'leave',
};

/**
 * What names an entry of the shared lists of the game. The number is myrsi.org's and is never used: the entry is found here by the outside key beside it.
 * Not on the list here: `leave` the row out, `empty` the column, or `name`: the row keeps its count and gets the item's name.
 * An item of the org's own comes with the file and gets a new number here, as this server's list may have used the old one.
 */
export const LISTS: Readonly<Record<string, { list: string; missing: 'leave' | 'empty' | 'name' }>> = {
    'user_ships.ship_id': { list: 'platform_ships', missing: 'leave' },
    'operation_participants.ship_id': { list: 'platform_ships', missing: 'empty' }, 'operation_ship_slots.ship_id': { list: 'platform_ships', missing: 'empty' },
    'fleet_berths.platform_location_id': { list: 'platform_locations', missing: 'empty' }, 'quartermaster_locations.platform_location_id': { list: 'platform_locations', missing: 'empty' },
    'intel_reports.platform_location_id': { list: 'platform_locations', missing: 'empty' }, 'intel_collection_tasks.platform_location_id': { list: 'platform_locations', missing: 'empty' },
    'marketplace_listings.platform_location_id': { list: 'platform_locations', missing: 'empty' }, 'marketplace_listings.category_id': { list: 'marketplace_categories', missing: 'empty' },
    'quartermaster_inventory.catalog_id': { list: 'quartermaster_catalog', missing: 'name' }, 'quartermaster_levels.catalog_id': { list: 'quartermaster_catalog', missing: 'name' },
    'blueprints.qm_catalog_id': { list: 'quartermaster_catalog', missing: 'empty' }, 'blueprint_requests.qm_catalog_id': { list: 'quartermaster_catalog', missing: 'empty' },
    'blueprint_materials.qm_catalog_id': { list: 'quartermaster_catalog', missing: 'leave' }, 'blueprint_materials.platform_commodity_id': { list: 'warehouse_platform_commodities', missing: 'leave' },
    'warehouse_catalog.platform_commodity_id': { list: 'warehouse_platform_commodities', missing: 'empty' },
};

/** Ids that no rule of the database watches. `drop`: taken out of the list they are in. `keep`: the same, and a list with nothing left names 2147483647, which is nobody: empty would mean everybody. `actor`: written `user:<number>`. */
export const LOOSE_LINKS: Readonly<Record<string, { to: string; answer: 'empty' | 'drop' | 'keep' | 'stop' | 'actor' }>> = {
    'units.leader_id': { to: 'users', answer: 'empty' },
    'government_orders.related_legislation_id': { to: 'government_legislation', answer: 'empty' },
    // Version 15 deleted an office whatever motion named it
    'government_motions.restricted_to_position_ids': { to: 'government_positions', answer: 'keep' },
    // A fine without its line would be posted a second time
    'sanction_actions.ledger_entry_id': { to: 'treasury_ledger_entries', answer: 'stop' },
    'hr_application_logs.named_user_ids': { to: 'users', answer: 'drop' },
    'government_case_draws.eligible': { to: 'users', answer: 'drop' },
    'government_case_draws.drawn': { to: 'users', answer: 'drop' },
    'government_elections.candidacy_opened_by': { to: 'users', answer: 'actor' }, 'government_elections.nominations_closed_by': { to: 'users', answer: 'actor' },
    'government_elections.voting_opened_by': { to: 'users', answer: 'actor' }, 'government_elections.polls_closed_by': { to: 'users', answer: 'actor' },
    'government_elections.ended_by': { to: 'users', answer: 'actor' }, 'government_motions.concluded_by': { to: 'users', answer: 'actor' },
};
/** Columns that look like a link and are taken as they are, with the reason. */
export const NOT_LINKS: Readonly<Record<string, string>> = {
    'users.former_member_no': 'a number of its own',
    'units.linked_channel_id': 'the short name of a radio channel, or of a Discord one; one that is gone is no channel',
    'notifications.resolved_by': 'who settled a piece of work, in words; only work that is still open comes',
    'operation_comms_record.source_line_id': 'the number of the line itself',
    'wiki_page_sections.heading_id': 'a place in the page itself',
    'intel_reports.target_id': 'the handle of a person in the game',
    'trusted_intel_feeds.partner_organization_id': 'another org, which has no row here', 'intel_reports.source_organization_id': 'another org, which has no row here',
    'service_requests.partner_org_id': 'another org, which has no row here', 'fleet_loans.borrower_org_id': 'another org, which has no row here',
    'warehouse_requests.requester_org_id': 'another org, which has no row here',
    'hr_applications.origin_id': 'a word on where the case came from, shown and never followed to a record that guards something',
    'hr_application_logs.link_id': 'opened by its kind through that record\'s own gate, which answers one that is gone',
    'member_suspensions.source_id': 'history: which record suspended the member',
    'fleet_bookings.holder_id': 'by its kind an operation, a loan or a member; a hold of one that is gone ends by its own dates',
    'notifications.source_id': 'which work is owed; the page answers a record that is gone',
    'treasury_ledger_entries.finished_request_id': 'money: taken letter for letter', 'treasury_ledger_entries.operation_id': 'money: the old number of an operation',
    'treasury_ledger_entries.related_inventory_id': 'money: taken letter for letter', 'treasury_ledger_entries.source_id': 'money: taken letter for letter, empty for a correction',
    'treasury_ledger_entries.transfer_group_id': 'what binds the two halves of a transfer', 'treasury_statements.request_id': 'a mark against sending twice',
    'quartermaster_issuances.operation_id': 'the old number of an operation',
    'wiki_page_links.from_id': 'by its kind; a page shows a link that leads nowhere as removed', 'wiki_page_links.to_id': 'by its kind; a page shows a link that leads nowhere as removed',
};

/** Parents. One that is, however far up, its own parent would keep a page busy for ever: the parent is emptied. */
export const TREES = 'locations.parent_id units.parent_unit_id fleet_groups.parent_id operation_command_nodes.parent_id operation_ship_slots.parent_slot_id quartermaster_locations.parent_id wiki_pages.parent_page_id government_legislation.parent_legislation_id government_elections.parent_election_id' as const;

/** A link into one of these that leads nowhere is told to the server's log alone: a sealed case may be why. */
export const GUARDED = 'hr_applications hr_transfer_requests government_cases government_judgments conduct_records sanction_actions member_suspensions intel_reports intel_bulletins trusted_intel_feeds' as const;

/** The settings that come. Any other key stays behind and is named. */
export const SETTINGS = 'brandingConfig themeConfig heroCardConfig openGraphConfig publicPageConfig wikiHomeConfig fleetConfig governmentsConfig operationsConfig hrConfig financesConfig peopleOpsRecusal' as const;

/** `myrsi-picture:` anywhere else is what somebody typed. */
export const PICTURES = 'ranks.icon_url units.logo_url units.banner_url specialization_tags.image_url certifications.image_url commendations.image_url quartermaster_catalog.thumbnail_url quartermaster_catalog.screenshot_url academy_courses.image_url wiki_pages.cover_image_url wiki_pages.content government_configs.constitution_content government_legislation.body government_legislation_comments.content government_motions.description brandingConfig.iconUrl openGraphConfig.imageUrl openGraphConfig.faviconUrl openGraphConfig.pwaIconUrl publicPageConfig.heroImageUrl publicPageConfig.profileImageUrl publicPageConfig.blurb heroCardConfig.backgroundImageUrl wikiHomeConfig.welcomeContent' as const;

/** The module switches the header may set. */
export const MODULES = 'marketplace warehouse academy starcomms finances quartermaster blueprints logistics operations hr wiki alliances fleet intel' as const;

/** What a new server may hold. Rows in any other table mean that it is in use. */
export const NEW_SERVER = {
    /** Setup's own records: the file's take their place. */
    replaced: 'roles role_permissions ranks security_clearances service_types specialization_tags certifications commendations units radio_channels hr_pipeline_stages hr_settings users',
    /** What a running server writes by itself, and what its first Admin's set-up and a try at duty or voice leave: cleared. With one member there, no log here is of an org's work. `rank_mappings` names the ranks that go. */
    cleared: 'government_clock intel_clock user_presence sweep_actions org_audit_log notifications notification_preferences push_subscriptions member_record_events org_setup_answers notification_push_holds release_notices rank_mappings comms_voice_leases comms_log comms_log_sessions comms_discord_voice bot_interaction_claims duty_element_members duty_elements duty_shifts',
    /** Left as it is. The Discord server and its bot are this server's own, and so are `synced_discord_roles` and `comms_discord_links`. `myrsi_ally_state` is this server's own ticket and switches for alliances on myrsi.org, written as soon as it is read; an ally or a request is in tables that are not here. */
    kept: 'organizations org_directory_profiles platform_settings pricing_tiers permissions platform_ships platform_locations warehouse_platform_commodities warehouse_platform_categories quartermaster_catalog quartermaster_platform_categories marketplace_categories settings cron_locks security_events myrsi_ally_state synced_discord_roles comms_discord_links',
} as const;

/** The ids of channels and roles in the Discord settings: emptied here, also what was typed on this server before. As lib/discordConfigKeys.ts has them. */
export const DISCORD_IDS = 'newRequestChannelId intelChannelId eamChannelId defaultOperationAnnounceChannelId craftingRequestChannelId eamPingRoleId operationAnnouncePingRoleId noticeWorkChannelId noticeAboutMeChannelId noticeOpsDutyChannelId noticeOrgBusinessChannelId noticeTradeChannelId commsLogChannelId opChannelCategoryId' as const;
