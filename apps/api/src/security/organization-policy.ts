import { BRANCH_MANAGER_PERMISSIONS, canGrantPermission } from './access-policy.js';
import type { Prisma } from '@prisma/client';
/** Store membership and authentication are separate. */
export function canBelongToBranch(roleKey:string,kind:string){return roleKey==='DEPARTMENT_LEAD'?(kind==='OFFICE'||kind==='LEGACY'):kind!=='STORE'||roleKey==='BRANCH_MANAGER'||roleKey==='EMPLOYEE';}
export function canLoginAtBranch(roleKey:string,kind:string,leadDepartmentIds:readonly string[]=[]){return canBelongToBranch(roleKey,kind)&&roleKey!=='EMPLOYEE'&&(roleKey!=='DEPARTMENT_LEAD'||leadDepartmentIds.length>0);}
export const leadAccessInclude={select:{id:true,branchId:true,active:true}} satisfies Prisma.DepartmentFindManyArgs;
type LoginUser={id:string;active:boolean;branchId:string;role:{key:string;active:boolean};branch:{kind:string;code:string;active:boolean};ledDepartments:{id:string;branchId:string;active:boolean}[]};
export function leadDepartments(user:LoginUser){
 if(!user.active||!user.role.active||!user.branch.active||!(user.branch.kind==='OFFICE'||(user.branch.kind==='LEGACY'&&user.branch.code==='HEAD_OFFICE')))return [];
 return user.ledDepartments.filter(d=>d.active&&d.branchId===user.branchId).map(d=>d.id);
}
export function canLoginUser(user:LoginUser){return user.active&&user.role.active&&user.branch.active&&canLoginAtBranch(user.role.key,user.branch.kind,leadDepartments(user));}
export function effectivePermissions(user:LoginUser,grants:string[]){return user.role.key==='EMPLOYEE'?[]:user.role.key==='DEPARTMENT_LEAD'?(leadDepartments(user).length?BRANCH_MANAGER_PERMISSIONS.filter(p=>grants.includes(p)):[]):grants.filter(p=>canGrantPermission(user.role.key,p));}
/** Appointment is the only source of the dedicated role. Preserve independent higher roles. */
export async function syncDepartmentLeadRole(tx:Prisma.TransactionClient,userId:string|null,actorId?:string){
 if(!userId)return;
 const user=await tx.user.findUnique({where:{id:userId},include:{role:true,branch:true,ledDepartments:leadAccessInclude}});
 if(!user||!['EMPLOYEE','DEPARTMENT_LEAD'].includes(user.role.key))return;
 const desired=leadDepartments(user).length?'DEPARTMENT_LEAD':'EMPLOYEE';
 if(desired===user.role.key)return;
 const role=await tx.role.findUniqueOrThrow({where:{key:desired}});
 await tx.user.update({where:{id:userId},data:{roleId:role.id}});
 const now=new Date();
 await tx.session.updateMany({where:{userId,revokedAt:null},data:{revokedAt:now}});
 if(desired==='EMPLOYEE'){
  await tx.accountInvitation.updateMany({where:{userId,usedAt:null},data:{usedAt:now}});
  await tx.userCredential.updateMany({where:{userId},data:{loginDisabled:true}});
 }
 await tx.securityAuditEvent.create({data:{action:'DEPARTMENT_LEAD_ROLE_SYNC',success:true,actorUserId:actorId??null,targetUserId:userId,details:JSON.stringify({before:user.role.key,after:desired})}});
}
