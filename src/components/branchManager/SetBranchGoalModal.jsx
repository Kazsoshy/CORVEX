import { useEffect, useMemo, useState } from 'react';
import {
  getStaffPerformanceTargets,
  saveStaffPerformanceTargets,
} from '../../api/branchManagerService.js';
import { formatCurrency } from '../../utils/formatters.js';
import { ConfirmModal } from '../shared/ConfirmModal.jsx';

function emptyTargetForm() {
  return {
    week: { cashCollected: '', salesRevenue: '' },
    month: { cashCollected: '', salesRevenue: '' },
  };
}

/** Strip to digits + optional decimal; keep at most 2 fractional digits. */
export function parseGoalAmountInput(raw) {
  const cleaned = String(raw ?? '').replace(/[^\d.]/g, '');
  if (!cleaned) return { display: '', numeric: null };
  const parts = cleaned.split('.');
  const whole = (parts[0] || '').replace(/^0+(?=\d)/, '') || (parts.length > 1 ? '0' : '');
  const frac = parts.length > 1 ? parts.slice(1).join('').slice(0, 2) : null;
  const numericStr = frac != null ? `${whole || '0'}.${frac}` : whole;
  const numeric = numericStr === '' || numericStr === '.' ? null : Number(numericStr);
  const wholeFormatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const display = frac != null ? `${wholeFormatted}.${frac}` : wholeFormatted;
  return {
    display,
    numeric: Number.isFinite(numeric) ? numeric : null,
  };
}

