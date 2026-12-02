import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRenamedItemName,
  canDropWorkspaceItem,
  collectDescendantIds,
  getAllFoldersWithPaths,
  getTrail,
  hasChildFolders,
  matchesSearchName,
  normalizeSearchText,
  searchWorkspaceFiles,
  shouldPlayStartupIntro,
  stripFileExtension,
  type WorkspaceItem,
} from './workspace';

const sampleItems: WorkspaceItem[] = [
  { id: 'f1', name: 'Programmazione', parent: '', kind: 'folder', position: 0 },
  { id: 'f2', name: 'Java', parent: 'f1', kind: 'folder', position: 0 },
  { id: 'f3', name: 'Matematica', parent: '', kind: 'folder', position: 1 },
  { id: 'd1', name: 'Eccezioni.pdf', parent: 'f2', kind: 'file', size: 102400, mime: 'application/pdf' },
];

test('getTrail returns ordered ancestor chain without cycles', () => {
  const trail = getTrail(sampleItems, 'f2');
  assert.deepEqual(
    trail.map((item) => item.name),
    ['Programmazione', 'Java'],
  );
});

test('stripFileExtension removes extension only for files', () => {
  assert.equal(stripFileExtension({ kind: 'file', name: 'Eccezioni.pdf' }), 'Eccezioni');
  assert.equal(stripFileExtension({ kind: 'folder', name: 'v1.0 Appunti' }), 'v1.0 Appunti');
});

test('buildRenamedItemName preserves file extension and rejects slashes', () => {
  assert.deepEqual(buildRenamedItemName('Lezione 07', { kind: 'file', name: 'Eccezioni.pdf' }), {
    valid: true,
    name: 'Lezione 07.pdf',
  });
  assert.equal(buildRenamedItemName('bad/name', { kind: 'file', name: 'Eccezioni.pdf' }).valid, false);
});

test('canDropWorkspaceItem prevents moving folder into its own descendant', () => {
  assert.equal(canDropWorkspaceItem(sampleItems, 'f1', 'f2', 'inside'), false);
  assert.equal(canDropWorkspaceItem(sampleItems, 'd1', 'f3', 'inside'), true);
  assert.equal(canDropWorkspaceItem(sampleItems, 'd1', '', 'inside'), true);
});

test('collectDescendantIds gathers folder and nested items', () => {
  const ids = collectDescendantIds(sampleItems, 'f1');
  assert.deepEqual([...ids].sort(), ['d1', 'f1', 'f2']);
});

test('shouldPlayStartupIntro runs only once on initial load without autostart', () => {
  assert.equal(shouldPlayStartupIntro({ hasPlayed: false, autostart: false, reducedMotion: false }), true);
  assert.equal(shouldPlayStartupIntro({ hasPlayed: true, autostart: false, reducedMotion: false }), false);
  assert.equal(shouldPlayStartupIntro({ hasPlayed: false, autostart: true, reducedMotion: false }), false);
  assert.equal(shouldPlayStartupIntro({ hasPlayed: false, autostart: false, reducedMotion: true }), false);
});

test('hasChildFolders and getAllFoldersWithPaths build hierarchical sidebar tree', () => {
  assert.equal(hasChildFolders(sampleItems, 'f1'), true);
  assert.equal(hasChildFolders(sampleItems, 'f2'), false);
  assert.deepEqual(
    getAllFoldersWithPaths(sampleItems).map((f) => ({ path: f.path, depth: f.depth })),
    [
      { path: 'Programmazione', depth: 0 },
      { path: 'Programmazione / Java', depth: 1 },
      { path: 'Matematica', depth: 0 },
    ],
  );
});

test('searchWorkspaceFiles normalizes uppercase and extraneous whitespace', () => {
  assert.equal(normalizeSearchText('   ECCEZIONI   pdf  '), 'eccezioni pdf');
  assert.equal(matchesSearchName('Eccezioni.pdf', '  ECCEZIONI   '), true);
  assert.equal(matchesSearchName('Appunti   Java  01.pdf', '  appunti   java  '), true);
  assert.deepEqual(searchWorkspaceFiles(sampleItems, '    '), []);

  const results = searchWorkspaceFiles(sampleItems, '  ECCEZIONI   pdf ');
  assert.equal(results.length, 1);
  assert.equal(results[0].item.name, 'Eccezioni.pdf');
  assert.equal(results[0].folderPath, 'Programmazione / Java');
});
