# CORVEX database — all tables and columns

Read-only snapshot from live `corvex` database after normalization migrations 111 and 112. Column names and types only (no row data).

Relations: **63** (62 tables, 1 view) · Columns: **789**

`central_inventory` is a view (`v`). `restocks` is dropped. `password_reset_requests` is included.

## audit_logs

Primary key: `log_id` · Columns: 14

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `log_id` | integer | NO | yes | nextval('audit_logs_log_id_seq'::regclass) |
| 2 | `user_id` | integer | YES |  |  |
| 3 | `user_name` | varchar(150) | NO |  |  |
| 4 | `action` | varchar(150) | NO |  |  |
| 5 | `ip_address` | varchar(45) | NO |  |  |
| 6 | `status_details` | varchar(500) | NO |  |  |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 8 | `role_name` | varchar(100) | YES |  |  |
| 9 | `module` | varchar(100) | YES |  |  |
| 10 | `activity` | varchar(150) | YES |  |  |
| 11 | `description` | text | YES |  |  |
| 12 | `status` | varchar(50) | YES |  |  |
| 13 | `affected_record` | varchar(200) | YES |  |  |
| 14 | `branch_id` | integer | YES |  |  |

## branch_inventory

Primary key: `inventory_id` · Columns: 9

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `inventory_id` | integer | NO | yes | nextval('branch_inventory_inventory_id_seq'::regclass) |
| 2 | `branch_id` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `available_stock` | integer | NO |  | 0 |
| 5 | `last_updated` | timestamp | YES |  |  |
| 6 | `reorder_level` | integer | NO |  | 0 |
| 7 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 8 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 9 | `stock_status` | varchar(30) | YES |  | generated |

## branches

Primary key: `id` · Columns: 35

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('branches_branch_id_seq'::regclass) |
| 2 | `name` | varchar(50) | NO |  |  |
| 3 | `address` | varchar(150) | NO |  |  |
| 4 | `region` | varchar(100) | YES |  |  |
| 5 | `latitude` | numeric(10,7) | NO |  |  |
| 6 | `longitude` | numeric(10,7) | NO |  |  |
| 7 | `phone` | varchar(100) | NO |  |  |
| 8 | `email` | varchar(100) | NO |  |  |
| 9 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 10 | `manager_id` | integer | YES |  |  |
| 11 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 12 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 13 | `branch_code` | varchar(20) | NO |  |  |
| 14 | `address_street` | varchar(150) | YES |  |  |
| 15 | `address_barangay` | varchar(100) | YES |  |  |
| 16 | `address_city` | varchar(100) | YES |  |  |
| 17 | `address_province` | varchar(100) | YES |  |  |
| 18 | `address_zip` | varchar(20) | YES |  |  |
| 19 | `operations_state` | varchar(20) | NO |  | 'operating'::character varying |
| 20 | `operations_reason` | text | YES |  |  |
| 21 | `operations_recorded_at` | timestamptz | YES |  |  |
| 22 | `operations_recorded_by` | integer | YES |  |  |
| 23 | `status_reason` | text | YES |  |  |
| 24 | `status_changed_at` | timestamptz | YES |  |  |
| 25 | `status_changed_by` | integer | YES |  |  |
| 26 | `status_policy_key` | varchar(40) | YES |  |  |
| 27 | `last_activity_at` | timestamptz | YES |  |  |
| 28 | `gcash_account_name` | varchar(120) | YES |  |  |
| 29 | `gcash_mobile` | varchar(30) | YES |  |  |
| 30 | `gcash_qr_image` | text | YES |  |  |
| 31 | `collection_retry_days` | integer | NO |  | 1 |
| 32 | `collection_max_not_available` | integer | NO |  | 3 |
| 33 | `collection_ptp_grace_days` | integer | NO |  | 1 |
| 34 | `collection_ptp_max_days_ahead` | integer | NO |  | 7 |
| 35 | `collection_bm_response_days` | integer | NO |  | 2 |

## central_inventory

View: (none) · Columns: 4

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `product_id` | integer | YES |  |  |
| 2 | `total_quantity` | integer | YES |  |  |
| 3 | `branch_count` | integer | YES |  |  |
| 4 | `updated_at` | timestamptz | YES |  |  |

## collection_follow_up_counters

