import {useEffect,useRef} from 'react';
import {useToast} from './toast';

export type NotificationTarget={module:string;entityType:string;entityId:string;nonce:number};
// Wait for the page's normal authorized data load. Direct reads use the same
// existing protected endpoints, and cancelled navigation never opens a drawer.
export function useNotificationTarget(target:NotificationTarget|undefined,ready:boolean,open:(target:NotificationTarget,signal:AbortSignal)=>void|Promise<void>){
 const toast=useToast(),latest=useRef(open),handled=useRef<number|null>(null);
 latest.current=open;
 useEffect(()=>{
  if(!target||!ready||handled.current===target.nonce)return;
  const controller=new AbortController();
  void Promise.resolve().then(()=>latest.current(target,controller.signal)).then(()=>{
   if(!controller.signal.aborted)handled.current=target.nonce;
  }).catch(e=>{
   if(!controller.signal.aborted){handled.current=target.nonce;toast.error(e instanceof Error?e.message:'This record is no longer accessible.');}
  });
  return()=>controller.abort();
 },[target,ready,toast]);
}
