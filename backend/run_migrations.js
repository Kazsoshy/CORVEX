import fs from 'fs';
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();
dotenv.config({ path: path.join(process.cwd(), '..', '.env') });
const { Pool } = pkg;

if (!process.env.DB_PASSWORD) {
  console.error('DB_PASSWORD is not set. Refusing to start.');
  process.exit(1);
}

const pool = new Pool({
  user:     process.env.DB_USER     || 'postgres',
  host:     process.env.DB_HOST     || 'localhost',
  database: process.env.DB_NAME     || 'corvex',
  password: process.env.DB_PASSWORD,
  port:     Number(process.env.DB_PORT) || 5432,
});

const MIGRATIONS_DIR = fs.existsSync(path.join(process.cwd(), 'migrations'))
  ? path.join(process.cwd(), 'migrations')
  : path.join(process.cwd(), 'backend', 'migrations');

const MIGRATIONS = [
  { file: '001_initial_schema.sql',                  label: '001_initial_schema.sql' },
  // Foundation only (roles/permissions/branches/payment_methods). Demo ops: npm run seed:operational-demo
  { file: '002_seed_data.sql',                       label: '002_seed_data.sql' },
  { file: '000_prepare_existing_tables.sql',         label: '000_prepare_existing_tables.sql' },
  { file: '004_fix_password_hash.sql',               label: '004_fix_password_hash.sql' },
  { file: '014_acm_schema_alignment.sql',            label: '014_acm_schema_alignment.sql' },
  { file: '015_cleanup_branch_columns.sql',          label: '015_cleanup_branch_columns.sql' },
  { file: '017_fix_unscoped_roles.sql',              label: '017_fix_unscoped_roles.sql' },
  { file: '020_customer_contact_fields.sql',         label: '020_customer_contact_fields.sql' },
  { file: '022_branch_inventory_created_at.sql',     label: '022_branch_inventory_created_at.sql' },
  { file: '024_product_images_notification_category.sql', label: '024_product_images_notification_category.sql' },
  { file: '025_saw_results_drop_engine_type.sql',       label: '025_saw_results_drop_engine_type.sql' },
  { file: '026_territory_assignments.sql',              label: '026_territory_assignments.sql' },
  { file: '027_users_middle_name.sql',                  label: '027_users_middle_name.sql' },
  { file: '028_permissions_updated_at.sql',             label: '028_permissions_updated_at.sql' },
  { file: '029_customer_middle_names.sql',                label: '029_customer_middle_names.sql' },
  { file: '030_field_activity_report_photo.sql',        label: '030_field_activity_report_photo.sql' },
  { file: '031_product_categories_updated_at.sql',      label: '031_product_categories_updated_at.sql' },
  { file: '032_customer_portal.sql',                    label: '032_customer_portal.sql' },
  { file: '033_purchase_request_invoice_link.sql',      label: '033_purchase_request_invoice_link.sql' },
  { file: '034_customers_assigned_sales_agent.sql',     label: '034_customers_assigned_sales_agent.sql' },
  { file: '035_operations_approvals_alerts.sql',      label: '035_operations_approvals_alerts.sql' },
  { file: '036_branch_manager_notifications.sql',     label: '036_branch_manager_notifications.sql' },
  { file: '038_sales_agent_notifications.sql',        label: '038_sales_agent_notifications.sql' },
  { file: '040_saw_results_factors.sql',              label: '040_saw_results_factors.sql' },
  { file: '041_field_report_sync_status.sql',         label: '041_field_report_sync_status.sql' },
  { file: '042_offline_sync_queue_unique.sql',        label: '042_offline_sync_queue_unique.sql' },
  { file: '043_branch_inventory_nonnegative.sql',     label: '043_branch_inventory_nonnegative.sql' },
  { file: '044_sale_reversal_movement.sql',           label: '044_sale_reversal_movement.sql' },
  { file: '045_product_name_unique.sql',              label: '045_product_name_unique.sql' },
  { file: '046_collection_review.sql',                label: '046_collection_review.sql' },
  { file: '047_performance_targets.sql',             label: '047_performance_targets.sql' },
  { file: '048_user_avatar.sql',                     label: '048_user_avatar.sql' },
  { file: '049_role_permission_status.sql',          label: '049_role_permission_status.sql' },
  { file: '050_purchase_request_review.sql',         label: '050_purchase_request_review.sql' },
  { file: '051_security_monitoring.sql',             label: '051_security_monitoring.sql' },
  { file: '051_inventory_document_lines.sql',        label: '051_inventory_document_lines.sql' },
  { file: '052_audit_logs_enrichment.sql',           label: '052_audit_logs_enrichment.sql' },
  { file: '052_stock_count_sessions.sql',            label: '052_stock_count_sessions.sql' },
  { file: '053_user_permissions_catalog.sql',        label: '053_user_permissions_catalog.sql' },
  { file: '053_sales_area_assignments.sql',          label: '053_sales_area_assignments.sql' },
  { file: '054_far_area_assignments.sql',            label: '054_far_area_assignments.sql' },
  { file: '055_sales_invoice_pay_terms.sql',         label: '055_sales_invoice_pay_terms.sql' },
  { file: '056_customer_identity_location.sql',      label: '056_customer_identity_location.sql' },
  { file: '057_customer_address_parts.sql',          label: '057_customer_address_parts.sql' },
  { file: '058_customer_civil_status_maiden.sql',    label: '058_customer_civil_status_maiden.sql' },
  { file: '059_credit_reviews.sql',                  label: '059_credit_reviews.sql' },
  { file: '060_user_preferences.sql',                label: '060_user_preferences.sql' },
  { file: '060_far_severity.sql',                     label: '060_far_severity.sql' },
  { file: '061_field_visits_collection_day_unique.sql', label: '061_field_visits_collection_day_unique.sql' },
  { file: '062_sales_area_assignment_conflicts.sql', label: '062_sales_area_assignment_conflicts.sql' },
  { file: '063_territories_operational_model.sql', label: '063_territories_operational_model.sql' },
  { file: '064_credit_recommendations.sql', label: '064_credit_recommendations.sql' },
  { file: '065_inventory_approval_controls.sql', label: '065_inventory_approval_controls.sql' },
  { file: '066_operational_alerts_desk.sql', label: '066_operational_alerts_desk.sql' },
  { file: '067_audit_logs_branch_id.sql', label: '067_audit_logs_branch_id.sql' },
  { file: '068_territories_barangay_geo.sql', label: '068_territories_barangay_geo.sql' },
  { file: '069_user_management_controls.sql', label: '069_user_management_controls.sql' },
  { file: '070_branch_management_controls.sql', label: '070_branch_management_controls.sql' },
  { file: '071_sales_area_assignment_date_range.sql', label: '071_sales_area_assignment_date_range.sql' },
  { file: '072_sales_area_assignment_autoclose_statuses.sql', label: '072_sales_area_assignment_autoclose_statuses.sql' },
  { file: '073_customer_registration_credit_profile.sql', label: '073_customer_registration_credit_profile.sql' },
  { file: '074_sa_far_assignment_summary.sql', label: '074_sa_far_assignment_summary.sql' },
  { file: '075_customer_credit_consistency.sql', label: '075_customer_credit_consistency.sql' },
  { file: '077_sales_pricing_policy.sql', label: '077_sales_pricing_policy.sql' },
  { file: '078_optional_customer_alternate_contact.sql', label: '078_optional_customer_alternate_contact.sql' },
  { file: '079_sa_cash_registration.sql', label: '079_sa_cash_registration.sql' },
  { file: '080_identity_verify_branch_transfer.sql', label: '080_identity_verify_branch_transfer.sql' },
  { file: '081_identity_verify_phone_uniqueness.sql', label: '081_identity_verify_phone_uniqueness.sql' },
  { file: '082_identity_verify_waiting_transfer_link.sql', label: '082_identity_verify_waiting_transfer_link.sql' },
  { file: '083_restock_completed_status.sql', label: '083_restock_completed_status.sql' },
  { file: '084_notification_related_entity.sql', label: '084_notification_related_entity.sql' },
  { file: '085_branch_transfer_receiving_first.sql', label: '085_branch_transfer_receiving_first.sql' },
  { file: '086_branch_transfer_staffing.sql', label: '086_branch_transfer_staffing.sql' },
  { file: '087_customer_email_otp.sql', label: '087_customer_email_otp.sql' },
  { file: '088_customer_status_and_name_width.sql', label: '088_customer_status_and_name_width.sql' },
  { file: '089_customer_status_rejected.sql', label: '089_customer_status_rejected.sql' },
  { file: '090_branch_gcash_spot_cash.sql', label: '090_branch_gcash_spot_cash.sql' },
  { file: '091_collection_payment_proof_image.sql', label: '091_collection_payment_proof_image.sql' },
  { file: '092_spot_cash_pickup_visit.sql', label: '092_spot_cash_pickup_visit.sql' },
  { file: '093_customer_payment_due_day.sql', label: '093_customer_payment_due_day.sql' },
  { file: '094_requested_payment_due_day.sql', label: '094_requested_payment_due_day.sql' },
  { file: '095_far_followup_edit_used.sql', label: '095_far_followup_edit_used.sql' },
  { file: '096_collector_unavailability_coverage.sql', label: '096_collector_unavailability_coverage.sql' },
  { file: '097_collector_unavailability_reject.sql', label: '097_collector_unavailability_reject.sql' },
  { file: '098_bm_user_management_permissions.sql', label: '098_bm_user_management_permissions.sql' },
  { file: '100_collection_early_settlement.sql', label: '100_collection_early_settlement.sql' },
  { file: '101_spot_cash_missed_pickup.sql', label: '101_spot_cash_missed_pickup.sql' },
  { file: '102_collection_follow_up.sql', label: '102_collection_follow_up.sql' },
  { file: '103_unavailability_evidence.sql', label: '103_unavailability_evidence.sql' },
  { file: '104_field_outcome_bm_review.sql', label: '104_field_outcome_bm_review.sql' },
  { file: '105_field_visit_dispatch_snapshot.sql', label: '105_field_visit_dispatch_snapshot.sql' },
  { file: '106_resolve_non_urgent_operational_alerts.sql', label: '106_resolve_non_urgent_operational_alerts.sql' },
  { file: '107_alerts_refused_dispatch_only.sql', label: '107_alerts_refused_dispatch_only.sql' },
  { file: '108_collection_case_workflow.sql', label: '108_collection_case_workflow.sql' },
  { file: '109_password_reset_requests.sql', label: '109_password_reset_requests.sql' },
  { file: '110_rename_inventory_staff_display.sql', label: '110_rename_inventory_staff_display.sql' },
  { file: '111_normalization_expand.sql', label: '111_normalization_expand.sql' },
  { file: '112_normalization_contract.sql', label: '112_normalization_contract.sql' },
  { file: '113_credit_consent.sql', label: '113_credit_consent.sql' },
  { file: '114_transfer_delivery_scheduling.sql', label: '114_transfer_delivery_scheduling.sql' },
  { file: '115_location_verify_transport_flag.sql', label: '115_location_verify_transport_flag.sql' },
  { file: '116_transfer_delivery_status_history.sql', label: '116_transfer_delivery_status_history.sql' },
  { file: '117_field_visit_statuses.sql', label: '117_field_visit_statuses.sql' },
  { file: '118_customer_blacklist.sql', label: '118_customer_blacklist.sql' },
  { file: '119_customer_field_referral.sql', label: '119_customer_field_referral.sql' },
  { file: '120_inventory_transfer_requests.sql', label: '120_inventory_transfer_requests.sql' },
  { file: '121_customer_portal_invite_status.sql', label: '121_customer_portal_invite_status.sql' },
  { file: '122_overdue_monitoring.sql', label: '122_overdue_monitoring.sql' },
  { file: '123_referral_visit_and_route_sequence.sql', label: '123_referral_visit_and_route_sequence.sql' },
];

