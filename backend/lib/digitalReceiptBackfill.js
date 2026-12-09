/**
 * Payments always get a receipt_number. Digital receipt rows should exist for the
 * Receipts ledger tab. Seeds and older paths sometimes skipped that insert.
 */
export async function backfillMissingDigitalReceipts(client) {
  const result = await client.query(`
    INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
    SELECT
      cp.collectionpayment_id,
      cp.receipt_number,
      (cp.payment_date::date + COALESCE(cp.payment_time, TIME '00:00:00'))::timestamp,
      cp.collector_id
    FROM collection_payment cp
    LEFT JOIN digital_receipts dr ON dr.collection_id = cp.collectionpayment_id
    WHERE dr.receipts_id IS NULL
      AND cp.receipt_number IS NOT NULL
      AND BTRIM(cp.receipt_number) <> ''
      AND cp.collector_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM digital_receipts existing
        WHERE existing.receipt_number = cp.receipt_number
      )
  `);
  return result.rowCount || 0;
}
