import { useEffect, useState } from 'react';
import { Box, Check, Clock3, Plus, RefreshCw, UsersRound, Activity } from 'lucide-react';
import { Button, Card, Select } from '../components/ui';
import { useToast } from '../components/toast';
import { useAuth } from '../auth/AuthGate';
import NewResourceDialog from './NewResourceDialog';
import { resourceApi, type ResourceStatus } from './resource-api';
import './overview.css';

const ranges=['Last 3 months','Last 6 months','Last 12 months'] as const;
const statuses:Record<string,ResourceStatus|undefined>={'All statuses':undefined,Assigned:'ASSIGNED',Available:'AVAILABLE','In Maintenance':'IN_MAINTENANCE','In Transfer':'IN_TRANSFER',Retired:'RETIRED'};
const statusLabels:Record<ResourceStatus,string>={ASSIGNED:'Assigned',AVAILABLE:'Available',IN_MAINTENANCE:'In Maintenance',IN_TRANSFER:'In Transfer',RETIRED:'Retired'};
type Point={month:string;value:number};
type Overview={
  counts:{total:number;assigned:number;available:number}|null;
  trend:Point[]|null;
  pending:{assignments:number|null;approvals:number|null;transfers:number|null;maintenance:number|null};
  activity:{id:string;createdAt:string;action:string;module:string}[]|null;
  assets:{id:string;assetCode:string;name:string;category:string;status:ResourceStatus;branch:string;department:string|null;assigned:string|null;updatedAt:string}[]|null;
  asOf:string;
};
type Catalog=Awaited<ReturnType<typeof resourceApi.catalog>>;
const num=(n:number|null|undefined)=>n==null?'—':n.toLocaleString();
const dateTime=(s:string)=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tbilisi'}).format(new Date(s));
const monthLabel=(s:string)=>new Intl.DateTimeFormat('en-US',{month:'short',year:'2-digit',timeZone:'UTC'}).format(new Date(s+'-01T00:00:00Z'));
function AssetChart({data}:{data:Point[]}) {
  const max=Math.max(1,...data.map(x=>x.value));
  const points=data.map((x,i)=>({x:20+i/Math.max(data.length-1,1)*860,y:200-x.value/max*170}));
  const line=points.map((p,i)=>(i?'L ':'M ')+p.x+' '+p.y).join(' ');
  return <div className="ov-chart">
    <div className="ov-chart-key"><span className="ov-legend-dot"/>Registered assets <span>{num(data.reduce((n,p)=>n+p.value,0))} in selected period</span></div>
    <svg className="ov-chart-svg" viewBox="0 0 900 225" preserveAspectRatio="none" role="img" aria-label={'Monthly registrations: '+data.map(p=>monthLabel(p.month)+': '+p.value).join(', ')}>
      <defs><linearGradient id="ovFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#4a7cff" stopOpacity=".23"/><stop offset="100%" stopColor="#4a7cff" stopOpacity=".015"/></linearGradient></defs>
      {[30,72.5,115,157.5,200].map(y=><line key={y} x1="20" x2="880" y1={y} y2={y} className="ov-chart-gridline"/>)}
      {points.length>0&&<><path d={line+' L 880 200 L 20 200 Z'} fill="url(#ovFill)"/><path d={line} className="ov-chart-line"/>{points.map((p,i)=><circle key={data[i].month} cx={p.x} cy={p.y} r="4" className="ov-chart-point"><title>{monthLabel(data[i].month)}: {data[i].value}</title></circle>)}</>}
    </svg>
    <div className="ov-month-labels">{data.map(item=><span key={item.month}>{monthLabel(item.month)}</span>)}</div>
    <p className="ov-sample-note ui-supporting-text">Monthly registrations still in the register, including retired assets. Deleted entries are excluded. Current month is partial; dates use UTC.</p>
  </div>;
}

