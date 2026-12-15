import {useNotificationTarget,type NotificationTarget} from '../components/notification-target';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { ArrowDownToLine, ArrowLeftRight, CalendarClock, CreditCard, KeyRound, Plus, RefreshCw, UsersRound } from 'lucide-react';
import { Button, Card, PageHeader, SearchInput, SectionTabs, Select } from '../components/ui';
import { currencyText, forecast, licenseApi, licenseTabs, type LicenseData, type LicenseRecord, type LicenseTab, type LicenseStatus } from './licenses-data';
import { AddLicenseDialog, LicenseDialog } from './LicensesDialogs';
import { useToast } from '../components/toast';
import './licenses.css';

const statusOptions = ['All statuses', 'Active', 'Renewal soon', 'Expired', 'Scheduled'];
const typeOptions = ['All types', 'Individual', 'Multi-user', 'Device-bound'];

function Status({ status }: { status: LicenseStatus }) {
  return <span className={'lic-status lic-status-' + status.toLowerCase().replace(' ', '-')}><i/>{status}</span>;
}

function LicenseIdentity({ license }: { license: LicenseRecord }) {
  return <div className="lic-identity"><span className="lic-product-mark" aria-hidden="true">{license.name.charAt(0)}</span>
    <div><strong>{license.name}</strong><small>{license.code} · {license.edition || license.vendor}</small></div>
  </div>;
}

function Usage({ assigned, total }: { assigned: number; total: number }) {
  return <div className="lic-seat-meter"><strong>{assigned} / {total}</strong>
    <div className="lic-meter" role="progressbar" aria-label="Assigned seats" aria-valuenow={assigned} aria-valuemin={0} aria-valuemax={total}><span style={{ width: (total ? assigned / total * 100 : 0) + '%' }}/></div>
    <small>{total - assigned} unallocated</small>
  </div>;
}

