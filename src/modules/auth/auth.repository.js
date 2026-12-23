import { prisma } from '../../config/database.js';

const USER_STATUS_ACTIVE = 1;

export function findUserByEmail(email, client = prisma) {
  return client.user.findUnique({
    where: { email },
    include: { mfa: true },
  });
}

export function findActiveUserById(userId, client = prisma) {
  return client.user.findFirst({
    where: {
      id: userId,
      status: USER_STATUS_ACTIVE,
    },
  });
}

export function createUserWithVerificationToken(
  { name, email, passwordHash, tokenType, tokenHash, expiresAt },
  database = prisma,
) {
  return database.$transaction(async (transaction) => {
    const user = await transaction.user.create({
      data: {
        name,
        email,
        passwordHash,
        status: USER_STATUS_ACTIVE,
      },
    });

    await transaction.authToken.create({
      data: {
        userId: user.id,
        tokenType,
        tokenHash,
        expiresAt,
      },
    });

    return user;
  });
}

export function replaceEmailVerificationToken(
  { userId, tokenType, tokenHash, expiresAt, issuedAt },
  database = prisma,
) {
  return database.$transaction(async (transaction) => {
    await transaction.$queryRaw`
      SELECT pg_advisory_xact_lock(${userId})::text AS "lockResult"
    `;

    await transaction.authToken.updateMany({
      where: {
        userId,
        tokenType,
        usedAt: null,
      },
      data: { usedAt: issuedAt },
    });

    return transaction.authToken.create({
      data: {
        userId,
        tokenType,
        tokenHash,
        expiresAt,
      },
    });
  });
}

export function consumeEmailVerificationToken(
  { tokenHash, tokenType, verifiedAt },
  database = prisma,
) {
  return database.$transaction(async (transaction) => {
    const token = await transaction.authToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (
      !token ||
      token.tokenType !== tokenType ||
      token.usedAt ||
      token.expiresAt <= verifiedAt ||
      token.user.status !== USER_STATUS_ACTIVE
    ) {
      return null;
    }

    const consumed = await transaction.authToken.updateMany({
      where: {
        id: token.id,
        usedAt: null,
        expiresAt: { gt: verifiedAt },
      },
      data: { usedAt: verifiedAt },
    });

    if (consumed.count !== 1) {
      return null;
    }

    const user = await transaction.user.update({
      where: { id: token.userId },
      data: {
        emailVerifiedAt: token.user.emailVerifiedAt ?? verifiedAt,
      },
    });

    await transaction.authToken.updateMany({
      where: {
        userId: token.userId,
        tokenType,
        usedAt: null,
      },
      data: { usedAt: verifiedAt },
    });

    return user;
  });
}

export async function updateLastLogin(userId, sessionVersion, mfaVerified, client = prisma) {
  const result = await client.user.updateMany({
    where: {
      id: userId,
      sessionVersion,
      status: USER_STATUS_ACTIVE,
      emailVerifiedAt: { not: null },
      ...(mfaVerified ? {} : { OR: [{ mfa: null }, { mfa: { enabled: false } }] }),
    },
    data: { lastLoginAt: new Date() },
  });
  if (result.count !== 1) return null;
  return client.user.findFirst({
    where: { id: userId, sessionVersion, status: USER_STATUS_ACTIVE },
  });
}

export function updatePassword(
  { userId, sessionVersion, passwordHash, tokenHash = null },
  database = prisma,
) {
  return database.$transaction(async (db) => {
    const initialToken = tokenHash ? await db.authToken.findUnique({ where: { tokenHash } }) : null;
    if (tokenHash && !initialToken) return false;
    const id = initialToken?.userId ?? userId;
    await db.$queryRaw`SELECT pg_advisory_xact_lock(${id})::text`;
    const now = new Date();
    if (tokenHash) {
      const token = await db.authToken.findUnique({ where: { tokenHash } });
      if (!token || token.tokenType !== 2 || token.usedAt || token.expiresAt <= now) return false;
    }
    const updated = await db.user.updateMany({
      where: {
        id,
        status: USER_STATUS_ACTIVE,
        emailVerifiedAt: { not: null },
        ...(tokenHash ? {} : { sessionVersion }),
      },
      data: { passwordHash, sessionVersion: { increment: 1 } },
    });
    if (updated.count !== 1) return false;
    await db.authToken.updateMany({
      where: { userId: id, tokenType: 2, usedAt: null },
      data: { usedAt: now },
    });
    return true;
  });
}

export function findUsablePasswordResetToken(tokenHash) {
  return prisma.authToken.findFirst({
    where: {
      tokenHash,
      tokenType: 2,
      usedAt: null,
      expiresAt: { gt: new Date() },
      user: { status: USER_STATUS_ACTIVE, emailVerifiedAt: { not: null } },
    },
    select: { id: true },
  });
}
