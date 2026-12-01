import {useCallback,useEffect,useRef,useState} from 'react';
import {Bell,Check,CheckCheck,ChevronLeft,ChevronRight,RefreshCw,X,Info,AlertTriangle,AlertCircle,CheckCircle2} from 'lucide-react';
import {Button,SectionTabs} from './ui';
import {useToast} from './toast';
import {lockBodyScroll} from './body-scroll-lock';
import type {NotificationTarget} from './notification-target';
import './notifications.css';

type Priority='Info'|'Success'|'Warning'|'Critical';
type Notice={id:string;module:string;entityType:string;entityId:string;title:string;message:string;priority:Priority;createdAt:string;readAt:string|null;resolvedAt:string|null;requiresAction:boolean};
type Page={rows:Notice[];total:number;unread:number;page:number;limit:number};
const icons={Info,Success:CheckCircle2,Warning:AlertTriangle,Critical:AlertCircle};
const moduleNames:Record<string,string>={resources:'Resources',assignments:'Assignments',approvals:'Requests & Approvals',transfers:'Transfers',inventory:'Inventory',licenses:'Licenses & Subscriptions',maintenance:'Maintenance',audit:'Audit & Diagnostics'};
const format=(s:string)=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tbilisi'}).format(new Date(s));
async function list(unread:boolean,page:number,limit:number,signal?:AbortSignal):Promise<Page>{
 const r=await fetch('/api/v1/notifications?unread='+unread+'&page='+page+'&limit='+limit,{credentials:'same-origin',cache:'no-store',signal});
 if(!r.ok)throw Error('Notifications are temporarily unavailable.');
 return r.json() as Promise<Page>;
}
async function read(input:{id:string}|{all:true}){
 const csrf=await fetch('/api/v1/auth/csrf',{credentials:'same-origin',cache:'no-store'});
 if(!csrf.ok)throw Error('Unable to initialize secure request.');
 const {csrfToken}=await csrf.json();
 const r=await fetch('/api/v1/notifications/read',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(input)});
 if(!r.ok)throw Error('Unable to update notification status.');
}
export default function Notifications({onNavigate}:{onNavigate:(target:Omit<NotificationTarget,'nonce'>)=>void}){
 const toast=useToast(),[unread,setUnread]=useState<number|null>(null),[mode,setMode]=useState<'closed'|'menu'|'history'>('closed'),[filter,setFilter]=useState('All'),[page,setPage]=useState(1),[data,setData]=useState<Page|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
 const bell=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null),latest=useRef<{ids:Set<string>;time:number}|null>(null),poll=useRef<AbortController|null>(null);
 const pollLatest=useCallback(async()=>{
  poll.current?.abort();const controller=new AbortController();poll.current=controller;
  try{
   const next=await list(false,1,20,controller.signal);
   if(controller.signal.aborted)return;
   setUnread(next.unread);
   const prev=latest.current;
   const newest=next.rows[0]?Date.parse(next.rows[0].createdAt):0;
   if(prev){
    const fresh=next.rows.filter(n=>!n.readAt&&!prev.ids.has(n.id)&&Date.parse(n.createdAt)>=prev.time);
    if(fresh.length>1)toast.info(fresh.length+' new notifications');
    else if(fresh.length===1){const n=fresh[0];toast[n.priority==='Critical'?'error':n.priority==='Warning'?'warning':n.priority==='Success'?'success':'info'](n.title+' · '+n.message);}
   }
   latest.current={ids:new Set(next.rows.map(n=>n.id)),time:Math.max(prev?.time??0,newest)};
   setRevision(x=>x+1);
  }catch{if(!controller.signal.aborted)setUnread(null);}
 },[toast]);
 useEffect(()=>{void pollLatest();const timer=window.setInterval(()=>void pollLatest(),20000);return()=>{window.clearInterval(timer);poll.current?.abort();};},[pollLatest]);
 useEffect(()=>{
  if(mode==='closed')return;
  const controller=new AbortController();setLoading(true);setError('');
  list(filter==='Unread',page,mode==='menu'?8:20,controller.signal).then(v=>{
   if(!controller.signal.aborted){setData(v);setUnread(v.unread);if(page>1&&!v.rows.length)setPage(p=>Math.max(1,p-1));}
  }).catch(e=>{if(!controller.signal.aborted){setData(null);setError(e.message);}}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[mode,filter,page,revision]);
 const close=useCallback(()=>{setMode('closed');bell.current?.focus();},[]);
 useEffect(()=>{
  if(mode==='closed')return;
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();close();}};
  const outside=(e:MouseEvent)=>{if(mode==='menu'&&e.target instanceof Node&&!panel.current?.contains(e.target)&&!bell.current?.contains(e.target))close();};
  document.addEventListener('keydown',escape);document.addEventListener('mousedown',outside);
  const unlock=mode==='history'?lockBodyScroll():undefined;
  if(mode==='history')panel.current?.focus();
  const trap=(e:KeyboardEvent)=>{if(mode!=='history'||e.key!=='Tab'||!panel.current)return;const all=Array.from(panel.current.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]'));if(!all.length)return;const first=all[0],last=all[all.length-1];if(e.shiftKey&&(document.activeElement===first||document.activeElement===panel.current)){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}};
  document.addEventListener('keydown',trap);
  return()=>{document.removeEventListener('keydown',escape);document.removeEventListener('mousedown',outside);document.removeEventListener('keydown',trap);unlock?.();};
 },[mode,close]);
 function show(next:'menu'|'history'){setFilter('All');setPage(1);setData(null);setMode(next);}
 async function mark(input:{id:string}|{all:true},target?:Notice){
  if(busy)return;setBusy(true);
  try{
   await read(input);
   await pollLatest();
   if(target){close();onNavigate({module:target.module,entityType:target.entityType,entityId:target.entityId});}
  }catch(e){toast.error(e instanceof Error?e.message:'Unable to update notifications.');}
  finally{setBusy(false);}
 }
 const content=<div ref={panel} tabIndex={-1} className={'gn-panel '+(mode==='history'?'gn-history':'gn-menu')} role="dialog" aria-modal={mode==='history'||undefined} aria-label="Notifications">
  <header className="gn-head"><div><h2>Notifications</h2><small>{unread===null?'Count unavailable':unread+' unread'}</small></div><div className="gn-head-actions"><Button icon={<RefreshCw size={15}/>} aria-label="Refresh notifications" title="Refresh notifications" onClick={()=>void pollLatest()}/><Button icon={<X size={17}/>} aria-label="Close notifications" title="Close notifications" onClick={close}/></div></header>
  <div className="gn-toolbar"><SectionTabs tabs={['All','Unread']} selected={filter} onChange={v=>{setFilter(v);setPage(1);setData(null);}}/><Button icon={<CheckCheck size={15}/>} disabled={busy||!unread} onClick={()=>void mark({all:true})}>Mark all as read</Button></div>
  <div className="gn-list" aria-busy={loading}>
   {error&&<div className="gn-empty" role="alert">{error}<Button onClick={()=>setRevision(v=>v+1)}>Retry</Button></div>}
   {!error&&!data&&loading&&<div className="gn-empty">Loading notifications…</div>}
   {data?.rows.map(n=>{const Icon=icons[n.priority]??Info;return <div className={'gn-row '+(!n.readAt?'gn-unread':'')} key={n.id}>
    <button type="button" className="gn-open" disabled={busy} onClick={()=>void mark({id:n.id},n)}>
     <span className={'gn-priority gn-'+n.priority.toLowerCase()}><Icon size={18}/></span><span className="gn-copy"><strong>{n.title}</strong><span>{n.message}</span><small>{moduleNames[n.module]??n.module} · {format(n.createdAt)}</small>{n.requiresAction?<small className="gn-action">Action required</small>:n.resolvedAt?<small>Resolved</small>:null}</span>{!n.readAt&&<span className="gn-dot" aria-label="Unread"/>}
    </button>{!n.readAt&&<button type="button" className="gn-read icon-action" title="Mark as read" aria-label={'Mark '+n.title+' as read'} disabled={busy} onClick={()=>void mark({id:n.id})}><Check size={16}/></button>}
   </div>;})}
   {!error&&data&&!data.rows.length&&<div className="gn-empty"><Bell size={26}/><strong>{filter==='Unread'?'You’re all caught up':'No notifications yet'}</strong></div>}
  </div>
  <footer className="gn-footer">{mode==='menu'?<Button onClick={()=>show('history')}>View all notifications</Button>:<><span>{data?.total??0} notifications</span><div><Button icon={<ChevronLeft size={16}/>} aria-label="Previous page" disabled={page<=1||loading} onClick={()=>setPage(p=>p-1)}/><span>Page {page}</span><Button icon={<ChevronRight size={16}/>} aria-label="Next page" disabled={!data||page*data.limit>=data.total||loading} onClick={()=>setPage(p=>p+1)}/></div></>}</footer>
 </div>;
 return <div className="gn-anchor"><button ref={bell} type="button" className="icon-action gn-bell" aria-label={'Notifications'+(unread===null?'':', '+unread+' unread')} title="Notifications" aria-expanded={mode!=='closed'} onClick={()=>mode==='closed'?show('menu'):close()}><Bell size={19}/>{unread!==null&&unread>0&&<span className="gn-count">{unread>99?'99+':unread}</span>}</button>{mode==='menu'&&content}{mode==='history'&&<div className="gn-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>{content}</div>}</div>;
}
