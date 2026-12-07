/**
 * Manila date-range resolver for BM Reports (from/to/preset).
 * Caps span at 366 inclusive days; rejects future end and inverted ranges.
 */

const MANILA_TZ = 'Asia/Manila';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_INCLUSIVE_DAYS = 366;

export function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: MANILA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function parseIso(value) {
  const s = String(value || '').slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : null;
}

export function addManilaDays(iso, days) {
  const d = new Date(`${iso}T12:00:00+08:00`);
  d.setDate(d.getDate() + days);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: MANILA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/**
 * The same resolved range collapsed to "today" (previous = yesterday): the point-in-time view used for overdue
 * exposure on the BM dashboard and the Delinquency tab KPI strip.
 */
export function delinquencyAsOfToday(resolved) {
  const today = manilaToday();
  const previousEnd = addManilaDays(today, -1);
  return {
    ...resolved,
    start: today,
    end: today,
    previousStart: previousEnd,
    previousEnd,
    dayCount: 1,
  };
}

function mondayOf(iso) {
  const d = new Date(`${iso}T12:00:00+08:00`);
  const day = d.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  return addManilaDays(iso, offset);
}

function startOfMonth(iso) {
  return `${String(iso).slice(0, 7)}-01`;
}

function startOfQuarter(iso) {
  const month = Number(String(iso).slice(5, 7)) - 1;
  const qStart = Math.floor(month / 3) * 3;
  return `${String(iso).slice(0, 4)}-${String(qStart + 1).padStart(2, '0')}-01`;
}

function inclusiveDayCount(start, end) {
  const a = new Date(`${start}T12:00:00+08:00`).getTime();
  const b = new Date(`${end}T12:00:00+08:00`).getTime();
  return Math.floor((b - a) / 86400000) + 1;
}

function formatDisplay(iso) {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: MANILA_TZ,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${iso}T12:00:00+08:00`));
}

/**
 * @param {{ from?: string, to?: string, preset?: string, start_date?: string, end_date?: string }} input
 * @returns {{ start, end, preset, rangeLabel, displayRange, isToDate, dayCount, previousStart, previousEnd } | { error: string }}
 */
export function resolveReportsRange(input = {}) {
  const today = manilaToday();
  let preset = String(input.preset || input.range || '').toLowerCase().trim();
  let start = parseIso(input.from || input.start_date || input.startDate);
  let end = parseIso(input.to || input.end_date || input.endDate);

  if ((!start || !end) && preset && preset !== 'custom') {
    if (preset === 'last_7_days' || preset === 'last7days' || preset === 'last_7') {
      start = addManilaDays(today, -6);
      end = today;
      preset = 'last_7_days';
    } else if (preset === 'this_week' || preset === 'thisweek') {
      start = mondayOf(today);
      end = today;
      preset = 'this_week';
    } else if (preset === 'this_month' || preset === 'thismonth' || preset === 'month') {
      start = startOfMonth(today);
      end = today;
      preset = 'this_month';
    } else if (preset === 'last_month' || preset === 'lastmonth') {
      const thisMonthStart = startOfMonth(today);
      end = addManilaDays(thisMonthStart, -1);
      start = startOfMonth(end);
      preset = 'last_month';
    } else if (preset === 'this_quarter' || preset === 'thisquarter') {
      start = startOfQuarter(today);
      end = today;
      preset = 'this_quarter';
    } else if (preset === 'today') {
      start = today;
      end = today;
    } else {
      start = startOfMonth(today);
      end = today;
      preset = 'this_month';
    }
  }

  if (!start || !end) {
    start = startOfMonth(today);
    end = today;
    preset = 'this_month';
  } else if (!preset) {
    preset = 'custom';
  }

  if (!ISO_DATE_RE.test(start) || !ISO_DATE_RE.test(end)) {
    return { error: 'from and to must be valid dates (YYYY-MM-DD).' };
  }
  if (start > end) {
    return { error: 'from must be on or before to.' };
  }
  if (end > today) {
    return { error: 'End date cannot be in the future.' };
  }

  const dayCount = inclusiveDayCount(start, end);
  if (dayCount > MAX_INCLUSIVE_DAYS) {
    return { error: `Date range cannot exceed ${MAX_INCLUSIVE_DAYS} days.` };
  }

  const isToDate = end === today;
  const previousEnd = addManilaDays(start, -1);
  const previousStart = addManilaDays(previousEnd, -(dayCount - 1));

  // Same applicability as Staff Performance: WTD, MTD, or last full calendar month only.
  const weekStart = mondayOf(today);
  const monthStart = startOfMonth(today);
  const lastMonthEnd = addManilaDays(monthStart, -1);
  const lastMonthStart = startOfMonth(lastMonthEnd);
  let targetsApplicable = false;
  let targetsBucket = null;
  if (start === weekStart && end === today) {
    targetsApplicable = true;
    targetsBucket = 'week';
  } else if (start === monthStart && end === today) {
    targetsApplicable = true;
    targetsBucket = 'month';
  } else if (start === lastMonthStart && end === lastMonthEnd) {
    targetsApplicable = true;
    targetsBucket = 'month';
  }

  const presetLabel = {
    last_7_days: 'Last 7 Days',
    this_week: isToDate ? 'This Week (to date)' : 'This Week',
    this_month: isToDate ? 'This Month (to date)' : 'This Month',
    last_month: 'Last Month',
    this_quarter: isToDate ? 'This Quarter (to date)' : 'This Quarter',
    today: 'Today',
    custom: 'Custom Range',
  }[preset] || 'Custom Range';

  const displayRange = `${formatDisplay(start)} – ${formatDisplay(end)}${isToDate ? ' (to date)' : ''}`;

  return {
    start,
    end,
    preset,
    rangeLabel: preset === 'custom' ? displayRange : presetLabel,
    displayRange,
    isToDate,
    dayCount,
    previousStart,
    previousEnd,
    targetsApplicable,
    targetsBucket,
    targetsNote: targetsApplicable ? null : 'Targets apply to week and month views',
  };
}

/** Fill every Manila calendar day in [start, end] with amounts from rows keyed by day. */
export function buildDailySeries(start, end, rows, { amountKey = 'amount', target = null } = {}) {
  const lookup = new Map(
    (rows || []).map((r) => [String(r.day || r.date).slice(0, 10), Number(r[amountKey] ?? r.amount) || 0]),
  );
  const points = [];
  let cursor = start;
  while (cursor <= end) {
    const amount = lookup.get(cursor) || 0;
    const point = { day: cursor, amount };
    if (target != null && Number.isFinite(Number(target))) point.target = Number(target);
    points.push(point);
    cursor = addManilaDays(cursor, 1);
  }
  return points;
}
