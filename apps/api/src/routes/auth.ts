import { readSettings } from '../security/system-settings.js';
import { canLoginUser,leadDepartments,leadAccessInclude,effectivePermissions } from '../security/organization-policy.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { burnPasswordCheck, hashPassword, normalizeEmail, verifyPassword } from '../security/password.js';
import {
  clearSessionCookie, currentSessionToken, hashSessionToken, issueCsrfToken, principal,
  publicPrincipal, randomSessionToken, requireAuth, setSessionCookie, privateSubjectKey
} from '../security/auth.js';
import { loginBlocked, loginKey, recordFailedLogin, resetLoginThrottle } from '../security/login-throttle.js';
import { inviteTokenHash, lockAccount } from '../security/invitations.js';
import { Prisma } from '@prisma/client';

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(1024)
}).strict();
const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(6).max(1024)
}).strict();

const router = Router();
const asyncRoute = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { void fn(req, res).catch(next); };

router.get('/csrf', issueCsrfToken);
router.get('/password-policy', asyncRoute(async (_req,res)=>{
 const {passwordMinimum}=await readSettings();
 res.setHeader('Cache-Control','no-store');
 res.json({passwordMinimum});
}));

const activateSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().min(6).max(1024)
}).strict();

router.post('/activate', asyncRoute(async (req, res) => {
  res.setHeader('Cache-Control','no-store');
  const {passwordMinimum}=await readSettings();
  const input = activateSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: { code: 'INVALID_ACTIVATION', message: 'Invalid activation link or password policy' } });
    return;
  }
  if(input.data.password.length<passwordMinimum){res.status(400).json({error:{code:'PASSWORD_POLICY',message:'Use at least '+passwordMinimum+' characters'}});return;}
  const now = new Date();
  const invitation = await db.accountInvitation.findUnique({
    where: { tokenHash: inviteTokenHash(input.data.token) },
    include: { user: { include: { role: true, branch: true,ledDepartments:leadAccessInclude } } }
  });
  if (!invitation || invitation.usedAt || invitation.expiresAt <= now ||
      !invitation.user.active || !invitation.user.role.active || !canLoginUser(invitation.user) || !invitation.user.branch.active) {
    res.status(400).json({ error: { code: 'INVALID_ACTIVATION', message: 'This activation link is expired or unavailable' } });
    return;
  }
  const passwordHash = await hashPassword(input.data.password);
  try {
    await db.$transaction(async tx => {
      await lockAccount(tx,invitation.userId);
      const current=await tx.user.findUnique({where:{id:invitation.userId},include:{role:true,branch:true,ledDepartments:leadAccessInclude,credential:true}});
      if(!current||!canLoginUser(current)||(invitation.kind==='RESET'&&!current.credential?.loginDisabled)||(invitation.kind==='ACTIVATE'&&current.credential))throw Error('TOKEN_USED');
      const policy=await tx.systemSettings.findUniqueOrThrow({where:{id:'global'}});
      if(input.data.password.length<policy.passwordMinimum)throw Error('PASSWORD_POLICY_CHANGED');
      const claim = await tx.accountInvitation.updateMany({
        where: { id: invitation.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() }
      });
      if (claim.count !== 1) throw new Error('TOKEN_USED');
      await tx.userCredential.upsert({
        where: { userId: invitation.userId },
        create: { userId: invitation.userId, passwordHash, loginDisabled: false, mustChangePassword: false },
        update: { passwordHash, loginDisabled: false, mustChangePassword: false, passwordChangedAt: new Date() }
      });
      await tx.accountInvitation.updateMany({
        where: { userId: invitation.userId, usedAt: null }, data: { usedAt: new Date() }
      });
      await tx.session.updateMany({ where: { userId: invitation.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.securityAuditEvent.create({
        data: {
          action: invitation.kind === 'RESET' ? 'AUTH_PASSWORD_RESET_COMPLETED' : 'AUTH_ACCOUNT_ACTIVATED',
          actorUserId: invitation.userId, targetUserId: invitation.userId, success: true
        }
      });
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  } catch (err) {
    if(err instanceof Error&&err.message==='PASSWORD_POLICY_CHANGED'){res.status(400).json({error:{code:'PASSWORD_POLICY',message:'Password policy changed. Reload the original link and try again.'}});return;}
    if (err instanceof Error && err.message === 'TOKEN_USED' || err instanceof Prisma.PrismaClientKnownRequestError && err.code==='P2034') {
      res.status(409).json({ error: { code: 'TOKEN_USED', message: 'This link has already been used' } }); return;
    }
    throw err;
  }
  clearSessionCookie(res);
  res.status(204).send();
}));


router.post('/login', asyncRoute(async (req, res) => {
  const input = loginSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Valid email and password required' } });
    return;
  }
  const email = normalizeEmail(input.data.email);
  const throttleKey = loginKey(email);
  if (await loginBlocked(throttleKey)) {
    res.setHeader('Retry-After', '60');
    res.status(429).json({ error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts. Try later.' } });
    return;
  }
  const user = await db.user.findUnique({
    where: { email }, include: {
      credential: true, role: { include: { grants: { include: { permission: true } } } },
      branch: true, department: true,ledDepartments:leadAccessInclude
    }
  });
  const valid = user?.credential
    ? await verifyPassword(input.data.password, user.credential.passwordHash)
    : (await burnPasswordCheck(input.data.password), false);
  const eligible = !!user && !!valid && !user.credential?.loginDisabled && user.active && user.branch.active && user.role.active && canLoginUser(user);
  if (!eligible) {
    await recordFailedLogin(throttleKey);
    await db.securityAuditEvent.create({ data: {
      action: 'AUTH_LOGIN_FAILED', success: false, subjectHash: privateSubjectKey('email:' + email)
    } });
    res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect, or the account is inactive' } });
    return;
  }
  if (!user) throw new Error('Unexpected missing account');

  // Recheck the credential after the expensive hash verification, under the
  // same per-account lock used by reset/activation/password changes.
  const token=randomSessionToken();
  const sessionLifetimeMs=(await readSettings()).sessionHours*60*60*1000;
  const issued=await db.$transaction(async tx=>{
    await lockAccount(tx,user.id);
    const current=await tx.user.findUnique({where:{id:user.id},include:{credential:true,role:{include:{grants:{include:{permission:true}}}},branch:true,department:true,ledDepartments:leadAccessInclude}});
    if(!current||!canLoginUser(current)||current.email!==email||!current.credential||current.credential.loginDisabled||current.credential.passwordHash!==user.credential?.passwordHash)return null;
    const session=await tx.session.create({data:{userId:current.id,tokenHash:hashSessionToken(token),expiresAt:new Date(Date.now()+sessionLifetimeMs),userAgent:(req.header('user-agent')||'').slice(0,300)}});
    await tx.securityAuditEvent.create({data:{action:'AUTH_LOGIN_SUCCESS',success:true,actorUserId:current.id,targetUserId:current.id}});
    return {current,session};
  });
  if(!issued){res.status(401).json({error:{code:'INVALID_CREDENTIALS',message:'Account changed. Sign in again.'}});return;}
  await resetLoginThrottle(throttleKey);
  const {current:loginUser,session}=issued;
  setSessionCookie(res, token, sessionLifetimeMs);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ user: {
    id: loginUser.id, email: loginUser.email, fullName: loginUser.fullName,
    role: { key: loginUser.role.key, name: loginUser.role.name, permissions: effectivePermissions(loginUser,loginUser.role.grants.map(g => g.permission.key)) },
    branch: { id: loginUser.branch.id, name: loginUser.branch.name },
    department: loginUser.department ? { id: loginUser.department.id, name: loginUser.department.name } : null,
    leadDepartmentIds:leadDepartments(loginUser),
    mustChangePassword: !!loginUser.credential?.mustChangePassword
  }, sessionId: session.id });
}));

router.get('/me', requireAuth, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ user: publicPrincipal(principal(res)) });
});

