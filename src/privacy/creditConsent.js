/**
 * Credit / cross-branch data consent — versioned copy for credit applications.
 * Bump CREDIT_CONSENT_VERSION when the text changes.
 *
 * Draft for adviser / NPC review. Not legal advice.
 */

export const CREDIT_CONSENT_VERSION = 'corvex-credit-consent-2026';

export const creditConsentMeta = {
  title: 'Credit Data Consent',
  version: CREDIT_CONSENT_VERSION,
  effectiveLabel: 'Effective 2026',
};

export const creditConsentSections = [
  {
    id: 'purpose',
    title: 'What you are agreeing to',
    paragraphs: [
      'By applying for credit through CORVEX, you allow BH Marketing staff to use your identity, contact, employment or income details, government ID (when collected), balances, payment history, and related credit records to evaluate and manage this credit application.',
    ],
  },
  {
    id: 'cross-branch',
    title: 'Cross-branch verification',
    paragraphs: [
      'You understand that Branch Heads (Branch Managers) and the Operating Manager may review consolidated payment and credit information across BH Marketing branches when verifying creditworthiness, deciding limits, or handling related approvals.',
      'Assigned sales and collection staff may also see the payment and credit details needed for their work on your account.',
    ],
  },
  {
    id: 'use',
    title: 'How this data is used',
    paragraphs: [
      'Credit data is used only for credit evaluation, collection of amounts you owe, account servicing, and accountability (including audit logs of staff actions). It is not sold.',
    ],
  },
  {
    id: 'rights',
    title: 'Your rights',
    paragraphs: [
      'You may ask to access or correct your personal information, or raise questions about this use, through the privacy contact listed in the CORVEX Privacy Notice, subject to lawful exceptions such as records needed for outstanding credit.',
    ],
  },
];
