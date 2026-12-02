import { useEffect, useRef, useState } from 'react';
import { Folder, FolderPlus, Sparkles, Upload } from 'lucide-react';
import type { FolderWithPath } from '../utils/workspace';

type HomeUploadModalProps = {
  files: File[];
  folders: FolderWithPath[];
  busy: boolean;
  onClose: () => void;
  onSaveToExisting: (folderId: string) => Promise<void>;
  onCreateFolderAndSave: (folderName: string, parentId: string) => Promise<void>;
  onSaveWithAi: () => Promise<void>;
  errorMessage: string;
};

type DestinationMode = 'existing' | 'new' | 'ai';

export default function HomeUploadModal({
  files,
  folders,
  busy,
  onClose,
  onSaveToExisting,
  onCreateFolderAndSave,
  onSaveWithAi,
  errorMessage,
}: HomeUploadModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<DestinationMode>(folders.length > 0 ? 'existing' : 'new');
  const [selectedFolderId, setSelectedFolderId] = useState<string>(folders[0]?.id ?? '');
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderParentId, setNewFolderParentId] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    const d = dialogRef.current;
    if (files.length > 0 && d && !d.open) {
      d.showModal();
    } else if (files.length === 0 && d?.open) {
      d.close();
    }
  }, [files.length]);

  useEffect(() => {
    if (files.length > 0) {
      setLocalError('');
      setNewFolderName('');
      setNewFolderParentId('');
      setMode(folders.length > 0 ? 'existing' : 'new');
      setSelectedFolderId(folders[0]?.id ?? '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  if (files.length === 0) {
    return <dialog ref={dialogRef} className="upload-dialog" aria-hidden="true" />;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setLocalError('');

    if (mode === 'existing') {
      await onSaveToExisting(selectedFolderId);
      return;
    }

    if (mode === 'new') {
      const trimmed = newFolderName.trim();
      if (!trimmed || trimmed.length > 200 || /[\\/:*?"<>|]/.test(trimmed)) {
        setLocalError('Inserisci un nome cartella valido (1-200 caratteri, senza / \\ : * ? " < > |).');
        return;
      }
      await onCreateFolderAndSave(trimmed, newFolderParentId);
      return;
    }

    await onSaveWithAi();
  }

  const displayError = localError || errorMessage;

  return (
    <dialog
      ref={dialogRef}
      className="upload-dialog home-dest-dialog"
      aria-labelledby="home-upload-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={(e) => void handleSubmit(e)}>
        <div className="upload-heading">
          <div className="folder-heading-content">
            <span className="folder-modal-icon">
              <Upload size={22} />
            </span>
            <div>
              <h2 id="home-upload-title">
                {files.length === 1
                  ? 'Dove vuoi inserire il file?'
                  : `Dove vuoi inserire i ${files.length} file?`}
              </h2>
              <p className="muted">
                {files.length === 1
                  ? files[0].name
                  : files.map((f) => f.name).join(', ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Chiudi"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <label className="upload-option">
          <input
            type="radio"
            name="home-upload-dest"
            checked={mode === 'existing'}
            disabled={busy}
            onChange={() => {
              setMode('existing');
              setLocalError('');
            }}
          />
          <span>
            <strong>Inserisci in una cartella già presente</strong>
            <small>Scegli tra le cartelle e sottocartelle del tuo workspace.</small>
          </span>
        </label>

        {mode === 'existing' && (
          <div className="home-folder-picker" role="listbox" aria-label="Cartelle disponibili">
            <button
              type="button"
              role="option"
              aria-selected={selectedFolderId === ''}
              className={selectedFolderId === '' ? 'selected' : ''}
              disabled={busy}
              onClick={() => setSelectedFolderId('')}
            >
              <Folder size={16} className="folder-glyph" />
              <span>I miei file (cartella principale)</span>
            </button>
            {folders.map((f) => (
              <button
                key={f.id}
                type="button"
                role="option"
                aria-selected={selectedFolderId === f.id}
                className={selectedFolderId === f.id ? 'selected' : ''}
                disabled={busy}
                onClick={() => setSelectedFolderId(f.id)}
              >
                <Folder size={16} className="folder-glyph" />
                <span>{f.path}</span>
              </button>
            ))}
          </div>
        )}

        <label className="upload-option">
          <input
            type="radio"
            name="home-upload-dest"
            checked={mode === 'new'}
            disabled={busy}
            onChange={() => {
              setMode('new');
              setLocalError('');
            }}
          />
          <span>
            <strong>Crea una nuova cartella</strong>
            <small>Crea una cartella dedicata e salva al suo interno i documenti.</small>
          </span>
        </label>

        {mode === 'new' && (
          <div className="home-new-folder-box">
            <label className="upload-custom">
              Nome della nuova cartella
              <input
                autoFocus
                required
                maxLength={200}
                placeholder="Es. Sistemi Operativi"
                value={newFolderName}
                disabled={busy}
                onChange={(e) => {
                  setNewFolderName(e.target.value);
                  setLocalError('');
                }}
              />
            </label>
            {folders.length > 0 && (
              <label className="upload-custom">
                Cartella superiore (opzionale)
                <select
                  value={newFolderParentId}
                  disabled={busy}
                  onChange={(e) => setNewFolderParentId(e.target.value)}
                >
                  <option value="">I miei file (principale)</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.path}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        <label className="upload-option">
          <input
            type="radio"
            name="home-upload-dest"
            checked={mode === 'ai'}
            disabled={busy}
            onChange={() => {
              setMode('ai');
              setLocalError('');
            }}
          />
          <span>
            <strong>✦ Lascia scegliere all&apos;Assistente IA</strong>
            <small>
              Analizza il contenuto del file e sceglie automaticamente la cartella più adatta o ne
              crea una nuova.
            </small>
          </span>
        </label>

        {mode === 'ai' && (
          <div className="upload-preview home-ai-hint">
            <small>
              <Sparkles size={14} aria-hidden="true" /> JarvisNotes IA esaminerà il testo e
              l&apos;argomento {files.length === 1 ? 'del documento' : 'dei documenti'} per
              assegnare la destinazione migliore.
            </small>
          </div>
        )}

        {displayError && (
          <p role="alert" className="error">
            {displayError}
          </p>
        )}

        <div className="upload-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            Annulla
          </button>
          <button
            type="submit"
            className="upload-primary"
            disabled={busy || (mode === 'new' && !newFolderName.trim())}
          >
            {busy ? (
              mode === 'ai' ? 'Analisi con IA in corso…' : 'Caricamento…'
            ) : mode === 'new' ? (
              <>
                <FolderPlus size={16} aria-hidden="true" /> Crea e carica
              </>
            ) : mode === 'ai' ? (
              <>
                <Sparkles size={16} aria-hidden="true" /> Analizza e carica con IA
              </>
            ) : (
              'Carica nella cartella'
            )}
          </button>
        </div>
      </form>
    </dialog>
  );
}
