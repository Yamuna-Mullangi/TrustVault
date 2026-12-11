import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDocumentAccess,
  requireOwnerOrAdmin,
  type AuthzRepository,
  type DocumentAuthRecord,
  type ShareAuthRecord,
} from './authz.ts';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const RECIPIENT_ID = '33333333-3333-4333-8333-333333333333';
const STRANGER_ID = '44444444-4444-4444-8444-444444444444';
const DOC_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DELETED_DOC_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MISSING_DOC_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

interface MockShareRow extends ShareAuthRecord {
  documentId: string;
  userId: string;
}

function createInMemoryRepo(
  docs: DocumentAuthRecord[],
  shareRows: MockShareRow[],
): AuthzRepository & { shareQueryCount: number } {
  const repo = {
    shareQueryCount: 0,
    async findDocumentById(docId: string): Promise<DocumentAuthRecord | null> {
      return docs.find((d) => d.id === docId) ?? null;
    },
    async findActiveShare(
      docId: string,
      userId: string,
    ): Promise<ShareAuthRecord | null> {
      repo.shareQueryCount += 1;
      // Mirrors SQL predicate: WHERE document_id = $1 AND user_id = $2 AND revoked_at IS NULL
      return (
        shareRows.find(
          (s) =>
            s.documentId === docId &&
            s.userId === userId &&
            s.revokedAt === null,
        ) ?? null
      );
    },
  };
  return repo;
}

const activeDoc: DocumentAuthRecord = {
  id: DOC_ID,
  ownerId: OWNER_ID,
  filename: 'board-minutes.pdf',
  deletedAt: null,
};

const deletedDoc: DocumentAuthRecord = {
  id: DELETED_DOC_ID,
  ownerId: OWNER_ID,
  filename: 'archived-contract.pdf',
  deletedAt: new Date('2026-12-01T00:00:00Z'),
};

test('getDocumentAccess: denies malformed userId or docId without querying DB', async () => {
  const repo = createInMemoryRepo([activeDoc], []);

  const badUser = await getDocumentAccess('not-a-uuid', false, DOC_ID, repo);
  assert.deepEqual(badUser, {
    ok: false,
    permission: null,
    reason: 'INVALID_USER_ID',
  });

  const badDoc = await getDocumentAccess(OWNER_ID, false, '../etc/passwd', repo);
  assert.deepEqual(badDoc, {
    ok: false,
    permission: null,
    reason: 'INVALID_DOCUMENT_ID',
  });
});

test('getDocumentAccess: denies missing document', async () => {
  const repo = createInMemoryRepo([activeDoc], []);
  const res = await getDocumentAccess(OWNER_ID, true, MISSING_DOC_ID, repo);
  assert.deepEqual(res, {
    ok: false,
    permission: null,
    reason: 'DOCUMENT_NOT_FOUND',
  });
});

test('getDocumentAccess: blocks soft-deleted document even for owner, admin, and active share recipient', async () => {
  const repo = createInMemoryRepo(
    [deletedDoc],
    [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        documentId: DELETED_DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'DOWNLOAD',
        revokedAt: null,
      },
    ],
  );

  assert.deepEqual(
    await getDocumentAccess(OWNER_ID, false, DELETED_DOC_ID, repo),
    { ok: false, permission: null, reason: 'DOCUMENT_DELETED' },
  );
  assert.deepEqual(
    await getDocumentAccess(ADMIN_ID, true, DELETED_DOC_ID, repo),
    { ok: false, permission: null, reason: 'DOCUMENT_DELETED' },
  );
  assert.deepEqual(
    await getDocumentAccess(RECIPIENT_ID, false, DELETED_DOC_ID, repo),
    { ok: false, permission: null, reason: 'DOCUMENT_DELETED' },
  );
  assert.equal(repo.shareQueryCount, 0);
});

test('getDocumentAccess: grants DOWNLOAD to owner without querying shares', async () => {
  const repo = createInMemoryRepo([activeDoc], []);
  const res = await getDocumentAccess(OWNER_ID, false, DOC_ID, repo);
  assert.deepEqual(res, { ok: true, permission: 'DOWNLOAD' });
  assert.equal(repo.shareQueryCount, 0);
});

test('getDocumentAccess: denies admin access to unshared private document and enforces VIEW share on admin', async () => {
  const unsharedRepo = createInMemoryRepo([activeDoc], []);
  const unsharedRes = await getDocumentAccess(ADMIN_ID, true, DOC_ID, unsharedRepo);
  assert.deepEqual(unsharedRes, {
    ok: false,
    permission: null,
    reason: 'ACCESS_DENIED',
  });
  assert.equal(unsharedRepo.shareQueryCount, 1);

  const viewOnlyAdminRepo = createInMemoryRepo(
    [activeDoc],
    [
      {
        id: '12121212-1212-4121-8121-121212121212',
        documentId: DOC_ID,
        userId: ADMIN_ID,
        permission: 'VIEW',
        revokedAt: null,
      },
    ],
  );
  const sharedRes = await getDocumentAccess(ADMIN_ID, true, DOC_ID, viewOnlyAdminRepo);
  assert.deepEqual(sharedRes, { ok: true, permission: 'VIEW' });
});

