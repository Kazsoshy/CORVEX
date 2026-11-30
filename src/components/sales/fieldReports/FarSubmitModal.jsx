import { useEffect, useMemo, useRef, useState } from 'react';
import { SALES_ASSIGNMENT_OUTCOMES } from '../../../utils/fieldActivityReports.js';
import { CameraCaptureModal } from '../logSale/CameraCaptureModal';

function areaLabel(assignment, formatDisplayDate) {
  if (!assignment) return '—';
  const date = assignment.work_date ? formatDisplayDate(assignment.work_date) : '';
  return [assignment.area_name, date].filter(Boolean).join(' · ');
}

function namesLine(items = []) {
  if (!Array.isArray(items) || !items.length) return 'None yet';
  return items.slice(0, 5).join(', ') + (items.length > 5 ? ` +${items.length - 5} more` : '');
}

export function FarSubmitModal({
  open,
  editingId,
  lockAssignedArea = false,
  form,
  errors: externalErrors,
  submitting,
  assignments,
  eligibleForCreate,
  summary,
  formatDisplayDate,
  onClose,
  onSubmit,
  onPhotoChange,
  updateField,
}) {
  const [touched, setTouched] = useState({});
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const modalRef = useRef(null);
  const startFocusRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setTouched({});
    setAttemptedSubmit(false);
    startFocusRef.current = document.activeElement;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => {
      const focusable = modalRef.current?.querySelector(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      focusable?.focus();
    }, 0);
    return () => {
      body.style.overflow = previousOverflow;
      window.clearTimeout(timer);
      startFocusRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !submitting && !uploading) onClose();
      if (event.key !== 'Tab') return;
      const nodes = modalRef.current?.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!nodes?.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, submitting, uploading]);

  const localErrors = useMemo(() => {
    const next = {};
    if (!form.assignment_id) next.assignment_id = 'Select an assigned area.';
    if (!form.overall_outcome) next.overall_outcome = 'Select an overall assignment outcome.';
    if (!String(form.remarks || '').trim()) next.remarks = 'Remarks are required.';
    if (form.photo_exception) {
      if (!String(form.photo_exception_reason || '').trim()) {
        next.photo_exception_reason = 'Explain why photo evidence cannot be provided.';
      }
    } else if (!editingId && !form.photo) {
      next.photo = 'Photo evidence is required, or mark a photo exception.';
    }
    return next;
  }, [editingId, form]);

  const errors = { ...localErrors, ...(externalErrors || {}) };
  const remarksLength = String(form.remarks || '').trim().length;
  const canSubmit = !submitting && !uploading && Object.keys(localErrors).length === 0;
  const customersHandled = Number(summary?.customers_visited_count || 0);
  const sales = Number(summary?.sales_logged || 0);
  const progressCovered = Number(summary?.assignment_progress?.covered || 0);
  const progressTotal = Number(summary?.assignment_progress?.total || 0);

  if (!open) return null;

  const shouldShowError = (field) => Boolean(errors[field]) && (attemptedSubmit || touched[field]);
  const setTouchedField = (field) => setTouched((prev) => ({ ...prev, [field]: true }));

  const handleSubmit = () => {
    setAttemptedSubmit(true);
    if (!canSubmit) return;
    onSubmit();
  };

  const handleUpload = async (files) => {
    const file = files?.[0];
    if (!file) return;
    setTouchedField('photo');
    setUploading(true);
    try {
      await onPhotoChange({ target: { files: [file] } });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="far-modal-title" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal-content"
        style={{ maxWidth: 820, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id="far-modal-title" style={{ margin: 0 }}>
            {editingId ? 'Edit Field Activity Report' : 'Submit Field Activity Report'}
          </h3>
          <button aria-label="Close" className="button secondary" type="button" onClick={onClose}>✕</button>
        </div>

        <div style={{ overflowY: 'auto', padding: '4px 2px 8px 2px' }}>
          <p className="muted" style={{ margin: '0 0 10px 0' }}>* Required</p>

          <section style={{ paddingBottom: 20, borderBottom: '1px solid rgba(15, 23, 42, 0.12)' }}>
            <p className="muted" style={{ margin: '0 0 12px 0', letterSpacing: 0.6, fontSize: 12, fontWeight: 700 }}>ASSIGNMENT</p>
            <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
              <div className="form-field">
                <label htmlFor="far-assignment">Assigned Area *</label>
                <select
                  id="far-assignment"
                  className="filter-select"
                  title={form.assignment_id ? (editingId ? '' : undefined) : 'Select assigned area'}
                  value={form.assignment_id}
                  disabled={Boolean(editingId) || lockAssignedArea || submitting || uploading}
                  onBlur={() => setTouchedField('assignment_id')}
                  onChange={(e) => updateField('assignment_id', e.target.value)}
                >
                  <option value="">Select assigned area</option>
                  {(editingId ? assignments : eligibleForCreate).map((a) => (
                    <option key={a.assignment_id} value={a.assignment_id} title={`${areaLabel(a, formatDisplayDate)} · ${a.status}`}>
                      {areaLabel(a, formatDisplayDate)} · {a.status}
                    </option>
                  ))}
                </select>
                {shouldShowError('assignment_id') ? <p className="form-error" aria-live="polite">{errors.assignment_id}</p> : null}
              </div>

              <div className="form-field">
                <label htmlFor="far-outcome">Overall Assignment Outcome *</label>
                <select
                  id="far-outcome"
                  className="filter-select"
                  value={form.overall_outcome}
                  disabled={submitting || uploading}
                  onBlur={() => setTouchedField('overall_outcome')}
                  onChange={(e) => updateField('overall_outcome', e.target.value)}
                >
                  <option value="">Select outcome</option>
                  {SALES_ASSIGNMENT_OUTCOMES.map((outcome) => (
                    <option key={outcome} value={outcome} title={outcome}>{outcome}</option>
                  ))}
                </select>
                {shouldShowError('overall_outcome') ? <p className="form-error" aria-live="polite">{errors.overall_outcome}</p> : null}
              </div>
            </div>
          </section>

          <section style={{ padding: '22px 0 20px 0', borderBottom: '1px solid rgba(15, 23, 42, 0.12)' }}>
            <p className="muted" style={{ margin: '0 0 12px 0', letterSpacing: 0.6, fontSize: 12, fontWeight: 700 }}>SUMMARY</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10 }}>
              {[
                { label: 'Customers Handled', value: customersHandled },
                { label: 'Sales', value: sales },
                { label: 'New Accounts', value: Number(summary?.new_accounts_created || 0) },
                { label: 'Amount (PHP)', value: Number(summary?.total_sales_amount || 0).toFixed(2) },
              ].map((item) => (
                <div
                  key={item.label}
                  style={{
                    background: '#f3f7ff',
                    borderRadius: 10,
                    padding: '12px 10px',
                    minHeight: 74,
                  }}
                >
                  <p style={{ margin: 0, fontSize: 24, fontWeight: 700, lineHeight: 1.1 }}>{item.value}</p>
                  <p className="muted" style={{ margin: '4px 0 0 0', fontSize: 12 }}>{item.label}</p>
                </div>
              ))}
            </div>
          </section>

          <section style={{ padding: '22px 0 20px 0', borderBottom: '1px solid rgba(15, 23, 42, 0.12)' }}>
            <p className="muted" style={{ margin: '0 0 12px 0', letterSpacing: 0.6, fontSize: 12, fontWeight: 700 }}>REPORT DETAILS</p>
            <div className="form-field">
              <label htmlFor="far-remarks">Remarks *</label>
              <textarea
                id="far-remarks"
                className="filter-input"
                rows={5}
                style={{ resize: 'vertical' }}
                value={form.remarks}
                disabled={submitting || uploading}
                onBlur={() => setTouchedField('remarks')}
                onChange={(e) => updateField('remarks', e.target.value)}
                placeholder="Area covered, activities, prospects, results, follow-ups"
              />
              <p className="muted" style={{ margin: '6px 0 0 0' }}>
                Tip: mention products promoted and any follow-up needed.
              </p>
              <p className="muted" style={{ margin: '4px 0 0 0', fontSize: 12 }}>{remarksLength} characters</p>
              {shouldShowError('remarks') ? <p className="form-error" aria-live="polite">{errors.remarks}</p> : null}
            </div>
          </section>

          <section style={{ padding: '22px 0 6px 0' }}>
            <p className="muted" style={{ margin: '0 0 12px 0', letterSpacing: 0.6, fontSize: 12, fontWeight: 700 }}>EVIDENCE</p>
            <div className="form-field">
              <label htmlFor="far-photo-upload">Photo Evidence {!editingId ? '*' : ''}</label>
              <input
                id="far-photo-upload"
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                disabled={form.photo_exception || submitting || uploading}
                onChange={(e) => handleUpload(e.target.files)}
              />
              <button
                type="button"
                className="card"
                disabled={form.photo_exception || submitting || uploading}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (form.photo_exception || submitting || uploading) return;
                  handleUpload(e.dataTransfer.files);
                }}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: 16,
                  borderRadius: 10,
                  border: '1px dashed rgba(15, 23, 42, 0.28)',
                  background: form.photo_exception ? '#f5f5f5' : '#fbfcff',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span aria-hidden="true" style={{ fontSize: 20 }}>⤴</span>
                  <span>Drag a photo here or click to upload</span>
                </div>
              </button>
              <div style={{ marginTop: 8 }}>
                <button
                  className="button secondary"
                  type="button"
                  disabled={form.photo_exception || submitting || uploading}
                  onClick={() => setCameraOpen(true)}
                >
                  Open camera
                </button>
              </div>
              <p className="muted" style={{ margin: '6px 0 0 0' }}>JPG, PNG, WebP · max 700 KB</p>
              {form.photo ? (
                <div className="card" style={{ marginTop: 10, padding: 10, display: 'flex', gap: 12, alignItems: 'center' }}>
                  <img src={form.photo} alt="Evidence preview" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8 }} />
                  <div style={{ flex: 1 }}>
                    <p style={{ margin: 0, fontWeight: 600 }}>{form.photoName || 'Selected photo'}</p>
                    <p className="muted" style={{ margin: '4px 0 0 0' }}>{`~${Math.round((form.photo.length * 3) / 4 / 1024)} KB`}</p>
                  </div>
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => {
                      updateField('photo', '');
                      updateField('photoName', '');
                      setTouchedField('photo');
                    }}
                  >
                    Remove
                  </button>
                </div>
              ) : null}
              {shouldShowError('photo') ? <p className="form-error" aria-live="polite">{errors.photo}</p> : null}

              <label className="flex items-center gap-2" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={form.photo_exception}
                  disabled={submitting || uploading}
                  onChange={(e) => {
                    setTouchedField('photo_exception_reason');
                    updateField('photo_exception', e.target.checked);
                    if (e.target.checked) {
                      updateField('photo', '');
                      updateField('photoName', '');
                    } else {
                      updateField('photo_exception_reason', '');
                    }
                  }}
                />
                <span>Photo cannot be provided</span>
              </label>
              {form.photo_exception ? (
                <>
                  <label htmlFor="far-photo-reason" style={{ display: 'block', marginTop: 10 }}>Reason for exception *</label>
                  <textarea
                    id="far-photo-reason"
                    className="filter-input"
                    rows={2}
                    value={form.photo_exception_reason}
                    disabled={submitting || uploading}
                    onBlur={() => setTouchedField('photo_exception_reason')}
                    onChange={(e) => updateField('photo_exception_reason', e.target.value)}
                    placeholder="Explain why photo evidence is unavailable. Branch Manager will see this."
                  />
                  {shouldShowError('photo_exception_reason') ? (
                    <p className="form-error" aria-live="polite">{errors.photo_exception_reason}</p>
                  ) : null}
                </>
              ) : null}
            </div>
          </section>
        </div>

        <div
          className="modal-actions"
          style={{ marginTop: 0, borderTop: '1px solid rgba(15, 23, 42, 0.12)', paddingTop: 12, position: 'sticky', bottom: 0, background: '#fff' }}
        >
          <p className="muted" style={{ margin: 0, marginRight: 'auto' }}>
            {editingId
              ? 'Follow-up edits can be saved once. After that, wait for Branch Manager acknowledgement or reopen.'
              : 'Submit when the assignment outcome is complete. Branch Manager may request one follow-up edit.'}
          </p>
          <button className="button secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="button" type="button" disabled={!canSubmit} onClick={handleSubmit}>
            {submitting || uploading ? 'Saving…' : editingId ? 'Save Changes' : 'Submit Report'}
          </button>
        </div>
      </div>
      <CameraCaptureModal
        open={cameraOpen}
        title="Capture FAR evidence photo"
        onClose={() => setCameraOpen(false)}
        onCapture={(dataUrl) => {
          setTouchedField('photo');
          updateField('photo', dataUrl || '');
          updateField('photoName', 'camera-capture.jpg');
          updateField('photo_exception', false);
          updateField('photo_exception_reason', '');
          setCameraOpen(false);
        }}
      />
    </div>
  );
}
