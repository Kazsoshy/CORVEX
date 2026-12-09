/**
 * CORVEX Privacy Notice — versioned copy shown at customer registration
 * and at /privacy. Bump PRIVACY_NOTICE_VERSION when the text changes.
 *
 * Draft for adviser / NPC review. Not legal advice.
 */

import {
  CONTACT_EMAIL_DISPLAY,
  CONTACT_EMAIL_MAILTO,
} from '../content/contactEmail.js';

export const PRIVACY_NOTICE_VERSION = 'corvex-privacy-2026';

/** Visible privacy contact (official address shown in the notice). */
export const PRIVACY_NOTICE_CONTACT_EMAIL = CONTACT_EMAIL_DISPLAY;
/** mailto: destination for privacy contact links (not shown in UI). */
export const PRIVACY_NOTICE_CONTACT_MAILTO = CONTACT_EMAIL_MAILTO;

export const privacyNoticeMeta = {
  title: 'CORVEX Privacy Notice',
  version: PRIVACY_NOTICE_VERSION,
  effectiveLabel: 'Effective 2026',
  operator: 'BH Marketing (operating CORVEX across its branches)',
  contactEmail: PRIVACY_NOTICE_CONTACT_EMAIL,
  contactEmailMailto: PRIVACY_NOTICE_CONTACT_MAILTO,
};

export const privacyNoticeSections = [
  {
    id: 'who',
    title: 'Who this covers',
    paragraphs: [
      'This notice explains how personal information is handled when you are registered as a customer in CORVEX — the field operations and inventory system used by BH Marketing branches.',
      'A sales agent or other authorized staff member records your details during registration. You may also use a customer portal account tied to that record.',
    ],
  },
  {
    id: 'what',
    title: 'What we collect',
    paragraphs: [
      'Depending on the registration and credit path, CORVEX may store:',
    ],
    bullets: [
      'Identity and contact details — name, mobile number, email (if provided), address, and map location',
      'Alternate contact person details',
      'Government ID type, number, and ID photo (when required for credit)',
      'Account status, assigned branch and territory',
      'Sales, balances, payment history, payment proofs, and credit investigation information',
      'Portal login and verification details when a customer account is invited',
    ],
  },
  {
    id: 'why',
    title: 'Why we collect it',
    paragraphs: [
      'We use this information to:',
    ],
    bullets: [
      'Register and serve your customer account across sales and collection visits',
      'Evaluate and manage credit, including credit investigations and limit decisions',
      'Record collections, issue digital receipts, and monitor outstanding balances',
      'Let authorized staff plan routes and visits using your address and location',
      'Operate the customer portal for your own balance and payment history',
      'Keep audit records of staff actions for accountability and security',
    ],
  },
  {
    id: 'who-sees',
    title: 'Who can see your information',
    paragraphs: [
      'Access is role-based. Staff only see what their role and branch assignment allow.',
      'Branch Heads (Branch Managers) and the Operating Manager may review consolidated payment and credit information across branches when verifying credit or handling related approvals. Collectors and sales staff see customer and payment details needed for their assigned work.',
      'We do not sell your personal information. Hosting and related service providers may process data only to run CORVEX, under the company’s arrangements with those providers.',
    ],
  },
  {
    id: 'retention',
    title: 'How long we keep it',
    paragraphs: [
      'Customer, credit, payment, and audit records are kept while your account and any related obligations remain active, and afterward for the period required by company policy and applicable Philippine law. When records are no longer needed, they are deactivated, deleted, or anonymized according to that policy.',
    ],
  },
  {
    id: 'rights',
    title: 'Your rights',
    paragraphs: [
      'Under the Data Privacy Act of 2012 (RA 10173), you may ask to access or correct your personal information, or raise questions or objections about how it is used, subject to lawful exceptions (for example, records needed for outstanding credit or legal obligations).',
      `To make a request, contact ${PRIVACY_NOTICE_CONTACT_EMAIL} and identify yourself and your customer record. We may need to verify your identity before responding.`,
    ],
  },
  {
    id: 'security',
    title: 'Security',
    paragraphs: [
      'CORVEX uses authenticated access, role-based permissions, hashed passwords, session timeouts, and activity logging. Staff are expected to use the system only for assigned duties and not to share credentials or take customer data for personal use.',
    ],
  },
  {
    id: 'changes',
    title: 'Changes to this notice',
    paragraphs: [
      `When this notice changes, the version identifier is updated (current version: ${PRIVACY_NOTICE_VERSION}). New registrations acknowledge the version shown at sign-up.`,
    ],
  },
];
