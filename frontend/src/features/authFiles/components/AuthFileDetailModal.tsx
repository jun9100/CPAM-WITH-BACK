import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import type { AuthFileItem } from '@/types';
import {
  getAuthFileNote,
  getAuthFilePriority,
  getAuthFileStatusMessage,
} from '@/features/authFiles/constants';
import styles from '@/pages/AuthFilesPage.module.scss';

export type AuthFileDetailModalProps = {
  open: boolean;
  file: AuthFileItem | null;
  onClose: () => void;
  onCopyText: (text: string) => void;
};

export function AuthFileDetailModal({ open, file, onClose, onCopyText }: AuthFileDetailModalProps) {
  const { t } = useTranslation();
  const note = file ? getAuthFileNote(file) : '';
  const priority = file ? getAuthFilePriority(file) : undefined;
  const statusMessage = file ? getAuthFileStatusMessage(file) : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={file?.name || t('auth_files.title_section')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            onClick={() => {
              if (!file) return;
              const text = JSON.stringify(file, null, 2);
              onCopyText(text);
            }}
          >
            {t('common.copy')}
          </Button>
        </>
      }
    >
      {file && (
        <div className={styles.detailContent}>
          <div className={styles.detailSummary}>
            <div className={styles.detailField}>
              <span className={styles.detailLabel}>{t('auth_files.detail_type')}</span>
              <span className={styles.detailValue}>{String(file.type || '-')}</span>
            </div>
            <div className={styles.detailField}>
              <span className={styles.detailLabel}>{t('auth_files.detail_provider')}</span>
              <span className={styles.detailValue}>{String(file.provider || '-')}</span>
            </div>
            <div className={styles.detailField}>
              <span className={styles.detailLabel}>{t('auth_files.detail_status')}</span>
              <span className={styles.detailValue}>{statusMessage || '-'}</span>
            </div>
            <div className={styles.detailField}>
              <span className={styles.detailLabel}>{t('auth_files.detail_priority')}</span>
              <span className={styles.detailValue}>{priority ?? '-'}</span>
            </div>
            <div className={styles.detailField}>
              <span className={styles.detailLabel}>{t('auth_files.note_label')}</span>
              <span className={styles.detailValue}>{note || '-'}</span>
            </div>
          </div>
          <pre className={styles.jsonContent}>{JSON.stringify(file, null, 2)}</pre>
        </div>
      )}
    </Modal>
  );
}
