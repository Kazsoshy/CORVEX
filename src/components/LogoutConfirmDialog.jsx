import { useEffect } from 'react';
import { useI18n } from '../i18n/I18nProvider.jsx';

export function LogoutConfirmDialog({ isOpen, onConfirm, onCancel }) {
  const { t } = useI18n();

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onCancel();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  return (
    <div className="modal-overlay modal-overlay--elevated" role="dialog" aria-modal="true" aria-labelledby="logout-dialog-title">
      <div className="modal-content">
        <div className="modal-header">
          <h3 id="logout-dialog-title">{t('logout.title')}</h3>
        </div>
        <p className="muted modal-confirm-copy">{t('logout.body')}</p>
        <div className="modal-actions">
          <button className="button secondary" type="button" onClick={onCancel}>{t('action.no')}</button>
          <button className="button danger" type="button" onClick={onConfirm}>{t('action.yes')}</button>
        </div>
      </div>
    </div>
  );
}
