export type LicenseStatus='Active'|'Renewal soon'|'Expired'|'Scheduled';
export type LicenseModel='Individual'|'Multi-user'|'Device-bound';
export type Billing='Monthly'|'Quarterly'|'Yearly'|'Custom'|'One-time';
export type Currency='USD'|'EUR'|'GEL';
export type LicenseTab='All licenses'|'Renewals'|'Seat allocations'|'Expenses';
export type Seat={id:string;targetId:string;targetName:string;assignedAt:string;releasedAt:string|null};
export type LicenseRecord={id:string;code:string;name:string;vendor:string;edition:string;model:LicenseModel;assigned:number;total:number;amount:string;currency:Currency;billing:Billing;start:string;renewal:string|null;autoRenew:boolean;owner:string;ownerId:string;ownerNeedsReview:boolean;branchId:string;branch:string;departmentId:string|null;department:string|null;status:LicenseStatus;updated:string;activeScope:boolean;seats:Seat[]};
export type Person={id:string;fullName:string;branchId:string;departmentId:string|null};
export type Device={id:string;name:string;assetCode:string;branchId:string;departmentId:string|null;canAllocate:boolean};
export type LicenseOwner=Person & {global:boolean;departmentIds:string[]|null};
export type LicenseData={licenses:LicenseRecord[];branches:{id:string;name:string;code:string}[];departments:{id:string;name:string;branchId:string}[];people:Person[];owners:LicenseOwner[];devices:Device[];departmentLead:boolean;canExport:boolean};
export const licenseTabs:LicenseTab[]=['All licenses','Renewals','Seat allocations','Expenses'];
export const billingOptions:Billing[]=['Monthly','Quarterly','Yearly','Custom','One-time'];
export const currencyText=(amount:string|number,currency:string)=>new Intl.NumberFormat('en-US',{style:'currency',currency,maximumFractionDigits:2}).format(Number(amount));
export const inLocation=(x:{branchId:string;departmentId:string|null},branchId:string,departmentId:string|null)=>x.branchId===branchId&&(!departmentId||x.departmentId===departmentId);
export function forecast(rows:LicenseRecord[]){const totals:Record<Currency,number>={GEL:0,USD:0,EUR:0};for(const l of rows){const multiplier=l.billing==='Monthly'?12:l.billing==='Quarterly'?4:l.billing==='Yearly'?1:0;if(l.status!=='Expired'&&l.status!=='Scheduled'&&l.activeScope)totals[l.currency]+=Number(l.amount)*multiplier;}return Object.entries(totals).filter(([,amount])=>amount>0).map(([currency,amount])=>currencyText(amount,currency)).join(' / ')||'—';}
async function request(path:string,body?:object){const headers:Record<string,string>={};if(body!==undefined){const csrf=await fetch('/api/v1/auth/csrf',{credentials:'same-origin',cache:'no-store'});if(!csrf.ok)throw Error('Secure request failed');headers['X-CSRF-Token']=(await csrf.json()).csrfToken;headers['Content-Type']='application/json';}
 const r=await fetch('/api/v1/licenses'+path,{credentials:'same-origin',cache:'no-store',method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
 if(!r.ok)throw Error((await r.json().catch(()=>({}))).error?.message||'License request failed');return r;}
export const licenseApi={
 list:async():Promise<LicenseData>=>(await request('/')).json(),
 create:async(body:object)=>(await request('/',body)).json(),
 settings:async(id:string,body:object)=>(await request('/'+id+'/settings',body)).json(),
 assign:async(id:string,targetId:string,purpose:string,reference:string,confirmed:boolean)=>(await request('/'+id+'/seats',{targetId,purpose,reference,confirmed})).json(),
 release:async(id:string,seatId:string,reason:string,confirmed:boolean)=>(await request('/'+id+'/seats/'+seatId+'/release',{reason,confirmed})).json(),
 export:async(ids:string[])=>{const r=await request('/export',{ids});const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download='gspace-licenses.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
};