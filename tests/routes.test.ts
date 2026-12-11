import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWorkspacePath, resolveAppRoute } from '../src/lib/routes.ts';

test('resolveAppRoute serves public homepage at / regardless of auth state', () => {
  assert.deepEqual(resolveAppRoute('/', false), { location: { page: 'landing' } });
  assert.deepEqual(resolveAppRoute('/', true), { location: { page: 'landing' } });
});

test('resolveAppRoute separates /login and /register when signed out and redirects when signed in', () => {
  assert.deepEqual(resolveAppRoute('/login', false), {
    location: { page: 'auth', mode: 'login' },
  });
  assert.deepEqual(resolveAppRoute('/register', false), {
    location: { page: 'auth', mode: 'signup' },
  });
  assert.deepEqual(resolveAppRoute('/signin', false), {
    location: { page: 'auth', mode: 'login' },
    canonicalPath: '/login',
  });
  assert.deepEqual(resolveAppRoute('/signup', false), {
    location: { page: 'auth', mode: 'signup' },
    canonicalPath: '/register',
  });
  assert.deepEqual(resolveAppRoute('/login', true), {
    location: { page: 'workspace', section: 'overview' },
    canonicalPath: '/workspace',
  });
  assert.deepEqual(resolveAppRoute('/register', true), {
    location: { page: 'workspace', section: 'overview' },
    canonicalPath: '/workspace',
  });
});

test('resolveAppRoute blocks unauthenticated /workspace direct links and preserves authenticated deep routes', () => {
  for (const protectedPath of [
    '/workspace',
    '/workspace/documents',
    '/workspace/documents/doc-123',
    '/workspace/access',
    '/workspace/audit',
    '/workspace/audit/doc-123',
  ]) {
    assert.deepEqual(resolveAppRoute(protectedPath, false), {
      location: { page: 'auth', mode: 'login' },
      canonicalPath: '/login',
    });
  }

  assert.deepEqual(resolveAppRoute('/workspace/access/', true), {
    location: { page: 'workspace', section: 'access' },
  });
  assert.deepEqual(resolveAppRoute('/workspace/documents/abc-1', true), {
    location: { page: 'workspace', section: 'documents', docId: 'abc-1' },
  });
  assert.deepEqual(resolveAppRoute('/workspace/audit/abc-1', true), {
    location: { page: 'workspace', section: 'audit', evidenceId: 'abc-1' },
  });
});

test('buildWorkspacePath constructs canonical workspace URLs', () => {
  assert.equal(buildWorkspacePath({ section: 'overview' }), '/workspace');
  assert.equal(buildWorkspacePath({ section: 'documents' }), '/workspace/documents');
  assert.equal(
    buildWorkspacePath({ section: 'documents', docId: 'doc/1' }),
    '/workspace/documents/doc%2F1',
  );
  assert.equal(buildWorkspacePath({ section: 'access' }), '/workspace/access');
  assert.equal(
    buildWorkspacePath({ section: 'audit', evidenceId: 'doc-9' }),
    '/workspace/audit/doc-9',
  );
});