export function formatGoalAmountForInput(value) {
  if (value == null || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const fixed = Math.round(n * 100) / 100;
  const [whole, frac] = String(fixed).split('.');
  const wholeFormatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac != null ? `${wholeFormatted}.${frac}` : wholeFormatted;
}

function targetsToForm(targets) {
  const base = emptyTargetForm();
  for (const periodKey of ['week', 'month']) {
    const block = targets?.[periodKey] || {};
    for (const key of Object.keys(base[periodKey])) {
      const v = block[key];
      base[periodKey][key] = v == null || v === '' ? '' : formatGoalAmountForInput(v);
    }
  }
  return base;
}

function formToTargetsPayload(form) {
  const out = {};
  for (const periodKey of ['week', 'month']) {
    out[periodKey] = {};
    for (const [key, raw] of Object.entries(form[periodKey] || {})) {
      if (raw === '' || raw == null) {
        out[periodKey][key] = null;
        continue;
      }
      const parsed = parseGoalAmountInput(raw);
      out[periodKey][key] = parsed.numeric;
    }
  }
  return out;
}

function validateStaffTargetForm(form, periodKey) {
  const block = form?.[periodKey] || {};
  for (const key of ['cashCollected', 'salesRevenue']) {
    const raw = block[key];
    if (raw === '' || raw == null) continue;
    const parsed = parseGoalAmountInput(raw);
    if (parsed.numeric == null || parsed.numeric < 0) {
      return 'Goals must be blank or a number zero or greater.';
    }
  }
  return null;
}

function suggestWeekFromMonth(monthDisplay) {
  const parsed = parseGoalAmountInput(monthDisplay);
  if (parsed.numeric == null || parsed.numeric <= 0) return null;
  return Math.round((parsed.numeric / 4) * 100) / 100;
}

function GoalAmountField({
  label,
  value,
  disabled,
  onChange,
  suggestionHint,
  onApplySuggestion,
}) {
  const parsed = parseGoalAmountInput(value);
  return (
    <label className="form-group">
      <span className="muted">{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span aria-hidden="true">₱</span>
        <input
          className="filter-select"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(parseGoalAmountInput(e.target.value).display)}
        />
      </div>
      <span className="muted" style={{ fontSize: '0.78rem', marginTop: 4, display: 'block' }}>
        {parsed.numeric != null
          ? `Preview: ${formatCurrency(parsed.numeric)}`
          : 'Leave blank to hide this goal'}
      </span>
      {suggestionHint ? (
        <button
          type="button"
          className="button ghost"
          disabled={disabled}
          style={{ padding: 0, height: 'auto', fontSize: '0.78rem', marginTop: 4, textDecoration: 'underline' }}
          onClick={onApplySuggestion}
        >
          {suggestionHint}
        </button>
      ) : null}
    </label>
  );
}

/**
 * Shared BM "Set branch goal" modal — same staff_performance_targets store
 * used by Dashboard, Reports, and Staff Performance.
 */
export function SetBranchGoalModal({
  open,
  onClose,
  onSaved,
  showToast,
  initialPeriod = 'week',
}) {
  const [period, setPeriod] = useState(initialPeriod === 'month' ? 'month' : 'week');
  const [form, setForm] = useState(emptyTargetForm);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setPeriod(initialPeriod === 'month' ? 'month' : 'week');
    setLoadError(null);
    (async () => {
      const res = await getStaffPerformanceTargets();
      if (cancelled) return;
      if (res.success && res.data?.targets) {
        setForm(targetsToForm(res.data.targets));
      } else {
        setLoadError(res.message || 'Failed to load branch goals.');
      }
    })();
    return () => { cancelled = true; };
  }, [open, initialPeriod]);

  const block = form[period] || { cashCollected: '', salesRevenue: '' };

  const weekCashSuggestion = useMemo(
    () => suggestWeekFromMonth(form.month?.cashCollected),
    [form.month?.cashCollected],
  );
  const weekSalesSuggestion = useMemo(
    () => suggestWeekFromMonth(form.month?.salesRevenue),
    [form.month?.salesRevenue],
  );

  const setField = (periodKey, field, value) => {
    setForm((prev) => ({
      ...prev,
      [periodKey]: { ...prev[periodKey], [field]: value },
    }));
  };

  const save = async () => {
    const validationError = validateStaffTargetForm(form, period);
    if (validationError) {
      showToast?.(validationError, 'error');
      return;
    }
    // Also validate the other period so we don't wipe bad pasted values.
    const other = period === 'week' ? 'month' : 'week';
    const otherErr = validateStaffTargetForm(form, other);
    if (otherErr) {
      showToast?.(otherErr, 'error');
      return;
    }
    setBusy(true);
    const res = await saveStaffPerformanceTargets(formToTargetsPayload(form));
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message || 'Failed to save branch goals.', 'error');
      return;
    }
    showToast?.(res.message || 'Branch goals saved.', 'success');
    onSaved?.(res.data?.targets || null);
    onClose?.();
  };

  return (
    <ConfirmModal
      open={open}
      title="Set branch goal"
      description="Optional branch totals for week or month. Leave blank to hide. Never applied per person. Stored once for Dashboard, Reports, and Staff Performance."
      confirmLabel="Save branch goal"
      cancelLabel="Cancel"
      busy={busy}
      busyLabel="Saving…"
      onCancel={() => { if (!busy) onClose?.(); }}
      onConfirm={save}
    >
      {loadError ? (
        <p className="muted" style={{ marginTop: 8 }}>{loadError}</p>
      ) : null}
      <div className="segmented-control" style={{ marginTop: 8, marginBottom: 12 }}>
        {[
          { key: 'week', label: 'This Week' },
          { key: 'month', label: 'This Month' },
        ].map((p) => (
          <button
            key={p.key}
            className={period === p.key ? 'segment active' : 'segment'}
            type="button"
            disabled={busy}
            onClick={() => setPeriod(p.key)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="form-grid" style={{ display: 'grid', gap: 10, gridTemplateColumns: '1fr' }}>
        <GoalAmountField
          label="Branch cash collected goal (₱)"
          value={block.cashCollected}
          disabled={busy}
          onChange={(v) => setField(period, 'cashCollected', v)}
          suggestionHint={
            period === 'week' && !block.cashCollected && weekCashSuggestion != null
              ? `Suggest from monthly ÷ 4 → ${formatCurrency(weekCashSuggestion)}`
              : null
          }
          onApplySuggestion={() => {
            if (weekCashSuggestion != null) {
              setField('week', 'cashCollected', formatGoalAmountForInput(weekCashSuggestion));
            }
          }}
        />
        <GoalAmountField
          label="Branch sales revenue goal (₱)"
          value={block.salesRevenue}
          disabled={busy}
          onChange={(v) => setField(period, 'salesRevenue', v)}
          suggestionHint={
            period === 'week' && !block.salesRevenue && weekSalesSuggestion != null
              ? `Suggest from monthly ÷ 4 → ${formatCurrency(weekSalesSuggestion)}`
              : null
          }
          onApplySuggestion={() => {
            if (weekSalesSuggestion != null) {
              setField('week', 'salesRevenue', formatGoalAmountForInput(weekSalesSuggestion));
            }
          }}
        />
      </div>
    </ConfirmModal>
  );
}
