import { isValidElement } from 'react';
import {
  AlertCircle,
  BarChart3,
  BellOff,
  Building2,
  CalendarOff,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  FileQuestion,
  History,
  ImageOff,
  Inbox,
  MapPinOff,
  PackageOpen,
  ReceiptText,
  SearchX,
  ShieldAlert,
  ShoppingBag,
  Users,
  Wallet,
} from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider.jsx';

const ICON_PRESETS = {
  schedule: { Icon: CalendarOff, tone: 'default' },
  map: { Icon: MapPinOff, tone: 'default' },
  search: { Icon: SearchX, tone: 'default' },
  notifications: { Icon: BellOff, tone: 'default' },
  customers: { Icon: Users, tone: 'default' },
  payments: { Icon: Wallet, tone: 'default' },
  receipts: { Icon: ReceiptText, tone: 'default' },
  inventory: { Icon: PackageOpen, tone: 'default' },
  sales: { Icon: ShoppingBag, tone: 'default' },
  reports: { Icon: ClipboardList, tone: 'default' },
  chart: { Icon: BarChart3, tone: 'default' },
  approvals: { Icon: ClipboardCheck, tone: 'default' },
  branch: { Icon: Building2, tone: 'default' },
  audit: { Icon: History, tone: 'default' },
  security: { Icon: ShieldAlert, tone: 'default' },
  proof: { Icon: ImageOff, tone: 'default' },
  success: { Icon: CheckCircle2, tone: 'success' },
  error: { Icon: AlertCircle, tone: 'danger' },
  notFound: { Icon: FileQuestion, tone: 'default' },
  inbox: { Icon: Inbox, tone: 'default' },
};

function inferIconPreset(title, description) {
  const rawTitle = String(title || '').toLowerCase();
  const rawDesc = String(description || '').toLowerCase();
  const text = `${rawTitle} ${rawDesc}`;

  if (/\b(failed|could not load|unable to load|unavailable|invalid|error)\b/.test(rawTitle)) {
    return ICON_PRESETS.error;
  }
  if (/\b(page not found|not found)\b/.test(rawTitle)) {
    return ICON_PRESETS.notFound;
  }
  if (/\b(notification|notifications)\b/.test(text)) {
    return ICON_PRESETS.notifications;
  }
  if (
    /\b(no overdue|no past-due|all accounts current|no exceptions|no coaching flags|no missed spot cash|no special concerns|no risk findings|all clear)\b/.test(
      text
    )
  ) {
    return ICON_PRESETS.success;
  }
  if (/\b(map pin|map pins|coordinates|latitude|longitude|map view)\b/.test(text)) {
    return ICON_PRESETS.map;
  }
  if (/\b(proof uploaded|qr uploaded|no image)\b/.test(text)) {
    return ICON_PRESETS.proof;
  }
  if (/\b(security|health data|permission)\b/.test(text)) {
    return ICON_PRESETS.security;
  }
  if (/\b(audit|revision trail|history|log|logs)\b/.test(rawTitle)) {
    return ICON_PRESETS.audit;
  }
  if (
    /\b(area assigned|areas|territory|territories|schedule|work date|visit|visits|leave|cover|promise|promises|coverage|canvass|date range)\b/.test(
      text
    )
  ) {
    return ICON_PRESETS.schedule;
  }
  if (/\b(approval|approvals|pending review|investigation|credit review|queue|request|requests)\b/.test(text)) {
    return ICON_PRESETS.approvals;
  }
  if (/\b(receipt|receipts|invoice|invoices|statement|statements|settlement)\b/.test(rawTitle)) {
    return ICON_PRESETS.receipts;
  }
  if (/\b(payment|payments|collection|collections|spot cash|credit|balance|balances)\b/.test(rawTitle)) {
    return ICON_PRESETS.payments;
  }
  if (/\b(sales|sale|line item|line items)\b/.test(rawTitle)) {
    return ICON_PRESETS.sales;
  }
  if (
    /\b(inventory|stock|product|products|transfer|transfers|restock|restocks|movement|movements|supplier|suppliers|categor|warehouse|no lines)\b/.test(
      text
    )
  ) {
    return ICON_PRESETS.inventory;
  }
  if (/\b(score|scores|saw|chart|trend|trends|analytics|distribution|selected period|data recorded)\b/.test(text)) {
    return ICON_PRESETS.chart;
  }
  if (/\b(field report|field reports|field progress|operational|report|reports|performance)\b/.test(text)) {
    return ICON_PRESETS.reports;
  }
  if (/\b(customer|customers|collector|collectors|sales agent|sales agents|staff|performer|performers|user|users|account|accounts)\b/.test(rawTitle)) {
    return ICON_PRESETS.customers;
  }
  if (/\b(branch|branches)\b/.test(rawTitle)) {
    return ICON_PRESETS.branch;
  }
  if (/\b(match|matches|matching|filter|filters|search|adjust your)\b/.test(text)) {
    return ICON_PRESETS.search;
  }
  return ICON_PRESETS.inbox;
}

function renderEmptyIcon(icon, title, description, compact) {
  const iconSize = compact ? 18 : 22;

  if (isValidElement(icon)) {
    return { node: icon, tone: 'default' };
  }
  if (typeof icon === 'function' || (typeof icon === 'object' && icon !== null && icon.$$typeof)) {
    const CustomIcon = icon;
    return { node: <CustomIcon size={iconSize} strokeWidth={1.75} />, tone: 'default' };
  }
  const preset =
    (typeof icon === 'string' && ICON_PRESETS[icon]) || inferIconPreset(title, description);
  const IconComp = preset.Icon;
  return {
    node: <IconComp size={iconSize} strokeWidth={1.75} />,
    tone: preset.tone,
  };
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  icon,
  compact = false,
  className = '',
}) {
  const { tu } = useI18n();
  const { node: iconNode, tone } = renderEmptyIcon(icon, title, description, compact);
  const toneClass = tone && tone !== 'default' ? ` empty-state__icon--${tone}` : '';

  if (compact) {
    return (
      <div className={`empty-state-inline${className ? ` ${className}` : ''}`}>
        <span className={`empty-state__icon empty-state__icon--sm${toneClass}`} aria-hidden="true">
          {iconNode}
        </span>
        <div className="empty-state-inline__body">
          {title ? <p className="empty-state-inline__title">{tu(title)}</p> : null}
          {description ? <p className="empty-state-inline__desc muted">{tu(description)}</p> : null}
        </div>
        {actionLabel && onAction ? (
          <button className="button secondary" type="button" onClick={onAction}>
            {tu(actionLabel)}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <section className={`panel empty-state empty-state-centered${className ? ` ${className}` : ''}`}>
      <span className={`empty-state__icon${toneClass}`} aria-hidden="true">
        {iconNode}
      </span>
      <h3>{tu(title)}</h3>
      {description ? <p className="muted">{tu(description)}</p> : null}
      {actionLabel && onAction ? (
        <button className="button" type="button" onClick={onAction}>
          {tu(actionLabel)}
        </button>
      ) : null}
    </section>
  );
}
