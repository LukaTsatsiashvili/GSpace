import { db } from '../db.js';

// Single DB advisory transaction lock prevents duplicate concurrent scheduled
// reconciliation across API replicas. Event triggers participate in their
// original business transaction; the unique indexes protect against overlap.
export function startNotificationWorker(){
 let running=false;
 async function reconcile(){
  if(running)return;running=true;
  try{
   await db.$transaction(async t=>{
    const lock=await t.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(194726051) AS locked`;
    if(lock[0]?.locked)await t.$queryRaw`SELECT gspace_notify_sync()::text AS result`;
   },{timeout:30000});
  }catch(e){console.error('Notification reconciliation failed; will retry on next interval.',e instanceof Error?e.name:'UnknownError');}
  finally{running=false;}
 }
 void reconcile();
 const timer=setInterval(()=>void reconcile(),30000);
 timer.unref();
 return ()=>clearInterval(timer);
}
