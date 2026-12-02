import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { supabase } from '../services/storage';

type UpdatePasswordViewProps = {
  dark: boolean;
  onDone: () => void;
};

export default function UpdatePasswordView({ dark, onDone }: UpdatePasswordViewProps) {
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState(false);
  const recoveryObserved = useRef(false);

  useEffect(() => {
    let active = true;
    const flowMarker = new URLSearchParams(window.location.search).get('flow') === 'recovery';
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const redirectError = hashParams.get('error_description');

    if (redirectError) {
      setError(redirectError.replace(/\+/g, ' '));
    }

    if (!supabase) {
      setChecking(false);
      setError('Il recupero password via email richiede la connessione Supabase attiva.');
      return;
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' && session) {
        recoveryObserved.current = true;
        if (active) {
          setAuthorized(true);
          setChecking(false);
          setError('');
        }
      }
    });

    void supabase.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (!active) return;
        if (sessionError) {
          setError(sessionError.message);
        } else if ((flowMarker && data.session) || recoveryObserved.current) {
          setAuthorized(true);
          setError('');
        } else if (!redirectError) {
          setError('Il link di recupero non è valido o è scaduto. Richiedi una nuova email dalla schermata di accesso.');
        }
        setChecking(false);
      })
      .catch((sessionError: unknown) => {
        if (!active) return;
        setError(sessionError instanceof Error ? sessionError.message : 'Non è stato possibile verificare il link.');
        setChecking(false);
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  async function saveNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !supabase) return;
    setError('');

    if (password.length < 8) {
      setError('La nuova password deve contenere almeno 8 caratteri.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Le due password non coincidono.');
      return;
    }
    if (!authorized) {
      setError('La sessione di recupero non è valida. Richiedi un nuovo link.');
      return;
    }

    setBusy(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      setCompleted(true);
      setPassword('');
      setConfirmPassword('');
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Non è stato possibile aggiornare la password.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`shell auth ${dark ? 'dark' : ''}`}>
      <section className="authcard recovery-card" aria-live="polite">
        <span className="logo">
          J<span>✦</span>
        </span>
        <h1>JarvisNotes</h1>

        {checking ? (
          <>
            <h2>Verifica del link</h2>
            <p className="recovery-intro">Stiamo verificando il collegamento per reimpostare la password…</p>
          </>
        ) : completed ? (
          <>
            <div className="recovery-success-icon" aria-hidden="true">
              ✓
            </div>
            <h2>Password aggiornata</h2>
            <p className="recovery-intro">La tua password è stata modificata correttamente. Puoi tornare a JarvisNotes.</p>
            <button type="button" className="authprimary recovery-link" onClick={onDone}>
              Torna a JarvisNotes
            </button>
          </>
        ) : authorized ? (
          <>
            <h2>Imposta una nuova password</h2>
            <p className="recovery-intro">Scegli una nuova password e inseriscila una seconda volta per confermarla.</p>
            <form onSubmit={saveNewPassword}>
              <label>
                Nuova password
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label>
                Conferma nuova password
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  disabled={busy}
                />
              </label>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="authprimary" type="submit" disabled={busy || !password || !confirmPassword}>
                {busy ? 'Salvataggio…' : 'Conferma nuova password'}
              </button>
            </form>
          </>
        ) : (
          <>
            <h2>Link non valido o scaduto</h2>
            <p className="recovery-intro">
              Non possiamo utilizzare questo link per reimpostare la password. Torna alla schermata di accesso e
              richiedine uno nuovo.
            </p>
            {error && (
              <p className="recovery-status error" role="alert">
                {error}
              </p>
            )}
            <button type="button" className="recovery-link" onClick={onDone}>
              Torna alla schermata di accesso
            </button>
          </>
        )}
      </section>
    </div>
  );
}
