import {useNotificationTarget,type NotificationTarget} from '../components/notification-target';
import {useEffect,useMemo,useRef,useState,type ReactNode,type KeyboardEvent} from 'react';
import {ArrowDownToLine,ArrowLeftRight,Box,Filter,RefreshCw,X} from 'lucide-react';
import {Button,Card,Input,PageHeader,SearchInput,SectionTabs,Select} from '../components/ui';
import {useToast} from '../components/toast';
import {lockBodyScroll} from '../components/body-scroll-lock';
import {useAuth} from '../auth/AuthGate';
import {auditApi,exportAudit,isDiagnostic,type Category,type Row,type Query,type Options,type Summary,type EventDetail,type Health,type Retention,type Snapshot} from './audit-api';
import './audit.css';

type Tab='Business Audit'|'Security Audit'|'Diagnostics'|'System Health'|'Retention';
type Filters={search:string;range:string;module:string;result:string;severity:string;actor:string;action:string;branch:string;startDate:string;endDate:string};
const initial:Filters={search:'',range:'Last 7 days',module:'',result:'',severity:'',actor:'',action:'',branch:'',startDate:'',endDate:''};
const ranges=['Last 24 hours','Last 7 days','Last 30 days','Last 90 days','All time','Custom range'];
const labels:Record<Category,string>={business:'Business Audit',security:'Security Audit',diagnostics:'Diagnostics'};
const pageSize=50;
const emptyOptions:Options={actions:[],modules:[],actors:[],branches:[]};
const categoryOf=(tab:Tab):Category|null=>tab==='Business Audit'?'business':tab==='Security Audit'?'security':tab==='Diagnostics'?'diagnostics':null;
const displayTime=(value:string|null|undefined)=>value?new Date(value).toLocaleString():'Not recorded';
const text=(v:string|number|boolean|null|undefined)=>v===null||v===undefined?'Not recorded':String(v);
const readable=(v:string)=>v.replace(/_/g,' ').toLowerCase().replace(/^./,c=>c.toUpperCase());
const err=(e:unknown)=>e instanceof Error?e.message:'Unable to load audit data';
const isAbort=(e:unknown)=>e instanceof Error&&e.name==='AbortError';
function queryFor(category:Category,f:Filters,anchor:number):Query|null{
  const q:Query={category,limit:pageSize};
  if(f.search.trim())q.search=f.search.trim();
  if(f.severity)q.severity=f.severity;
  if(category!=='diagnostics'){
    for(const k of ['module','actor','action','branch','result'] as const)if(f[k])q[k]=f[k];
  }
  if(f.range==='Custom range'){
    if(!f.startDate||!f.endDate||f.startDate>f.endDate)return null;
    const from=new Date(f.startDate+'T00:00:00'),to=new Date(f.endDate+'T00:00:00');
    to.setDate(to.getDate()+1);
    if(!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime()))return null;
    q.from=from.toISOString();q.to=to.toISOString();
  }else if(f.range!=='All time'){
    const days=f.range==='Last 24 hours'?1:f.range==='Last 7 days'?7:f.range==='Last 30 days'?30:90;
    q.from=new Date(anchor-days*86400000).toISOString();
  }
  return q;
}
function Pill({value,severity=false}:{value:string;severity?:boolean}){
  const cls=value.toLowerCase().replace(/\s/g,'-');
  return <span className={'ad-pill ad-'+(severity?'severity-':'result-')+cls}><i/>{value}</span>;
}
function FilterSelect({label,value,options,onChange,all}:{label:string;value:string;options:readonly string[];onChange:(v:string)=>void;all:string}){
  const list=Array.from(new Set([all,...options,...(value?[value]:[])]));
  return <Select className="ad-filter" label={label} value={value||all} options={list} onChange={v=>onChange(v===all?'':v)}/>;
}
function IdSelect({label,value,options,onChange,all}:{label:string;value:string;options:{id:string;name:string|null}[];onChange:(v:string)=>void;all:string}){
  // Full IDs distinguish duplicate or renamed directory labels.
  const choices=options.map(o=>({id:o.id,label:(o.name??'Unknown')+' · '+o.id}));
  const current=choices.find(o=>o.id===value)?.label??(value?'Unknown · '+value:all);
  return <Select label={label} value={current} options={Array.from(new Set([all,...choices.map(o=>o.label),current]))} onChange={v=>onChange(v===all?'':choices.find(o=>o.label===v)?.id??value)}/>;
}
function rowKey(e:KeyboardEvent<HTMLTableRowElement>,open:()=>void){if(e.key==='Enter'||e.key===' '){e.preventDefault();open();}}
function LogTable({rows,category,onOpen}:{rows:Row[];category:Category;onOpen:(row:Row)=>void}){
  const d=category==='diagnostics';
  return <div className="ad-table-scroll"><table className={'ad-table '+(d?'ad-diagnostic-table':'ad-audit-table')}>
    <thead><tr>{(d?['TIME / EVENT','SERVICE','OPERATION','ERROR CODE','SEVERITY','HTTP STATUS']:['TIME / EVENT','ACTOR','MODULE / ACTION','ENTITY','RESULT','SEVERITY']).map(h=><th key={h}>{h}</th>)}<th aria-label="Open event"/></tr></thead>
    <tbody>{rows.map(r=><tr key={r.id} role="button" tabIndex={0} aria-label={'Open event '+r.id} onClick={()=>onOpen(r)} onKeyDown={e=>rowKey(e,()=>onOpen(r))}>
      <td><strong>{displayTime(r.timestamp)}</strong><small title={r.id}>{r.id.slice(0,12)}…</small></td>
      {isDiagnostic(r)?<><td><strong>{r.service}</strong><small>{r.durationMs.toLocaleString()} ms</small></td>
        <td><strong>{r.operation}</strong><small>{r.requestId.slice(0,12)}…</small></td><td>{r.errorCode}</td><td><Pill value={r.severity} severity/></td><td><Pill value={r.statusCode>=500?'Failed':'Success'}/><small>HTTP {r.statusCode}</small></td></>:
        <><td><div className="ad-person"><span className="ad-avatar">{r.actor.split(/\s+/).slice(0,2).map(x=>x[0]??'').join('').toUpperCase()}</span><div><strong>{r.actor}</strong><small>{r.branch?r.branch+' (current directory label)':'Branch not recorded'}</small></div></div></td>
        <td><strong>{readable(r.action)}</strong><small>{r.module}</small></td><td><strong>{r.entity}</strong>{r.entityId&&r.entityId!==r.entity&&<small title={r.entityId}>{r.entityId.slice(0,16)}…</small>}</td>
        <td><Pill value={r.result}/></td><td><Pill value={r.severity} severity/></td></>}
      <td className="ad-row-action"><ArrowLeftRight size={16}/></td>
    </tr>)}</tbody></table></div>;
}
function Modal({title,subtitle,close,children,footer,drawer=false}:{title:string;subtitle:string;close:()=>void;children:ReactNode;footer?:ReactNode;drawer?:boolean}){
  const closeRef=useRef(close);closeRef.current=close;
  const closeButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const release=lockBodyScroll(),previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    closeButton.current?.focus();
    const listener=(e:globalThis.KeyboardEvent)=>{if(e.key==='Escape'&&!document.querySelector('.ui-select[aria-expanded="true"]')){e.stopImmediatePropagation();closeRef.current();}};
    document.addEventListener('keydown',listener);
    return()=>{release();document.removeEventListener('keydown',listener);previous?.focus();};
  },[]);
  return <div className={'ad-overlay'+(drawer?'':' ad-centered')} onMouseDown={close}>
    <section className={'ad-dialog '+(drawer?'ad-detail-drawer':'ad-settings-dialog')} role="dialog" aria-modal="true" aria-labelledby="ad-live-dialog-title" onMouseDown={e=>e.stopPropagation()}>
      <header className="ad-dialog-head"><div><h2 id="ad-live-dialog-title">{title}</h2><p className="ui-supporting-text">{subtitle}</p></div><button ref={closeButton} className="ad-dialog-close" type="button" aria-label="Close dialog" onClick={close}><X size={17}/></button></header>
      <div className="ad-dialog-body">{children}</div><footer className="ad-dialog-footer">{footer??<Button onClick={close}>Close</Button>}</footer>
    </section>
  </div>;
}
function Advanced({filters,options,category,apply,close}:{filters:Filters;options:Options;category:Category;apply:(f:Filters)=>void;close:()=>void}){
  const [form,setForm]=useState(filters);
  const [error,setError]=useState('');
  const change=(key:keyof Filters,v:string)=>{setForm(f=>({...f,[key]:v}));setError('');};
  const field=(name:string,body:ReactNode)=><div className="ad-field"><span>{name}</span>{body}</div>;
  return <Modal title="Refine event history" subtitle="Server-side filters for recorded event metadata." close={close}
    footer={<><Button onClick={()=>{setForm({...initial});setError('');}}>Clear filters</Button><span className="ad-footer-spacer"/><Button variant="primary" onClick={()=>{if(!queryFor(category,form,Date.now())){setError('Choose a valid start and end date.');return;}apply(form);}}>Apply filters</Button></>}>
    <div className="ad-form-grid">
      {category!=='diagnostics'&&<>
        {field('Actor',<IdSelect label="Actor" all="All users" options={options.actors} value={form.actor} onChange={v=>change('actor',v)}/>)}
        {field('Action',<FilterSelect label="Action" all="All actions" options={options.actions} value={form.action} onChange={v=>change('action',v)}/>)}
        {field('Recorded branch',<IdSelect label="Branch" all="All branches" options={options.branches} value={form.branch} onChange={v=>change('branch',v)}/>)}
        {field('Result',<FilterSelect label="Result" all="All results" options={['Success','Failed']} value={form.result} onChange={v=>change('result',v)}/>)}
      </>}
      {field('Date range',<Select label="Date range" options={ranges} value={form.range} onChange={v=>change('range',v)}/>)}
      {field('Severity',<FilterSelect label="Severity" all="All severities" options={category==='diagnostics'?['Warning','Critical']:['Info','Warning']} value={form.severity} onChange={v=>change('severity',v)}/>)}
      {form.range==='Custom range'&&<>{field('From',<Input type="date" aria-label="From" value={form.startDate} onChange={e=>change('startDate',e.target.value)}/>)}{field('To',<Input type="date" aria-label="To" value={form.endDate} onChange={e=>change('endDate',e.target.value)}/>)}</>}
    </div><p className="ad-info-banner ui-supporting-text">Historical branch and actor information may be incomplete. Branch filters match only recorded branch IDs; directory labels can change.</p>
    {error&&<p className="ad-error" role="alert">{error}</p>}
  </Modal>;
}
function Detail({row,category,close,canExport}:{row:Row;category:Category;close:()=>void;canExport:boolean}){
  const toast=useToast(),[detail,setDetail]=useState<EventDetail|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{const controller=new AbortController();auditApi.detail(category,row.id,controller.signal).then(setDetail).catch(e=>{if(!isAbort(e))setError(err(e));});return()=>controller.abort();},[row.id,category]);
  const r=detail?.event;
  const fields=r?isDiagnostic(r)?[['Event ID',r.id],['Timestamp',displayTime(r.timestamp)],['Service',r.service],['Operation',r.operation],['Error code',r.errorCode],['HTTP status',String(r.statusCode)],['Duration',r.durationMs+' ms'],['Request ID',r.requestId]]:
    [['Event ID',r.id],['Timestamp',displayTime(r.timestamp)],['Actor',r.actor],['Actor ID',text(r.actorId)],['Module',r.module],['Action',r.action],['Entity',r.entity],['Entity ID',text(r.entityId)],['Target user',text(r.target)],['Recorded branch (current directory label)',text(r.branch)],['Request ID','Not recorded'],['IP address','Not recorded']]:[];
  const changes=Array.from(new Set([...Object.keys(detail?.before??{}),...Object.keys(detail?.after??{})]));
  const snapshot=(name:string,values:Snapshot|undefined)=><div className="ad-change-card"><div className={'ad-change-head '+(name==='Previous values'?'previous':'next')}>{name}</div>{changes.map(k=><div key={k}><p className="ui-supporting-text">{k}</p><strong>{text(values?.[k])}</strong></div>)}</div>;
  async function download(){setBusy(true);try{await exportAudit({category,id:row.id});toast.success('Event exported');}catch(e){toast.error(err(e));}finally{setBusy(false);}}
  return <Modal drawer title={isDiagnostic(row)?row.errorCode:readable(row.action)} subtitle="Recorded event details" close={close}
    footer={<><Button onClick={close}>Close</Button><span className="ad-footer-spacer"/>{canExport&&<Button variant="primary" icon={<ArrowDownToLine size={15}/>} onClick={download} disabled={busy||!detail}>Export event</Button>}</>}>
    {error?<p role="alert" className="ad-error">{error}</p>:!r?<p role="status">Loading event…</p>:<>
      <div className="ad-detail-tags"><Pill value={r.severity} severity/>{!isDiagnostic(r)&&<Pill value={r.result}/>}<span>Read-only event record</span></div>
      <div className="ad-summary-grid">{fields.map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>
      {!isDiagnostic(r)?<><section className="ad-detail-section"><h3>Changed fields · Before / After</h3>
        {changes.length?<div className="ad-change-grid">{snapshot('Previous values',detail?.before)}{snapshot('New values',detail?.after)}</div>:<p className="ad-muted-copy ui-supporting-text">No displayable before/after values were recorded for this event.</p>}</section>
        {!!Object.keys(detail?.context??{}).length&&<section className="ad-detail-section"><h3>Recorded context</h3><div className="ad-summary-grid">{Object.entries(detail?.context??{}).map(([k,v])=><div key={k}><small>{k}</small><strong>{text(v)}</strong></div>)}</div></section>}
        <section className="ad-detail-section"><h3>Security & integrity</h3><p className="ad-muted-copy ui-supporting-text">Raw payloads, credentials, private notes and financial amounts are excluded. Legacy actor names may use the current directory label; recorded branch IDs are shown with current directory labels where available. Missing historical fields are not reconstructed from current assignments.</p></section></>:
        <section className="ad-detail-section"><h3>Diagnostic summary</h3><p className="ad-muted-copy ui-supporting-text">{r.statusCode>=500?'An API request returned a server error.':'A completed API request exceeded the monitoring threshold of 2 seconds.'} This is an observed request, not a tracked incident or a recovery confirmation. No request payload or stack trace is stored here.</p></section>}
    </>}
  </Modal>;
}
function Uptime({seconds}:{seconds:number}){const d=Math.floor(seconds/86400),h=Math.floor(seconds%86400/3600),m=Math.floor(seconds%3600/60);return <>{d}d {h}h {m}m</>;}
function HealthPanel({health}:{health:Health}){
  return <><div className="ad-health-grid">
    <div className="ad-health-card"><span>API service</span><Pill value={health.api?'Success':'Failed'}/><small>Current authenticated check</small></div>
    <div className="ad-health-card"><span>PostgreSQL</span><Pill value={health.database?'Success':'Failed'}/><small>{health.latencyMs===null?'Connection check failed':health.latencyMs+' ms · SELECT 1 round trip'}</small></div>
    <div className="ad-health-card"><span>API process uptime</span><strong><Uptime seconds={health.uptimeSeconds}/></strong><small>Since this process started</small></div>
    <div className="ad-health-card"><span>File storage</span><strong>Not independently monitored</strong><small>{health.storage}</small></div>
  </div><div className="ad-section-heading"><div><h2>Operational monitoring</h2><p className="ui-supporting-text">Actual observations, not historical availability estimates.</p></div></div>
    <div className="ad-monitoring-list"><div className="ad-monitoring-row"><span className="ad-monitor-icon"><Box size={18}/></span><div><strong>Last check</strong><small>{displayTime(health.checkedAt)}</small></div></div>
    <div className="ad-monitoring-row"><span className="ad-monitor-icon"><Box size={18}/></span><div><strong>Request diagnostics</strong><small>HTTP 5xx and successful requests taking at least 2 seconds. Automatic notifications are not configured.</small></div></div></div>
    <div className="ad-table-footer">A database outage may prevent authentication and diagnostic persistence. No availability percentage is calculated.</div></>;
}
function bytes(v:number){return v>=1048576?(v/1048576).toFixed(2)+' MiB':(v/1024).toFixed(1)+' KiB';}
function RetentionPanel({data}:{data:Retention}){
  return <><div className="ad-section-heading"><div><h2>Retention & log governance</h2><p className="ui-supporting-text">Read-only counts and current database storage estimates.</p></div></div>
    <div className="ad-retention-grid">{data.records.map(r=><div className="ad-retention-card" key={r.category}><span>{labels[r.category]}</span><strong>{r.count.toLocaleString()}</strong><small>Oldest: {displayTime(r.oldest)}</small><small>Newest: {displayTime(r.newest)}</small></div>)}
      <div className="ad-retention-card"><span>Database storage</span><strong>{bytes(data.auditBytes+data.diagnosticBytes)}</strong><small>Audit: {bytes(data.auditBytes)} · Diagnostics: {bytes(data.diagnosticBytes)} (includes table indexes)</small></div></div>
    <div className="ad-retention-note ui-supporting-text">Automatic deletion is disabled. No retention or archival policy has been configured. Existing audit records cannot be edited or deleted from this module.</div></>;
}
export default function AuditPage({notificationTarget}:{notificationTarget?:NotificationTarget}={}) {
  const {user}=useAuth(),toast=useToast();
  const p=user.role.permissions,system=user.role.key==='SYSTEM_ADMIN'&&p.includes('security.view');
  const security=(user.role.key==='SYSTEM_ADMIN'||user.role.key==='AUDITOR')&&p.includes('security.view');
  const tabs:Tab[]=[...(p.includes('audit.view')?['Business Audit' as const]:[]),...(security?['Security Audit' as const]:[]),...(system?['Diagnostics','System Health','Retention'] as const:[])];
  const [selected,setSelected]=useState<Tab>(tabs[0]??'Business Audit'),tab=tabs.includes(selected)?selected:tabs[0]??'Business Audit';
  const [filters,setFilters]=useState<Filters>({...initial}),[page,setPage]=useState(1),[refresh,setRefresh]=useState(0),[anchor,setAnchor]=useState(Date.now);
  const [rows,setRows]=useState<Row[]>([]),[total,setTotal]=useState(0),[options,setOptions]=useState<Options>(emptyOptions);
  const [summary,setSummary]=useState<Summary|null>(null),[health,setHealth]=useState<Health|null>(null),[retention,setRetention]=useState<Retention|null>(null);
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[summaryError,setSummaryError]=useState(''),[optionsError,setOptionsError]=useState('');
  const [advanced,setAdvanced]=useState(false),[detail,setDetail]=useState<Row|null>(null),[exporting,setExporting]=useState(false);
  useNotificationTarget(notificationTarget,true,async(target,signal)=>{const kind:Category=target.entityType==='diagnostic'?'diagnostics':'security';const result=await auditApi.detail(kind,target.entityId,signal);if(!signal.aborted){setSelected(kind==='diagnostics'?'Diagnostics':'Security Audit');setDetail(result.event);}});
  const category=categoryOf(tab),canExport=p.includes('audit.export');
  const query=useMemo(()=>category?queryFor(category,filters,anchor):null,[category,filters,anchor]);
  const change=(key:keyof Filters,v:string)=>{setFilters(f=>({...f,[key]:v}));setPage(1);};
  const reset=()=>{setFilters({...initial});setPage(1);setAnchor(Date.now());};
  useEffect(()=>{const c=new AbortController();setSummaryError('');setSummary(null);auditApi.summary(c.signal).then(setSummary).catch(e=>{if(!isAbort(e))setSummaryError(err(e));});return()=>c.abort();},[refresh]);
  useEffect(()=>{
    setOptions(emptyOptions);setOptionsError('');
    if(!category||category==='diagnostics')return;
    const c=new AbortController();auditApi.options(category,c.signal).then(setOptions).catch(e=>{if(!isAbort(e))setOptionsError(err(e));});return()=>c.abort();
  },[category,refresh]);
  useEffect(()=>{
    const c=new AbortController();setLoading(true);setError('');setRows([]);setTotal(0);setHealth(null);setRetention(null);
    if(category&&!query){setLoading(false);return()=>c.abort();}
    const timer=window.setTimeout(()=>{
      const run=async()=>{try{
        if(category&&query){const data=await auditApi.events({...query,page},c.signal);if(!c.signal.aborted){setRows(data.rows);setTotal(data.total);}}
        else if(tab==='System Health'){const data=await auditApi.health(c.signal);if(!c.signal.aborted)setHealth(data);}
        else if(tab==='Retention'){const data=await auditApi.retention(c.signal);if(!c.signal.aborted)setRetention(data);}
      }catch(e){if(!c.signal.aborted)setError(err(e));}finally{if(!c.signal.aborted)setLoading(false);}};
      void run();
    },category?180:0);
    return()=>{window.clearTimeout(timer);c.abort();};
  },[category,query,page,tab,refresh]);
  function changeTab(v:string){setSelected(v as Tab);reset();setDetail(null);setAdvanced(false);}
  function reload(){setAnchor(Date.now());setPage(1);setRefresh(n=>n+1);}
  async function download(){if(!query)return;setExporting(true);try{await exportAudit(query);toast.success('Audit export downloaded');}catch(e){toast.error(err(e));}finally{setExporting(false);}}
  const visibleEvents=summary?[summary.business,summary.security].filter((v):v is number=>v!==null).reduce((a,b)=>a+b,0):null;
  const metric=(name:string,value:number|string|null,hint:string)=><Card className="ad-kpi"><span>{name}</span><strong>{value===null?'—':typeof value==='number'?value.toLocaleString():value}</strong><small>{hint}</small></Card>;
  if(!tabs.length)return <Card className="ad-empty">Audit access is not available for this account.</Card>;
  return <div className="ad-page">
    <PageHeader eyebrow="SYSTEM / TRACEABILITY & HEALTH" title="Audit & Diagnostics" badgeLabel="Live records" description="Trace recorded business and security changes, investigate errors and check system health."
      actions={<>{category&&canExport&&<Button icon={<ArrowDownToLine size={16}/>} disabled={exporting||loading||!query||!total||total>1000} onClick={download}>Export logs</Button>}<Button variant="primary" icon={<RefreshCw size={15}/>} onClick={reload}>Refresh</Button></>}/>
    <div className="ad-kpis">
      {metric('Audit events · past 24h',visibleEvents,'Categories you may access')}
      {security&&metric('Failed security events · 24h',summary?.failed??null,'Recorded failed events')}
      {system&&metric('Critical errors · past 24h',summary?.critical??null,'Recorded HTTP 5xx')}
      {system&&metric('API process uptime',health?Math.floor(health.uptimeSeconds/60)+' min':null,health?'Current process, not availability':'Open System Health to check')}
    </div>{summaryError&&<p className="ad-error" role="alert">{summaryError}</p>}
    <Card className="ad-catalog"><SectionTabs tabs={tabs} selected={tab} onChange={changeTab}/>
      {category&&<>
        <div className="ad-toolbar"><SearchInput className="ad-search" aria-label="Search event metadata" placeholder={category==='diagnostics'?'Search request ID or operation':'Search actor, entity or event ID'} value={filters.search} onChange={e=>change('search',e.target.value)} maxLength={200}/>
          <Select className="ad-range" label="Date range" value={filters.range} options={ranges} onChange={v=>change('range',v)}/>
          {category!=='diagnostics'&&<><FilterSelect label="Module" all="All modules" options={options.modules} value={filters.module} onChange={v=>change('module',v)}/><FilterSelect label="Result" all="All results" options={['Success','Failed']} value={filters.result} onChange={v=>change('result',v)}/></>}
          <FilterSelect label="Severity" all="All severities" options={category==='diagnostics'?['Warning','Critical']:['Info','Warning']} value={filters.severity} onChange={v=>change('severity',v)}/>
          <span className="ad-toolbar-spacer"/><Button icon={<Filter size={15}/>} onClick={()=>setAdvanced(true)}>More filters</Button>
        </div>
        {filters.range==='Custom range'&&<div className="ad-custom-range"><label>From <Input aria-label="From" type="date" value={filters.startDate} onChange={e=>change('startDate',e.target.value)}/></label><label>To <Input aria-label="To" type="date" value={filters.endDate} onChange={e=>change('endDate',e.target.value)}/></label></div>}
        {optionsError&&<div className="ad-table-footer" role="alert">Filter options: {optionsError}</div>}
        {loading?<div className="ad-empty" role="status">Loading recorded events…</div>:error?<div className="ad-empty" role="alert"><strong>{error}</strong><Button onClick={reload}>Retry</Button></div>:!query?<div className="ad-empty">Choose a valid start and end date.</div>:rows.length?<LogTable rows={rows} category={category} onOpen={setDetail}/>:<div className="ad-empty"><strong>No recorded events match your filters</strong><Button onClick={reset}>Clear filters</Button></div>}
        {!loading&&!error&&query&&<div className="ad-table-footer ad-live-pagination"><span>{total?((page-1)*pageSize+1)+'–'+Math.min(page*pageSize,total)+' of '+total.toLocaleString(): '0 events'} · {total>1000?'Narrow filters to export at most 1,000 events':'Read-only event history'}</span><div><Button disabled={page<=1} onClick={()=>setPage(n=>n-1)}>Previous</Button><span>Page {page}</span><Button disabled={page*pageSize>=total} onClick={()=>setPage(n=>n+1)}>Next</Button></div></div>}
      </>}
      {!category&&(loading?<div className="ad-empty" role="status">Loading live information…</div>:error?<div className="ad-empty" role="alert"><strong>{error}</strong><Button onClick={reload}>Retry</Button></div>:tab==='System Health'&&health?<HealthPanel health={health}/>:tab==='Retention'&&retention?<RetentionPanel data={retention}/>:null)}
    </Card>
    <div className="ad-preview-caption">Real recorded data · historic fields may be unavailable · no audit edits or deletions.</div>
    {advanced&&category&&<Advanced filters={filters} options={options} category={category} close={()=>setAdvanced(false)} apply={f=>{setFilters(f);setPage(1);setAdvanced(false);}}/>}
    {detail&&category&&<Detail key={detail.id} row={detail} category={category} canExport={canExport} close={()=>setDetail(null)}/>}
  </div>;
}
