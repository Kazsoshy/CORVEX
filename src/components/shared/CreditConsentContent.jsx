import {
  creditConsentMeta,
  creditConsentSections,
} from '../../privacy/creditConsent.js';

export function CreditConsentContent({ compact = false }) {
  const { title, version, effectiveLabel } = creditConsentMeta;

  return (
    <article className={`privacy-notice${compact ? ' privacy-notice--compact' : ''}`}>
      <header className="privacy-notice__header">
        <h2 className="privacy-notice__title">{title}</h2>
        <p className="privacy-notice__meta muted">
          Version {version} · {effectiveLabel}
        </p>
      </header>

      {creditConsentSections.map((section) => (
        <section
          key={section.id}
          className="privacy-notice__section"
          aria-labelledby={`credit-consent-${section.id}`}
        >
          <h3 id={`credit-consent-${section.id}`}>{section.title}</h3>
          {section.paragraphs?.map((text) => (
            <p key={`${section.id}-${text.slice(0, 40)}`}>{text}</p>
          ))}
        </section>
      ))}
    </article>
  );
}
