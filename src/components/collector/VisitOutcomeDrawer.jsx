import { useEffect, useState } from 'react';
import {
  fetchFieldActivityReports,
  submitFieldActivityReport,
  submitFieldVisitOutcome,
} from '../../api/collectorService';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  customerDaysOverdue,
  customerDeadlineDate,
  overdueTone,
} from '../../utils/customerDetailModel.js';
import { completedStopOutcomeChip, displayVisitReasonChips, publishedAsLabel } from '../../utils/visitStopChips.js';
import { extractBmDecisionNote } from '../../utils/fieldActivityReports.js';

/** Temporary until branch setting ptp_max_days_ahead (Step 3). */
const PTP_MAX_DAYS_AHEAD = 7;

const INSTALLMENT_CARDS = [
  { id: 'promise_to_pay', label: 'Promise to Pay' },
  { id: 'not_available', label: 'Customer Not Available' },
  { id: 'refused', label: 'Refused' },
];

const SPOT_CASH_CARDS = [
  { id: 'not_available', label: 'Customer Not Available' },
  { id: 'refused', label: 'Refused / Will not pay' },
];

const REFUSAL_REASONS = [
  { id: 'cannot_pay', label: 'Cannot pay' },
  { id: 'disputes_amount', label: 'Disputes amount' },
  { id: 'denies_debt', label: 'Denies debt' },
  { id: 'hostile', label: 'Hostile' },
  { id: 'other', label: 'Other' },
];

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

function addDays(iso, days) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12));
  return dt.toISOString().slice(0, 10);
}

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function readPhotoFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      resolve('');
      return;
    }
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please choose an image.'));
      return;
    }
    if (file.size > 700_000) {
      reject(new Error('Image must be 700 KB or smaller.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read that photo.'));
    reader.readAsDataURL(file);
  });
}

function isSpotCashStop(stop) {
  if (stop?.isSpotCash || stop?.salesInvoiceId) return true;
  const reasons = Array.isArray(stop?.visitReasons) ? stop.visitReasons : [];
  if (reasons.includes('Spot Cash')) return true;
  const payType = String(stop?.payType || '').toLowerCase();
  return payType === 'full' && reasons.includes('Spot Cash');
}

