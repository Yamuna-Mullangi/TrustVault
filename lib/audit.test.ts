import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeJson,
  computeAuditHash,
  verifyAuditChain,
  type AuditChainEntry,
} from './audit.ts';

function buildValidChain(count: number): AuditChainEntry[] {
  const entries: AuditChainEntry[] = [];
  let prevHash: string | null = null;

  for (let i = 0; i < count; i += 1) {
    const createdAt = new Date(Date.UTC(2026, 11, 9, 12, 0, i, 123));
    const actorId = `11111111-1111-4111-8111-11111111111${i}`;
    const action = i === 0 ? 'USER_REGISTERED' : 'DOCUMENT_UPLOADED';
    const documentId =
      i === 0 ? null : `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${i}`;
    const metadata = {
      zKey: `step-${i}`,
      aNested: { second: true, first: i },
    };

    const hash = computeAuditHash({
      prevHash,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
    });

    entries.push({
      id: `99999999-9999-4999-8999-99999999999${i}`,
      seq: i + 1,
      actorId,
      action,
      documentId,
      metadata,
      createdAt,
      hash,
      prevHash,
    });

    prevHash = hash;
  }

  return entries;
}

test('canonicalizeJson produces identical output regardless of key order (PostgreSQL jsonb safety)', () => {
  const objA = { b: 2, a: { y: 'yes', x: 'no' }, list: [{ k2: 2, k1: 1 }] };
  const objB = { a: { x: 'no', y: 'yes' }, list: [{ k1: 1, k2: 2 }], b: 2 };
  assert.equal(canonicalizeJson(objA), canonicalizeJson(objB));
});

test('verifyAuditChain returns valid: true on empty chain', () => {
  assert.deepEqual(verifyAuditChain([]), {
    valid: true,
    totalEntries: 0,
    latestHash: null,
  });
});

test('verifyAuditChain validates an intact multi-entry chain even with reordered jsonb keys', () => {
  const chain = buildValidChain(4);
  // Simulate PostgreSQL jsonb returning object keys in a different order
  chain[2] = {
    ...chain[2],
    metadata: {
      aNested: { first: 2, second: true },
      zKey: 'step-2',
    },
  };

  const result = verifyAuditChain(chain);
  assert.deepEqual(result, {
    valid: true,
    totalEntries: 4,
    latestHash: chain[3].hash,
  });
});

test('verifyAuditChain detects tampered action at exact index', () => {
  const chain = buildValidChain(4);
  chain[2] = { ...chain[2], action: 'DOCUMENT_DOWNLOADED' };

  const result = verifyAuditChain(chain);
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.brokenAtIndex, 2);
    assert.equal(result.entryId, chain[2].id);
    assert.equal(result.reason, 'HASH_MISMATCH');
  }
});

test('verifyAuditChain detects tampered metadata at exact index', () => {
  const chain = buildValidChain(3);
  chain[1] = {
    ...chain[1],
    metadata: { zKey: 'tampered', aNested: { first: 1, second: true } },
  };

  const result = verifyAuditChain(chain);
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.brokenAtIndex, 1);
    assert.equal(result.reason, 'HASH_MISMATCH');
  }
});

test('verifyAuditChain detects deleted middle entry (broken prevHash link)', () => {
  const chain = buildValidChain(4);
  const tamperedChain = [chain[0], chain[2], chain[3]];

  const result = verifyAuditChain(tamperedChain);
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.brokenAtIndex, 1);
    assert.equal(result.entryId, chain[2].id);
    assert.equal(result.reason, 'PREV_HASH_MISMATCH');
  }
});

test('verifyAuditChain detects deleted genesis entry (non-null prevHash at index 0)', () => {
  const chain = buildValidChain(3);
  const withoutGenesis = [chain[1], chain[2]];

  const result = verifyAuditChain(withoutGenesis);
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.brokenAtIndex, 0);
    assert.equal(result.entryId, chain[1].id);
    assert.equal(result.reason, 'GENESIS_PREV_HASH_INVALID');
  }
});

test('verifyAuditChain detects forged hash recomputation without updating downstream entries', () => {
  const chain = buildValidChain(3);
  const alteredAction = 'FORGED_ACTION';
  const recomputedHash = computeAuditHash({
    prevHash: chain[1].prevHash,
    actorId: chain[1].actorId,
    action: alteredAction,
    documentId: chain[1].documentId,
    metadata: chain[1].metadata,
    createdAt: chain[1].createdAt,
  });
  chain[1] = { ...chain[1], action: alteredAction, hash: recomputedHash };

  const result = verifyAuditChain(chain);
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.brokenAtIndex, 2);
    assert.equal(result.reason, 'PREV_HASH_MISMATCH');
  }
});
