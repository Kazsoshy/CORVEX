import { useEffect, useState } from 'react';
import { Accessibility, Bell, Briefcase, CreditCard, Languages, Palette } from 'lucide-react';
import { StatusBadge } from '../StatusBadge';
import {
  desktopNotificationSupport,
  enableDesktopNotifications,
  notifyDesktop,
  playToastSound,
} from '../../settings/feedback.js';
import {
  SIDEBAR_EVENT,
  WORKSPACE_FIELDS,
  isSidebarCollapsedPref,
  setSidebarCollapsedPref,
} from '../../settings/preferences.js';
import { usePreferences } from '../../settings/PreferencesProvider.jsx';
import { confirmAction } from './confirmAction.jsx';
import { LANGUAGE_OPTIONS } from '../../i18n/languages.js';
import { useI18n } from '../../i18n/I18nProvider.jsx';

const TAB_DEFS = [
  { id: 'language', labelKey: 'settings.tab.language', detailKey: 'settings.tab.language.detail', icon: Languages },
  { id: 'accessibility', labelKey: 'settings.tab.accessibility', detailKey: 'settings.tab.accessibility.detail', icon: Accessibility },
  { id: 'appearance', labelKey: 'settings.tab.appearance', detailKey: 'settings.tab.appearance.detail', icon: Palette },
  { id: 'notifications', labelKey: 'settings.tab.notifications', detailKey: 'settings.tab.notifications.detail', icon: Bell },
];

const PAYMENT_OPTION_TAB = {
  id: 'payment',
  labelKey: 'settings.tab.payment',
  detailKey: 'settings.tab.payment.detail',
  icon: CreditCard,
};

const WORKSPACE_TAB = {
  id: 'workspace',
  labelKey: 'settings.tab.workspace',
  detailKey: 'settings.tab.workspace.detail',
  icon: Briefcase,
};

