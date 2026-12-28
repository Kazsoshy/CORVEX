import { useState } from 'react';
import { ConfirmModal } from './ConfirmModal';
import { buildRankExplanation, recomputedScore } from '../../utils/sawBreakdown.js';

export function SawBreakdown({ row, cohortLabel = 'company-wide cohort' }) {
  if (!row) return null;
  const explanation = buildRankExplanation(row);
  const next = recomputedScore(row);
  return (
    <div className="saw-breakdown">
      <p className="saw-breakdown-lead">{typeof explanation === 'string' ? explanation : explanation.lead}</p>
      {typeof explanation !== 'string' ? (
        <>
          <ul className="saw-breakdown-list">
            {explanation.parts.map((part) => {
              const maxPts = Number(part.weight) || 0;
              const pct = maxPts > 0 && part.pts != null
                ? Math.min(100, Math.round((part.pts / maxPts) * 100))
                : 0;
              return (
                <li key={part.key}>
                  <div className="saw-breakdown-row">
                    <strong>{part.label}</strong>
                    <span>{part.raw}</span>
                  </div>
                  <p className="saw-breakdown-why">{part.why}</p>
                  <div className="saw-breakdown-meter" aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <p className="saw-breakdown-math">
                    {part.pts == null
                      ? 'Contribution unavailable'
                      : `${Math.round(part.weight * 100)}% × ${part.norm.toFixed(2)} norm = ${part.pts.toFixed(3)} pts`}
                  </p>
                </li>
              );
            })}
          </ul>
          <p className="saw-breakdown-total">
            Preference score{' '}
            <strong>{explanation.score == null ? '—' : explanation.score.toFixed(3)}</strong>
            {next != null ? ` · checks out as ${next.toFixed(3)}` : ''}
            {' · '}{cohortLabel}
          </p>
        </>
      ) : null}
    </div>
  );
}

export function SawBreakdownModal({ row, open, onClose, cohortLabel }) {
  if (!open || !row) return null;
  return (
    <ConfirmModal
      open={open}
      title="Why this rank?"
      description={`${row.customer_name || `Customer #${row.customer_id}`} · Rank #${row.ranking ?? row.rank ?? '—'}`}
      confirmLabel="Close"
      showCancel={false}
      onConfirm={onClose}
      onCancel={onClose}
    >
      <SawBreakdown row={row} cohortLabel={cohortLabel} />
    </ConfirmModal>
  );
}

/** Inline breakdown that opens on the top-ranked customer. */
export function SawBreakdownPanel({ rows, cohortLabel, subtitle, selectedId = null, onSelect = null, actions = null }) {
  const [localId, setLocalId] = useState('');
  const list = (rows || []).filter((row) => row && row.score != null);
  if (!list.length) return null;
  const wanted = String(selectedId ?? localId);
  const row = list.find((item) => String(item.customer_id) === wanted) || list[0];
  return (
    <section className="panel content-panel saw-breakdown-panel" aria-label="SAW result breakdown">
      <div className="list-section-header">
        <div>
          <h3>SAW result breakdown</h3>
          {subtitle ? <p className="muted" style={{ margin: '4px 0 0' }}>{subtitle}</p> : null}
        </div>
        <div className="list-section-actions">
          <select
            className="filter-select"
            aria-label="Customer for SAW breakdown"
            value={String(row.customer_id)}
            onChange={(e) => (onSelect ? onSelect(e.target.value) : setLocalId(e.target.value))}
          >
            {list.map((item) => (
              <option key={item.customer_id} value={String(item.customer_id)}>
                #{item.ranking ?? item.rank ?? '-'} {item.customer_name || `Customer #${item.customer_id}`}
              </option>
            ))}
          </select>
          {actions}
        </div>
      </div>
      <SawBreakdown row={row} cohortLabel={cohortLabel} />
    </section>
  );
}
