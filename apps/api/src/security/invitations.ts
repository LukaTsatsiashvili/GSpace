import { createHash, randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';

export const INVITATION_TTL_MS = 60 * 60 * 1000;
export const RESET_TTL_MS = 15 * 60 * 1000;
export type InvitationKind = 'ACTIVATE' | 'RESET';

export function inviteTokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

/** Serialize credential and link mutations for one account. Parameterized SQL. */
export async function lockAccount(tx: Prisma.TransactionClient, userId:string){
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id"=${userId} FOR UPDATE`;
}

export async function issueInvitation(tx: Prisma.TransactionClient, userId: string, kind: InvitationKind) {
  const now=new Date();
  await tx.accountInvitation.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
  const token = randomBytes(32).toString('base64url');
  const expiresAt=new Date(now.getTime()+(kind==='RESET'?RESET_TTL_MS:INVITATION_TTL_MS));
  await tx.accountInvitation.create({
    data: { userId, tokenHash: inviteTokenHash(token), kind, expiresAt }
  });
  // Only the authorized issuing response contains the bearer secret. In
  // production the configured HTTPS origin is authoritative, never Host headers.
  const path='/#activate='+encodeURIComponent(token);
  const url=process.env.NODE_ENV==='production'?new URL(path,process.env.WEB_ORIGIN).href:null;
  return {path,url,kind,expiresAt};
}
