import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  normalizeEmail,
  signSessionToken,
  validatePasswordInput,
  verifyPassword,
  verifySessionToken,
  type SessionUser,
} from './auth.ts';

test('hashPassword and verifyPassword use bcrypt hashing and reject wrong passwords', async () => {
  const hash = await hashPassword('Correct-Horse-Battery-99!');
  assert.match(hash, /^\$2[aby]\$12\$/);
  assert.equal(await verifyPassword('Correct-Horse-Battery-99!', hash), true);
  assert.equal(await verifyPassword('wrong-password', hash), false);
});

test('signSessionToken embeds user.id (sub) and user.role and verifies cleanly', () => {
  const user: SessionUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@trustvault.test',
    name: 'Admin',
    role: 'ADMIN',
  };
  const now = 1_760_000_000;
  const token = signSessionToken(user, 3600, now);

  const payload = verifySessionToken(token, now + 60);
  assert.ok(payload);
  assert.equal(payload.sub, user.id);
  assert.equal(payload.email, user.email);
  assert.equal(payload.role, 'ADMIN');
  assert.equal(payload.exp, now + 3600);
});

test('verifySessionToken rejects tampered role payload and expired tokens', () => {
  const user: SessionUser = {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'user@trustvault.test',
    name: 'Standard User',
    role: 'USER',
  };
  const now = 1_760_000_000;
  const token = signSessionToken(user, 600, now);

  // Tamper payload to escalate role from USER -> ADMIN without re-signing
  const [header, , signature] = token.split('.');
  const forgedPayload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: 'ADMIN',
      iat: now,
      exp: now + 600,
    }),
  ).toString('base64url');
  const tamperedToken = `${header}.${forgedPayload}.${signature}`;

  assert.equal(verifySessionToken(tamperedToken, now + 10), null);
  assert.equal(verifySessionToken(token, now + 601), null);
});

test('normalizeEmail and validatePasswordInput reject malformed inputs', () => {
  assert.equal(normalizeEmail('  Alice@Example.COM '), 'alice@example.com');
  assert.equal(normalizeEmail('not-an-email'), null);
  assert.equal(normalizeEmail(123), null);

  assert.equal(validatePasswordInput('short'), 'Password must be at least 8 characters.');
  assert.equal(validatePasswordInput('a'.repeat(73)), 'Password must not exceed 72 bytes.');
  assert.equal(validatePasswordInput('ValidPass123!'), null);
});
