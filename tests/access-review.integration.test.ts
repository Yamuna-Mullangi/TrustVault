import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { signSessionToken, type SessionUser } from '../lib/auth.ts';
import { createApp } from '../src/app.ts';

const owner: SessionUser = {
  id: '72d53271-0c46-4f45-8471-09cd4ab06765',
  email: 'owner@example.test',
  name: 'Owner',
  role: 'USER',
};
const other: SessionUser = {
  id: 'a737d5b2-c33c-4df7-898b-ed8ebe4fd9fc',
  email: 'other@example.test',
  name: 'Other',
  role: 'USER',
};
const documentId = '3e79dffd-76d6-4e81-b995-2ef12e593ebd';

test('access review uses the authenticated owner scope and never caches grant lists', async () => {
  const checkedOwners: string[] = [];
  const grant = {
    id: 'grant-1',
    documentId,
    filename: 'Agreement.pdf',
    userId: other.id,
    email: other.email,
    name: other.name,
    permission: 'VIEW' as const,
    updatedAt: new Date('2026-12-01T12:00:00Z'),
  };
  const app = createApp({
    authMiddlewareDeps: { findUserById: async (id) => [owner, other].find((user) => user.id === id) ?? null },
    readOwnedGrants: async (ownerId) => {
      checkedOwners.push(ownerId);
      return ownerId === owner.id ? [grant] : [];
    },
  });

  assert.equal((await request(app).get('/api/access/review')).status, 401);

  const own = await request(app).get('/api/access/review')
    .set('Authorization', `Bearer ${signSessionToken(owner)}`);
  assert.equal(own.status, 200);
  assert.match(own.headers['cache-control'], /no-store/);
  assert.deepEqual(own.body.grants.map(({ documentId }: { documentId: string }) => documentId), [documentId]);

  const incoming = await request(app).get('/api/access/review')
    .set('Authorization', `Bearer ${signSessionToken(other)}`);
  assert.equal(incoming.status, 200);
  assert.deepEqual(incoming.body.grants, []);
  assert.deepEqual(checkedOwners, [owner.id, other.id]);
});

test('document evidence validates its document ID and retains caller audit scope', async () => {
  const calls: Array<[string, boolean, number | undefined, string | undefined]> = [];
  const app = createApp({
    authMiddlewareDeps: { findUserById: async (id) => id === owner.id ? owner : null },
    auditRepo: {
      listAuditLogsForUser: async (id, admin, limit, document) => {
        calls.push([id, admin, limit, document]);
        return [];
      },
      verifyChain: async () => ({ valid: true, totalEntries: 0, latestHash: null }),
    },
  });
  const bearer = `Bearer ${signSessionToken(owner)}`;
  const invalid = await request(app).get('/api/audit?documentId=invalid').set('Authorization', bearer);
  assert.equal(invalid.status, 400);
  assert.deepEqual(calls, []);

  const result = await request(app).get('/api/audit').query({ documentId }).set('Authorization', bearer);
  assert.equal(result.status, 200);
  assert.equal(result.body.scope, 'OWNED');
  assert.match(result.headers['cache-control'], /no-store/);
  assert.deepEqual(calls, [[owner.id, false, 150, documentId]]);
});
