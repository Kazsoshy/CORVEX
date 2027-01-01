import { formatDisplayDateTime } from '../../../utils/formatters.js';
import {
  customerOverdueReasonDetail,
  customerOverdueReasonRecordedAt,
  customerOverdueReasonText,
} from '../../../utils/customerDetailModel.js';

export function OverdueReasonValue({
  source,
  reason = null,
  detail = null,
  recordedAt = null,
  showStaffNote = false,
}) {
  const label = reason || customerOverdueReasonText(source);
  const remarks = detail ?? customerOverdueReasonDetail(source);
  const recorded = recordedAt ?? customerOverdueReasonRecordedAt(source);
  const showRemarks = Boolean(remarks) && remarks !== label;

  return (
    <span>
      {label}
      {showStaffNote ? (
        <span className="muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: 2 }}>
          Read-only, from prior visit outcomes
        </span>
      ) : null}
      {showRemarks ? (
        <span className="muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: 2 }}>
          {remarks}
        </span>
      ) : null}
      {recorded ? (
        <span className="muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: 2 }}>
          Recorded {formatDisplayDateTime(recorded)}
        </span>
      ) : null}
    </span>
  );
}
