export type WorkspaceItem = {
  id: string;
  name: string;
  parent: string;
  kind: 'folder' | 'file';
  position?: number;
  size?: number;
  path?: string;
  mime?: string;
};

export function folderSort(a: WorkspaceItem, b: WorkspaceItem): number {
  return (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export function sortWorkspaceItems(items: WorkspaceItem[]): WorkspaceItem[] {
  return [...items].sort((a, b) =>
    a.kind === b.kind
      ? a.kind === 'folder'
        ? folderSort(a, b)
        : a.name.localeCompare(b.name)
      : a.kind === 'folder'
        ? -1
        : 1,
  );
}

export function getTrail(items: WorkspaceItem[], folderId: string): WorkspaceItem[] {
  const result: WorkspaceItem[] = [];
  const seen = new Set<string>();
  let currentId = folderId;
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const folder = items.find((item) => item.kind === 'folder' && item.id === currentId);
    if (!folder) break;
    result.unshift(folder);
    currentId = folder.parent;
  }
  return result;
}

export function getFileSuffix(item: Pick<WorkspaceItem, 'kind' | 'name'>): string {
  return item.kind === 'file' ? item.name.match(/\.[^.]+$/)?.[0] || '' : '';
}

export function stripFileExtension(item: Pick<WorkspaceItem, 'kind' | 'name'>): string {
  const ext = getFileSuffix(item);
  return ext ? item.name.slice(0, item.name.length - ext.length) || item.name : item.name;
}

export function buildRenamedItemName(
  baseInput: string,
  item: Pick<WorkspaceItem, 'kind' | 'name'>,
): { valid: boolean; name: string } {
  const ext = getFileSuffix(item);
  const base = baseInput.trim();
  const name = base + (ext && !base.toLowerCase().endsWith(ext.toLowerCase()) ? ext : '');
  if (!base || name.length > 205 || /[\\/]/.test(base)) {
    return { valid: false, name };
  }
  return { valid: true, name };
}

export function canDropWorkspaceItem(
  items: WorkspaceItem[],
  draggedId: string,
  targetId: string,
  zone: 'before' | 'after' | 'inside' = 'inside',
  busy = false,
): boolean {
  const dragged = items.find((item) => item.id === draggedId);
  const target = items.find((item) => item.id === targetId && item.kind === 'folder');
  if (!dragged || busy || (targetId && !target) || targetId === dragged.id) return false;
  const dest = zone === 'inside' ? targetId : target?.parent || '';
  if (zone !== 'inside' && (!target || dragged.kind !== 'folder')) return false;
  if (dragged.kind === 'file') return dragged.parent !== dest;
  return !getTrail(items, dest).some((f) => f.id === dragged.id) && (zone !== 'inside' || dragged.parent !== dest);
}

export function collectDescendantIds(items: WorkspaceItem[], rootId: string): Set<string> {
  const ids = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) {
      if (ids.has(item.parent) && !ids.has(item.id)) {
        ids.add(item.id);
        changed = true;
      }
    }
  }
  return ids;
}

export function shouldPlayStartupIntro(options: {
  hasPlayed: boolean;
  autostart: boolean;
  reducedMotion: boolean;
}): boolean {
  if (options.hasPlayed || options.autostart || options.reducedMotion) return false;
  return true;
}

export type FolderWithPath = {
  id: string;
  name: string;
  parent: string;
  path: string;
  depth: number;
};

export function hasChildFolders(items: WorkspaceItem[], folderId: string): boolean {
  return items.some((item) => item.kind === 'folder' && item.parent === folderId);
}

export function getAllFoldersWithPaths(items: WorkspaceItem[]): FolderWithPath[] {
  const result: FolderWithPath[] = [];
  const visited = new Set<string>();

  function walk(parentId: string, depth: number, prefix: string) {
    const children = items
      .filter((item) => item.kind === 'folder' && item.parent === parentId)
      .sort(folderSort);
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const path = prefix ? `${prefix} / ${child.name}` : child.name;
      result.push({
        id: child.id,
        name: child.name,
        parent: child.parent,
        path,
        depth,
      });
      walk(child.id, depth + 1, path);
    }
  }

  walk('', 0, '');
  return result;
}

export function normalizeSearchText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');
}

export function matchesSearchName(itemName: string, rawQuery: string): boolean {
  const normalizedQuery = normalizeSearchText(rawQuery);
  if (!normalizedQuery) return true;
  const normalizedName = normalizeSearchText(itemName);
  if (normalizedName.includes(normalizedQuery)) return true;
  const tokens = normalizedQuery.split(' ').filter(Boolean);
  return tokens.every((token) => normalizedName.includes(token));
}

export type FileSearchResult = {
  item: WorkspaceItem;
  folderPath: string;
};

export function searchWorkspaceFiles(items: WorkspaceItem[], rawQuery: string): FileSearchResult[] {
  const normalizedQuery = normalizeSearchText(rawQuery);
  if (!normalizedQuery) return [];
  return items
    .filter((item) => item.kind === 'file' && matchesSearchName(item.name, normalizedQuery))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => {
      const trail = getTrail(items, item.parent);
      return {
        item,
        folderPath: trail.length > 0 ? trail.map((f) => f.name).join(' / ') : 'I miei file',
      };
    });
}

