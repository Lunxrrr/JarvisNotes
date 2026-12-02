import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { createSamplePdfBlob } from '../utils/samplePdf';
import { collectDescendantIds, type WorkspaceItem } from '../utils/workspace';

export type AuthUser = {
  id: string;
  email: string;
  nickname: string;
};

export type AppSession = {
  user: AuthUser;
};

export type SavedProfile = {
  id: string;
  email: string;
  nickname: string;
  lastUsedAt: number;
  accessToken?: string;
  refreshToken?: string;
};

type StoredLocalAccount = {
  id: string;
  email: string;
  nickname: string;
  salt: string;
  passwordHash: string;
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseKey =
  (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined);

export const hasSupabaseConfig = Boolean(supabaseUrl && supabaseKey);

export const supabase: SupabaseClient | null = hasSupabaseConfig
  ? createClient(supabaseUrl!, supabaseKey!)
  : null;

const LOCAL_ITEMS_KEY = 'jarvisnotes-items';
const LEGACY_ITEMS_KEY = 'uninotes-items';
const LOCAL_USER_KEY = 'jarvisnotes-local-user';
const LOCAL_ACCOUNTS_KEY = 'jarvisnotes-local-accounts';
const SAVED_PROFILES_KEY = 'jarvisnotes-saved-profiles';
const LOCAL_SEEDED_KEY = 'jarvisnotes-seeded-v1';

const DEFAULT_LOCAL_USER: AuthUser = {
  id: 'local-riccardo',
  email: 'riccardo@jarvisnotes.app',
  nickname: 'Riccardo',
};

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.length % 2 === 0 ? hex : '0' + hex;
  const buffer = new ArrayBuffer(clean.length / 2);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

async function hashLocalPassword(password: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex),
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function readLocalAccounts(): StoredLocalAccount[] {
  const raw = localStorage.getItem(LOCAL_ACCOUNTS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredLocalAccount[]) : [];
  } catch {
    return [];
  }
}

function writeLocalAccounts(accounts: StoredLocalAccount[]): void {
  localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
}

export function getSavedProfiles(): SavedProfile[] {
  const raw = localStorage.getItem(SAVED_PROFILES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as SavedProfile[])
      .filter((p) => p && typeof p.id === 'string' && typeof p.email === 'string')
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  } catch {
    return [];
  }
}

export function upsertSavedProfile(profile: Omit<SavedProfile, 'lastUsedAt'>): SavedProfile[] {
  const list = getSavedProfiles().filter((p) => p.id !== profile.id);
  const next: SavedProfile[] = [
    {
      ...profile,
      lastUsedAt: Date.now(),
    },
    ...list,
  ];
  localStorage.setItem(SAVED_PROFILES_KEY, JSON.stringify(next));
  return next;
}

export function removeSavedProfile(profileId: string): SavedProfile[] {
  const next = getSavedProfiles().filter((p) => p.id !== profileId);
  localStorage.setItem(SAVED_PROFILES_KEY, JSON.stringify(next));
  return next;
}

export async function registerLocalAccount(
  rawEmail: string,
  password: string,
  rawNickname: string,
): Promise<AuthUser> {
  const normalizedEmail = rawEmail.trim().toLowerCase();
  const nickname = rawNickname.trim();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('Inserisci un indirizzo email valido.');
  }
  if (nickname.length < 2 || nickname.length > 30) {
    throw new Error('Il nickname deve contenere da 2 a 30 caratteri.');
  }
  if (password.length < 8) {
    throw new Error('La password deve contenere almeno 8 caratteri.');
  }

  const accounts = readLocalAccounts();
  if (accounts.some((acc) => acc.email.toLowerCase() === normalizedEmail)) {
    throw new Error('Esiste già un account registrato con questa email.');
  }

  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const passwordHash = await hashLocalPassword(password, salt);
  const user: AuthUser = {
    id: 'local-' + normalizedEmail,
    email: rawEmail.trim(),
    nickname,
  };

  accounts.push({
    id: user.id,
    email: user.email,
    nickname: user.nickname,
    salt,
    passwordHash,
  });
  writeLocalAccounts(accounts);
  setLocalUser(user);
  upsertSavedProfile(user);
  return user;
}