Primary key: `customer_id` · Columns: 4

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `customer_id` | integer | NO | yes |  |
| 2 | `sales_invoice_id` | integer | YES |  |  |
| 3 | `not_available_count` | integer | NO |  | 0 |
| 4 | `updated_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |

## collection_payment

Primary key: `collectionpayment_id` · Columns: 20

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `collectionpayment_id` | integer | NO | yes | nextval('collection_payment_collectionpayment_id_seq'::regclass) |
| 2 | `receipt_number` | varchar(50) | NO |  |  |
| 3 | `customer_id` | integer | YES |  |  |
| 4 | `collector_id` | integer | NO |  |  |
| 5 | `branch_id` | integer | NO |  |  |
| 6 | `amount` | numeric(12,2) | NO |  |  |
| 7 | `payment_method_id` | integer | NO |  |  |
| 8 | `payment_date` | date | NO |  |  |
| 9 | `payment_time` | time without time zone | NO |  |  |
| 10 | `status` | varchar(20) | NO |  | 'Pending'::character varying |
| 11 | `notes` | text | YES |  |  |
| 12 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 13 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 14 | `reviewed_by` | integer | YES |  |  |
| 15 | `reviewed_at` | timestamp | YES |  |  |
| 16 | `review_note` | text | YES |  |  |
| 17 | `payment_proof_image` | text | YES |  |  |
| 18 | `reference_number` | varchar(100) | YES |  |  |
| 19 | `early_settlement_discount` | numeric(12,2) | YES |  |  |
| 20 | `early_settlement_invoice_id` | integer | YES |  |  |

## collector_book_coverage

Primary key: `coverage_id` · Columns: 13

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `coverage_id` | integer | NO | yes | nextval('collector_book_coverage_coverage_id_seq'::regclass) |
| 2 | `branch_id` | integer | NO |  |  |
| 3 | `primary_collector_id` | integer | NO |  |  |
| 4 | `covering_collector_id` | integer | NO |  |  |
| 5 | `start_date` | date | NO |  |  |
| 6 | `end_date` | date | NO |  |  |
| 7 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 8 | `notes` | varchar(500) | YES |  |  |
| 9 | `unavailability_id` | integer | YES |  |  |
| 10 | `created_by` | integer | YES |  |  |
| 11 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 12 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 13 | `zone_id` | integer | YES |  |  |

## collector_unavailability

Primary key: `unavailability_id` · Columns: 15

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `unavailability_id` | integer | NO | yes | nextval('collector_unavailability_unavailability_id_seq'::regclass) |
| 2 | `branch_id` | integer | NO |  |  |
| 3 | `collector_id` | integer | NO |  |  |
| 4 | `start_date` | date | NO |  |  |
| 5 | `end_date` | date | NO |  |  |
| 6 | `status` | varchar(20) | NO |  | 'Requested'::character varying |
| 7 | `source` | varchar(20) | NO |  | 'self'::character varying |
| 8 | `reason` | varchar(500) | YES |  |  |
| 9 | `created_by` | integer | YES |  |  |
| 10 | `reviewed_by` | integer | YES |  |  |
| 11 | `reviewed_at` | timestamp | YES |  |  |
| 12 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 13 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 14 | `review_notes` | varchar(500) | YES |  |  |
| 15 | `evidence_photo` | text | YES |  |  |

## credit_history

Primary key: `credit_id` · Columns: 9

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `credit_id` | integer | NO | yes | nextval('credit_history_credit_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `sales_id` | integer | YES |  |  |
| 4 | `collection_id` | integer | YES |  |  |
| 5 | `previous_balance` | numeric(10,2) | NO |  |  |
| 6 | `payment_amount` | numeric(10,2) | NO |  |  |
| 7 | `remaining_balance` | numeric(10,2) | NO |  |  |
| 8 | `payment_status` | varchar(20) | NO |  |  |
| 9 | `transaction_date` | date | NO |  |  |

## credit_investigations

Primary key: `ci_id` · Columns: 33

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `ci_id` | integer | NO | yes | nextval('credit_investigations_ci_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `submitted_by` | integer | NO |  |  |
| 5 | `approved_by` | integer | YES |  |  |
| 6 | `status` | varchar(30) | NO |  | 'Pending'::character varying |
| 7 | `purpose` | varchar(200) | YES |  |  |
| 8 | `monthly_income` | numeric(12,2) | YES |  | 0 |
| 9 | `business_type` | varchar(100) | YES |  |  |
| 10 | `references_summary` | varchar(200) | YES |  |  |
| 11 | `form_remarks` | text | YES |  |  |
| 12 | `delinquency_status` | varchar(50) | YES |  | 'Clear'::character varying |
| 13 | `risk_score` | integer | YES |  | 0 |
| 14 | `leaflet_classification` | varchar(50) | YES |  |  |
| 15 | `rejection_reason` | text | YES |  |  |
| 16 | `payment_history_json` | jsonb | NO |  | '[]'::jsonb |
| 17 | `delinquency_flags_json` | jsonb | NO |  | '[]'::jsonb |
| 18 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 19 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 20 | `request_reason` | varchar(120) | YES |  |  |
| 21 | `requested_credit_limit` | numeric(12,2) | YES |  |  |
| 22 | `request_remarks` | text | YES |  |  |
| 23 | `financial_snapshot_json` | jsonb | NO |  | '{}'::jsonb |
| 24 | `risk_level` | varchar(20) | YES |  |  |
| 25 | `risk_reasons_json` | jsonb | NO |  | '[]'::jsonb |
| 26 | `approved_credit_limit` | numeric(12,2) | YES |  |  |
| 27 | `decision_remarks` | text | YES |  |  |
| 28 | `decided_at` | timestamp | YES |  |  |
| 29 | `revision_history_json` | jsonb | NO |  | '[]'::jsonb |
| 30 | `resubmitted_at` | timestamp | YES |  |  |
| 31 | `resubmitted_by` | integer | YES |  |  |
| 32 | `approved_payment_due_day` | smallint | YES |  |  |
| 33 | `requested_payment_due_day` | smallint | YES |  |  |

## credit_recommendations

Primary key: `recommendation_id` · Columns: 18

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `recommendation_id` | integer | NO | yes | nextval('credit_recommendations_recommendation_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `recommendation_type` | varchar(40) | NO |  |  |
| 5 | `trigger_reason` | text | NO |  |  |
| 6 | `evidence_json` | jsonb | NO |  | '{}'::jsonb |
| 7 | `risk_level` | varchar(20) | YES |  |  |
| 8 | `risk_score` | integer | YES |  |  |
| 9 | `suggested_action` | text | YES |  |  |
| 10 | `status` | varchar(30) | NO |  | 'New'::character varying |
| 11 | `converted_ci_id` | integer | YES |  |  |
| 12 | `dismissed_reason` | text | YES |  |  |
| 13 | `dismissed_by` | integer | YES |  |  |
| 14 | `dismissed_at` | timestamp | YES |  |  |
| 15 | `generated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 16 | `last_evaluated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 17 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 18 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## customer_activity

Primary key: `activity_id` · Columns: 7

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `activity_id` | integer | NO | yes | nextval('customer_activity_activity_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `outstanding_balance` | numeric(12,2) | NO |  | 0 |
| 4 | `purchase_volume` | numeric(12,2) | NO |  | 0 |
| 5 | `last_collection_date` | date | YES |  |  |
| 6 | `last_sales_visit` | date | YES |  |  |
| 7 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## customer_branch_transfers

Primary key: `transfer_id` · Columns: 30

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `transfer_id` | integer | NO | yes | nextval('customer_branch_transfers_transfer_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `source_branch_id` | integer | NO |  |  |
| 4 | `target_branch_id` | integer | NO |  |  |
| 5 | `target_territory_id` | integer | YES |  |  |
| 6 | `status` | varchar(30) | NO |  | 'Pending Source'::character varying |
| 7 | `reason` | text | YES |  |  |
| 8 | `revision_note` | text | YES |  |  |
| 9 | `rejection_note` | text | YES |  |  |
| 10 | `requested_by` | integer | NO |  |  |
| 11 | `source_bm_id` | integer | YES |  |  |
| 12 | `om_decided_by` | integer | YES |  |  |
| 13 | `decided_at` | timestamptz | YES |  |  |
| 14 | `applied_at` | timestamptz | YES |  |  |
| 15 | `snapshot_json` | jsonb | NO |  | '{}'::jsonb |
| 16 | `created_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |
| 17 | `updated_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |
| 18 | `address_region` | varchar(100) | YES |  |  |
| 19 | `address_province` | varchar(100) | YES |  |  |
| 20 | `address_city` | varchar(100) | YES |  |  |
| 21 | `address_barangay` | varchar(100) | YES |  |  |
| 22 | `address_street` | varchar(255) | YES |  |  |
| 23 | `address` | text | YES |  |  |
| 24 | `latitude` | double precision | YES |  |  |
| 25 | `longitude` | double precision | YES |  |  |
| 26 | `proposed_territory_id` | integer | YES |  |  |
| 27 | `receiving_bm_id` | integer | YES |  |  |
| 28 | `source_release_note` | text | YES |  |  |
| 29 | `proposed_assigned_sales_agent_id` | integer | YES |  |  |
| 30 | `proposed_account_manager_id` | integer | YES |  |  |

## customer_change_requests

Primary key: `request_id` · Columns: 14

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `request_id` | integer | NO | yes | nextval('customer_change_requests_request_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `requested_by` | integer | NO |  |  |
| 5 | `status` | varchar(20) | NO |  | 'Pending'::character varying |
| 6 | `change_type` | varchar(20) | NO |  |  |
| 7 | `proposed_json` | jsonb | NO |  | '{}'::jsonb |
| 8 | `original_json` | jsonb | NO |  | '{}'::jsonb |
| 9 | `reason` | varchar(240) | YES |  |  |
| 10 | `decision_remarks` | text | YES |  |  |
| 11 | `decided_by` | integer | YES |  |  |
| 12 | `decided_at` | timestamptz | YES |  |  |
| 13 | `created_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |
| 14 | `updated_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |

## customer_credit_info

Primary key: `credit_info_id` · Columns: 11

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `credit_info_id` | integer | NO | yes | nextval('customer_credit_info_credit_info_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `credit_limit` | numeric(12,2) | NO |  | 0 |
| 4 | `monthly_income` | numeric(12,2) | YES |  |  |
| 5 | `employment_status` | varchar(50) | YES |  |  |
| 6 | `credit_score` | integer | YES |  |  |
| 7 | `approved_by` | integer | YES |  |  |
| 8 | `approved_date` | date | YES |  |  |
| 9 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 10 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 11 | `payment_due_day` | smallint | YES |  |  |

## customer_email_otp_challenges

Primary key: `id` · Columns: 8

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('customer_email_otp_challenges_id_seq'::regclass) |
| 2 | `email_normalized` | varchar(255) | NO |  |  |
| 3 | `code_hash` | varchar(128) | NO |  |  |
| 4 | `expires_at` | timestamptz | NO |  |  |
| 5 | `attempt_count` | integer | NO |  | 0 |
| 6 | `created_by_user_id` | integer | YES |  |  |
| 7 | `consumed_at` | timestamptz | YES |  |  |
| 8 | `created_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |

