import type { DragEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderInput,
  FolderPlus,
  LogIn,
  LogOut,
  Moon,
  Pencil,
  Search,
  Settings,
  Sun,
  Upload,
  UserRound,
} from 'lucide-react';
import AccountSwitcherModal from './components/AccountSwitcherModal';
import HomeUploadModal from './components/HomeUploadModal';
import PdfViewer from './components/PdfViewer';
import StartupIntro from './components/StartupIntro';
import StudyToolsPanel from './components/StudyToolsPanel';
import SummaryPanel from './components/SummaryPanel';
import UpdatePasswordView from './components/UpdatePasswordView';
import {
  type AppSession,
  type SavedProfile,
  createWorkspaceFolder,
  deleteWorkspaceItem,
  downloadWorkspaceBlob,
  fetchWorkspaceItems,
  getLocalUser,
  getSavedProfiles,
  hasSupabaseConfig,
  loginLocalAccount,
  moveWorkspaceFolderOrder,
  registerLocalAccount,
  removeSavedProfile,
  renameOrMoveWorkspaceItem,
  setLocalUser,
  supabase,
  toAppSession,
  updateLocalAccountPassword,
  updateLocalAccountProfile,
  uploadWorkspaceFile,
  upsertSavedProfile,
} from './services/storage';
import { extractFileSummaryForAi } from './utils/fileContent';
import {
  buildRenamedItemName,
  canDropWorkspaceItem,
  folderSort,
  getAllFoldersWithPaths,
  getFileSuffix,
  getTrail,
  hasChildFolders,
  matchesSearchName,
  normalizeSearchText,
  searchWorkspaceFiles,
  shouldPlayStartupIntro,
  sortWorkspaceItems,
  stripFileExtension,
  type WorkspaceItem,
} from './utils/workspace';

const tabs = ['Originale', 'Riassunto', 'Quiz', 'Flashcard', 'Chat IA'];
const dragType = 'application/x-jarvisnotes-document';