export default function OverviewPage({navigate,firstName}:{navigate:(id:string)=>void;firstName:string}) {
  const {user}=useAuth();
  const toast=useToast();
  const [range,setRange]=useState<string>('Last 6 months');
  const [filter,setFilter]=useState('All statuses');
  const [data,setData]=useState<Overview|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [catalog,setCatalog]=useState<Catalog|null>(null);
  const [opening,setOpening]=useState(false);
  const canCreate=user.role.permissions.includes('assets.create')&&user.role.permissions.includes('assets.view');
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');setData(null);
    const query=statuses[filter]?'?status='+encodeURIComponent(statuses[filter]!):'';
    void (async()=>{
      try{
        const response=await fetch('/api/v1/overview'+query,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
        if(!response.ok)throw Error('Unable to load Overview. Please retry.');
        const body=await response.json() as Overview;
        if(!controller.signal.aborted)setData(body);
      }catch(err){
        if(!controller.signal.aborted){const message=err instanceof Error?err.message:'Unable to load Overview.';setError(message);toast.error(message);}
      }finally{if(!controller.signal.aborted)setLoading(false);}
    })();
    return ()=>controller.abort();
  },[filter,revision,toast,user.id]);
  async function addResource(){
    if(opening)return;
    setOpening(true);
    try{setCatalog(await resourceApi.catalog());}catch(err){toast.error(err instanceof Error?err.message:'Unable to load resource catalog.');}
    finally{setOpening(false);}
  }
  const now=new Date();
  const dateLabel=new Intl.DateTimeFormat('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric',timeZone:'Asia/Tbilisi'}).format(now).toUpperCase();
  const hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hour12:false,timeZone:'Asia/Tbilisi'}).format(now));
  const greeting=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  const pending=data?Object.values(data.pending).filter((n):n is number=>n!==null):[];
  const pendingTotal=pending.length?pending.reduce((n,x)=>n+x,0):null;
  const pendingDetail=data?Object.entries(data.pending).filter(([,n])=>n!==null).map(([key,n])=>key+' '+n).join(' · '):'';
  const period=range===ranges[0]?3:range===ranges[1]?6:12;
  return <div className="ov-page">
    <div className="ov-welcome"><div><p className="ov-date">{dateLabel}</p><h1>{greeting}, {firstName} <span aria-hidden="true">👋</span></h1><p className="ov-subtitle">Here's what's happening with your company resources today.</p></div><div className="ov-header-actions"><Button icon={<RefreshCw size={15}/>} aria-label="Refresh Overview" title="Refresh Overview" disabled={loading} onClick={()=>setRevision(n=>n+1)}/>{canCreate&&<Button variant="primary" icon={<Plus size={16}/>} disabled={opening} onClick={()=>void addResource()}>Add Resource</Button>}</div></div>
    {loading&&<p className="ov-table-empty" role="status">Loading Overview…</p>}
    {error&&<p className="ov-table-empty" role="alert">{error}</p>}
    <div className="ov-kpi-grid">
      <Card className="ov-kpi"><div className="ov-kpi-top"><span>Total Assets</span><div className="ov-kpi-icon blue"><Box size={19}/></div></div><strong>{num(data?.counts?.total)}</strong><p>All registered resources</p></Card>
      <Card className="ov-kpi"><div className="ov-kpi-top"><span>Assigned Assets</span><div className="ov-kpi-icon mint"><UsersRound size={19}/></div></div><strong>{num(data?.counts?.assigned)}</strong><p>{data?.counts&&data.counts.total>0?Math.round(data.counts.assigned/data.counts.total*100)+'% of total assets':'Current assigned status'}</p></Card>
      <Card className="ov-kpi"><div className="ov-kpi-top"><span>Pending Actions</span><div className="ov-kpi-icon amber"><Clock3 size={19}/></div></div><strong>{num(pendingTotal)}</strong><p title={pendingDetail}>{pendingDetail||'Open operational items'}</p></Card>
      <Card className="ov-kpi"><div className="ov-kpi-top"><span>Available Assets</span><div className="ov-kpi-icon purple"><Check size={19}/></div></div><strong>{num(data?.counts?.available)}</strong><p>Current available status</p></Card>
    </div>
    <div className="ov-main-grid">
      <Card className="ov-feature-card"><div className="ov-card-head"><div><h2>Asset overview</h2><p>Monthly resource registrations across branches</p></div><Select label="Registration period" value={range} options={ranges} onChange={setRange}/></div>
        {data?.trend?<AssetChart data={data.trend.slice(-period)}/>:<p className="ov-table-empty">{data?'Resource data is not permitted.':'No data loaded.'}</p>}
      </Card>
      <Card className="ov-feature-card"><div className="ov-card-head"><div><h2>Recent activity</h2><p>Latest successful operational audit events</p></div>{data?.activity&&<button className="ov-text-action" onClick={()=>navigate('audit')}>View all →</button>}</div><div className="ov-activity">
        {data?.activity?.map(item=><div className="ov-activity-row" key={item.id}><span className="ov-activity-icon"><Activity size={16}/></span><div className="ov-activity-copy"><strong>{item.action.replaceAll('_',' ').toLowerCase().replace(/^./,x=>x.toUpperCase())}</strong><p>{item.module}</p></div><time dateTime={item.createdAt}>{dateTime(item.createdAt)}</time></div>)}
        {data&&(!data.activity||data.activity.length===0)&&<p className="ov-table-empty">{data.activity?'No activity recorded yet.':'Business audit access is required.'}</p>}
      </div></Card>
    </div>
    <Card className="ov-assets-card"><div className="ov-card-head ov-assets-head"><div><h2>Recently updated assets</h2><p>Latest 8 matching resources across branches</p></div><div className="ov-table-actions"><Select label="Asset status" value={filter} options={Object.keys(statuses)} onChange={setFilter}/>{user.role.permissions.includes('assets.view')&&<button className="ov-text-action" onClick={()=>navigate('resources')}>View all →</button>}</div></div>
      <div className="ov-table-scroll"><table className="ov-table"><thead><tr><th>ASSET</th><th>CATEGORY</th><th>LOCATION</th><th>ASSIGNED TO</th><th>STATUS</th></tr></thead><tbody>{data?.assets?.map(asset=><tr key={asset.id}><td><div className="ov-asset-name"><span className="ov-asset-icon"><Box size={18}/></span><div><strong>{asset.name}</strong><small>{asset.assetCode}</small></div></div></td><td>{asset.category}</td><td>{asset.branch}{asset.department?' / '+asset.department:''}</td><td>{asset.assigned??'—'}</td><td><span className={'ov-status '+asset.status.toLowerCase()}>{statusLabels[asset.status]}</span></td></tr>)}</tbody></table></div>
      {data&&(!data.assets||!data.assets.length)&&<p className="ov-table-empty">{data.assets?'No matching assets.':'Resource access is required.'}</p>}
    </Card>
    {data&&<p className="ov-sample-note ui-supporting-text">Updated {dateTime(data.asOf)} · Pending Actions counts open assignment items, approval requests, transfers and incidents from permitted modules.</p>}
    {catalog&&canCreate&&<NewResourceDialog branches={catalog.branches} categories={catalog.categories} departments={catalog.departments??[]} close={()=>setCatalog(null)} saved={code=>{setCatalog(null);toast.success(code+' registered.');setRevision(n=>n+1);}}/>}
  </div>;
}
