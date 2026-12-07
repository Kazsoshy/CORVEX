import { useI18n } from '../../i18n/I18nProvider.jsx';

export function EmptyState({ title, description, actionLabel, onAction }) {
  const { tu } = useI18n();
  return (
    <section className="panel empty-state empty-state-centered">
      <h3>{tu(title)}</h3>
      {description ? <p className="muted">{tu(description)}</p> : null}
      {actionLabel && onAction ? (
        <button className="button" type="button" onClick={onAction}>
          {tu(actionLabel)}
        </button>
      ) : null}
    </section>
  );
}