function SettingToggle({ checked, onChange, label, detail, inline = false }) {
  return (
    <label className={inline ? 'settings-switch settings-switch-inline' : 'settings-switch'}>
      <span>
        <strong>{label}</strong>
        {detail ? <small>{detail}</small> : null}
      </span>
      <span className="settings-switch-control">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span className="settings-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
}

function SettingChoice({ name, label, value, options, onChange, hint, variant = 'segment' }) {
  return (
    <fieldset className="settings-field">
      <legend>{label}</legend>
      {hint ? <p className="settings-hint">{hint}</p> : null}
      <div className={`settings-choice settings-choice-${variant}`}>
        {options.map((option) => {
          const selected = value === option.value;
          return (
            <label key={String(option.value)} className={selected ? 'settings-choice-btn active' : 'settings-choice-btn'}>
              <input
                type="radio"
                name={name}
                value={String(option.value)}
                checked={selected}
                onChange={() => onChange(option.value)}
              />
              {variant === 'theme' ? (
                <span className={`settings-swatch settings-swatch-${option.value}`} aria-hidden="true">
                  <span className="settings-swatch-side" />
                  <span className="settings-swatch-main"><span /><span /></span>
                </span>
              ) : null}
              {variant === 'scale' ? (
                <span className="settings-scale-mark" style={{ fontSize: option.mark }} aria-hidden="true">A</span>
              ) : null}
              <span>
                <strong>{option.label}</strong>
                {option.detail ? <small>{option.detail}</small> : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function SettingsCard({ title, description, children, footer }) {
  return (
    <section className="settings-card">
      <header>
        <h4>{title}</h4>
        {description ? <p>{description}</p> : null}
      </header>
      <div className="settings-card-body">{children}</div>
      {footer ? <div className="settings-card-footer">{footer}</div> : null}
    </section>
  );
}

function AccessibilityPreview() {
  const { t } = useI18n();
  const [sampleOn, setSampleOn] = useState(true);
  return (
    <aside className="settings-preview" aria-label={t('settings.preview.ariaLabel')}>
      <div className="settings-preview-top">
        <span className="settings-preview-dots" aria-hidden="true"><i /><i /><i /></span>
        <h4>{t('settings.preview.title')}</h4>
      </div>
      <div className="settings-preview-body">
        <div className="settings-preview-copy">
          <p>{t('settings.preview.sampleText')}</p>
          <p>
            <a href="#accessibility-preview" onClick={(event) => event.preventDefault()}>{t('settings.preview.sampleLink')}</a>
          </p>
        </div>
        <div className="settings-preview-controls">
          <div className="settings-preview-row">
            <button className="button" type="button">{t('settings.preview.sampleButton')}</button>
            <SettingToggle inline checked={sampleOn} onChange={setSampleOn} label={t('settings.preview.sampleSwitch')} />
          </div>
          <div className="settings-preview-row">
            <StatusBadge status="Active" />
            <StatusBadge status="Pending" />
            <StatusBadge status="Overdue" />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="settings-focus-sample">{t('settings.preview.focusLabel')}</label>
            <input id="settings-focus-sample" type="text" placeholder={t('settings.preview.focusPlaceholder')} />
          </div>
        </div>
      </div>
    </aside>
  );
}

export function UserSettingsPanel({
  role = 'personal',
  showToast,
  children,
  paymentOption = null,
  embedded = false,
}) {
  const { prefs, update, resetGroup } = usePreferences();
  const { t, language, setLanguage } = useI18n();
  const fields = WORKSPACE_FIELDS[role] || [];
  const hasWorkspace = fields.length > 0 || Boolean(children);
  const hasPaymentOption = Boolean(paymentOption);
  const tabs = [
    ...TAB_DEFS,
    ...(hasPaymentOption ? [PAYMENT_OPTION_TAB] : []),
    ...(hasWorkspace ? [WORKSPACE_TAB] : []),
  ].map((tab) => ({
    ...tab,
    label: t(tab.labelKey),
    detail: t(tab.detailKey),
  }));
  const [section, setSection] = useState('language');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(isSidebarCollapsedPref);
  const [notificationPermission, setNotificationPermission] = useState(desktopNotificationSupport);

  const confirmRestore = async (label, apply) => {
    const confirmed = await confirmAction({
      title: 'Restore defaults',
      message: `This resets your saved ${label} on this device.`,
      confirmLabel: 'Restore defaults',
    });
    if (confirmed) apply();
  };

  useEffect(() => {
    const onSidebar = (event) => setSidebarCollapsed(Boolean(event.detail));
    window.addEventListener(SIDEBAR_EVENT, onSidebar);
    return () => window.removeEventListener(SIDEBAR_EVENT, onSidebar);
  }, []);

  const active = tabs.some((tab) => tab.id === section) ? section : 'language';
  const activeTab = tabs.find((tab) => tab.id === active) || tabs[0];
  const motionReduced = typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === '1';
  const themeName = typeof document !== 'undefined' ? document.documentElement.dataset.theme : 'light';
  const currentLanguageMeta = LANGUAGE_OPTIONS.find((item) => item.code === language) || LANGUAGE_OPTIONS[0];

  const selectLanguage = (code) => {
    setLanguage(code);
    showToast?.(t('settings.language.toast'), 'success');
  };

  const onTabKeyDown = (event) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const current = tabs.findIndex((tab) => tab.id === active);
    const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    const next = tabs[(current + direction + tabs.length) % tabs.length];
    setSection(next.id);
    document.getElementById(`settings-tab-${next.id}`)?.focus();
  };

  const setDesktop = async (checked) => {
    if (!checked) {
      update({ desktopNotifications: false });
      return;
    }
    const result = await enableDesktopNotifications();
    setNotificationPermission(result);
    if (result !== 'granted') {
      update({ desktopNotifications: false });
      const message = result === 'unsupported'
        ? t('settings.notifications.toast.unsupported')
        : t('settings.notifications.toast.blocked');
      showToast?.(message, 'error');
      return;
    }
    update({ desktopNotifications: true });
    notifyDesktop('CORVEX', t('settings.notifications.toast.enabled'));
    showToast?.(t('settings.notifications.toast.enabled'), 'success');
  };

  const shell = (
      <div className="settings-shell">
        <div className="settings-nav" role="tablist" aria-label={t('settings.nav.ariaLabel')} aria-orientation="vertical" onKeyDown={onTabKeyDown}>
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = active === tab.id;
            return (
              <button
                key={tab.id}
                id={`settings-tab-${tab.id}`}
                className={selected ? 'settings-nav-btn active' : 'settings-nav-btn'}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`settings-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setSection(tab.id)}
              >
                <span className="settings-nav-icon" aria-hidden="true"><Icon strokeWidth={1.75} /></span>
                <span>
                  <strong>{tab.label}</strong>
                  <small>{tab.detail}</small>
                </span>
              </button>
            );
          })}
        </div>

        <div className="settings-stage" role="tabpanel" id={`settings-panel-${active}`} aria-labelledby={`settings-tab-${active}`}>
          <div className="settings-stage-head">
            <h3>{activeTab.label}</h3>
            <p className="muted">{activeTab.detail}</p>
          </div>

          {active === 'language' ? (
            <SettingsCard
              title={t('settings.language.cardTitle')}
              description={t('settings.language.cardDescription')}
              footer={(
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => {
                    resetGroup('language');
                    showToast?.(t('settings.language.toast'), 'success');
                  }}
                >
                  {t('settings.language.restore')}
                </button>
              )}
            >
              <div className="language-current-pill" role="status">
                <span className="muted">{t('settings.language.current')}</span>
                <strong>{t(`settings.language.option.${currentLanguageMeta.code}`)}</strong>
                <span className="language-code-chip">{currentLanguageMeta.shortLabel}</span>
              </div>
              <fieldset className="settings-field">
                <legend>{t('settings.language.title')}</legend>
                <p className="settings-hint">{t('settings.language.applies')}</p>
                <div className="language-option-grid" role="radiogroup" aria-label={t('settings.language.title')}>
                  {LANGUAGE_OPTIONS.map((option) => {
                    const selected = language === option.code;
                    return (
                      <label
                        key={option.code}
                        className={selected ? 'language-option-card is-selected' : 'language-option-card'}
                      >
                        <input
                          type="radio"
                          name="corvex-display-language"
                          value={option.code}
                          checked={selected}
                          onChange={() => selectLanguage(option.code)}
                        />
                        <span className="language-option-card__code" aria-hidden="true">{option.shortLabel}</span>
                        <span className="language-option-card__copy">
                          <strong>{t(`settings.language.option.${option.code}`)}</strong>
                          <small>{t(`settings.language.option.${option.code}.detail`)}</small>
                        </span>
                        {selected ? (
                          <span className="language-option-card__check" aria-hidden="true">✓</span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </SettingsCard>
          ) : null}

          {active === 'accessibility' ? (
            <div className="settings-stack">
              <AccessibilityPreview />
                <SettingsCard title={t('settings.a11y.reading.title')} description={t('settings.a11y.reading.description')}>
                  <SettingChoice
                    name="text-scale"
                    label={t('settings.a11y.textSize.label')}
                    variant="scale"
                    value={prefs.textScale}
                    onChange={(value) => update({ textScale: value })}
                    options={[
                      { value: 100, label: t('settings.a11y.textSize.default'), mark: '0.95rem' },
                      { value: 112, label: t('settings.a11y.textSize.large'), mark: '1.25rem' },
                      { value: 125, label: t('settings.a11y.textSize.larger'), mark: '1.55rem' },
                      { value: 150, label: t('settings.a11y.textSize.largest'), mark: '1.95rem' },
                    ]}
                  />
                  <SettingChoice
                    name="line-spacing"
                    label={t('settings.a11y.lineSpacing.label')}
                    value={prefs.lineSpacing}
                    onChange={(value) => update({ lineSpacing: value })}
                    options={[
                      { value: 'default', label: t('settings.a11y.lineSpacing.default') },
                      { value: 'relaxed', label: t('settings.a11y.lineSpacing.relaxed') },
                      { value: 'loose', label: t('settings.a11y.lineSpacing.loose') },
                    ]}
                  />
                  <SettingChoice
                    name="letter-spacing"
                    label={t('settings.a11y.letterSpacing.label')}
                    value={prefs.letterSpacing}
                    onChange={(value) => update({ letterSpacing: value })}
                    options={[
                      { value: 'default', label: t('settings.a11y.letterSpacing.default') },
                      { value: 'wide', label: t('settings.a11y.letterSpacing.wide') },
                    ]}
                  />
                  <SettingToggle
                    checked={prefs.readableFont}
                    onChange={(checked) => update({ readableFont: checked })}
                    label={t('settings.a11y.readableFont.label')}
                    detail={t('settings.a11y.readableFont.detail')}
                  />
                  <SettingToggle
                    checked={prefs.longerToasts}
                    onChange={(checked) => update({ longerToasts: checked })}
                    label={t('settings.a11y.longerToasts.label')}
                    detail={t('settings.a11y.longerToasts.detail')}
                  />
                  <SettingToggle
                    checked={prefs.readingGuide}
                    onChange={(checked) => update({ readingGuide: checked })}
                    label={t('settings.a11y.readingGuide.label')}
                    detail={t('settings.a11y.readingGuide.detail')}
                  />
                </SettingsCard>

                <SettingsCard title={t('settings.a11y.vision.title')} description={t('settings.a11y.vision.description')}>
                  <SettingToggle
                    checked={prefs.highContrast}
                    onChange={(checked) => update({ highContrast: checked })}
                    label={t('settings.a11y.highContrast.label')}
                    detail={t('settings.a11y.highContrast.detail')}
                  />
                  <SettingToggle
                    checked={prefs.underlineLinks}
                    onChange={(checked) => update({ underlineLinks: checked })}
                    label={t('settings.a11y.underlineLinks.label')}
                    detail={t('settings.a11y.underlineLinks.detail')}
                  />
                  <SettingChoice
                    name="color-palette"
                    label={t('settings.a11y.statusColors.label')}
                    value={prefs.colorPalette}
                    onChange={(value) => update({ colorPalette: value })}
                    hint={t('settings.a11y.statusColors.hint')}
                    options={[
                      { value: 'standard', label: t('settings.a11y.statusColors.standard') },
                      { value: 'colorblind', label: t('settings.a11y.statusColors.colorblind') },
                    ]}
                  />
                </SettingsCard>

                <SettingsCard title={t('settings.a11y.interaction.title')} description={t('settings.a11y.interaction.description')}>
                  <SettingToggle
                    checked={prefs.strongFocus}
                    onChange={(checked) => update({ strongFocus: checked })}
                    label={t('settings.a11y.strongFocus.label')}
                    detail={t('settings.a11y.strongFocus.detail')}
                  />
                  <SettingToggle
                    checked={prefs.largeTargets}
                    onChange={(checked) => update({ largeTargets: checked })}
                    label={t('settings.a11y.largeTargets.label')}
                    detail={t('settings.a11y.largeTargets.detail')}
                  />
                  <SettingChoice
                    name="reduce-motion"
                    label={t('settings.a11y.motion.label')}
                    hint={motionReduced ? t('settings.a11y.motion.hintReduced') : t('settings.a11y.motion.hintAllowed')}
                    value={prefs.reduceMotion}
                    onChange={(value) => update({ reduceMotion: value })}
                    options={[
                      { value: 'system', label: t('settings.a11y.motion.matchDevice') },
                      { value: 'on', label: t('settings.a11y.motion.reduce') },
                      { value: 'off', label: t('settings.a11y.motion.allow') },
                    ]}
                  />
                </SettingsCard>

                <aside className="settings-note">
                  <strong>{t('settings.a11y.keyboard.title')}</strong>
                  <p>{t('settings.a11y.keyboard.body')}</p>
                  <div className="settings-keys">
                    <span><kbd>?</kbd> {t('settings.a11y.keyboard.shortcuts')}</span>
                    <span><kbd>/</kbd> {t('settings.a11y.keyboard.search')}</span>
                  </div>
                </aside>
                <div className="settings-actions">
                  <button className="button secondary" type="button" onClick={() => confirmRestore('accessibility settings', () => resetGroup('accessibility'))}>
                    {t('settings.a11y.restore')}
                  </button>
                </div>
            </div>
          ) : null}

          {active === 'appearance' ? (
            <SettingsCard
              title={t('settings.appearance.display.title')}
              description={t('settings.appearance.display.description')}
              footer={(
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => confirmRestore('appearance settings', () => {
                    setSidebarCollapsed(false);
                    setSidebarCollapsedPref(false);
                    resetGroup('appearance');
                  })}
                >
                  {t('settings.appearance.restore')}
                </button>
              )}
            >
              <SettingChoice
                name="theme"
                label={t('settings.appearance.theme.label')}
                variant="theme"
                hint={
                  prefs.highContrast
                    ? t('settings.appearance.theme.highContrastOverride')
                    : (themeName === 'dark' ? t('settings.appearance.theme.usingDark') : t('settings.appearance.theme.usingLight'))
                }
                value={prefs.theme}
                onChange={(value) => update({ theme: value })}
                options={[
                  { value: 'system', label: t('settings.appearance.theme.matchDevice') },
                  { value: 'light', label: t('settings.appearance.theme.light') },
                  { value: 'dark', label: t('settings.appearance.theme.dark') },
                ]}
              />
              <SettingChoice
                name="density"
                label={t('settings.appearance.density.label')}
                variant="cards"
                value={prefs.density}
                onChange={(value) => update({ density: value })}
                options={[
                  {
                    value: 'comfortable',
                    label: t('settings.appearance.density.comfortable'),
                    detail: t('settings.appearance.density.comfortable.detail'),
                  },
                  {
                    value: 'compact',
                    label: t('settings.appearance.density.compact'),
                    detail: t('settings.appearance.density.compact.detail'),
                  },
                ]}
              />
              <SettingToggle
                checked={sidebarCollapsed}
                onChange={(checked) => {
                  setSidebarCollapsed(checked);
                  setSidebarCollapsedPref(checked);
                }}
                label={t('settings.appearance.sidebarCollapse.label')}
                detail={t('settings.appearance.sidebarCollapse.detail')}
              />
            </SettingsCard>
          ) : null}

          {active === 'notifications' ? (
            <SettingsCard
              title={t('settings.notifications.alerts.title')}
              description={t('settings.notifications.alerts.description')}
              footer={(
                <>
                  <button className="button secondary" type="button" onClick={() => playToastSound()}>
                    {t('settings.notifications.playSound')}
                  </button>
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => {
                      if (notificationPermission !== 'granted') {
                        showToast?.(t('settings.notifications.toast.enableFirst'), 'error');
                        return;
                      }
                      notifyDesktop('CORVEX', t('settings.notifications.test.body'));
                      showToast?.(t('settings.notifications.toast.testSent'), 'success');
                    }}
                  >
                    {t('settings.notifications.sendTest')}
                  </button>
                  <button className="button ghost" type="button" onClick={() => confirmRestore('notification settings', () => resetGroup('notifications'))}>
                    {t('settings.notifications.restore')}
                  </button>
                </>
              )}
            >
              <SettingToggle
                checked={prefs.toastSound}
                onChange={(checked) => update({ toastSound: checked })}
                label={t('settings.notifications.toastSound.label')}
                detail={t('settings.notifications.toastSound.detail')}
              />
              <SettingToggle
                checked={prefs.desktopNotifications}
                onChange={setDesktop}
                label={t('settings.notifications.desktop.label')}
                detail={permissionDetail(notificationPermission, t)}
              />
            </SettingsCard>
          ) : null}

          {active === 'payment' && paymentOption ? (
            <div className="settings-payment-option">{paymentOption}</div>
          ) : null}

          {active === 'workspace' ? (
            <>
              {fields.length ? (
                <SettingsCard
                  title={t('settings.workspace.thisRole.title')}
                  description={t('settings.workspace.thisRole.description')}
                  footer={(
                    <button className="button secondary" type="button" onClick={() => confirmRestore('workspace settings', () => resetGroup('workspace'))}>
                      {t('settings.workspace.restore')}
                    </button>
                  )}
                >
                  {fields.map((field) => (
                    <SettingToggle
                      key={field.key}
                      checked={Boolean(prefs[field.key])}
                      onChange={(checked) => update({ [field.key]: checked })}
                      label={t(`settings.workspace.field.${field.key}.label`)}
                      detail={t(`settings.workspace.field.${field.key}.detail`)}
                    />
                  ))}
                </SettingsCard>
              ) : null}
              {children ? (
                <section className="settings-card">
                  <header>
                    <h4>{t('settings.workspace.actions')}</h4>
                  </header>
                  <div className="settings-card-body">{children}</div>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
  );

  if (embedded) return shell;

  return (
    <div className="page settings-page">
      <header className="settings-hero">
        <div>
          <p className="settings-kicker">{t('settings.hero.kicker')}</p>
          <h2>{t('settings.hero.title')}</h2>
          <p className="muted">{t('settings.hero.subtitle')}</p>
        </div>
        <div className="settings-hero-meta">
          <span className="settings-pill">{t('settings.pill.device')}</span>
          <span className="settings-pill">{t('settings.pill.immediate')}</span>
        </div>
      </header>
      {shell}
    </div>
  );
}

function permissionDetail(permission, t) {
  if (permission === 'granted') return t('settings.notifications.permission.granted');
  if (permission === 'denied') return t('settings.notifications.permission.denied');
  if (permission === 'unsupported') return t('settings.notifications.permission.unsupported');
  return t('settings.notifications.permission.prompt');
}
