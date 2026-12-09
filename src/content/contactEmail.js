/**
 * Public contact email: display vs mailto destination.
 * UI always shows the display address; mailto: uses the delivery inbox.
 */
export const CONTACT_EMAIL_DISPLAY = 'ops@corvex.ph';
export const CONTACT_EMAIL_MAILTO = 'j.omosay.547598@umindanao.edu.ph';

/**
 * Build a mailto: href that delivers to CONTACT_EMAIL_MAILTO.
 * @param {{ subject?: string, body?: string }} [opts]
 */
export function buildContactMailtoHref({ subject, body } = {}) {
  const parts = [];
  if (subject) parts.push(`subject=${encodeURIComponent(subject)}`);
  if (body) parts.push(`body=${encodeURIComponent(body)}`);
  return parts.length
    ? `mailto:${CONTACT_EMAIL_MAILTO}?${parts.join('&')}`
    : `mailto:${CONTACT_EMAIL_MAILTO}`;
}