router.post('/logout', requireAuth, asyncRoute(async (_req, res) => {
  const auth = principal(res);
  await db.session.updateMany({ where: { id: auth.sessionId, userId: auth.userId, revokedAt: null }, data: { revokedAt: new Date() } });
  await db.securityAuditEvent.create({ data: {
    action: 'AUTH_LOGOUT', success: true, actorUserId: auth.userId, targetUserId: auth.userId
  } });
  clearSessionCookie(res);
  res.status(204).send();
}));

router.get('/sessions', requireAuth, asyncRoute(async (_req, res) => {
  const auth = principal(res);
  const now = new Date();
  const rows = await db.session.findMany({
    where: {
      userId: auth.userId, revokedAt: null, expiresAt: { gt: now },
      lastSeenAt: { gt: new Date(now.getTime() - 30 * 60 * 1000) }
    },
    select: { id: true, createdAt: true, lastSeenAt: true, expiresAt: true, userAgent: true },
    orderBy: { lastSeenAt: 'desc' }
  });
  res.json({ sessions: rows.map(row => ({ ...row, current: row.id === auth.sessionId })) });
}));

router.post('/sessions/revoke', requireAuth, asyncRoute(async (req, res) => {
  const input = z.object({ sessionId: z.string().uuid() }).strict().safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Valid session ID required' } });
    return;
  }
  const auth = principal(res);
  const changed = await db.session.updateMany({
    where: { id: input.data.sessionId, userId: auth.userId, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  if (!changed.count) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Active session not found' } });
    return;
  }
  await db.securityAuditEvent.create({ data: {
    action: 'AUTH_SESSION_REVOKED', success: true, actorUserId: auth.userId, targetUserId: auth.userId
  } });
  if (input.data.sessionId === auth.sessionId) clearSessionCookie(res);
  res.status(204).send();
}));

router.post('/change-password', requireAuth, asyncRoute(async (req, res) => {
  const {passwordMinimum}=await readSettings();
  const input = passwordSchema.safeParse(req.body);
  if (!input.success || input.data.newPassword.length < passwordMinimum) {
    res.status(400).json({ error: { code: 'PASSWORD_POLICY', message: 'New password must have '+passwordMinimum+'–1024 characters' } });
    return;
  }
  const auth = principal(res);
  const stored = await db.userCredential.findUnique({ where: { userId: auth.userId } });
  if (!stored || !await verifyPassword(input.data.currentPassword, stored.passwordHash)) {
    res.status(403).json({ error: { code: 'INVALID_PASSWORD', message: 'Current password is incorrect' } });
    return;
  }
  if (input.data.currentPassword === input.data.newPassword) {
    res.status(400).json({ error: { code: 'PASSWORD_UNCHANGED', message: 'Choose a different password' } });
    return;
  }
  const hash = await hashPassword(input.data.newPassword);
  const changed=await db.$transaction(async tx => {
    await lockAccount(tx,auth.userId);
    const current=await tx.user.findUnique({where:{id:auth.userId},include:{credential:true,role:true,branch:true,ledDepartments:leadAccessInclude}});
    const session=await tx.session.findFirst({where:{id:auth.sessionId,userId:auth.userId,revokedAt:null,expiresAt:{gt:new Date()}}});
    const policy=await tx.systemSettings.findUniqueOrThrow({where:{id:'global'}});
    if(!current||!canLoginUser(current)||!session||!current.credential||current.credential.loginDisabled||current.credential.passwordHash!==stored.passwordHash||input.data.newPassword.length<policy.passwordMinimum)return false;
    await tx.userCredential.update({where:{userId:auth.userId},data:{passwordHash:hash,passwordChangedAt:new Date(),mustChangePassword:false}});
    await tx.accountInvitation.updateMany({where:{userId:auth.userId,usedAt:null},data:{usedAt:new Date()}});
    await tx.session.updateMany({ where: { userId: auth.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.securityAuditEvent.create({ data: {
      action: 'AUTH_PASSWORD_CHANGED', success: true, actorUserId: auth.userId, targetUserId: auth.userId
    } });
    return true;
  });
  if(!changed){res.status(409).json({error:{code:'CONCURRENT_UPDATE',message:'Account or password policy changed. Sign in again and retry.'}});return;}
  clearSessionCookie(res);
  res.status(204).send();
}));

export default router;
