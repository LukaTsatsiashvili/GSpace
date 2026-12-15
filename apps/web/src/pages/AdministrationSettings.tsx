import { lockBodyScroll } from '../components/body-scroll-lock';
import { useEffect, useState } from 'react';
import { Box, Check, X, RefreshCw } from 'lucide-react';
import { Badge, Button, Input, Select } from '../components/ui';
import { useToast } from '../components/toast';
import { settingsSections } from './administration-data';
import { settingsApi, type Settings, type SettingsResponse } from './settings-api';
import './administration-settings.css';

type Key='companyName'|'defaultCurrency'|'defaultCondition'|'licenseReminderDays'|'maintenanceReminderDays'|'sessionHours'|'passwordMinimum'|'resourceDocumentMiB';
type Field={label:string;key?:Key;options?:readonly string[];value?:string;hint?:string};
type Section={title:string;fields:Field[]};
function sections(data:SettingsResponse):Section[]{
 const w=data.system.worker;
 return [
 {title:'General',fields:[
 {label:'Company name',key:'companyName'},
 {label:'Default resource purchase currency',key:'defaultCurrency',options:['GEL','USD','EUR'],hint:'Preselected for new resources only; does not convert existing costs.'},
 {label:'Primary language',value:'English',hint:'Translation is not implemented.'},
 {label:'Date calculations',value:'UTC',hint:'Operational date logic is unchanged.'}]},
 {title:'Resource policy',fields:[
 {label:'Resource ID prefix',value:'AST',hint:'Permanent identifier format.'},
 {label:'Default condition',key:'defaultCondition',options:['Excellent','Good','Fair','Damaged','Poor'],hint:'Preselected for single and bulk registrations; may be overridden.'},
 {label:'Assignment restriction',value:'Block assets in maintenance'},
 {label:'Disposal workflow',value:'Not implemented'}]},
 {title:'Notifications & reminders',fields:[
 {label:'License renewal reminder window (days)',key:'licenseReminderDays',options:['7','14','30'],hint:'Applicable 30 / 14 / 7 day thresholds and expired alerts; warranty alerts unchanged.'},
 {label:'Preventive maintenance reminder window (days)',key:'maintenanceReminderDays',options:['3','7','14','30']},
 {label:'Assignment confirmations',value:'Enabled'},
 {label:'Critical incidents',value:'Immediate'},
 {label:'Channels',value:'In-app only',hint:'Email and browser push are not configured.'}]},
 {title:'Security & sessions',fields:[
 {label:'New session lifetime (hours)',key:'sessionHours',options:['4','8','12','24'],hint:'Applies to new sign-ins; existing sessions retain their expiry.'},
 {label:'Minimum password length',key:'passwordMinimum',options:['6','8','10','12','16'],hint:'Applies to activation, reset and password changes. Existing passwords remain valid.'},
 {label:'Idle timeout',value:'30 minutes'},
 {label:'Inactive account access',value:'Blocked'},
 {label:'Administrative audit',value:'Required'}]},
 {title:'Storage & attachments',fields:[
 {label:'Resource document limit per file (MiB)',key:'resourceDocumentMiB',options:['1','2'],hint:'New resource uploads only. Existing documents and other evidence types are unaffected.'},
 {label:'Attachment storage',value:'PostgreSQL'},
 {label:'Resource batch limit',value:'4 files / 6 MiB'},
 {label:'Resource total limit',value:'20 files / 20 MiB'},
 {label:'Allowed resource formats',value:'PDF, JPEG, PNG, WebP, CSV, TXT, DOCX, XLSX'},
 {label:'Automatic retention / deletion',value:'Not configured'}]},
 {title:'System status',fields:[
 {label:'API package version',value:data.system.version??'Not reported'},
 {label:'API uptime',value:Math.floor(data.system.uptimeSeconds/60)+' minutes'},
 {label:'Notification worker',value:!w.started?'Not started':w.lastFailure&&(!w.lastSuccess||w.lastFailure>w.lastSuccess)?'Last reconciliation failed':w.lastSuccess?'Reconciled':'Awaiting reconciliation'},
 {label:'Last successful reconciliation (UTC)',value:w.lastSuccess??'Not recorded'},
 {label:'Last failure (UTC)',value:w.lastFailure??'None recorded'},
 {label:'Backup',value:data.system.backup},
 {label:'Maintenance mode',value:data.system.maintenanceMode}]}
 ];
}
function SettingDialog({section,data,close,saved,reload}:{section:Section;data:SettingsResponse;close:()=>void;saved:(s:Settings)=>void;reload:()=>void}){
 const toast=useToast();
 const [values,setValues]=useState<Record<string,string>>(()=>Object.fromEntries(section.fields.filter(f=>f.key).map(f=>[f.key!,String(data.settings[f.key!])])));
 const [review,setReview]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState('');
 const editable=section.fields.filter(f=>f.key);
 const changed=editable.filter(f=>values[f.key!]!==String(data.settings[f.key!]));
 useEffect(()=>{const unlock=lockBodyScroll();return unlock;},[]);
 useEffect(()=>{const handler=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!pending&&!document.querySelector('.ui-select-options')){event.preventDefault();if(review)setReview(false);else close();}};document.addEventListener('keydown',handler);return()=>document.removeEventListener('keydown',handler);},[pending,review,close]);
 const change=(key:Key,value:string)=>{setValues(v=>({...v,[key]:value}));setError('');};
 async function save(){
  if(pending||!changed.length)return;
  setPending(true);setError('');
  try{
   const changes=Object.fromEntries(changed.map(f=>[f.key!,typeof data.settings[f.key!]==='number'?Number(values[f.key!]):values[f.key!].trim()]));
   const result=await settingsApi.save(data.settings.revision,changes);
   saved(result.settings);window.dispatchEvent(new Event('gspace-settings-changed'));toast.success('Settings saved.');close();
  }catch(e){const message=e instanceof Error?e.message:'Could not save settings';setError(message);toast.error(message);}
  finally{setPending(false);}
 }
 return <div className="am-overlay am-center" onMouseDown={()=>{if(!pending)close();}}>
 <section className="am-modal am-form-modal am-settings-modal" role="dialog" aria-modal="true" aria-labelledby="am-settings-title" onMouseDown={e=>e.stopPropagation()}>
 <header className="am-modal-header"><div><Badge tone="blue">SYSTEM CONFIGURATION</Badge><h2 id="am-settings-title">{section.title}{review?' · Review':''}</h2><p className="ui-supporting-text">{review?'Review changed values before saving.':'Global settings · System Administrator only.'}</p></div><button type="button" className="am-close" onClick={close} disabled={pending} aria-label="Close configuration"><X size={16}/></button></header>
 <div className="am-modal-body">
 {review?<div className="am-settings-review">{changed.map(f=><div key={f.key} className="am-display-field"><small>{f.label}</small><strong>{String(data.settings[f.key!])} → {values[f.key!]}</strong></div>)}</div>:
 <div className="am-form-grid">{section.fields.map(f=><div className="am-field" key={f.label}>
 <label htmlFor={f.key?'am-settings-'+f.key:undefined}>{f.label}</label>
 {f.key?(f.options?<Select label={f.label} options={f.options} value={values[f.key]} onChange={v=>change(f.key!,v)}/>:<Input id={'am-settings-'+f.key} value={values[f.key]} maxLength={120} onChange={e=>change(f.key!,e.target.value)}/>):<div className="am-display-field"><strong>{f.value}</strong></div>}
 {f.hint&&<small>{f.hint}</small>}
 </div>)}</div>}
 <p className="am-info ui-supporting-text">{editable.length?'Only changed values are saved. Fixed policies are read-only; every saved change is audited.':'Live system information; no editable configuration.'}</p>
 {error&&<p className="am-error" role="alert">{error}</p>}
 </div>
 <footer className="am-modal-footer">
 <Button disabled={pending} onClick={()=>review?setReview(false):close()}>{review?'Back to edit':'Close'}</Button><span className="am-spacer"/>
 {editable.length? <><Button disabled={pending} onClick={reload}>Reload</Button><Button variant="primary" disabled={pending||!changed.length} onClick={()=>{if(review){void save();return;}if(editable.some(f=>!values[f.key!].trim())){setError('Required values cannot be empty.');return;}setError('');setReview(true);}}>{pending?'Saving…':review?'Save changes':'Review changes'}{review&&<Check size={15}/>}</Button></>:<Button icon={<RefreshCw size={15}/>} onClick={reload}>Refresh</Button>}
 </footer></section></div>;
}
export default function AdministrationSettings(){
 const [data,setData]=useState<SettingsResponse|null>(null);
 const [selected,setSelected]=useState<number|null>(null);
 const [error,setError]=useState('');
 const [loading,setLoading]=useState(false);
 const [generation,setGeneration]=useState(0);
 const toast=useToast();
 async function load(){setLoading(true);setError('');try{const result=await settingsApi.get();setData(result);setGeneration(n=>n+1);}catch(e){const message=e instanceof Error?e.message:'Settings unavailable';setError(message);toast.error(message);}finally{setLoading(false);}}
 useEffect(()=>{void load();},[]);
 const section=selected===null||!data?null:sections(data)[selected];
 return <>
 {error&&<p className="am-error" role="alert">{error}</p>}
 {!data&&<div className="am-table-footer">{loading?'Loading settings…':<Button onClick={()=>void load()}>Retry</Button>}</div>}
 {data&&<div className="am-settings-list">{settingsSections.map((s,i)=><div className="am-settings-row" key={s.title}><span className="am-settings-row-icon"><Box size={19}/></span><div className="am-settings-row-copy"><strong>{s.title}</strong><small className="ui-supporting-text">{s.description}</small></div><Button disabled={loading} onClick={()=>setSelected(i)} aria-label={'Configure '+s.title}>{i===5?'View':'Configure'}</Button></div>)}</div>}
 <div className="am-table-footer">Only System Administrators may alter global system configuration; all changes are audited.</div>
 {section&&data&&<SettingDialog key={selected+'-'+generation} section={section} data={data} close={()=>setSelected(null)} saved={settings=>setData(d=>d?{...d,settings}:d)} reload={()=>void load()}/>}
 </>;
}