export async function loginLocalAccount(rawEmail: string, password: string): Promise<AuthUser> {
  const normalizedEmail = rawEmail.trim().toLowerCase();
  if (!normalizedEmail || !password) {
    throw new Error('Credenziali sbagliate');
  }

  const accounts = readLocalAccounts();
  const match = accounts.find((acc) => acc.email.toLowerCase() === normalizedEmail);
  if (!match || !match.salt || !match.passwordHash) {
    throw new Error('Credenziali sbagliate');
  }

  const candidateHash = await hashLocalPassword(password, match.salt);
  if (!constantTimeEqual(candidateHash, match.passwordHash)) {
    throw new Error('Credenziali sbagliate');
  }

  const user: AuthUser = {
    id: match.id,
    email: match.email,
    nickname: match.nickname,
  };
  setLocalUser(user);
  upsertSavedProfile(user);
  return user;
}

export async function updateLocalAccountPassword(
  uid: string,
  email: string,
  nickname: string,
  newPassword: string,
): Promise<void> {
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const passwordHash = await hashLocalPassword(newPassword, salt);
  const accounts = readLocalAccounts();
  const idx = accounts.findIndex((a) => a.id === uid || a.email.toLowerCase() === email.toLowerCase());
  const record: StoredLocalAccount = {
    id: uid,
    email: email.trim(),
    nickname: nickname.trim(),
    salt,
    passwordHash,
  };
  if (idx >= 0) {
    accounts[idx] = record;
  } else {
    accounts.push(record);
  }
  writeLocalAccounts(accounts);
}

