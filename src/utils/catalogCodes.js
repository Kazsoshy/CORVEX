/** Display codes for catalog entities (no DB column required). */
export function formatSupplierCode(id) {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return `SUP-${String(Math.trunc(n)).padStart(3, '0')}`;
}

export function formatCategoryCode(id) {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return `CAT-${String(Math.trunc(n)).padStart(3, '0')}`;
}

export function cleanBranchAddress(branch) {
  const street = String(branch?.address_street || '').trim();
  const city = String(branch?.address_city || '').trim();
  const structured = [street, city].filter(Boolean).join(', ');
  if (structured) return structured;

  // Prefer explicit street/city over legacy free-text that may include barangay lists.
  const address = String(branch?.address || '').trim();
  if (address) {
    const firstLine = address.split(/[;\n|]/)[0].trim();
    // Drop trailing coverage notes that look like long barangay concatenations.
    if (firstLine.length > 80 && /,/.test(firstLine)) {
      const parts = firstLine.split(',').map((part) => part.trim()).filter(Boolean);
      if (parts.length >= 2) return `${parts[0]}, ${parts[parts.length - 1]}`;
    }
    return firstLine || address;
  }

  const region = String(branch?.region || '').trim();
  if (region) return region;
  return 'Address pending';
}

/** Product-level urgency from total stock vs reorder / alert rows. */
export function productStockUrgency(row) {
  const total = Number(row?.central_quantity ?? row?.branch_total ?? row?.total_quantity ?? 0) || 0;
  if (total <= 0) return { key: 'out', label: 'Out of Stock', rank: 0 };
  const alertRows = Number(row?.alert_rows || 0);
  const reorder = Number(row?.reorder_point ?? row?.reorder_level ?? 0);
  if (alertRows > 0 || (reorder > 0 && total <= reorder)) {
    return { key: 'low', label: 'Low Stock', rank: 1 };
  }
  return { key: 'ok', label: 'In Stock', rank: 2 };
}
