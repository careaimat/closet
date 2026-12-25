import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Unlink, X } from 'lucide-react';
import { isAppsScriptUrl, maskApiUrl } from '../lib/cloudSync.ts';
import type { CloudConfig, SyncStatus } from '../types/closet.ts';

interface ConnectCloudModalProps {
  config: CloudConfig | null;
  initialApiUrlHint: string | null;
  syncStatus: SyncStatus;
  syncError: string | null;
  pendingCount: number;
  lastSyncedAt: string | null;
  isTelegram: boolean;
  onConnect: (apiUrl: string, passphrase: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
  onToggleStyleMode?: () => void;
  onDisconnect: () => void;
  onClose: () => void;
}

function formatSyncTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

export function ConnectCloudModal({
  config,
  initialApiUrlHint,
  syncStatus,
  syncError,
  pendingCount,
  lastSyncedAt,
  isTelegram,
  onConnect,
  onSyncNow,
  onToggleStyleMode,
  onDisconnect,
  onClose,
}: ConnectCloudModalProps) {
  const [apiUrl, setApiUrl] = useState(config?.apiUrl ?? initialApiUrlHint ?? '');
  const [passphrase, setPassphrase] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.documentElement.classList.add('modal-open');
    document.body.classList.add('modal-open');
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.documentElement.classList.remove('modal-open');
      document.body.classList.remove('modal-open');
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      prevFocused?.focus?.();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const trimmed = apiUrl.trim();
    if (!isAppsScriptUrl(trimmed)) {
      setLocalError('Paste your deployed Google Apps Script Web App URL (https://script.google.com/…).');
      return;
    }
    if (!passphrase.trim()) {
      setLocalError('Enter your personal passphrase.');
      return;
    }
    setSubmitting(true);
    try {
      await onConnect(trimmed, passphrase);
      setPassphrase('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to connect');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSync = async () => {
    setLocalError(null);
    setSubmitting(true);
    try {
      await onSyncNow();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cloud-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-dialog-title"
      >
        <div className="detail-top-bar" style={{ marginBottom: 16 }}>
          <span className="detail-breadcrumb">Private cloud sync</span>
          <button
            ref={closeBtnRef}
            type="button"
            className="detail-close-btn"
            aria-label="Close cloud sync dialog"
            onClick={onClose}
          >
            <X size={18} strokeWidth={1.4} />
          </button>
        </div>

        <h2 id="cloud-dialog-title" className="item-title" style={{ fontSize: 30, marginBottom: 8 }}>
          {config ? 'Connected to Google' : 'Connect your closet'}
        </h2>

        {!config ? (
          <>
            <p className="cloud-intro">
              {isTelegram
                ? 'Open this Mini App with your ?api= endpoint to sign in automatically via Telegram, or unlock once with your passphrase below.'
                : 'Your garments and cutouts stay strictly in your own Google Sheet and private Drive folder. Nothing is stored on any third-party server.'}
            </p>

            <form className="edit-form" onSubmit={handleSubmit}>
              <div className="edit-field">
                <label htmlFor="cloud-api-url">Apps Script Web App URL</label>
                <input
                  id="cloud-api-url"
                  type="url"
                  placeholder="https://script.google.com/macros/s/…/exec"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  autoComplete="off"
                  required
                />
              </div>

              <div className="edit-field">
                <label htmlFor="cloud-passphrase">Personal passphrase</label>
                <input
                  id="cloud-passphrase"
                  type="password"
                  placeholder="Enter APP_PASSPHRASE"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>

              {(localError || syncError) && (
                <p className="cloud-error" role="alert">
                  {localError ?? syncError}
                </p>
              )}

              <button
                type="submit"
                className="primary-action-btn"
                disabled={submitting}
                style={{ marginTop: 6 }}
              >
                {submitting ? 'Connecting…' : 'Connect & sync'}
              </button>
            </form>

            <p className="cloud-footnote">
              Manual guide: <code>backend/SETUP.md</code> · 1-prompt AI agent setup: <code>ONBOARDING_PROMPT.md</code>. Adding clothes runs through the local Antigravity skill so this app stays lightweight.
            </p>
          </>
        ) : (
          <>
            <p className="cloud-intro">
              Synced via private Google Sheets &amp; Drive with IndexedDB image caching for instant mobile loads.
            </p>

            <dl className="metadata-ledger" style={{ marginBottom: 16 }}>
              <div className="ledger-row">
                <dt>Endpoint</dt>
                <dd className="tabular">{maskApiUrl(config.apiUrl)}</dd>
              </div>
              <div className="ledger-row">
                <dt>Auth mode</dt>
                <dd>{config.authMode === 'telegram' ? 'Telegram Mini App' : 'Passphrase session'}</dd>
              </div>
              <div className="ledger-row">
                <dt>Styling</dt>
                <dd>
                  <button
                    type="button"
                    className="piece-text-link"
                    onClick={() => onToggleStyleMode?.()}
                  >
                    {config.styleMode === 'queue' ? 'Personal agent queue' : 'Instant AI (default)'}
                  </button>
                </dd>
              </div>
              <div className="ledger-row">
                <dt>Status</dt>
                <dd className="tabular">
                  {syncStatus === 'syncing'
                    ? 'Syncing…'
                    : syncStatus === 'offline'
                      ? 'Offline'
                      : syncStatus === 'error'
                        ? 'Needs attention'
                        : 'Synced'}
                  {lastSyncedAt ? ` · ${formatSyncTime(lastSyncedAt)}` : ''}
                </dd>
              </div>
              <div className="ledger-row">
                <dt>Queued writes</dt>
                <dd className="tabular">{pendingCount}</dd>
              </div>
            </dl>

            {(localError || syncError) && (
              <p className="cloud-error" role="alert" style={{ marginBottom: 14 }}>
                {localError ?? syncError}
              </p>
            )}

            <div className="detail-actions" style={{ paddingTop: 4 }}>
              <button
                type="button"
                className="primary-action-btn"
                disabled={submitting}
                onClick={handleSync}
              >
                <RefreshCw size={14} strokeWidth={1.5} />
                <span>{submitting ? 'Syncing…' : 'Sync now'}</span>
              </button>
              <button
                type="button"
                className="secondary-action-btn"
                style={{ width: '100%', height: 40 }}
                onClick={onDisconnect}
              >
                <Unlink size={13.5} strokeWidth={1.4} />
                <span>Lock &amp; disconnect</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