test('getDocumentAccess: grants active VIEW and DOWNLOAD shares', async () => {
  const viewRepo = createInMemoryRepo(
    [activeDoc],
    [
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        documentId: DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'VIEW',
        revokedAt: null,
      },
    ],
  );
  assert.deepEqual(
    await getDocumentAccess(RECIPIENT_ID, false, DOC_ID, viewRepo),
    { ok: true, permission: 'VIEW' },
  );

  const downloadRepo = createInMemoryRepo(
    [activeDoc],
    [
      {
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        documentId: DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'DOWNLOAD',
        revokedAt: null,
      },
    ],
  );
  assert.deepEqual(
    await getDocumentAccess(RECIPIENT_ID, false, DOC_ID, downloadRepo),
    { ok: true, permission: 'DOWNLOAD' },
  );
});

test('getDocumentAccess: denies revoked shares (revokedAt IS NOT NULL)', async () => {
  const repo = createInMemoryRepo(
    [activeDoc],
    [
      {
        id: '99999999-9999-4999-8999-999999999999',
        documentId: DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'DOWNLOAD',
        revokedAt: new Date('2026-12-08T12:00:00Z'),
      },
    ],
  );

  const res = await getDocumentAccess(RECIPIENT_ID, false, DOC_ID, repo);
  assert.deepEqual(res, {
    ok: false,
    permission: null,
    reason: 'ACCESS_DENIED',
  });
});

test('getDocumentAccess: resolves active re-share when historical revoked shares exist', async () => {
  const repo = createInMemoryRepo(
    [activeDoc],
    [
      {
        id: '77777777-7777-4777-8777-777777777777',
        documentId: DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'DOWNLOAD',
        revokedAt: new Date('2026-12-01T12:00:00Z'),
      },
      {
        id: '88888888-8888-4888-8888-888888888888',
        documentId: DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'VIEW',
        revokedAt: null,
      },
    ],
  );

  const res = await getDocumentAccess(RECIPIENT_ID, false, DOC_ID, repo);
  assert.deepEqual(res, { ok: true, permission: 'VIEW' });
});

test('getDocumentAccess: enforces strict boolean isAdmin (rejects truthy non-boolean)', async () => {
  const repo = createInMemoryRepo([activeDoc], []);
  const res = await getDocumentAccess(
    STRANGER_ID,
    'true' as unknown as boolean,
    DOC_ID,
    repo,
  );
  assert.deepEqual(res, {
    ok: false,
    permission: null,
    reason: 'ACCESS_DENIED',
  });
});

test('requireOwnerOrAdmin: allows owner and admin on active document', async () => {
  const repo = createInMemoryRepo([activeDoc], []);

  const ownerRes = await requireOwnerOrAdmin(OWNER_ID, false, DOC_ID, repo);
  assert.equal(ownerRes.ok, true);
  if (ownerRes.ok) {
    assert.equal(ownerRes.actorRole, 'OWNER');
    assert.equal(ownerRes.document.id, DOC_ID);
  }

  const adminRes = await requireOwnerOrAdmin(ADMIN_ID, true, DOC_ID, repo);
  assert.equal(adminRes.ok, true);
  if (adminRes.ok) {
    assert.equal(adminRes.actorRole, 'ADMIN');
    assert.equal(adminRes.document.id, DOC_ID);
  }
});

test('requireOwnerOrAdmin: denies shared recipient even with active DOWNLOAD share', async () => {
  const repo = createInMemoryRepo(
    [activeDoc],
    [
      {
        id: '66666666-6666-4666-8666-666666666666',
        documentId: DOC_ID,
        userId: RECIPIENT_ID,
        permission: 'DOWNLOAD',
        revokedAt: null,
      },
    ],
  );

  const res = await requireOwnerOrAdmin(RECIPIENT_ID, false, DOC_ID, repo);
  assert.deepEqual(res, {
    ok: false,
    status: 403,
    reason: 'OWNER_OR_ADMIN_REQUIRED',
  });
  assert.equal(repo.shareQueryCount, 0);
});

test('requireOwnerOrAdmin: denies deleted document by default and allows when allowDeleted is true', async () => {
  const repo = createInMemoryRepo([deletedDoc], []);

  const denied = await requireOwnerOrAdmin(OWNER_ID, false, DELETED_DOC_ID, repo);
  assert.deepEqual(denied, {
    ok: false,
    status: 410,
    reason: 'DOCUMENT_DELETED',
  });

  const allowed = await requireOwnerOrAdmin(
    ADMIN_ID,
    true,
    DELETED_DOC_ID,
    repo,
    { allowDeleted: true },
  );
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.actorRole, 'ADMIN');
  }
});

test('requireOwnerOrAdmin: returns 404 for missing document and 400 for invalid IDs', async () => {
  const repo = createInMemoryRepo([activeDoc], []);

  assert.deepEqual(
    await requireOwnerOrAdmin(OWNER_ID, true, MISSING_DOC_ID, repo),
    { ok: false, status: 404, reason: 'DOCUMENT_NOT_FOUND' },
  );

  assert.deepEqual(
    await requireOwnerOrAdmin('bad-id', false, DOC_ID, repo),
    { ok: false, status: 400, reason: 'INVALID_USER_ID' },
  );
});
