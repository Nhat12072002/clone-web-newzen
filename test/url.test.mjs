import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProjectRef } from '../src/url.mjs';
import { UsageError } from '../src/errors.mjs';

test('parseProjectRef: bare numeric id', () => {
  assert.deepEqual(parseProjectRef('1234'), { projectId: 1234, orgId: null, url: null });
});

test('parseProjectRef: numeric id is a Number', () => {
  const ref = parseProjectRef('42');
  assert.equal(typeof ref.projectId, 'number');
  assert.equal(ref.projectId, 42);
});

test('parseProjectRef: full dashboard URL with organization and projects', () => {
  const url = 'https://apps.newzensite.com/organization-12/projects/1234/files';
  const ref = parseProjectRef(url);
  assert.equal(ref.projectId, 1234);
  assert.equal(ref.orgId, 12);
  assert.equal(ref.url, url);
});

test('parseProjectRef: full URL without trailing segment', () => {
  const ref = parseProjectRef('https://apps.newzensite.com/organization-12/projects/1234');
  assert.equal(ref.projectId, 1234);
  assert.equal(ref.orgId, 12);
});

test('parseProjectRef: full URL on another sub-page keeps org', () => {
  const ref = parseProjectRef('https://apps.newzensite.com/organization-9/projects/12/pages');
  assert.equal(ref.projectId, 12);
  assert.equal(ref.orgId, 9);
});

test('parseProjectRef: short URL (projects only) has null orgId', () => {
  const ref = parseProjectRef('https://apps.newzensite.com/projects/1234/pages');
  assert.equal(ref.projectId, 1234);
  assert.equal(ref.orgId, null);
  assert.match(ref.url, /projects\/1234/);
});

test('parseProjectRef: empty input throws UsageError', () => {
  assert.throws(() => parseProjectRef(''), UsageError);
  assert.throws(() => parseProjectRef('   '), UsageError);
  assert.throws(() => parseProjectRef(null), UsageError);
  assert.throws(() => parseProjectRef(undefined), UsageError);
});

test('parseProjectRef: non-URL, non-numeric text throws UsageError', () => {
  assert.throws(() => parseProjectRef('not a url'), UsageError);
  assert.throws(() => parseProjectRef('1234abc'), UsageError);
});

test('parseProjectRef: URL without a project id throws UsageError', () => {
  assert.throws(() => parseProjectRef('https://apps.newzensite.com/organization-12/dashboard'), UsageError);
  assert.throws(() => parseProjectRef('https://example.com/foo/bar'), UsageError);
});