export default function App() {
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [ready, setReady] = useState(false);
  const [dark, setDark] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [view, setView] = useState('Home');
  const [folder, setFolder] = useState('');
  const [doc, setDoc] = useState('');
  const [tab, setTab] = useState('Originale');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const [session, setSession] = useState<AppSession | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [isRecoveryRoute, setIsRecoveryRoute] = useState(false);

  const [dragged, setDragged] = useState('');
  const [dropTarget, setDropTarget] = useState('');
  const dragRef = useRef('');
  const [dropZone, setDropZone] = useState<'before' | 'after' | 'inside'>('inside');

  const [nickname, setNickname] = useState('');
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountEdit, setAccountEdit] = useState(false);
  const [accountSettings, setAccountSettings] = useState(false);
  const [accountName, setAccountName] = useState('');
  const [language, setLanguage] = useState('it');
  const [fontSize, setFontSize] = useState('normal');
  const [settingsSection, setSettingsSection] = useState<'general' | 'account'>('general');
  const [settingsEmail, setSettingsEmail] = useState('');
  const [settingsPassword, setSettingsPassword] = useState('');
  const [settingsConfirm, setSettingsConfirm] = useState('');
  const [settingsMessage, setSettingsMessage] = useState('');
  const [settingsBusy, setSettingsBusy] = useState(false);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const [accountError, setAccountError] = useState('');
  const [savedProfiles, setSavedProfiles] = useState<SavedProfile[]>([]);
  const [accountSwitcherOpen, setAccountSwitcherOpen] = useState(false);
  const [accountSwitcherError, setAccountSwitcherError] = useState('');
  const [addingAccount, setAddingAccount] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);

  const [homeQuery, setHomeQuery] = useState('');
  const [homeUploadFiles, setHomeUploadFiles] = useState<File[]>([]);
  const [homeUploadError, setHomeUploadError] = useState('');
  const [homeDragActive, setHomeDragActive] = useState(false);
  const homeUploadInput = useRef<HTMLInputElement>(null);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [pendingUpload, setPendingUpload] = useState<{
    files: File[];
    parent: string;
    owner: string;
  } | null>(null);
  const [uploadMode, setUploadMode] = useState<'original' | 'custom'>('original');
  const [uploadName, setUploadName] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [folderDraft, setFolderDraft] = useState<{ parent: string; owner: string } | null>(null);
  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState('');
  const folderDialog = useRef<HTMLDialogElement>(null);
  const uploadDialog = useRef<HTMLDialogElement>(null);

  const [edit, setEdit] = useState<{
    item: WorkspaceItem;
    owner: string;
    mode: 'rename' | 'move';
  } | null>(null);
  const [editName, setEditName] = useState('');
  const [destination, setDestination] = useState('');
  const [editError, setEditError] = useState('');
  const editDialog = useRef<HTMLDialogElement>(null);

  // Startup intro runs strictly once per page load when landing on the Home view
  const homeTitleTextRef = useRef<HTMLSpanElement>(null);
  const hasPlayedIntroRef = useRef(false);
  const [introActive, setIntroActive] = useState(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    const autostart = params.get('autostart') === '1';
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    return shouldPlayStartupIntro({ hasPlayed: false, autostart, reducedMotion });
  });

  const tr = (it: string, en: string) => (language === 'en' ? en : it);

  useEffect(() => {
    const savedTheme =
      localStorage.getItem('jarvisnotes-theme') ?? localStorage.getItem('uninotes-theme');
    setDark(savedTheme !== 'light');

    const savedLang =
      localStorage.getItem('jarvisnotes-language') ?? localStorage.getItem('uninotes-language');
    setLanguage(savedLang === 'en' ? 'en' : 'it');

    const savedFont =
      localStorage.getItem('jarvisnotes-font') ?? localStorage.getItem('uninotes-font');
    if (savedFont && ['small', 'normal', 'large', 'xlarge'].includes(savedFont)) {
      setFontSize(savedFont);
    }

    const params = new URLSearchParams(window.location.search);
    if (
      window.location.pathname === '/update-password' ||
      params.get('flow') === 'recovery'
    ) {
      setIsRecoveryRoute(true);
    }

    if (supabase) {
      void supabase.auth.getSession().then(({ data, error: sessionErr }) => {
        if (sessionErr) setError(sessionErr.message);
        const mapped = toAppSession(data.session);
        setSession(mapped);
        if (data.session && mapped) {
          setSavedProfiles(
            upsertSavedProfile({
              id: mapped.user.id,
              email: mapped.user.email,
              nickname: mapped.user.nickname,
              accessToken: data.session.access_token,
              refreshToken: data.session.refresh_token,
            }),
          );
        } else {
          setSavedProfiles(getSavedProfiles());
        }
        setReady(true);
      });
      const { data } = supabase.auth.onAuthStateChange((_event, next) => {
        const mapped = toAppSession(next);
        setSession(mapped);
        if (next && mapped) {
          setSavedProfiles(
            upsertSavedProfile({
              id: mapped.user.id,
              email: mapped.user.email,
              nickname: mapped.user.nickname,
              accessToken: next.access_token,
              refreshToken: next.refresh_token,
            }),
          );
        } else {
          setSavedProfiles(getSavedProfiles());
        }
        setReady(true);
      });
      return () => data.subscription.unsubscribe();
    }

    const localUser = getLocalUser();
    setSession(localUser ? { user: localUser } : null);
    setSavedProfiles(getSavedProfiles());
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) {
      localStorage.setItem('jarvisnotes-theme', dark ? 'dark' : 'light');
      localStorage.setItem('jarvisnotes-language', language);
      localStorage.setItem('jarvisnotes-font', fontSize);
      document.documentElement.lang = language;
    }
  }, [ready, dark, language, fontSize]);

  useEffect(() => {
    const d = settingsDialog.current;
    if (accountSettings && d && !d.open) d.showModal();
    else if (!accountSettings && d?.open) d.close();
  }, [accountSettings]);

  useEffect(() => {
    setAccountOpen(false);
    setAccountEdit(false);
    setAccountSettings(false);
    setAccountError('');
    setAccountSwitcherOpen(false);
    setAccountSwitcherError('');
    setFolderDraft(null);
    setPendingUpload(null);
    setHomeUploadFiles([]);
    setHomeUploadError('');
    setEdit(null);
  }, [session?.user.id]);

  useEffect(() => {
    if (!accountOpen) return;
    function outside(e: PointerEvent) {
      if (!accountRef.current?.contains(e.target as Node)) {
        setAccountOpen(false);
        setAccountEdit(false);
      }
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setAccountOpen(false);
        setAccountEdit(false);
        setAccountSettings(false);
        accountButton.current?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [accountOpen]);

  useEffect(() => {
    const d = folderDialog.current;
    if (folderDraft && d && !d.open) d.showModal();
    else if (!folderDraft && d?.open) d.close();
  }, [folderDraft]);

  useEffect(() => {
    const d = uploadDialog.current;
    if (pendingUpload && d && !d.open) d.showModal();
    else if (!pendingUpload && d?.open) d.close();
  }, [pendingUpload]);

  useEffect(() => {
    const d = editDialog.current;
    if (edit && d && !d.open) d.showModal();
    else if (!edit && d?.open) d.close();
  }, [edit]);

  const savedNickname = session?.user.nickname?.trim() || '';
  const uid = session?.user.id;

  const refresh = useCallback(async () => {
    if (!uid) return;
    const loaded = await fetchWorkspaceItems(uid);
    setItems(loaded);
  }, [uid]);

  useEffect(() => {
    setItems([]);
    setDoc('');
    setFolder('');
    setView('Home');
    setHomeQuery('');
    if (uid) {
      void refresh().catch((e: unknown) =>
        setError(e instanceof Error ? e.message : 'Errore nel caricamento dei dati.'),
      );
    }
  }, [uid, refresh]);

  useEffect(() => {
    let active = true;
    let objectUrl = '';
    const item = items.find((x) => x.id === doc);
    if (item && item.kind === 'file') {
      void downloadWorkspaceBlob(item)
        .then((blob) => {
          if (active && blob) {
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
          }
        })
        .catch((e: unknown) => {
          if (active) setError(e instanceof Error ? e.message : String(e));
        });
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [doc, items]);

  const allFoldersWithPaths = useMemo(() => getAllFoldersWithPaths(items), [items]);
  const hasHomeQuery = normalizeSearchText(homeQuery).length > 0;
  const homeSearchResults = useMemo(
    () => searchWorkspaceFiles(items, homeQuery),
    [items, homeQuery],
  );

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function authenticate() {
    await run(async () => {
      if (signup && (nickname.trim().length < 2 || nickname.trim().length > 30)) {
        throw new Error('Il nickname deve contenere da 2 a 30 caratteri.');
      }
      if (supabase) {
        const result = signup
          ? await supabase.auth.signUp({
              email,
              password,
              options: { data: { nickname: nickname.trim() } },
            })
          : await supabase.auth.signInWithPassword({ email, password });
        if (result.error) {
          const msg = result.error.message || '';
          if (
            !signup &&
            (/invalid login credentials|invalid_credentials/i.test(msg) ||
              result.error.code === 'invalid_credentials')
          ) {
            throw new Error('Credenziali sbagliate');
          }
          throw new Error(msg);
        }
        if (signup && !result.data.session) {
          setNotice('Controlla la tua email per confermare la registrazione.');
        } else if (result.data.session) {
          const mapped = toAppSession(result.data.session);
          if (mapped) {
            setSavedProfiles(
              upsertSavedProfile({
                id: mapped.user.id,
                email: mapped.user.email,
                nickname: mapped.user.nickname,
                accessToken: result.data.session.access_token,
                refreshToken: result.data.session.refresh_token,
              }),
            );
          }
          setAddingAccount(false);
        }
        setPassword('');
        setNickname('');
        return;
      }

      const user = signup
        ? await registerLocalAccount(email, password, nickname)
        : await loginLocalAccount(email, password);
      setSession({ user });
      setSavedProfiles(getSavedProfiles());
      setAddingAccount(false);
      setPassword('');
      setNickname('');
    });
  }

  async function requestPasswordReset() {
    const address = email.trim();
    setError('');
    setNotice('');
    if (!address) {
      setError('Inserisci prima il tuo indirizzo email.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Inserisci un indirizzo email valido.');
      return;
    }
    await run(async () => {
      if (supabase) {
        const redirectTo = `${window.location.origin}/update-password?flow=recovery`;
        const { error: resetErr } = await supabase.auth.resetPasswordForEmail(address, {
          redirectTo,
        });
        if (resetErr) throw new Error(resetErr.message);
      }
      setNotice(
        'Se l’indirizzo è associato a un account JarvisNotes, riceverai un’email con il link per reimpostare la password. Controlla anche la cartella Spam.',
      );
    });
  }

  async function signOutUser() {
    const currentId = session?.user.id;
    await run(async () => {
      if (currentId) {
        setSavedProfiles(removeSavedProfile(currentId));
      }
      if (supabase) {
        const { error: signOutErr } = await supabase.auth.signOut({ scope: 'local' });
        if (signOutErr) throw new Error(signOutErr.message);
      } else {
        setLocalUser(null);
        setSession(null);
      }
      setAddingAccount(false);
      setAccountSwitcherOpen(false);
      setAccountOpen(false);
    });
  }

  function openAccountSwitcher() {
    setAccountOpen(false);
    setAccountEdit(false);
    setAccountSettings(false);
    setAccountError('');
    setAccountSwitcherError('');
    setSavedProfiles(getSavedProfiles());
    setAccountSwitcherOpen(true);
  }

  async function handleSwitchToProfile(profile: SavedProfile) {
    if (profile.id === session?.user.id) {
      setAccountSwitcherOpen(false);
      return;
    }
    setAccountSwitcherError('');
    if (supabase) {
      if (!profile.accessToken || !profile.refreshToken) {
        setAccountSwitcherError(
          'Sessione non più attiva in memoria. Accedi di nuovo con email e password.',
        );
        return;
      }
      setBusy(true);
      try {
        const { data, error: switchErr } = await supabase.auth.setSession({
          access_token: profile.accessToken,
          refresh_token: profile.refreshToken,
        });
        if (switchErr || !data.session) {
          setAccountSwitcherError(
            'Sessione scaduta per questo profilo. Accedi di nuovo con email e password.',
          );
          return;
        }
        const mapped = toAppSession(data.session);
        if (mapped) {
          setSavedProfiles(
            upsertSavedProfile({
              id: mapped.user.id,
              email: mapped.user.email,
              nickname: mapped.user.nickname,
              accessToken: data.session.access_token,
              refreshToken: data.session.refresh_token,
            }),
          );
        }
        setAddingAccount(false);
        setAccountSwitcherOpen(false);
      } catch (e) {
        setAccountSwitcherError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
      return;
    }

    const nextUser = {
      id: profile.id,
      email: profile.email,
      nickname: profile.nickname,
    };
    setLocalUser(nextUser);
    setSavedProfiles(upsertSavedProfile(nextUser));
    setSession({ user: nextUser });
    setAddingAccount(false);
    setAccountSwitcherOpen(false);
  }

  function handleLogoutProfile(profile: SavedProfile) {
    setAccountSwitcherError('');
    if (profile.id === session?.user.id) {
      void signOutUser();
      return;
    }
    setSavedProfiles(removeSavedProfile(profile.id));
  }

  function handleCreateNewProfileFromSwitcher() {
    setAccountSwitcherOpen(false);
    setAccountSwitcherError('');
    setError('');
    setNotice('');
    setEmail('');
    setPassword('');
    setNickname('');
    setSignup(true);
    setAddingAccount(true);
  }

  async function saveNickname() {
    await run(async () => {
      const name = nickname.trim();
      if (name.length < 2 || name.length > 30) {
        throw new Error('Il nickname deve contenere da 2 a 30 caratteri.');
      }
      if (supabase) {
        const { data, error: updErr } = await supabase.auth.updateUser({
          data: { nickname: name },
        });
        if (updErr) throw new Error(updErr.message);
        if (data.user) {
          const updatedSession = toAppSession({ user: data.user } as never);
          setSession(updatedSession);
          if (updatedSession) {
            const existingSaved = savedProfiles.find((p) => p.id === updatedSession.user.id);
            setSavedProfiles(
              upsertSavedProfile({
                id: updatedSession.user.id,
                email: updatedSession.user.email,
                nickname: name,
                accessToken: existingSaved?.accessToken,
                refreshToken: existingSaved?.refreshToken,
              }),
            );
          }
        }
      } else if (session) {
        const nextUser = { ...session.user, nickname: name };
        setLocalUser(nextUser);
        updateLocalAccountProfile(session.user.id, { nickname: name });
        setSavedProfiles(upsertSavedProfile(nextUser));
        setSession({ user: nextUser });
      }
      setNickname('');
    });
  }

  async function updateAccountName() {
    if (busy) return;
    const name = accountName.trim();
    if (name.length < 2 || name.length > 30) {
      setAccountError('Il nickname deve contenere da 2 a 30 caratteri.');
      return;
    }
    setBusy(true);
    setAccountError('');
    try {
      if (supabase) {
        const { data, error: updErr } = await supabase.auth.updateUser({
          data: { nickname: name },
        });
        if (updErr) throw new Error(updErr.message);
        if (data.user) {
          setSession((prev) =>
            prev && prev.user.id === data.user.id
              ? { user: { ...prev.user, nickname: name } }
              : prev,
          );
          const existingSaved = savedProfiles.find((p) => p.id === data.user.id);
          setSavedProfiles(
            upsertSavedProfile({
              id: data.user.id,
              email: data.user.email || session?.user.email || '',
              nickname: name,
              accessToken: existingSaved?.accessToken,
              refreshToken: existingSaved?.refreshToken,
            }),
          );
        }
      } else if (session) {
        const nextUser = { ...session.user, nickname: name };
        setLocalUser(nextUser);
        updateLocalAccountProfile(session.user.id, { nickname: name });
        setSavedProfiles(upsertSavedProfile(nextUser));
        setSession({ user: nextUser });
      }
      setAccountEdit(false);
    } catch (e) {
      setAccountError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function closeSettings() {
    if (settingsBusy) return;
    setAccountSettings(false);
    setSettingsPassword('');
    setSettingsConfirm('');
    setSettingsEmail('');
    setSettingsMessage('');
  }

  async function changeCredential(kind: 'email' | 'password') {
    if (settingsBusy) return;
    setSettingsMessage('');
    if (
      kind === 'password' &&
      (settingsPassword.length < 8 || settingsPassword !== settingsConfirm)
    ) {
      setSettingsMessage(
        tr(
          'Usa almeno 8 caratteri e verifica che le password coincidano.',
          'Use at least 8 characters and matching passwords.',
        ),
      );
      return;
    }
    setSettingsBusy(true);
    try {
      if (supabase) {
        const { error: updErr } = await supabase.auth.updateUser(
          kind === 'email' ? { email: settingsEmail.trim() } : { password: settingsPassword },
        );
        if (updErr) throw new Error(updErr.message);
      } else if (session) {
        if (kind === 'email') {
          const nextUser = { ...session.user, email: settingsEmail.trim() };
          setLocalUser(nextUser);
          updateLocalAccountProfile(session.user.id, { email: settingsEmail.trim() });
          setSavedProfiles(upsertSavedProfile(nextUser));
          setSession({ user: nextUser });
        } else {
          await updateLocalAccountPassword(
            session.user.id,
            session.user.email,
            savedNickname || session.user.nickname,
            settingsPassword,
          );
        }
      }
      setSettingsMessage(
        kind === 'email'
          ? tr(
              'Richiesta inviata. Controlla le email per le eventuali conferme richieste.',
              'Request sent. Check your email for any required confirmations.',
            )
          : tr('Password aggiornata.', 'Password updated.'),
      );
      setSettingsEmail('');
      setSettingsPassword('');
      setSettingsConfirm('');
    } catch (e) {
      setSettingsMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingsBusy(false);
    }
  }

  const current = items.find((x) => x.id === doc);
  const parent = items.find((x) => x.id === folder);
  const normalizedFolderQuery = normalizeSearchText(query);
  const visible = sortWorkspaceItems(
    items.filter((x) =>
      normalizedFolderQuery ? matchesSearchName(x.name, normalizedFolderQuery) : x.parent === folder,
    ),
  );

  function navigate(v: string, f = '') {
    setView(v);
    setFolder(f);
    setDoc('');
    setUrl('');
    setQuery('');
  }

  function openItem(x: WorkspaceItem) {
    if (x.kind === 'folder') {
      navigate('I miei file', x.id);
    } else {
      setDoc(x.id);
      setUrl('');
      setTab('Originale');
      setView('Documento');
      setQuery('');
    }
  }

  function clearDrag() {
    dragRef.current = '';
    setDragged('');
    setDropTarget('');
  }

  function startDrag(e: DragEvent<HTMLElement>, x: WorkspaceItem) {
    if (busy) {
      e.preventDefault();
      return;
    }
    dragRef.current = x.id;
    setDragged(x.id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(dragType, x.id);
  }

  function getDropZone(e: DragEvent<HTMLElement>, row: boolean): 'before' | 'after' | 'inside' {
    const x = items.find((i) => i.id === dragRef.current);
    if (!row || query || x?.kind !== 'folder') return 'inside';
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside';
  }

  function overFolder(e: DragEvent<HTMLElement>, target: string, row = false) {
    if (!e.dataTransfer.types.includes(dragType)) return;
    e.stopPropagation();
    const z = getDropZone(e, row);
    if (!canDropWorkspaceItem(items, dragRef.current, target, z, busy)) {
      setDropTarget('');
      e.dataTransfer.dropEffect = 'none';
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropZone(z);
    setDropTarget(target || 'root');
  }

  function leaveFolder(e: DragEvent<HTMLElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropTarget('');
    }
  }

  function dropFile(e: DragEvent<HTMLElement>, target: string, row = false) {
    if (!e.dataTransfer.types.includes(dragType)) return;
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData(dragType);
    const z = getDropZone(e, row);
    const valid =
      id === dragRef.current && canDropWorkspaceItem(items, dragRef.current, target, z, busy);
    const x = items.find((i) => i.id === id);
    clearDrag();
    if (!valid || !uid || !x) return;

    void run(async () => {
      if (x.kind === 'folder') {
        const dest = z === 'inside' ? target : items.find((i) => i.id === target)?.parent || '';
        const siblings = items
          .filter((i) => i.kind === 'folder' && i.parent === dest && i.id !== id)
          .sort(folderSort);
        const index =
          z === 'inside'
            ? siblings.length
            : siblings.findIndex((i) => i.id === target) + (z === 'after' ? 1 : 0);
        siblings.splice(index, 0, x);
        await moveWorkspaceFolderOrder(
          uid,
          id,
          dest,
          siblings.map((i) => i.id),
        );
      } else {
        await renameOrMoveWorkspaceItem(uid, x, { parent: target });
      }
      await refresh();
      setNotice(x.kind === 'folder' ? 'Cartella spostata.' : 'Documento spostato.');
    });
  }

  function create() {
    if (!uid || busy || pendingUpload) return;
    setFolderName('');
    setFolderError('');
    setFolderDraft({ parent: folder, owner: uid });
  }

  async function confirmFolder() {
    if (!folderDraft || busy || folderDraft.owner !== uid || !uid) return;
    const name = folderName.trim();
    if (!name || name.length > 200) {
      setFolderError('Inserisci un nome da 1 a 200 caratteri.');
      return;
    }
    setBusy(true);
    setFolderError('');
    setError('');
    try {
      await createWorkspaceFolder(uid, name, folderDraft.parent);
      setFolderDraft(null);
      try {
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } catch (e) {
      setFolderError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function upload(files: FileList | null) {
    if (!files || !uid || busy || pendingUpload) return;
    const list = Array.from(files);
    if (input.current) input.current.value = '';
    if (!list.length) return;
    const invalid = list.find((f) => !/\.(pdf|pptx|docx)$/i.test(f.name));
    if (invalid) {
      setError('Formato non supportato: ' + invalid.name);
      return;
    }
    setError('');
    setUploadError('');
    setUploadMode('original');
    setUploadName(list[0].name.replace(/\.[^.]+$/, ''));
    setPendingUpload({ files: list, parent: folder, owner: uid });
  }

  function startHomeUpload(files: FileList | null) {
    if (!files || !uid || busy || homeUploadFiles.length > 0) return;
    const list = Array.from(files);
    if (homeUploadInput.current) homeUploadInput.current.value = '';
    if (!list.length) return;
    const invalid = list.find((f) => !/\.(pdf|pptx|docx)$/i.test(f.name));
    if (invalid) {
      setError('Formato non supportato: ' + invalid.name + '. Usa file PDF, PPTX o DOCX.');
      return;
    }
    setError('');
    setNotice('');
    setHomeUploadError('');
    setHomeUploadFiles(list);
  }

  async function saveHomeFilesToExisting(targetFolderId: string) {
    if (!uid || busy || homeUploadFiles.length === 0) return;
    setBusy(true);
    setHomeUploadError('');
    setError('');
    try {
      for (const file of homeUploadFiles) {
        await uploadWorkspaceFile(uid, file, targetFolderId);
      }
      const count = homeUploadFiles.length;
      const targetName =
        items.find((i) => i.kind === 'folder' && i.id === targetFolderId)?.name || 'I miei file';
      setHomeUploadFiles([]);
      await refresh();
      setNotice(
        count === 1
          ? `Documento inserito in «${targetName}».`
          : `${count} documenti inseriti in «${targetName}».`,
      );
    } catch (e) {
      setHomeUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function createFolderAndSaveHomeFiles(newName: string, parentId: string) {
    if (!uid || busy || homeUploadFiles.length === 0) return;
    setBusy(true);
    setHomeUploadError('');
    setError('');
    try {
      const created = await createWorkspaceFolder(uid, newName, parentId);
      for (const file of homeUploadFiles) {
        await uploadWorkspaceFile(uid, file, created.id);
      }
      if (parentId) {
        setExpandedFolders((prev) => ({ ...prev, [parentId]: true }));
      }
      const count = homeUploadFiles.length;
      setHomeUploadFiles([]);
      await refresh();
      setNotice(
        count === 1
          ? `Cartella «${created.name}» creata e documento inserito.`
          : `Cartella «${created.name}» creata e ${count} documenti inseriti.`,
      );
    } catch (e) {
      setHomeUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveHomeFilesWithAi() {
    if (!uid || busy || homeUploadFiles.length === 0) return;
    setBusy(true);
    setHomeUploadError('');
    setError('');
    try {
      const folderCatalog = getAllFoldersWithPaths(items).map((f) => ({
        id: f.id,
        name: f.name,
        path: f.path,
      }));
      const filePayloads = await Promise.all(
        homeUploadFiles.map((file) => extractFileSummaryForAi(file)),
      );

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (supabase) {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      }

      const response = await fetch('/api/ai/classify-upload', {
        method: 'POST',
        headers,
        body: JSON.stringify({ userId: uid, files: filePayloads, folders: folderCatalog }),
      });

      const data = (await response.json()) as {
        action?: 'existing' | 'create_folder';
        folderId?: string;
        suggestedFolderName?: string;
        reason?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(data.error || 'Impossibile completare la classificazione con l’Assistente IA.');
      }

      let destFolderId = '';
      let destLabel = data.suggestedFolderName || 'Nuova cartella';
      let createdNew = false;

      if (data.action === 'existing' && data.folderId) {
        const matched = items.find((f) => f.kind === 'folder' && f.id === data.folderId);
        if (matched) {
          destFolderId = matched.id;
          destLabel = data.suggestedFolderName || matched.name;
        }
      }

      if (!destFolderId) {
        const created = await createWorkspaceFolder(uid, destLabel, '');
        destFolderId = created.id;
        destLabel = created.name;
        createdNew = true;
      }

      for (const file of homeUploadFiles) {
        await uploadWorkspaceFile(uid, file, destFolderId);
      }

      const count = homeUploadFiles.length;
      setHomeUploadFiles([]);
      await refresh();
      const reasonSuffix = data.reason ? ` (${data.reason})` : '';
      setNotice(
        createdNew
          ? `Assistente IA ha creato la cartella «${destLabel}» e inserito ${count === 1 ? 'il documento' : `${count} documenti`}${reasonSuffix}`
          : `Assistente IA ha inserito ${count === 1 ? 'il documento' : `${count} documenti`} in «${destLabel}»${reasonSuffix}`,
      );
    } catch (e) {
      setHomeUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const pendingFile = pendingUpload?.files[0];
  const extension = pendingFile?.name.match(/\.[^.]+$/)?.[0] || '';
  const customBase = uploadName
    .trim()
    .replace(/\.(pdf|pptx|docx)$/i, '')
    .trim();
  const finalName =
    uploadMode === 'custom' ? customBase + extension : pendingFile?.name || '';

  async function confirmUpload() {
    if (!pendingUpload || !pendingFile || busy || pendingUpload.owner !== uid || !uid) return;
    if (
      uploadMode === 'custom' &&
      (!customBase || customBase.length > 200 || /[\\/:*?"<>|]/.test(customBase))
    ) {
      setUploadError(
        'Inserisci un nome valido, da 1 a 200 caratteri, senza caratteri speciali dei percorsi.',
      );
      return;
    }
    setBusy(true);
    setUploadError('');
    setError('');
    try {
      const prepared = new File([pendingFile], finalName, {
        type: pendingFile.type,
        lastModified: pendingFile.lastModified,
      });
      await uploadWorkspaceFile(uid, prepared, pendingUpload.parent);
      const rest = pendingUpload.files.slice(1);
      setPendingUpload(rest.length ? { ...pendingUpload, files: rest } : null);
      setUploadMode('original');
      setUploadName(rest[0]?.name.replace(/\.[^.]+$/, '') || '');
      try {
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(x: WorkspaceItem) {
    if (!uid) return;
    await run(async () => {
      await deleteWorkspaceItem(uid, items, x);
      await refresh();
    });
  }

  function rename(x: WorkspaceItem) {
    if (!uid || busy) return;
    const ext = getFileSuffix(x);
    setEditName(ext ? x.name.slice(0, -ext.length) : x.name);
    setEditError('');
    setEdit({ item: x, owner: uid, mode: 'rename' });
  }

  function chooseMove(x: WorkspaceItem) {
    if (!uid || busy || x.kind !== 'file') return;
    setDestination(x.parent);
    setEditError('');
    setEdit({ item: x, owner: uid, mode: 'move' });
  }

  async function saveEdit() {
    if (!edit || busy || edit.owner !== uid || !uid) return;
    const x = edit.item;
    const renamed = buildRenamedItemName(editName, x);
    if (edit.mode === 'rename' && !renamed.valid) {
      setEditError('Inserisci un nome valido.');
      return;
    }
    if (
      edit.mode === 'move' &&
      (destination === x.parent ||
        (destination && !items.some((i) => i.kind === 'folder' && i.id === destination)))
    ) {
      return;
    }
    setBusy(true);
    setEditError('');
    try {
      await renameOrMoveWorkspaceItem(
        uid,
        x,
        edit.mode === 'rename' ? { name: renamed.name } : { parent: destination },
      );
      await refresh();
      setEdit(null);
      setNotice(edit.mode === 'rename' ? 'Nome aggiornato.' : 'Documento spostato.');
    } catch (e) {
      setEditError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (isRecoveryRoute) {
    return (
      <UpdatePasswordView
        dark={dark}
        onDone={() => {
          setIsRecoveryRoute(false);
          window.history.replaceState({}, '', '/');
        }}
      />
    );
  }

  if (!ready || !session || addingAccount) {
    return (
      <div className={'shell auth ' + (dark ? 'dark' : '')}>
        <form
          className="authcard"
          onSubmit={(e) => {
            e.preventDefault();
            void authenticate();
          }}
        >
          <span className="logo">
            J<span>✦</span>
          </span>
          <h1>JarvisNotes</h1>
          {!ready ? (
            <p>Caricamento…</p>
          ) : (
            <>
              <h2>{signup ? 'Crea un account' : 'Accedi al tuo workspace'}</h2>
              {signup && (
                <label>
                  Nickname
                  <input
                    required
                    minLength={2}
                    maxLength={30}
                    autoComplete="nickname"
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                  />
                </label>
              )}
              <label>
                Email
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  required
                  minLength={signup ? 8 : undefined}
                  autoComplete={signup ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              {!signup && (
                <button
                  type="button"
                  className="forgot-link"
                  disabled={busy}
                  onClick={() => void requestPasswordReset()}
                >
                  Password dimenticata?
                </button>
              )}
              <button className="authprimary" disabled={busy}>
                {signup ? 'Registrati' : 'Accedi'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignup(!signup);
                  setError('');
                  setNotice('');
                }}
              >
                {signup ? 'Hai già un account? Accedi' : 'Non hai un account? Registrati'}
              </button>
              {addingAccount && session && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setAddingAccount(false);
                    setError('');
                    setNotice('');
                    setPassword('');
                  }}
                >
                  Torna al workspace
                </button>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {notice && <p>{notice}</p>}
        </form>
      </div>
    );
  }

  if (!savedNickname) {
    return (
      <div className={'shell auth ' + (dark ? 'dark' : '')}>
        <form
          className="authcard"
          onSubmit={(e) => {
            e.preventDefault();
            void saveNickname();
          }}
        >
          <span className="logo">
            J<span>✦</span>
          </span>
          <h1>JarvisNotes</h1>
          <h2>Scegli il tuo nickname</h2>
          <p className="muted">Verrà mostrato nel tuo workspace al posto dell’email.</p>
          <label>
            Nickname
            <input
              required
              minLength={2}
              maxLength={30}
              autoComplete="nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
            />
          </label>
          <button className="authprimary" disabled={busy}>
            Salva e continua
          </button>
          <button type="button" disabled={busy} onClick={() => void signOutUser()}>
            Esci
          </button>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </form>
      </div>
    );
  }

  const showStartupIntro = introActive && !hasPlayedIntroRef.current && view === 'Home';

  function handleIntroComplete() {
    hasPlayedIntroRef.current = true;
    setIntroActive(false);
  }

  function renderSidebarFolders(parentId: string) {
    const levelFolders = items
      .filter((x) => x.kind === 'folder' && x.parent === parentId)
      .sort(folderSort);
    if (!levelFolders.length) return null;

    return levelFolders.map((x) => {
      const childrenExist = hasChildFolders(items, x.id);
      const isExpanded = !!expandedFolders[x.id];
      const isDropTarget = dropTarget === x.id;
      const isActive = view === 'I miei file' && folder === x.id;

      return (
        <div key={x.id} className="sidebar-tree-node">
          <div
            className={
              'sidebar-folder-row ' +
              (isActive ? 'active ' : '') +
              (isDropTarget
                ? dropZone === 'inside'
                  ? 'drop-target'
                  : 'drop-' + dropZone
                : '')
            }
            onDragOver={(e) => overFolder(e, x.id)}
            onDragLeave={leaveFolder}
            onDrop={(e) => dropFile(e, x.id)}
          >
            <button
              type="button"
              className="sidebar-folder-open"
              onClick={() => openItem(x)}
              title={x.name}
            >
              <Folder size={17} className="folder-glyph" aria-hidden="true" />
              <span className="sidebar-folder-name">{x.name}</span>
            </button>
            {childrenExist && (
              <button
                type="button"
                className="sidebar-folder-toggle"
                aria-expanded={isExpanded}
                aria-label={
                  isExpanded
                    ? tr(`Comprimi sottocartelle di ${x.name}`, `Collapse subfolders of ${x.name}`)
                    : tr(`Espandi sottocartelle di ${x.name}`, `Expand subfolders of ${x.name}`)
                }
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedFolders((prev) => ({ ...prev, [x.id]: !prev[x.id] }));
                }}
              >
                <ChevronRight
                  size={15}
                  className={`sidebar-folder-arrow ${isExpanded ? 'expanded' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>
          {childrenExist && isExpanded && (
            <div className="sidebar-tree-children" role="group" aria-label={x.name}>
              {renderSidebarFolders(x.id)}
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <div data-font={fontSize} className={'shell ' + (dark ? 'dark' : '')}>
      {showStartupIntro && (
        <StartupIntro targetRef={homeTitleTextRef} onComplete={handleIntroComplete} />
      )}

      <aside className={collapsed ? 'closed' : ''}>
        <div className="brand">
          {!collapsed && (
            <button
              type="button"
              className="brand-home"
              onClick={() => navigate('Home')}
              aria-label="JarvisNotes — torna alla Home"
            >
              <span className="logo">
                J<span>+</span>
              </span>
              <b>JarvisNotes</b>
            </button>
          )}
          <button
            type="button"
            title="Mostra o nascondi barra laterale"
            aria-label="Mostra o nascondi barra laterale"
            onClick={() => setCollapsed(!collapsed)}
          >
            ☰
          </button>
        </div>

        {!collapsed && (
          <>
            <div className="navlabel">WORKSPACE</div>
            {(['Home', 'I miei file', 'Assistente IA', 'Condivisi'] as const).map((v, i) => (
              <button
                key={v}
                type="button"
                className={
                  'nav ' +
                  (view === v ? 'active' : '') +
                  (v === 'I miei file' && dropTarget === 'root' ? ' drop-target' : '')
                }
                onDragOver={(e) => {
                  if (v === 'I miei file') overFolder(e, '');
                }}
                onDragLeave={leaveFolder}
                onDrop={(e) => {
                  if (v === 'I miei file') dropFile(e, '');
                }}
                onClick={() => navigate(v)}
              >
                <span aria-hidden="true">{i === 1 ? <Folder size={17} /> : ['⌂', '▱', '✦', '♧'][i]}</span>
                {tr(
                  v,
                  (
                    {
                      Home: 'Home',
                      'I miei file': 'My files',
                      'Assistente IA': 'AI assistant',
                      Condivisi: 'Shared',
                    } as Record<string, string>
                  )[v] || v,
                )}
              </button>
            ))}

            <div className="navlabel">{tr('LE MIE CARTELLE', 'MY FOLDERS')}</div>
            {renderSidebarFolders('')}

            <div className="bottom">
              <div className="theme-switch" role="group" aria-label="Tema">
                <button
                  type="button"
                  title="Tema chiaro"
                  aria-label="Tema chiaro"
                  aria-pressed={!dark}
                  onClick={() => setDark(false)}
                >
                  <Sun size={19} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title="Tema scuro"
                  aria-label="Tema scuro"
                  aria-pressed={dark}
                  onClick={() => setDark(true)}
                >
                  <Moon size={19} aria-hidden="true" />
                </button>
              </div>
              <small>JarvisNotes · v0.3.0</small>
            </div>
          </>
        )}
      </aside>

      <main>
        <header>
          <span>
            Workspace / {view}
            {parent && view === 'I miei file' ? ' / ' + parent.name : ''}
          </span>

          <div className="account" ref={accountRef}>
            <span className="account-label">{savedNickname}</span>
            <button
              ref={accountButton}
              type="button"
              className="account-avatar"
              aria-label="Menu account"
              aria-expanded={accountOpen}
              aria-controls="account-panel"
              onClick={() => {
                setAccountOpen(!accountOpen);
                setAccountEdit(false);
                setAccountSettings(false);
                setAccountError('');
              }}
            >
              <UserRound size={20} />
            </button>

            {accountOpen && (
              <div id="account-panel" className="account-panel">
                <div className="account-profile">
                  <span className="account-profile-icon">
                    <UserRound size={22} />
                  </span>
                  <div className="account-identity">
                    <strong>{savedNickname}</strong>
                    <small>{tr('Account personale', 'Personal account')}</small>
                  </div>
                  <button
                    type="button"
                    className="account-pencil"
                    title="Modifica nickname"
                    aria-label="Modifica nickname"
                    disabled={busy}
                    onClick={() => {
                      setAccountName(savedNickname);
                      setAccountEdit(!accountEdit);
                      setAccountSettings(false);
                      setAccountError('');
                    }}
                  >
                    <Pencil size={16} />
                  </button>
                </div>

                {accountEdit && (
                  <form
                    className="account-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void updateAccountName();
                    }}
                  >
                    <label>
                      Nuovo nickname
                      <input
                        autoFocus
                        required
                        minLength={2}
                        maxLength={30}
                        value={accountName}
                        onChange={(e) => setAccountName(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="account-save"
                      disabled={busy || accountName.trim().length < 2}
                    >
                      Salva nickname
                    </button>
                  </form>
                )}

                <div className="account-divider" />
                <button
                  type="button"
                  className="account-action"
                  disabled={busy}
                  onClick={openAccountSwitcher}
                >
                  <LogIn size={18} /> {tr('Cambia account', 'Switch account')}
                </button>
                <button
                  type="button"
                  className="account-action"
                  onClick={() => {
                    setAccountOpen(false);
                    setAccountEdit(false);
                    setAccountSettings(true);
                    setSettingsSection('general');
                    setSettingsMessage('');
                    setSettingsEmail('');
                    setSettingsPassword('');
                    setSettingsConfirm('');
                  }}
                >
                  <Settings size={18} /> {tr('Impostazioni', 'Settings')}{' '}
                  <ChevronRight size={15} className="account-chevron" />
                </button>
                {accountError && (
                  <p className="error" role="alert">
                    {accountError}
                  </p>
                )}
                <div className="account-divider" />
                <button
                  type="button"
                  className="account-action"
                  disabled={busy}
                  onClick={() => void signOutUser()}
                >
                  <LogOut size={18} /> {tr('Esci dall’account', 'Sign out')}
                </button>
              </div>
            )}
          </div>
        </header>

        <section className="content">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {busy && <p role="status">Operazione in corso…</p>}

          {view === 'Home' ? (
            <>
              <p className="eyebrow">IL TUO WORKSPACE</p>
              <h1 className="home-title" data-testid="home-title">
                <span
                  ref={homeTitleTextRef}
                  className={`home-title-text ${showStartupIntro ? 'home-title-hidden' : ''}`}
                >
                  JarvisNotes
                </span>
              </h1>
              <p className="muted">Organizza, impara e ripassa. Tutto in un unico posto.</p>

              <div className="home-search">
                <Search size={20} aria-hidden="true" />
                <input
                  aria-label="Cerca file per nome"
                  placeholder="Cerca file per nome..."
                  value={homeQuery}
                  onChange={(e) => setHomeQuery(e.target.value)}
                />
                {homeQuery.length > 0 && (
                  <button
                    type="button"
                    className="home-search-clear"
                    aria-label="Cancella ricerca"
                    onClick={() => setHomeQuery('')}
                  >
                    ×
                  </button>
                )}
              </div>

              {hasHomeQuery && (
                <div className="home-search-results" data-testid="home-search-results">
                  <div className="home-search-results-head">
                    <span>
                      {homeSearchResults.length === 1
                        ? '1 file trovato'
                        : `${homeSearchResults.length} file trovati`}
                    </span>
                    <button type="button" onClick={() => setHomeQuery('')}>
                      Chiudi ricerca
                    </button>
                  </div>
                  {homeSearchResults.length > 0 ? (
                    homeSearchResults.map(({ item: res, folderPath }) => (
                      <button
                        type="button"
                        key={res.id}
                        className="home-search-row"
                        onClick={() => openItem(res)}
                      >
                        <span className="home-search-row-info">
                          <span className="fileicon" aria-hidden="true">
                            ▤
                          </span>
                          <span className="home-search-row-text">
                            <strong>{res.name}</strong>
                            <small>
                              {folderPath} · {Math.ceil((res.size || 0) / 1024)} KB
                            </small>
                          </span>
                        </span>
                        <span aria-hidden="true">›</span>
                      </button>
                    ))
                  ) : (
                    <p className="home-search-empty">
                      Nessun file trovato per «{homeQuery.trim().replace(/\s+/g, ' ')}».
                    </p>
                  )}
                </div>
              )}

              <div className="cards">
                <button
                  type="button"
                  className="tile"
                  onClick={() => navigate('I miei file')}
                >
                  <span className="tileicon" aria-hidden="true">
                    <Folder size={30} />
                  </span>
                  <h2>I miei file</h2>
                  <p>Organizza il materiale delle lezioni.</p>
                </button>

                <button
                  type="button"
                  className="tile"
                  onClick={() => navigate('Assistente IA')}
                >
                  <span className="tileicon" aria-hidden="true">
                    ✦
                  </span>
                  <h2>Assistente IA</h2>
                  <p>Trasforma i documenti in strumenti di studio.</p>
                </button>
              </div>

              <button
                type="button"
                className={`tile home-upload-banner ${homeDragActive ? 'drag-active' : ''}`}
                data-testid="home-upload-dropzone"
                onClick={() => homeUploadInput.current?.click()}
                onDragEnter={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    setHomeDragActive(true);
                  }
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    setHomeDragActive(true);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setHomeDragActive(false);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setHomeDragActive(false);
                  if (e.dataTransfer.types.includes(dragType)) {
                    clearDrag();
                    return;
                  }
                  startHomeUpload(e.dataTransfer.files);
                }}
              >
                <span className="home-upload-banner-main">
                  <span className="tileicon" aria-hidden="true">
                    <Upload size={26} />
                  </span>
                  <span>
                    <h2>Carica file</h2>
                    <p>Trascina qui uno o più file oppure apri la cartella dal dispositivo.</p>
                  </span>
                </span>
                <span className="home-upload-action">Seleziona dal dispositivo →</span>
              </button>

              <input
                ref={homeUploadInput}
                type="file"
                multiple
                accept=".pdf,.pptx,.docx"
                hidden
                onChange={(e) => startHomeUpload(e.target.files)}
              />

              <h2>Cartelle recenti</h2>
              {items
                .filter((x) => x.kind === 'folder' && !x.parent)
                .sort(folderSort)
                .slice(0, 6)
                .map((x) => (
                  <button
                    type="button"
                    className="recent"
                    key={x.id}
                    onClick={() => openItem(x)}
                  >
                    <span className="recent-label">
                      <Folder size={18} className="folder-glyph" />
                      <span>{x.name}</span>
                    </span>
                    <ChevronRight size={16} className="recent-arrow" aria-hidden="true" />
                  </button>
                ))}
              {!items.some((x) => x.kind === 'folder') && (
                <p className="muted">Non hai ancora cartelle. Inizia da I miei file.</p>
              )}
            </>
          ) : view === 'I miei file' ? (
            <>
              <nav className="file-trail" aria-label="Percorso cartella">
                {[{ id: '', name: 'I miei file' }, ...getTrail(items, folder)].map((f, i) => (
                  <span key={f.id}>
                    {i > 0 && <ChevronRight size={14} />}
                    <button
                      type="button"
                      className={dropTarget === (f.id || 'root') ? 'drop-target' : ''}
                      onDragOver={(e) => overFolder(e, f.id)}
                      onDragLeave={leaveFolder}
                      onDrop={(e) => dropFile(e, f.id)}
                      onClick={() => navigate('I miei file', f.id)}
                    >
                      {f.name}
                    </button>
                  </span>
                ))}
              </nav>

              <h1>{parent?.name || 'I miei file'}</h1>
              {parent && (
                <button
                  type="button"
                  className={
                    'plain ' + (dropTarget === (parent.parent || 'root') ? 'drop-target' : '')
                  }
                  onDragOver={(e) => overFolder(e, parent.parent)}
                  onDragLeave={leaveFolder}
                  onDrop={(e) => dropFile(e, parent.parent)}
                  onClick={() => navigate('I miei file', parent.parent)}
                >
                  ← Torna indietro
                </button>
              )}

              <div className="toolbar">
                <input
                  aria-label="Cerca file"
                  placeholder="Cerca file e cartelle…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button type="button" onClick={create}>
                  + Cartella
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => input.current?.click()}
                >
                  ↑ Carica file
                </button>
                <input
                  ref={input}
                  type="file"
                  multiple
                  accept=".pdf,.pptx,.docx"
                  hidden
                  onChange={(e) => void upload(e.target.files)}
                />
              </div>

              <div
                className="files"
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.types.includes(dragType)) {
                    clearDrag();
                    return;
                  }
                  void upload(e.dataTransfer.files);
                }}
              >
                {visible.map((x) => (
                  <div
                    className={
                      'file draggable-file ' +
                      (dragged === x.id ? 'dragging-file ' : '') +
                      (dropTarget === x.id
                        ? dropZone === 'inside'
                          ? 'drop-target'
                          : 'drop-' + dropZone
                        : '')
                    }
                    key={x.id}
                    draggable={!busy}
                    onDragStart={(e) => startDrag(e, x)}
                    onDragEnd={clearDrag}
                    onDragOver={(e) => {
                      if (x.kind === 'folder') overFolder(e, x.id, true);
                    }}
                    onDragLeave={leaveFolder}
                    onDrop={(e) => {
                      if (x.kind === 'folder') dropFile(e, x.id, true);
                    }}
                  >
                    <button
                      type="button"
                      className="filename"
                      onClick={() => openItem(x)}
                    >
                      <span className={x.kind === 'folder' ? 'foldericon' : 'fileicon'}>
                        {x.kind === 'folder' ? (
                          <Folder size={29} className="folder-glyph" />
                        ) : (
                          '▤'
                        )}
                      </span>
                      <span>
                        {x.name}
                        <small>
                          {x.kind === 'folder'
                            ? 'Cartella'
                            : Math.ceil((x.size || 0) / 1024) + ' KB'}
                        </small>
                      </span>
                    </button>
                    {x.kind === 'file' && (
                      <button
                        type="button"
                        title="Sposta in…"
                        aria-label={'Sposta ' + x.name}
                        onClick={() => chooseMove(x)}
                      >
                        <FolderInput size={18} />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Rinomina"
                      aria-label={'Rinomina ' + x.name}
                      onClick={() => rename(x)}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      title="Elimina"
                      aria-label={'Elimina ' + x.name}
                      onClick={() => void remove(x)}
                    >
                      ×
                    </button>
                  </div>
                ))}

                {!visible.length && (
                  <div className="empty">
                    <Folder size={32} className="folder-glyph" />
                    <h2>Nessun elemento</h2>
                    <p>Trascina qui i documenti o crea una cartella.</p>
                  </div>
                )}
              </div>
            </>
          ) : view === 'Documento' && current ? (
            <>
              <button
                type="button"
                className="plain"
                onClick={() => navigate('I miei file', current.parent)}
              >
                ← Torna alla cartella
              </button>
              <h1>{stripFileExtension(current)}</h1>
              <div className="tabs">
                {tabs.map((t) => (
                  <button
                    type="button"
                    key={t}
                    className={tab === t ? 'selected' : ''}
                    onClick={() => setTab(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>

              {tab === 'Originale' ? (
                <>
                  {url && current.mime !== 'application/pdf' && (
                    <a className="download" href={url} download={current.name}>
                      Scarica originale
                    </a>
                  )}
                  {url && current.mime === 'application/pdf' && (
                    <PdfViewer key={current.id} url={url} name={current.name} />
                  )}
                </>
              ) : tab === 'Riassunto' ? (
                <SummaryPanel key={current.id} userId={session.user.id} item={current} />
              ) : tab === 'Quiz' ? (
                <StudyToolsPanel
                  key={`${current.id}-quiz`}
                  userId={session.user.id}
                  item={current}
                  mode="quiz"
                />
              ) : tab === 'Flashcard' ? (
                <StudyToolsPanel
                  key={`${current.id}-flashcards`}
                  userId={session.user.id}
                  item={current}
                  mode="flashcards"
                />
              ) : (
                <StudyToolsPanel
                  key={`${current.id}-explain`}
                  userId={session.user.id}
                  item={current}
                  mode="explain_short"
                />
              )}
            </>
          ) : (
            <>
              <h1>{view}</h1>
              <div className="empty">
                {view === 'Assistente IA' ? '✦' : '♧'}
                <h2>
                  {view === 'Assistente IA'
                    ? 'Studia con i tuoi documenti'
                    : 'Condividi il tuo materiale'}
                </h2>
                <p>Questa sezione sarà attivata quando collegheremo i servizi online.</p>
              </div>
            </>
          )}
        </section>
      </main>

      <AccountSwitcherModal
        open={accountSwitcherOpen}
        profiles={savedProfiles}
        activeUserId={session.user.id}
        busy={busy}
        errorMessage={accountSwitcherError}
        tr={tr}
        onClose={() => {
          setAccountSwitcherOpen(false);
          setAccountSwitcherError('');
        }}
        onSwitchProfile={(profile) => void handleSwitchToProfile(profile)}
        onLogoutProfile={handleLogoutProfile}
        onCreateNewProfile={handleCreateNewProfileFromSwitcher}
      />

      <HomeUploadModal
        files={homeUploadFiles}
        folders={allFoldersWithPaths}
        busy={busy}
        errorMessage={homeUploadError}
        onClose={() => {
          setHomeUploadFiles([]);
          setHomeUploadError('');
        }}
        onSaveToExisting={saveHomeFilesToExisting}
        onCreateFolderAndSave={createFolderAndSaveHomeFiles}
        onSaveWithAi={saveHomeFilesWithAi}
      />

      <dialog
        ref={uploadDialog}
        className="upload-dialog"
        aria-labelledby="upload-title"
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) setPendingUpload(null);
        }}
      >
        {pendingFile && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void confirmUpload();
            }}
          >
            <div className="upload-heading">
              <div>
                <h2 id="upload-title">Personalizza il nome del file</h2>
                <p className="muted">{pendingFile.name}</p>
              </div>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={busy}
                onClick={() => setPendingUpload(null)}
              >
                ×
              </button>
            </div>
            <p className="muted">Come vuoi salvare questo documento?</p>
            <label className="upload-option">
              <input
                type="radio"
                name="upload-mode"
                checked={uploadMode === 'original'}
                disabled={busy}
                onChange={() => setUploadMode('original')}
              />
              <span>
                <strong>Mantieni il nome originale</strong>
                <small>Salva senza modifiche.</small>
              </span>
            </label>
            <label className="upload-option">
              <input
                type="radio"
                name="upload-mode"
                checked={uploadMode === 'custom'}
                disabled={busy}
                onChange={() => setUploadMode('custom')}
              />
              <span>
                <strong>Scegli un nome personalizzato</strong>
                <small>Inserisci il titolo del documento.</small>
              </span>
            </label>
            {uploadMode === 'custom' && (
              <label className="upload-custom">
                Nome del documento
                <div>
                  <input
                    autoFocus
                    required
                    maxLength={205}
                    disabled={busy}
                    value={uploadName}
                    onChange={(e) => setUploadName(e.target.value)}
                  />
                  <span>{extension}</span>
                </div>
              </label>
            )}
            <label className="upload-option upload-future">
              <input type="radio" disabled name="upload-mode" />
              <span>
                <strong>✦ Genera nome con IA</strong>
                <small>Disponibile in un prossimo aggiornamento.</small>
              </span>
            </label>
            <div className="upload-preview">
              <small>Il documento verrà salvato come:</small>
              <strong>{finalName}</strong>
            </div>
            {pendingUpload && pendingUpload.files.length > 1 && (
              <p className="muted">File ancora da confermare: {pendingUpload.files.length}</p>
            )}
            {uploadError && (
              <p role="alert" className="error">
                {uploadError}
              </p>
            )}
            <div className="upload-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingUpload(null)}
              >
                Annulla
              </button>
              <button type="submit" className="upload-primary" disabled={busy}>
                {busy ? 'Caricamento…' : 'Carica documento'}
              </button>
            </div>
          </form>
        )}
      </dialog>

      <dialog
        ref={folderDialog}
        className="upload-dialog folder-dialog"
        aria-labelledby="folder-title"
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) setFolderDraft(null);
        }}
      >
        {folderDraft && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void confirmFolder();
            }}
          >
            <div className="upload-heading">
              <div className="folder-heading-content">
                <span className="folder-modal-icon">
                  <FolderPlus size={24} />
                </span>
                <div>
                  <h2 id="folder-title">Nuova cartella</h2>
                  <p className="muted">Organizza il tuo materiale di studio.</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={busy}
                onClick={() => setFolderDraft(null)}
              >
                ×
              </button>
            </div>
            <label className="upload-custom">
              Nome della cartella
              <input
                autoFocus
                required
                maxLength={200}
                placeholder="Es. Programmazione Java"
                value={folderName}
                disabled={busy}
                onChange={(e) => {
                  setFolderName(e.target.value);
                  setFolderError('');
                }}
              />
            </label>
            <div className="upload-preview folder-preview">
              <Folder size={20} aria-hidden="true" />
              <strong>{folderName.trim() || 'Nuova cartella'}</strong>
            </div>
            {folderError && (
              <p role="alert" className="error">
                {folderError}
              </p>
            )}
            <div className="upload-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setFolderDraft(null)}
              >
                Annulla
              </button>
              <button
                type="submit"
                className="upload-primary"
                disabled={busy || !folderName.trim()}
              >
                {busy ? 'Creazione…' : 'Crea cartella'}
              </button>
            </div>
          </form>
        )}
      </dialog>

      <dialog
        ref={editDialog}
        className="upload-dialog folder-dialog"
        aria-labelledby="edit-title"
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) setEdit(null);
        }}
      >
        {edit && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveEdit();
            }}
          >
            <div className="upload-heading">
              <div className="folder-heading-content">
                <span className="folder-modal-icon">
                  {edit.mode === 'rename' ? <Pencil size={24} /> : <FolderInput size={24} />}
                </span>
                <div>
                  <h2 id="edit-title">
                    {edit.mode === 'rename'
                      ? 'Rinomina ' + (edit.item.kind === 'file' ? 'documento' : 'cartella')
                      : 'Sposta in…'}
                  </h2>
                  <p className="muted">{edit.item.name}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Chiudi"
                disabled={busy}
                onClick={() => setEdit(null)}
              >
                ×
              </button>
            </div>

            {edit.mode === 'rename' ? (
              <>
                <label className="upload-custom">
                  Nuovo nome
                  <div>
                    <input
                      autoFocus
                      required
                      maxLength={200}
                      value={editName}
                      disabled={busy}
                      onChange={(e) => {
                        setEditName(e.target.value);
                        setEditError('');
                      }}
                    />
                    <span>{getFileSuffix(edit.item)}</span>
                  </div>
                </label>
                <div className="upload-preview">
                  <small>Anteprima del nome</small>
                  <strong>
                    {editName.trim()}
                    {editName.trim().toLowerCase().endsWith(getFileSuffix(edit.item).toLowerCase())
                      ? ''
                      : getFileSuffix(edit.item)}
                  </strong>
                </div>
              </>
            ) : (
              <>
                <div className="upload-preview">
                  <small>Destinazione</small>
                  <strong>
                    I miei file{' '}
                    {getTrail(items, destination)
                      .map((f) => ' / ' + f.name)
                      .join('')}
                  </strong>
                </div>
                <div className="move-list">
                  <button
                    type="button"
                    disabled={busy || !destination}
                    onClick={() => setDestination('')}
                  >
                    <Folder size={18} /> I miei file (directory principale)
                  </button>
                  {destination && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setDestination(items.find((f) => f.id === destination)?.parent || '')
                      }
                    >
                      <ArrowUp size={18} /> Cartella superiore
                    </button>
                  )}
                  {items
                    .filter((f) => f.kind === 'folder' && f.parent === destination)
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((f) => (
                      <button
                        type="button"
                        key={f.id}
                        disabled={busy}
                        onClick={() => setDestination(f.id)}
                      >
                        <Folder size={18} />
                        <span>{f.name}</span>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                </div>
              </>
            )}

            {editError && (
              <p role="alert" className="error">
                {editError}
              </p>
            )}
            <div className="upload-actions">
              <button type="button" disabled={busy} onClick={() => setEdit(null)}>
                Annulla
              </button>
              <button
                type="submit"
                className="upload-primary"
                disabled={
                  busy ||
                  (edit.mode === 'rename'
                    ? !editName.trim()
                    : destination === edit.item.parent)
                }
              >
                {busy ? 'Salvataggio…' : edit.mode === 'rename' ? 'Salva modifiche' : 'Sposta qui'}
              </button>
            </div>
          </form>
        )}
      </dialog>

      <dialog
        ref={settingsDialog}
        className="settings-modal"
        aria-labelledby="settings-title"
        onCancel={(e) => {
          e.preventDefault();
          closeSettings();
        }}
      >
        <div className="settings-top">
          <Settings size={22} />
          <h2 id="settings-title">{tr('Impostazioni', 'Settings')}</h2>
          <button
            type="button"
            aria-label={tr('Chiudi', 'Close')}
            disabled={settingsBusy}
            onClick={closeSettings}
          >
            ×
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav">
            <button
              type="button"
              aria-pressed={settingsSection === 'general'}
              onClick={() => {
                setSettingsSection('general');
                setSettingsMessage('');
              }}
            >
              <Settings size={17} />
              {tr('Generale', 'General')}
            </button>
            <button
              type="button"
              aria-pressed={settingsSection === 'account'}
              onClick={() => {
                setSettingsSection('account');
                setSettingsMessage('');
              }}
            >
              <UserRound size={17} />
              Account
            </button>
          </nav>

          <div className="settings-content">
            {settingsSection === 'general' ? (
              <>
                <h2>{tr('Generale', 'General')}</h2>
                <label className="settings-row">
                  <span>
                    {tr('Lingua', 'Language')}
                    <small>
                      {tr(
                        'Lingua delle impostazioni e navigazione',
                        'Settings and navigation language',
                      )}
                    </small>
                  </span>
                  <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                    <option value="it">Italiano</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <div className="settings-row">
                  <span>{tr('Aspetto', 'Appearance')}</span>
                  <div className="settings-themes">
                    <button
                      type="button"
                      aria-pressed={!dark}
                      onClick={() => setDark(false)}
                    >
                      <Sun size={16} />
                      {tr('Chiaro', 'Light')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={dark}
                      onClick={() => setDark(true)}
                    >
                      <Moon size={16} />
                      {tr('Scuro', 'Dark')}
                    </button>
                  </div>
                </div>
                <label className="settings-row">
                  <span>{tr('Dimensione caratteri', 'Font size')}</span>
                  <select value={fontSize} onChange={(e) => setFontSize(e.target.value)}>
                    <option value="small">{tr('Piccola', 'Small')}</option>
                    <option value="normal">{tr('Normale', 'Normal')}</option>
                    <option value="large">{tr('Grande', 'Large')}</option>
                    <option value="xlarge">{tr('Molto grande', 'Extra large')}</option>
                  </select>
                </label>
              </>
            ) : (
              <>
                <h2>Account</h2>
                <form
                  className="settings-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void changeCredential('email');
                  }}
                >
                  <label>
                    {tr('Email attuale', 'Current email')}
                    <small>{session.user.email}</small>
                  </label>
                  <label>
                    {tr('Nuova email', 'New email')}
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={settingsEmail}
                      onChange={(e) => setSettingsEmail(e.target.value)}
                    />
                  </label>
                  <button type="submit" disabled={settingsBusy}>
                    {tr('Modifica email', 'Change email')}
                  </button>
                </form>
                <form
                  className="settings-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void changeCredential('password');
                  }}
                >
                  <label>
                    {tr('Nuova password', 'New password')}
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={settingsPassword}
                      onChange={(e) => setSettingsPassword(e.target.value)}
                    />
                  </label>
                  <label>
                    {tr('Conferma password', 'Confirm password')}
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={settingsConfirm}
                      onChange={(e) => setSettingsConfirm(e.target.value)}
                    />
                  </label>
                  <button type="submit" disabled={settingsBusy}>
                    {tr('Modifica password', 'Change password')}
                  </button>
                </form>
                {settingsMessage && <p role="status">{settingsMessage}</p>}
              </>
            )}
          </div>
        </div>
      </dialog>
    </div>
  );
}
