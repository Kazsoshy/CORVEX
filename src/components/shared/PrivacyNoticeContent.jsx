import {
  privacyNoticeMeta,
  privacyNoticeSections,
} from '../../privacy/privacyNotice.js';
import { buildContactMailtoHref } from '../../content/contactEmail.js';

/**
 * Shared Privacy Notice body for the public page and registration modal.
 */
export function PrivacyNoticeContent({ compact = false }) {
  const { title, version, effectiveLabel, operator, contactEmail } = privacyNoticeMeta;

  return (
    <article className={`privacy-notice${compact ? ' privacy-notice--compact' : ''}`}>
      <header className="privacy-notice__header">
        <h2 className="privacy-notice__title">{title}</h2>
        <p className="privacy-notice__meta muted">
          Version {version} · {effectiveLabel}
        </p>
        <p className="privacy-notice__operator">
          Operated for customers of {operator}.
        </p>
      </header>

      {privacyNoticeSections.map((section) => (
        <section key={section.id} className="privacy-notice__section" aria-labelledby={`privacy-${section.id}`}>
          <h3 id={`privacy-${section.id}`}>{section.title}</h3>
          {section.paragraphs?.map((text) => (
            <p key={text.slice(0, 48)}>{text}</p>
          ))}
          {section.bullets?.length ? (
            <ul>
              {section.bullets.map((item) => (
                <li key={item.slice(0, 48)}>{item}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}

      <footer className="privacy-notice__footer">
        <p className="muted">
          Privacy contact:{' '}
          <a href={buildContactMailtoHref()}>{contactEmail}</a>
          . This notice is a system draft for operational use; confirm wording with your privacy adviser.
        </p>
      </footer>
    </article>
  );
}
