import { usePreferences } from '../settings/PreferencesProvider.jsx';
import { useI18n } from '../i18n/I18nProvider.jsx';

const NEUTRAL_EXACT = new Set(['draft', 'disabled', 'n/a', '—', '-', 'na', 'logout', 'not yet created']);

const STATUS_MARKS = {
  success: '●',
  warning: '▲',
  danger: '■',
  info: '◆',
  neutral: '',
};

const ERROR_TERMS = [
  'inactive', 'cancelled', 'canceled', 'rejected', 'failed',
  'failure', 'critical', 'high', 'out of stock', 'out of balance', 'overdue', 'late',
  'offline', 'declined', 'denied', 'void', 'error', 'unpaid', 'unavailable', 'unreachable',
  'returned', 'reversed', 'degraded', 'deleted', 'locked', 'unauthorized',
  'blacklist', 'blacklisted',
];

const WARNING_TERMS = [
  'pending', 'processing', 'in progress', 'low stock', 'low', 'medium', 'warning',
  'submitted', 'awaiting', 'scheduled', 'rescheduled', 'delayed', 'partial', 'unread',
  'due', 'open', 'needs alignment', 'misaligned', 'investigating', 'archived', 'assigned',
  'incomplete', 'not started', 'needs attention', 'needs bm', 'needs decision', 'needs more info',
  'needs follow-up', 'follow-up', 'revision requested', 'promise to pay',
  'not configured', 'maintenance',
];

const SUCCESS_TERMS = [
  'active', 'available', 'completed', 'approved', 'success', 'successful',
  'sufficient', 'paid', 'collected', 'early settlement', 'early discount', 'delivered', 'resolved', 'synced', 'read', 'online',
  'posted', 'confirmed', 'accepted', 'clear', 'verified', 'current', 'healthy',
  'received', 'aligned', 'created', 'restored', 'unlocked', 'allowed', 'done',
  'reviewed', 'acknowledged', 'settled', 'operational', 'configured',
];

const INFO_TERMS = ['shipped', 'in transit', 'informational', 'info', 'updated', 'exported', 'imported', 'password', 'invitation sent'];

/**
 * Maps a status label to a semantic tone used for colored text.
 * Same status → same tone system-wide.
 */
export function getStatusTone(status) {
  const normalized = String(status ?? '').trim().toLowerCase();
  if (!normalized) return 'neutral';

  if (NEUTRAL_EXACT.has(normalized)) return 'neutral';
  if (normalized === 'never stocked') return 'info';
  if (normalized === 'out') return 'danger';
  if (normalized.includes('draft') || normalized.includes('archived') || normalized.includes('disabled')) {
    return 'neutral';
  }
  if (ERROR_TERMS.some(term => normalized.includes(term))) return 'danger';
  if (WARNING_TERMS.some(term => normalized.includes(term))) return 'warning';
  if (SUCCESS_TERMS.some(term => normalized.includes(term))) return 'success';
  if (INFO_TERMS.some(term => normalized.includes(term))) return 'info';
  return 'neutral';
}

export function getStatusTextClass(status) {
  return `status-text status-text-${getStatusTone(status)}`;
}

/**
 * Renders a consistent enterprise status indicator with both shape and text.
 * Avoids relying on color alone for accessibility and fast operational scanning.
 */
export function StatusBadge({ status, className = '', variant: _variant }) {
  const { prefs } = usePreferences();
  const { ts } = useI18n();
  if (status === null || status === undefined || status === '') return null;
  const tone = getStatusTone(status);
  const isColorblindOrHighContrast = prefs.colorPalette === 'colorblind' || prefs.highContrast;
  const mark = isColorblindOrHighContrast ? STATUS_MARKS[tone] : '';

  return (
    <span className={`status-badge-wrap ${getStatusTextClass(status)} ${className}`.trim()}>
      {mark ? (
        <span className="status-mark" aria-hidden="true">{mark} </span>
      ) : (
        <span className={`status-indicator-dot tone-${tone}`} aria-hidden="true" />
      )}
      <span className="status-label-text">{ts(status)}</span>
    </span>
  );
}
