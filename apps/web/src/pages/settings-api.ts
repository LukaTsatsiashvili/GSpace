import { useEffect, useState } from 'react';
export type Defaults={companyName:string;defaultCurrency:'GEL'|'USD'|'EUR';defaultCondition:'Excellent'|'Good'|'Fair'|'Damaged'|'Poor';resourceDocumentMiB:number};
export type Settings=Defaults&{revision:number;licenseReminderDays:number;maintenanceReminderDays:number;sessionHours:number;passwordMinimum:number;updatedAt:string};
export type SettingsResponse={settings:Settings;system:{version:string|null;uptimeSeconds:number;worker:{started:boolean;lastSuccess:string|null;lastFailure:string|null};backup:string;maintenanceMode:string}};
async function json<T>(path:string,init?:RequestInit):Promise<T>{
 const response=await fetch('/api/v1/'+path,{credentials:'same-origin',cache:'no-store',...init});
 if(!response.ok){const body=await response.json().catch(()=>({}));throw Error(body.error?.message||'Unable to load or save settings.');}
 return response.json() as Promise<T>;
}
export const settingsApi={
 get:()=>json<SettingsResponse>('settings'),
 defaults:()=>json<Defaults>('settings/defaults'),
 passwordPolicy:()=>json<{passwordMinimum:number}>('auth/password-policy'),
 save:async(revision:number,changes:Partial<Settings>)=>{
  const {csrfToken}=await json<{csrfToken:string}>('auth/csrf');
  return json<{settings:Settings}>('settings',{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({revision,changes})});
 }
};
export function useSettingsDefaults(){
 const [defaults,setDefaults]=useState<Defaults|null>(null);
 const [error,setError]=useState('');
 useEffect(()=>{let live=true;settingsApi.defaults().then(v=>{if(live)setDefaults(v);}).catch(e=>{if(live)setError(e instanceof Error?e.message:'Settings unavailable');});return()=>{live=false;};},[]);
 return {defaults,error};
}
export function usePasswordMinimum(){
 const [minimum,setMinimum]=useState(6);
 useEffect(()=>{let live=true;settingsApi.passwordPolicy().then(v=>{if(live)setMinimum(v.passwordMinimum);}).catch(()=>{/* server still enforces current policy */});return()=>{live=false;};},[]);
 return minimum;
}