## customer_identity_verifications

Primary key: `verification_id` · Columns: 18

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `verification_id` | integer | NO | yes | nextval('customer_identity_verifications_verification_id_seq'::regclass) |
| 2 | `branch_id` | integer | NO |  |  |
| 3 | `requested_by` | integer | NO |  |  |
| 4 | `status` | varchar(30) | NO |  | 'Pending'::character varying |
| 5 | `search_payload_json` | jsonb | NO |  | '{}'::jsonb |
| 6 | `proposed_registration_json` | jsonb | NO |  | '{}'::jsonb |
| 7 | `match_candidates_json` | jsonb | NO |  | '[]'::jsonb |
| 8 | `primary_match_customer_id` | integer | YES |  |  |
| 9 | `decision_note` | text | YES |  |  |
| 10 | `decided_by` | integer | YES |  |  |
| 11 | `decided_at` | timestamptz | YES |  |  |
| 12 | `clearance_token` | uuid | YES |  |  |
| 13 | `clearance_expires_at` | timestamptz | YES |  |  |
| 14 | `created_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |
| 15 | `updated_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |
| 16 | `search_phone_normalized` | varchar(20) | YES |  |  |
| 17 | `linked_transfer_id` | integer | YES |  |  |
| 18 | `registration_attempt_key` | varchar(64) | YES |  |  |

## customer_portal_invitations