export default function LicensesPage({notificationTarget}:{notificationTarget?:NotificationTarget}={}) {
  const [tab, setTab] = useState<LicenseTab>('All licenses');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('All statuses');
  const [type, setType] = useState('All types');
  const [activeId,setActiveId] = useState<string|null>(null);
  const [activeView, setActiveView] = useState<'details' | 'renewal' | 'seats'>('details');
  const [adding, setAdding] = useState(false);
  const toast=useToast();
  const [data,setData]=useState<LicenseData|null>(null);
  const [loading,setLoading]=useState(true);const [error,setError]=useState('');const [exporting,setExporting]=useState(false);
  const licenses=data?.licenses??[];const active=licenses.find(l=>l.id===activeId);
  useEffect(()=>{let live=true;licenseApi.list().then(d=>{if(live)setData(d);}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[]);
  useNotificationTarget(notificationTarget,!loading,target=>{const item=data?.licenses.find(l=>l.id===target.entityId);if(!item)throw Error('License is no longer available.');setActiveId(item.id);setActiveView('details');});
  async function refresh(){setLoading(true);setError('');try{setData(await licenseApi.list());}catch(e){setData(null);setActiveId(null);setAdding(false);setError(e instanceof Error?e.message:'License data unavailable');}finally{setLoading(false);}}
  const upcoming=licenses.filter(l=>l.renewal).sort((a,b)=>a.renewal!.localeCompare(b.renewal!));
  const valid=licenses.filter(l=>l.status!=='Expired'&&l.status!=='Scheduled'&&l.activeScope);
  const assigned=licenses.reduce((s,l)=>s+l.assigned,0),capacity=licenses.reduce((s,l)=>s+l.total,0);

  const filtered = useMemo(() => licenses.filter(item => {
    const query = search.trim().toLowerCase();
    return (!query || [item.code, item.name, item.vendor, item.owner, item.edition,item.branch,item.department??''].some(value => value.toLowerCase().includes(query)))
      && (status === 'All statuses' || item.status === status)
      && (type === 'All types' || item.model === type);
  }), [licenses, search, status, type]);

  function clear() { setSearch(''); setStatus('All statuses'); setType('All types'); }
  function open(license: LicenseRecord, view: 'details' | 'renewal' | 'seats' = 'details') {
    setActiveId(license.id); setActiveView(view);
  }
  function keyOpen(event: KeyboardEvent<HTMLTableRowElement>, license: LicenseRecord) {
    if (event.target===event.currentTarget&&(event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(license); }
  }
  async function download(){setExporting(true);try{const ids=(tab==='All licenses'?filtered:tab==='Renewals'?upcoming:licenses).map(l=>l.id);if(!ids.length)throw Error('No records to export');await licenseApi.export(ids);toast.success('Export downloaded');}catch(e){toast.error(e instanceof Error?e.message:'Export failed');}finally{setExporting(false);}}

  return <div className="lic-page">
    <PageHeader eyebrow="MANAGEMENT / SOFTWARE & SERVICES" title="Licenses & Subscriptions" badgeLabel="Digital resources"
      description="Control license ownership, seat allocation, recurring costs and upcoming renewals."
      actions={<><Button aria-label="Refresh licenses" title="Refresh licenses" icon={<RefreshCw size={16}/>} onClick={refresh} disabled={loading}/>{data?.canExport&&<Button icon={<ArrowDownToLine size={16}/>} disabled={loading||exporting} onClick={download}>Export</Button>}
        <Button variant="primary" icon={<Plus size={16}/>} disabled={!data||loading} onClick={() => setAdding(true)}>Add license</Button></>}/>
    {error&&<p role="alert">{error}</p>}{loading&&<p role="status">Loading licenses…</p>}
    <div className="lic-stats">
      <Card className="lic-stat"><div className="lic-stat-label"><span>Active licenses</span><span className="lic-stat-icon blue"><KeyRound size={19}/></span></div><strong>{valid.length}</strong><small>Across vendors and branches</small></Card>
      <Card className="lic-stat"><div className="lic-stat-label"><span>Renewals in 30 days</span><span className="lic-stat-icon amber"><CalendarClock size={19}/></span></div><strong>{licenses.filter(l=>l.status==='Renewal soon').length}</strong><small>Based on renewal dates</small></Card>
      <Card className="lic-stat"><div className="lic-stat-label"><span>Assigned seats</span><span className="lic-stat-icon green"><UsersRound size={19}/></span></div><strong>{assigned}<span> / {capacity}</span></strong><small>{capacity-assigned} unallocated seats</small></Card>
      <Card className="lic-stat"><div className="lic-stat-label"><span>Annual run rate</span><span className="lic-stat-icon purple"><CreditCard size={19}/></span></div><strong>{forecast(valid)}</strong><small>Original currencies · fixed cycles</small></Card>
    </div>

    <Card className="lic-content">
      <SectionTabs tabs={licenseTabs} selected={tab} onChange={value => setTab(value as LicenseTab)}/>
      {tab === 'All licenses' && <>
        <div className="lic-toolbar"><SearchInput className="lic-search" aria-label="Search licenses" placeholder="Search license, vendor or owner..." value={search} onChange={e => setSearch(e.target.value)}/>
          <Select className="lic-filter" label="Filter licenses by status" options={statusOptions} value={status} onChange={setStatus}/>
          <Select className="lic-filter" label="Filter licenses by type" options={typeOptions} value={type} onChange={setType}/>
          <span className="lic-toolbar-spacer"/><Button onClick={clear}>Clear filters</Button>
        </div>
        <div className="lic-table-scroll"><table className="lic-table lic-main-table">
          <thead><tr><th>PRODUCT / LICENSE</th><th>TYPE</th><th>SEATS</th><th>BILLING</th><th>RENEWAL</th><th>OWNER</th><th>STATUS</th><th aria-label="Actions"/></tr></thead>
          <tbody>{filtered.map(item => <tr key={item.id} tabIndex={0} role="button" aria-label={'Open ' + item.name} onKeyDown={e => keyOpen(e, item)} onClick={() => open(item)}>
            <td><LicenseIdentity license={item}/></td><td className="lic-muted">{item.model}</td><td><Usage assigned={item.assigned} total={item.total}/></td>
            <td><strong>{currencyText(item.amount, item.currency)}</strong><small>{item.billing}</small></td>
            <td><strong>{item.renewal || '—'}</strong><small>{item.autoRenew ? 'Auto-renew on' : 'Manual renewal'}</small></td>
            <td className="lic-muted">{item.owner}<small>{item.branch}{item.department?' / '+item.department:''}</small></td><td><Status status={item.status}/></td>
            <td><button className="lic-row-action" type="button" aria-label={'Manage seats for ' + item.name} title="Manage seats"
              onClick={e => { e.stopPropagation(); open(item, 'seats'); }}><ArrowLeftRight size={17}/></button></td>
          </tr>)}</tbody>
        </table></div>
        {!filtered.length && <div className="lic-empty">No matching licenses. Register a license or change the filters.</div>}
        <div className="lic-table-footer">{filtered.length} licenses · click any row for details</div>
      </>}

      {tab === 'Renewals' && <section className="lic-tab-panel">
        <div className="lic-panel-heading"><div><h2>Renewal calendar</h2><p className="ui-supporting-text">Review upcoming and expired licenses by renewal date.</p></div>
          </div>
        <div className="lic-renewal-list">{upcoming.map(license => {
          return <button className="lic-renewal-row" type="button" key={license.id} onClick={() => open(license)}>
            <LicenseIdentity license={license}/>
            <div className="lic-renewal-note">{license.owner} · {license.billing} · {currencyText(license.amount, license.currency)}<small>{license.autoRenew ? 'Automatic renewal enabled' : 'Manual renewal'}</small></div>
            <div className="lic-renewal-end"><Status status={license.status}/><strong>{license.renewal}</strong></div>
          </button>;
        })}{!upcoming.length&&<div className="lic-empty">No dated renewals.</div>}</div>
      </section>}

      {tab === 'Seat allocations' && <section>
        <div className="lic-panel-heading"><div><h2>Seat availability & assignments</h2><p className="ui-supporting-text">Individual users or devices are assigned without recipient confirmation.</p></div></div>
        <div className="lic-table-scroll"><table className="lic-table lic-allocation-table">
          <thead><tr><th>LICENSE</th><th>ALLOCATED</th><th>UNALLOCATED</th><th>ASSIGNMENT TYPE</th><th>OWNER</th><th aria-label="Actions"/></tr></thead>
          <tbody>{licenses.map(item => <tr key={item.id} tabIndex={0} role="button" onClick={() => open(item, 'seats')} onKeyDown={e => {if(e.key==='Enter'||e.key===' '){e.preventDefault();open(item,'seats');}}}>
            <td><LicenseIdentity license={item}/></td><td><strong>{item.assigned} / {item.total}</strong></td>
            <td className="lic-muted">{item.total - item.assigned}</td><td className="lic-muted">{item.model === 'Device-bound' ? 'Device' : item.model === 'Individual' ? 'Named user' : 'Named users'}</td>
            <td className="lic-muted">{item.owner}</td><td><ArrowLeftRight size={17} className="lic-quiet-icon"/></td>
          </tr>)}</tbody>
        </table></div><div className="lic-table-footer lic-footer-split"><span>Seat counts are calculated from assignments</span><span>Open a license to manage seats</span></div>
      </section>}

      {tab === 'Expenses' && <section>
        <div className="lic-panel-heading"><div><h2>License costs & recurring commitments</h2><p className="ui-supporting-text">Original currencies. These amounts are contracted costs, not verified payment transactions.</p></div></div>
        <div className="lic-table-scroll"><table className="lic-table lic-expense-table"><thead><tr><th>LICENSE</th><th>BILLING PERIOD</th><th>COST PER CYCLE</th><th>RENEWAL</th><th>STATUS</th></tr></thead><tbody>{licenses.map(item=><tr key={item.id}><td><LicenseIdentity license={item}/></td><td>{item.billing}</td><td>{currencyText(item.amount,item.currency)}</td><td>{item.renewal||'—'}</td><td><Status status={item.status}/></td></tr>)}</tbody></table></div>
        {!licenses.length&&<div className="lic-empty">No license costs recorded.</div>}
        <div className="lic-table-footer">Annual run rate: {forecast(valid)} · Custom and one-time cycles excluded</div>
      </section>}
    </Card>
    {active&&data&&<LicenseDialog key={active.id} data={data} license={active} initialView={activeView} close={()=>setActiveId(null)} changed={refresh}/>}
    {adding&&data&&<AddLicenseDialog data={data} close={()=>setAdding(false)} changed={refresh}/>}

  </div>;
}
