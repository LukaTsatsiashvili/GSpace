import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { principal, requireAuth, requirePermission } from '../security/auth.js';
import { editableSettings, readSettings, settingKeys } from '../security/system-settings.js';
import { notificationWorkerStatus } from '../notifications/worker.js';
const router=Router();
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response,next:NextFunction)=>{void fn(req,res).catch(next);};
router.use(requireAuth);
router.get('/defaults',run(async(_req,res)=>{
 const s=await readSettings();
 res.setHeader('Cache-Control','no-store');
 res.json({companyName:s.companyName,defaultCurrency:s.defaultCurrency,defaultCondition:s.defaultCondition,resourceDocumentMiB:s.resourceDocumentMiB});
}));
router.use(requirePermission('settings.manage'),(_req,res,next)=>{
 if(principal(res).roleKey!=='SYSTEM_ADMIN'){res.status(403).json({error:{message:'Only System Administrators may manage settings'}});return;}
 next();
});
router.get('/',run(async(_req,res)=>{
 const settings=await readSettings();
 res.setHeader('Cache-Control','no-store');
 res.json({settings,system:{version:process.env.npm_package_version||null,uptimeSeconds:Math.floor(process.uptime()),worker:notificationWorkerStatus(),backup:'Not monitored',maintenanceMode:'Not implemented'}});
}));
const patch=z.object({revision:z.number().int().nonnegative(),changes:editableSettings.partial().refine(v=>Object.keys(v).length>0,'Choose at least one setting')}).strict();
router.patch('/',run(async(req,res)=>{
 const parsed=patch.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:{message:'Invalid or unsupported settings'}});return;}
 const {revision,changes}=parsed.data;
 const actor=principal(res);
 const result=await db.$transaction(async tx=>{
   const old=await tx.systemSettings.findUniqueOrThrow({where:{id:'global'}});
   if(old.revision!==revision)return null;
   const keys=settingKeys.filter(k=>changes[k]!==undefined&&changes[k]!==old[k]);
   if(!keys.length)return old;
   const updated=await tx.systemSettings.updateMany({where:{id:'global',revision},data:{...changes,revision:{increment:1}}});
   if(updated.count!==1)return null;
   const saved=await tx.systemSettings.findUniqueOrThrow({where:{id:'global'}});
   const before=Object.fromEntries(keys.map(k=>[k,old[k]]));
   const after=Object.fromEntries(keys.map(k=>[k,saved[k]]));
   await tx.securityAuditEvent.create({data:{action:'ADMIN_SETTINGS_UPDATED',success:true,actorUserId:actor.userId,details:JSON.stringify({id:'global',before,after})}});
   return saved;
 });
 if(!result){res.status(409).json({error:{message:'Settings changed since you opened them. Reload and review the current values.'}});return;}
 res.setHeader('Cache-Control','no-store');
 res.json({settings:result});
}));
export default router;
