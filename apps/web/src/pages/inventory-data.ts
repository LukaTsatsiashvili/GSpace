export type InventoryTab = 'Stock overview' | 'Locations' | 'Movement history';
export type InventoryItem = {id:string;code:string;name:string;category:string;unit:string;onHand:number;minimum:number;hasMovements:boolean;locationId:string;location:string;branchId:string;branch:string;departmentId:string|null;department:string|null;updated:string};
export type StorageLocation = {id:string;name:string;notes:string;branchId:string;branch:string;departmentId:string|null;department:string|null};
export type MovementAction = 'RECEIVE'|'ISSUE'|'CORRECT'|'RETURN';
export type StockMovement = {id:string;date:string;action:MovementAction;item:string;code:string;stockId:string;branchId:string;branch:string;department:string|null;location:string;performer:string;recipient:string|null;context:string;originalIssueId:string|null;quantity:number;unit:string;before:number;after:number};
export type InventoryData = {stockCategories:string[];stock:InventoryItem[];locations:StorageLocation[];movements:StockMovement[];totalMovements:number;issues:number;branches:{id:string;name:string;code:string;kind:string}[];departments:{id:string;name:string;branchId:string}[];people:{id:string;fullName:string;branchId:string;departmentId:string|null}[];departmentLead:boolean;canExport:boolean};
export const measurementUnits=[{id:'pcs',label:'Piece (ცალი)'},{id:'m',label:'Meter (მეტრი)'},{id:'roll',label:'Roll (რულონი)'},{id:'pack',label:'Pack (შეკვრა)'},{id:'box',label:'Box (ყუთი)'},{id:'set',label:'Set (კომპლექტი)'},{id:'kg',label:'Kilogram (კილოგრამი)'},{id:'l',label:'Liter (ლიტრი)'}] as const;
export const validMeasurementUnit=(unit:string)=>unit.trim().length<=120&&/^\p{L}[\p{L}\p{M} ]*$/u.test(unit.trim());
export const sanitizeMeasurementUnit=(value:string)=>value.replace(/[^\p{L}\p{M} ]/gu,'');
export const isLowStock = (item:InventoryItem) => item.onHand===0 || item.onHand<item.minimum;
export const actionLabel:Record<MovementAction,string>={RECEIVE:'Stock received',ISSUE:'Consumables issued',CORRECT:'Stock corrected',RETURN:'Usable stock returned'};
export const dateText=(date:string)=>new Date(date).toLocaleString();
export const locationLabel=(l:StorageLocation)=>l.branch+(l.department?' / '+l.department:'')+' / '+l.name;
async function request(path:string,body?:object){
 const headers:Record<string,string>={};
 if(body!==undefined){const csrf=await fetch('/api/v1/auth/csrf',{credentials:'same-origin',cache:'no-store'});if(!csrf.ok)throw Error('Secure request failed');headers['X-CSRF-Token']=(await csrf.json()).csrfToken;headers['Content-Type']='application/json';}
 const r=await fetch('/api/v1/inventory'+path,{credentials:'same-origin',cache:'no-store',method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
 if(!r.ok)throw Error((await r.json().catch(()=>({}))).error?.message||'Inventory request failed');return r;
}
export type ReturnableIssue={id:string;date:string;recipient:string|null;unit:string;issued:number;remaining:number};
export const inventoryApi={
 list:async():Promise<InventoryData>=>(await request('/')).json(),
 location:async(body:object)=>(await request('/locations',body)).json(),
 stock:async(body:object)=>(await request('/stock',body)).json(),
 movement:async(id:string,body:object)=>(await request('/stock/'+id+'/movements',body)).json(),
 minimum:async(id:string,minimum:number,expectedUnit:string)=>(await request('/stock/'+id+'/minimum',{minimum,expectedUnit})).json(),
 returnableIssues:async(id:string):Promise<{issues:ReturnableIssue[];limited:boolean}>=>(await request('/stock/'+id+'/returnable-issues')).json(),
 returnStock:async(id:string,body:object)=>(await request('/stock/'+id+'/returns',body)).json(),
 unit:async(id:string,unit:string,expectedUnit:string,reason:string)=>(await request('/stock/'+id+'/unit',{unit,expectedUnit,reason})).json(),
 export:async(type:'stock'|'history',ids:string[])=>{const r=await request('/export',{type,ids});const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download='gspace-inventory-'+type+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
};
