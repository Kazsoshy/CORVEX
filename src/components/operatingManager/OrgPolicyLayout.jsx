import { formatDisplayDateTime } from '../../utils/formatters.js';
import { LoadingState } from '../shared/LoadingState.jsx';
import { useI18n } from '../../i18n/I18nProvider.jsx';

/**
 * Shared 2-column shell for Org Policies tabs.
 * Left: controls. Right: impact preview, audit stamp, link-outs.
 */
export function OrgPolicyLayout({
  title,
  description,
  children,
  impactTitle,
  impact,
  meta,
  links = [],
  footer = null,
}) {
  const { t, tu } = useI18n();
  const resolvedImpactTitle = impactTitle || t('orgPolicy.impactPreview');

  return (
    <div className="org-policy-layout">
      <div className="org-policy-main">
        <header className="org-policy-section-head">
          <h3>{tu(title)}</h3>
          {description ? <p className="muted">{tu(description)}</p> : null}
        </header>
        <div className="org-policy-main-body">
          {children}
        </div>
        {footer ? <div className="org-policy-footer">{footer}</div> : null}
      </div>
      <aside className="org-policy-aside" aria-label={t('orgPolicy.asideAria')}>
        <div className="org-policy-card">
          <h4>{tu(resolvedImpactTitle)}</h4>
          {impact}
        </div>
        <div className="org-policy-card">
          <h4>{t('orgPolicy.auditStamp')}</h4>
          <p className="org-policy-audit">
            {meta?.updatedAt
              ? (
                <>
                  {t('orgPolicy.lastUpdated')}
                  {meta.updatedBy ? <> {t('orgPolicy.by')} <strong>{meta.updatedBy}</strong></> : null}
                  {' '}{t('orgPolicy.on')}{' '}
                  <strong>{formatDisplayDateTime(meta.updatedAt)}</strong>
                </>
              )
              : t('orgPolicy.noChanges')}
          </p>
        </div>
      </aside>
    </div>
  );
}

export function OrgPolicyLoading({ message }) {
  const { t } = useI18n();
  return (
    <div className="org-policy-status">
      <LoadingState variant="form" message={message || t('orgPolicy.loading')} />
    </div>
  );
}

export function OrgPolicyUnavailable({ title, description }) {
  const { t, tu } = useI18n();
  return (
    <div className="org-policy-status">
      <h3 className="org-policy-status-title">{title ? tu(title) : t('orgPolicy.unavailable')}</h3>
      <p className="muted">{description ? tu(description) : t('orgPolicy.tryAgain')}</p>
    </div>
  );
}

export function OrgPolicyGroup({ title, children, note = null }) {
  const { tu } = useI18n();
  return (
    <section className="org-policy-group">
      {title ? <h4 className="org-policy-group-title">{tu(title)}</h4> : null}
      {children}
      {note ? <p className="org-policy-note muted">{tu(note)}</p> : null}
    </section>
  );
}

export function OrgPolicyFieldGrid({ children }) {
  return <div className="org-policy-field-grid">{children}</div>;
}

export function OrgPolicyPreviewList({ children }) {
  if (!children) return null;
  return <ul className="org-policy-preview-list">{children}</ul>;
}

export function OrgPolicyCheckRow({ checked, onChange, label, hint, id }) {
  const { tu } = useI18n();
  return (
    <label className="org-policy-check-row" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={Boolean(checked)}
        onChange={onChange}
      />
      <span>
        <strong>{tu(label)}</strong>
        {hint ? <small>{tu(hint)}</small> : null}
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
  const { tu } = useI18n();
  return (
    <div className="org-policy-field">
      <label htmlFor={id}>{tu(label)}</label>
      <div className="org-policy-input-wrap">
        {prefix ? <span className="org-policy-affix">{prefix}</span> : null}
        {children}
        {suffix ? <span className="org-policy-affix">{suffix}</span> : null}
      </div>
      {hint ? <small className="muted">{tu(hint)}</small> : null}
    </div>
  );
}

export function OrgPolicyModeCards({ name, value, options, onChange }) {
  const { t, tu } = useI18n();
  return (
    <div className="org-policy-mode-grid" role="radiogroup" aria-label={t('orgPolicy.modeAria')}>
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
                <strong>{tu(option.label)}</strong>
                {option.badge ? <span className="org-policy-badge">{tu(option.badge)}</span> : null}
              </span>
              <small>{tu(option.detail)}</small>
            </span>
          </label>
        );
      })}
    </div>
  );
}
