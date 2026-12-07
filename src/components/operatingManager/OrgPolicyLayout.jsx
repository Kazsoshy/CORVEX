import { formatDisplayDateTime } from '../../utils/formatters.js';

/**
 * Shared 2-column shell for Org Policies tabs.
 * Left (~65%): controls. Right (~35%): impact preview, audit stamp, link-outs.
 */
export function OrgPolicyLayout({
  title,
  description,
  children,
  impactTitle = 'Live Impact Preview',
  impact,
  meta,
  links = [],
  footer = null,
}) {
  return (
    <div className="org-policy-layout">
      <div className="org-policy-main">
        <header className="org-policy-section-head">
          <h3>{title}</h3>
          {description ? <p className="muted">{description}</p> : null}
        </header>
        {children}
        {footer}
      </div>
      <aside className="org-policy-aside" aria-label="Policy impact and audit">
        <div className="org-policy-card">
          <h4>{impactTitle}</h4>
          {impact}
        </div>
        <div className="org-policy-card">
          <h4>Policy Audit Stamp</h4>
          <p className="org-policy-audit">
            {meta?.updatedAt
              ? (
                <>
                  Last updated
                  {meta.updatedBy ? <> by <strong>{meta.updatedBy}</strong></> : null}
                  {' on '}
                  <strong>{formatDisplayDateTime(meta.updatedAt)}</strong>
                </>
              )
              : 'No saved changes recorded yet.'}
          </p>
        </div>
        {links.length ? (
          <div className="org-policy-card org-policy-links">
            <h4>Related pages</h4>
            <div className="org-policy-link-stack">
              {links.map((link) => (
                <button
                  key={link.key || link.label}
                  type="button"
                  className="button ghost org-policy-link"
                  onClick={link.onClick}
                >
                  {link.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  );
}

export function OrgPolicyCheckRow({ checked, onChange, label, hint, id }) {
  return (
    <label className="org-policy-check-row" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={Boolean(checked)}
        onChange={onChange}
      />
      <span>
        <strong>{label}</strong>
        {hint ? <small>{hint}</small> : null}
      </span>
    </label>
  );
}

export function OrgPolicyField({
  id,
  label,
  hint,
  children,
  prefix = null,
  suffix = null,
}) {
  return (
    <div className="org-policy-field">
      <label htmlFor={id}>{label}</label>
      <div className="org-policy-input-wrap">
        {prefix ? <span className="org-policy-affix">{prefix}</span> : null}
        {children}
        {suffix ? <span className="org-policy-affix">{suffix}</span> : null}
      </div>
      {hint ? <small className="muted">{hint}</small> : null}
    </div>
  );
}

export function OrgPolicyModeCards({ name, value, options, onChange }) {
  return (
    <div className="org-policy-mode-grid" role="radiogroup" aria-label="Policy mode">
      {options.map((option) => {
        const selected = value === option.value;
        const disabled = Boolean(option.disabled);
        return (
          <label
            key={option.value}
            className={[
              'org-policy-mode-card',
              selected ? 'is-active' : '',
              disabled ? 'is-disabled' : '',
            ].filter(Boolean).join(' ')}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={selected}
              disabled={disabled}
              onChange={() => {
                if (!disabled) onChange(option.value);
              }}
            />
            <span className="org-policy-mode-card__body">
              <span className="org-policy-mode-card__title-row">
                <strong>{option.label}</strong>
                {option.badge ? <span className="org-policy-badge">{option.badge}</span> : null}
              </span>
              <small>{option.detail}</small>
            </span>
          </label>
        );
      })}
    </div>
  );
}
