import {useNotificationTarget,type NotificationTarget} from '../components/notification-target';
import { OrganizationFilters,useOrganizationFilter } from '../components/OrganizationFilters';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowLeftRight, CheckCheck, ClipboardList, Clock3, Filter, Plus, X, ImagePlus, ArrowUp, ArrowDown, Trash2, Info } from 'lucide-react';
import { Badge, Button, Card, Checkbox, CheckboxRow, Input, NumberInput, PageHeader, SearchInput, SectionTabs, Select, Textarea } from '../components/ui';
import { useToast } from '../components/toast';
import { useAuth } from '../auth/AuthGate';
import { approvalsApi, exportApprovalCsv, approvalImageUrl,type ApprovalImageInput,type ApprovalImage,
  type ApprovalField, type ApprovalLookups, type ApprovalRequestRecord, type ApprovalStep,
  type FulfillmentType, type RequestItemInput, type ApprovalSubmission, type ApprovalTypeInput, type ApprovalTypeRecord, type ApproverTarget } from './approvals-api';
import './approvals.css';
import './approvals-live.css';

type Tab = 'My requests / reviews' | 'All requests' | 'Request types';
const tabs: Tab[] = ['My requests / reviews', 'All requests', 'Request types'];
const statuses = ['All statuses', 'PENDING', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'];
const fulfillmentTypes:FulfillmentType[] = ['UNCLASSIFIED','APPROVAL_ONLY','MANUAL_FULFILLMENT','RESOURCE_ASSIGNMENT','RESOURCE_TRANSFER','INVENTORY_FULFILLMENT','LICENSE_SUBSCRIPTION','MAINTENANCE'];
const fieldTypes: ApprovalField['type'][] = ['text','number','date','select','multi_select','image'];
function nice(value: string) { return value.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase()); }
function showDate(value?: string | null) { return value ? new Date(value).toLocaleDateString() : '—'; }
function money(value: string | null) { return value === null ? '—' : '₾ ' + Number(value).toLocaleString(); }
function message(error: unknown) { return error instanceof Error ? error.message : 'Operation failed'; }
function emptyType(): ApprovalTypeInput {
  return { code: '', name: '', description: '', active: true, deadlineDays: 3, beneficiaryRequired: false, fulfillmentType:'UNCLASSIFIED',manualTarget:null,structuredItemsRequired:false,partialFulfillmentAllowed:false, fields: [],
    steps: [{ mode: 'ANY', targets: [] }] };
}
function Modal({ title, description, children, close, footer, wide = false }: {
  title: string; description: string; children: ReactNode; close: () => void; footer: ReactNode; wide?: boolean
}) {
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('.ui-select[aria-expanded="true"]')) return;
      close();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [close]);
  return <div className="ap-overlay ap-modal-center" onMouseDown={close}>
    <section className={'ap-modal ap-live-modal' + (wide ? ' ap-live-wide' : '')} role="dialog" aria-modal="true"
      aria-label={title} onMouseDown={e => e.stopPropagation()}>
      <div className="ap-modal-head"><div><Badge tone="blue">WORKFLOW</Badge><h2>{title}</h2><p className="ui-supporting-text">{description}</p></div>
        <button className="ap-close" onClick={close} aria-label="Close dialog"><X size={18}/></button></div>
      <div className="ap-modal-content ap-live-content">{children}</div>
      <div className="ap-modal-foot">{footer}</div>
    </section>
  </div>;
}
function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="ap-form-field"><span>{label}</span>{children}</div>;
}
type ImageDraft={key:string;fieldKey:string;filename:string;mimeType:string;byteSize:number;src:string;input:ApprovalImageInput};
function existingImages(requestId:string,images:ApprovalImage[]):ImageDraft[]{return images.map(i=>({key:i.id,fieldKey:i.fieldKey,filename:i.filename,mimeType:i.mimeType,byteSize:i.byteSize,src:approvalImageUrl(requestId,i.id),input:{fieldKey:i.fieldKey,existingId:i.id}}));}
function readImage(file:File):Promise<string>{return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error('Unable to read image'));reader.readAsDataURL(file);});}
function ImageField({field,images,all,change,reading,setReading,disabled}:{field:ApprovalField;images:ImageDraft[];all:ImageDraft[];change:(items:ImageDraft[])=>void;reading:boolean;setReading:(v:boolean)=>void;disabled:boolean}){
 const picker=useRef<HTMLInputElement>(null);const toast=useToast();const [drag,setDrag]=useState(false);const lock=useRef(false);
 async function add(files:File[]){
  if(disabled||reading||lock.current||!files.length)return;
  if(images.length+files.length>4||all.length+files.length>8||all.reduce((n,i)=>n+i.byteSize,0)+files.reduce((n,f)=>n+f.size,0)>6*1024*1024){toast.error('Maximum 4 images per field, 8 per request and 6 MB total.');return;}
  if(files.some(f=>!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size===0||f.size>2*1024*1024)){toast.error('Choose JPEG, PNG or WebP images up to 2 MB each.');return;}
  lock.current=true;setReading(true);
  try{const drafts=await Promise.all(files.map(async f=>{const src=await readImage(f);const input:ApprovalImageInput={fieldKey:field.key,filename:f.name,mimeType:f.type,base64:src.split(',')[1]};return {key:crypto.randomUUID(),fieldKey:field.key,filename:f.name,mimeType:f.type,byteSize:f.size,src,input};}));change([...images,...drafts]);}
  catch(e){toast.error(message(e));}finally{lock.current=false;setReading(false);if(picker.current)picker.current.value='';}
 }
 return <div className="ap-image-field">
  <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={e=>void add(Array.from(e.target.files??[]))}/>
  <div className={'ap-image-drop'+(drag?' dragging':'')} onDragOver={e=>{e.preventDefault();if(!reading&&!disabled)setDrag(true);}} onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);void add(Array.from(e.dataTransfer.files));}}>
   <Button icon={<ImagePlus size={18}/>} disabled={reading||disabled||images.length>=4} onClick={()=>picker.current?.click()}>{reading?'Reading images...':'Choose images'}</Button><small>or drag & drop · JPEG, PNG, WebP · 2 MB each · up to 4 per field</small>
  </div>
  <div className="ap-image-grid">{images.map(i=><div className="ap-image-tile" key={i.key}><img src={i.src} alt={i.filename}/><span title={i.filename}>{i.filename}</span><Button disabled={reading||disabled} icon={<Trash2 size={14}/>} onClick={()=>change(images.filter(x=>x.key!==i.key))}>Remove</Button></div>)}</div>
 </div>;
}
function OptionEditor({options,change}:{options:string[];change:(v:string[])=>void}){
 const [draft,setDraft]=useState('');const toast=useToast();
 const duplicate=(v:string)=>options.some(o=>o.trim().toLowerCase()===v.trim().toLowerCase());
 function add(){const v=draft.trim();if(!v||duplicate(v)||options.length>=40)return;change([...options,v]);setDraft('');}
 function move(i:number,offset:number){const next=[...options];const j=i+offset;if(j<0||j>=next.length)return;[next[i],next[j]]=[next[j],next[i]];change(next);}
 return <div className="ap-option-editor"><div className="ap-live-section-heading"><strong>Options</strong><small>{options.length} / 40</small></div>
 {options.map((v,i)=><div className="ap-option-row" key={i}><Input aria-label={'Option '+(i+1)} maxLength={100} value={v} onChange={e=>change(options.map((x,j)=>j===i?e.target.value:x))}/>
 <Button disabled={i===0} aria-label="Move option up" icon={<ArrowUp size={14}/>} onClick={()=>move(i,-1)}/>
 <Button disabled={i===options.length-1} aria-label="Move option down" icon={<ArrowDown size={14}/>} onClick={()=>move(i,1)}/>
 <Button aria-label="Remove option" icon={<Trash2 size={14}/>} onClick={()=>change(options.filter((_,j)=>i!==j))}/></div>)}
 <div className="ap-option-row"><Input aria-label="New option" placeholder="Enter new option..." maxLength={100} value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(duplicate(draft))toast.error('Option already exists.');else add();}}}/><Button disabled={!draft.trim()||duplicate(draft)||options.length>=40} icon={<Plus size={15}/>} onClick={add}>Add</Button></div>
 {draft.trim()&&duplicate(draft)&&<small role="alert">This option already exists.</small>}<small>Use Enter or Add to create an option. Commas are allowed inside individual options.</small></div>;
}
function RequestForm({ types, lookups, close, saved, previous }: {
  types: ApprovalTypeRecord[]; lookups: ApprovalLookups; close: () => void; saved: () => Promise<void>;
  previous?: ApprovalRequestRecord
}) {
  const toast = useToast();
  const [typeId, setTypeId] = useState(previous?.typeId ?? types.find(t => t.active)?.id ?? '');
  const type = types.find(t => t.id === typeId);
  const [branchId, setBranchId] = useState(previous?.branchId ?? lookups.branches[0]?.id ?? '');
  const [title, setTitle] = useState(previous?.title ?? '');
  const [reason, setReason] = useState(previous?.reason ?? '');
  const [beneficiaryId, setBeneficiaryId] = useState<string | null>(previous?.beneficiaryId ?? null);
  const employees = lookups.employees.filter(person => person.branchId === branchId);
  const [amount, setAmount] = useState(previous?.amount ?? '');
  const [values, setValues] = useState<Record<string, string | string[]>>(previous?.values ?? {});
  const [busy, setBusy] = useState(false);
  const [images,setImages]=useState<ImageDraft[]>(()=>previous?existingImages(previous.id,previous.images??[]):[]);
  const [reading,setReading]=useState(false);
  const [items,setItems]=useState<RequestItemInput[]>(()=>previous?.items.map(i=>({categoryId:i.categoryId,quantity:i.quantity,specification:i.specification}))??[]);
  const structured=!!(previous?.structuredItemsRequired??type?.structuredItemsRequired);
  const updateItem=(index:number,change:Partial<RequestItemInput>)=>setItems(old=>old.map((item,i)=>i===index?{...item,...change}:item));
  async function save() {
    if(reading||busy)return;
    const fields=previous?.fields??type?.fields??[];
    const missing=fields.find(f=>f.type==='image'&&f.required&&!images.some(i=>i.fieldKey===f.key));if(missing){toast.error(missing.label+' requires at least one image.');return;}
    if (!type || !branchId || !title.trim() || !reason.trim()) { toast.error('Complete request type, branch, title and justification.'); return; }
    if ((previous?.beneficiaryRequired ?? type.beneficiaryRequired) && !beneficiaryId) {
      toast.error('Select the employee who will receive the requested asset.'); return;
    }
    if(structured&&(!items.length||items.some(i=>!lookups.requestCategories.some(c=>c.id===i.categoryId)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>1000)||items.reduce((n,i)=>n+i.quantity,0)>1000)){toast.error('Add valid request items (active category, whole quantity, maximum 1,000 units total).');return;}
    setBusy(true);
    try {
      if (previous) await approvalsApi.resubmit(previous.id, reason, values, beneficiaryId,images.map(i=>i.input),structured?items:undefined);
      else {
        const body: ApprovalSubmission = {
          typeId, branchId, beneficiaryId, title: title.trim(), reason: reason.trim(),
          amount: amount.trim() === '' ? null : Number(amount), values,images:images.map(i=>i.input),items:structured?items:undefined
        };
        if (body.amount !== null && (!Number.isFinite(body.amount) || body.amount < 0)) throw Error('Enter a valid amount.');
        await approvalsApi.createRequest(body);
      }
      toast.success(previous ? 'Request resubmitted for approval.' : 'Request submitted for approval.');
      close(); await saved();
    } catch (e) { toast.error(message(e)); }
    finally { setBusy(false); }
  }
  return <Modal title={previous ? 'Resubmit request' : 'Create a request'}
    description="Submit an authenticated request against a saved workflow version." close={close} wide
    footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" disabled={busy || reading || !type} onClick={() => void save()}>{busy ? 'Saving...' : previous ? 'Resubmit request' : 'Submit request'}</Button></>}>
    <div className="ap-form-grid">
      <FieldRow label="Request type *"><Select label="Request type" value={type?.name ?? 'Choose type'} options={types.filter(t => t.active).map(t => t.name)}
        onChange={value => { if(reading||busy||previous)return;const selected = types.find(t => t.name === value); setTypeId(selected?.id ?? ''); setValues({}); setImages([]);setItems([]); setBeneficiaryId(null); }}/></FieldRow>
      <FieldRow label="Branch *"><Select label="Branch" value={lookups.branches.find(b => b.id === branchId)?.name ?? 'Choose branch'}
        options={lookups.branches.map(b => b.name)} onChange={value => { if(previous)return;setBranchId(lookups.branches.find(b => b.name === value)?.id ?? ''); setBeneficiaryId(null); }}/></FieldRow>
      <FieldRow label={'Requested for employee' + ((previous?.beneficiaryRequired ?? type?.beneficiaryRequired) ? ' *' : ' (optional)')}>
        <Select label="Requested for employee" value={employees.find(person => person.id === beneficiaryId)?.fullName ?? 'No employee selected'}
          options={['No employee selected', ...employees.map(person => person.fullName + ' (' + person.id.slice(0, 6) + ')')]}
          onChange={value => { const person = employees.find(p => p.fullName + ' (' + p.id.slice(0, 6) + ')' === value); setBeneficiaryId(person?.id ?? null); }}/></FieldRow>
      <FieldRow label="Request title *"><Input value={title} disabled={!!previous} maxLength={180} onChange={e => setTitle(e.target.value)}/></FieldRow>
      <FieldRow label="Estimated amount (GEL)"><NumberInput min={0} step={0.01} value={amount} disabled={!!previous}
        onChange={e => setAmount(e.target.value)}/></FieldRow>
      <div className="ap-full"><FieldRow label="Business justification *"><Textarea rows={3} value={reason} onChange={e => setReason(e.target.value)}/></FieldRow></div>
    </div>
    {structured&&<div className="ap-live-section"><div className="ap-live-section-heading"><h3>Requested items</h3><Button disabled={busy||items.length>=20||!lookups.requestCategories.length} onClick={()=>setItems(old=>[...old,{categoryId:'',quantity:1,specification:''}])}>Add item</Button></div><p className="ui-supporting-text">Select an asset category, whole quantity and any required specifications. Submitting or approving does not reserve assets.</p>{!items.length&&<p className="ui-supporting-text">Add at least one requested item.</p>}{items.map((item,index)=><div className="ap-live-config-row" key={index}><div className="ap-form-grid"><FieldRow label="Category *"><Select label={'Category '+(index+1)} value={lookups.requestCategories.find(c=>c.id===item.categoryId)?.name??'Select category...'} options={['Select category...',...lookups.requestCategories.map(c=>c.name)]} onChange={v=>updateItem(index,{categoryId:lookups.requestCategories.find(c=>c.name===v)?.id??''})}/></FieldRow><FieldRow label="Quantity *"><NumberInput aria-label={'Quantity '+(index+1)} value={Number.isNaN(item.quantity)?'':item.quantity} min={1} max={1000} step={1} onChange={e=>updateItem(index,{quantity:e.target.value===''?NaN:Number(e.target.value)})}/></FieldRow><div className="ap-full"><FieldRow label="Specification (optional)"><Textarea aria-label={'Specification '+(index+1)} rows={2} maxLength={1000} value={item.specification} onChange={e=>updateItem(index,{specification:e.target.value})}/></FieldRow></div></div><div className="ap-live-row-actions"><span className="ui-supporting-text">Item {index+1}</span><Button disabled={busy} onClick={()=>setItems(old=>old.filter((_,i)=>i!==index))}>Remove</Button></div></div>)}</div>}
    {type && <><div className="ap-live-section"><h3>Configured form fields · v{previous?.version ?? type.version}</h3>
      {type.fields.length === 0 && <p className="ui-supporting-text">No additional fields in this request type.</p>}
      <div className="ap-form-grid">{(previous?.fields ?? type.fields).map(f => <div key={f.key} className={['multi_select','image'].includes(f.type) ? 'ap-full' : ''}>
        <FieldRow label={f.label + (f.required ? ' *' : '')}>
          {f.type === 'image' ? <ImageField field={f} images={images.filter(i=>i.fieldKey===f.key)} all={images} reading={reading} setReading={setReading} disabled={busy} change={items=>setImages(old=>[...old.filter(i=>i.fieldKey!==f.key),...items])}/> : f.type === 'select' ? <Select label={f.label}
            value={typeof values[f.key] === 'string' && values[f.key] ? values[f.key] as string : 'Choose option'}
            options={['Choose option', ...(f.options ?? [])]}
            onChange={value => setValues(old => ({ ...old, [f.key]: value === 'Choose option' ? '' : value }))}/> :
          f.type === 'multi_select' ? <div className="ap-live-options">{f.options?.map(option =>
            <label key={option} className="ap-live-option"><Checkbox checked={Array.isArray(values[f.key]) && values[f.key].includes(option)}
              onChange={e => { const before = Array.isArray(values[f.key]) ? values[f.key] as string[] : [];
                setValues(old => ({ ...old, [f.key]: e.target.checked ? [...before, option] : before.filter(x => x !== option) })); }}/>{option}</label>)}</div> :
          f.type === 'number' ? <NumberInput value={values[f.key] as string ?? ''} onChange={e => setValues(old => ({ ...old, [f.key]: e.target.value }))}/> :
          <Input type={f.type === 'date' ? 'date' : 'text'} maxLength={2000}
            value={values[f.key] as string ?? ''} onChange={e => setValues(old => ({ ...old, [f.key]: e.target.value }))}/>}
        </FieldRow>
      </div>)}</div>
    </div><p className="ap-compact-hint ui-supporting-text">Approval levels: {type.steps.length}. Each level is either any-one approval or all-reviewers approval. Saving a type revision will not alter submitted requests.</p></>}
  </Modal>;
}
function TypeForm({ initial, lookups, close, saved }: {
  initial?: ApprovalTypeRecord; lookups: ApprovalLookups; close: () => void; saved: () => Promise<void>
}) {
  const toast = useToast();
  const [data, setData] = useState<ApprovalTypeInput>(() => initial ?
    { code: initial.code, name: initial.name, description: initial.description, active: initial.active,
      deadlineDays: initial.deadlineDays, beneficiaryRequired: initial.beneficiaryRequired, fulfillmentType:initial.fulfillmentType,manualTarget:initial.manualTarget,structuredItemsRequired:initial.structuredItemsRequired,partialFulfillmentAllowed:initial.partialFulfillmentAllowed, fields: initial.fields, steps: initial.steps } : emptyType());
  const [busy, setBusy] = useState(false);
  const choices = useMemo(() => [
    ...lookups.roles.map(r => ({ key: 'ROLE:' + r.id, title: 'Role · ' + r.name })),
    ...lookups.users.map(u => ({ key: 'USER:' + u.id, title: 'User · ' + u.fullName + ' (' + u.id.slice(0, 6) + ')' }))
  ], [lookups]);
  const manualChoices=[...lookups.manualRoles.map(r=>({kind:'ROLE' as const,id:r.id,title:'Role · '+r.name})),...lookups.manualUsers.map(u=>({kind:'USER' as const,id:u.id,title:'User · '+u.fullName+' ('+u.id.slice(0,6)+')'}))];
  const manualChoice=manualChoices.find(c=>c.kind===data.manualTarget?.kind&&c.id===data.manualTarget?.id);
  const updateField = (index: number, changed: Partial<ApprovalField>) =>
    setData(old => ({ ...old, fields: old.fields.map((f, i) => i === index ? { ...f, ...changed } : f) }));
  const updateStep = (index: number, changed: Partial<ApprovalStep>) =>
    setData(old => ({ ...old, steps: old.steps.map((s, i) => i === index ? { ...s, ...changed } : s) }));
  const labelTarget = (target: ApproverTarget) =>
    choices.find(c => c.key === target.kind + ':' + target.id)?.title ?? target.kind + ' · ' + target.id.slice(0, 8);
  function changeTarget(index: number, item: number, title: string) {
    const choice = choices.find(c => c.title === title);
    if (!choice) return;
    const [kind, id] = choice.key.split(':');
    updateStep(index, { targets: data.steps[index].targets.map((t, j) =>
      j === item ? { kind: kind as 'ROLE' | 'USER', id } : t) });
  }
  async function save() {
    if (!data.name.trim() || !/^[A-Z][A-Z0-9_]{1,31}$/.test(data.code)) {
      toast.error('Enter a name and a valid unique uppercase code (minimum 2 characters).'); return;
    }
    if(!initial&&data.fulfillmentType==='UNCLASSIFIED'){toast.error('Choose a fulfillment type for the new workflow.');return;}
    if(data.fulfillmentType==='MANUAL_FULFILLMENT'&&!manualChoice){toast.error('Choose an eligible manual fulfillment responsible person or role.');return;}
    if (data.steps.some(s => !s.targets.length) || !choices.length) {
      toast.error('Every level needs at least one valid reviewer or reviewer role.'); return;
    }
    const invalidOptions=data.fields.find(f=>['select','multi_select'].includes(f.type)&&(!f.options?.length||f.options.some(o=>!o.trim())||new Set(f.options.map(o=>o.trim().toLowerCase())).size!==f.options.length));
    if(invalidOptions){toast.error('Add unique, non-empty options for '+invalidOptions.label+'.');return;}
    const normalized={...data,beneficiaryRequired:data.fulfillmentType==='RESOURCE_ASSIGNMENT'||data.beneficiaryRequired,fields:data.fields.map(f=>({...f,options:f.options?.map(o=>o.trim())}))};
    setBusy(true);
    try {
      if (initial) await approvalsApi.updateType(initial.id, normalized);
      else await approvalsApi.createType(normalized);
      toast.success(initial ? 'New workflow version published.' : 'Request type created.');
      close(); await saved();
    } catch (e) { toast.error(message(e)); }
    finally { setBusy(false); }
  }
  return <Modal wide title={initial ? 'Edit request type' : 'New request type'}
    description="Configure dynamic fields and ordered approval levels. Changes create an immutable new version."
    close={close} footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving...' : initial ? 'Publish new version' : 'Create request type'}</Button></>}>
    <div className="ap-form-grid">
      <FieldRow label="Type name *"><Input value={data.name} maxLength={120}
        onChange={e => setData(old => ({ ...old, name: e.target.value }))}/></FieldRow>
      <FieldRow label="Unique code *"><Input value={data.code} disabled={!!initial} maxLength={32}
        onChange={e => setData(old => ({ ...old, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') }))}/></FieldRow>
      <div className="ap-full"><FieldRow label="Description"><Textarea rows={2} value={data.description} maxLength={1000}
        onChange={e => setData(old => ({ ...old, description: e.target.value }))}/></FieldRow></div>
      <div className="ap-full ui-form-stack"><FieldRow label="Fulfillment type"><Select label="Fulfillment type" value={nice(data.fulfillmentType)} options={fulfillmentTypes.map(nice)} onChange={value=>setData(old=>({...old,fulfillmentType:fulfillmentTypes.find(t=>nice(t)===value)??'UNCLASSIFIED',manualTarget:null,structuredItemsRequired:value===nice('RESOURCE_ASSIGNMENT'),partialFulfillmentAllowed:false,beneficiaryRequired:value===nice('RESOURCE_ASSIGNMENT')||old.beneficiaryRequired}))}/></FieldRow>
      <p className="ap-live-notice ui-supporting-text">Approval only completes at final approval. Other types require separate execution; execution controls will be integrated with their source modules. Unclassified legacy requests require review.</p>{data.fulfillmentType==='MANUAL_FULFILLMENT'&&<><FieldRow label="Manual fulfillment responsible *"><Select label="Manual fulfillment responsible" value={manualChoice?.title??'Select responsible...'} options={['Select responsible...',...manualChoices.map(c=>c.title)]} onChange={v=>{const c=manualChoices.find(x=>x.title===v);setData(old=>({...old,manualTarget:c?{kind:c.kind,id:c.id}:null}));}}/></FieldRow><p className="ap-live-notice ui-supporting-text">Use this type only for work completed with a note and no mandatory attachment or quantity. Operational asset, stock, license and maintenance actions must use their own fulfillment type.</p></>}{data.fulfillmentType==='RESOURCE_ASSIGNMENT'&&<><CheckboxRow checked={data.partialFulfillmentAllowed} onChange={e=>setData(old=>({...old,partialFulfillmentAllowed:e.target.checked}))}>Allow partial fulfillment</CheckboxRow><p className="ui-supporting-text">Asset categories and quantities are required, along with a requested-for employee. Partial fulfillment is saved in this version for future linked assignments.</p></>}</div>
      <FieldRow label="Deadline (calendar days)"><NumberInput min={1} max={90} step={1} value={data.deadlineDays}
        onChange={e => setData(old => ({ ...old, deadlineDays: Number(e.target.value) }))}/></FieldRow>
      <label className="ap-live-option ap-live-toggle"><Checkbox checked={data.fulfillmentType==='RESOURCE_ASSIGNMENT'||data.beneficiaryRequired} disabled={data.fulfillmentType==='RESOURCE_ASSIGNMENT'}
        onChange={e => setData(old => ({ ...old, beneficiaryRequired: e.target.checked }))}/>Require requested-for employee</label>
      <label className="ap-live-option ap-live-toggle"><Checkbox checked={data.active}
        onChange={e => setData(old => ({ ...old, active: e.target.checked }))}/> Active request type</label>
    </div>
    <div className="ap-live-section"><div className="ap-live-section-heading"><h3>Custom form fields</h3>
      <Button disabled={data.fields.length >= 20} onClick={() => setData(old => ({ ...old, fields: [...old.fields, {
        key: 'field_' + (Array.from({length:21},(_,i)=>i+1).find(i=>!old.fields.some(f=>f.key==='field_'+i))??Date.now()), label: 'New field', type: 'text', required: false
      }] }))}>Add field</Button></div>
      {data.fields.length === 0 && <p className="ui-supporting-text">Requests will include title, branch and justification by default.</p>}
      {data.fields.map((f, index) => <div className="ap-live-config-row" key={index}>
        <div className="ap-live-config-fields">
          <FieldRow label="Key"><Input value={f.key} maxLength={40} onChange={e =>
            updateField(index, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })}/></FieldRow>
          <FieldRow label="Label"><Input value={f.label} maxLength={100} onChange={e => updateField(index, { label: e.target.value })}/></FieldRow>
          <FieldRow label="Type"><Select label="Field type" value={f.type} options={fieldTypes}
            onChange={value => updateField(index, { type: value as ApprovalField['type'],
              options: value === 'select' || value === 'multi_select' ? (f.options ?? []) : undefined })}/></FieldRow>
        </div>
        {['select','multi_select'].includes(f.type) && <OptionEditor key={f.key} options={f.options??[]} change={options=>updateField(index,{options})}/>}
        <div className="ap-live-row-actions"><label className="ap-live-option"><Checkbox checked={f.required}
          onChange={e => updateField(index, { required: e.target.checked })}/>Required</label>
          <Button onClick={() => setData(old => ({ ...old, fields: old.fields.filter((_, i) => i !== index) }))}>Remove</Button></div>
      </div>)}
    </div>
    <div className="ap-live-section"><div className="ap-live-section-heading"><h3>Approval workflow</h3>
      <Button disabled={data.steps.length >= 10} onClick={() => setData(old => ({ ...old,
        steps: [...old.steps, { mode: 'ANY', targets: choices.length ?
          [{ kind: choices[0].key.split(':')[0] as 'USER' | 'ROLE', id: choices[0].key.split(':')[1] }] : [] }] }))}>Add level</Button></div>
      <p className="ui-supporting-text">Levels run in sequence. Inside each level, select whether any one or all reviewers must approve.</p>
      {data.steps.map((s, index) => <div className="ap-live-config-row" key={index}>
        <div className="ap-live-section-heading"><strong>Level {index + 1}</strong>
          <Button disabled={data.steps.length === 1} onClick={() =>
            setData(old => ({ ...old, steps: old.steps.filter((_, i) => i !== index) }))}>Remove level</Button></div>
        <FieldRow label="Decision rule"><Select label="Level decision rule" value={s.mode === 'ANY' ? 'Any one reviewer can approve' : 'All reviewers must approve'}
          options={['Any one reviewer can approve','All reviewers must approve']}
          onChange={value => updateStep(index, { mode: value.startsWith('Any') ? 'ANY' : 'ALL' })}/></FieldRow>
        {s.targets.map((t, j) => <div className="ap-live-target-row" key={j}>
          <Select label={'Reviewer target ' + (j+1)} value={labelTarget(t)} options={choices.map(c => c.title)}
            onChange={value => changeTarget(index, j, value)}/>
          <Button onClick={() => updateStep(index, { targets: s.targets.filter((_, k) => k !== j) })}>Remove</Button>
        </div>)}
        <Button disabled={!choices.length || s.targets.length >= 12 || s.targets.length >= choices.length} onClick={() => {
          const next = choices.find(c => !s.targets.some(t => c.key === t.kind + ':' + t.id));
          const target = next?.key.split(':');
          if (target) updateStep(index, { targets: [...s.targets, { kind: target[0] as 'USER' | 'ROLE', id: target[1] }] });
        }}>Add reviewer or role</Button>
      </div>)}
    </div>
    <p className="ap-compact-hint ui-supporting-text">Reviewer roles resolve to actual active users in the request's branch when the request is submitted. Requesters cannot approve their own requests. Historical requests keep their original route and form version.</p>
  </Modal>;
}
function RequestDetails({ item, lookups, close, refresh }: { item: ApprovalRequestRecord; lookups: ApprovalLookups; close: () => void; refresh: () => Promise<void> }) {
  const toast = useToast();
  const [decision, setDecision] = useState<'APPROVED'|'REJECTED'|'CHANGES_REQUESTED'>('APPROVED');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [resubmitOpen, setResubmitOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [completionNote,setCompletionNote]=useState('');const [completionConfirmed,setCompletionConfirmed]=useState(false);
  async function action(kind: 'decision' | 'cancel' | 'manual') {
    setBusy(true);
    try {
      if (kind === 'cancel') await approvalsApi.cancel(item.id);
      else if(kind==='manual')await approvalsApi.completeManual(item.id,completionNote.trim(),completionConfirmed);
      else await approvalsApi.decision(item.id, decision, comment);
      toast.success(kind === 'cancel' ? 'Request cancelled.' : kind==='manual'?'Manual fulfillment completed.':'Review decision recorded.');
      close(); await refresh();
    } catch (e) { toast.error(message(e)); }
    finally { setBusy(false); }
  }
  return <><Modal wide title={item.title} description={item.code + ' · ' + item.type + ' · v' + item.version}
    close={close} footer={<><Button onClick={close}>Close</Button>
      {item.canCancel && (!confirmCancel ? <Button disabled={busy} onClick={() => setConfirmCancel(true)}>Cancel request</Button> : <>
        <Button disabled={busy} onClick={() => setConfirmCancel(false)}>Keep request</Button>
        <Button variant="primary" disabled={busy} onClick={() => void action('cancel')}>Confirm cancellation</Button>
      </>)}
      {item.canResubmit && <Button variant="primary" onClick={() => setResubmitOpen(true)}>Edit & resubmit</Button>}
    </>}>
    <div className="ap-live-summary"><div><span>Approval status</span><strong>{nice(item.approvalStatus)}</strong></div>
      <div><span>Fulfillment type</span><strong>{nice(item.fulfillmentType)}</strong></div>
      <div><span>Fulfillment status</span><strong>{nice(item.fulfillmentStatus)}</strong></div>
      <div><span>Requester</span><strong>{item.requester}</strong></div>
      <div><span>Requested for</span><strong>{item.beneficiary ?? 'Branch / store'}</strong></div>
      <div><span>Branch</span><strong>{item.branch}</strong></div>
      <div><span>Amount</span><strong>{money(item.amount)}</strong></div>
      <div><span>Submitted</span><strong>{showDate(item.createdAt)}</strong></div>
      <div><span>Due</span><strong>{showDate(item.dueAt)}</strong></div>
      <div><span>Workflow</span><strong>Step {Math.min(item.currentStep + 1, item.totalSteps)} of {item.totalSteps}</strong></div>
    </div>
    <div className="ap-live-section"><h3>Business justification</h3><p className="ui-supporting-text">{item.reason}</p>
      {item.fields.length > 0 && <div className="ap-live-summary">{item.fields.map(f => <div key={f.key}><span>{f.label}</span>
        {f.type==='image'?<div className="ap-image-grid">{(item.images??[]).filter(i=>i.fieldKey===f.key).map(i=><div className="ap-image-tile" key={i.id}><a href={approvalImageUrl(item.id,i.id)} target="_blank" rel="noopener noreferrer"><img src={approvalImageUrl(item.id,i.id)} alt={i.filename} loading="lazy"/></a><span>{i.filename}</span><a href={approvalImageUrl(item.id,i.id)+'?download=1'}>Download</a></div>)}{!(item.images??[]).some(i=>i.fieldKey===f.key)&&'—'}</div>:<strong>{Array.isArray(item.values[f.key]) ? (item.values[f.key] as string[]).join(', ') : item.values[f.key] || '—'}</strong>}</div>)}</div>}</div>
    {item.structuredItemsRequired&&<div className="ap-live-section"><h3>Requested items · Revision {item.itemRevision}</h3><p className="ui-supporting-text">Partial fulfillment: {item.partialFulfillmentAllowed?'Allowed':'Not allowed'}. Linked assignment progress is not yet available.</p>{item.items.map(i=><div className="ap-live-config-row" key={i.id}><div className="ap-live-summary"><div><span>Category</span><strong>{i.categoryName}</strong></div><div><span>Requested quantity</span><strong>{i.quantity}</strong></div><div><span>Approved quantity (Q)</span><strong>{i.approvedQuantity??'—'}</strong></div></div>{i.specification&&<p className="ui-supporting-text">{i.specification}</p>}</div>)}{item.previousItemRevisions.length>0&&<details><summary>Previous item revisions</summary><div className="ui-form-stack">{item.previousItemRevisions.map(i=><div key={i.id} className="ap-live-event"><strong>Revision {i.revision} · {i.categoryName} × {i.quantity}</strong>{i.specification&&<p className="ui-supporting-text">{i.specification}</p>}</div>)}</div></details>}</div>}
    {item.fulfillmentType==='RESOURCE_ASSIGNMENT'&&!item.structuredItemsRequired&&<p className="ap-live-notice ui-supporting-text">Legacy request without structured items. Review is required before linked fulfillment.</p>}
    <div className="ap-live-section"><h3>Approval levels and decisions</h3>{item.steps.map((s,index) =>
      <div key={index} className="ap-live-level"><strong>Level {index + 1} · {s.mode === 'ANY' ? 'Any one approves' : 'All approve'}</strong>
        {item.reviews.filter(r => r.step === index).map(r =>
          <div key={r.id} className="ap-live-review"><span>{r.reviewer}</span>
            <span>{nice(r.status)}{r.comment && ' · ' + r.comment}</span></div>)}</div>)}</div>
    {confirmCancel && <p className="ap-live-notice ui-supporting-text">Confirm cancellation to close this request permanently. The audit history will be retained.</p>}
    {item.canReview && <div className="ap-live-section"><h3>My decision</h3>
      <FieldRow label="Decision"><Select label="Approval decision" value={nice(decision)}
        options={['Approved','Rejected','Changes requested']}
        onChange={value => setDecision(value.toUpperCase().replace(/ /g, '_') as typeof decision)}/></FieldRow>
      <FieldRow label={decision === 'APPROVED' ? 'Comment (optional)' : 'Reason (required)'}>
        <Textarea rows={3} value={comment} maxLength={2000} onChange={e => setComment(e.target.value)}/></FieldRow>
      <Button variant="primary" disabled={busy || (decision !== 'APPROVED' && !comment.trim())} onClick={() => void action('decision')}>
        {busy ? 'Saving...' : 'Record decision'}</Button></div>}
    {item.canCompleteManual&&<div className="ap-live-section"><h3>Manual fulfillment</h3><div className="ui-form-stack"><p className="ui-supporting-text">Record only work that has actually been completed. This does not perform or replace an operational module action.</p><FieldRow label="Completion note *"><Textarea aria-label="Completion note" rows={3} value={completionNote} maxLength={2000} onChange={e=>setCompletionNote(e.target.value)}/></FieldRow><CheckboxRow checked={completionConfirmed} onChange={e=>setCompletionConfirmed(e.target.checked)}>The requested manual work has been completed.</CheckboxRow><div><Button variant="primary" disabled={busy||!completionNote.trim()||!completionConfirmed} onClick={()=>void action('manual')}>{busy?'Saving...':'Complete fulfillment'}</Button></div></div></div>}
    {item.manualCompletion&&<div className="ap-live-section"><h3>Fulfillment record</h3><div className="ap-live-summary"><div><span>Completed by</span><strong>{item.manualCompletion.actorName}</strong></div><div><span>Completed at</span><strong>{new Date(item.manualCompletion.completedAt).toLocaleString()}</strong></div></div><p className="ui-supporting-text">{item.manualCompletion.note}</p></div>}
    <div className="ap-live-section"><h3>Immutable event history</h3>{item.events.map(e =>
      <div key={e.id} className="ap-live-event"><strong>{nice(e.action)}</strong><span>{e.actor} · {new Date(e.at).toLocaleString()}</span>
        {e.comment && <p className="ui-supporting-text">{e.comment}</p>}</div>)}</div>
  </Modal>
  {resubmitOpen && <RequestForm previous={item} types={[{ id:item.typeId, code:item.typeCode, name:item.type,
      description:'',active:true,version:item.version,beneficiaryRequired:item.beneficiaryRequired,fulfillmentType:item.fulfillmentType,manualTarget:item.manualTarget,structuredItemsRequired:item.structuredItemsRequired,partialFulfillmentAllowed:item.partialFulfillmentAllowed,
      fields:item.fields,steps:item.steps,deadlineDays:3 }]}
      lookups={lookups}
      close={() => setResubmitOpen(false)} saved={async () => { close(); await refresh(); }}/>}
  </>;
}
export default function ApprovalsLive({notificationTarget}:{notificationTarget?:NotificationTarget}={}) {
  const toast = useToast();
  const { user } = useAuth();
  const [tab,setTab] = useState<Tab>('My requests / reviews');
  const [search,setSearch] = useState('');
  const [status,setStatus] = useState('All statuses');
  const [typeFilter,setTypeFilter] = useState('All types');
  const organizationFilter=useOrganizationFilter();
  const [lookups,setLookups] = useState<ApprovalLookups | null>(null);
  const [types,setTypes] = useState<ApprovalTypeRecord[]>([]);
  const [requests,setRequests] = useState<ApprovalRequestRecord[]>([]);
  const [total,setTotal] = useState(0);
  const [limited,setLimited] = useState(false);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [create,setCreate] = useState(false);
  const [typeEditor,setTypeEditor] = useState<ApprovalTypeRecord | 'new' | null>(null);
  const [details,setDetails] = useState<ApprovalRequestRecord | null>(null);
  const [exporting,setExporting] = useState(false);
  const reload = useCallback(async () => {
    try {
      const [lookupsResult,typesResult,requestsResult] = await Promise.all([
        approvalsApi.lookups(),approvalsApi.types(),approvalsApi.list()
      ]);
      setLookups(lookupsResult); setTypes(typesResult.types); setRequests(requestsResult.requests);
      setTotal(requestsResult.total); setLimited(requestsResult.limited); setError('');
    } catch (e) { setError(message(e)); }
    finally { setLoading(false); }
  },[]);
  useEffect(() => { void reload(); }, [reload]);
  useNotificationTarget(notificationTarget,!loading&&!!lookups,async(target,signal)=>{const result=await approvalsApi.details(target.entityId);if(!signal.aborted)setDetails(result.request);});
  const visible = useMemo(() => requests.filter(r => {
    const withinTab = tab !== 'My requests / reviews' || r.canCompleteManual || r.requesterId === user.id || r.reviews.some(v => v.reviewerId === user.id);
    const term = search.trim().toLowerCase();
    return withinTab && (!term || [r.code,r.title,r.requester,r.branch,r.type].some(v => v.toLowerCase().includes(term))) &&
      (status === 'All statuses' || r.status === status) && (typeFilter === 'All types' || r.type === typeFilter) && organizationFilter.matches(r.branchId);
  }),[tab,requests,user.id,search,status,typeFilter,organizationFilter]);
  const mine = requests.filter(r => r.canReview).length;
  const inReview = requests.filter(r => r.status === 'PENDING').length;
  const approved = requests.filter(r => r.status === 'APPROVED').length;
  const changes = requests.filter(r => r.status === 'CHANGES_REQUESTED').length;
  async function exportCsv() {
    if (!visible.length || !lookups?.canExport) return;
    setExporting(true);
    try { await exportApprovalCsv(visible.map(r => r.id)); toast.success('CSV exported and recorded in the security audit.'); }
    catch (e) { toast.error(message(e)); }
    finally { setExporting(false); }
  }
  return <div className="ap-page">
    <PageHeader eyebrow="WORKSPACE / APPROVAL WORKFLOWS" title="Requests & Approvals"
      badgeLabel="Connected to PostgreSQL"
      description="Store managers request resources for their branch or employees; back-office reviewers decide."
      actions={<>{lookups?.canExport && <Button disabled={exporting || !visible.length}
        icon={<ArrowDownToLine size={16}/>} onClick={() => void exportCsv()}>{exporting ? 'Exporting...' : 'Export CSV'}</Button>}
        {user.role.permissions.includes('approvals.request') && <Button variant="primary" icon={<Plus size={17}/>}
          disabled={!types.some(t => t.active)} onClick={() => setCreate(true)}>New request</Button>}</>}/>
    {!loading&&!error&&lookups&&user.role.permissions.includes('approvals.request')&&!types.some(t=>t.active)&&<div className="ap-no-types" role="status"><Info size={18}/><div><strong>No active request types available</strong><p className="ui-supporting-text">{lookups.canConfigure?'Create or activate a request type before submitting a new request.':'Contact your administrator to configure a request type before submitting a new request.'}</p></div></div>}
    {error && <Card className="ap-live-error"><p className="ui-supporting-text">{error}</p><Button onClick={() => void reload()}>Retry</Button></Card>}
    <div className="ap-summary">
      <Card className="ap-stat"><div><span>Awaiting my approval</span><i className="ap-stat-icon amber"><Clock3 size={19}/></i></div><strong>{mine}</strong><small>Actionable in loaded records</small></Card>
      <Card className="ap-stat"><div><span>In review</span><i className="ap-stat-icon blue"><ClipboardList size={19}/></i></div><strong>{inReview}</strong><small>Pending workflows shown</small></Card>
      <Card className="ap-stat"><div><span>Approved</span><i className="ap-stat-icon mint"><CheckCheck size={19}/></i></div><strong>{approved}</strong><small>In loaded records</small></Card>
      <Card className="ap-stat"><div><span>Changes requested</span><i className="ap-stat-icon purple"><Filter size={19}/></i></div><strong>{changes}</strong><small>Awaiting resubmission</small></Card>
    </div>
    <Card className="ap-catalog">
      <SectionTabs tabs={tabs} selected={tab} counts={{'My requests / reviews':mine}}
        onChange={value => {setTab(value as Tab); setSearch('');setStatus('All statuses');setTypeFilter('All types');organizationFilter.reset();}}/>
      {tab === 'Request types' ? <div className="ap-types-content"><div className="ap-types-heading">
        <div><h2>Configurable request types</h2><p className="ui-supporting-text">New versions do not modify existing requests.</p></div>
        {lookups?.canConfigure && <Button variant="primary" icon={<Plus size={16}/>} onClick={() => setTypeEditor('new')}>New request type</Button>}</div>
        <div className="ap-types-list">{types.map(t => <button className="ap-type-row" key={t.id}
          onClick={() => lookups?.canConfigure ? setTypeEditor(t) : undefined}>
          <span className="ap-type-icon"><ClipboardList size={20}/></span>
          <span className="ap-type-copy"><strong>{t.name}</strong><span>{t.description}</span>
            <small>{t.code} · Version {t.version} · {t.steps.length} approval levels · {t.beneficiaryRequired ? 'Employee required' : 'Employee optional'}</small></span>
          <Badge tone={t.active ? 'green':'neutral'}>{t.active ? 'Active':'Inactive'}</Badge>
          <ArrowLeftRight size={18}/></button>)}
          {!types.length && <div className="ap-no-results">No request types configured.</div>}</div>
      </div> : <>
        <div className="ap-toolbar">
          <SearchInput className="ap-search" placeholder="Search requests, people, IDs..." aria-label="Search approval requests"
            value={search} onChange={e => setSearch(e.target.value)}/>
          <OrganizationFilters filter={organizationFilter}/><Select className="ap-filter-select" label="Filter status" value={status} options={statuses} onChange={setStatus}/>
          <Select className="ap-filter-select" label="Filter request type" value={typeFilter}
            options={['All types',...types.map(t => t.name)]} onChange={setTypeFilter}/>
          <span className="ap-toolbar-fill"/><Button onClick={() => {setSearch('');setStatus('All statuses');setTypeFilter('All types');organizationFilter.reset();}}>Clear filters</Button>
        </div>
        <div className="ap-table-scroll"><table className="ap-table"><thead><tr><th>REQUEST</th><th>REQUESTER</th><th>TYPE</th>
          <th>SUBMITTED / DUE</th><th>CURRENT STEP</th><th>APPROVAL</th><th>FULFILLMENT</th><th/></tr></thead>
          <tbody>{visible.map(r => <tr key={r.id} role="button" tabIndex={0}
            onClick={() => setDetails(r)} onKeyDown={e => {if (e.key === 'Enter' || e.key === ' ') {e.preventDefault();setDetails(r);}}}>
            <td><strong>{r.title}</strong><small>{r.code} · {money(r.amount)}</small></td>
            <td><div className="ap-person-cell"><span className="ap-live-avatar">{r.requester.trim().split(' ').map(p => p[0]).slice(0,2).join('')}</span>
              <span><strong>{r.requester}</strong><small>{r.branch}{r.beneficiary ? ' · For ' + r.beneficiary : ''}</small></span></div></td>
            <td className="ap-muted-td">{r.type}</td>
            <td><strong>{showDate(r.createdAt)}</strong><small>Due {showDate(r.dueAt)}</small></td>
            <td><strong>Step {Math.min(r.currentStep+1,r.totalSteps)} of {r.totalSteps}</strong>
              <small>Workflow v{r.version}</small></td>
            <td><Badge tone={r.status==='APPROVED'?'green':r.status==='PENDING'?'amber':'neutral'}>{nice(r.status)}</Badge></td>
            <td><Badge tone={r.fulfillmentStatus==='COMPLETED'?'green':r.fulfillmentStatus==='REVIEW_REQUIRED'||r.fulfillmentStatus==='NOT_STARTED'?'amber':'neutral'}>{nice(r.fulfillmentStatus)}</Badge><small>{nice(r.fulfillmentType)}</small></td>
            <td className="ap-row-arrow"><ArrowLeftRight size={18}/></td>
          </tr>)}</tbody></table></div>
        {!visible.length && <div className="ap-no-results"><ClipboardList size={25}/><h3>{loading ? 'Loading requests...' : 'No requests found'}</h3>
          <p className="ui-supporting-text">Try another filter or create your first request.</p></div>}
        <div className="ap-table-footer"><span>{visible.length} shown · {total} accessible request(s){limited ? ' · first 200 loaded' : ''}</span>
          <span>Select a row for decisions, details and timeline</span></div>
      </>}
    </Card>
    {limited && <p className="ap-live-notice ui-supporting-text">The most recent 200 requests are shown. KPIs and exports use only loaded records, not the complete history.</p>}
    {lookups && create && <RequestForm types={types} lookups={lookups} close={() => setCreate(false)} saved={reload}/>}
    {lookups && typeEditor && <TypeForm initial={typeEditor === 'new' ? undefined : typeEditor} lookups={lookups}
      close={() => setTypeEditor(null)} saved={reload}/>}
    {details && lookups && <RequestDetails item={details} lookups={lookups} close={() => setDetails(null)} refresh={reload}/>}
  </div>;
}
