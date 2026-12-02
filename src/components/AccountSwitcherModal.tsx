import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, UserPlus, UserRound } from 'lucide-react';
import type { SavedProfile } from '../services/storage';

type AccountSwitcherModalProps = {
  open: boolean;
  profiles: SavedProfile[];
  activeUserId: string;
  busy: boolean;
  errorMessage: string;
  tr: (it: string, en: string) => string;
  onClose: () => void;
  onSwitchProfile: (profile: SavedProfile) => void;
  onLogoutProfile: (profile: SavedProfile) => void;
  onCreateNewProfile: () => void;
};

export default function AccountSwitcherModal({
  open,
  profiles,
  activeUserId,
  busy,
  errorMessage,
  tr,
  onClose,
  onSwitchProfile,
  onLogoutProfile,
  onCreateNewProfile,
}: AccountSwitcherModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [menuProfileId, setMenuProfileId] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setMenuProfileId('');
      dialog.showModal();
    } else if (!open && dialog.open) {
      setMenuProfileId('');
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!menuProfileId) return;
    function handleOutsidePointer(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.account-row-menu-wrap')) {
        setMenuProfileId('');
      }
    }
    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => document.removeEventListener('pointerdown', handleOutsidePointer);
  }, [menuProfileId]);

  function getInitial(profile: SavedProfile): string {
    const base = (profile.nickname || profile.email || '?').trim();
    return base.charAt(0).toUpperCase() || '?';
  }

  return (
    <dialog
      ref={dialogRef}
      className="upload-dialog account-switcher-dialog"
      data-testid="account-switcher-dialog"
      aria-labelledby="account-switcher-title"
      onCancel={(e) => {
        e.preventDefault();
        if (menuProfileId) {
          setMenuProfileId('');
          return;
        }
        if (!busy) onClose();
      }}
    >
      {open && (
        <div className="account-switcher-body">
          <div className="upload-heading">
            <div className="folder-heading-content">
              <span className="folder-modal-icon" aria-hidden="true">
                <UserRound size={24} />
              </span>
              <div>
                <h2 id="account-switcher-title">{tr('Cambia account', 'Switch account')}</h2>
                <p className="muted">
                  {tr(
                    'Seleziona uno dei profili salvati oppure creane uno nuovo.',
                    'Choose a saved profile or create a new one.',
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="account-switcher-close"
              aria-label={tr('Chiudi', 'Close')}
              disabled={busy}
              onClick={onClose}
            >
              ×
            </button>
          </div>

          <div ref={listRef} className="account-switcher-list" role="list">
            {profiles.length === 0 ? (
              <p className="account-switcher-empty">
                {tr('Nessun profilo salvato in memoria.', 'No saved profiles in memory.')}
              </p>
            ) : (
              profiles.map((profile) => {
                const isActive = profile.id === activeUserId;
                const menuOpen = menuProfileId === profile.id;
                return (
                  <div
                    key={profile.id}
                    role="listitem"
                    className={`account-switcher-row ${isActive ? 'is-active' : ''}`}
                    data-testid={`saved-profile-row-${profile.id}`}
                  >
                    <div className="account-switcher-user">
                      <span className="account-switcher-avatar" aria-hidden="true">
                        {getInitial(profile)}
                      </span>
                      <div className="account-switcher-meta">
                        <div className="account-switcher-name-line">
                          <strong>{profile.nickname || profile.email}</strong>
                          {isActive && (
                            <span className="account-switcher-badge">
                              {tr('Attivo', 'Active')}
                            </span>
                          )}
                        </div>
                        <small>{profile.email}</small>
                      </div>
                    </div>

                    <div className="account-switcher-actions">
                      {!isActive && (
                        <button
                          type="button"
                          className="account-switch-btn"
                          data-testid={`switch-profile-${profile.id}`}
                          disabled={busy}
                          onClick={() => {
                            setMenuProfileId('');
                            onSwitchProfile(profile);
                          }}
                        >
                          Switch
                        </button>
                      )}

                      <div className="account-row-menu-wrap">
                        <button
                          type="button"
                          className="account-more-btn"
                          data-testid={`more-profile-${profile.id}`}
                          aria-label={tr(
                            `Opzioni per ${profile.nickname || profile.email}`,
                            `Options for ${profile.nickname || profile.email}`,
                          )}
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuProfileId((prev) => (prev === profile.id ? '' : profile.id));
                          }}
                        >
                          <MoreHorizontal size={18} aria-hidden="true" />
                        </button>

                        {menuOpen && (
                          <div className="account-row-popover" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              className="account-row-logout"
                              data-testid={`logout-profile-${profile.id}`}
                              disabled={busy}
                              onClick={() => {
                                setMenuProfileId('');
                                onLogoutProfile(profile);
                              }}
                            >
                              Log out
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {errorMessage && (
            <p role="alert" className="error">
              {errorMessage}
            </p>
          )}

          <div className="account-switcher-footer">
            <button
              type="button"
              className="account-create-profile-btn"
              data-testid="account-switcher-create"
              disabled={busy}
              onClick={() => {
                setMenuProfileId('');
                onCreateNewProfile();
              }}
            >
              <UserPlus size={16} aria-hidden="true" />
              {tr('Crea un nuovo profilo', 'Create a new profile')}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
