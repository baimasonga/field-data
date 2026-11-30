// Copyright 2026 Field Data Developers
// Licensed under the Apache License, Version 2.0.

// Index the referencing side of every Field Data foreign key that had none.
// Without one, deleting or updating a referenced row (an actor, a project, a
// submission version) scans the whole referencing table, and so do the joins
// that follow these links. The tables are small, so building the indexes is
// quick. test/integration/other/database-indexes.js checks that none is missing.
const indexes = [
  ['idx_fk_field_data_analysis_views_createdBy', 'field_data_analysis_views', '"createdBy"'],
  ['idx_fk_field_data_asset_duplicate_dismissals_actorId', 'field_data_asset_duplicate_dismissals', '"actorId"'],
  ['idx_fk_field_data_asset_duplicate_dismissals_otherAssetId', 'field_data_asset_duplicate_dismissals', '"otherAssetId"'],
  ['idx_fk_field_data_asset_duplicate_dismissals_projectId', 'field_data_asset_duplicate_dismissals', '"projectId"'],
  ['idx_fk_field_data_asset_duplicate_dismissals_withdrawnBy', 'field_data_asset_duplicate_dismissals', '"withdrawnBy"'],
  ['idx_fk_field_data_asset_observations_actorId', 'field_data_asset_observations', '"actorId"'],
  ['idx_fk_field_data_asset_observations_claimVersionId', 'field_data_asset_observations', '"claimVersionId"'],
  ['idx_fk_field_data_asset_observations_previousObservationId', 'field_data_asset_observations', '"previousObservationId"'],
  ['idx_fk_field_data_asset_operations_actorId', 'field_data_asset_operations', '"actorId"'],
  ['idx_fk_field_data_asset_operations_undoneBy', 'field_data_asset_operations', '"undoneBy"'],
  ['idx_fk_field_data_asset_reassignments_assetId', 'field_data_asset_reassignments', '"assetId"'],
  ['idx_fk_field_data_assets_actorId', 'field_data_assets', '"actorId"'],
  ['idx_fk_field_data_assets_formId', 'field_data_assets', '"formId"'],
  ['idx_fk_field_data_assets_mergedInto', 'field_data_assets', '"mergedInto"'],
  ['idx_fk_field_data_backcheck_allocation_configuredBy', 'field_data_backcheck_allocation', '"configuredBy"'],
  ['idx_fk_field_data_backcheck_allocation_responseFormId', 'field_data_backcheck_allocation', '"responseFormId"'],
  ['idx_fk_field_data_backcheck_calendars_projectId', 'field_data_backcheck_calendars', '"projectId"'],
  ['idx_fk_field_data_backcheck_calendars_updatedBy', 'field_data_backcheck_calendars', '"updatedBy"'],
  ['idx_fk_field_data_backcheck_itineraries_approvedBy', 'field_data_backcheck_itineraries', '"approvedBy"'],
  ['idx_fk_field_data_backcheck_itineraries_projectId', 'field_data_backcheck_itineraries', '"projectId"'],
  ['idx_fk_field_data_backcheck_mappings_actorId', 'field_data_backcheck_mappings', '"actorId"'],
  ['idx_fk_field_data_backcheck_mappings_backcheckSubmissionDefId', 'field_data_backcheck_mappings', '"backcheckSubmissionDefId"'],
  ['idx_fk_field_data_backcheck_mappings_originalSubmissionDefId', 'field_data_backcheck_mappings', '"originalSubmissionDefId"'],
  ['idx_fk_field_data_backcheck_sample_items_caseId', 'field_data_backcheck_sample_items', '"caseId"'],
  ['idx_fk_field_data_backcheck_sample_items_submitterId', 'field_data_backcheck_sample_items', '"submitterId"'],
  ['idx_fk_field_data_backcheck_samples_drawnBy', 'field_data_backcheck_samples', '"drawnBy"'],
  ['idx_fk_field_data_backcheck_samples_scheduleId', 'field_data_backcheck_samples', '"scheduleId"'],
  ['idx_fk_field_data_backcheck_schedule_runs_sampleId', 'field_data_backcheck_schedule_runs', '"sampleId"'],
  ['idx_fk_field_data_backcheck_schedules_updatedBy', 'field_data_backcheck_schedules', '"updatedBy"'],
  ['idx_fk_field_data_backchecks_cancelledBy', 'field_data_backchecks', '"cancelledBy"'],
  ['idx_fk_field_data_backchecks_claimVersionId', 'field_data_backchecks', '"claimVersionId"'],
  ['idx_fk_field_data_backchecks_linkedBy', 'field_data_backchecks', '"linkedBy"'],
  ['idx_fk_field_data_backchecks_requestedBy', 'field_data_backchecks', '"requestedBy"'],
  ['idx_fk_field_data_backchecks_responseFormId', 'field_data_backchecks', '"responseFormId"'],
  ['idx_fk_field_data_capture_assessments_reviewerId', 'field_data_capture_assessments', '"reviewerId"'],
  ['idx_fk_field_data_capture_witness_events_actorId', 'field_data_capture_witness_events', '"actorId"'],
  ['idx_fk_field_data_capture_witnesses_witnessId', 'field_data_capture_witnesses', '"witnessId"'],
  ['idx_fk_field_data_claim_evidence_createdBy', 'field_data_claim_evidence', '"createdBy"'],
  ['idx_fk_field_data_claim_evidence_evidenceId', 'field_data_claim_evidence', '"evidenceId"'],
  ['idx_fk_field_data_claim_evidence_supersedesLinkId', 'field_data_claim_evidence', '"supersedesLinkId"'],
  ['idx_fk_field_data_contradiction_rules_createdBy', 'field_data_contradiction_rules', '"createdBy"'],
  ['idx_fk_field_data_dashboards_createdBy', 'field_data_dashboards', '"createdBy"'],
  ['idx_fk_field_data_dashboards_projectId', 'field_data_dashboards', '"projectId"'],
  ['idx_fk_field_data_evidence_records_blobId', 'field_data_evidence_records', '"blobId"'],
  ['idx_fk_field_data_export_jobs_projectId', 'field_data_export_jobs', '"projectId"'],
  ['idx_fk_field_data_export_recodes_actorId', 'field_data_export_recodes', '"actorId"'],
  ['idx_fk_field_data_export_recodes_projectId', 'field_data_export_recodes', '"projectId"'],
  ['idx_fk_field_data_export_recodes_retiredBy', 'field_data_export_recodes', '"retiredBy"'],
  ['idx_fk_field_data_form_definitions_updatedBy', 'field_data_form_definitions', '"updatedBy"'],
  ['idx_fk_field_data_geo_analyses_actorId', 'field_data_geo_analyses', '"actorId"'],
  ['idx_fk_field_data_geo_assessments_actorId', 'field_data_geo_assessments', '"actorId"'],
  ['idx_fk_field_data_geo_candidate_reviews_actorId', 'field_data_geo_candidate_reviews', '"actorId"'],
  ['idx_fk_field_data_geo_field_outcomes_actorId', 'field_data_geo_field_outcomes', '"actorId"'],
  ['idx_fk_field_data_geo_field_tasks_reviewId', 'field_data_geo_field_tasks', '"reviewId"'],
  ['idx_fk_field_data_identity_keys_createdBy', 'field_data_identity_keys', '"createdBy"'],
  ['idx_fk_field_data_integrity_flags_decidedBy', 'field_data_integrity_flags', '"decidedBy"'],
  ['idx_fk_field_data_investigation_attachments_addedBy', 'field_data_investigation_attachments', '"addedBy"'],
  ['idx_fk_field_data_investigation_case_events_actorId', 'field_data_investigation_case_events', '"actorId"'],
  ['idx_fk_field_data_investigation_events_actorId', 'field_data_investigation_events', '"actorId"'],
  ['idx_fk_field_data_investigation_findings_addedBy', 'field_data_investigation_findings', '"addedBy"'],
  ['idx_fk_field_data_investigation_findings_findingId', 'field_data_investigation_findings', '"findingId"'],
  ['idx_fk_field_data_investigations_assignedTo', 'field_data_investigations', '"assignedTo"'],
  ['idx_fk_field_data_investigations_openedBy', 'field_data_investigations', '"openedBy"'],
  ['idx_fk_field_data_map_layers_createdBy', 'field_data_map_layers', '"createdBy"'],
  ['idx_fk_field_data_media_couriers_submissionDefId', 'field_data_media_couriers', '"submissionDefId"'],
  ['idx_fk_field_data_media_extraction_reviews_actorId', 'field_data_media_extraction_reviews', '"actorId"'],
  ['idx_fk_field_data_media_extractions_actorId', 'field_data_media_extractions', '"actorId"'],
  ['idx_fk_field_data_media_uploads_blobId', 'field_data_media_uploads', '"blobId"'],
  ['idx_fk_field_data_media_uploads_projectId', 'field_data_media_uploads', '"projectId"'],
  ['idx_fk_field_data_media_uploads_submissionDefId', 'field_data_media_uploads', '"submissionDefId"'],
  ['idx_fk_field_data_organizations_acteeId', 'field_data_organizations', '"acteeId"'],
  ['idx_fk_field_data_organizations_createdBy', 'field_data_organizations', '"createdBy"'],
  ['idx_fk_field_data_public_release_audits_actorId', 'field_data_public_release_audits', '"actorId"'],
  ['idx_fk_field_data_public_releases_createdBy', 'field_data_public_releases', '"createdBy"'],
  ['idx_fk_field_data_public_releases_formId', 'field_data_public_releases', '"formId"'],
  ['idx_fk_field_data_public_releases_projectId', 'field_data_public_releases', '"projectId"'],
  ['idx_fk_field_data_receipts_formId', 'field_data_receipts', '"formId"'],
  ['idx_fk_field_data_reverification_task_events_actorId', 'field_data_reverification_task_events', '"actorId"'],
  ['idx_fk_field_data_reverification_task_events_assigneeId', 'field_data_reverification_task_events', '"assigneeId"'],
  ['idx_fk_field_data_reverification_task_events_observationId', 'field_data_reverification_task_events', '"observationId"'],
  ['idx_fk_field_data_review_cases_assignedTo', 'field_data_review_cases', '"assignedTo"'],
  ['idx_fk_field_data_review_cases_supersededByCaseId', 'field_data_review_cases', '"supersededByCaseId"'],
  ['idx_fk_field_data_review_decisions_caseId_claimVersionId', 'field_data_review_decisions', '"caseId", "claimVersionId"'],
  ['idx_fk_field_data_review_decisions_reviewerId', 'field_data_review_decisions', '"reviewerId"'],
  ['idx_fk_field_data_sensor_readings_challengeId', 'field_data_sensor_readings', '"challengeId"'],
  ['idx_fk_field_data_sensor_replays_projectId', 'field_data_sensor_replays', '"projectId"'],
  ['idx_fk_field_data_xls_report_runs_requestedBy', 'field_data_xls_report_runs', '"requestedBy"'],
  ['idx_fk_field_data_xls_report_templates_createdBy', 'field_data_xls_report_templates', '"createdBy"'],
  ['idx_fk_field_data_xls_report_templates_filteredDatasetId', 'field_data_xls_report_templates', '"filteredDatasetId"'],
  ['idx_fk_field_data_xls_report_templates_formId', 'field_data_xls_report_templates', '"formId"'],
  ['idx_fk_field_data_xls_report_templates_mergedDatasetId', 'field_data_xls_report_templates', '"mergedDatasetId"'],
  ['idx_fk_field_data_xml_background_courierGrantId', 'field_data_xml_background', '"courierGrantId"'],
  ['idx_fk_field_data_xml_courier_targets_formDefId', 'field_data_xml_courier_targets', '"formDefId"'],
  ['idx_fk_field_data_xml_couriers_targetId', 'field_data_xml_couriers', '"targetId"']
];

const up = async (db) => {
  for (const [name, table, columns] of indexes)
    // eslint-disable-next-line no-await-in-loop
    await db.raw(`CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" (${columns})`);
};

const down = async (db) => {
  for (const [name] of indexes)
    // eslint-disable-next-line no-await-in-loop
    await db.raw(`DROP INDEX IF EXISTS "${name}"`);
};

module.exports = { up, down };
