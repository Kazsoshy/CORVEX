import { Link } from 'react-router-dom';
import { PrivacyNoticeContent } from '../shared/PrivacyNoticeContent.jsx';
import { landingContent } from '../../content/landingContent.js';

/**
 * Public Privacy Notice page (no staff login required).
 */
export function PrivacyNoticePage() {
  return (
    <div className="privacy-notice-page">
      <header className="privacy-notice-page__top">
        <div className="privacy-notice-page__brand">
          <Link to="/" className="privacy-notice-page__brand-link">
            {landingContent.brand}
          </Link>
        </div>
        <nav className="privacy-notice-page__nav" aria-label="Privacy page">
          <Link to="/login" className="button ghost">Sign in</Link>
          <Link to="/" className="button secondary">Home</Link>
        </nav>
      </header>

      <main className="privacy-notice-page__main">
        <PrivacyNoticeContent />
      </main>
    </div>
  );
}