async function ensureMigrationsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      migration VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

async function getAppliedMigrations() {
  const result = await pool.query(`SELECT migration FROM schema_migrations`);
  return new Set(result.rows.map((row) => row.migration));
}

async function recordMigration(label) {
  await pool.query(`INSERT INTO schema_migrations (migration) VALUES ($1) ON CONFLICT (migration) DO NOTHING`, [label]);
}

function isAlreadyExistsError(err) {
  const message = (err.message || '').toLowerCase();
  return message.includes('already exists') || message.includes('duplicate key') || err.code === '42P07' || err.code === '42710';
}

async function runMigrations() {
  try {
    await ensureMigrationsTable();
    const applied = await getAppliedMigrations();
    const pending = MIGRATIONS.filter((m) => !applied.has(m.label));

    if (!pending.length) {
      console.log('No pending migrations. All up to date.');
    } else {

    for (const { file, label } of pending) {
      const filePath = path.join(MIGRATIONS_DIR, file);
      if (!fs.existsSync(filePath)) {
        console.log(`Skipping ${label} — file not found.`);
        await recordMigration(label);
        continue;
      }
      const sql = fs.readFileSync(filePath, 'utf-8');
      console.log(`Running ${label}...`);
      try {
        await pool.query(sql);
        await recordMigration(label);
        console.log(`${label} completed.`);
      } catch (err) {
        if (isAlreadyExistsError(err)) {
          console.log(`${label} skipped — objects already exist in database.`);
          await recordMigration(label);
        } else {
          throw err;
        }
      }
    }

      console.log(`All migrations completed successfully (${pending.length} processed).`);
      console.log('Operational demo data: npm run seed:operational-demo (local only).');
    }

    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exit(1);
  }
}

runMigrations();