export function updateLocalAccountProfile(
  uid: string,
  update: { email?: string; nickname?: string },
): void {
  const accounts = readLocalAccounts();
  const idx = accounts.findIndex((a) => a.id === uid);
  if (idx >= 0) {
    accounts[idx] = {
      ...accounts[idx],
      email: update.email !== undefined ? update.email : accounts[idx].email,
      nickname: update.nickname !== undefined ? update.nickname : accounts[idx].nickname,
    };
    writeLocalAccounts(accounts);
  }
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('jarvisnotes-files', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('files')) {
        req.result.createObjectStore('files');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idbBlobOp(
  id: string,
  mode: 'get' | 'put' | 'delete',
  file?: Blob,
): Promise<Blob | undefined> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', mode === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('files');
    const req = mode === 'get' ? store.get(id) : mode === 'put' ? store.put(file, id) : store.delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve(req.result as Blob | undefined);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

function getLocalItemsKey(uid?: string): string {
  if (!uid || uid === DEFAULT_LOCAL_USER.id) return LOCAL_ITEMS_KEY;
  return `${LOCAL_ITEMS_KEY}:${uid}`;
}

function readLocalItems(uid?: string): WorkspaceItem[] {
  const key = getLocalItemsKey(uid);
  const raw =
    localStorage.getItem(key) ??
    (key === LOCAL_ITEMS_KEY ? localStorage.getItem(LEGACY_ITEMS_KEY) : null);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as WorkspaceItem[];
  } catch {
    return [];
  }
}

function writeLocalItems(items: WorkspaceItem[], uid?: string): void {
  localStorage.setItem(getLocalItemsKey(uid), JSON.stringify(items));
}

export async function ensureLocalSeed(uid?: string): Promise<void> {
  if (hasSupabaseConfig) return;
  if (uid && uid !== DEFAULT_LOCAL_USER.id) return;
  if (localStorage.getItem(LOCAL_SEEDED_KEY)) return;

  const existing = readLocalItems(DEFAULT_LOCAL_USER.id);
  if (existing.length === 0) {
    const progId = 'seed-folder-prog';
    const mathId = 'seed-folder-math';
    const pdfId = 'seed-doc-eccezioni';
    const seeded: WorkspaceItem[] = [
      { id: progId, name: 'Programmazione', parent: '', kind: 'folder', position: 0 },
      { id: mathId, name: 'Analisi Matematica', parent: '', kind: 'folder', position: 1 },
      {
        id: pdfId,
        name: 'Eccezioni.pdf',
        parent: progId,
        kind: 'file',
        size: 24576,
        path: 'local/' + pdfId,
        mime: 'application/pdf',
      },
    ];
    writeLocalItems(seeded, DEFAULT_LOCAL_USER.id);
    const sampleBlob = createSamplePdfBlob('Eccezioni - Capitolo 7');
    await idbBlobOp(pdfId, 'put', sampleBlob);
  }
  localStorage.setItem(LOCAL_SEEDED_KEY, '1');
}

export function getLocalUser(): AuthUser | null {
  const raw = localStorage.getItem(LOCAL_USER_KEY);
  if (!raw) {
    localStorage.setItem(LOCAL_USER_KEY, JSON.stringify(DEFAULT_LOCAL_USER));
    upsertSavedProfile(DEFAULT_LOCAL_USER);
    return DEFAULT_LOCAL_USER;
  }
  if (raw === 'signed-out') return null;
  try {
    const user = JSON.parse(raw) as AuthUser;
    if (user && user.id && getSavedProfiles().length === 0) {
      upsertSavedProfile(user);
    }
    return user;
  } catch {
    return DEFAULT_LOCAL_USER;
  }
}

export function setLocalUser(user: AuthUser | null): void {
  if (!user) {
    localStorage.setItem(LOCAL_USER_KEY, 'signed-out');
  } else {
    localStorage.setItem(LOCAL_USER_KEY, JSON.stringify(user));
  }
}

export function toAppSession(supabaseSession: Session | null): AppSession | null {
  if (!supabaseSession) return null;
  const nick =
    typeof supabaseSession.user.user_metadata?.nickname === 'string'
      ? supabaseSession.user.user_metadata.nickname.trim()
      : '';
  return {
    user: {
      id: supabaseSession.user.id,
      email: supabaseSession.user.email || '',
      nickname: nick,
    },
  };
}

export async function fetchWorkspaceItems(uid: string): Promise<WorkspaceItem[]> {
  if (supabase) {
    const [f, d] = await Promise.all([
      supabase.from('folders').select('*').eq('user_id', uid),
      supabase.from('documents').select('*').eq('user_id', uid),
    ]);
    if (f.error) throw new Error(f.error.message);
    if (d.error) throw new Error(d.error.message);
    return [
      ...f.data.map((x) => ({
        id: x.id as string,
        name: x.name as string,
        parent: (x.parent_id as string | null) || '',
        kind: 'folder' as const,
        position: (x.sort_order as number | null) ?? (x.position as number | null) ?? 0,
      })),
      ...d.data.map((x) => ({
        id: x.id as string,
        name: x.name as string,
        parent: (x.folder_id as string | null) || '',
        kind: 'file' as const,
        size: x.file_size as number,
        path: x.file_path as string,
        mime: x.file_type as string,
      })),
    ];
  }
  await ensureLocalSeed(uid);
  return readLocalItems(uid);
}

export async function createWorkspaceFolder(
  uid: string,
  name: string,
  parent: string,
): Promise<WorkspaceItem> {
  if (supabase) {
    const { data, error } = await supabase
      .from('folders')
      .insert({
        user_id: uid,
        name,
        parent_id: parent || null,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: data.id as string,
      name: data.name as string,
      parent: (data.parent_id as string | null) || '',
      kind: 'folder',
      position: (data.sort_order as number | null) ?? (data.position as number | null) ?? 0,
    };
  }
  const items = readLocalItems(uid);
  const siblings = items.filter((i) => i.kind === 'folder' && i.parent === parent);
  const created: WorkspaceItem = {
    id: crypto.randomUUID(),
    name,
    parent,
    kind: 'folder',
    position: siblings.length,
  };
  items.push(created);
  writeLocalItems(items, uid);
  return created;
}

export async function uploadWorkspaceFile(uid: string, file: File, parent: string): Promise<void> {
  const id = crypto.randomUUID();
  const mime =
    file.type ||
    (/\.pdf$/i.test(file.name)
      ? 'application/pdf'
      : /\.pptx$/i.test(file.name)
        ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

  if (supabase) {
    const path = uid + '/' + id;
    const up = await supabase.storage.from('documents').upload(path, file, { contentType: mime });
    if (up.error) throw new Error(up.error.message);
    const row = await supabase.from('documents').insert({
      id,
      user_id: uid,
      folder_id: parent || null,
      name: file.name,
      file_path: path,
      file_type: mime,
      file_size: file.size,
    });
    if (row.error) {
      await supabase.storage.from('documents').remove([path]);
      throw new Error(row.error.message);
    }
    return;
  }

  await idbBlobOp(id, 'put', file);
  const items = readLocalItems(uid);
  items.push({
    id,
    name: file.name,
    parent,
    kind: 'file',
    size: file.size,
    path: 'local/' + id,
    mime,
  });
  writeLocalItems(items, uid);
}

export async function renameOrMoveWorkspaceItem(
  uid: string,
  item: WorkspaceItem,
  update: { name?: string; parent?: string },
): Promise<void> {
  if (supabase) {
    const payload =
      update.name !== undefined
        ? { name: update.name }
        : item.kind === 'folder'
          ? { parent_id: update.parent || null }
          : { folder_id: update.parent || null };
    const { error } = await supabase
      .from(item.kind === 'folder' ? 'folders' : 'documents')
      .update(payload)
      .eq('id', item.id)
      .eq('user_id', uid)
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    return;
  }

  const items = readLocalItems(uid).map((x) => {
    if (x.id !== item.id) return x;
    return {
      ...x,
      name: update.name !== undefined ? update.name : x.name,
      parent: update.parent !== undefined ? update.parent : x.parent,
    };
  });
  writeLocalItems(items, uid);
}

export async function moveWorkspaceFolderOrder(
  uid: string,
  movingId: string,
  newParent: string,
  orderedIds: string[],
): Promise<void> {
  if (supabase) {
    const { error } = await supabase.rpc('move_uninotes_folder', {
      moving_id: movingId,
      new_parent: newParent || null,
      ordered_ids: orderedIds,
    });
    if (error) throw new Error(error.message);
    return;
  }

  const orderMap = new Map<string, number>();
  orderedIds.forEach((id, idx) => orderMap.set(id, idx));
  const items = readLocalItems(uid).map((x) => {
    if (x.id === movingId) {
      return { ...x, parent: newParent, position: orderMap.get(x.id) ?? x.position };
    }
    if (orderMap.has(x.id)) {
      return { ...x, position: orderMap.get(x.id) };
    }
    return x;
  });
  writeLocalItems(items, uid);
}

export async function deleteWorkspaceItem(
  uid: string,
  allItems: WorkspaceItem[],
  item: WorkspaceItem,
): Promise<void> {
  const ids = collectDescendantIds(allItems, item.id);
  if (supabase) {
    const paths = allItems.filter((i) => ids.has(i.id) && i.path).map((i) => i.path!);
    if (paths.length) {
      const rem = await supabase.storage.from('documents').remove(paths);
      if (rem.error) throw new Error(rem.error.message);
    }
    const del = await supabase
      .from(item.kind === 'folder' ? 'folders' : 'documents')
      .delete()
      .eq('id', item.id)
      .eq('user_id', uid);
    if (del.error) throw new Error(del.error.message);
    return;
  }

  for (const x of allItems) {
    if (ids.has(x.id) && x.kind === 'file') {
      await idbBlobOp(x.id, 'delete');
    }
  }
  const remaining = readLocalItems(uid).filter((x) => !ids.has(x.id));
  writeLocalItems(remaining, uid);
}

export async function downloadWorkspaceBlob(item: WorkspaceItem): Promise<Blob | null> {
  if (supabase && item.path) {
    const { data, error } = await supabase.storage.from('documents').download(item.path);
    if (error) throw new Error(error.message);
    return data;
  }
  const blob = await idbBlobOp(item.id, 'get');
  if (blob) return blob;
  if (item.id === 'seed-doc-eccezioni') {
    const sample = createSamplePdfBlob('Eccezioni - Capitolo 7');
    await idbBlobOp(item.id, 'put', sample);
    return sample;
  }
  return null;
}
