export type Category='business'|'security'|'diagnostics';
export type AuditRow={id:string;timestamp:string;category:string;module:string;action:string;actor:string;actorId:string|null;target:string|null;entity:string;entityId:string|null;branch:string|null;result:'Success'|'Failed';severity:string;requestId:null;ip:null};
export type DiagnosticRow={id:string;timestamp:string;requestId:string;service:string;operation:string;errorCode:string;severity:string;statusCode:number;durationMs:number};
export type Row=AuditRow|DiagnosticRow;
export type Snapshot=Record<string,string|number|boolean|null>;
export type EventDetail={event:Row;before?:Snapshot;after?:Snapshot;context?:Snapshot};
export type Options={actions:string[];modules:string[];actors:{id:string;name:string|null}[];branches:{id:string;name:string|null}[]};
export type Summary={business:number|null;security:number|null;failed:number|null;critical:number|null};
export type Health={api:boolean;database:boolean;latencyMs:number|null;uptimeSeconds:number;checkedAt:string;storage:string};
export type Retention={records:{category:Category;count:number;oldest:string|null;newest:string|null}[];auditBytes:number;diagnosticBytes:number;automaticDeletion:boolean};
export type Query={category:Category;page?:number;limit?:number;search?:string;module?:string;actor?:string;action?:string;branch?:string;result?:string;severity?:string;from?:string;to?:string;id?:string};
export const isDiagnostic=(r:Row):r is DiagnosticRow=>'statusCode' in r;
async function check(r:Response){if(!r.ok){const err=await r.json().catch(()=>null);throw Error(err?.error?.message??'Audit request failed');}return r;}
async function request<T>(path:string,signal?:AbortSignal):Promise<T>{
  const r=await check(await fetch('/api/v1/audit'+path,{credentials:'same-origin',cache:'no-store',signal}));
  return await r.json() as T;
}
function params(query:Query){return new URLSearchParams(Object.entries(query).filter(([,v])=>v!==undefined&&v!=='').map(([k,v])=>[k,String(v)])).toString();}
export const auditApi={
  events:(query:Query,signal?:AbortSignal)=>request<{rows:Row[];total:number}>('/events?'+params(query),signal),
  detail:(category:Category,id:string,signal?:AbortSignal)=>request<EventDetail>('/events/'+encodeURIComponent(id)+'?category='+category,signal),
  options:(category:Category,signal?:AbortSignal)=>request<Options>('/options?category='+category,signal),
  summary:(signal?:AbortSignal)=>request<Summary>('/summary',signal),
  health:(signal?:AbortSignal)=>request<Health>('/health',signal),
  retention:(signal?:AbortSignal)=>request<Retention>('/retention',signal)
};
export async function exportAudit(query:Query){
  const csrf=await check(await fetch('/api/v1/auth/csrf',{credentials:'same-origin',cache:'no-store'}));
  const {csrfToken}=await csrf.json();
  const r=await check(await fetch('/api/v1/audit/export',{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(query)}));
  const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download='gspace-audit-'+query.category+'.csv';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
