import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { app } from '../../src/app.js';
import { prisma } from '../../src/config/database.js';
import { hashPassword } from '../../src/core/security/password.js';
import { HOUSEHOLD_ROLES as R } from '../../src/modules/households/household.roles.js';

const password = 'Frase segura para miembros 2026';
const users = [];
let owner, viewer, recipient, outsider, household, other, server, baseUrl;
const cookieFrom = (response) => response.headers.get('set-cookie')?.split(';', 1)[0];
const tokenFrom = (html) => {
  const token = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(token);
  return token;
};
async function request(path, { cookie, form, method = 'GET' } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (form) headers['content-type'] = 'application/x-www-form-urlencoded';
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: form ? new URLSearchParams(form) : undefined,
    redirect: 'manual',
  });
}
async function login(user) {
  const page = await request('/auth/login');
  const cookie = cookieFrom(page);
  const csrf = tokenFrom(await page.text());
  const response = await request('/auth/login', {
    method: 'POST',
    cookie,
    form: { _csrf: csrf, email: user.email, password },
  });
  assert.equal(response.status, 303);
  return cookieFrom(response);
}
async function select(cookie, space) {
  const page = await request('/households/select', { cookie });
  const csrf = tokenFrom(await page.text());
  const response = await request('/households/select', {
    method: 'POST',
    cookie,
    form: { _csrf: csrf, householdId: space.id.toString() },
  });
  assert.equal(response.status, 303);
  return cookieFrom(response) ?? cookie;
}
async function clearLoginCounters() {
  await prisma.rateLimitBucket.deleteMany({
    where: { scope: { in: ['auth.login.ip', 'auth.login.account'] } },
  });
}
before(async () => {
  await clearLoginCounters();
  const passwordHash = await hashPassword(password);
  for (const name of ['owner', 'viewer', 'recipient', 'outsider']) {
    users.push(
      await prisma.user.create({
        data: {
          name,
          email: `membership-http-${name}-${Date.now()}@test.local`,
          passwordHash,
          status: 1,
          emailVerifiedAt: new Date(),
        },
      }),
    );
  }
  [owner, viewer, recipient, outsider] = users;
  household = await prisma.household.create({
    data: { name: 'Familia HTTP', currency: 'USD', createdBy: owner.id },
  });
  other = await prisma.household.create({
    data: { name: 'Ajeno HTTP', currency: 'USD', createdBy: outsider.id },
  });
  await prisma.householdMember.createMany({
    data: [
      { householdId: household.id, userId: owner.id, role: R.OWNER },
      { householdId: household.id, userId: viewer.id, role: R.VIEWER },
      { householdId: other.id, userId: outsider.id, role: R.OWNER },
    ],
  });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await prisma.session.deleteMany();
  await clearLoginCounters();
  await prisma.household.deleteMany({
    where: { id: { in: [household?.id, other?.id].filter(Boolean) } },
  });
  await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  if (server) await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

test('invitación HTTP, CSRF, correo aislado y permisos actualizados en sesión existente', async () => {
  const ownerCookie = await select(await login(owner), household);
  const ownerPage = await request('/members', { cookie: ownerCookie });
  assert.equal(ownerPage.status, 200);
  const html = await ownerPage.text();
  assert.match(html, /Invitar integrante/);
  const csrf = tokenFrom(html);
  const form = { email: recipient.email, role: '3' };
  assert.equal(
    (await request('/members/invite', { method: 'POST', cookie: ownerCookie, form })).status,
    403,
  );
  const viewerCookie = await select(await login(viewer), household);
  const viewerPage = await request('/members', { cookie: viewerCookie });
  assert.equal(viewerPage.status, 200);
  const viewerHtml = await viewerPage.text();
  assert.doesNotMatch(viewerHtml, /Invitar integrante/);
  assert.doesNotMatch(viewerHtml, new RegExp(owner.email));
  assert.equal(
    (
      await request('/members/invite', {
        method: 'POST',
        cookie: viewerCookie,
        form: { ...form, _csrf: tokenFrom(viewerHtml) },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request('/members/invite', {
        method: 'POST',
        cookie: ownerCookie,
        form: { ...form, _csrf: csrf, role: '1' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request('/members/invite', {
        method: 'POST',
        cookie: ownerCookie,
        form: { ...form, _csrf: csrf },
      })
    ).status,
    303,
  );
  const invitation = await prisma.householdInvitation.findFirstOrThrow({
    where: { householdId: household.id, email: recipient.email },
  });
  const path = `/members/invitations/${invitation.id}/accept`;

  const externalCookie = await select(await login(outsider), other);
  const externalPage = await request('/members/invitations', { cookie: externalCookie });
  assert.equal(externalPage.status, 200);
  const externalHtml = await externalPage.text();
  assert.doesNotMatch(externalHtml, /Familia HTTP/);
  assert.equal(
    (
      await request(path, {
        method: 'POST',
        cookie: externalCookie,
        form: { _csrf: tokenFrom(externalHtml) },
      })
    ).status,
    404,
  );
  const recipientCookie = await login(recipient);
  const incoming = await request('/members/invitations', { cookie: recipientCookie });
  assert.equal(incoming.status, 200);
  const incomingHtml = await incoming.text();
  assert.match(incomingHtml, /Familia HTTP/);
  assert.equal(
    (await request(path, { method: 'POST', cookie: recipientCookie, form: {} })).status,
    403,
  );
  const accepted = await request(path, {
    method: 'POST',
    cookie: recipientCookie,
    form: { _csrf: tokenFrom(incomingHtml) },
  });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), '/households/select');
  const activeRecipient = await select(recipientCookie, household);
  assert.equal((await request('/transactions/new', { cookie: activeRecipient })).status, 200);
  const rolePath = `/members/${recipient.id}/role`;
  assert.equal(
    (
      await request(rolePath, {
        method: 'POST',
        cookie: ownerCookie,
        form: { _csrf: csrf, role: '4' },
      })
    ).status,
    303,
  );
  assert.equal((await request('/transactions/new', { cookie: activeRecipient })).status, 403);
  const removalPath = `/members/${recipient.id}/remove`;
  assert.equal(
    (await request(removalPath, { method: 'POST', cookie: ownerCookie, form: { _csrf: csrf } }))
      .status,
    400,
  );
  assert.equal(
    (
      await request(removalPath, {
        method: 'POST',
        cookie: ownerCookie,
        form: { _csrf: csrf, confirm: 'yes' },
      })
    ).status,
    303,
  );
  const denied = await request('/members', { cookie: activeRecipient });
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.get('location'), '/households/select');
  assert.doesNotMatch(
    await (await request('/households/select', { cookie: activeRecipient })).text(),
    /Familia HTTP/,
  );
});
