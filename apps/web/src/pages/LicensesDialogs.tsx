import { useEffect,useState,useRef,type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Badge,Button,Input,NumberInput,Select,CheckboxRow,Textarea } from '../components/ui';
import { lockBodyScroll } from '../components/body-scroll-lock';
import { useToast } from '../components/toast';
import { billingOptions,currencyText,inLocation,licenseApi,type Billing,type Currency,type LicenseData,type LicenseModel,type LicenseRecord,type Seat } from './licenses-data';
type Choice={id:string;label:string};
type View='details'|'renewal'|'seats';
function Picker({title,value,choices,change,placeholder='Select...'}:{title:string;value:string;choices:Choice[];change:(v:string)=>void;placeholder?:string}){
 const label=(c:Choice)=>choices.filter(x=>x.label===c.label).length>1||c.label===placeholder?c.label+' ['+c.id+']':c.label;
 const current=choices.find(c=>c.id===value);
 return <Select label={title} value={current?label(current):placeholder} options={[placeholder,...choices.map(label)]} onChange={v=>change(choices.find(c=>label(c)===v)?.id??'')}/>;
}
function Field({label,children}:{label:string;children:ReactNode}){return <div className="lic-field"><label>{label}</label>{children}</div>;}
function Header({title,subtitle,close,busy}:{title:string;subtitle:string;close:()=>void;busy:boolean}){return <header className="lic-dialog-head"><div><Badge tone="blue">LICENSES & SUBSCRIPTIONS</Badge><h2 id="lic-dialog-title">{title}</h2><p className="ui-supporting-text">{subtitle}</p></div><button type="button" className="lic-close" disabled={busy} aria-label="Close dialog" onClick={close}><X size={17}/></button></header>;}
function useEscape(close:()=>void,busy:boolean){useEffect(()=>{const unlock=lockBodyScroll();const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!busy&&!document.querySelector('.ui-select[aria-expanded="true"]')){e.stopImmediatePropagation();close();}};document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);unlock();};},[close,busy]);}
type Common={data:LicenseData;close:()=>void;changed:()=>Promise<void>};
export function AddLicenseDialog({data,close,changed,license}:Common&{license?:LicenseRecord}){
 const toast=useToast();const [busy,setBusy]=useState(false);const pending=useRef(false);const [error,setError]=useState('');
 const [capacityReason,setCapacityReason]=useState('');
 const [model,setModel]=useState<LicenseModel>(license?.model??'Individual');
 const [name,setName]=useState(license?.name??'');const [vendor,setVendor]=useState(license?.vendor??'');const [edition,setEdition]=useState(license?.edition??'');
 const [total,setTotal]=useState(String(license?.total??1));const [amount,setAmount]=useState(license?.amount??'');const [currency,setCurrency]=useState<Currency>(license?.currency??'GEL');const [billing,setBilling]=useState<Billing>(license?.billing??'Yearly');
 const [start,setStart]=useState(license?.start??new Date().toISOString().slice(0,10));const [renewal,setRenewal]=useState(license?.renewal??'');const [autoRenew,setAutoRenew]=useState(license?.autoRenew??false);
 const [branch,setBranch]=useState(license?.branchId??(data.branches.length===1?data.branches[0].id:''));const [department,setDepartment]=useState(license?.departmentId??'');const [owner,setOwner]=useState(license?.ownerId??'');
 useEscape(close,busy);
 const eligible=data.owners.filter(p=>p.global||(inLocation(p,branch,department||null)&&(p.departmentIds===null||!!department&&p.departmentIds.includes(department))));
 const deptChoices=data.departments.filter(d=>d.branchId===branch).map(d=>({id:d.id,label:d.name}));
 async function save(){if(pending.current)return;setError('');
 if(!name.trim()||!vendor.trim()||!branch||!eligible.some(p=>p.id===owner)||data.departmentLead&&!department){setError('Enter product, vendor, location and an eligible owner.');return;}
 if(!Number.isInteger(Number(total))||Number(total)<1||Number(total)>100000||model==='Individual'&&Number(total)!==1){setError('Enter a valid seat capacity.');return;}
 if(license&&Number(total)!==license.total&&!capacityReason.trim()){setError('Document the reason for changing capacity.');return;}
 if(!/^\d{1,12}(\.\d{1,2})?$/.test(amount)){setError('Enter a nonnegative cost with at most two decimal places.');return;}
 if(!start||billing!=='One-time'&&!renewal||renewal&&renewal<start){setError('Choose a valid start and renewal date.');return;}
 const fields={name:name.trim(),vendor:vendor.trim(),edition:edition.trim(),total:Number(total),amount,currency,billing,renewal:renewal||null,autoRenew:billing!=='One-time'&&autoRenew,ownerId:owner};
 pending.current=true;setBusy(true);
 try{if(license)await licenseApi.settings(license.id,{...fields,capacityReason:capacityReason.trim(),expectedUpdated:license.updated});else await licenseApi.create({...fields,model,start,branchId:branch,departmentId:department||null});toast.success(license?'License updated':'License registered');close();await changed();}catch(e){toast.error(e instanceof Error?e.message:'Save failed');}finally{pending.current=false;setBusy(false);}}
 return <div className="lic-overlay lic-create-overlay"><section className="lic-dialog lic-create-dialog" role="dialog" aria-modal="true" aria-labelledby="lic-dialog-title">
 <Header title={license?'Edit license & renewal':'Add license or subscription'} subtitle={license?license.code:'Register ownership, billing, seats and renewal details.'} close={close} busy={busy}/>
 <div className="lic-dialog-body">
 {!license&&<section className="lic-block lic-first-block"><h3>License model</h3><div className="lic-model-options">{(['Individual','Multi-user','Device-bound'] as const).map(m=><button type="button" className={'lic-model-option '+(model===m?'selected':'')} key={m} aria-pressed={model===m} onClick={()=>{setModel(m);if(m==='Individual')setTotal('1');}}><strong>{m}</strong><small>{m==='Individual'?'One named employee':m==='Multi-user'?'Named employee seats':'Physical resource seats'}</small></button>)}</div></section>}
 <section className="lic-block"><h3>Product information</h3><div className="lic-form-grid">
 <Field label="Product / service name *"><Input aria-label="Product / service name" value={name} maxLength={160} onChange={e=>setName(e.target.value)}/></Field>
 <Field label="Vendor *"><Input aria-label="Vendor" value={vendor} maxLength={160} onChange={e=>setVendor(e.target.value)}/></Field>
 <Field label="Edition"><Input aria-label="Edition" value={edition} maxLength={160} onChange={e=>setEdition(e.target.value)}/></Field>
 <Field label="Total seats *"><NumberInput aria-label="Total seats" value={total} min={1} max={100000} step={1} disabled={model==='Individual'} onChange={e=>setTotal(e.target.value)}/></Field>
 {license&&Number(total)!==license.total&&<Field label="Capacity change reason *"><Textarea value={capacityReason} maxLength={1000} onChange={e=>setCapacityReason(e.target.value)}/></Field>}
 {!license&&<><Field label="Branch *"><Picker title="Branch" value={branch} choices={data.branches.map(b=>({id:b.id,label:b.name+' · '+b.code}))} change={v=>{setBranch(v);setDepartment('');setOwner('');}}/></Field>
 <Field label="Department"><Picker title="Department" value={department} choices={deptChoices} change={v=>{setDepartment(v);setOwner('');}} placeholder={data.departmentLead?'Select department...':'Whole branch'}/></Field></>}
 <Field label="License owner *"><Picker title="License owner" value={owner} choices={eligible.map(p=>({id:p.id,label:p.fullName}))} change={setOwner}/></Field>
 <Field label="Billing cycle"><Select label="Billing cycle" options={billingOptions} value={billing} onChange={v=>{setBilling(v as Billing);if(v==='One-time')setAutoRenew(false);}}/></Field>
 <Field label="Cost per cycle *"><NumberInput aria-label="Cost per cycle" min={0} step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></Field>
 <Field label="Currency"><Select label="Currency" options={['GEL','USD','EUR']} value={currency} onChange={v=>setCurrency(v as Currency)}/></Field>
 {!license&&<Field label="Start date *"><Input aria-label="Start date" type="date" value={start} onChange={e=>setStart(e.target.value)}/></Field>}
 <Field label={billing==='One-time'?'Expiry date (optional)':'Renewal / expiry date *'}><Input type="date" aria-label="Renewal or expiry date" value={renewal} onChange={e=>setRenewal(e.target.value)}/></Field>
 {billing!=='One-time'&&<Field label="Renewal"><CheckboxRow className="ui-checkbox-row-control" checked={autoRenew} onChange={e=>setAutoRenew(e.target.checked)}>Auto-renewal enabled</CheckboxRow></Field>}
 </div></section>
 <p className="lic-info-banner ui-supporting-text">Seats are allocated after registration. Auto-renewal records the vendor policy; GSpace does not make payments or renew subscriptions automatically.</p>
 {error&&<p role="alert" className="lic-form-error">{error}</p>}
 </div><footer className="lic-dialog-footer"><Button disabled={busy} onClick={close}>Cancel</Button><span className="lic-footer-space"/><Button variant="primary" disabled={busy} onClick={save}>{busy?'Saving…':license?'Save changes':'Add license'}</Button></footer></section></div>;
}
export function LicenseDialog({data,license,initialView,close,changed}:Common&{license:LicenseRecord;initialView:View}){
 const [confirmed,setConfirmed]=useState(false);const [purpose,setPurpose]=useState('');const [reference,setReference]=useState('');const [releaseConfirmed,setReleaseConfirmed]=useState(false);
 const [view,setView]=useState<View>(initialView);const [target,setTarget]=useState('');const [release,setRelease]=useState<Seat|null>(null);const [reason,setReason]=useState('');const [busy,setBusy]=useState(false);const pending=useRef(false);const toast=useToast();
 useEscape(close,busy||view==='renewal');
 if(view==='renewal')return <AddLicenseDialog data={data} license={license} close={close} changed={changed}/>;
 const people=data.people.filter(p=>inLocation(p,license.branchId,license.departmentId)).map(p=>({id:p.id,label:p.fullName}));
 const devices=data.devices.filter(p=>inLocation(p,license.branchId,license.departmentId)).map(p=>({id:p.id,label:p.name+' · '+p.assetCode}));
 const candidates=license.model==='Device-bound'?devices:people;
 const active=license.seats.filter(s=>!s.releasedAt);
 const available=candidates.filter(c=>!active.some(s=>s.targetId===c.id)&&(license.model!=='Device-bound'||data.devices.some(d=>d.id===c.id&&d.canAllocate)));
 const canAssign=!license.ownerNeedsReview&&license.activeScope&&license.status!=='Expired'&&license.status!=='Scheduled'&&license.start<=new Date().toISOString().slice(0,10)&&license.assigned<license.total;
 async function mutate(fn:()=>Promise<unknown>,msg:string){if(pending.current)return;pending.current=true;setBusy(true);try{await fn();toast.success(msg);setTarget('');setRelease(null);setReason('');setPurpose('');setReference('');setConfirmed(false);setReleaseConfirmed(false);await changed();}catch(e){toast.error(e instanceof Error?e.message:'Operation failed');}finally{pending.current=false;setBusy(false);}}
 return <div className="lic-overlay"><section className="lic-dialog lic-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="lic-dialog-title">
 <Header title={license.name} subtitle={license.code+' · '+license.vendor} close={close} busy={busy}/>
 <div className="lic-dialog-body">
 <div className="lic-detail-meta"><Badge tone={license.status==='Active'?'green':license.status==='Renewal soon'?'amber':'neutral'}>{license.status}</Badge><span>{license.model}</span><span>{license.autoRenew?'Auto-renew enabled':'Manual renewal'}</span></div>
 {view==='details'?<><section className="lic-block"><h3>Subscription overview</h3><div className="lic-detail-grid">{[['Edition',license.edition||'—'],['Owner',license.owner],['Branch',license.branch],['Department',license.department??'Whole branch'],['Seats',license.assigned+' / '+license.total],['Available',String(license.total-license.assigned)],['Billing',license.billing],['Cost per cycle',currencyText(license.amount,license.currency)],['Start date',license.start],['Renewal / expiry',license.renewal??'No expiry']].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div></section>
 {license.ownerNeedsReview&&<p className="lic-info-banner ui-supporting-text">Owner is inactive, outside the authorized scope or no longer has license management authority. Review the owner before allocating new seats.</p>}
 {!license.activeScope&&<p className="lic-info-banner ui-supporting-text">The license location is inactive or changed. Existing seats may be released; new allocations are blocked.</p>}
 <p className="lic-info-banner ui-supporting-text">Upcoming renewals are calculated from stored dates. Automated notifications and payment processing are not enabled.</p></>:<>
 <section className="lic-block"><h3>Assigned seats ({active.length} / {license.total})</h3><div className="lic-file-list">{active.map(s=><div key={s.id}><span>{s.targetName}{!candidates.some(c=>c.id===s.targetId)&&<small> · review eligibility</small>}</span><Button disabled={busy} onClick={()=>{setRelease(s);setReason('');setReleaseConfirmed(false);}}>Release</Button></div>)}</div>{!active.length&&<p className="lic-muted-note ui-supporting-text">No seats allocated.</p>}</section>
 {release&&<section className="lic-block"><h3>Release seat: {release.targetName}</h3><div className="ui-form-stack"><Field label="Reason *"><Textarea aria-label="Release reason" maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></Field><CheckboxRow checked={releaseConfirmed} onChange={e=>setReleaseConfirmed(e.target.checked)}>Vendor-side access has actually been removed</CheckboxRow><div className="lic-release-actions"><Button disabled={busy} onClick={()=>setRelease(null)}>Cancel</Button><Button variant="primary" disabled={busy||!reason.trim()||!releaseConfirmed} onClick={()=>mutate(()=>licenseApi.release(license.id,release.id,reason.trim(),releaseConfirmed),'Seat released')}>Confirm release</Button></div></div></section>}
 {canAssign&&<section className="lic-block"><h3>Assign available seat</h3><div className="ui-form-stack"><Field label={license.model==='Device-bound'?'Device *':'Employee *'}><Picker title={license.model==='Device-bound'?'Device':'Employee'} value={target} choices={available} change={v=>{setTarget(v);setConfirmed(false);}}/></Field><Field label="Allocation purpose *"><Textarea aria-label="Allocation purpose" value={purpose} maxLength={1000} onChange={e=>setPurpose(e.target.value)}/></Field><Field label="Non-confidential vendor reference (optional)"><Input aria-label="Non-confidential vendor reference" value={reference} maxLength={160} onChange={e=>setReference(e.target.value)}/></Field><CheckboxRow checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}>Seat has actually been assigned at the vendor</CheckboxRow>{license.model==='Device-bound'&&<p className="lic-info-banner ui-supporting-text">New allocations to devices in maintenance are unavailable until readiness is resolved. Existing seats are retained.</p>}</div></section>}
 <section className="lic-block"><h3>Released seats</h3>{license.seats.filter(s=>s.releasedAt).map(s=><div className="lic-file-list" key={s.id}><div><span>{s.targetName} · {s.releasedAt?.slice(0,10)}</span></div></div>)}{!license.seats.some(s=>s.releasedAt)&&<p className="lic-muted-note ui-supporting-text">No released seats.</p>}</section>
 </>}
 </div><footer className="lic-dialog-footer"><Button disabled={busy} onClick={view==='details'?close:()=>setView('details')}>{view==='details'?'Close':'Back'}</Button><span className="lic-footer-space"/>{view==='details'?<><Button disabled={!license.activeScope} onClick={()=>setView('renewal')}>Edit / renewal</Button><Button variant="primary" onClick={()=>setView('seats')}>Manage seats</Button></>:<Button variant="primary" disabled={busy||!canAssign||!target||!!release||!purpose.trim()||!confirmed} onClick={()=>mutate(()=>licenseApi.assign(license.id,target,purpose.trim(),reference.trim(),confirmed),'Seat assigned')}>Assign seat</Button>}</footer>
 </section></div>;
}