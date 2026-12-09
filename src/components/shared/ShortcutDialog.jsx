import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n/I18nProvider.jsx';

export function ShortcutDialog({ open, onClose }) {
  const closeRef = useRef(null);
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return undefined;
    closeRef.current?.focus();
    return undefined;
  }, [open]);

  if (!open) return null;

  const shortcuts = [
    ['?', t('shortcuts.openClose')],
    ['/', t('shortcuts.focusSearch')],
    ['Esc', t('shortcuts.closeMenus')],
    ['Tab', t('shortcuts.skipContent')],
  ];

  return (
    <div className="shortcut-dialog-backdrop" onClick={onClose}>
      <div
        className="shortcut-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="settings-kicker">{t('shortcuts.kicker')}</p>
        <h3 id="shortcut-dialog-title">{t('shortcuts.title')}</h3>
        <ul className="shortcut-list">
          {shortcuts.map(([key, description]) => (
            <li key={key}>
              <kbd>{key}</kbd>
              <span>{description}</span>
            </li>
          ))}
        </ul>
        <div className="settings-actions">
          <button ref={closeRef} className="button" type="button" onClick={onClose}>{t('action.close')}</button>
        </div>
      </div>
    </div>
  );
}
