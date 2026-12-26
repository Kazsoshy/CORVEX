import { sendMail } from './mail.js';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPortalActivationEmailContent({
  customerFirstName,
  salesAgentName,
  activationUrl,
  loginUrl,
  expiresHours = 24,
  companyName = 'Corvex',
  supportEmail,
  supportPhone,
}) {
  const greetingName = (customerFirstName || 'Customer').trim() || 'Customer';
  const agent = (salesAgentName || 'your Sales Agent').trim();
  const hours = Number(expiresHours) || 24;
  const login = loginUrl || '';

  const text = `Hello ${greetingName},

Welcome to ${companyName}. Your customer account is registered${agent !== 'your Sales Agent' ? ` by ${agent}` : ''}.

Open the activation link to set your own password. ${companyName} does not send passwords by email.

Activate your account (link expires in ${hours} hours):
${activationUrl}

After you set a password, sign in here:
${login}

On the Customer Dashboard you can view your profile, outstanding balance, payment schedule, payment history, and account notifications.

If you did not expect this email, please contact us${supportEmail ? ` at ${supportEmail}` : ''}${supportPhone ? ` or ${supportPhone}` : ''}.

${companyName}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:Segoe UI,Helvetica,Arial,sans-serif;line-height:1.55;color:#1e293b;max-width:560px;margin:0 auto;padding:24px;">
  <p>Hello ${escapeHtml(greetingName)},</p>
  <p>Welcome to ${escapeHtml(companyName)}. Your customer account is registered${agent !== 'your Sales Agent' ? ` by <strong>${escapeHtml(agent)}</strong>` : ''}.</p>
  <p>Open the activation link to set your own password. ${escapeHtml(companyName)} does not send passwords by email.</p>
  <p style="margin:28px 0;">
    <a href="${escapeHtml(activationUrl)}" style="display:inline-block;background:#093850;color:#fff;text-decoration:none;font-weight:600;padding:14px 28px;border-radius:8px;">Set your password</a>
  </p>
  <p style="font-size:0.9rem;color:#334155;">This activation link expires after ${hours} hours.</p>
  <p>After you set a password, sign in at <a href="${escapeHtml(login)}">${escapeHtml(login)}</a>.</p>
  <p>On the Customer Dashboard you can view your profile, outstanding balance, payment schedule, payment history, and account notifications.</p>
  <p style="font-size:0.9rem;color:#334155;">If you did not expect this email, please contact us${supportEmail ? ` at <a href="mailto:${escapeHtml(supportEmail)}">${escapeHtml(supportEmail)}</a>` : ''}${supportPhone ? ` or ${escapeHtml(supportPhone)}` : ''}.</p>
  <p style="margin-top:32px;font-size:0.85rem;color:#475569;">${escapeHtml(companyName)}</p>
</body>
</html>`;

  const agentLabel = agent !== 'your Sales Agent' ? agent : 'Your Sales Agent';
  const subject = `${agentLabel} invited you to activate your ${companyName} customer account`;

  return { subject, text, html };
}

export async function sendPortalActivationEmail(options) {
  const { to, salesAgentEmail, ...rest } = options;
  if (!to) {
    return { sent: false, skipped: true, reason: 'missing_recipient' };
  }
  const content = buildPortalActivationEmailContent(rest);
  return sendMail({
    to,
    subject: content.subject,
    text: content.text,
    html: content.html,
    replyTo: salesAgentEmail || undefined,
  });
}
