/** URL helpers for BM Field Map and OM Network Map filter state. */

export const BM_VIEWS = new Set(['customers', 'routes', 'coverage']);
export const OM_VIEWS = new Set(['coverage', 'risk']);

const STANDING_TO_URL = {
  all: 'all',
  Current: 'current',
  'Has Balance': 'balance',
  Overdue: 'overdue',
};

const URL_TO_STANDING = {
  all: 'all',
  current: 'Current',
  balance: 'Has Balance',
  overdue: 'Overdue',
};

export function standingToUrl(standing) {
  return STANDING_TO_URL[standing] || 'all';
}

export function standingFromUrl(value) {
  const key = String(value || 'all').toLowerCase();
  return URL_TO_STANDING[key] || 'all';
}

export function parseMapPageParams(searchParams, { role = 'bm' } = {}) {
  const views = role === 'om' ? OM_VIEWS : BM_VIEWS;
  const rawView = String(searchParams.get('view') || '').toLowerCase();
  const view = views.has(rawView) ? rawView : null;
  const staff = searchParams.get('staff') || 'all';
  const standing = standingFromUrl(searchParams.get('standing'));
  const branchRaw = searchParams.get('branch');
  const branch = !branchRaw || branchRaw === 'all' ? 'all' : String(branchRaw);
  const q = searchParams.get('q') || '';
  const pageRaw = Number(searchParams.get('page'));
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
  const customer = searchParams.get('customer')
    || searchParams.get('customerId')
    || searchParams.get('customer_id')
    || '';
  const missing = searchParams.get('missing') === '1' || searchParams.get('missing') === 'true';
  const sort = searchParams.get('sort') || '';
  const sortDirRaw = String(searchParams.get('sortDir') || searchParams.get('dir') || '').toLowerCase();
  const sortDir = sortDirRaw === 'asc' || sortDirRaw === 'desc' ? sortDirRaw : '';
  return {
    view,
    staff: staff === '' ? 'all' : staff,
    standing,
    branch,
    q,
    page,
    customer,
    missing,
    sort,
    sortDir,
  };
}

/**
 * Build a URLSearchParams patch for map filters.
 * Omits defaults (view default handled by caller, staff=all, standing=all, branch=all, q='', page=1).
 */
export function buildMapPageSearchParams(current, next, { role = 'bm', defaultView } = {}) {
  const params = new URLSearchParams(current instanceof URLSearchParams ? current : '');
  const merged = {
    view: next.view,
    staff: next.staff,
    standing: next.standing,
    branch: next.branch,
    q: next.q,
    page: next.page,
    customer: next.customer,
    sort: next.sort,
    sortDir: next.sortDir,
  };

  const views = role === 'om' ? OM_VIEWS : BM_VIEWS;
  if (merged.view != null && views.has(merged.view) && merged.view !== defaultView) {
    params.set('view', merged.view);
  } else if (merged.view != null && merged.view === defaultView) {
    params.delete('view');
  }

  if (merged.staff != null) {
    if (!merged.staff || merged.staff === 'all') params.delete('staff');
    else params.set('staff', String(merged.staff));
  }

  if (merged.standing != null) {
    const urlStanding = standingToUrl(merged.standing);
    if (urlStanding === 'all') params.delete('standing');
    else params.set('standing', urlStanding);
  }

  if (merged.branch != null) {
    if (!merged.branch || merged.branch === 'all') params.delete('branch');
    else params.set('branch', String(merged.branch));
  }

  if (merged.q != null) {
    const q = String(merged.q).trim();
    if (!q) params.delete('q');
    else params.set('q', q);
  }

  if (merged.page != null) {
    const page = Number(merged.page);
    if (!Number.isFinite(page) || page <= 1) params.delete('page');
    else params.set('page', String(Math.floor(page)));
  }

  if (merged.customer !== undefined) {
    if (!merged.customer) {
      params.delete('customer');
      params.delete('customerId');
      params.delete('customer_id');
    } else {
      params.set('customer', String(merged.customer));
      params.delete('customerId');
      params.delete('customer_id');
    }
  }

  if (merged.missing !== undefined) {
    if (merged.missing) params.set('missing', '1');
    else params.delete('missing');
  }

  if (merged.sort !== undefined) {
    if (!merged.sort) params.delete('sort');
    else params.set('sort', String(merged.sort));
  }

  if (merged.sortDir !== undefined) {
    if (!merged.sortDir || merged.sortDir === 'asc') params.delete('sortDir');
    else params.set('sortDir', String(merged.sortDir));
    params.delete('dir');
  }

  return params;
}

export const STANDING_CHIP_COLORS = {
  all: '#64748b',
  Current: '#153450',
  'Has Balance': '#d97706',
  Overdue: '#dc2626',
};
