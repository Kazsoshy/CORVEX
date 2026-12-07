/**
 * BM-set monthly payment due day helpers (day-of-month 1–28).
 */

export function normalizePaymentDueDay(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const day = Math.trunc(n);
  if (day < 1 || day > 28) return null;
  return day;
}

function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function formatUtcYmd(year, monthIndex0, day) {
  const lastDay = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  const clamped = Math.min(day, lastDay);
  const d = new Date(Date.UTC(year, monthIndex0, clamped));
  return d.toISOString().slice(0, 10);
}

/**
 * Next calendar date on/after invoiceDate that falls on paymentDueDay (1–28).
 * Short months clamp the day (e.g. 28 → Feb 28/29).
 */
export function nextPaymentDueDate(invoiceDate, paymentDueDay) {
  if (!isIsoDate(invoiceDate)) return null;
  const day = normalizePaymentDueDay(paymentDueDay);
  if (day == null) return null;

  const [y, m, d] = String(invoiceDate).split('-').map(Number);
  const candidateThisMonth = formatUtcYmd(y, m - 1, day);
  if (candidateThisMonth >= invoiceDate) return candidateThisMonth;

  const nextMonthIndex = m; // 0-based next month when m is 1-based
  const nextYear = y + Math.floor(nextMonthIndex / 12);
  const nextMonth0 = nextMonthIndex % 12;
  return formatUtcYmd(nextYear, nextMonth0, day);
}

export function ordinalDueDayLabel(day) {
  const n = normalizePaymentDueDay(day);
  if (n == null) return null;
  const mod100 = n % 100;
  const suffix = mod100 >= 11 && mod100 <= 13
    ? 'th'
    : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${suffix}`;
}

/** Calendar day after isoDate (YYYY-MM-DD). */
export function addOneCalendarDay(isoDate) {
  if (!isIsoDate(isoDate)) return null;
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

/**
 * Next installment due date after a collection payment.
 * Uses BM payment_due_day; starts searching from the day after paymentDate
 * so a payment on the due day rolls to the following cycle.
 */
export function nextInstallmentDueAfterPayment(paymentDate, paymentDueDay) {
  const start = addOneCalendarDay(paymentDate);
  if (!start) return null;
  return nextPaymentDueDate(start, paymentDueDay);
}