export function VisitOutcomeDrawer({
  stop,
  onClose,
  onSaved,
  showToast,
  initialCard = '',
  lockOutcome = '',
}) {
  const spotCash = isSpotCashStop(stop);
  const isInstallmentPay = ['installment', 'monthly'].includes(String(stop?.payType || '').toLowerCase());
  const stopAlreadyClosed = String(stop?.status || stop?.visitStatus || '') === 'Completed';
  const closedOutcome = String(stop?.visitOutcome || stop?.visit_outcome || '').trim() || 'Completed';
  const availableCards = spotCash
    ? SPOT_CASH_CARDS
    : (isInstallmentPay
      ? INSTALLMENT_CARDS
      : INSTALLMENT_CARDS.filter((item) => item.id !== 'promise_to_pay'));
  const cards = lockOutcome
    ? availableCards.filter((item) => item.id === lockOutcome)
    : availableCards;
  const [card, setCard] = useState(lockOutcome || initialCard || '');
  const [promiseDate, setPromiseDate] = useState('');
  const [refusalReason, setRefusalReason] = useState('');
  const [remarks, setRemarks] = useState('');
  const [photo, setPhoto] = useState('');
  const [photoName, setPhotoName] = useState('');
  const [counts, setCounts] = useState({ notAvailable: 0, promises: 0 });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const today = manilaToday();
  const maxPromise = addDays(today, PTP_MAX_DAYS_AHEAD);
  const outstanding = money(stop?.outstandingBalance ?? stop?.amountDueNow ?? 0);
  const monthlyAmount = isInstallmentPay
    ? money(stop?.monthlyAmount ?? stop?.amountDueNow ?? 0)
    : 0;
  /** PTP amount = monthly installment only (never treat overdue full-balance as “monthly”). */
  const promisedAmount = monthlyAmount > 0 ? monthlyAmount : 0;
  const deadline = customerDeadlineDate(stop)
    || stop?.dueDate
    || stop?.due_date
    || stop?.earliestDueDate
    || null;
  const daysOverdue = customerDaysOverdue({
    ...stop,
    earliestDueDate: deadline,
    daysOverdue: stop?.daysOverdue,
    paymentStanding: stop?.delinquencyStatus
      || stop?.paymentStanding
      || (Number(stop?.daysOverdue) > 0 ? 'Overdue' : 'Has Balance'),
    outstandingBalance: outstanding,
  });
  const tone = overdueTone(daysOverdue);
  const pendingReasonChips = !stopAlreadyClosed
    ? displayVisitReasonChips({
      status: 'Pending',
      visitReasons: stop?.visitReasons,
      visit_reasons: stop?.visit_reasons,
    })
    : [];
  const bmNote = extractBmDecisionNote(
    stop?.followupRemark || stop?.followup_remark || stop?.visitRemarks || ''
  );

  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && !saving) onClose?.();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  useEffect(() => {
    let cancelled = false;
    async function loadCounts() {
      const res = await fetchFieldActivityReports();
      if (cancelled || !res.success) return;
      const rows = res.data || [];
      const customerId = String(stop?.id || '');
      setCounts({
        notAvailable: rows.filter((row) => (
          String(row.customer_id) === customerId && row.activity_type === 'Customer Not Available'
        )).length,
        promises: rows.filter((row) => (
          String(row.customer_id) === customerId && row.activity_type === 'Promise to Pay'
        )).length,
      });
    }
    loadCounts();
    return () => { cancelled = true; };
  }, [stop?.id]);

  async function onPhoto(file) {
    setError('');
    try {
      const data = await readPhotoFile(file);
      setPhoto(data);
      setPhotoName(file?.name || 'Photo');
    } catch (err) {
      setPhoto('');
      setPhotoName('');
      setError(err.message || 'Could not use that photo.');
    }
  }

  function validate() {
    if (!card) return 'Choose what happened on this stop.';
    if (!String(remarks || '').trim()) return 'Remarks are required.';
    if (card === 'promise_to_pay') {
      if (!isInstallmentPay) return 'Promise to Pay is for installment stops only.';
      if (!promiseDate) return 'Enter the promise date.';
      if (promiseDate < today) return 'Promise date cannot be in the past.';
      if (promiseDate > maxPromise) return `Promise date must be within ${PTP_MAX_DAYS_AHEAD} days.`;
      if (promisedAmount <= 0) return 'Monthly installment amount is missing for this stop.';
    }
    if (card === 'not_available' && !photo) return 'A storefront photo is required.';
    if (card === 'refused') {
      if (!refusalReason) return 'Choose a refusal reason.';
      if (!photo) return 'A photo is required when the customer refused.';
    }
    return '';
  }

  async function submit() {
    if (saving) return;
    if (stopAlreadyClosed) {
      setError(`Stop closed · ${closedOutcome}. No Payment is not available.`);
      return;
    }
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    if (!stop?.visitId) {
      setError('This stop has no published visit to close.');
      return;
    }

    const activity = card === 'promise_to_pay'
      ? 'Promise to Pay'
      : card === 'not_available'
        ? 'Customer Not Available'
        : 'Customer Refused';
    const visitOutcome = card === 'promise_to_pay'
      ? 'Promise to Pay'
      : card === 'not_available'
        ? 'Customer Unavailable'
        : 'No Payment';
    const reasonLabel = REFUSAL_REASONS.find((row) => row.id === refusalReason)?.label || refusalReason;
    const remarksText = [
      spotCash ? 'Spot Cash pickup — unpaid close cancels the sale.' : null,
      card === 'promise_to_pay' ? `Promised pay date: ${promiseDate}` : null,
      card === 'promise_to_pay' ? `Promised amount (monthly): ${promisedAmount.toFixed(2)}` : null,
      card === 'refused' ? `Refusal reason: ${reasonLabel}` : null,
      String(remarks).trim(),
    ].filter(Boolean).join('\n');

    setSaving(true);
    setError('');
    const reportPayload = {
      visit_id: Number(stop.visitId),
      activity_type: activity,
      severity: card === 'refused' ? 'Medium' : undefined,
      remarks: remarksText,
      promise_date: card === 'promise_to_pay' ? promiseDate : undefined,
      promised_amount: card === 'promise_to_pay' ? promisedAmount : undefined,
      refusal_reason_id: card === 'refused' ? refusalReason : undefined,
    };
    // Promise to Pay: photo is optional — omit empty string so API does not reject it.
    if (photo) reportPayload.photo = photo;
    const reportRes = await submitFieldActivityReport(reportPayload);
    if (!reportRes.success) {
      setSaving(false);
      setError(reportRes.message || 'Could not save the visit outcome.');
      showToast?.(reportRes.message || 'Could not save the visit outcome.', 'error');
      return;
    }

    const outcomeRes = await submitFieldVisitOutcome({
      visit_id: Number(stop.visitId),
      customer_id: Number(stop.id),
      outcome: visitOutcome,
      remarks: remarksText,
    });
    setSaving(false);
    if (!outcomeRes.success) {
      const message = outcomeRes.message || 'Report saved, but the stop did not close.';
      setError(message);
      showToast?.(message, 'error');
      return;
    }

    const cancelledNo = outcomeRes.data?.cancelled_sale?.invoice_number;
    const followToast = reportRes.data?.follow_up_toast
      || (String(reportRes.message || '').includes('Next visit:')
        || String(reportRes.message || '').includes('Sent to Branch Manager')
        ? reportRes.message
        : null);
    showToast?.(
      cancelledNo
        ? `Spot Cash sale ${cancelledNo} cancelled — not collected in full today.`
        : (followToast || outcomeRes.message || 'Visit outcome recorded. Stop closed.'),
      'success'
    );
    onSaved?.({
      reportId: reportRes.data?.report_id ?? null,
      visitId: Number(stop.visitId),
      customerId: Number(stop.id),
    });
  }

  return (
    <div className="visit-outcome-drawer" role="presentation" onClick={saving ? undefined : onClose}>
      <div
        className="visit-outcome-drawer__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="visit-outcome-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2" style={{ marginBottom: 12 }}>
          <div>
            <h3 id="visit-outcome-title" style={{ margin: 0 }}>
              {lockOutcome === 'not_available'
                ? 'Customer Not Available'
                : (spotCash ? 'Spot Cash not collected' : 'No Payment')}
            </h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              {lockOutcome === 'not_available'
                ? 'Attach a storefront photo showing the customer was not present during collection. This closes the stop and records the delay.'
                : (spotCash
                  ? 'Spot Cash must be collected in full today. Recording no payment cancels this sale (stock returns).'
                  : 'Record what happened. This closes the stop, shows on Visit Outcomes, and does not post money or wait for Branch Manager approval.')}
            </p>
          </div>
          <button className="button ghost" type="button" style={{ minHeight: 44 }} disabled={saving} onClick={onClose}>
            Close
          </button>
        </div>

        {stopAlreadyClosed ? (
          <div role="status" style={{ padding: '12px 14px', borderRadius: 8, border: '1px solid var(--success)', background: 'var(--green-soft)' }}>
            <strong>
              Stop closed ·
              {' '}
              {completedStopOutcomeChip({
                status: 'Completed',
                visitOutcome: closedOutcome,
                earlySettlement: Boolean(stop?.earlySettlement || stop?.early_settlement),
              }) || closedOutcome}
            </strong>
            {publishedAsLabel({ visitReasons: stop?.visitReasons }) ? (
              <p className="muted" style={{ margin: '6px 0 0' }}>
                {publishedAsLabel({ visitReasons: stop?.visitReasons })}
              </p>
            ) : null}
            <p className="muted" style={{ margin: '6px 0 0' }}>
              No Payment is not available for a completed stop.
            </p>
            <button className="button" type="button" style={{ marginTop: 12, minHeight: 44 }} onClick={onClose}>
              Back
            </button>
          </div>
        ) : null}

        {!stopAlreadyClosed ? (
          <>
            {(pendingReasonChips.length || bmNote) ? (
              <div
                style={{
                  marginBottom: 12,
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border, #E2E8F0)',
                  background: 'var(--sky-08, #eef4fa)',
                }}
              >
                {pendingReasonChips.length ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: bmNote ? 8 : 0 }}>
                    {pendingReasonChips.map((chip) => (
                      <span key={chip} className="chip-button" style={{ cursor: 'default' }}>{chip}</span>
                    ))}
                  </div>
                ) : null}
                {bmNote ? (
                  <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: '0.88rem' }}>
                    <strong>BM note · </strong>
                    {bmNote.replace(/^BM decision:\s*/i, '')}
                  </p>
                ) : null}
              </div>
            ) : null}
            <dl className="customer-detail-profile-grid" style={{ marginBottom: 12 }}>
              <div className="customer-detail-profile-grid__item">
                <dt>Customer</dt>
                <dd>{stop?.customerName || 'Customer'}</dd>
              </div>
              <div className="customer-detail-profile-grid__item">
                <dt>Balance</dt>
                <dd>{formatCurrency(outstanding)}</dd>
              </div>
              {!spotCash && isInstallmentPay && promisedAmount > 0 ? (
                <div className="customer-detail-profile-grid__item">
                  <dt>Monthly due</dt>
                  <dd>{formatCurrency(promisedAmount)}</dd>
                </div>
              ) : null}
              <div className="customer-detail-profile-grid__item">
                <dt>Deadline date</dt>
                <dd>
                  {deadline ? formatDisplayDate(deadline) : '—'}
                  {daysOverdue > 0 ? (
                    <div className="muted" style={{ fontSize: '0.75rem', color: tone.color }}>
                      {tone.label}
                    </div>
                  ) : null}
                </dd>
              </div>
              {!spotCash ? (
                <>
                  <div className="customer-detail-profile-grid__item">
                    <dt>Not available</dt>
                    <dd>{counts.notAvailable} recorded</dd>
                  </div>
                  <div className="customer-detail-profile-grid__item">
                    <dt>Promises</dt>
                    <dd>{counts.promises} recorded</dd>
                  </div>
                </>
              ) : null}
            </dl>

            <div className="visit-outcome-cards" role="group" aria-label="Visit outcome">
              {cards.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={card === item.id ? 'visit-outcome-card active' : 'visit-outcome-card'}
                  aria-pressed={card === item.id}
                  onClick={() => {
                    setCard(item.id);
                    setError('');
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {card === 'promise_to_pay' ? (
              <div className="visit-outcome-fields">
                <label className="form-group">
                  <span>Promise date</span>
                  <input
                    type="date"
                    className="filter-input"
                    value={promiseDate}
                    min={today}
                    max={maxPromise}
                    onChange={(e) => setPromiseDate(e.target.value)}
                  />
                </label>
                <p className="muted" style={{ margin: '0 0 8px' }}>
                  Promised amount uses this month&apos;s installment:{' '}
                  <strong>{formatCurrency(promisedAmount)}</strong>
                </p>
              </div>
            ) : null}

            {card === 'not_available' ? (
              <p className="muted">
                {spotCash
                  ? 'Sale will be cancelled if you submit. Spot Cash does not stay open for a retry.'
                  : 'A storefront photo is required. The next visit date is set automatically for retry.'}
              </p>
            ) : null}

            {card === 'refused' ? (
              <label className="form-group">
                <span>Reason</span>
                <select
                  className="filter-select"
                  value={refusalReason}
                  onChange={(e) => setRefusalReason(e.target.value)}
                >
                  <option value="">Select reason</option>
                  {REFUSAL_REASONS.map((reason) => (
                    <option key={reason.id} value={reason.id}>{reason.label}</option>
                  ))}
                </select>
              </label>
            ) : null}

            {card ? (
              <label className="form-group">
                <span>Remarks</span>
                <textarea
                  className="filter-input"
                  rows={3}
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="What happened at the stop"
                />
              </label>
            ) : null}

            {card ? (
              <div className="form-group">
                <span>
                  Photo
                  {card === 'promise_to_pay' ? ' (optional)' : ' *'}
                </span>
                <div className="flex flex-wrap gap-2" style={{ marginTop: 6 }}>
                  <label className="button secondary" style={{ minHeight: 44 }}>
                    Take photo
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      hidden
                      onChange={(e) => onPhoto(e.target.files?.[0])}
                    />
                  </label>
                  <label className="button ghost" style={{ minHeight: 44 }}>
                    Upload photo
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => onPhoto(e.target.files?.[0])}
                    />
                  </label>
                </div>
                {photoName ? <p className="muted" style={{ marginBottom: 0 }}>Selected: {photoName}</p> : null}
                {photo ? (
                  <img
                    src={photo}
                    alt="Visit evidence"
                    width={320}
                    height={160}
                    style={{ marginTop: 8, maxWidth: '100%', maxHeight: 160, width: 'auto', height: 'auto', borderRadius: 8 }}
                  />
                ) : null}
              </div>
            ) : null}

            {error ? <p className="form-error" role="alert">{error}</p> : null}

            <button
              className="button"
              type="button"
              style={{ minHeight: 44, width: '100%', marginTop: 8 }}
              disabled={saving || !card}
              onClick={submit}
            >
              {saving
                ? 'Saving…'
                : (spotCash ? 'Submit and cancel Spot Cash sale' : 'Submit and close stop')}
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
