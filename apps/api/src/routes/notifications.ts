import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '../db.js';
import { principal, requireAuth } from '../security/auth.js';

const router=Router();
router.use(requireAuth,(_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');next();});
const visible=(id:string)=>Prisma.sql`n."recipientId"=${id} AND EXISTS(SELECT 1 FROM "NotificationAccess" a WHERE a."recipientId"=n."recipientId" AND a."entityType"=n."entityType" AND a."entityId"=n."entityId")`;
const list=z.object({unread:z.enum(['true','false']).default('false'),page:z.coerce.number().int().min(1).max(100000).default(1),limit:z.coerce.number().int().min(1).max(50).default(20)}).strict();
type Row={id:string;module:string;entityType:string;entityId:string;title:string;message:string;priority:string;createdAt:Date;readAt:Date|null;resolvedAt:Date|null;requiresAction:boolean};
router.get('/',async(req,res,next)=>{
 try{
  const q=list.parse(req.query),a=principal(res),where=visible(a.userId);
  const result=await db.$transaction(async t=>{
   const filter=q.unread==='true'?Prisma.sql`AND n."readAt" IS NULL`:Prisma.empty;
   const [rows,counts]=await Promise.all([
    t.$queryRaw<Row[]>(Prisma.sql`SELECT n."id",n."module",n."entityType",n."entityId",n."title",n."message",n."priority",n."createdAt",n."readAt",n."resolvedAt",(n."activeKey" IS NOT NULL) AS "requiresAction" FROM "Notification" n WHERE ${where} ${filter} ORDER BY n."createdAt" DESC,n."id" DESC LIMIT ${q.limit} OFFSET ${(q.page-1)*q.limit}`),
    t.$queryRaw<{total:bigint;unread:bigint}[]>(Prisma.sql`SELECT count(*) AS total,count(*) FILTER(WHERE n."readAt" IS NULL) AS unread FROM "Notification" n WHERE ${where}`)
   ]);
   return {rows,total:Number(q.unread==='true'?counts[0].unread:counts[0].total),unread:Number(counts[0].unread),page:q.page,limit:q.limit};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  res.json(result);
 }catch(e){next(e);}
});
const read=z.union([z.object({id:z.string().uuid()}).strict(),z.object({all:z.literal(true)}).strict()]);
router.post('/read',async(req,res,next)=>{
 try{
  const v=read.parse(req.body),where=visible(principal(res).userId);
  if('id' in v){
   // A previously displayed card may no longer be authorized. Return the
   // same response for missing and inaccessible IDs; already-read visible
   // cards remain navigable. One statement keeps the decision consistent.
   const [result]=await db.$queryRaw<{visible:boolean;updated:bigint}[]>(Prisma.sql`
    WITH eligible AS MATERIALIZED (SELECT n."id" FROM "Notification" n WHERE ${where} AND n."id"=${v.id}),
    changed AS (UPDATE "Notification" n SET "readAt"=CURRENT_TIMESTAMP FROM eligible e WHERE n."id"=e."id" AND n."readAt" IS NULL RETURNING n."id")
    SELECT EXISTS(SELECT 1 FROM eligible) AS visible,(SELECT count(*) FROM changed) AS updated
   `);
   res.json({updated:Number(result.updated),visible:result.visible});return;
  }
  const count=await db.$executeRaw(Prisma.sql`UPDATE "Notification" n SET "readAt"=CURRENT_TIMESTAMP WHERE ${where} AND n."readAt" IS NULL`);
  res.json({updated:count,visible:true});
 }catch(e){next(e);}
});
export default router;
