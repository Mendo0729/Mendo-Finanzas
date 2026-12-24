import { prisma } from '../../config/database.js';

export function findMfaByUserId(userId) {
  return prisma.userMfa.findUnique({ where: { userId } });
}

export function findUserPasswordHash(userId) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
}

export function savePendingMfaSecret(userId, encryptedSecret) {
  return prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT pg_advisory_xact_lock(${userId})::text`;
    const current = await db.userMfa.findUnique({ where: { userId } });
    if (current?.enabled) return null;
    if (current?.totpSecretEncrypted && Date.now() - current.updatedAt.getTime() < 600000)
      return current;
    return db.userMfa.upsert({
      where: { userId },
      update: { totpSecretEncrypted: encryptedSecret, lastTotpCounter: null },
      create: { userId, totpSecretEncrypted: encryptedSecret },
    });
  });
}

export function enableMfa(userId, encryptedSecret, counter, recoveryCodeHashes) {
  return prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT pg_advisory_xact_lock(${userId})::text`;
    const updated = await db.userMfa.updateMany({
      where: {
        userId,
        enabled: false,
        totpSecretEncrypted: { equals: encryptedSecret },
        updatedAt: { gt: new Date(Date.now() - 600000) },
      },
      data: {
        enabled: true,
        enabledAt: new Date(),
        lastVerifiedAt: new Date(),
        lastTotpCounter: counter,
      },
    });
    if (updated.count !== 1) return false;
    await db.recoveryCode.deleteMany({ where: { userId } });
    await db.recoveryCode.createMany({
      data: recoveryCodeHashes.map((codeHash) => ({ userId, codeHash })),
    });
    return true;
  });
}

export function disableMfa(userId) {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${userId})::text`;
    const mfa = await transaction.userMfa.findUnique({ where: { userId } });
    if (!mfa?.enabled) return false;
    await transaction.recoveryCode.deleteMany({ where: { userId } });
    return transaction.userMfa.update({
      where: { userId },
      data: {
        lastTotpCounter: null,
        enabled: false,
        totpSecretEncrypted: null,
        enabledAt: null,
        lastVerifiedAt: null,
      },
    });
  });
}

export function replaceRecoveryCodes(userId, recoveryCodeHashes) {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${userId})::text`;
    const mfa = await transaction.userMfa.findUnique({ where: { userId } });
    if (!mfa?.enabled) return false;
    await transaction.recoveryCode.deleteMany({ where: { userId } });
    await transaction.recoveryCode.createMany({
      data: recoveryCodeHashes.map((codeHash) => ({ userId, codeHash })),
    });
    await transaction.userMfa.update({
      where: { userId },
      data: { lastVerifiedAt: new Date() },
    });
  });
}

export function countUnusedRecoveryCodes(userId) {
  return prisma.recoveryCode.count({ where: { userId, usedAt: null } });
}

export async function recordMfaVerification(userId, encryptedSecret, counter) {
  const result = await prisma.userMfa.updateMany({
    where: {
      userId,
      enabled: true,
      totpSecretEncrypted: { equals: encryptedSecret },
      OR: [{ lastTotpCounter: null }, { lastTotpCounter: { lt: counter } }],
    },
    data: { lastVerifiedAt: new Date(), lastTotpCounter: counter },
  });
  return result.count === 1;
}

export function consumeRecoveryCode(userId, codeHash) {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${userId})::text`;
    const mfa = await transaction.userMfa.findUnique({ where: { userId } });
    if (!mfa?.enabled) return false;
    const code = await transaction.recoveryCode.findFirst({
      where: { userId, codeHash, usedAt: null },
    });

    if (!code) return false;

    const updated = await transaction.recoveryCode.updateMany({
      where: { id: code.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    if (updated.count !== 1) return false;

    await transaction.userMfa.update({
      where: { userId },
      data: { lastVerifiedAt: new Date() },
    });

    return true;
  });
}
