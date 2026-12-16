import 'dotenv/config';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { app } from '../app.js';
import { db } from '../db.js';
import { hashPassword } from '../security/password.js';
import { seedAccessPolicy, securityPermissionsChanged } from '../security/access-policy.js';

test('session login, CSRF, RBAC directory read and logout', { skip: !process.env.AUTH_INTEGRATION_TEST }, async () => {
  const server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  const base = 'http://127.0.0.1:' + address.port;
  try {
    const unauth = await fetch(base + '/api/v1/auth/me');
    assert.equal(unauth.status, 401);
    assert.equal((await fetch(base+'/api/v1/notifications')).status,401);
    assert.equal((await fetch(base+'/api/v1/overview')).status,401);

    const csrfResponse = await fetch(base + '/api/v1/auth/csrf');
    assert.equal(csrfResponse.status, 200);
    const csrf = await csrfResponse.json() as { csrfToken: string };
    const csrfCookie = csrfResponse.headers.get('set-cookie')?.split(';')[0];
    assert.ok(csrfCookie);

    const noCsrf = await fetch(base + '/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: process.env.BOOTSTRAP_ADMIN_EMAIL, password: process.env.BOOTSTRAP_ADMIN_PASSWORD })
    });
    assert.equal(noCsrf.status, 403);

    const login = await fetch(base + '/api/v1/auth/login', {
      method: 'POST',
      headers: { cookie: csrfCookie, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ email: process.env.BOOTSTRAP_ADMIN_EMAIL, password: process.env.BOOTSTRAP_ADMIN_PASSWORD })
    });
    assert.equal(login.status, 200);
    const sessionCookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.ok(sessionCookie);
    const both = csrfCookie + '; ' + sessionCookie;

    // Global settings: authenticated defaults, admin-only configuration, CSRF,
    // validation, optimistic concurrency, real password policy and audit.
    const settingsPath=base+'/api/v1/settings';
    assert.equal((await fetch(settingsPath)).status,401);
    const settingsRead=await fetch(settingsPath,{headers:{cookie:both}});
    assert.equal(settingsRead.status,200);
    const originalSettings=(await settingsRead.json()).settings;
    const patchSettings=(revision:number,changes:object)=>fetch(settingsPath,{method:'PATCH',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({revision,changes})});
    assert.equal((await fetch(settingsPath,{method:'PATCH',headers:{cookie:both,'content-type':'application/json'},body:JSON.stringify({revision:originalSettings.revision,changes:{passwordMinimum:12}})})).status,403);
    assert.equal((await patchSettings(originalSettings.revision,{passwordMinimum:2})).status,400);
    assert.equal((await patchSettings(originalSettings.revision,{unknown:true})).status,400);
    const changedSettings=await patchSettings(originalSettings.revision,{companyName:'Integration Company',defaultCondition:'Fair',passwordMinimum:12,sessionHours:4,licenseReminderDays:14,maintenanceReminderDays:14,resourceDocumentMiB:1});
    assert.equal(changedSettings.status,200);
    const configured=(await changedSettings.json()).settings;
    try{
      assert.equal(configured.revision,originalSettings.revision+1);
      assert.equal((await fetch(settingsPath+'/defaults',{headers:{cookie:both}}).then(r=>r.json())).defaultCondition,'Fair');
      assert.equal((await fetch(base+'/api/v1/auth/password-policy').then(r=>r.json())).passwordMinimum,12);
      assert.equal((await patchSettings(originalSettings.revision,{companyName:'Stale'})).status,409);
      assert.equal((await fetch(base+'/api/v1/auth/change-password',{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({currentPassword:process.env.BOOTSTRAP_ADMIN_PASSWORD,newPassword:'short123'})})).status,400);
      assert.ok(await db.securityAuditEvent.findFirst({where:{action:'ADMIN_SETTINGS_UPDATED',success:true}}));
      const shortSession=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{cookie:csrfCookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({email:process.env.BOOTSTRAP_ADMIN_EMAIL,password:process.env.BOOTSTRAP_ADMIN_PASSWORD})});
      assert.equal(shortSession.status,200);
      assert.match(shortSession.headers.get('set-cookie')??'',/Max-Age=14400/);
    }finally{
      const {companyName,defaultCurrency,defaultCondition,licenseReminderDays,maintenanceReminderDays,sessionHours,passwordMinimum,resourceDocumentMiB}=originalSettings;
      assert.equal((await patchSettings(configured.revision,{companyName,defaultCurrency,defaultCondition,licenseReminderDays,maintenanceReminderDays,sessionHours,passwordMinimum,resourceDocumentMiB})).status,200);
    }
    const me = await fetch(base + '/api/v1/auth/me', { headers: { cookie: both } });
    assert.equal(me.status, 200);
    const data = await me.json() as { user: { role: { key: string; permissions: string[] } } };
    assert.equal(data.user.role.key, 'SYSTEM_ADMIN');
    assert.ok(data.user.role.permissions.includes('users.manage'));
    const overview=await fetch(base+'/api/v1/overview',{headers:{cookie:both}});
    assert.equal(overview.status,200);
    const dashboard=await overview.json() as {counts:{total:number;assigned:number;available:number;active:number;retired:number;inTransfer:number;inMaintenance:number};trend:{month:string;value:number}[];assets:{status:string}[];activity:unknown[]};
    assert.equal(dashboard.counts.total,await db.resource.count());
    assert.equal(dashboard.counts.assigned,await db.resource.count({where:{status:'ASSIGNED'}}));
    assert.equal(dashboard.counts.available,await db.resource.count({where:{status:'AVAILABLE'}}));
    assert.equal(dashboard.counts.active,dashboard.counts.total-dashboard.counts.retired);
    assert.equal(dashboard.counts.active,dashboard.counts.assigned+dashboard.counts.available+dashboard.counts.inTransfer+dashboard.counts.inMaintenance);
    assert.equal(dashboard.trend.length,12);
    assert.ok(dashboard.assets.length<=8);
    assert.ok(Array.isArray(dashboard.activity));
    assert.equal((await fetch(base+'/api/v1/overview?status=INVALID',{headers:{cookie:both}})).status,400);

    const directory = await fetch(base + '/api/v1/admin/users', { headers: { cookie: both } });
    assert.equal(directory.status, 200);
    const directoryData = await directory.json() as { users: unknown[] };
    assert.equal(directoryData.users.length, 1);


    // Audit MVP: live canonical rows, safe projection, permissions and exports.
    assert.equal((await fetch(base+'/api/v1/audit/events?category=business')).status,401);
    const auditHeaders={cookie:both};
    const auditFixture=await db.securityAuditEvent.create({data:{
      action:'RESOURCE_UPDATED',success:true,subjectHash:'private-audit-subject-fixture',
      details:JSON.stringify({assetCode:'AST-AUDIT-FIXTURE',before:{condition:'Good',purchasePrice:1200,password:'private-audit-password-fixture'},after:{condition:'Damaged',purchasePrice:1500},token:'private-audit-token-fixture'})
    }});
    const auditList=await fetch(base+'/api/v1/audit/events?category=business&search=AST-AUDIT-FIXTURE&limit=1', {headers:auditHeaders});
    assert.equal(auditList.status,200);
    const auditBody=await auditList.json() as {rows:{id:string;entity:string}[];total:number};
    assert.equal(auditBody.total,1);
    assert.equal(auditBody.rows[0].id,auditFixture.id);
    assert.equal(auditBody.rows[0].entity,'AST-AUDIT-FIXTURE');
    const auditDetail=await fetch(base+'/api/v1/audit/events/'+auditFixture.id+'?category=business',{headers:auditHeaders});
    assert.equal(auditDetail.status,200);
    const auditDetailText=await auditDetail.text();
    assert.match(auditDetailText,/"condition":"Good"/);
    assert.match(auditDetailText,/"condition":"Damaged"/);
    assert.doesNotMatch(auditDetailText,/private-audit-|purchasePrice/);
    assert.equal((await fetch(base+'/api/v1/audit/events/'+auditFixture.id+'?category=security',{headers:auditHeaders})).status,404);
    assert.equal((await fetch(base+'/api/v1/audit/events?category=business&limit=101',{headers:auditHeaders})).status,400);
    const auditExport=await fetch(base+'/api/v1/audit/export',{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({category:'business',id:auditFixture.id})});
    assert.equal(auditExport.status,200);
    assert.match(await auditExport.text(),/AST-AUDIT-FIXTURE/);
    assert.ok(await db.securityAuditEvent.count({where:{action:'AUDIT_EXPORTED'}}));
    const diagnosticFixture=await db.diagnosticEvent.create({data:{requestId:'audit-fixture-request',service:'API',operation:'GET /api/v1/resources',errorCode:'HTTP_500',severity:'Critical',statusCode:500,durationMs:10}});
    const diagnosticList=await fetch(base+'/api/v1/audit/events?category=diagnostics&search=audit-fixture-request',{headers:auditHeaders});
    assert.equal(diagnosticList.status,200);
    const diagnosticBody=await diagnosticList.json() as {rows:{id:string}[]};
    assert.equal(diagnosticBody.rows[0].id,diagnosticFixture.id);
    assert.equal((await fetch(base+'/api/v1/audit/health',{headers:auditHeaders})).status,200);
    assert.equal((await fetch(base+'/api/v1/audit/retention',{headers:auditHeaders})).status,200);
    assert.equal((await fetch(base+'/api/v1/audit/options?category=business',{headers:auditHeaders})).status,200);

    const roles = await fetch(base + '/api/v1/admin/roles', { headers: { cookie: both } });
    assert.equal(roles.status, 200);
    const roleData = await roles.json() as { roles: { id: string; code: string; protected: boolean }[] };
    const system = roleData.roles.find(r => r.code === 'SYSTEM_ADMIN');
    assert.ok(system?.protected);
    const roleHeaders={cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken};
    for(const key of ['BRANCH_MANAGER','DEPARTMENT_LEAD','EMPLOYEE']){
      const role=roleData.roles.find(r=>r.code===key);
      assert.ok(role?.protected,key+' definition must be protected');
      const denied=await fetch(base+'/api/v1/admin/roles/'+role.id,{method:'PATCH',headers:roleHeaders,body:JSON.stringify({name:'Unauthorized change',description:'',permissions:['assets.view']})});
      assert.equal(denied.status,403);
    }
    for(const key of ['users.manage','roles.manage','settings.manage']){
      const denied=await fetch(base+'/api/v1/admin/roles',{method:'POST',headers:roleHeaders,body:JSON.stringify({code:'BLOCKED_CUSTOM',name:'Blocked custom role',description:'',permissions:[key]})});
      assert.equal(denied.status,400);
    }
    assert.equal(securityPermissionsChanged(['assets.view'],['assets.view','assets.edit']),false);
    assert.equal(securityPermissionsChanged(['assets.view'],['assets.view','users.manage']),true);
    const companyRole=await db.role.findUniqueOrThrow({where:{key:'COMPANY_ADMIN'}});
    const removed=await db.permission.findUniqueOrThrow({where:{key:'assets.edit'}});
    await db.rolePermission.deleteMany({where:{roleId:companyRole.id,permissionId:removed.id}});
    try{
      await seedAccessPolicy(db);
      assert.equal(await db.rolePermission.count({where:{roleId:companyRole.id,permissionId:removed.id}}),0,'Seed must not restore a removed grant');
    }finally{
      await db.rolePermission.createMany({data:[{roleId:companyRole.id,permissionId:removed.id}],skipDuplicates:true});
    }

    const badRole = await fetch(base + '/api/v1/admin/roles', {
      method: 'POST', headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({
        code: 'TEST_ROLE', name: 'Test Role', description: 'Temporary role',
        permissions: ['permission.does-not-exist']
      })
    });
    assert.equal(badRole.status, 400);

    const createRole = await fetch(base + '/api/v1/admin/roles', {
      method: 'POST', headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({
        code: 'TEST_ROLE', name: 'Test Role', description: 'Temporary role',
        permissions: ['assets.view']
      })
    });
    assert.equal(createRole.status, 201);
    const createdRole = await createRole.json() as { id: string };
    assert.ok(createdRole.id);

    const editRole = await fetch(base + '/api/v1/admin/roles/' + createdRole.id, {
      method: 'PATCH', headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({
        name: 'Test Role Updated', description: 'Changed by admin',
        permissions: ['assets.view', 'assets.edit']
      })
    });
    assert.equal(editRole.status, 200);
    const forbiddenGrant=await fetch(base+'/api/v1/admin/roles/'+createdRole.id,{method:'PATCH',headers:roleHeaders,body:JSON.stringify({name:'Test Role Updated',description:'Changed by admin',permissions:['assets.view','users.manage']})});
    assert.equal(forbiddenGrant.status,400);

    const edited = await db.role.findUniqueOrThrow({
      where: { id: createdRole.id }, include: { grants: { include: { permission: true } } }
    });
    assert.equal(edited.name, 'Test Role Updated');
    assert.deepEqual(edited.grants.map(g => g.permission.key).sort(), ['assets.edit', 'assets.view']);

    const protectedEdit = await fetch(base + '/api/v1/admin/roles/' + system.id, {
      method: 'PATCH', headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({
        name: 'Corrupted System Admin', description: 'Unsafe',
        permissions: ['assets.view']
      })
    });
    assert.equal(protectedEdit.status, 403);


    // Store membership: both active and inactive accounts may have only the two retail roles.
    const orgPost=(path:string,body:object)=>fetch(base+'/api/v1/admin/organization'+path,{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify(body)});
    const retailUnit=await orgPost('/groups/businessUnits',{name:'Integration Retail',active:true});
    assert.equal(retailUnit.status,201);const retailUnitId=(await retailUnit.json() as {id:string}).id;
    const retailBrand=await orgPost('/groups/brands',{name:'Integration Brand',active:true});
    assert.equal(retailBrand.status,201);const retailBrandId=(await retailBrand.json() as {id:string}).id;
    const retailStore=await orgPost('/branches',{name:'Integration Store',code:'INTEGRATION_STORE',city:'Tbilisi',managerId:null,active:true,kind:'STORE',businessUnitId:retailUnitId,brandId:retailBrandId});
    assert.equal(retailStore.status,201);const retailStoreId=(await retailStore.json() as {id:string}).id;
    assert.equal((await orgPost('/departments',{name:'Invalid store department',branchId:retailStoreId,leadUserId:null,active:true})).status,400);
    const forbiddenStoreUser=await fetch(base+'/api/v1/admin/users',{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({name:'Invalid Store Account',email:'invalid-store@example.test',roleId:createdRole.id,branchId:retailStoreId,departmentId:null,active:false})});
    assert.equal(forbiddenStoreUser.status,403);
    const storeEmployeeRole=await db.role.findUniqueOrThrow({where:{key:'EMPLOYEE'}});
    const storeEmployee=await fetch(base+'/api/v1/admin/users',{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({name:'Store Employee Test',email:'store-employee-test@example.test',roleId:storeEmployeeRole.id,branchId:retailStoreId,departmentId:null,active:true})});
    assert.equal(storeEmployee.status,201);
    const storeEmployeeData=await storeEmployee.json() as {userId:string;activationPath:string|null};
    assert.equal(storeEmployeeData.activationPath,null);
    const appointedRole=await db.role.findUniqueOrThrow({where:{key:'BRANCH_MANAGER'}});
    const directManager=await fetch(base+'/api/v1/admin/users',{method:'POST',headers:roleHeaders,body:JSON.stringify({name:'Forbidden direct manager',email:'direct-manager@example.test',roleId:appointedRole.id,branchId:retailStoreId,departmentId:null,active:true})});
    assert.equal(directManager.status,403);
    assert.equal((await fetch(base+'/api/v1/admin/users/'+storeEmployeeData.userId,{method:'PATCH',headers:roleHeaders,body:JSON.stringify({roleId:appointedRole.id})})).status,403);
    const appoint=(managerId:string|null)=>fetch(base+'/api/v1/admin/organization/branches/'+retailStoreId,{method:'PATCH',headers:roleHeaders,body:JSON.stringify({name:'Integration Store',city:'Tbilisi',kind:'STORE',businessUnitId:retailUnitId,brandId:retailBrandId,managerId,active:true})});
    assert.equal((await appoint(storeEmployeeData.userId)).status,200);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:storeEmployeeData.userId},include:{role:true}})).role.key,'BRANCH_MANAGER');
    const appointedPassword='Appointment regression password 2026';
    const issueManagerLink=()=>fetch(base+'/api/v1/admin/users/'+storeEmployeeData.userId+'/reset-password',{method:'POST',headers:roleHeaders,body:JSON.stringify({reason:'Official store manager appointment'})});
    const managerLink=await issueManagerLink();assert.equal(managerLink.status,200);
    const managerToken=decodeURIComponent((await managerLink.json() as {activationPath:string}).activationPath.split('#activate=')[1]);
    const activateManager=(token:string)=>fetch(base+'/api/v1/auth/activate',{method:'POST',headers:{cookie:csrfCookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({token,password:appointedPassword})});
    assert.equal((await activateManager(managerToken)).status,204);
    const loginAppointed=()=>fetch(base+'/api/v1/auth/login',{method:'POST',headers:{cookie:csrfCookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({email:'store-employee-test@example.test',password:appointedPassword})});
    const appointedLogin=await loginAppointed();assert.equal(appointedLogin.status,200);
    const appointedCookie=csrfCookie+'; '+appointedLogin.headers.get('set-cookie')?.split(';')[0];
    assert.equal((await appoint(null)).status,200);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:storeEmployeeData.userId},include:{role:true}})).role.key,'EMPLOYEE');
    assert.equal((await fetch(base+'/api/v1/auth/me',{headers:{cookie:appointedCookie}})).status,401);
    assert.equal((await loginAppointed()).status,401);
    assert.equal((await appoint(storeEmployeeData.userId)).status,200);
    assert.equal((await loginAppointed()).status,401,'Reappointment must not revive old credentials');
    const outstanding=await issueManagerLink();assert.equal(outstanding.status,200);
    const pendingManagerToken=decodeURIComponent((await outstanding.json() as {activationPath:string}).activationPath.split('#activate=')[1]);
    assert.equal((await appoint(null)).status,200);
    assert.equal((await activateManager(pendingManagerToken)).status,400);
    const orgDirectory=await fetch(base+'/api/v1/organization',{headers:{cookie:both}});
    assert.equal(orgDirectory.status,200);assert.ok((await orgDirectory.json() as {branches:{id:string}[]}).branches.some(b=>b.id===retailStoreId));
    // Branch and department CRUD: actual database writes and cross-branch safeguards.

    // Resources: authenticated real CRUD, unique Asset IDs, documents, custom fields and bulk registration.
    const resourceApi = (path: string, method: 'POST' | 'PATCH' | 'DELETE', body: object) =>
      fetch(base + '/api/v1/resources' + path, {
        method, headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
        body: JSON.stringify(body)
      });
    assert.equal((await fetch(base + '/api/v1/resources')).status, 401);
    const resourceCatalog = await fetch(base + '/api/v1/resources/catalog', { headers: { cookie: both } });
    assert.equal(resourceCatalog.status, 200);
    const catalogData = await resourceCatalog.json() as {
      categories: { name: string }[]; branches: { id: string; name: string }[]
    };
    assert.ok(catalogData.categories.some(value => value.name === 'Laptop'));
    const resourceBranchId = catalogData.branches.find(value => value.name === 'Head Office')?.id;
    assert.ok(resourceBranchId);
    const resourceTemplate = {
      name: 'Integration Test Laptop', category: 'Laptop', branchId: resourceBranchId,
      resourceType: 'Physical Asset', condition: 'Good', status: 'AVAILABLE',
      location: 'IT Office', serialNumber: 'INTEGRATION-123', description: 'Created by integration test',
      warrantyEnd: '2028-05-02', purchaseDate: '2026-10-20',
      purchasePrice: 1300.5, currency: 'GEL', supplier: 'Test Supplier',
      usefulLifeMonths: 36, residualValue: 100, customFields: { processor: 'Intel i7' }
    };
    const uploadPolicy=await db.systemSettings.findUniqueOrThrow({where:{id:'global'}});
    const narrowUpload=await patchSettings(uploadPolicy.revision,{resourceDocumentMiB:1});
    assert.equal(narrowUpload.status,200);
    const narrowRevision=(await narrowUpload.json()).settings.revision;
    try {
      const largeDocument={filename:'too-large.txt',mimeType:'text/plain',base64:Buffer.alloc(1024*1024+1,65).toString('base64')};
      assert.equal((await resourceApi('/','POST',{...resourceTemplate,documents:[largeDocument]})).status,413);
    } finally {
      assert.equal((await patchSettings(narrowRevision,{resourceDocumentMiB:uploadPolicy.resourceDocumentMiB})).status,200);
    }
    const badResource = await resourceApi('/', 'POST', {
      ...resourceTemplate, name: '', documents: []
    });
    assert.equal(badResource.status, 400);
    const createdResource = await resourceApi('/', 'POST', {
      ...resourceTemplate, documents: [{ filename: 'invoice.pdf', mimeType: 'application/pdf',
        base64: Buffer.from('%PDF-1.7\nintegration test document').toString('base64') }]
    });
    assert.equal(createdResource.status, 201);
    const createdAsset = await createdResource.json() as { id: string; assetCode: string };
    assert.match(createdAsset.assetCode, /^AST-\d+$/);
    const stored = await db.resource.findUniqueOrThrow({ where: { id: createdAsset.id },
      include: { documents: true } });
    assert.equal(stored.name, resourceTemplate.name);
    assert.equal(stored.purchasePrice?.toString(), '1300.5');
    assert.equal(stored.documents.length, 1);
    const readResource = await fetch(base + '/api/v1/resources/' + createdAsset.id, {
      headers: { cookie: both }
    });
    assert.equal(readResource.status, 200);
    const readDetails = await readResource.json() as {
      resource: { documents: { id: string }[]; purchasePrice?: string }
    };
    assert.equal(readDetails.resource.purchasePrice, '1300.5');
    const doc = await fetch(base + '/api/v1/resources/' + createdAsset.id +
      '/documents/' + readDetails.resource.documents[0].id, { headers: { cookie: both } });
    assert.equal(doc.status, 200);
    assert.match(await doc.text(), /^%PDF-1.7/);


    // An existing asset accepts late attachments without a full edit or changes to its metadata.
    const lateFile = {
      filename: 'გარანტია.pdf', mimeType: 'application/pdf',
      base64: Buffer.from('%PDF-1.7\nextra warranty').toString('base64')
    };
    const missingCsrf = await fetch(base + '/api/v1/resources/' +
      createdAsset.id + '/documents', {
      method: 'POST', headers: { cookie: both, 'content-type': 'application/json' },
      body: JSON.stringify({ documents: [lateFile] })
    });
    assert.equal(missingCsrf.status, 403);

    const tooManyInBatch = await resourceApi('/' + createdAsset.id + '/documents', 'POST', {
      documents: Array.from({ length: 5 }, () => lateFile)
    });
    assert.equal(tooManyInBatch.status, 400);

    const lateUpload = await resourceApi('/' + createdAsset.id + '/documents', 'POST', {
      documents: [lateFile]
    });
    assert.equal(lateUpload.status, 201);
    const lateResult = await lateUpload.json() as {
      resource: { documents: { id: string; filename: string }[] }
    };
    assert.equal(lateResult.resource.documents.length, 2);
    const extraFile = lateResult.resource.documents.find(x => x.filename === lateFile.filename);
    assert.ok(extraFile);
    const downloadedExtra = await fetch(base + '/api/v1/resources/' + createdAsset.id +
      '/documents/' + extraFile.id, { headers: { cookie: both } });
    assert.equal(downloadedExtra.status, 200);
    assert.match(await downloadedExtra.text(), /extra warranty/);

    const invalidLate = await resourceApi('/' + createdAsset.id + '/documents', 'POST', {
      documents: [{ filename: 'fake.png', mimeType: 'image/png',
        base64: Buffer.from('%PDF-1.7\nnot PNG').toString('base64') }]
    });
    assert.equal(invalidLate.status, 400);
    const badDelete = await resourceApi('/' + createdAsset.id +
      '/documents/not-a-real-id', 'DELETE', {});
    assert.equal(badDelete.status, 404);
    const removedExtra = await resourceApi('/' + createdAsset.id +
      '/documents/' + extraFile.id, 'DELETE', {});
    assert.equal(removedExtra.status, 200);
    const remainingDocs = await removedExtra.json() as {
      resource: { documents: { id: string }[] }
    };
    assert.equal(remainingDocs.resource.documents.length, 1);
    const missingFile = await fetch(base + '/api/v1/resources/' + createdAsset.id +
      '/documents/' + extraFile.id, { headers: { cookie: both } });
    assert.equal(missingFile.status, 404);
    const auditOfFiles = await db.resourceAuditEvent.findMany({
      where: { resourceId: createdAsset.id,
        action: { in: ['DOCUMENT_ADDED', 'DOCUMENT_DELETED'] } }
    });
    assert.equal(auditOfFiles.length, 2);
    assert.equal(auditOfFiles.some(entry => entry.action === 'DOCUMENT_ADDED'), true);
    assert.equal(auditOfFiles.some(entry => entry.action === 'DOCUMENT_DELETED'), true);

    const lifecycleApi=(assetId:string,body:object)=>resourceApi('/'+assetId+'/lifecycle','POST',body);
    assert.equal((await resourceApi('/','POST',{...resourceTemplate,status:'RETIRED',documents:[]})).status,409);
    assert.equal((await resourceApi('/'+createdAsset.id,'PATCH',{...resourceTemplate,status:'RETIRED'})).status,409);
    assert.equal((await resourceApi('/'+createdAsset.id,'PATCH',{...resourceTemplate,condition:'Damaged'})).status,409);
    assert.equal((await lifecycleApi(createdAsset.id,{action:'retire',reason:'Fixture retirement for lifecycle regression'})).status,200);
    assert.equal((await db.resource.findUniqueOrThrow({ where: { id: createdAsset.id } })).status, 'RETIRED');
    const history = await fetch(base + '/api/v1/resources/' + createdAsset.id + '/audit', {
      headers: { cookie: both }
    });
    assert.equal(history.status, 200);
    const auditData = await history.json() as { events: { action: string }[] };
    assert.ok(auditData.events.some(v => v.action === 'CREATED'));
    assert.ok(auditData.events.some(v => v.action === 'RETIRED'));
    assert.equal((await lifecycleApi(createdAsset.id,{action:'restore',condition:'Good',reason:'Fixture restoration for metadata regression'})).status,200);
    assert.equal((await resourceApi('/'+createdAsset.id,'PATCH',{...resourceTemplate,name:'Integration Test Laptop Updated'})).status,200);

    // Asset Manager is permitted to edit details, never to register new records or read financial data.
    const assetManagerRole = await db.role.findUniqueOrThrow({ where: { key: 'ASSET_MANAGER' } });
    const assetManagerPassword = 'asset-manager-long-passphrase';
    const assetManager = await db.user.create({ data: {
      email: 'resource-test-manager@example.test', fullName: 'Resource Test Manager',
      roleId: assetManagerRole.id, branchId: resourceBranchId,
      credential: { create: { passwordHash: await hashPassword(assetManagerPassword) } }
    } });
    const assetManagerLogin = await fetch(base + '/api/v1/auth/login', {
      method: 'POST', headers: { cookie: csrfCookie, 'content-type': 'application/json',
        'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ email: assetManager.email, password: assetManagerPassword })
    });
    assert.equal(assetManagerLogin.status, 200);
    const assetCookie = assetManagerLogin.headers.get('set-cookie')?.split(';')[0];
    assert.ok(assetCookie);
    const assetHeaders = { cookie: csrfCookie + '; ' + assetCookie };
    const assetView = await fetch(base + '/api/v1/resources/' + createdAsset.id, {
      headers: assetHeaders
    });
    assert.equal(assetView.status, 200);
    const assetViewResult = await assetView.json() as { resource: { purchasePrice?: string } };
    assert.equal(assetViewResult.resource.purchasePrice, undefined);
    const assetEdit = await fetch(base + '/api/v1/resources/' + createdAsset.id, {
      method: 'PATCH', headers: { ...assetHeaders,
        'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({
        ...resourceTemplate, status: 'AVAILABLE', purchasePrice: null, purchaseDate: null,
        supplier: '', usefulLifeMonths: null, residualValue: null, location: 'Asset Manager Edited'
      })
    });
    assert.equal(assetEdit.status, 200);
    assert.equal((await db.resource.findUniqueOrThrow({ where: { id: createdAsset.id } })).purchasePrice?.toString(), '1300.5');
    // Resource editors can attach documents without the asset-creation grant.
    const managerUpload = await fetch(base + '/api/v1/resources/' +
      createdAsset.id + '/documents', {
      method: 'POST',
      headers: { ...assetHeaders, 'content-type': 'application/json',
        'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ documents: [{
        filename: 'editor.pdf', mimeType: 'application/pdf',
        base64: Buffer.from('%PDF-1.7\neditor document').toString('base64')
      }] })
    });
    assert.equal(managerUpload.status, 201);

    const forbiddenCreate = await fetch(base + '/api/v1/resources', {
      method: 'POST', headers: { ...assetHeaders,
        'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ ...resourceTemplate, documents: [] })
    });
    assert.equal(forbiddenCreate.status, 403);
    const forbiddenImport = await fetch(base + '/api/v1/resources/bulk/import', {
      method: 'POST', headers: { cookie: both, 'content-type': 'application/json',
        'x-csrf-token': csrf.csrfToken }, body: JSON.stringify({ resources: [] })
    });
    assert.equal(forbiddenImport.status, 404);


    const bulkTemplate = {
      ...resourceTemplate, name: 'Batch Laptop', serialNumber: undefined,
      purchaseDate: null, purchasePrice: null, supplier: '',
      usefulLifeMonths: null, residualValue: null
    };
    const bulk = await resourceApi('/bulk', 'POST', {
      template: bulkTemplate, quantity: 3
    });
    assert.equal(bulk.status, 201);
    const bulkResult = await bulk.json() as { count: number; firstCode: string; lastCode: string };
    assert.equal(bulkResult.count, 3);
    assert.notEqual(bulkResult.firstCode, createdAsset.assetCode);

    const customCategory = await resourceApi('/categories', 'POST', {
      name: 'Test New Equipment', definitions: [
        { key: 'identification', label: 'Identification', required: true }
      ]
    });
    assert.equal(customCategory.status, 201);
    const categoryId = (await customCategory.json() as { id: string }).id;
    const missingCustom = await resourceApi('/', 'POST', {
      ...resourceTemplate, category: 'Test New Equipment', customFields: {}, documents: []
    });
    assert.equal(missingCustom.status, 400);

    // Identical-item Bulk Create intentionally accepts incomplete required Custom Fields;
    // assets can be completed later through Edit Resource.
    const incompleteBatch = await resourceApi('/bulk', 'POST', {
      template: {
        ...bulkTemplate, category: 'Test New Equipment', customFields: {},
        location: 'Asset Storage'
      },
      quantity: 2
    });
    assert.equal(incompleteBatch.status, 201);
    const incompleteBatchResult = await incompleteBatch.json() as {
      count: number; firstCode: string; lastCode: string
    };
    assert.equal(incompleteBatchResult.count, 2);
    const incompleteResource = await db.resource.findUniqueOrThrow({
      where: { assetCode: incompleteBatchResult.firstCode }
    });
    assert.deepEqual(incompleteResource.customFields, {});
    assert.equal(incompleteResource.category, 'Test New Equipment');
    assert.equal(incompleteResource.status, 'AVAILABLE');

    // Document uploads operate independently of incomplete required custom fields.
    const documentsBeforeSpecifications = await resourceApi(
      '/' + incompleteResource.id + '/documents', 'POST', {
        documents: [{ filename: 'post-registration.pdf', mimeType: 'application/pdf',
          base64: Buffer.from('%PDF-1.7\nuploaded before specifications').toString('base64') }]
      }
    );
    assert.equal(documentsBeforeSpecifications.status, 201);
    const incompletelyRegistered = await documentsBeforeSpecifications.json() as {
      resource: { customFields: Record<string, string>; documents: { filename: string }[] }
    };
    assert.deepEqual(incompletelyRegistered.resource.customFields, {});
    assert.equal(incompletelyRegistered.resource.documents.length, 1);


    const stillRequiredOnEdit = await resourceApi('/' + incompleteResource.id, 'PATCH', {
      ...resourceTemplate, name: 'Completed Later', category: 'Test New Equipment',
      customFields: {}, status: 'AVAILABLE'
    });
    assert.equal(stillRequiredOnEdit.status, 200,'Missing supplemental specifications must not block metadata edits');
    const filledLater = await resourceApi('/' + incompleteResource.id, 'PATCH', {
      ...resourceTemplate, name: 'Completed Later', category: 'Test New Equipment',
      customFields: { identification: 'COMPLETED-EDIT-1' }, status: 'AVAILABLE'
    });
    assert.equal(filledLater.status, 200);
    assert.deepEqual((await db.resource.findUniqueOrThrow({
      where: { id: incompleteResource.id }
    })).customFields, { identification: 'COMPLETED-EDIT-1' });

    // Missing required specs do not waive other field validation or branch security.
    const invalidBulk = await resourceApi('/bulk', 'POST', {
      template: { ...bulkTemplate, category: 'Test New Equipment',
        customFields: {}, condition: 'Invalid condition' }, quantity: 2
    });
    assert.equal(invalidBulk.status, 400);

    const customResource = await resourceApi('/', 'POST', {
      ...resourceTemplate, name: 'Custom Equipment', category: 'Test New Equipment',
      customFields: { identification: 'TEST-RESOURCE-1' }, documents: []
    });
    assert.equal(customResource.status, 201);
    const cannotDisable = await resourceApi('/categories/' + categoryId, 'PATCH', {
      name: 'Test New Equipment', definitions: [
        { key: 'identification', label: 'Identification', required: true }
      ], active: false
    });
    assert.equal(cannotDisable.status, 409);

    const deleted = await resourceApi('/' + createdAsset.id, 'DELETE', {});
    assert.equal(deleted.status, 204);
    assert.equal(await db.resource.findUnique({ where: { id: createdAsset.id } }), null);
    assert.ok((await db.resourceAuditEvent.count({ where: { resourceId: createdAsset.id } })) >= 3);
    const resourceList = await fetch(base + '/api/v1/resources', { headers: { cookie: both } });
    assert.equal(resourceList.status, 200);
    const resourceSummary = await resourceList.json() as { summary: { total: number }; resources: unknown[] };
    assert.ok(resourceSummary.summary.total >= 6);

    const organization = await fetch(base + '/api/v1/admin/organization', { headers: { cookie: both } });
    assert.equal(organization.status, 200);
    const initialOrg = await organization.json() as { branches: { id: string; code: string }[] };
    assert.ok(initialOrg.branches.some(branch => branch.code === 'HEAD_OFFICE'));

    const orgWrite = (path: string, method: 'POST' | 'PATCH', body: object, cookies = both) =>
      fetch(base + '/api/v1/admin/organization' + path, {
        method, headers: { cookie: cookies, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
        body: JSON.stringify(body)
      });
    const createBranch = await orgWrite('/branches', 'POST', {
      name: 'Test Organization Branch', code: 'TEST_ORG_BRANCH',
      city: 'Tbilisi', managerId: null, active: true
    });
    assert.equal(createBranch.status, 201);
    const branchId = (await createBranch.json() as { id: string }).id;
    assert.ok(branchId);
    assert.equal((await db.branch.findUniqueOrThrow({ where: { id: branchId } })).city, 'Tbilisi');

    const duplicate = await orgWrite('/branches', 'POST', {
      name: 'test organization branch', code: 'TEST_ORG_OTHER',
      city: '', managerId: null, active: true
    });
    assert.equal(duplicate.status, 409);

    const createDepartment = await orgWrite('/departments', 'POST', {
      name: 'Support', branchId, leadUserId: null, active: true
    });
    assert.equal(createDepartment.status, 201);
    const departmentId = (await createDepartment.json() as { id: string }).id;
    assert.equal((await db.department.findUniqueOrThrow({ where: { id: departmentId } })).name, 'Support');

    const disableBranchWithDepartment = await orgWrite('/branches/' + branchId, 'PATCH', {
      name: 'Test Organization Branch', city: 'Tbilisi', managerId: null, active: false
    });
    assert.equal(disableBranchWithDepartment.status, 409);

    const employeeRoleForClosure=await db.role.findUniqueOrThrow({where:{key:'EMPLOYEE'}});
    const closureMember=await db.user.create({data:{email:'closure-member@example.test',fullName:'Closure member',roleId:employeeRoleForClosure.id,branchId,departmentId}});
    const closeDepartment=()=>orgWrite('/departments/'+departmentId,'PATCH',{name:'Support',branchId,leadUserId:null,active:false});
    const blockedMember=await closeDepartment();
    assert.equal(blockedMember.status,409);
    assert.match(await blockedMember.text(),/active employees/);
    await db.user.delete({where:{id:closureMember.id}});
    const closureAsset=await db.resource.create({data:{assetCode:'AST-CLOSURE-FIXTURE',name:'Closure fixture',category:'Other',branchId,departmentId,status:'AVAILABLE'}});
    const blockedAsset=await closeDepartment();
    assert.equal(blockedAsset.status,409);
    assert.match(await blockedAsset.text(),/non-retired resources/);
    await db.resource.update({where:{id:closureAsset.id},data:{status:'RETIRED'}});
    assert.equal((await closeDepartment()).status,200,'Retired asset history must not block closure');
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:closureAsset.id}})).status,'RETIRED');
    await db.resource.delete({where:{id:closureAsset.id}});

    const updateDepartment = await orgWrite('/departments/' + departmentId, 'PATCH', {
      name: 'Support Operations', branchId, leadUserId: null, active: false
    });
    assert.equal(updateDepartment.status, 200);
    assert.equal((await db.department.findUniqueOrThrow({ where: { id: departmentId } })).active, false);

    // A user from a different branch cannot be assigned as the department lead.
    const adminIdentity = await db.user.findUniqueOrThrow({
      where: { email: process.env.BOOTSTRAP_ADMIN_EMAIL }
    });
    const invalidLead = await orgWrite('/departments/' + departmentId, 'PATCH', {
      name: 'Support Operations', branchId, leadUserId: adminIdentity.id, active: true
    });
    assert.equal(invalidLead.status, 400);

    const deactivateBranch = await orgWrite('/branches/' + branchId, 'PATCH', {
      name: 'Test Organization Branch', city: 'Tbilisi', managerId: null, active: false
    });
    assert.equal(deactivateBranch.status, 200);
    assert.equal((await db.branch.findUniqueOrThrow({ where: { id: branchId } })).active, false);

    // Employee accounts must not have directory or administration access.
    const employeeRole = await db.role.findUniqueOrThrow({ where: { key: 'EMPLOYEE' } });
    const password = 'Organization integration test passphrase';
    const employee = await db.user.create({
      data: { email: 'test-organization-employee@example.test', fullName: 'Org Test Employee',
        active: true, roleId: employeeRole.id, branchId: adminIdentity.branchId,
        credential: { create: { passwordHash: await hashPassword(password) } } }
    });
    const loginEmployee = await fetch(base + '/api/v1/auth/login', {
      method: 'POST',
      headers: { cookie: csrfCookie, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ email: employee.email, password })
    });
    assert.equal(loginEmployee.status, 401); // Employee is a resource custodian, not an app user.
    const employeeCookies = csrfCookie; // No authenticated employee session exists.
    const createEmployeeDirectory = await fetch(base + '/api/v1/admin/users', {
      method: 'POST', headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({
        name: 'Directory Only Custodian', email: 'no-login-custodian@example.test',
        roleId: employeeRole.id, branchId: adminIdentity.branchId, departmentId: null, active: true
      })
    });
    assert.equal(createEmployeeDirectory.status, 201);
    const directoryRecord = await createEmployeeDirectory.json() as { userId: string; activationPath: string | null };
    assert.equal(directoryRecord.activationPath, null);
    assert.equal((await db.userCredential.findUnique({ where: { userId: directoryRecord.userId } })), null);
    // Persisted assignments: issue, recipient acknowledgement, and verified return.
    const assignmentWrite = (suffix: string, cookies: string, body: object) =>
      fetch(base + '/api/v1/assignments' + suffix, {
        method: 'POST',
        headers: { cookie: cookies, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
        body: JSON.stringify(body)
      });
    assert.equal((await fetch(base + '/api/v1/assignments')).status, 401);
    const peerLookups = await fetch(base + '/api/v1/assignments/lookups', { headers: { cookie: employeeCookies } });
    assert.equal(peerLookups.status, 401);

    // Regression: BranchManager has assignments.manage and a single-branch scope.
    // A Branch lookup must filter by Branch.id, not Resource/User.branchId.
    const scopedRole = await db.role.findUniqueOrThrow({ where: { key: 'BRANCH_MANAGER' } });
    const scopedManager = await db.user.create({
      data: {
        email: 'test-assignment-branch-manager@example.test',
        fullName: 'Assignment Branch Manager', active: true,
        roleId: scopedRole.id, branchId: adminIdentity.branchId,
        credential: { create: { passwordHash: await hashPassword(password) } }
      }
    });
    // Existing legacy head-office appointment is retained until reclassification.
    const unappointedLogin=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{cookie:csrfCookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({email:scopedManager.email,password})});
    assert.equal(unappointedLogin.status,401);
    assert.equal((await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM "NotificationUser" WHERE "id"=${scopedManager.id}`)[0].n,0n);
    await db.branch.update({where:{id:scopedManager.branchId},data:{managerId:scopedManager.id}});
    const managerLogin = await fetch(base + '/api/v1/auth/login', {
      method: 'POST',
      headers: { cookie: csrfCookie, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ email: scopedManager.email, password })
    });
    assert.equal(managerLogin.status, 200);
    assert.equal((await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM "NotificationUser" WHERE "id"=${scopedManager.id}`)[0].n,1n);
    const managerSessionCookie = managerLogin.headers.get('set-cookie')?.split(';')[0];
    assert.ok(managerSessionCookie);
    const managerCookies = csrfCookie + '; ' + managerSessionCookie;
    assert.equal((await fetch(settingsPath,{headers:{cookie:managerCookies}})).status,403);
    assert.equal((await fetch(settingsPath+'/defaults',{headers:{cookie:managerCookies}})).status,200);
    assert.equal((await fetch(settingsPath,{method:'PATCH',headers:{cookie:managerCookies,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({revision:0,changes:{companyName:'Forbidden'}})})).status,403);
    assert.equal((await fetch(base+'/api/v1/audit/events?category=business',{headers:{cookie:managerCookies}})).status,403);
    assert.equal((await fetch(base+'/api/v1/audit/health',{headers:{cookie:managerCookies}})).status,403);
    assert.equal((await fetch(base+'/api/v1/overview',{headers:{cookie:managerCookies}})).status,403);
    const managerLookups = await fetch(base + '/api/v1/assignments/lookups', {
      headers: { cookie: managerCookies }
    });
    assert.equal(managerLookups.status, 200);
    const scopedLookups = await managerLookups.json() as {
      canManage: boolean;
      recipients: { branchId: string }[];
      availableAssets: { branchId: string }[];
      branches: { id: string }[]
    };
    assert.equal(scopedLookups.canManage, true);
    assert.deepEqual(scopedLookups.branches.map(value => value.id), [adminIdentity.branchId]);
    assert.ok(scopedLookups.recipients.every(value => value.branchId === adminIdentity.branchId));
    assert.ok(scopedLookups.availableAssets.every(value => value.branchId === adminIdentity.branchId));
    const deniedIssue = await assignmentWrite('/', employeeCookies, {
      recipientId: employee.id, resourceIds: [incompleteResource.id], dueAt: null, notes: ''
    });
    assert.equal(deniedIssue.status, 401);
    const issueFixture={recipientId:employee.id,resourceIds:[incompleteResource.id],dueAt:null,notes:''};
    await db.resource.update({where:{id:incompleteResource.id},data:{condition:'Damaged'}});
    assert.equal((await assignmentWrite('/',both,issueFixture)).status,409);
    const damagedLookups=await fetch(base+'/api/v1/assignments/lookups',{headers:{cookie:both}});
    assert.ok(!(await damagedLookups.json() as {availableAssets:{id:string}[]}).availableAssets.some(a=>a.id===incompleteResource.id));
    await db.resource.update({where:{id:incompleteResource.id},data:{condition:'Poor'}});
    assert.equal((await assignmentWrite('/',both,issueFixture)).status,400);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:incompleteResource.id}})).status,'AVAILABLE');
    const createdAssignment = await assignmentWrite('/', both, {
      recipientId: employee.id, resourceIds: [incompleteResource.id], dueAt: null, notes: '=1+1 — Inspected and suitable for use'
    });
    assert.equal(createdAssignment.status, 201);
    const assignmentId = (await createdAssignment.json() as { id: string }).id;
    const item = await db.assignmentItem.findFirstOrThrow({ where: { assignmentId } });
    const assignedNow=await db.resource.findUniqueOrThrow({where:{id:incompleteResource.id}});
    const assignedEdit={...resourceTemplate,name:'Assigned metadata updated',category:assignedNow.category,condition:assignedNow.condition,status:'ASSIGNED',branchId:assignedNow.branchId,departmentId:assignedNow.departmentId,location:assignedNow.location,serialNumber:assignedNow.serialNumber,customFields:assignedNow.customFields};
    assert.equal((await resourceApi('/'+assignedNow.id,'PATCH',assignedEdit)).status,200);
    assert.equal((await lifecycleApi(assignedNow.id,{action:'retire',reason:'Attempt while assigned must fail'})).status,409);
    assert.equal((await db.assignmentItem.findUniqueOrThrow({where:{id:item.id}})).status,'PENDING');
    assert.equal((await db.resource.findUniqueOrThrow({ where: { id: incompleteResource.id } })).status, 'ASSIGNED');
    // Resources must reflect the recipient immediately, without inventing acceptance.
    const assignedResource = await fetch(base + '/api/v1/resources/' + incompleteResource.id,
      { headers: { cookie: both } });
    assert.equal(assignedResource.status, 200);
    const assignee = (await assignedResource.json() as {
      resource: { assignedTo: { userId: string; userName: string; itemStatus: string } }
    }).resource.assignedTo;
    assert.equal(assignee.userId, employee.id);
    assert.equal(assignee.itemStatus, 'PENDING');
    const assignedList = await fetch(base + '/api/v1/resources', { headers: { cookie: both } });
    const assignedListData = await assignedList.json() as {
      resources: { id: string; assignedTo: { userId: string } | null }[]
    };
    assert.equal(assignedListData.resources.find(resource => resource.id === incompleteResource.id)?.assignedTo?.userId, employee.id);
    const earlyHistory = await fetch(base + '/api/v1/resources/' + incompleteResource.id + '/assignments',
      { headers: { cookie: both } });
    assert.equal(earlyHistory.status, 200);
    const earlyHistoryData = await earlyHistory.json() as {
      current: { userId: string }; assignments: { assignmentCode: string; status: string }[]
    };
    assert.equal(earlyHistoryData.current.userId, employee.id);
    assert.equal(earlyHistoryData.assignments[0]?.status, 'PENDING');
    assert.equal((await assignmentWrite('/', both, {
      recipientId: employee.id, resourceIds: [incompleteResource.id], dueAt: null, notes: ''
    })).status, 409);
    assert.equal((await assignmentWrite('/' + assignmentId + '/receipt', both, {
      decisions: [{ itemId: item.id, decision: 'ACCEPT', notes: '' }]
    })).status, 403);
    assert.equal((await assignmentWrite('/' + assignmentId + '/receipt', managerCookies, {
      onBehalfOf: true, decisions: [{ itemId: item.id, decision: 'REPORT_ISSUE',
        damageReported: true, notes: 'Damaged item reported' }]
    })).status, 400);
    assert.equal((await assignmentWrite('/' + assignmentId + '/receipt', managerCookies, {
      onBehalfOf: true, decisions: [{ itemId: item.id, decision: 'ACCEPT', notes: 'Short' }]
    })).status, 400);
    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XJioAAAAASUVORK5CYII=';
    assert.equal((await assignmentWrite('/' + assignmentId + '/receipt', managerCookies, {
      onBehalfOf: true, decisions: [{ itemId: item.id, decision: 'ACCEPT', notes: 'Manager witnessed physical handover',
        evidence: { filename: 'receipt.png', mimeType: 'image/png', base64: tinyPng } }]
    })).status, 200);
    const witnessedEvent = await db.assignmentEvent.findFirstOrThrow({
      where: { assignmentId, action: 'ACCEPTED' }
    });
    assert.equal((witnessedEvent.details as { confirmationMode: string }).confirmationMode,
      'MANAGER_RECORDED_PHYSICAL_HANDOVER');
    assert.equal((witnessedEvent.details as { recipientId: string }).recipientId, employee.id);
    assert.equal(witnessedEvent.actorId, scopedManager.id);
    assert.equal((await fetch(base + '/api/v1/assignments/' + assignmentId +
      '/items/' + item.id + '/evidence', { headers: { cookie: managerCookies } })).status, 200);
    assert.equal((await assignmentWrite('/' + assignmentId + '/receipt', managerCookies, {
      onBehalfOf: true, decisions: [{ itemId: item.id, decision: 'ACCEPT', notes: 'Duplicate handover record' }]
    })).status, 409);
    assert.equal((await assignmentWrite('/' + assignmentId + '/returns/request', managerCookies, {
      itemIds: [item.id]
    })).status, 200);
    assert.equal((await assignmentWrite('/' + assignmentId + '/returns/verify', employeeCookies, {
      items: [{ itemId: item.id, condition: 'Good' }]
    })).status, 401);
    assert.equal((await assignmentWrite('/' + assignmentId + '/returns/verify', both, {
      items: [{ itemId: item.id, condition: 'Good' }]
    })).status, 200);
    assert.equal((await db.resource.findUniqueOrThrow({ where: { id: incompleteResource.id } })).status, 'AVAILABLE');
    const returnedHistory = await fetch(base + '/api/v1/resources/' + incompleteResource.id + '/assignments',
      { headers: { cookie: both } });
    const returnedResult = await returnedHistory.json() as {
      current: null | { userId: string }; assignments: { status: string }[]
    };
    assert.equal(returnedResult.current, null);
    assert.equal(returnedResult.assignments[0]?.status, 'RETURNED');
    assert.equal((await resourceApi('/' + incompleteResource.id, 'DELETE', {})).status, 409);
    const completed = await fetch(base + '/api/v1/assignments/' + assignmentId,
      { headers: { cookie: both } });
    assert.equal((await completed.json() as { assignment: { status: string } }).assignment.status, 'Completed');

    // Export is real CSV, limited to server-authorized handovers and audited.
    assert.equal((await assignmentWrite('/export', employeeCookies, { ids: [assignmentId] })).status, 401);
    assert.equal((await assignmentWrite('/export', managerCookies, { ids: [assignmentId] })).status, 403);
    assert.equal((await assignmentWrite('/export', both, { ids: [assignmentId, assignmentId] })).status, 400);
    const exportedAssignments = await assignmentWrite('/export', both, { ids: [assignmentId] });
    assert.equal(exportedAssignments.status, 200);
    assert.match(exportedAssignments.headers.get('content-type') ?? '', /text\/csv/);
    const csvText = await exportedAssignments.text();
    assert.match(csvText, /Assignment ID/);
    assert.ok(csvText.includes('=1+1'));
    assert.ok(csvText.includes("'=1+1")); // Excel formula injection is neutralized.
    assert.ok(csvText.includes(incompleteResource.assetCode));
    assert.ok((await db.securityAuditEvent.count({
      where: { action: 'ASSIGNMENTS_EXPORTED', actorUserId: adminIdentity.id }
    })) >= 1);

    // Employee-to-employee transfer retains custody until the new recipient accepts.
    const original = await assignmentWrite('/', both, {
      recipientId: employee.id, resourceIds: [incompleteResource.id], dueAt: null, notes: 'Transfer source'
    });
    assert.equal(original.status, 201);
    const originalId = (await original.json() as { id: string }).id;
    const originalItem = await db.assignmentItem.findFirstOrThrow({ where: { assignmentId: originalId } });
    assert.equal((await assignmentWrite('/' + originalId + '/receipt', managerCookies, {
      onBehalfOf: true,
      decisions: [{ itemId: originalItem.id, decision: 'ACCEPT', notes: 'Manager witnessed transfer source handover' }]
    })).status, 200);
    const beginTransfer = () => assignmentWrite('/' + originalId + '/transfers', both, {
      recipientId: adminIdentity.id, itemIds: [originalItem.id], dueAt: null, notes: 'To colleague'
    });
    const firstTransfer = await beginTransfer();
    assert.equal(firstTransfer.status, 201);
    const transferId = (await firstTransfer.json() as { id: string }).id;
    assert.equal((await db.assignmentItem.findUniqueOrThrow({ where: { id: originalItem.id } })).status, 'TRANSFER_PENDING');
    const transferPendingResource = await fetch(base + '/api/v1/resources/' + incompleteResource.id,
      { headers: { cookie: both } });
    const transferPendingOwner = (await transferPendingResource.json() as {
      resource: { assignedTo: { userId: string; pendingRecipientName: string | null } }
    }).resource.assignedTo;
    assert.equal(transferPendingOwner.userId, employee.id);
    assert.equal(transferPendingOwner.pendingRecipientName, adminIdentity.fullName);
    assert.equal((await fetch(base + '/api/v1/assignments/' + transferId,
      { headers: { cookie: managerCookies } })).status, 200);
    assert.equal((await assignmentWrite('/' + transferId + '/transfers/cancel', managerCookies, {})).status, 200);
    assert.equal((await db.assignmentItem.findUniqueOrThrow({ where: { id: originalItem.id } })).status, 'ACCEPTED');
    const secondTransfer = await beginTransfer();
    assert.equal(secondTransfer.status, 201);
    const secondTransferId = (await secondTransfer.json() as { id: string }).id;
    const nextItem = await db.assignmentItem.findFirstOrThrow({ where: { assignmentId: secondTransferId } });
    assert.equal(await db.notification.count({where:{recipientId:adminIdentity.id,entityId:secondTransferId,activeKey:'receipt'}}),0,'No self-confirmation notification');
    assert.equal((await assignmentWrite('/' + secondTransferId + '/receipt', employeeCookies, {
      decisions: [{ itemId: nextItem.id, decision: 'ACCEPT', notes: '' }]
    })).status, 401);
    assert.equal((await assignmentWrite('/' + secondTransferId + '/receipt', both, {
      decisions: [{ itemId: nextItem.id, decision: 'ACCEPT', notes: '' }]
    })).status, 403);
    assert.equal((await assignmentWrite('/' + secondTransferId + '/receipt', managerCookies, {
      onBehalfOf:true,decisions: [{ itemId: nextItem.id, decision: 'ACCEPT', notes: 'Independent manager witnessed handover' }]
    })).status, 200);
    assert.equal((await db.assignmentItem.findUniqueOrThrow({ where: { id: originalItem.id } })).status, 'TRANSFERRED');
    const acceptedTransferResource = await fetch(base + '/api/v1/resources/' + incompleteResource.id,
      { headers: { cookie: both } });
    const acceptedOwner = (await acceptedTransferResource.json() as {
      resource: { assignedTo: { userId: string; itemStatus: string } }
    }).resource.assignedTo;
    assert.equal(acceptedOwner.userId, adminIdentity.id);
    assert.equal(acceptedOwner.itemStatus, 'ACCEPTED');
    assert.equal((await assignmentWrite('/' + secondTransferId + '/returns/request', both, {
      itemIds: [nextItem.id]
    })).status, 200);
    assert.equal((await assignmentWrite('/' + secondTransferId + '/returns/verify', both, {
      items: [{ itemId: nextItem.id, condition: 'Excellent' }]
    })).status, 200);
    assert.equal((await db.resource.findUniqueOrThrow({ where: { id: incompleteResource.id } })).status, 'AVAILABLE');
    assert.ok((await db.securityAuditEvent.count({ where: { action: 'ASSIGNMENT_TRANSFER_STARTED' } })) >= 1);

    const employeeRead = await fetch(base + '/api/v1/admin/organization', {
      headers: { cookie: employeeCookies }
    });
    assert.equal(employeeRead.status, 401);
    const readOnlyDocumentWrite = await fetch(base + '/api/v1/resources/' +
      createdAsset.id + '/documents', {
      method: 'POST', headers: { cookie: employeeCookies, 'content-type': 'application/json',
        'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ documents: [{ filename: 'test.pdf',
        mimeType: 'application/pdf', base64: Buffer.from('%PDF-1.7\ntest').toString('base64') }] })
    });
    assert.equal(readOnlyDocumentWrite.status, 401);

    const employeeWrite = await orgWrite('/departments', 'POST', {
      name: 'Forbidden Department', branchId: adminIdentity.branchId, leadUserId: null, active: true
    }, employeeCookies);
    assert.equal(employeeWrite.status, 401);

    // Organization leadership follows employee branch changes.
    const headOfficeRecord = await db.branch.findUniqueOrThrow({ where: { code: 'HEAD_OFFICE' } });
    const setManager = await orgWrite('/branches/' + headOfficeRecord.id, 'PATCH', {
      name: headOfficeRecord.name, city: headOfficeRecord.city, managerId: employee.id, active: true
    });
    assert.equal(setManager.status, 400,'No new head-office branch manager appointment');
    const assignLead = await orgWrite('/departments', 'POST', {
      name: 'Employee Leadership Test', branchId: headOfficeRecord.id,
      leadUserId: null, active: true
    });
    assert.equal(assignLead.status, 201);
    const leadDepartmentId = (await assignLead.json() as { id: string }).id;
    await db.user.update({where:{id:employee.id},data:{departmentId:leadDepartmentId}});
    assert.equal((await orgWrite('/departments/'+leadDepartmentId,'PATCH',{
      name:'Employee Leadership Test',branchId:headOfficeRecord.id,leadUserId:employee.id,active:true
    })).status,200);
    const reactivateBranch = await orgWrite('/branches/' + branchId, 'PATCH', {
      name: 'Test Organization Branch', city: 'Tbilisi', managerId: null, active: true
    });
    assert.equal(reactivateBranch.status, 200);
    // Employee location changes must not silently move outstanding custody.
    const moverId=directoryRecord.userId;
    const moveAccount=(body:object)=>fetch(base+'/api/v1/admin/users/'+moverId,{method:'PATCH',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify(body)});
    const custodyIssue=await assignmentWrite('/',both,{recipientId:moverId,resourceIds:[incompleteResource.id],dueAt:null,notes:'Movement guard regression'});
    assert.equal(custodyIssue.status,201);
    const custodyAssignment=(await custodyIssue.json() as {id:string}).id;
    const custodyItem=await db.assignmentItem.findFirstOrThrow({where:{assignmentId:custodyAssignment}});
    assert.equal((await assignmentWrite('/'+custodyAssignment+'/receipt',both,{onBehalfOf:true,decisions:[{itemId:custodyItem.id,decision:'ACCEPT',notes:'Administrator witnessed handover'}]})).status,200);
    const blockedMove=await moveAccount({branchId,departmentId:null});
    assert.equal(blockedMove.status,409);assert.match(await blockedMove.text(),/open resource custody/);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:moverId}})).branchId,adminIdentity.branchId);
    assert.equal((await moveAccount({active:false})).status,200);
    assert.equal((await db.assignmentItem.findUniqueOrThrow({where:{id:custodyItem.id}})).status,'ACCEPTED');
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:incompleteResource.id}})).branchId,adminIdentity.branchId);
    assert.equal((await assignmentWrite('/'+custodyAssignment+'/returns/request',both,{itemIds:[custodyItem.id]})).status,200);
    assert.equal((await assignmentWrite('/'+custodyAssignment+'/returns/verify',both,{items:[{itemId:custodyItem.id,condition:'Excellent'}]})).status,200);
    assert.equal((await moveAccount({branchId,departmentId:null})).status,200);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:moverId}})).active,false);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:incompleteResource.id}})).branchId,adminIdentity.branchId);

    // The resource handover history API must respect the same branch boundary
    // as the resource register and must not leak another branch's personnel.
    const otherBranchCreated = await resourceApi('/', 'POST', {
      ...resourceTemplate, name: 'Second Branch Integration Laptop',
      branchId, serialNumber: 'CROSS-BRANCH-RESOURCE', documents: []
    });
    assert.equal(otherBranchCreated.status, 201);
    const otherBranchResource = await otherBranchCreated.json() as { id: string };
    assert.equal((await fetch(base + '/api/v1/resources/' + otherBranchResource.id + '/assignments',
      { headers: { cookie: managerCookies } })).status, 404);
    assert.equal((await fetch(base + '/api/v1/resources/' + otherBranchResource.id,
      { headers: { cookie: managerCookies } })).status, 404);

    const transferEmployee = await fetch(base + '/api/v1/admin/users/' + employee.id, {
      method: 'PATCH', headers: {
        cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken
      }, body: JSON.stringify({ branchId, departmentId: null })
    });
    assert.equal(transferEmployee.status, 200);
    assert.equal((await db.branch.findUniqueOrThrow({ where: { id: headOfficeRecord.id } })).managerId, scopedManager.id);
    assert.equal((await db.department.findUniqueOrThrow({ where: { id: leadDepartmentId } })).leadUserId, null);
    assert.ok((await db.securityAuditEvent.count({
      where: { action: 'ADMIN_ORGANIZATION_LEADERSHIP_CLEARED', targetUserId: employee.id }
    })) >= 1);

    assert.ok((await db.securityAuditEvent.count({ where: { action: 'ADMIN_BRANCH_CREATED' } })) >= 1);
    assert.ok((await db.securityAuditEvent.count({ where: { action: 'ADMIN_DEPARTMENT_UPDATED' } })) >= 1);


    // Administrator-issued reset link: the same activation endpoint accepts a six-character password.
    const employeeResetDenied = await fetch(base + '/api/v1/admin/users/' + employee.id + '/reset-password', {
      method: 'POST', headers: {
        cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken
      }, body: JSON.stringify({ reason: 'Employee directory records must never gain login access' })
    });
    assert.equal(employeeResetDenied.status, 403);
    const resetTarget = await db.user.create({ data: {
      email: 'credential-reset-test@example.test', fullName: 'Reset Test Account',
      roleId: createdRole.id, branchId: adminIdentity.branchId, active: true,
      credential: { create: { passwordHash: await hashPassword(password) } }
    } });
    const issueReset = await fetch(base + '/api/v1/admin/users/' + resetTarget.id + '/reset-password', {
      method: 'POST', headers: {
        cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken
      }, body: JSON.stringify({ reason: 'Employee requested a password reset.' })
    });
    assert.equal(issueReset.status, 200);
    assert.equal(issueReset.headers.get('cache-control'),'no-store');
    const issuedReset=await issueReset.json() as {activationPath:string;invitation:{kind:string;expiresAt:string}};
    assert.equal(issuedReset.invitation.kind,'RESET');
    assert.ok(Date.parse(issuedReset.invitation.expiresAt)-Date.now()<=15*60*1000);
    const regenerate=await fetch(base+'/api/v1/admin/users/'+resetTarget.id+'/reset-password',{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({reason:'Regenerate a lost reset link'})});
    assert.equal(regenerate.status,200);
    const resetPath=(await regenerate.json() as {activationPath:string}).activationPath;
    const priorToken=new URLSearchParams(issuedReset.activationPath.split('#')[1]).get('activate');
    assert.ok(priorToken);
    assert.equal((await fetch(base+'/api/v1/auth/activate',{method:'POST',headers:{cookie:csrfCookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({token:priorToken,password:'A1bcde'})})).status,400);
    const resetToken = new URLSearchParams(resetPath.split('#')[1]).get('activate');
    assert.ok(resetToken);
    const activatePassword = (passwordValue: string) => fetch(base + '/api/v1/auth/activate', {
      method: 'POST', headers: {
        cookie: csrfCookie, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken
      }, body: JSON.stringify({ token: resetToken, password: passwordValue })
    });
    assert.equal((await activatePassword('12345')).status, 400);
    assert.equal((await activatePassword('A1bcde')).status, 204);
    assert.equal((await activatePassword('A1bcde')).status, 400);

    const loginWith = (passwordValue: string) => fetch(base + '/api/v1/auth/login', {
      method: 'POST', headers: {
        cookie: csrfCookie, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken
      }, body: JSON.stringify({ email: resetTarget.email, password: passwordValue })
    });
    assert.equal((await loginWith(password)).status, 401);
    const shortLogin = await loginWith('A1bcde');
    assert.equal(shortLogin.status, 200);
    const shortCookie = shortLogin.headers.get('set-cookie')?.split(';')[0];
    assert.ok(shortCookie);
    const activeEmployeeCookies = csrfCookie + '; ' + shortCookie;

    // Self-service password change requires the old password, protects against reuse, and revokes sessions.
    const change = (currentPassword: string, newPassword: string) => fetch(base + '/api/v1/auth/change-password', {
      method: 'POST', headers: {
        cookie: activeEmployeeCookies, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken
      }, body: JSON.stringify({ currentPassword, newPassword })
    });
    assert.equal((await change('A1bcde', 'short')).status, 400);
    assert.equal((await change('incorrect', 'A1bcdef')).status, 403);
    assert.equal((await change('A1bcde', 'A1bcde')).status, 400);
    assert.equal((await change('A1bcde', 'A1bcdef')).status, 204);
    assert.equal((await fetch(base + '/api/v1/auth/me', { headers: { cookie: activeEmployeeCookies } })).status, 401);
    assert.equal((await loginWith('A1bcde')).status, 401);
    assert.equal((await loginWith('A1bcdef')).status, 200);
    assert.ok((await db.securityAuditEvent.count({
      where: { action: 'AUTH_PASSWORD_CHANGED', actorUserId: resetTarget.id }
    })) >= 1);



    // Requests & Approvals: manager requests for an employee; office reviewers
    // are allowed to live in another branch, without employee login.
    const approvalWrite = (suffix: string, cookies: string, body: object, method: 'POST' | 'PUT' = 'POST') =>
      fetch(base + '/api/v1/approvals' + suffix, {
        method, headers: { cookie: cookies, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
        body: JSON.stringify(body)
      });
    assert.equal((await fetch(base + '/api/v1/approvals/types')).status, 401);
    // The Employee's directory branch was changed in earlier organization tests.
    const restoreEmployee = await fetch(base + '/api/v1/admin/users/' + employee.id, {
      method: 'PATCH',
      headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ branchId: adminIdentity.branchId, departmentId: null })
    });
    assert.equal(restoreEmployee.status, 200);
    const officeReviewRole = await db.role.findUniqueOrThrow({ where: { key: 'ASSET_MANAGER' } });
    const secondReviewer = await db.user.create({ data: {
      email: 'test-approval-backoffice@example.test', fullName: 'Back Office Reviewer',
      roleId: officeReviewRole.id, branchId, active: true,
      credential: { create: { passwordHash: await hashPassword(password) } }
    } });
    const reviewerLogin = await fetch(base + '/api/v1/auth/login', {
      method: 'POST', headers: { cookie: csrfCookie, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken },
      body: JSON.stringify({ email: secondReviewer.email, password })
    });
    assert.equal(reviewerLogin.status, 200);
    const reviewerSession = reviewerLogin.headers.get('set-cookie')?.split(';')[0];
    assert.ok(reviewerSession);
    const reviewerCookies = csrfCookie + '; ' + reviewerSession;
    const approvalConfig = {
      code: 'CI_APPROVAL', name: 'CI equipment approval', description: 'Back-office workflow',
      active: true, deadlineDays: 3, beneficiaryRequired: true,
      fields: [
        { key: 'justification', label: 'Justification details', type: 'text', required: true },
        { key: 'options', label: 'Equipment options', type: 'multi_select', required: false,
          options: ['Laptop', 'Monitor'] }
      ],
      steps: [
        { mode: 'ANY', targets: [{ kind: 'USER', id: adminIdentity.id }, { kind: 'USER', id: secondReviewer.id }] },
        { mode: 'ALL', targets: [{ kind: 'USER', id: adminIdentity.id }, { kind: 'USER', id: secondReviewer.id }] }
      ]
    };
    assert.equal((await approvalWrite('/types', managerCookies, approvalConfig)).status, 403);
    // A mistakenly granted review permission never overrides Branch Manager exclusion.
    const approvalReviewPermission = await db.permission.findUniqueOrThrow({ where: { key: 'approvals.review' } });
    await db.rolePermission.create({ data: {
      roleId: scopedRole.id, permissionId: approvalReviewPermission.id
    } });
    // Even with an old or misconfigured grant, a Branch Manager cannot approve.
    assert.equal((await approvalWrite('/types', both, {
      ...approvalConfig, steps: [{ mode: 'ANY', targets: [{ kind: 'USER', id: scopedManager.id }] }]
    })).status, 400);
    assert.equal((await approvalWrite('/types', both, {
      ...approvalConfig, steps: [{ mode: 'ANY', targets: [{ kind: 'USER', id: employee.id }] }]
    })).status, 400);
    const approvedType = await approvalWrite('/types', both, {...approvalConfig,fulfillmentType:'RESOURCE_ASSIGNMENT',partialFulfillmentAllowed:true});
    assert.equal(approvedType.status, 201);
    const typeId = (await approvedType.json() as { id: string }).id;
    const lookups = await fetch(base + '/api/v1/approvals/lookups', { headers: { cookie: both } });
    assert.equal(lookups.status, 200);
    const available = await lookups.json() as { users: { id: string }[]; roles: { name: string }[]; employees: { id: string; branchId: string }[] };
    assert.ok(available.users.some(u => u.id === secondReviewer.id));
    assert.ok(!available.users.some(u => u.id === scopedManager.id || u.id === employee.id));
    assert.ok(available.employees.some(e => e.id === employee.id && e.branchId === adminIdentity.branchId));
    const makeApproval = {
      typeId, branchId: adminIdentity.branchId, beneficiaryId: employee.id,
      title: 'New equipment request', reason: 'Business equipment needed', amount: 1250,
      values: { justification: 'Need a monitor', options: ['Monitor'] }
    };
    assert.equal((await approvalWrite('/', managerCookies, {
      ...makeApproval, beneficiaryId: null
    })).status, 400);
    assert.equal((await approvalWrite('/', managerCookies, {
      ...makeApproval, values: { options: ['Monitor'] }
    })).status, 400);
    assert.equal((await approvalWrite('/', managerCookies, {
      ...makeApproval, values: { justification: 'Need a monitor', options: ['Unknown'] }
    })).status, 400);
    const otherBranchEmployee = await db.user.create({ data: {
      email: 'other-branch-employee@example.test', fullName: 'Other Branch Custodian',
      active: true, branchId, roleId: employeeRole.id
    } });
    assert.equal((await approvalWrite('/', managerCookies, {
      ...makeApproval, beneficiaryId: otherBranchEmployee.id
    })).status, 400);
    assert.equal((await approvalWrite('/', employeeCookies, makeApproval)).status, 401);
    const requestCategory=await db.resourceCategory.findUniqueOrThrow({where:{name:'Laptop'}});
    const requestItems=[{categoryId:requestCategory.id,quantity:3,specification:'Business laptop'}];
    assert.equal((await approvalWrite('/',managerCookies,makeApproval)).status,400);
    assert.equal((await approvalWrite('/',managerCookies,{...makeApproval,items:[{...requestItems[0],quantity:0}]})).status,400);
    assert.equal((await approvalWrite('/',managerCookies,{...makeApproval,items:[{...requestItems[0],quantity:1.5}]})).status,400);
    assert.equal((await approvalWrite('/',managerCookies,{...makeApproval,items:[{...requestItems[0],categoryId:employee.id}]})).status,400);
    const availableBeforeRequest=await db.resource.count({where:{status:'AVAILABLE'}});
    const createdApproval = await approvalWrite('/', managerCookies, {...makeApproval,items:requestItems});
    assert.equal(createdApproval.status, 201);
    const approvalCode = (await createdApproval.json() as { code: string }).code;
    const approval = await db.approvalRequest.findUniqueOrThrow({ where: { code: approvalCode } });
    assert.equal(approval.status, 'PENDING');
    assert.equal(await db.resource.count({where:{status:'AVAILABLE'}}),availableBeforeRequest);
    const savedItem=await db.approvalRequestItem.findFirstOrThrow({where:{requestId:approval.id}});assert.equal(savedItem.requestedQuantity,3);assert.equal(savedItem.categoryName,'Laptop');
    const initialDetail=await fetch(base+'/api/v1/approvals/'+approval.id,{headers:{cookie:both}});
    assert.equal((await initialDetail.json() as {request:{fulfillmentStatus:string}}).request.fulfillmentStatus,'AWAITING_APPROVAL');
    assert.equal(approval.beneficiaryId, employee.id);
    const beforeNotice=await db.notification.findFirstOrThrow({where:{recipientId:adminIdentity.id,entityType:'approval',entityId:approval.id,activeKey:'review:0'}});
    const noticeList=await fetch(base+'/api/v1/notifications?limit=50',{headers:{cookie:both}});
    assert.equal(noticeList.status,200);
    assert.ok((await noticeList.json() as {rows:{id:string}[]}).rows.some(n=>n.id===beforeNotice.id));
    const markNotice=(cookie:string,id:string)=>fetch(base+'/api/v1/notifications/read',{method:'POST',headers:{cookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({id})});
    assert.deepEqual(await (await markNotice(managerCookies,beforeNotice.id)).json(),{updated:0,visible:false});
    assert.deepEqual(await (await markNotice(both,beforeNotice.id)).json(),{updated:1,visible:true});
    assert.deepEqual(await (await markNotice(both,beforeNotice.id)).json(),{updated:0,visible:true},'Already-read authorized cards still open');
    assert.ok((await db.notification.findUniqueOrThrow({where:{id:beforeNotice.id}})).readAt);
    assert.equal((await fetch(base+'/api/v1/notifications/read',{method:'POST',headers:{cookie:both,'content-type':'application/json'},body:JSON.stringify({all:true})})).status,403);
    // Manager cannot decide even a request with a back-office workflow.
    assert.equal((await approvalWrite('/' + approval.id + '/decision', managerCookies,
      { decision: 'APPROVED', comment: '' })).status, 403);
    assert.equal((await fetch(base + '/api/v1/approvals/' + approval.id,
      { headers: { cookie: employeeCookies } })).status, 401);
    const approvalDetail = await fetch(base + '/api/v1/approvals/' + approval.id,
      { headers: { cookie: managerCookies } });
    assert.equal(approvalDetail.status, 200);
    assert.equal((await approvalDetail.json() as { request: { beneficiaryId: string } }).request.beneficiaryId, employee.id);
    // First level ANY — reviewer in another branch approves, other reviewer is skipped.
    assert.equal((await approvalWrite('/' + approval.id + '/decision', reviewerCookies,
      { decision: 'APPROVED', comment: 'Approved by back office' })).status, 200);
    const afterFirst = await db.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    assert.equal(afterFirst.currentStep, 1);
    const skippedOffice = await db.approvalReview.findFirstOrThrow({
      where: { requestId: approval.id, step: 0, reviewerId: adminIdentity.id }
    });
    assert.equal(skippedOffice.status, 'SKIPPED');
    assert.ok((await db.notification.findUniqueOrThrow({where:{id:beforeNotice.id}})).resolvedAt);
    assert.equal(await db.notification.count({where:{recipientId:adminIdentity.id,entityId:approval.id,activeKey:'review:1'}}),1);
    await db.$queryRaw`SELECT gspace_notify_sync('approval',${approval.id})::text`;
    assert.equal(await db.notification.count({where:{recipientId:adminIdentity.id,entityId:approval.id,activeKey:'review:1'}}),1);
    // Second level ALL — both office reviewers must approve.
    assert.equal((await approvalWrite('/' + approval.id + '/decision', reviewerCookies,
      { decision: 'APPROVED', comment: '' })).status, 200);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } })).status, 'PENDING');
    assert.equal((await approvalWrite('/' + approval.id + '/decision', both,
      { decision: 'APPROVED', comment: '' })).status, 200);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } })).status, 'APPROVED');
    const approvedDetail=await fetch(base+'/api/v1/approvals/'+approval.id,{headers:{cookie:both}});
    const fulfilledView=(await approvedDetail.json() as {request:{approvalStatus:string;fulfillmentStatus:string;fulfillmentType:string}}).request;
    assert.equal(fulfilledView.approvalStatus,'APPROVED');assert.equal(fulfilledView.fulfillmentStatus,'NOT_STARTED');assert.equal(fulfilledView.fulfillmentType,'RESOURCE_ASSIGNMENT');
    assert.equal(await db.resource.count({where:{status:'AVAILABLE'}}),availableBeforeRequest);
    const itemDetail=await fetch(base+'/api/v1/approvals/'+approval.id,{headers:{cookie:both}});
    const structuredView=(await itemDetail.json() as {request:{items:{approvedQuantity:number;id:string}[];partialFulfillmentAllowed:boolean}}).request;
    assert.equal(structuredView.items[0].approvedQuantity,3);assert.equal(structuredView.items[0].id,savedItem.id);assert.equal(structuredView.partialFulfillmentAllowed,true);
    assert.equal(await db.notification.count({where:{entityType:'approval',entityId:approval.id,activeKey:{not:null}}}),0);
    assert.ok(await db.notification.findFirst({where:{entityType:'approval',entityId:approval.id,title:'Request approved'}}));
    assert.equal((await approvalWrite('/' + approval.id + '/decision', both,
      { decision: 'APPROVED', comment: '' })).status, 409);
    assert.equal((await approvalWrite('/' + approval.id + '/cancel', managerCookies, {})).status, 409);
    assert.ok((await db.approvalEvent.count({ where: { requestId: approval.id } })) >= 4);
    // A separate image-based type keeps existing immutable versions unchanged.
    const revisedResponse=await approvalWrite('/',managerCookies,{...makeApproval,items:requestItems});assert.equal(revisedResponse.status,201);
    const revisedCode=(await revisedResponse.json() as {code:string}).code;
    const revisedRequest=await db.approvalRequest.findUniqueOrThrow({where:{code:revisedCode}});
    assert.equal((await approvalWrite('/'+revisedRequest.id+'/decision',reviewerCookies,{decision:'CHANGES_REQUESTED',comment:'Revise quantity'})).status,200);
    assert.equal((await approvalWrite('/'+revisedRequest.id+'/resubmit',managerCookies,{reason:'Updated required quantity',values:makeApproval.values,items:[{...requestItems[0],quantity:2}]})).status,200);
    const revisions=await db.approvalRequestItem.findMany({where:{requestId:revisedRequest.id},orderBy:{revision:'asc'}});
    assert.deepEqual(revisions.map(i=>[i.revision,i.requestedQuantity]),[[1,3],[2,2]]);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({where:{id:revisedRequest.id}})).itemRevision,2);
    assert.equal((await approvalWrite('/'+approval.id+'/resubmit',managerCookies,{reason:'Attempt approved edit',values:makeApproval.values,items:requestItems})).status,409);
    const imageTypeResponse=await approvalWrite('/types',both,{...approvalConfig,code:'DAMAGE_IMAGE_TEST',name:'Damage image test',fields:[{key:'photos',label:'Damage photos',type:'image',required:true}]});
    assert.equal(imageTypeResponse.status,201);
    const imageTypeId=(await imageTypeResponse.json() as {id:string}).id;
    const imageRequest={...makeApproval,typeId:imageTypeId,values:{}};
    assert.equal((await approvalWrite('/',managerCookies,imageRequest)).status,400);
    const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ZkAAAAASUVORK5CYII=';
    const imagePayload={fieldKey:'photos',filename:'damage.png',mimeType:'image/png',base64:png};
    assert.equal((await approvalWrite('/',managerCookies,{...imageRequest,images:[{...imagePayload,base64:'aGVsbG8='}]})).status,400);
    const imageCreated=await approvalWrite('/',managerCookies,{...imageRequest,images:[imagePayload]});
    assert.equal(imageCreated.status,201);
    const imageCode=(await imageCreated.json() as {code:string}).code;
    const imageRequestRow=await db.approvalRequest.findUniqueOrThrow({where:{code:imageCode},include:{images:true}});
    const imageId=imageRequestRow.images[0].id;
    const imageEndpoint=base+'/api/v1/approvals/'+imageRequestRow.id+'/images/'+imageId;
    assert.equal((await fetch(imageEndpoint,{headers:{cookie:employeeCookies}})).status,401);
    const imageRead=await fetch(imageEndpoint,{headers:{cookie:reviewerCookies}});
    assert.equal(imageRead.status,200);assert.equal(imageRead.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await imageRead.arrayBuffer()),Buffer.from(png,'base64'));
    const imageDetail=await fetch(base+'/api/v1/approvals/'+imageRequestRow.id,{headers:{cookie:managerCookies}});
    const imageDetailBody=await imageDetail.json() as {request:{images:{id:string;content?:unknown}[]}};
    assert.equal(imageDetailBody.request.images[0].id,imageId);assert.equal(imageDetailBody.request.images[0].content,undefined);
    assert.equal((await approvalWrite('/'+imageRequestRow.id+'/decision',reviewerCookies,{decision:'CHANGES_REQUESTED',comment:'Please add context'})).status,200);
    assert.equal((await approvalWrite('/'+imageRequestRow.id+'/resubmit',managerCookies,{reason:'Updated evidence',values:{},images:[]})).status,400);
    assert.equal((await approvalWrite('/'+imageRequestRow.id+'/resubmit',managerCookies,{reason:'Updated evidence',values:{},images:[{fieldKey:'photos',existingId:imageId}]})).status,200);
    assert.equal(await db.approvalImage.count({where:{requestId:imageRequestRow.id,active:true}}),1);
    const updateApprovalConfig = await approvalWrite('/types/' + typeId, both,
      { ...approvalConfig, description: 'Updated without touching existing requests', beneficiaryRequired: false,fulfillmentType:'APPROVAL_ONLY' }, 'PUT');
    assert.equal(updateApprovalConfig.status, 200);
    assert.equal((await db.approvalTypeVersion.count({ where: { typeId } })), 2);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({
      where: { id: approval.id }, include: { version: true }
    })).version.beneficiaryRequired, true);
    const secondApproval = await approvalWrite('/', managerCookies, { ...makeApproval, beneficiaryId: null });
    assert.equal(secondApproval.status, 201); // v2 allows branch-only requests.
    const secondApprovalCode = (await secondApproval.json() as { code: string }).code;
    const secondRequest = await db.approvalRequest.findUniqueOrThrow({
      where: { code: secondApprovalCode }, include: { version: true }
    });
    assert.equal(secondRequest.version.version, 2);
    assert.equal(secondRequest.version.fulfillmentType,'APPROVAL_ONLY');
    assert.equal((await db.approvalRequest.findUniqueOrThrow({where:{id:approval.id},include:{version:true}})).version.fulfillmentType,'RESOURCE_ASSIGNMENT');
    assert.equal((await approvalWrite('/' + secondRequest.id + '/decision', reviewerCookies,
      { decision: 'CHANGES_REQUESTED', comment: '' })).status, 400);
    assert.equal((await approvalWrite('/' + secondRequest.id + '/decision', reviewerCookies,
      { decision: 'CHANGES_REQUESTED', comment: 'Please clarify' })).status, 200);
    assert.equal((await approvalWrite('/' + secondRequest.id + '/resubmit', managerCookies, {
      reason: 'Clarified information', values: { justification: 'More detail', options: ['Laptop'] },
      beneficiaryId: employee.id
    })).status, 200);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({
      where: { id: secondRequest.id }
    })).status, 'PENDING');
    assert.equal((await approvalWrite('/' + secondRequest.id + '/decision', reviewerCookies,
      { decision: 'REJECTED', comment: 'Not available' })).status, 200);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({
      where: { id: secondRequest.id }
    })).status, 'REJECTED');
    const approvalOnlyResponse=await approvalWrite('/',managerCookies,{...makeApproval,beneficiaryId:null});
    assert.equal(approvalOnlyResponse.status,201);
    const approvalOnlyCode=(await approvalOnlyResponse.json() as {code:string}).code;
    const approvalOnly=await db.approvalRequest.findUniqueOrThrow({where:{code:approvalOnlyCode}});
    for(const cookie of [reviewerCookies,reviewerCookies,both])assert.equal((await approvalWrite('/'+approvalOnly.id+'/decision',cookie,{decision:'APPROVED',comment:''})).status,200);
    const approvalOnlyDetail=await fetch(base+'/api/v1/approvals/'+approvalOnly.id,{headers:{cookie:both}});
    assert.equal((await approvalOnlyDetail.json() as {request:{fulfillmentStatus:string}}).request.fulfillmentStatus,'COMPLETED');
    // Explicit note-only manual completion: approval and execution are separate.
    const manualConfig={...approvalConfig,code:'CI_MANUAL',name:'Manual work',beneficiaryRequired:false,fulfillmentType:'MANUAL_FULFILLMENT',steps:[{mode:'ANY',targets:[{kind:'USER',id:secondReviewer.id}]}]};
    assert.equal((await approvalWrite('/types',both,manualConfig)).status,400);
    assert.equal((await approvalWrite('/types',both,{...manualConfig,manualTarget:{kind:'USER',id:employee.id}})).status,400);
    const manualType=await approvalWrite('/types',both,{...manualConfig,manualTarget:{kind:'USER',id:adminIdentity.id}});
    assert.equal(manualType.status,201);
    const manualTypeId=(await manualType.json() as {id:string}).id;
    const manualResponse=await approvalWrite('/',managerCookies,{...makeApproval,typeId:manualTypeId,beneficiaryId:null});assert.equal(manualResponse.status,201);
    const manualCode=(await manualResponse.json() as {code:string}).code;
    const manualRequest=await db.approvalRequest.findUniqueOrThrow({where:{code:manualCode}});
    const manualPath='/'+manualRequest.id+'/manual-completion';
    const completionBody={note:'Manual business task completed and checked',confirmed:true};
    assert.equal((await approvalWrite(manualPath,both,completionBody)).status,409);
    assert.equal((await approvalWrite('/'+manualRequest.id+'/decision',reviewerCookies,{decision:'APPROVED',comment:''})).status,200);
    assert.equal((await approvalWrite(manualPath,reviewerCookies,completionBody)).status,403);
    assert.equal((await approvalWrite('/'+approval.id+'/manual-completion',both,completionBody)).status,403,'Operational fulfillment must not be bypassed');
    assert.equal((await approvalWrite(manualPath,both,{...completionBody,confirmed:false})).status,400);
    assert.equal((await approvalWrite(manualPath,both,{...completionBody,note:' '})).status,400);
    const manualRace=await Promise.all([1,2].map(()=>approvalWrite(manualPath,both,completionBody)));
    assert.deepEqual(manualRace.map(r=>r.status).sort(),[200,409]);
    assert.equal(await db.approvalManualCompletion.count({where:{requestId:manualRequest.id}}),1);
    assert.equal(await db.approvalEvent.count({where:{requestId:manualRequest.id,action:'MANUAL_COMPLETED'}}),1);
    assert.equal((await db.approvalRequest.findUniqueOrThrow({where:{id:manualRequest.id}})).status,'APPROVED');
    const manualDetail=await fetch(base+'/api/v1/approvals/'+manualRequest.id,{headers:{cookie:both}});
    assert.equal((await manualDetail.json() as {request:{fulfillmentStatus:string}}).request.fulfillmentStatus,'COMPLETED');
    const exportedApprovals = await approvalWrite('/export/csv', both, {
      requestIds: [approval.id, secondRequest.id]
    });
    assert.equal(exportedApprovals.status, 200);
    const exportedCsv = await exportedApprovals.text();
    assert.ok(exportedCsv.includes(approvalCode) && exportedCsv.includes(secondApprovalCode) &&
      exportedCsv.includes(employee.fullName));
    assert.equal((await approvalWrite('/export/csv', managerCookies,
      { requestIds: [approval.id] })).status, 403);
    assert.ok((await db.securityAuditEvent.count({
      where: { action: 'APPROVAL_REQUESTS_EXPORTED' }
    })) >= 1);
    await db.rolePermission.delete({ where: {
      roleId_permissionId: { roleId: scopedRole.id, permissionId: approvalReviewPermission.id }
    } });

    // Same-brand, different physical stores: managers transfer and receive independently.
    const storeTwo=await orgPost('/branches',{name:'Integration Store Two',code:'INTEGRATION_STORE_TWO',city:'Tbilisi',managerId:null,active:true,kind:'STORE',businessUnitId:retailUnitId,brandId:retailBrandId});
    assert.equal(storeTwo.status,201);const storeTwoId=(await storeTwo.json() as {id:string}).id;
    const storeManagerRole=await db.role.findUniqueOrThrow({where:{key:'BRANCH_MANAGER'}});
    const storePassword='Store test password 2026';
    const storeManagers=await Promise.all([retailStoreId,storeTwoId].map((branchId,index)=>db.user.create({data:{email:'integration-store-manager-'+index+'@example.test',fullName:'Integration Store Manager '+index,branchId,roleId:storeManagerRole.id,credential:{create:{passwordHash:'placeholder'}}}})));
    const storePasswordHash=await hashPassword(storePassword);
    for(const manager of storeManagers){await db.userCredential.update({where:{userId:manager.id},data:{passwordHash:storePasswordHash}});await db.branch.update({where:{id:manager.branchId},data:{managerId:manager.id}});}
    async function storeSignIn(email:string){const r=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{cookie:csrfCookie!,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({email,password:storePassword})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie);return csrfCookie+'; '+cookie;}
    const sourceCookies=await storeSignIn(storeManagers[0].email),destinationCookies=await storeSignIn(storeManagers[1].email);
    const transferAssets=await Promise.all([1,2].map(n=>db.resource.create({data:{assetCode:'TEST-TRANSFER-'+n,name:'Transfer test '+n,category:'Other',branchId:retailStoreId}})));
    const transferWrite=(path:string,cookie:string,body:object)=>fetch(base+'/api/v1/transfers'+path,{method:'POST',headers:{cookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify(body)});
    const transferBody={sourceId:retailStoreId,destinationId:storeTwoId,recipientId:storeManagers[1].id,resourceIds:transferAssets.map(r=>r.id),route:'Manager approval',reason:'Integration test physical transfer'};
    assert.equal((await transferWrite('/',sourceCookies,{...transferBody,destinationId:retailStoreId})).status,400);
    assert.equal((await transferWrite('/',sourceCookies,{...transferBody,route:'Direct dispatch'})).status,403);
    await db.resource.update({where:{id:transferAssets[0].id},data:{condition:'Damaged'}});
    const damagedTransferLookups=await fetch(base+'/api/v1/transfers/lookups',{headers:{cookie:sourceCookies}});
    assert.equal(damagedTransferLookups.status,200);
    assert.ok(!(await damagedTransferLookups.json() as {assets:{id:string}[]}).assets.some(a=>a.id===transferAssets[0].id));
    assert.equal((await transferWrite('/',sourceCookies,transferBody)).status,409);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:transferAssets[1].id}})).status,'AVAILABLE','Ineligible bulk selection must reserve nothing');
    await db.resource.update({where:{id:transferAssets[0].id},data:{condition:'Poor'}});
    assert.equal((await transferWrite('/',sourceCookies,{...transferBody,reason:'Short'})).status,400);
    await db.resource.update({where:{id:transferAssets[0].id},data:{condition:'Good'}});
    const createTransfer=await transferWrite('/',sourceCookies,transferBody);assert.equal(createTransfer.status,201);
    const branchTransferId=(await createTransfer.json() as {id:string}).id;
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:transferAssets[0].id}})).status,'IN_TRANSFER');
    assert.equal((await transferWrite('/',sourceCookies,transferBody)).status,409);
    assert.equal((await transferWrite('/'+branchTransferId+'/action',sourceCookies,{action:'approve'})).status,403);
    assert.equal((await transferWrite('/'+branchTransferId+'/action',both,{action:'approve'})).status,200);
    assert.equal((await transferWrite('/'+branchTransferId+'/action',sourceCookies,{action:'dispatch'})).status,200);
    assert.equal((await transferWrite('/'+branchTransferId+'/action',sourceCookies,{action:'cancel',notes:'invalid cancellation'})).status,403);
    assert.equal((await transferWrite('/'+branchTransferId+'/action',destinationCookies,{action:'arrive'})).status,200);
    const transferItems=await db.branchTransferItem.findMany({where:{transferId:branchTransferId},orderBy:{resourceId:'asc'}});
    assert.equal((await transferWrite('/'+branchTransferId+'/receipt',sourceCookies,{decisions:[{itemId:transferItems[0].id,decision:'ACCEPT'}]})).status,403);
    assert.equal((await transferWrite('/'+branchTransferId+'/receipt',destinationCookies,{decisions:[{itemId:transferItems[0].id,decision:'ACCEPT'}]})).status,200);
    assert.equal((await db.branchTransfer.findUniqueOrThrow({where:{id:branchTransferId}})).status,'Partially received');
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:transferItems[0].resourceId}})).branchId,storeTwoId);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:transferItems[1].resourceId}})).branchId,retailStoreId);
    assert.equal((await transferWrite('/'+branchTransferId+'/receipt',destinationCookies,{decisions:[{itemId:transferItems[1].id,decision:'REPORT_ISSUE',damaged:true,notes:'Damage without evidence'}]})).status,400);
    assert.equal((await transferWrite('/'+branchTransferId+'/receipt',destinationCookies,{decisions:[{itemId:transferItems[1].id,decision:'ACCEPT'}]})).status,200);
    assert.equal((await db.branchTransfer.findUniqueOrThrow({where:{id:branchTransferId}})).status,'Completed');
    assert.equal((await transferWrite('/export',both,{ids:[branchTransferId]})).status,200);

    // Department Lead is an appointment-managed persisted role; candidates must belong to the department.
    const leadTestRole=await db.role.findUniqueOrThrow({where:{key:'EMPLOYEE'}});
    const leadTestPassword='Head office lead test 2026';
    const leadTestUser=await db.user.create({data:{email:'department-lead-integration@example.test',fullName:'Department Lead Integration',roleId:leadTestRole.id,branchId:headOfficeRecord.id}});
    const leadConfig={name:'Lead Auth Integration',branchId:headOfficeRecord.id,leadUserId:leadTestUser.id,active:true};
    assert.equal((await orgWrite('/departments','POST',leadConfig)).status,400);
    const leadTestDepartmentResponse=await orgWrite('/departments','POST',{...leadConfig,leadUserId:null});
    assert.equal(leadTestDepartmentResponse.status,201);
    const leadTestDepartmentId=(await leadTestDepartmentResponse.json() as {id:string}).id;
    const leadPath='/departments/'+leadTestDepartmentId;
    assert.equal((await orgWrite(leadPath,'PATCH',leadConfig)).status,400);
    const otherDepartment=await db.department.create({data:{name:'Other lead candidate department',branchId:headOfficeRecord.id}});
    await db.user.update({where:{id:leadTestUser.id},data:{departmentId:otherDepartment.id}});
    assert.equal((await orgWrite(leadPath,'PATCH',leadConfig)).status,400);
    await db.user.update({where:{id:leadTestUser.id},data:{departmentId:leadTestDepartmentId,active:false}});
    assert.equal((await orgWrite(leadPath,'PATCH',leadConfig)).status,400);
    await db.user.update({where:{id:leadTestUser.id},data:{active:true}});
    assert.equal((await orgWrite(leadPath,'PATCH',leadConfig)).status,200);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:leadTestUser.id},include:{role:true}})).role.key,'DEPARTMENT_LEAD');
    const leadOrg=await fetch(base+'/api/v1/admin/organization',{headers:{cookie:both}});
    assert.equal(leadOrg.status,200);
    const leadOrgData=await leadOrg.json() as {users:{id:string;departmentId:string|null}[]};
    assert.equal(leadOrgData.users.find(u=>u.id===leadTestUser.id)?.departmentId,leadTestDepartmentId);
    const ownDeptEmployee=await db.user.create({data:{email:'lead-own-dept-employee@example.test',fullName:'Own Department Employee',roleId:leadTestRole.id,branchId:headOfficeRecord.id,departmentId:leadTestDepartmentId}});
    const leadOtherEmployee=await db.user.create({data:{email:'lead-other-dept-employee@example.test',fullName:'Other Department Employee',roleId:leadTestRole.id,branchId:headOfficeRecord.id}});
    const activationResponse=await fetch(base+'/api/v1/admin/users/'+leadTestUser.id+'/reset-password',{method:'POST',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({reason:'Activate appointed department lead'})});
    assert.equal(activationResponse.status,200);
    const leadActivation=(await activationResponse.json() as {activationPath:string}).activationPath;
    const leadToken=decodeURIComponent(leadActivation.split('#activate=')[1]);
    const activateLead=await fetch(base+'/api/v1/auth/activate',{method:'POST',headers:{cookie:csrfCookie!,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({token:leadToken,password:leadTestPassword})});
    assert.equal(activateLead.status,204);
    const loginLead=()=>fetch(base+'/api/v1/auth/login',{method:'POST',headers:{cookie:csrfCookie!,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({email:leadTestUser.email,password:leadTestPassword})});
    const leadLoginResponse=await loginLead();assert.equal(leadLoginResponse.status,200);
    const leadLoginBody=await leadLoginResponse.json() as {user:{role:{key:string;permissions:string[]};leadDepartmentIds:string[]}};
    assert.equal(leadLoginBody.user.role.key,'DEPARTMENT_LEAD');
    assert.deepEqual(leadLoginBody.user.role.permissions,['assets.view','assignments.manage','transfers.manage','inventory.manage','maintenance.manage','approvals.request']);
    assert.deepEqual(leadLoginBody.user.leadDepartmentIds,[leadTestDepartmentId]);
    const leadSession=leadLoginResponse.headers.get('set-cookie')?.split(';')[0];assert.ok(leadSession);
    const leadCookies=csrfCookie+'; '+leadSession;
    assert.equal((await fetch(base+'/api/v1/admin/users',{headers:{cookie:leadCookies}})).status,403);
    const ownDeptAsset=await db.resource.create({data:{assetCode:'LEAD-SCOPE-OWN',name:'Lead own asset',category:'Other',branchId:headOfficeRecord.id,departmentId:leadTestDepartmentId}});
    const otherDeptAsset=await db.resource.create({data:{assetCode:'LEAD-SCOPE-UNALLOCATED',name:'Unallocated asset',category:'Other',branchId:headOfficeRecord.id}});
    const leadResources=await fetch(base+'/api/v1/resources/',{headers:{cookie:leadCookies}});
    assert.equal(leadResources.status,200);
    const leadResourceRows=(await leadResources.json() as {resources:{id:string}[]}).resources;
    assert.ok(leadResourceRows.some(r=>r.id===ownDeptAsset.id));assert.ok(!leadResourceRows.some(r=>r.id===otherDeptAsset.id));
    assert.equal((await fetch(base+'/api/v1/resources/'+otherDeptAsset.id,{headers:{cookie:leadCookies}})).status,404);
    const leadAssignmentLookups=await fetch(base+'/api/v1/assignments/lookups',{headers:{cookie:leadCookies}});
    assert.equal(leadAssignmentLookups.status,200);
    const leadLookups=(await leadAssignmentLookups.json() as {recipients:{id:string}[];availableAssets:{id:string}[];canManage:boolean});
    assert.equal(leadLookups.canManage,true);assert.ok(leadLookups.recipients.some(m=>m.id===ownDeptEmployee.id));assert.ok(!leadLookups.recipients.some(m=>m.id===leadOtherEmployee.id));assert.ok(!leadLookups.availableAssets.some(m=>m.id===otherDeptAsset.id));
    const leadIssue={recipientId:ownDeptEmployee.id,resourceIds:[ownDeptAsset.id],notes:'Department handover'};
    assert.equal((await assignmentWrite('/',leadCookies,{...leadIssue,recipientId:leadOtherEmployee.id})).status,400);
    assert.equal((await assignmentWrite('/',leadCookies,{...leadIssue,resourceIds:[otherDeptAsset.id]})).status,400);
    assert.equal((await assignmentWrite('/',both,{...leadIssue,resourceIds:[otherDeptAsset.id]})).status,400,'Central administrator cannot implicitly reallocate an asset');
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:otherDeptAsset.id}})).departmentId,null);
    const leadAssignmentResponse=await assignmentWrite('/',leadCookies,leadIssue);assert.equal(leadAssignmentResponse.status,201);
    const leadAssignmentId=(await leadAssignmentResponse.json() as {id:string}).id;
    const leadItem=await db.assignmentItem.findFirstOrThrow({where:{assignmentId:leadAssignmentId}});
    assert.equal((await assignmentWrite('/'+leadAssignmentId+'/receipt',leadCookies,{onBehalfOf:true,decisions:[{itemId:leadItem.id,decision:'ACCEPT',notes:'Physical handover confirmed'}]})).status,200);
    assert.equal((await assignmentWrite('/'+leadAssignmentId+'/returns/request',leadCookies,{itemIds:[leadItem.id]})).status,200);
    assert.equal((await assignmentWrite('/'+leadAssignmentId+'/returns/verify',leadCookies,{items:[{itemId:leadItem.id,condition:'Good'}]})).status,200);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:ownDeptAsset.id}})).departmentId,leadTestDepartmentId);
    // Explicitly classify the test office before enabling physical transfers.
    await db.branch.update({where:{id:headOfficeRecord.id},data:{kind:'OFFICE',businessUnitId:retailUnitId}});
    const commonAreaMove={sourceId:headOfficeRecord.id,destinationId:headOfficeRecord.id,sourceDepartmentId:null,destinationDepartmentId:leadTestDepartmentId,recipientId:leadTestUser.id,resourceIds:[otherDeptAsset.id],route:'Direct dispatch',reason:'Allocate office common area asset to department'};
    assert.equal((await transferWrite('/',both,{...commonAreaMove,destinationDepartmentId:null})).status,400);
    assert.equal((await transferWrite('/',leadCookies,commonAreaMove)).status,403);
    const commonAreaResult=await transferWrite('/',both,commonAreaMove);assert.equal(commonAreaResult.status,201);
    const commonAreaId=(await commonAreaResult.json() as {id:string}).id;
    assert.equal((await transferWrite('/'+commonAreaId+'/action',both,{action:'dispatch'})).status,200);
    assert.equal((await transferWrite('/'+commonAreaId+'/action',leadCookies,{action:'arrive'})).status,200);
    const commonAreaItem=await db.branchTransferItem.findFirstOrThrow({where:{transferId:commonAreaId}});
    assert.equal((await transferWrite('/'+commonAreaId+'/receipt',leadCookies,{decisions:[{itemId:commonAreaItem.id,decision:'ACCEPT'}]})).status,200);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:otherDeptAsset.id}})).departmentId,leadTestDepartmentId);
    const reverseCommonArea=await transferWrite('/',both,{...commonAreaMove,sourceDepartmentId:leadTestDepartmentId,destinationDepartmentId:null,recipientId:adminIdentity.id,reason:'Return asset to office common area'});assert.equal(reverseCommonArea.status,201);
    const reverseCommonId=(await reverseCommonArea.json() as {id:string}).id;
    assert.equal((await transferWrite('/'+reverseCommonId+'/action',both,{action:'dispatch'})).status,200);
    assert.equal((await transferWrite('/'+reverseCommonId+'/action',both,{action:'arrive'})).status,200);
    const reverseCommonItem=await db.branchTransferItem.findFirstOrThrow({where:{transferId:reverseCommonId}});
    assert.equal((await transferWrite('/'+reverseCommonId+'/receipt',both,{decisions:[{itemId:reverseCommonItem.id,decision:'ACCEPT'}]})).status,200);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:otherDeptAsset.id}})).departmentId,null);
    const leadTransferBody={sourceId:headOfficeRecord.id,sourceDepartmentId:leadTestDepartmentId,destinationId:storeTwoId,recipientId:storeManagers[1].id,resourceIds:[ownDeptAsset.id],route:'Manager approval',reason:'Department to retail transfer'};
    assert.equal((await transferWrite('/',leadCookies,{...leadTransferBody,sourceDepartmentId:null,resourceIds:[otherDeptAsset.id]})).status,403);
    const leadTransferResponse=await transferWrite('/',leadCookies,leadTransferBody);assert.equal(leadTransferResponse.status,201);
    const leadTransferId=(await leadTransferResponse.json() as {id:string}).id;
    assert.equal((await transferWrite('/'+leadTransferId+'/action',both,{action:'approve'})).status,200);
    assert.equal((await transferWrite('/'+leadTransferId+'/action',leadCookies,{action:'dispatch'})).status,200);
    assert.equal((await transferWrite('/'+leadTransferId+'/action',destinationCookies,{action:'arrive'})).status,200);
    const leadTransferItem=await db.branchTransferItem.findFirstOrThrow({where:{transferId:leadTransferId}});
    assert.equal((await transferWrite('/'+leadTransferId+'/receipt',destinationCookies,{decisions:[{itemId:leadTransferItem.id,decision:'ACCEPT'}]})).status,200);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:ownDeptAsset.id}})).departmentId,null);
    const teamResponse=await fetch(base+'/api/v1/department-lead',{headers:{cookie:leadCookies}});
    assert.equal(teamResponse.status,200);
    const teamData=await teamResponse.json() as {members:{id:string}[]};
    assert.ok(teamData.members.some(m=>m.id===ownDeptEmployee.id));assert.ok(!teamData.members.some(m=>m.id===leadOtherEmployee.id));
    const leadApprovalLookups=await fetch(base+'/api/v1/approvals/lookups',{headers:{cookie:leadCookies}});
    assert.equal(leadApprovalLookups.status,200);
    const leadApprovalEmployees=(await leadApprovalLookups.json() as {employees:{id:string}[]}).employees;
    assert.ok(leadApprovalEmployees.some(m=>m.id===ownDeptEmployee.id));assert.ok(!leadApprovalEmployees.some(m=>m.id===leadOtherEmployee.id));
    assert.equal((await approvalWrite('/',leadCookies,{...makeApproval,beneficiaryId:leadOtherEmployee.id})).status,400);
    assert.equal((await approvalWrite('/',leadCookies,{...makeApproval,beneficiaryId:ownDeptEmployee.id})).status,201);

    // Inventory: physical assets remain separate; all stock operations preserve scope and ledger balance.
    const inventoryWrite=(path:string,cookies:string,body:object)=>fetch(base+'/api/v1/inventory'+path,{method:'POST',headers:{cookie:cookies,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify(body)});
    const ownLocationBody={branchId:headOfficeRecord.id,departmentId:leadTestDepartmentId,name:'Lead stock cabinet'};
    assert.equal((await fetch(base+'/api/v1/inventory')).status,401);
    assert.equal((await inventoryWrite('/locations',leadCookies,{...ownLocationBody,departmentId:null})).status,403);
    assert.equal((await inventoryWrite('/locations',leadCookies,{...ownLocationBody,departmentId:otherDepartment.id})).status,403);
    assert.equal((await inventoryWrite('/locations',leadCookies,{branchId:storeTwoId,departmentId:null,name:'Outside branch'})).status,403);
    const ownLocationResponse=await inventoryWrite('/locations',leadCookies,ownLocationBody);assert.equal(ownLocationResponse.status,201);
    const ownLocationId=(await ownLocationResponse.json() as {id:string}).id;
    assert.equal((await inventoryWrite('/locations',leadCookies,{...ownLocationBody,name:'LEAD STOCK CABINET'})).status,409);
    const otherLocationResponse=await inventoryWrite('/locations',both,{branchId:headOfficeRecord.id,departmentId:otherDepartment.id,name:'Other stock cabinet'});assert.equal(otherLocationResponse.status,201);
    const otherLocationId=(await otherLocationResponse.json() as {id:string}).id;
    const stockBody={locationId:ownLocationId,name:'Receipt paper',category:'POS supplies',unit:'rolls',minimum:20};
    assert.equal((await inventoryWrite('/stock',leadCookies,{...stockBody,locationId:otherLocationId})).status,404);
    assert.equal((await inventoryWrite('/stock',leadCookies,{...stockBody,unit:'5 ცალი'})).status,400);
    assert.equal((await inventoryWrite('/stock',leadCookies,{...stockBody,category:'Unknown manual category'})).status,400);
    assert.equal((await inventoryWrite('/stock',leadCookies,{...stockBody,category:'POS supplies 123'})).status,400);
    assert.equal((await inventoryWrite('/stock',leadCookies,{...stockBody,unit:'roll/pack'})).status,400);
    assert.equal((await inventoryWrite('/stock',leadCookies,{...stockBody,unit:'ცალი５'})).status,400);
    const customUnitStock=await inventoryWrite('/stock',leadCookies,{...stockBody,name:'Custom unit test stock',category:'Other',unit:'საზომი ერთეული'});
    assert.equal(customUnitStock.status,201);
    const customUnitStockId=(await customUnitStock.json() as {id:string}).id;
    assert.equal((await db.inventoryStock.findUniqueOrThrow({where:{id:customUnitStockId}})).unit,'საზომი ერთეული');
    const inventoryStockResponse=await inventoryWrite('/stock',leadCookies,stockBody);assert.equal(inventoryStockResponse.status,201);
    const inventoryStockId=(await inventoryStockResponse.json() as {id:string}).id;
    const stockPath='/stock/'+inventoryStockId;
    const initialStockNotice=await db.notification.findFirstOrThrow({where:{recipientId:leadTestUser.id,entityType:'stock',entityId:inventoryStockId,activeKey:'empty'}});
    assert.equal(await db.notification.count({where:{entityId:inventoryStockId,recipientId:leadTestUser.id,activeKey:'empty'}}),1);
    const mov=(action:string,quantity:number,expectedOnHand:number,recipientId:string|null=null,expectedUnit='rolls')=>({action,quantity,expectedOnHand,expectedUnit,recipientId,reason:'Integration stock operation'});
    assert.equal((await db.inventoryStock.findUniqueOrThrow({where:{id:inventoryStockId}})).onHand,0);
    assert.equal((await inventoryWrite(stockPath+'/movements',destinationCookies,mov('RECEIVE',10,0))).status,404);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('RECEIVE',0,0))).status,400);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('RECEIVE',100,0))).status,201);
    assert.ok((await db.notification.findUniqueOrThrow({where:{id:initialStockNotice.id}})).resolvedAt);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('ISSUE',30,100,leadOtherEmployee.id))).status,400);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('ISSUE',30,100,ownDeptEmployee.id))).status,201);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('CORRECT',65,100))).status,409);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('CORRECT',65,70))).status,201);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('ISSUE',66,65,ownDeptEmployee.id))).status,409);
    assert.equal((await inventoryWrite(stockPath+'/minimum',leadCookies,{minimum:70,expectedUnit:'rolls'})).status,200);
    const lowStockNotice=await db.notification.findFirstOrThrow({where:{recipientId:leadTestUser.id,entityId:inventoryStockId,activeKey:'low'}});
    await db.$queryRaw`SELECT gspace_notify_sync('stock',${inventoryStockId})::text`;
    assert.equal(await db.notification.count({where:{recipientId:leadTestUser.id,entityId:inventoryStockId,activeKey:'low'}}),1);
    const stockNoticeList=await fetch(base+'/api/v1/notifications?limit=50',{headers:{cookie:destinationCookies}});
    assert.ok(!(await stockNoticeList.json() as {rows:{id:string}[]}).rows.some(n=>n.id===lowStockNotice.id));
    const ledger=await db.inventoryMovement.findMany({where:{stockId:inventoryStockId}});
    assert.deepEqual(ledger.map(m=>m.quantity).sort((x,y)=>x-y),[-30,-5,100]);
    const inventoryList=await fetch(base+'/api/v1/inventory',{headers:{cookie:leadCookies}});assert.equal(inventoryList.status,200);
    const inventoryRows=await inventoryList.json() as {stockCategories:string[];stock:{id:string;onHand:number;minimum:number}[];locations:{id:string}[]};
    assert.deepEqual(inventoryRows.stock.find(s=>s.id===inventoryStockId)&&[inventoryRows.stock.find(s=>s.id===inventoryStockId)!.onHand,inventoryRows.stock.find(s=>s.id===inventoryStockId)!.minimum],[65,70]);
    assert.ok(!inventoryRows.locations.some(l=>l.id===otherLocationId));
    assert.ok(inventoryRows.stockCategories.includes('POS supplies'));
    assert.ok(inventoryRows.stockCategories.includes('Other'));
    assert.ok(!inventoryRows.stockCategories.includes('Unknown manual category'));
    assert.equal((await inventoryWrite('/export',leadCookies,{type:'stock',ids:[inventoryStockId]})).status,403);
    const inventoryExport=await inventoryWrite('/export',both,{type:'stock',ids:[inventoryStockId]});assert.equal(inventoryExport.status,200);assert.match(await inventoryExport.text(),/Receipt paper/);
    const concurrentIssues=await Promise.all([inventoryWrite(stockPath+'/movements',leadCookies,mov('ISSUE',40,65,ownDeptEmployee.id)),inventoryWrite(stockPath+'/movements',leadCookies,mov('ISSUE',40,65,ownDeptEmployee.id))]);
    assert.deepEqual(concurrentIssues.map(r=>r.status).sort(),[201,409]);
    assert.equal((await db.inventoryStock.findUniqueOrThrow({where:{id:inventoryStockId}})).onHand,25);
    assert.equal(await db.inventoryMovement.count({where:{stockId:inventoryStockId}}),4);
    assert.equal(await db.securityAuditEvent.count({where:{actorUserId:leadTestUser.id,action:{in:['INVENTORY_RECEIVE','INVENTORY_ISSUE','INVENTORY_CORRECT']}}}),4);

    // A unit correction changes metadata only; old ledger units remain immutable.
    const unitBody={unit:'roll',expectedUnit:'rolls',reason:'Correct the unit label'};
    assert.equal((await inventoryWrite(stockPath+'/unit',destinationCookies,unitBody)).status,404);
    assert.equal((await inventoryWrite(stockPath+'/unit',leadCookies,{...unitBody,unit:'5 roll'})).status,400);
    assert.equal((await inventoryWrite(stockPath+'/unit',leadCookies,{...unitBody,unit:'roll!'})).status,400);
    assert.equal((await inventoryWrite(stockPath+'/unit',leadCookies,{...unitBody,reason:''})).status,400);
    assert.equal((await inventoryWrite(stockPath+'/unit',leadCookies,{...unitBody,unit:'box'})).status,409);
    assert.equal((await inventoryWrite(stockPath+'/unit',leadCookies,unitBody)).status,200);
    const correctedStock=await db.inventoryStock.findUniqueOrThrow({where:{id:inventoryStockId}});
    assert.deepEqual([correctedStock.unit,correctedStock.onHand,correctedStock.minimum],['roll',25,70]);
    assert.equal(await db.inventoryMovement.count({where:{stockId:inventoryStockId,unit:'rolls'}}),4);
    assert.equal(await db.securityAuditEvent.count({where:{actorUserId:leadTestUser.id,action:'INVENTORY_UNIT_CORRECTED'}}),1);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('RECEIVE',1,25))).status,409);
    assert.equal((await inventoryWrite(stockPath+'/minimum',leadCookies,{minimum:71,expectedUnit:'rolls'})).status,409);
    assert.equal((await inventoryWrite(stockPath+'/movements',leadCookies,mov('RECEIVE',1,25,null,'roll'))).status,201);
    assert.equal(await db.inventoryMovement.count({where:{stockId:inventoryStockId,unit:'roll'}}),1);
    const oldUnitExport=await inventoryWrite('/export',both,{type:'history',ids:[ledger[0].id]});
    assert.equal(oldUnitExport.status,200);assert.match(await oldUnitExport.text(),/"rolls"/);

    // Linked returns are new factual movements, never edits to the original issue.
    const returnedIssue=ledger.find(x=>x.action==='ISSUE')!;
    const returnPath=stockPath+'/returns';
    const returnBody={originalIssueId:returnedIssue.id,quantity:10,expectedOnHand:26,expectedUnit:'roll',reason:'Usable stock physically returned',usable:true};
    const returnableResponse=await fetch(base+'/api/v1/inventory'+stockPath+'/returnable-issues',{headers:{cookie:leadCookies}});
    assert.equal(returnableResponse.status,200);
    assert.ok((await returnableResponse.json() as {issues:{id:string}[]}).issues.some(x=>x.id===returnedIssue.id));
    assert.equal((await inventoryWrite(returnPath,destinationCookies,returnBody)).status,404);
    assert.equal((await inventoryWrite(returnPath,leadCookies,{...returnBody,usable:false})).status,400);
    assert.equal((await inventoryWrite(returnPath,leadCookies,{...returnBody,quantity:31})).status,409);
    assert.equal((await inventoryWrite(returnPath,leadCookies,returnBody)).status,201);
    assert.equal((await db.inventoryStock.findUniqueOrThrow({where:{id:inventoryStockId}})).onHand,36);
    assert.equal((await db.inventoryMovement.findUniqueOrThrow({where:{id:returnedIssue.id}})).quantity,-30);
    assert.equal((await inventoryWrite(returnPath,leadCookies,{...returnBody,expectedOnHand:36,quantity:21})).status,409);
    const returnRace=await Promise.all([1,2].map(()=>inventoryWrite(returnPath,leadCookies,{...returnBody,expectedOnHand:36,quantity:20})));
    assert.deepEqual(returnRace.map(r=>r.status).sort(),[201,409]);
    assert.equal((await db.inventoryStock.findUniqueOrThrow({where:{id:inventoryStockId}})).onHand,56);
    assert.equal(await db.inventoryMovement.count({where:{originalIssueId:returnedIssue.id,action:'RETURN'}}),2);

    // Digital licenses: authenticated persistence, scope, capacity, release and audit.
    const licenseWrite=(path:string,cookies:string,body:object)=>fetch(base+'/api/v1/licenses'+path,{method:'POST',headers:{cookie:cookies,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify(body)});
    const licenseBody={name:'Integration software',vendor:'Vendor',edition:'Business',model:'Individual',total:1,amount:'12.50',currency:'GEL',billing:'Yearly',start:'2020-01-01',renewal:'2099-01-01',autoRenew:false,branchId:headOfficeRecord.id,departmentId:leadTestDepartmentId,ownerId:adminIdentity.id};
    assert.equal((await fetch(base+'/api/v1/licenses')).status,401);
    assert.equal((await licenseWrite('/',destinationCookies,licenseBody)).status,403);
    assert.equal((await licenseWrite('/',both,{...licenseBody,total:2})).status,400);
    assert.equal((await licenseWrite('/',both,{...licenseBody,ownerId:leadOtherEmployee.id})).status,400);
    assert.equal((await licenseWrite('/',both,{...licenseBody,ownerId:ownDeptEmployee.id})).status,400,'Directory employees cannot own licenses');
    assert.equal((await licenseWrite('/',both,{...licenseBody,ownerId:leadTestUser.id})).status,400,'Leadership alone does not grant license authority');
    const newLicense=await licenseWrite('/',both,licenseBody);assert.equal(newLicense.status,201);
    const licenseId=(await newLicense.json() as {id:string}).id;
    const licensePath='/'+licenseId;
    const allocate=(targetId:string)=>({targetId,confirmed:true,purpose:'Confirmed vendor access for work',reference:'TEST-ALLOC'});
    assert.equal((await licenseWrite(licensePath+'/seats',both,{targetId:ownDeptEmployee.id})).status,400);
    assert.equal((await licenseWrite(licensePath+'/seats',both,{...allocate(ownDeptEmployee.id),confirmed:false})).status,400);
    assert.equal((await licenseWrite(licensePath+'/seats',both,allocate(leadOtherEmployee.id))).status,400);
    await db.digitalLicense.update({where:{id:licenseId},data:{ownerId:ownDeptEmployee.id}});
    const legacyOwnerResponse=await fetch(base+'/api/v1/licenses',{headers:{cookie:both}});
    assert.equal((await legacyOwnerResponse.json() as {licenses:{id:string;ownerNeedsReview:boolean}[]}).licenses.find(l=>l.id===licenseId)?.ownerNeedsReview,true);
    assert.equal((await licenseWrite(licensePath+'/seats',both,allocate(ownDeptEmployee.id))).status,409);
    await db.digitalLicense.update({where:{id:licenseId},data:{ownerId:adminIdentity.id}});
    const licenseRace=await Promise.all([licenseWrite(licensePath+'/seats',both,allocate(ownDeptEmployee.id)),licenseWrite(licensePath+'/seats',both,allocate(ownDeptEmployee.id))]);
    assert.deepEqual(licenseRace.map(r=>r.status).sort(),[201,409]);
    const licenseSeat=await db.licenseSeat.findFirstOrThrow({where:{licenseId,releasedAt:null}});
    assert.equal((await licenseWrite(licensePath+'/seats',both,allocate(ownDeptEmployee.id))).status,409);
    assert.equal((await licenseWrite(licensePath+'/seats/'+licenseSeat.id+'/release',both,{reason:'Not yet revoked',confirmed:false})).status,400);
    assert.equal((await licenseWrite(licensePath+'/seats/'+licenseSeat.id+'/release',both,{reason:'Seat returned',confirmed:true})).status,200);
    assert.equal((await licenseWrite(licensePath+'/seats/'+licenseSeat.id+'/release',both,{reason:'Repeat',confirmed:true})).status,404);
    assert.equal((await licenseWrite(licensePath+'/seats',both,allocate(ownDeptEmployee.id))).status,201);
    assert.equal(await db.licenseSeat.count({where:{licenseId,releasedAt:null}}),1);
    const licenseList=await fetch(base+'/api/v1/licenses',{headers:{cookie:both}});assert.equal(licenseList.status,200);
    const licenseRows=await licenseList.json() as {licenses:{id:string;assigned:number;updated:string}[]};
    const savedLicense=licenseRows.licenses.find(l=>l.id===licenseId);assert.ok(savedLicense);assert.equal(savedLicense.assigned,1);
    const settings={name:'Integration software',vendor:'Vendor',edition:'Business',total:1,amount:'12.50',currency:'GEL',billing:'Yearly',renewal:'2099-02-01',autoRenew:true,ownerId:adminIdentity.id,expectedUpdated:savedLicense.updated};
    assert.equal((await licenseWrite(licensePath+'/settings',both,{...settings,expectedUpdated:'2020-01-01T00:00:00.000Z'})).status,409);
    assert.equal((await licenseWrite(licensePath+'/settings',both,settings)).status,200);
    const licenseExport=await licenseWrite('/export',both,{ids:[licenseId]});assert.equal(licenseExport.status,200);assert.match(await licenseExport.text(),/Integration software/);
    assert.equal(await db.securityAuditEvent.count({where:{action:'LICENSE_SEAT_ASSIGNED'}}),2);
    const deviceLicenseResponse=await licenseWrite('/',both,{...licenseBody,name:'Device eligibility test',model:'Device-bound',total:2});
    assert.equal(deviceLicenseResponse.status,201);
    const deviceLicenseId=(await deviceLicenseResponse.json() as {id:string}).id;
    const deviceFixture=await db.resource.create({data:{assetCode:'LICENSE-DEVICE-FIXTURE',name:'License device fixture',category:'Other',branchId:headOfficeRecord.id,departmentId:leadTestDepartmentId,status:'IN_MAINTENANCE'}});
    const deviceSeatPath='/'+deviceLicenseId+'/seats';
    assert.equal((await licenseWrite(deviceSeatPath,both,allocate(deviceFixture.id))).status,400);
    await db.resource.update({where:{id:deviceFixture.id},data:{status:'AVAILABLE'}});
    assert.equal((await licenseWrite(deviceSeatPath,both,allocate(deviceFixture.id))).status,201);
    await db.resource.update({where:{id:deviceFixture.id},data:{status:'IN_MAINTENANCE'}});
    const heldDeviceSeat=await db.licenseSeat.findFirstOrThrow({where:{licenseId:deviceLicenseId,releasedAt:null}});
    assert.equal(heldDeviceSeat.targetId,deviceFixture.id);
    const deviceLicense=await db.digitalLicense.findUniqueOrThrow({where:{id:deviceLicenseId}});
    const deviceSettings={...settings,total:3,expectedUpdated:deviceLicense.updatedAt.toISOString()};
    assert.equal((await licenseWrite('/'+deviceLicenseId+'/settings',both,deviceSettings)).status,400);
    assert.equal((await licenseWrite('/'+deviceLicenseId+'/settings',both,{...deviceSettings,capacityReason:'Vendor confirmed an additional purchased seat'})).status,200);
    assert.equal((await db.digitalLicense.findUniqueOrThrow({where:{id:deviceLicenseId}})).total,3);
    assert.equal((await licenseWrite(deviceSeatPath+'/'+heldDeviceSeat.id+'/release',both,{reason:'Vendor device access removed',confirmed:true})).status,200);
    await db.resource.update({where:{id:deviceFixture.id},data:{status:'AVAILABLE'}});


    // Maintenance: stable handover, factual service responsibility and independent lost verification.
    const mtAsset=await db.resource.create({data:{assetCode:'MAINTENANCE-ELIGIBILITY-FIXTURE',name:'Maintenance test asset',category:'Other',branchId:headOfficeRecord.id,departmentId:leadTestDepartmentId}});
    const mtWrite=(path:string,cookies:string,body:object)=>fetch(base+'/api/v1/maintenance'+path,{method:'POST',headers:{cookie:cookies,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify(body)});
    const mtList=async()=>{const response=await fetch(base+'/api/v1/maintenance',{headers:{cookie:both}});assert.equal(response.status,200);return await response.json() as {resources:{id:string}[];incidents:{id:string;assigneeNeedsReview:boolean}[]};};
    const mtReport={resourceId:mtAsset.id,issue:'Lost',priority:'High',description:'Reported missing test asset',photos:[]};
    const mtAssignment=await assignmentWrite('/',leadCookies,{recipientId:ownDeptEmployee.id,resourceIds:[mtAsset.id],notes:'Maintenance custody regression'});
    assert.equal(mtAssignment.status,201);
    const mtAssignmentId=(await mtAssignment.json() as {id:string}).id;
    const mtCustody=await db.assignmentItem.findFirstOrThrow({where:{assignmentId:mtAssignmentId}});
    assert.ok(!(await mtList()).resources.some(r=>r.id===mtAsset.id));
    assert.equal((await mtWrite('/',both,mtReport)).status,409);
    assert.equal((await assignmentWrite('/'+mtAssignmentId+'/receipt',leadCookies,{onBehalfOf:true,decisions:[{itemId:mtCustody.id,decision:'ACCEPT',notes:'Physical handover confirmed'}]})).status,200);
    assert.ok((await mtList()).resources.some(r=>r.id===mtAsset.id));
    const mtResponse=await mtWrite('/',both,mtReport);assert.equal(mtResponse.status,201);
    const mtId=(await mtResponse.json() as {id:string}).id;
    const mtRow=()=>db.maintenanceIncident.findUniqueOrThrow({where:{id:mtId}});
    const mtAction=async(cookie:string,body:object)=>mtWrite('/'+mtId+'/action',cookie,{...body,updated:(await mtRow()).updatedAt.toISOString()});
    assert.equal((await mtAction(both,{action:'start',assigneeId:ownDeptEmployee.id,channel:'Internal team',provider:'',note:'Assign investigation'})).status,400);
    assert.equal((await mtAction(both,{action:'start',assigneeId:adminIdentity.id,channel:'Internal team',provider:'',note:'Start recovery investigation'})).status,200);
    assert.equal((await mtAction(both,{action:'reassign',assigneeId:ownDeptEmployee.id,note:'Invalid service responsibility'})).status,400);
    assert.equal((await mtAction(both,{action:'reassign',assigneeId:leadTestUser.id,note:'Transfer investigation to authorized department lead'})).status,200);
    const mtStarted=await mtRow();assert.equal(mtStarted.assigneeId,leadTestUser.id);assert.equal(mtStarted.status,'In progress');
    assert.equal((await db.assignmentItem.findUniqueOrThrow({where:{id:mtCustody.id}})).status,'ACCEPTED');
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:mtAsset.id}})).status,'IN_MAINTENANCE');
    assert.equal(await db.maintenanceEvent.count({where:{incidentId:mtId,action:'REASSIGNED'}}),1);
    assert.equal((await mtAction(leadCookies,{action:'resolve',condition:'Good',notes:'Resource physically recovered',found:true,photos:[]})).status,200);
    assert.equal((await mtAction(leadCookies,{action:'close',note:'Attempt to verify own lost recovery'})).status,403);
    assert.equal((await mtRow()).status,'Resolved');
    assert.equal((await mtAction(both,{action:'close',note:'Independent verification of recovered resource and custody'})).status,200);
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:mtAsset.id}})).status,'ASSIGNED');
    assert.equal((await db.assignmentItem.findUniqueOrThrow({where:{id:mtCustody.id}})).status,'ACCEPTED');
    assert.equal((await db.resource.findUniqueOrThrow({where:{id:mtAsset.id}})).departmentId,leadTestDepartmentId);
    assert.equal((await assignmentWrite('/'+mtAssignmentId+'/returns/request',leadCookies,{itemIds:[mtCustody.id]})).status,200);
    assert.equal((await assignmentWrite('/'+mtAssignmentId+'/returns/verify',leadCookies,{items:[{itemId:mtCustody.id,condition:'Good'}]})).status,200);

    // Audit authorization is separate from reports and operational permissions.
    const auditLogin=async(roleKey:string)=>{
      const role=await db.role.findUniqueOrThrow({where:{key:roleKey}});
      const account=await db.user.create({data:{email:'audit-'+roleKey.toLowerCase()+'@example.test',fullName:'Audit test '+roleKey,roleId:role.id,branchId:adminIdentity.branchId,active:true,credential:{create:{passwordHash:await hashPassword(password)}}}});
      const response=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{cookie:csrfCookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({email:account.email,password})});
      assert.equal(response.status,200);
      return {role,cookie:csrfCookie+'; '+response.headers.get('set-cookie')?.split(';')[0]};
    };
    const auditCompany=await auditLogin('COMPANY_ADMIN');
    const overviewGet=async(cookie:string)=>{
      const response=await fetch(base+'/api/v1/overview',{headers:{cookie}});
      assert.equal(response.status,200);
      return await response.json() as {counts:unknown;activity:unknown[]|null;pending:{assignments:number|null;approvals:number|null};custodyVisible:boolean;assets:{assigned:string|null}[]|null};
    };
    const companyOverview=await overviewGet(auditCompany.cookie);
    assert.ok(Array.isArray(companyOverview.activity));
    const assignmentPermission=await db.permission.findUniqueOrThrow({where:{key:'assignments.manage'}});
    const assetPermission=await db.permission.findUniqueOrThrow({where:{key:'assets.view'}});
    await db.rolePermission.deleteMany({where:{roleId:auditCompany.role.id,permissionId:assignmentPermission.id}});
    try{
      const scopedOverview=await overviewGet(auditCompany.cookie);
      assert.equal(scopedOverview.pending.assignments,null);
      assert.equal(scopedOverview.custodyVisible,false);
      assert.ok(scopedOverview.assets?.every(x=>x.assigned===null));
      await db.rolePermission.deleteMany({where:{roleId:auditCompany.role.id,permissionId:assetPermission.id}});
      try{const hidden=await overviewGet(auditCompany.cookie);assert.equal(hidden.counts,null);assert.equal(hidden.assets,null);}
      finally{await db.rolePermission.create({data:{roleId:auditCompany.role.id,permissionId:assetPermission.id}});}
    }finally{await db.rolePermission.create({data:{roleId:auditCompany.role.id,permissionId:assignmentPermission.id}});}
    const auditGet=(cookie:string,path:string)=>fetch(base+'/api/v1/audit'+path,{headers:{cookie}});
    const auditDownload=(cookie:string,category:string)=>fetch(base+'/api/v1/audit/export',{method:'POST',headers:{cookie,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({category,id:auditFixture.id})});
    assert.equal((await auditGet(auditCompany.cookie,'/events?category=business')).status,200);
    assert.equal((await auditGet(auditCompany.cookie,'/events?category=security')).status,403);
    assert.equal((await auditGet(auditCompany.cookie,'/options?category=security')).status,403);
    assert.equal((await auditGet(auditCompany.cookie,'/health')).status,403);
    assert.equal((await auditDownload(auditCompany.cookie,'business')).status,403,'Reports export alone does not authorize audit exports');
    const auditExportPermission=await db.permission.findUniqueOrThrow({where:{key:'audit.export'}});
    await db.rolePermission.create({data:{roleId:auditCompany.role.id,permissionId:auditExportPermission.id}});
    try{
      assert.equal((await auditDownload(auditCompany.cookie,'business')).status,200);
      assert.equal((await auditDownload(auditCompany.cookie,'security')).status,403);
    }finally{await db.rolePermission.deleteMany({where:{roleId:auditCompany.role.id,permissionId:auditExportPermission.id}});}
    assert.equal((await auditDownload(auditCompany.cookie,'business')).status,403);
    const auditAuditor=await auditLogin('AUDITOR');
    assert.equal((await auditGet(auditAuditor.cookie,'/events?category=business')).status,200);
    assert.equal((await auditGet(auditAuditor.cookie,'/events?category=security')).status,403);
    assert.equal((await auditDownload(auditAuditor.cookie,'business')).status,403);
    const auditSecurityPermission=await db.permission.findUniqueOrThrow({where:{key:'security.view'}});
    await db.rolePermission.create({data:{roleId:auditAuditor.role.id,permissionId:auditSecurityPermission.id}});
    try{assert.equal((await auditGet(auditAuditor.cookie,'/events?category=security')).status,200);assert.equal((await auditGet(auditAuditor.cookie,'/health')).status,403);}
    finally{await db.rolePermission.deleteMany({where:{roleId:auditAuditor.role.id,permissionId:auditSecurityPermission.id}});}

    // Configured notification windows are read from Settings, not fixed SQL constants.
    const reminderSettings=await db.systemSettings.findUniqueOrThrow({where:{id:'global'}});
    const originalLicense=await db.digitalLicense.findUniqueOrThrow({where:{id:licenseId}});
    const dateIn=(days:number)=>{const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()+days);return d;};
    const countCandidate=async(kind:string,key:string,pattern:string)=>(await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM "NotificationCandidate" WHERE "entityType"=${kind} AND "entityId"=${key} AND "activeKey" LIKE ${pattern}`)[0].n;
    const scheduleFixture=await db.maintenanceSchedule.create({data:{resourceId:deviceFixture.id,task:'Reminder window regression',frequency:'Monthly',nextDue:dateIn(10),ownerId:adminIdentity.id,ownerName:adminIdentity.fullName,active:true}});
    try{
      await db.systemSettings.update({where:{id:'global'},data:{licenseReminderDays:7,maintenanceReminderDays:7}});
      await db.digitalLicense.update({where:{id:licenseId},data:{renewal:dateIn(20)}});
      assert.equal(await countCandidate('license',licenseId,'renewal:%'),0n);
      assert.equal(await countCandidate('schedule',scheduleFixture.id,'schedule:%'),0n);
      await db.systemSettings.update({where:{id:'global'},data:{licenseReminderDays:30,maintenanceReminderDays:14}});
      assert.ok(await countCandidate('license',licenseId,'renewal:%')>0n);
      assert.ok(await countCandidate('schedule',scheduleFixture.id,'schedule:%')>0n);
      await db.systemSettings.update({where:{id:'global'},data:{licenseReminderDays:7,maintenanceReminderDays:3}});
      await db.digitalLicense.update({where:{id:licenseId},data:{renewal:dateIn(-1)}});
      await db.maintenanceSchedule.update({where:{id:scheduleFixture.id},data:{nextDue:dateIn(-1)}});
      assert.ok(await countCandidate('license',licenseId,'renewal:%:expired')>0n);
      assert.ok(await countCandidate('schedule',scheduleFixture.id,'schedule:%:overdue')>0n);
    }finally{
      await db.digitalLicense.update({where:{id:licenseId},data:{renewal:originalLicense.renewal}});
      await db.maintenanceSchedule.update({where:{id:scheduleFixture.id},data:{active:false}});
      await db.systemSettings.update({where:{id:'global'},data:{licenseReminderDays:reminderSettings.licenseReminderDays,maintenanceReminderDays:reminderSettings.maintenanceReminderDays}});
    }

    const removeLead=await orgWrite('/departments/'+leadTestDepartmentId,'PATCH',{name:'Lead Auth Integration',branchId:headOfficeRecord.id,leadUserId:null,active:true});
    assert.equal(removeLead.status,200);
    assert.equal((await fetch(base+'/api/v1/auth/me',{headers:{cookie:leadCookies}})).status,401);
    assert.equal((await loginLead()).status,401);
    assert.equal((await db.userCredential.findUniqueOrThrow({where:{userId:leadTestUser.id}})).loginDisabled,true);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:leadTestUser.id},include:{role:true}})).role.key,'EMPLOYEE');
    assert.equal(await db.session.count({where:{userId:leadTestUser.id,revokedAt:null}}),0);
    // Moving to a different department in the same branch also clears the old appointment.
    assert.equal((await orgWrite(leadPath,'PATCH',leadConfig)).status,200);
    const moveLead=await fetch(base+'/api/v1/admin/users/'+leadTestUser.id,{method:'PATCH',headers:{cookie:both,'content-type':'application/json','x-csrf-token':csrf.csrfToken},body:JSON.stringify({departmentId:otherDepartment.id})});
    assert.equal(moveLead.status,200);
    assert.equal((await db.department.findUniqueOrThrow({where:{id:leadTestDepartmentId}})).leadUserId,null);
    assert.equal((await db.user.findUniqueOrThrow({where:{id:leadTestUser.id},include:{role:true}})).role.key,'EMPLOYEE');

    const logout = await fetch(base + '/api/v1/auth/logout', {
      method: 'POST', headers: { cookie: both, 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken }, body: '{}'
    });
    assert.equal(logout.status, 204);
    const after = await fetch(base + '/api/v1/auth/me', { headers: { cookie: both } });
    assert.equal(after.status, 401);
  } finally {
    server.close();
    await db.$disconnect();
  }
});
