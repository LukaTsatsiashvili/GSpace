import { useEffect, useState, type ReactNode } from 'react';
import { Box, X } from 'lucide-react';
import { Badge, Button, Input, NumberInput, Select, Textarea } from '../components/ui';
import { lockBodyScroll } from '../components/body-scroll-lock';
import { useToast } from '../components/toast';
import { inventoryApi, isLowStock, dateText, locationLabel, measurementUnits, validMeasurementUnit, sanitizeMeasurementUnit, type InventoryData, type InventoryItem, type StorageLocation, type MovementAction } from './inventory-data';

function useInventoryEscape(close:()=>void,disabled=false){
 useEffect(()=>{const unlock=lockBodyScroll();const handler=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!disabled&&!document.querySelector('.ui-select[aria-expanded="true"]')){e.stopImmediatePropagation();close();}};document.addEventListener('keydown',handler);return()=>{document.removeEventListener('keydown',handler);unlock();};},[close,disabled]);
}
function Header({heading,subtitle,close,id}:{heading:string;subtitle:string;close:()=>void;id:string}){
 return <header className="iv-modal-header"><div><Badge tone="blue">INVENTORY</Badge><h2 id={id}>{heading}</h2><p>{subtitle}</p></div><button type="button" className="iv-close" onClick={close} aria-label="Close dialog"><X size={17}/></button></header>;
}
function Field({title,children}:{title:string;children:ReactNode}){return <label className="iv-field"><span>{title}</span>{children}</label>;}
function QuantityField({value,change,unit,min}:{value:string;change:(v:string)=>void;unit:string;min:number}){return <div className="iv-quantity-field"><NumberInput min={min} max={1000000000} step={1} inputMode="numeric" value={value} onChange={e=>change(e.target.value)}/>{unit&&<span className="iv-quantity-unit">{unit}</span>}</div>;}
function Availability({item}:{item:InventoryItem}){return <span className={'iv-availability '+(item.onHand===0?'empty':isLowStock(item)?'low':'ok')}><i/>{item.onHand===0?'Out of stock':isLowStock(item)?'Low stock':'In stock'}</span>;}
type Choice={id:string;label:string};
function Picker({title,value,choices,change,placeholder='Select...'}:{title:string;value:string;choices:Choice[];change:(v:string)=>void;placeholder?:string}){
 const label=(c:Choice)=>choices.filter(x=>x.label===c.label).length>1||c.label===placeholder?c.label+' ['+c.id+']':c.label;
 return <Select label={title} value={choices.find(c=>c.id===value)?label(choices.find(c=>c.id===value)!):placeholder} options={[placeholder,...choices.map(label)]} onChange={v=>change(choices.find(c=>label(c)===v)?.id??'')}/>;
}
export function StorageLocationDrawer({location,items,close}:{location:StorageLocation;items:InventoryItem[];close:()=>void}){
 useInventoryEscape(close);const rows=items.filter(i=>i.locationId===location.id);
 return <div className="iv-overlay iv-side-overlay" onMouseDown={close}><aside className="iv-drawer iv-location-drawer" role="dialog" aria-modal="true" aria-labelledby="iv-location-title" onMouseDown={e=>e.stopPropagation()}>
 <Header id="iv-location-title" heading={location.name} subtitle={locationLabel(location)} close={close}/>
 <div className="iv-drawer-body"><div className="iv-detail-grid"><div><small>Branch</small><strong>{location.branch}</strong></div><div><small>Department</small><strong>{location.department??'Shared'}</strong></div><div><small>Stock records</small><strong>{rows.length}</strong></div><div><small>Low-stock records</small><strong>{rows.filter(isLowStock).length}</strong></div></div>
 <section className="iv-detail-section"><h3>Stock at this location</h3><div className="iv-location-stock-list">{rows.map(item=><div className="iv-location-stock" key={item.id}><span className="iv-stock-box"><Box size={17}/></span><div><strong>{item.name}</strong><small>Current stock: {item.onHand} {item.unit} · Minimum stock: {item.minimum} {item.unit}</small></div><Availability item={item}/></div>)}{!rows.length&&<div className="iv-empty-inline">No stock registered at this location.</div>}</div></section><p className="iv-note">{location.notes||'No notes.'}</p></div>
 <footer className="iv-drawer-footer"><Button onClick={close}>Close</Button></footer></aside></div>;
}
export type DialogMode='location'|'stock'|'RECEIVE'|'ISSUE'|'CORRECT'|'minimum'|'unit';
export function StockItemDrawer({item,close,open}:{item:InventoryItem;close:()=>void;open:(mode:DialogMode,item:InventoryItem)=>void}){
 useInventoryEscape(close);
 return <div className="iv-overlay iv-side-overlay" onMouseDown={close}><aside className="iv-drawer" role="dialog" aria-modal="true" aria-labelledby="iv-item-title" onMouseDown={e=>e.stopPropagation()}>
 <Header id="iv-item-title" heading={item.name} subtitle={item.code} close={close}/>
 <div className="iv-drawer-body"><div className="iv-item-summary"><span className="iv-stock-box"><Box size={19}/></span><div><strong>{item.category}</strong><small>Updated {dateText(item.updated)}</small></div><Availability item={item}/></div>
 <section className="iv-detail-section"><h3>Stock overview</h3><div className="iv-detail-grid"><div><small>Branch</small><strong>{item.branch}</strong></div><div><small>Department</small><strong>{item.department??'Shared'}</strong></div><div><small>Storage location</small><strong>{item.location}</strong></div><div><small>Current Stock</small><strong>{item.onHand} {item.unit}</strong></div><div><small>Minimum Stock</small><strong>{item.minimum} {item.unit}</strong></div><div><small>Unit of Measurement</small><strong>{item.unit}</strong></div></div></section>
 <section className="iv-detail-section"><h3>Stock actions</h3><div className="iv-form-grid"><Button onClick={()=>open('RECEIVE',item)}>Receive stock</Button><Button disabled={item.onHand===0} onClick={()=>open('ISSUE',item)}>Issue consumables</Button><Button onClick={()=>open('CORRECT',item)}>Correct stock</Button><Button onClick={()=>open('minimum',item)}>Set Minimum Stock</Button><Button onClick={()=>open('unit',item)}>Correct Unit</Button></div></section></div>
 <footer className="iv-drawer-footer"><Button onClick={close}>Close</Button></footer></aside></div>;
}
const headings:Record<DialogMode,string>={location:'Add storage location',stock:'Register stock item',RECEIVE:'Receive stock',ISSUE:'Issue consumables',CORRECT:'Correct stock count',minimum:'Set minimum stock',unit:'Correct unit of measurement'};
export function InventoryActionDialog({mode,data,initial,close,saved}:{mode:DialogMode;data:InventoryData;initial?:InventoryItem;close:()=>void;saved:()=>Promise<void>}){
 const toast=useToast();
 const [branchId,setBranchId]=useState(data.branches.length===1?data.branches[0].id:'');
 const [departmentId,setDepartmentId]=useState('');
 const [locationId,setLocationId]=useState(data.locations.length===1?data.locations[0].id:'');
 const [stockId,setStockId]=useState(initial?.id??'');
 const [name,setName]=useState('');const [category,setCategory]=useState('');const [unitChoice,setUnitChoice]=useState(initial&&measurementUnits.some(u=>u.id===initial.unit)?initial.unit:initial?'other':'');const [customUnit,setCustomUnit]=useState(initial&&!measurementUnits.some(u=>u.id===initial.unit)?initial.unit:'');const unit=unitChoice==='other'?customUnit.trim():unitChoice;const [quantity,setQuantity]=useState(mode==='minimum'?String(initial?.minimum??0):mode==='stock'?'0':'');
 const [notes,setNotes]=useState('');const [recipient,setRecipient]=useState('');const [busy,setBusy]=useState(false);const [error,setError]=useState('');
 const [review,setReview]=useState(false);
 useInventoryEscape(close,busy);
 const item=data.stock.find(s=>s.id===stockId);const branch=data.branches.find(b=>b.id===branchId);
 const isMove=mode==='RECEIVE'||mode==='ISSUE'||mode==='CORRECT';
 const people=data.people.filter(p=>item&&p.branchId===item.branchId&&(!item.departmentId||item.departmentId===p.departmentId));
 const departments=data.departments.filter(d=>d.branchId===branchId&&branch?.kind==='OFFICE');
 const eligible=mode==='ISSUE'?data.stock.filter(s=>s.onHand>0):data.stock;
 const n=Number(quantity);
 const next=item?(mode==='RECEIVE'?item.onHand+n:mode==='ISSUE'?item.onHand-n:n):0;
 const validNumber=/^\d+$/.test(quantity)&&Number.isInteger(n)&&n>=0&&n<=1000000000;
 const validPreview=!!item&&validNumber&&next>=0&&next<=1000000000&&(mode==='CORRECT'||n>0)&&next!==item.onHand;
 const unitFields=<><Field title="Unit of Measurement *"><Picker title="Unit of Measurement" value={unitChoice} choices={[...measurementUnits,{id:'other',label:'Other (სხვა)'}]} change={setUnitChoice}/></Field>{unitChoice==='other'&&<Field title="Custom Unit of Measurement *"><Input value={customUnit} onChange={e=>setCustomUnit(sanitizeMeasurementUnit(e.target.value))} placeholder="e.g. ცალი" maxLength={120}/><small className="iv-field-help">Letters and spaces only. Numbers and symbols are not allowed.</small></Field>}</>;
 const minimumHelp=<small className="iv-field-help">Below this quantity, stock is marked Low stock. Enter 0 to disable the minimum threshold; zero stock is still Out of stock.</small>;
 function validate(){
  if(mode==='location')return !branchId||!name.trim()||(data.departmentLead&&!departmentId)?'Select the branch, required department and location name.':'';
  if(mode==='stock'){if(!locationId||!name.trim()||!data.stockCategories.includes(category))return 'Complete the required stock fields.';if(!validMeasurementUnit(unit))return 'Select a measurement unit or enter a custom unit using letters and spaces only.';return validNumber?'':'Enter a nonnegative whole-number minimum.';}
  if(mode==='unit'){if(!item)return 'Select a stock item.';if(!validMeasurementUnit(unit))return 'Choose a valid measurement unit using letters and spaces only.';if(unit===item.unit)return 'Choose a different unit.';return notes.trim()?'':'A correction reason is required.';}
  if(!item||!validNumber)return 'Select a stock item and enter a valid whole-number quantity.';
  if(mode==='minimum')return '';
  if((mode!=='CORRECT'&&n===0)||next<0||next>1000000000||next===item.onHand)return 'Enter a quantity that changes stock without exceeding available stock or the quantity limit.';
  if(mode==='ISSUE'&&!recipient)return 'Select an eligible recipient.';
  return notes.trim()?'':'A reason is required.';
 }
 async function submit(){
  const invalid=validate();if(invalid){setError(invalid);return;}if(!review){setError('');setReview(true);return;}
  setBusy(true);setError('');
  try{if(mode==='location')await inventoryApi.location({branchId,departmentId:departmentId||null,name,notes});
   else if(mode==='stock')await inventoryApi.stock({locationId,name,category,unit,minimum:n});
   else if(mode==='minimum')await inventoryApi.minimum(stockId,n,item!.unit);
   else if(mode==='unit')await inventoryApi.unit(stockId,unit,item!.unit,notes);
   else await inventoryApi.movement(stockId,{action:mode as MovementAction,quantity:n,expectedOnHand:item!.onHand,expectedUnit:item!.unit,reason:notes,recipientId:mode==='ISSUE'?recipient:null});
  }catch(e){setBusy(false);setReview(false);setError(e instanceof Error?e.message:'Inventory action failed');return;}
  toast.success('Inventory updated');close();await saved();
 }
 return <div className="iv-overlay iv-modal-overlay" onMouseDown={()=>{if(!busy)close();}}><section className="iv-modal iv-location-modal" role="dialog" aria-modal="true" aria-labelledby="iv-action-title" onMouseDown={e=>e.stopPropagation()}>
 <Header id="iv-action-title" heading={review?'Review '+headings[mode].toLowerCase():headings[mode]} subtitle={review?'Confirm the details before saving.':'Record an authorized inventory operation.'} close={()=>{if(!busy)close();}}/>
 <div className="iv-modal-body">{review?<><div className="iv-detail-grid"><div><small>Operation</small><strong>{headings[mode]}</strong></div><div><small>{mode==='location'?'Location':mode==='stock'?'Item':'Stock item'}</small><strong>{mode==='location'||mode==='stock'?name:item?.name}</strong></div>{mode==='location'&&<><div><small>Branch</small><strong>{branch?.name}</strong></div><div><small>Department</small><strong>{departments.find(d=>d.id===departmentId)?.name??'Shared'}</strong></div></>}{mode==='stock'&&<><div><small>Location</small><strong>{data.locations.find(l=>l.id===locationId)?.name}</strong></div><div><small>Category / unit</small><strong>{category} / {unit}</strong></div></>}{(mode==='stock'||mode==='minimum')&&<div><small>Minimum Stock</small><strong>{n} {mode==='stock'?unit:item?.unit}</strong></div>}{mode==='stock'&&<div><small>Initial Stock</small><strong>0 {unit}</strong></div>}{mode==='unit'&&<><div><small>Previous Unit</small><strong>{item?.unit}</strong></div><div><small>Corrected Unit</small><strong>{unit}</strong></div><div><small>Current Stock (unchanged)</small><strong>{item?.onHand}</strong></div><div><small>Minimum Stock (unchanged)</small><strong>{item?.minimum}</strong></div></>}{mode==='minimum'&&<div><small>Current Stock (unchanged)</small><strong>{item?.onHand} {item?.unit}</strong></div>}{isMove&&<><div><small>Current Stock</small><strong>{item?.onHand} {item?.unit}</strong></div><div><small>Stock After Operation</small><strong>{next} {item?.unit}</strong></div></>}{mode==='ISSUE'&&<div><small>Recipient</small><strong>{people.find(p=>p.id===recipient)?.fullName}</strong></div>}</div>{notes&&<section className="iv-detail-section"><h3>Reason / notes</h3><p className="iv-preview-text">{notes}</p></section>}</>:<div className="iv-form-grid">
 {mode==='location'&&<><Field title="Branch *"><Picker title="Branch" choices={data.branches.map(b=>({id:b.id,label:b.name+' ('+b.code+')'}))} value={branchId} change={v=>{setBranchId(v);setDepartmentId('');}}/></Field>{branch?.kind==='OFFICE'&&<Field title={data.departmentLead?'Department *':'Department'}><Picker title="Department" choices={departments.map(d=>({id:d.id,label:d.name}))} value={departmentId} change={setDepartmentId} placeholder={data.departmentLead?'Select department...':'Shared location'}/></Field>}<Field title="Location name *"><Input value={name} onChange={e=>setName(e.target.value)} maxLength={120}/></Field><div className="iv-full"><Field title="Notes"><Textarea value={notes} rows={3} onChange={e=>setNotes(e.target.value)} maxLength={2000}/></Field></div></>}
 {mode==='stock'&&<><div className="iv-full"><Field title="Storage location *"><Picker title="Storage location" choices={data.locations.map(l=>({id:l.id,label:locationLabel(l)}))} value={locationId} change={setLocationId}/></Field></div><Field title="Stock item name *"><Input value={name} onChange={e=>setName(e.target.value)} maxLength={120}/></Field><Field title="Category *"><Picker title="Category" value={category} choices={data.stockCategories.map(c=>({id:c,label:c}))} change={setCategory} placeholder="Select category..."/></Field>{unitFields}<div className="iv-full"><Field title="Minimum Stock *"><QuantityField value={quantity} change={setQuantity} unit={unit} min={0}/>{minimumHelp}</Field></div><p className="iv-note iv-full">Initial Stock: 0 {unit}. Use Receive Stock to record initial quantities.</p></>}
 {(isMove||mode==='minimum'||mode==='unit')&&<><div className="iv-full"><Field title="Stock item *"><Picker title="Stock item" choices={eligible.map(s=>({id:s.id,label:s.code+' · '+s.name+' · '+s.branch+' / '+s.location}))} value={stockId} change={v=>{setStockId(v);setRecipient('');if(mode==='minimum')setQuantity(String(data.stock.find(s=>s.id===v)?.minimum??0));if(mode==='unit'){const old=data.stock.find(s=>s.id===v)?.unit??'';const standard=measurementUnits.some(u=>u.id===old);setUnitChoice(standard?old:'other');setCustomUnit(standard?'':old);}}}/></Field></div>{item&&<div className="iv-detail-grid iv-full"><div><small>Current Stock</small><strong>{item.onHand} {item.unit}</strong></div><div><small>Minimum Stock</small><strong>{item.minimum} {item.unit}</strong></div></div>}{mode==='unit'?<>{unitFields}<p className="iv-note iv-full">Correct a mislabeled unit only. This does not convert quantities or change the minimum, current stock, or recorded movement history.</p></>:<Field title={mode==='CORRECT'?'Actual Counted Quantity *':mode==='minimum'?'New Minimum Stock *':mode==='RECEIVE'?'Quantity to Receive *':'Quantity to Issue *'}><QuantityField min={mode==='CORRECT'||mode==='minimum'?0:1} value={quantity} change={setQuantity} unit={item?.unit??''}/>{mode==='minimum'&&minimumHelp}</Field>}{isMove&&validPreview&&<div className="iv-detail-grid iv-full iv-stock-preview"><div><small>{mode==='RECEIVE'?'Stock After Receipt':mode==='ISSUE'?'Stock After Issue':'Stock After Correction'}</small><strong>{next} {item?.unit}</strong></div><div><small>Stock Status After Operation</small><strong>{next===0?'Out of stock':next<(item?.minimum??0)?'Low stock':'In stock'}</strong></div></div>}{mode==='minimum'&&item&&validNumber&&<div className="iv-detail-grid iv-full iv-stock-preview"><div><small>Current Stock (unchanged)</small><strong>{item.onHand} {item.unit}</strong></div><div><small>Stock Status After Change</small><strong>{item.onHand===0?'Out of stock':item.onHand<n?'Low stock':'In stock'}</strong></div></div>}{mode==='ISSUE'&&<Field title="Recipient *"><Picker title="Recipient" value={recipient} choices={people.map(p=>({id:p.id,label:p.fullName}))} change={setRecipient}/></Field>}{(isMove||mode==='unit')&&<div className="iv-full"><Field title="Reason *"><Textarea rows={3} value={notes} onChange={e=>setNotes(e.target.value)} maxLength={2000}/></Field></div>}</>}
 </div>}{error&&<p className="iv-validation" role="alert">{error}</p>}</div>
 <footer className="iv-modal-footer"><Button disabled={busy} onClick={()=>review?setReview(false):close()}>{review?'Back to edit':'Cancel'}</Button><Button variant="primary" disabled={busy} onClick={()=>void submit()}>{busy?'Saving...':review?'Confirm and save':'Review'}</Button></footer>
 </section></div>;
}
