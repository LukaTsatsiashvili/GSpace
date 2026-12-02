import { db } from '../db.js';

// Single DB advisory transaction lock prevents duplicate concurrent scheduled
// reconciliation across API replicas. Event triggers participate in their
// original business transaction; the unique indexes protect against overlap.
let lastSuccess:string|null=null,lastFailure:string|null=null,started=false;
export function notificationWorkerStatus(){return {started,lastSuccess,lastFailure};}
export function startNotificationWorker(){
 started=true;
 let running=false;
 async function reconcile(){
  if(running)return;running=true;
  try{
   const reconciled=await db.$transaction(async t=>{
    const lock=await t.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(194726051) AS locked`;
    if(lock[0]?.locked){await t.$queryRaw`SELECT gspace_notify_sync()::text AS result`;return true;}
    return false;
   },{timeout:30000});
   if(reconciled){lastSuccess=new Date().toISOString();lastFailure=null;}
  }catch(e){lastFailure=new Date().toISOString();console.error('Notification reconciliation failed; will retry on next interval.',e instanceof Error?e.name:'UnknownError');}
  finally{running=false;}
 }
 void reconcile();
 const timer=setInterval(()=>void reconcile(),30000);
 timer.unref();
 return ()=>clearInterval(timer);
}