Primary key: `invitation_id` · Columns: 7

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `invitation_id` | integer | NO | yes | nextval('customer_portal_invitations_invitation_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `user_id` | integer | NO |  |  |
| 4 | `token_hash` | varchar(64) | NO |  |  |
| 5 | `expires_at` | timestamp | NO |  |  |
| 6 | `activated_at` | timestamp | YES |  |  |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## customers

Primary key: `customer_id` · Columns: 58

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `customer_id` | integer | NO | yes | nextval('customers_customer_id_seq'::regclass) |
| 2 | `user_id` | integer | YES |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `account_manager_id` | integer | YES |  |  |
| 5 | `territory_id` | integer | YES |  |  |
| 6 | `first_name` | varchar(100) | NO |  |  |
| 7 | `last_name` | varchar(100) | NO |  |  |
| 8 | `address` | varchar(150) | NO |  |  |
| 9 | `latitude` | numeric(10,7) | YES |  |  |
| 10 | `longitude` | numeric(10,7) | YES |  |  |
| 11 | `contact_phone` | varchar(30) | NO |  |  |
| 12 | `contact_person_fname` | varchar(100) | YES |  |  |
| 13 | `contact_person_lname` | varchar(100) | YES |  |  |
| 14 | `contact_person_phone` | varchar(30) | YES |  |  |
| 15 | `status` | varchar(30) | NO |  | 'Active'::character varying |
| 16 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 17 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 18 | `customer_code` | varchar(30) | YES |  |  |
| 19 | `secondary_contact_fname` | varchar(100) | YES |  |  |
| 20 | `secondary_contact_lname` | varchar(100) | YES |  |  |
| 21 | `secondary_contact_phone` | varchar(30) | YES |  |  |
| 22 | `secondary_contact_relationship` | varchar(80) | YES |  |  |
| 23 | `middle_name` | varchar(50) | YES |  | NULL::character varying |
| 24 | `contact_person_mname` | varchar(100) | YES |  | NULL::character varying |
| 25 | `portal_email` | varchar(150) | YES |  |  |
| 26 | `portal_status` | varchar(30) | NO |  | 'none'::character varying |
| 27 | `assigned_sales_agent_id` | integer | YES |  |  |
| 28 | `id_type` | varchar(80) | YES |  |  |
| 29 | `id_number` | varchar(80) | YES |  |  |
| 30 | `id_photo` | text | YES |  |  |
| 31 | `id_verification_status` | varchar(30) | NO |  | 'Unverified'::character varying |
| 32 | `address_region` | varchar(100) | YES |  |  |
| 33 | `address_province` | varchar(100) | YES |  |  |
| 34 | `address_city` | varchar(100) | YES |  |  |
| 35 | `address_barangay` | varchar(100) | YES |  |  |
| 36 | `address_street` | varchar(150) | YES |  |  |
| 37 | `address_zip` | varchar(20) | YES |  |  |
| 38 | `contact_person_relationship` | varchar(80) | YES |  |  |
| 39 | `mothers_maiden_name` | varchar(120) | YES |  |  |
| 40 | `civil_status` | varchar(30) | YES |  |  |
| 41 | `customer_type` | varchar(20) | NO |  | 'Individual'::character varying |
| 42 | `business_name` | varchar(200) | YES |  |  |
| 43 | `registration_profile_json` | jsonb | NO |  | '{}'::jsonb |
| 44 | `source_assignment_id` | integer | YES |  |  |
| 45 | `territory_override_note` | text | YES |  |  |
| 46 | `estimated_monthly_revenue` | numeric(14,2) | YES |  |  |
| 47 | `estimated_monthly_expenses` | numeric(14,2) | YES |  |  |
| 48 | `existing_obligations` | numeric(14,2) | YES |  |  |
| 49 | `name_suffix` | varchar(20) | YES |  |  |
| 50 | `privacy_notice_acknowledged_at` | timestamptz | YES |  |  |
| 51 | `privacy_notice_version` | varchar(40) | YES |  |  |
| 52 | `marketing_opt_in` | boolean | NO |  | false |
| 53 | `phone_verification_status` | varchar(20) | NO |  | 'Unverified'::character varying |
| 54 | `identity_match_json` | jsonb | NO |  | '{}'::jsonb |
| 55 | `identity_review_note` | text | YES |  |  |
| 56 | `identity_reviewed_by` | integer | YES |  |  |
| 57 | `identity_reviewed_at` | timestamptz | YES |  |  |
| 58 | `email_verification_status` | varchar(20) | NO |  | 'Unverified'::character varying |

## digital_receipts

Primary key: `receipts_id` · Columns: 5

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `receipts_id` | integer | NO | yes | nextval('digital_receipts_receipts_id_seq'::regclass) |
| 2 | `collection_id` | integer | NO |  |  |
| 3 | `receipt_number` | varchar(25) | NO |  |  |
| 4 | `receipt_date` | timestamp | NO |  |  |
| 5 | `generated_by` | integer | NO |  |  |

## field_activity_reports

Primary key: `report_id` · Columns: 37

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `report_id` | integer | NO | yes | nextval('field_activity_reports_report_id_seq'::regclass) |
| 2 | `visit_id` | integer | YES |  |  |
| 3 | `user_id` | integer | NO |  |  |
| 4 | `activity_type` | varchar(50) | NO |  |  |
| 5 | `remarks` | text | YES |  |  |
| 6 | `photo` | text | YES |  |  |
| 7 | `sync_status` | varchar(20) | NO |  | 'Synced'::character varying |
| 8 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 9 | `assignment_id` | integer | YES |  |  |
| 10 | `customer_id` | integer | YES |  |  |
| 11 | `severity` | varchar(20) | YES |  |  |
| 12 | `updated_at` | timestamptz | YES |  |  |
| 13 | `updated_by` | integer | YES |  |  |
| 14 | `review_status` | varchar(30) | NO |  | 'Submitted'::character varying |
| 15 | `reviewed_at` | timestamptz | YES |  |  |
| 16 | `reviewed_by` | integer | YES |  |  |
| 17 | `review_notes` | text | YES |  |  |
| 18 | `revision_history_json` | jsonb | NO |  | '[]'::jsonb |
| 19 | `photo_exception_reason` | text | YES |  |  |
| 20 | `is_superseded` | boolean | NO |  | false |
| 21 | `superseded_by` | integer | YES |  |  |
| 22 | `edit_reopened_until` | timestamptz | YES |  |  |
| 23 | `followup_edit_used` | boolean | NO |  | false |
| 24 | `promise_date` | date | YES |  |  |
| 25 | `promised_amount` | numeric(12,2) | YES |  |  |
| 26 | `next_visit_date` | date | YES |  |  |
| 27 | `follow_up_reason` | varchar(30) | YES |  |  |
| 28 | `not_available_count` | integer | YES |  |  |
| 29 | `follow_up_status` | varchar(20) | NO |  | 'open'::character varying |
| 30 | `sales_invoice_id` | integer | YES |  |  |
| 31 | `acknowledged_by` | integer | YES |  |  |
| 32 | `acknowledged_at` | timestamptz | YES |  |  |
| 33 | `assignee_collector_id` | integer | YES |  |  |
| 34 | `excluded_collector_id` | integer | YES |  |  |
| 35 | `review_by` | date | YES |  |  |
| 36 | `balance_checked` | boolean | NO |  | false |
| 37 | `closing_reason` | varchar(60) | YES |  |  |

## field_visits

Primary key: `visit_id` · Columns: 13

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `visit_id` | integer | NO | yes | nextval('field_visits_visit_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `user_id` | integer | NO |  |  |
| 4 | `visit_type` | varchar(20) | NO |  |  |
| 5 | `scheduled_date` | date | NO |  |  |
| 6 | `status` | varchar(20) | NO |  | 'Pending'::character varying |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 8 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 9 | `sales_invoice_id` | integer | YES |  |  |
| 10 | `visit_outcome` | varchar(40) | YES |  |  |
| 11 | `visit_remarks` | text | YES |  |  |
| 12 | `visited_at` | timestamp | YES |  |  |
| 13 | `dispatch_snapshot_json` | jsonb | NO |  | '{}'::jsonb |

## inventory_transfer_lines

Primary key: `line_id` · Columns: 4

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `line_id` | integer | NO | yes | nextval('inventory_transfer_lines_line_id_seq'::regclass) |
| 2 | `transfer_id` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `quantity` | integer | NO |  |  |

## inventory_transfers

Primary key: `transfer_id` · Columns: 18

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `transfer_id` | integer | NO | yes | nextval('inventory_transfers_transfer_id_seq'::regclass) |
| 2 | `transfer_ref` | varchar(100) | NO |  |  |
| 3 | `source_branch_id` | integer | NO |  |  |
| 4 | `destination_branch_id` | integer | NO |  |  |
| 5 | `status` | varchar(30) | NO |  | 'Pending Approval'::character varying |
| 6 | `submitted_by` | integer | NO |  |  |
| 7 | `approved_by` | integer | YES |  |  |
| 8 | `approval_info` | text | YES |  |  |
| 9 | `submitted_date` | date | NO |  |  |
| 10 | `completed_date` | date | YES |  |  |
| 11 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 12 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 13 | `notes` | text | YES |  |  |
| 14 | `shipped_by` | integer | YES |  |  |
| 15 | `shipped_at` | timestamp | YES |  |  |
| 16 | `received_by` | integer | YES |  |  |
| 17 | `received_at` | timestamp | YES |  |  |
| 18 | `receive_notes` | text | YES |  |  |

## notification_dedup

Primary key: `dedup_key` · Columns: 2

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `dedup_key` | varchar(160) | NO | yes |  |
| 2 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## notifications

Primary key: `id` · Columns: 10

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('notifications_notification_id_seq'::regclass) |
| 2 | `user_id` | integer | NO |  |  |
| 3 | `title` | varchar(100) | NO |  |  |
| 4 | `message` | text | NO |  |  |
| 5 | `status` | varchar(10) | NO |  | 'Unread'::character varying |
| 6 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 7 | `category` | varchar(50) | YES |  |  |
| 8 | `related_entity` | varchar(50) | YES |  |  |
| 9 | `related_id` | varchar(100) | YES |  |  |
| 10 | `priority` | varchar(20) | NO |  | 'normal'::character varying |

## offline_sync_queue

Primary key: `sync_queue_id` · Columns: 10

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `sync_queue_id` | integer | NO | yes | nextval('offline_sync_queue_sync_queue_id_seq'::regclass) |
| 2 | `user_id` | integer | NO |  |  |
| 3 | `device_id` | varchar(100) | YES |  |  |
| 4 | `table_name` | varchar(50) | NO |  |  |
| 5 | `record_reference` | varchar(100) | NO |  |  |
| 6 | `payload` | text | NO |  |  |
| 7 | `sync_status` | varchar(20) | NO |  | 'Pending'::character varying |
| 8 | `attempted_at` | timestamp | YES |  |  |
| 9 | `synced_at` | timestamp | YES |  |  |
| 10 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## operational_alerts

Primary key: `alert_id` · Columns: 20

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `alert_id` | integer | NO | yes | nextval('operational_alerts_alert_id_seq'::regclass) |
| 2 | `branch_id` | integer | YES |  |  |
| 3 | `alert_type` | varchar(100) | NO |  |  |
| 4 | `severity` | varchar(30) | NO |  | 'Warning'::character varying |
| 5 | `title` | varchar(200) | NO |  |  |
| 6 | `message` | text | NO |  |  |
| 7 | `status` | varchar(30) | NO |  | 'Open'::character varying |
| 8 | `assigned_to` | integer | YES |  |  |
| 9 | `resolved_at` | timestamp | YES |  |  |
| 10 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 11 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 12 | `source_key` | varchar(160) | YES |  |  |
| 13 | `entity_type` | varchar(40) | YES |  |  |
| 14 | `entity_id` | integer | YES |  |  |
| 15 | `link_path` | varchar(240) | YES |  |  |
| 16 | `resolution_note` | text | YES |  |  |
| 17 | `resolved_by` | integer | YES |  |  |
| 18 | `assigned_at` | timestamp | YES |  |  |
| 19 | `escalated_at` | timestamp | YES |  |  |
| 20 | `escalation_reason` | text | YES |  |  |

## password_reset_requests

Primary key: `id` · Columns: 10

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('password_reset_requests_id_seq'::regclass) |
| 2 | `identifier_raw` | varchar(255) | NO |  |  |
| 3 | `matched_user_id` | integer | YES |  |  |
| 4 | `account_kind` | varchar(20) | NO |  | 'unknown'::character varying |
| 5 | `branch_id` | integer | YES |  |  |
| 6 | `contact_note` | varchar(500) | YES |  |  |
| 7 | `status` | varchar(20) | NO |  | 'pending'::character varying |
| 8 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 9 | `fulfilled_at` | timestamp | YES |  |  |
| 10 | `fulfilled_by` | integer | YES |  |  |

## payment_methods

Primary key: `payment_method_id` · Columns: 3

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `payment_method_id` | integer | NO | yes | nextval('payment_methods_payment_method_id_seq'::regclass) |
| 2 | `method_name` | varchar(50) | NO |  |  |
| 3 | `status` | varchar(20) | NO |  | 'Active'::character varying |

## performance_summary

Primary key: `performance_id` · Columns: 6

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `performance_id` | integer | NO | yes | nextval('performance_summary_performance_id_seq'::regclass) |
| 2 | `branch_id` | integer | NO |  |  |
| 3 | `total_sales` | numeric(12,2) | NO |  | 0 |
| 4 | `total_collections` | numeric(12,2) | NO |  | 0 |
| 5 | `inventory_accuracy` | numeric(5,2) | NO |  | 0 |
| 6 | `generated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## performance_targets

Primary key: `target_key` · Columns: 3

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `target_key` | varchar(40) | NO | yes |  |
| 2 | `amount` | numeric(12,2) | NO |  |  |
| 3 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## permissions

Primary key: `permission_id` · Columns: 8

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `permission_id` | integer | NO | yes | nextval('permissions_permission_id_seq'::regclass) |
| 2 | `label` | varchar(100) | NO |  |  |
| 3 | `description` | text | NO |  |  |
| 4 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 5 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 6 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 7 | `module` | varchar(80) | YES |  |  |
| 8 | `code` | varchar(100) | YES |  |  |

## product_categories

Primary key: `category_id` · Columns: 6

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `category_id` | integer | NO | yes | nextval('product_categories_category_id_seq'::regclass) |
| 2 | `category_name` | varchar(50) | NO |  |  |
| 3 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 4 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 5 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 6 | `catalog_review_needed` | boolean | NO |  | false |

## products

Primary key: `id` · Columns: 15

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('products_product_id_seq'::regclass) |
| 2 | `name` | varchar(100) | NO |  |  |
| 3 | `category_id` | integer | NO |  |  |
| 4 | `unit_price` | numeric(10,2) | NO |  |  |
| 5 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 6 | `sku` | varchar(100) | YES |  |  |
| 7 | `description` | text | YES |  |  |
| 8 | `unit_type` | varchar(100) | YES |  | 'Unit'::character varying |
| 9 | `barcode` | varchar(50) | YES |  |  |
| 10 | `supplier_id` | integer | YES |  |  |
| 11 | `reorder_point` | integer | YES |  | 5 |
| 12 | `created_at` | timestamptz | YES |  | now() |
| 13 | `updated_at` | timestamptz | YES |  | now() |
| 14 | `image_url` | text | YES |  |  |
| 15 | `catalog_review_needed` | boolean | NO |  | false |

## purchase_request_items

Primary key: `item_id` · Columns: 5

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `item_id` | integer | NO | yes | nextval('purchase_request_items_item_id_seq'::regclass) |
| 2 | `request_id` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `quantity` | integer | NO |  |  |
| 5 | `notes` | text | YES |  |  |

## purchase_requests

Primary key: `request_id` · Columns: 12

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `request_id` | integer | NO | yes | nextval('purchase_requests_request_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `sales_agent_id` | integer | YES |  |  |
| 5 | `status` | varchar(30) | NO |  | 'Pending'::character varying |
| 6 | `notes` | text | YES |  |  |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 8 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 9 | `sales_invoices_id` | integer | YES |  |  |
| 10 | `agent_reply` | text | YES |  |  |
| 11 | `reviewed_by` | integer | YES |  |  |
| 12 | `reviewed_at` | timestamp | YES |  |  |

## restock_headers

Primary key: `restock_id` · Columns: 20

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `restock_id` | integer | NO | yes | nextval('restock_headers_restock_id_seq'::regclass) |
| 2 | `restock_ref` | varchar(100) | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `supplier_id` | integer | NO |  |  |
| 5 | `delivery_ref` | varchar(100) | NO |  |  |
| 6 | `received_date` | date | NO |  |  |
| 7 | `recorded_by` | integer | YES |  |  |
| 8 | `notes` | text | YES |  |  |
| 9 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 10 | `status` | varchar(30) | NO |  | 'Posted'::character varying |
| 11 | `submitted_by` | integer | YES |  |  |
| 12 | `submitted_at` | timestamp | YES |  |  |
| 13 | `approved_by` | integer | YES |  |  |
| 14 | `approved_at` | timestamp | YES |  |  |
| 15 | `decision_remarks` | text | YES |  |  |
| 16 | `posted_by` | integer | YES |  |  |
| 17 | `posted_at` | timestamp | YES |  |  |
| 18 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 19 | `completed_by` | integer | YES |  |  |
| 20 | `completed_at` | timestamp | YES |  |  |

## restock_lines

Primary key: `line_id` · Columns: 4

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `line_id` | integer | NO | yes | nextval('restock_lines_line_id_seq'::regclass) |
| 2 | `restock_id` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `quantity` | integer | NO |  |  |

## role_permissions

Primary key: `role_id`, `permission_id` · Columns: 5

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `role_id` | integer | NO | yes |  |
| 2 | `permission_id` | integer | NO | yes |  |
| 3 | `granted` | boolean | NO |  | true |
| 4 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 5 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## roles

Primary key: `role_id` · Columns: 6

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `role_id` | integer | NO | yes | nextval('roles_role_id_seq'::regclass) |
| 2 | `role_name` | varchar(50) | NO |  |  |
| 3 | `slug` | varchar(50) | NO |  |  |
| 4 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 5 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 6 | `status` | varchar(20) | NO |  | 'Active'::character varying |

## sales_area_assignment_products

Primary key: `assignment_id`, `product_id` · Columns: 2

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `assignment_id` | integer | NO | yes |  |
| 2 | `product_id` | integer | NO | yes |  |

## sales_area_assignments

Primary key: `assignment_id` · Columns: 19

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `assignment_id` | integer | NO | yes | nextval('sales_area_assignments_assignment_id_seq'::regclass) |
| 2 | `branch_id` | integer | NO |  |  |
| 3 | `sales_agent_id` | integer | NO |  |  |
| 4 | `assigned_by` | integer | YES |  |  |
| 5 | `territory_id` | integer | YES |  |  |
| 6 | `area_name` | varchar(150) | NO |  |  |
| 7 | `coverage_notes` | text | YES |  |  |
| 8 | `work_date` | date | NO |  |  |
| 9 | `status` | varchar(20) | NO |  | 'Assigned'::character varying |
| 10 | `latitude` | numeric(10,7) | YES |  |  |
| 11 | `longitude` | numeric(10,7) | YES |  |  |
| 12 | `radius_meters` | integer | NO |  | 800 |
| 13 | `started_at` | timestamp | YES |  |  |
| 14 | `completed_at` | timestamp | YES |  |  |
| 15 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 16 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 17 | `end_date` | date | NO |  | CURRENT_DATE |
| 18 | `closure_notes` | text | YES |  |  |
| 19 | `closeout_report_id` | integer | YES |  |  |

## sales_invoice_adjustments

Primary key: `adjustment_id` · Columns: 10

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `adjustment_id` | integer | NO | yes | nextval('sales_invoice_adjustments_adjustment_id_seq'::regclass) |
| 2 | `invoice_id` | integer | NO |  |  |
| 3 | `adjustment_type` | varchar(40) | NO |  |  |
| 4 | `original_total_amount` | numeric(12,2) | NO |  |  |
| 5 | `discount_rate` | numeric(6,5) | NO |  |  |
| 6 | `discount_amount` | numeric(12,2) | NO |  |  |
| 7 | `resulting_obligation` | numeric(12,2) | NO |  |  |
| 8 | `reason` | text | NO |  |  |
| 9 | `authorized_by` | integer | YES |  |  |
| 10 | `applied_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## sales_invoice_installments

Primary key: `installment_id` · Columns: 8

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `installment_id` | integer | NO | yes | nextval('sales_invoice_installments_installment_id_seq'::regclass) |
| 2 | `invoice_id` | integer | NO |  |  |
| 3 | `installment_number` | integer | NO |  |  |
| 4 | `due_date` | date | NO |  |  |
| 5 | `scheduled_amount` | numeric(12,2) | NO |  |  |
| 6 | `paid_amount` | numeric(12,2) | NO |  | 0 |
| 7 | `status` | varchar(20) | NO |  | 'Open'::character varying |
| 8 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## sales_invoice_items

Primary key: `sales_invoices_items_id` · Columns: 7

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `sales_invoices_items_id` | integer | NO | yes | nextval('sales_invoice_items_sales_invoices_items_id_seq'::regclass) |
| 2 | `invoices_id` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `quantity` | integer | NO |  |  |
| 5 | `unit_price` | numeric(12,2) | NO |  |  |
| 6 | `line_total` | numeric(12,2) | NO |  |  |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## sales_invoices

Primary key: `sales_invoices_id` · Columns: 37

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `sales_invoices_id` | integer | NO | yes | nextval('sales_invoices_sales_invoices_id_seq'::regclass) |
| 2 | `invoice_number` | varchar(30) | NO |  |  |
| 3 | `customer_id` | integer | YES |  |  |
| 4 | `sales_agent_id` | integer | YES |  |  |
| 5 | `branch_id` | integer | NO |  |  |
| 6 | `total_amount` | numeric(12,2) | NO |  |  |
| 7 | `payment_method_id` | integer | NO |  |  |
| 8 | `status` | varchar(30) | NO |  | 'Draft'::character varying |
| 9 | `invoices_date` | date | NO |  |  |
| 10 | `due_date` | date | YES |  |  |
| 11 | `notes` | text | YES |  |  |
| 12 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 13 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 14 | `pay_type` | varchar(20) | NO |  | 'full'::character varying |
| 15 | `down_payment` | numeric(12,2) | NO |  | 0 |
| 16 | `term_months` | integer | YES |  |  |
| 17 | `monthly_amount` | numeric(12,2) | YES |  |  |
| 18 | `first_due_date` | date | YES |  |  |
| 19 | `payment_arrangement` | varchar(20) | YES |  |  |
| 20 | `original_total_amount` | numeric(12,2) | YES |  |  |
| 21 | `discount_rate` | numeric(6,5) | NO |  | 0 |
| 22 | `discount_amount` | numeric(12,2) | NO |  | 0 |
| 23 | `final_obligation` | numeric(12,2) | YES |  |  |
| 24 | `pricing_policy_version` | varchar(50) | YES |  |  |
| 25 | `purchase_bracket` | varchar(30) | YES |  |  |
| 26 | `original_maturity_date` | date | YES |  |  |
| 27 | `spot_cash_settlement` | varchar(30) | YES |  |  |
| 28 | `spot_cash_pickup_visit_id` | integer | YES |  |  |
| 29 | `reviewed_by` | integer | YES |  |  |
| 30 | `reviewed_at` | timestamp | YES |  |  |
| 31 | `review_note` | text | YES |  |  |
| 32 | `spot_cash_missed_kind` | varchar(40) | YES |  |  |
| 33 | `spot_cash_missed_at` | timestamptz | YES |  |  |
| 34 | `delay_fault` | varchar(20) | YES |  |  |
| 35 | `goods_released_at` | timestamptz | YES |  |  |
| 36 | `spot_cash_bm_due_date` | date | YES |  |  |
| 37 | `spot_cash_escalated_at` | timestamptz | YES |  |  |

## saw_results

Primary key: `result_id` · Columns: 17

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `result_id` | integer | NO | yes | nextval('saw_results_result_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `score` | numeric(8,4) | NO |  |  |
| 4 | `ranking` | integer | NO |  |  |
| 5 | `generated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 6 | `outstanding_balance` | numeric(14,2) | YES |  |  |
| 7 | `days_overdue` | integer | YES |  |  |
| 8 | `distance_km` | numeric(12,3) | YES |  |  |
| 9 | `balance_norm` | numeric(8,4) | YES |  |  |
| 10 | `days_norm` | numeric(8,4) | YES |  |  |
| 11 | `distance_norm` | numeric(8,4) | YES |  |  |
| 12 | `cohort_max_balance` | numeric(14,2) | YES |  |  |
| 13 | `cohort_max_days` | integer | YES |  |  |
| 14 | `cohort_min_distance` | numeric(12,3) | YES |  |  |
| 15 | `weight_balance` | numeric(4,2) | YES |  |  |
| 16 | `weight_days` | numeric(4,2) | YES |  |  |
| 17 | `weight_distance` | numeric(4,2) | YES |  |  |

## schema_migrations

Primary key: `migration` · Columns: 2

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `migration` | varchar(255) | NO | yes |  |
| 2 | `applied_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## security_events

Primary key: `event_id` · Columns: 17

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `event_id` | integer | NO | yes | nextval('security_events_event_id_seq'::regclass) |
| 2 | `event_key` | varchar(240) | NO |  |  |
| 3 | `threat_type` | varchar(80) | NO |  |  |
| 4 | `severity` | varchar(20) | NO |  |  |
| 5 | `title` | varchar(200) | NO |  |  |
| 6 | `description` | text | NO |  |  |
| 7 | `detection_method` | varchar(120) | NO |  |  |
| 8 | `evidence` | jsonb | NO |  | '{}'::jsonb |
| 9 | `source_ip` | varchar(45) | YES |  |  |
| 10 | `user_id` | integer | YES |  |  |
| 11 | `user_name` | varchar(150) | YES |  |  |
| 12 | `affected_resource` | varchar(400) | YES |  |  |
| 13 | `status` | varchar(30) | NO |  | 'Open'::character varying |
| 14 | `auto_action` | varchar(120) | YES |  |  |
| 15 | `notified_at` | timestamp | YES |  |  |
| 16 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 17 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## security_monitor_health

Primary key: `component` · Columns: 6

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `component` | varchar(80) | NO | yes |  |
| 2 | `status` | varchar(30) | NO |  | 'Unavailable'::character varying |
| 3 | `last_run_at` | timestamp | YES |  |  |
| 4 | `last_success_at` | timestamp | YES |  |  |
| 5 | `detail` | text | YES |  |  |
| 6 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## special_collection_requests

Primary key: `request_id` · Columns: 11

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `request_id` | integer | NO | yes | nextval('special_collection_requests_request_id_seq'::regclass) |
| 2 | `customer_id` | integer | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `request_type` | varchar(100) | NO |  |  |
| 5 | `amount` | numeric(12,2) | NO |  | 0 |
| 6 | `notes` | text | YES |  |  |
| 7 | `requested_by` | integer | NO |  |  |
| 8 | `approved_by` | integer | YES |  |  |
| 9 | `status` | varchar(30) | NO |  | 'Pending'::character varying |
| 10 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 11 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## spot_cash_pickup_notes

Primary key: `note_id` · Columns: 8

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `note_id` | integer | NO | yes | nextval('spot_cash_pickup_notes_note_id_seq'::regclass) |
| 2 | `sales_invoices_id` | integer | NO |  |  |
| 3 | `action` | varchar(40) | NO |  |  |
| 4 | `late_reason` | varchar(40) | YES |  |  |
| 5 | `note` | text | NO |  |  |
| 6 | `meta_json` | jsonb | YES |  |  |
| 7 | `created_by` | integer | YES |  |  |
| 8 | `created_at` | timestamptz | NO |  | CURRENT_TIMESTAMP |

## stock_count_headers

Primary key: `count_id` · Columns: 11

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `count_id` | integer | NO | yes | nextval('stock_count_headers_count_id_seq'::regclass) |
| 2 | `count_ref` | varchar(100) | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `counted_by` | integer | YES |  |  |
| 5 | `notes` | text | YES |  |  |
| 6 | `status` | varchar(30) | NO |  | 'Completed'::character varying |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 8 | `approved_by` | integer | YES |  |  |
| 9 | `approved_at` | timestamp | YES |  |  |
| 10 | `decision_remarks` | text | YES |  |  |
| 11 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## stock_count_lines

Primary key: `line_id` · Columns: 7

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `line_id` | integer | NO | yes | nextval('stock_count_lines_line_id_seq'::regclass) |
| 2 | `count_id` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `system_quantity` | integer | NO |  |  |
| 5 | `physical_quantity` | integer | NO |  |  |
| 6 | `variance` | integer | NO |  |  |
| 7 | `notes` | text | YES |  |  |

## stock_movements

Primary key: `id` · Columns: 9

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('stock_movements_stock_movements_id_seq'::regclass) |
| 2 | `performed_by` | integer | NO |  |  |
| 3 | `product_id` | integer | NO |  |  |
| 4 | `branch_id` | integer | YES |  |  |
| 5 | `quantity` | integer | NO |  |  |
| 6 | `type` | varchar(100) | NO |  |  |
| 7 | `movement_ref` | varchar(100) | NO |  |  |
| 8 | `movement_date` | date | NO |  |  |
| 9 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## suppliers

Primary key: `suppliers_id` · Columns: 9

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `suppliers_id` | integer | NO | yes | nextval('suppliers_suppliers_id_seq'::regclass) |
| 2 | `supplier_name` | varchar(150) | NO |  |  |
| 3 | `contact` | varchar(120) | NO |  |  |
| 4 | `email` | varchar(120) | NO |  |  |
| 5 | `address` | text | NO |  |  |
| 6 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 8 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 9 | `catalog_review_needed` | boolean | NO |  | false |

## system_backups

Primary key: `backup_id` · Columns: 7

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `backup_id` | integer | NO | yes | nextval('system_backups_backup_id_seq'::regclass) |
| 2 | `backup_type` | varchar(30) | NO |  | 'Manual'::character varying |
| 3 | `status` | varchar(30) | NO |  | 'Completed'::character varying |
| 4 | `size_bytes` | integer | YES |  |  |
| 5 | `created_by` | integer | YES |  |  |
| 6 | `file_name` | varchar(200) | NO |  |  |
| 7 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## system_settings

Primary key: `setting_key` · Columns: 3

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `setting_key` | varchar(100) | NO | yes |  |
| 2 | `setting_value` | text | YES |  |  |
| 3 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## territories

Primary key: `territory_id` · Columns: 14

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `territory_id` | integer | NO | yes | nextval('territories_territory_id_seq'::regclass) |
| 2 | `territory_name` | varchar(100) | NO |  |  |
| 3 | `branch_id` | integer | NO |  |  |
| 4 | `coverage_area` | text | YES |  |  |
| 5 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 6 | `latitude` | numeric(10,7) | YES |  |  |
| 7 | `longitude` | numeric(10,7) | YES |  |  |
| 8 | `radius_meters` | integer | NO |  | 800 |
| 9 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 10 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 11 | `barangay_code` | varchar(20) | YES |  |  |
| 12 | `barangay_name` | varchar(120) | YES |  |  |
| 13 | `municipality_name` | varchar(120) | YES |  |  |
| 14 | `province_name` | varchar(120) | YES |  |  |

## territory_assignments

Primary key: `assignment_id` · Columns: 5

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `assignment_id` | integer | NO | yes | nextval('territory_assignments_assignment_id_seq'::regclass) |
| 2 | `territory_id` | integer | NO |  |  |
| 3 | `user_id` | integer | NO |  |  |
| 4 | `role_id` | integer | YES |  |  |
| 5 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## user_permissions

Primary key: `user_id`, `permission_id` · Columns: 5

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `user_id` | integer | NO | yes |  |
| 2 | `permission_id` | integer | NO | yes |  |
| 3 | `granted` | boolean | NO |  | true |
| 4 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 5 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |

## users

Primary key: `id` · Columns: 26

| # | Column | Type | Nullable | PK | Default |
| ---: | --- | --- | --- | --- | --- |
| 1 | `id` | integer | NO | yes | nextval('users_user_id_seq'::regclass) |
| 2 | `branch_id` | integer | YES |  |  |
| 3 | `first_name` | varchar(50) | NO |  |  |
| 4 | `last_name` | varchar(50) | NO |  |  |
| 5 | `role_id` | integer | NO |  |  |
| 6 | `email` | varchar(150) | NO |  |  |
| 7 | `password_hash` | varchar(255) | NO |  |  |
| 8 | `status` | varchar(20) | NO |  | 'Active'::character varying |
| 9 | `created_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 10 | `updated_at` | timestamp | NO |  | CURRENT_TIMESTAMP |
| 11 | `username` | varchar(100) | YES |  |  |
| 12 | `address` | text | YES |  |  |
| 13 | `employee_id` | varchar(100) | YES |  |  |
| 14 | `last_login` | timestamptz | YES |  |  |
| 15 | `middle_name` | varchar(50) | YES |  | NULL::character varying |
| 16 | `phone` | varchar(30) | YES |  |  |
| 17 | `avatar_file` | varchar(80) | YES |  |  |
| 18 | `failed_login_count` | integer | NO |  | 0 |
| 19 | `login_locked_until` | timestamp | YES |  |  |
| 20 | `preferences` | jsonb | YES |  |  |
| 21 | `must_change_password` | boolean | NO |  | false |
| 22 | `session_revoked_at` | timestamptz | YES |  |  |
| 23 | `status_changed_at` | timestamptz | YES |  |  |
| 24 | `status_changed_by` | integer | YES |  |  |
| 25 | `status_reason` | text | YES |  |  |
| 26 | `full_name` | varchar(120) | YES |  | generated |

