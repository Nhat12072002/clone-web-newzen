import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultCloneRoot } from '../src/prefs.mjs';
import { tmpDir } from './helpers/util.mjs';

// A home folder with the given subfolders, and no OneDrive variables unless a test adds them.
function setupHome(t, folders = []) {
  const home = tmpDir(t);
  for (const folder of folders) fs.mkdirSync(path.join(home, folder), { recursive: true });
  return home;
}

test('defaultCloneRoot: the last folder used wins while it is still a folder', (t) => {
  const home = setupHome(t, ['Desktop', 'Projects']);
  const last = path.join(home, 'Projects');
  assert.equal(defaultCloneRoot({ cloneRoot: last }, { home, env: {} }), last);

  fs.writeFileSync(path.join(home, 'a-file'), 'x');
  for (const cloneRoot of [path.join(home, 'gone'), path.join(home, 'a-file'), 42, null]) {
    assert.equal(defaultCloneRoot({ cloneRoot }, { home, env: {} }), path.join(home, 'Desktop'), String(cloneRoot));
  }
});

test('defaultCloneRoot: the Desktop in the home folder comes first', (t) => {
  const home = setupHome(t, ['Desktop', 'OneDrive/Desktop']);
  const env = { OneDrive: path.join(home, 'OneDrive') };
  assert.equal(defaultCloneRoot({}, { home, env }), path.join(home, 'Desktop'));
});

test('defaultCloneRoot: a Desktop that OneDrive keeps is found through its variables', (t) => {
  const home = setupHome(t, ['OneDrive - Lumen Studio/Desktop']);
  const business = path.join(home, 'OneDrive - Lumen Studio');
  assert.equal(defaultCloneRoot({}, { home, env: { OneDriveCommercial: business } }), path.join(business, 'Desktop'));
  assert.equal(defaultCloneRoot({}, { home, env: { OneDrive: business } }), path.join(business, 'Desktop'));
  // A variable that names no folder with a Desktop is passed over.
  const env = { OneDriveConsumer: path.join(home, 'nowhere'), OneDriveCommercial: business };
  assert.equal(defaultCloneRoot({}, { home, env }), path.join(business, 'Desktop'));
});

test('defaultCloneRoot: OneDrive\\Desktop in the home folder counts without any variable', (t) => {
  const home = setupHome(t, ['OneDrive/Desktop']);
  assert.equal(defaultCloneRoot({}, { home, env: {} }), path.join(home, 'OneDrive', 'Desktop'));
});

test('defaultCloneRoot: with no Desktop at all it is the home folder, never the current folder', (t) => {
  const home = setupHome(t);
  fs.writeFileSync(path.join(home, 'Desktop'), 'a file, not a folder');
  const root = defaultCloneRoot({}, { home, env: { OneDrive: '' } });
  assert.equal(root, home);
  assert.notEqual(root, process.cwd());
});
