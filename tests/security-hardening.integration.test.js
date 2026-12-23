import assert from 'node:assert/strict';
import { test, after, before } from 'node:test';
import { prisma } from '../src/config/database.js';
import { hashPassword, verifyPassword } from '../src/core/security/password.js';
import { generateTotp, matchTotpCounter } from '../src/core/security/mfa.js';
import {
  enableTestEmailOutbox,
  disableTestEmailOutbox,
  readTestEmailOutbox,
} from '../src/core/email/email.service.js';
import {
  requestPasswordReset,
  resetPassword,
  changePassword,
  completeAuthenticatedLogin,
} from '../src/modules/auth/auth.service.js';
import {
  beginMfaSetup,
  confirmMfaSetup,
  verifyMfaLogin,
} from '../src/modules/security/security.service.js';
import { recordMfaVerification } from '../src/modules/security/security.repository.js';

let user;
const email = `security-${Date.now()}@test.local`;
const password = 'test-password-original';

before(async () => {
  enableTestEmailOutbox();
  user = await prisma.user.create({
    data: {
      name: 'Security test',
      email,
      passwordHash: await hashPassword(password),
      emailVerifiedAt: new Date(),
    },
  });
});

after(async () => {
  disableTestEmailOutbox();
  if (user) await prisma.user.delete({ where: { id: user.id } });
  await prisma.$disconnect();
});

test('MFA no muestra un secreto nuevo al repetir la configuración y consume el contador una vez', async () => {
  const setup = await beginMfaSetup(user.id, email, password);
  const repeated = await beginMfaSetup(user.id, email, password);
  assert.equal(setup.secret, repeated.secret);
  const token = generateTotp(setup.secret);
  await confirmMfaSetup(user.id, token);
  await assert.rejects(
    verifyMfaLogin(user.id, token),
    (error) => error.code === 'INVALID_MFA_CODE',
  );
  const mfa = await prisma.userMfa.findUniqueOrThrow({ where: { userId: user.id } });
  const nextCounter = mfa.lastTotpCounter + 1n;
  const results = await Promise.all([
    recordMfaVerification(user.id, mfa.totpSecretEncrypted, nextCounter),
    recordMfaVerification(user.id, mfa.totpSecretEncrypted, nextCounter),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(typeof matchTotpCounter(setup.secret, token), 'bigint');
});

test('restablecimiento usa token de un solo uso, conserva MFA e invalida la versión anterior', async () => {
  await requestPasswordReset(email);
  const [{ resetUrl }] = readTestEmailOutbox();
  const token = new URL(resetUrl).searchParams.get('token');
  const storedToken = await prisma.authToken.findFirstOrThrow({
    where: { userId: user.id, tokenType: 2 },
  });
  assert.notEqual(storedToken.tokenHash, token);
  const newPassword = 'test-password-updated';
  const results = await Promise.allSettled([
    resetPassword({ token, password: newPassword }),
    resetPassword({ token, password: newPassword }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const updated = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    include: { mfa: true },
  });
  assert.equal(updated.sessionVersion, 1);
  assert.equal(updated.mfa.enabled, true);
  assert.equal(await verifyPassword(updated.passwordHash, newPassword), true);
  await assert.rejects(completeAuthenticatedLogin(user.id, 0, true));
  await changePassword(user.id, { currentPassword: newPassword, password });
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).sessionVersion, 2);
});
