import { lockBodyScroll } from '../components/body-scroll-lock';
import { OrganizationFilters,useOrganizationFilter } from '../components/OrganizationFilters';
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeftRight, Check, Copy, X } from 'lucide-react';
import { Button, Input, SearchInput, Select, Textarea } from '../components/ui';
import { useAuth } from '../auth/AuthGate';
import { useToast } from '../components/toast';

type Role = { id: string; key: string; name: string; protected: boolean };
type Branch = { id: string; name: string; kind?:string };
type Department = { id: string; name: string; branchId?: string };
type Link = {path:string;url:string|null;kind:'ACTIVATE'|'RESET';expiresAt:string};
type Account = {
  id: string; name: string; email: string; role: Role; branch: Branch;
  department: Department | null; active: boolean; pendingActivation: boolean;loginEligible?:boolean;leadDepartmentIds?:string[];
  phone: string; lastActive: string | null;
  accountState:'Inactive'|'Directory only'|'Pending activation'|'Reset required'|'Activated';
  invitation:{kind:'ACTIVATE'|'RESET';expiresAt:string;status:'Valid'|'Expired'}|null;
};
type Lookups = { roles: Role[]; branches: Branch[]; departments: Department[] };
export type AdminSummary = { total: number; active: number; inactive: number; roles: number; branches: number };
type FormValues = {
  name: string; email: string; roleId: string; branchId: string;
  departmentId: string; active: boolean; phone: string;
};

async function readError(response: Response) {
  const data = await response.json().catch(() => ({})) as { error?: { message?: string } };
  return data.error?.message || 'Request failed. Please try again.';
}
async function api<T>(path: string, options?: { method: 'POST' | 'PATCH'; body: object }): Promise<T> {
  let init: RequestInit = { credentials: 'same-origin', cache: 'no-store' };
  if (options) {
    const csrf = await fetch('/api/v1/auth/csrf', { credentials: 'same-origin', cache: 'no-store' });
    if (!csrf.ok) throw new Error('Unable to initialize secure request.');
    const token = await csrf.json() as { csrfToken: string };
    init = {
      ...init, method: options.method,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token.csrfToken },
      body: JSON.stringify(options.body)
    };
  }
  const result = await fetch('/api/v1/admin' + path, init);
  if (!result.ok) throw new Error(await readError(result));
  return result.status === 204 ? undefined as T : result.json() as Promise<T>;
}

function Initials({ name }: { name: string }) {
  return <span className="am-avatar">{name.trim().split(/\s+/).slice(0,2).map(word => word.charAt(0)).join('').toUpperCase()}</span>;
}
function Status({ user }: { user: Account }) {
  // Account status remains active/inactive for directory records; credential readiness is separate.
  const label = !user.active ? 'Inactive' : user.pendingActivation ? 'Pending' : 'Active';
  return <span className={'am-status ' + (label === 'Pending' ? 'inactive' : label.toLowerCase())}><i/>{label}</span>;
}
function Modal({ title, description, close, children, footer, drawer = false }: {
  title: string; description: string; close: () => void; children: ReactNode;
  footer: ReactNode; drawer?: boolean;
}) {
  useEffect(() => {
    const unlock=lockBodyScroll();
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('.ui-select-options')) close();
    };
    document.addEventListener('keydown', handler);
    return () => { document.removeEventListener('keydown', handler); unlock(); };
  }, [close]);
  return <div className={'am-overlay ' + (drawer ? '' : 'am-center')} onMouseDown={close}>
    <section className={'am-modal ' + (drawer ? 'am-drawer' : 'am-form-modal')} role="dialog" aria-modal="true"
      aria-label={title} onMouseDown={e => e.stopPropagation()}>
      <header className="am-modal-header"><div><h2>{title}</h2><p className="ui-supporting-text">{description}</p></div>
        <button type="button" className="am-close" aria-label="Close" onClick={close}><X size={16}/></button></header>
      <div className="am-modal-body">{children}</div>
      <footer className="am-modal-footer">{footer}</footer>
    </section>
  </div>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="am-field"><span>{label}</span>{children}</label>;
}
function Form({ user, lookups, close, saved }: {
  user: Account | null; lookups: Lookups; close: () => void;
  saved: (invitation: Link | null) => void;
}) {
  const [form, setForm] = useState<FormValues>({
    name: user?.name ?? '', email: user?.email ?? '',
    roleId: user?.role.id ?? lookups.roles.find(r => r.key === 'EMPLOYEE')?.id ?? lookups.roles[0]?.id ?? '',
    branchId: user?.branch.id ?? lookups.branches[0]?.id ?? '',
    departmentId: user?.department?.id ?? '', active: user?.active ?? true, phone: user?.phone ?? ''
  });
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [passwordNote, setPasswordNote] = useState(false);
  const { user: principalUser } = useAuth();
  const isSelf = user?.id === principalUser.id;
  const isProtected = user?.role.protected ?? false;
  const branches = lookups.branches;
  const departments = lookups.departments.filter(d => d.branchId === form.branchId && lookups.branches.find(b=>b.id===form.branchId)?.kind!=='STORE');
  const isStore=branches.find(b=>b.id===form.branchId)?.kind==='STORE';
  const roleOptions = lookups.roles.filter(r => (!r.protected || user?.role.id === r.id)&&(!['DEPARTMENT_LEAD','BRANCH_MANAGER'].includes(r.key)||user?.role.id===r.id)&&(!isStore||['EMPLOYEE','BRANCH_MANAGER'].includes(r.key)));
  const assignableRoles = isSelf || isProtected || user?.role.key==='BRANCH_MANAGER' ? lookups.roles.filter(r => r.id === user?.role.id) : roleOptions;
  const change = (key: keyof FormValues, value: string | boolean) => {
    setForm(old => ({ ...old, [key]: value, ...(key === 'branchId' ? { departmentId: '', ...(branches.find(b=>b.id===value)?.kind==='STORE'&&!lookups.roles.some(r=>r.id===old.roleId&&['EMPLOYEE','BRANCH_MANAGER'].includes(r.key))?{roleId:lookups.roles.find(r=>r.key==='EMPLOYEE')?.id??''}:{}) } : {}) }));
    setError('');
  };
  const selectedRole = lookups.roles.find(r => r.id === form.roleId);
  const selectedBranch = branches.find(b => b.id === form.branchId);
  const selectedDepartment = lookups.departments.find(d => d.id === form.departmentId);
  const closeModal = useCallback(() => review ? setReview(false) : close(), [review, close]);

  function validate() {
    if (form.name.trim().split(/\s+/).length < 2) { setError('Enter first and last name.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) { setError('Enter a valid work email.'); return; }
    if (!selectedRole || !selectedBranch || (isStore&&!['EMPLOYEE','BRANCH_MANAGER'].includes(selectedRole.key))) { setError('Choose role and branch.'); return; }
    setReview(true);
    setError('');
  }
  async function save() {
    if (pending) return;
    setPending(true); setError('');
    try {
      const body = {
        name: form.name.trim(), email: form.email.trim(), roleId: form.roleId, branchId: form.branchId,
        departmentId: form.departmentId || null, active: form.active, phone: form.phone.trim() || null
      };
      if (user) {
        await api('/users/' + user.id, { method: 'PATCH', body });
        saved(null);
      } else {
        const result = await api<{ invitation: Link | null }>('/users', { method: 'POST', body });
        saved(result.invitation);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save account.');
    } finally { setPending(false); }
  }
  return <Modal title={review ? 'Review account details' : user ? 'Edit user account' : 'Create employee account'}
    description={review ? 'Review the information before saving it in PostgreSQL.' : 'Assign one role and one primary branch. Leadership roles come from Organization appointments.'}
    close={closeModal}
    footer={<>
      <Button onClick={review ? () => setReview(false) : close}>{review ? 'Back to edit' : 'Cancel'}</Button>
      <span className="am-spacer"/>
      <Button variant="primary" disabled={pending} onClick={review ? () => void save() : validate}>
        {pending ? 'Saving...' : review ? (user ? 'Save changes' : 'Create account') : 'Review changes'}
      </Button>
    </>}>
    {review ? <div className="am-summary">
      {[
        ['Full name', form.name], ['Email', form.email], ['Role', selectedRole?.name ?? '—'],
        ['Branch', selectedBranch?.name ?? '—'], ['Department', selectedDepartment?.name ?? 'None'],
        ['Status', form.active ? 'Active' : 'Inactive'], ['Phone', form.phone || 'Not provided']
      ].map(([label, value]) => <div className="am-display-field" key={label}><small>{label}</small><strong>{value}</strong></div>)}
    </div> : <div className="am-form-grid">
      <Field label="Full name *"><Input aria-label="Full name" value={form.name} onChange={e => change('name', e.target.value)} placeholder="First and last name"/></Field>
      <Field label="Work email *"><Input type="email" aria-label="Work email" value={form.email} onChange={e => change('email', e.target.value)} placeholder="name@company.com"/></Field>
      <Field label="Role *"><Select label="Role" value={selectedRole?.name ?? ''}
        options={assignableRoles.map(r => r.name)} onChange={name => change('roleId', lookups.roles.find(r => r.name === name)?.id ?? form.roleId)}/></Field>
      <Field label="Primary branch *"><Select label="Primary branch" value={selectedBranch?.name ?? ''}
        options={branches.map(b => b.name)} onChange={name => change('branchId', branches.find(b => b.name === name)?.id ?? form.branchId)}/></Field>
      <Field label="Department"><Select label="Department"
        value={selectedDepartment?.name ?? 'No department'}
        options={['No department', ...departments.map(d => d.name)]}
        onChange={name => change('departmentId', departments.find(d => d.name === name)?.id ?? '')}/></Field>
      <Field label="Account status"><Select label="Account status" value={form.active ? 'Active' : 'Inactive'}
        options={isSelf || isProtected ? ['Active'] : ['Active', 'Inactive']}
        onChange={name => change('active', name === 'Active')}/></Field>
      <Field label="Phone"><Input aria-label="Phone" type="tel" placeholder="+995 ..." value={form.phone}
        onChange={e => change('phone', e.target.value)}/></Field>
      <Field label="Access scope"><Input aria-label="Access scope" readOnly value={selectedRole?.key==='BRANCH_MANAGER'?'Official branch appointment':selectedRole?.key==='DEPARTMENT_LEAD'?'Official department appointment':'Assigned role + primary branch'}/></Field>
    </div>}
    <p className="am-info ui-supporting-text">{user
      ? 'Changes to role, branch, account status or email revoke active sessions. Every update is audited.'
      : 'Eligible new accounts receive a single-use link for manual delivery. Directory-only employees never receive a login link.'}</p>
    {user && (form.branchId!==user.branch.id || (form.departmentId||null)!==(user.department?.id??null)) && <p className="am-info ui-supporting-text">Resolve incompatible resource custody, license allocations and operational responsibilities before moving this employee. Changing location never moves assets automatically.</p>}
    {user && user.active && !form.active && <p className="am-info ui-supporting-text">Deactivation revokes access but preserves custody and other outstanding responsibilities. Authorized managers can reconcile them separately.</p>}
    {error && <p className="am-error" role="alert">{error}</p>}
    {passwordNote && <p className="am-info ui-supporting-text">Account passwords are set using the separate secure activation/reset flow.</p>}
  </Modal>;
}
function ResetDialog({ user, close, saved }: {
  user: Account; close: () => void; saved: (invitation: Link) => void;
}) {
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function reset() {
    if (pending) return;
    if (reason.trim().length < 10) { setError('Enter at least 10 characters explaining this reset.'); return; }
    setPending(true); setError('');
    try {
      const result = await api<{ invitation: Link }>(
        '/users/' + user.id + '/reset-password', { method: 'POST', body: { reason: reason.trim() } }
      );
      saved(result.invitation);
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to reset credentials.'); }
    finally { setPending(false); }
  }
  const activation=user.accountState==='Pending activation';
  return <Modal title={activation?'Issue activation link':'Reset employee password'} description={user.name + ' · ' + user.email} close={()=>{if(!pending)close();}}
    footer={<><Button disabled={pending} onClick={close}>Cancel</Button><span className="am-spacer"/>
      <Button variant="primary" disabled={pending} onClick={() => void reset()}>{pending ? 'Processing...' : activation?'Issue activation link':'Issue reset link'}</Button></>}>
    <div className="am-form-grid">
      <Field label="Employee"><Input readOnly value={user.name}/></Field>
      <Field label="Session policy"><Input readOnly value="Revoke all active sessions"/></Field>
      <div className="am-span-full"><Field label="Administrative reason *">
        <Textarea rows={3} value={reason} onChange={e => { setReason(e.target.value); setError(''); }}
          placeholder="Explain why the password reset is required."/>
      </Field></div>
    </div>
    <p className="am-info ui-supporting-text">{activation?'The new link replaces any previous link and expires in 60 minutes.':'The old password stops working immediately, all active sessions are revoked, and the new link expires in 15 minutes.'} Verify the recipient’s identity before sharing privately. This action is audited.</p>
    {error && <p className="am-error" role="alert">{error}</p>}
  </Modal>;
}
function AccountDetails({ user, close, onEdit, onReset }: {
  user: Account; close: () => void; onEdit: () => void; onReset: () => void;
}) {
  const { user: me } = useAuth();
  return <Modal drawer title={user.name} description={'Employee account · ' + user.id} close={close}
    footer={<><Button onClick={close}>Close</Button><span className="am-spacer"/>
      <Button onClick={onReset} disabled={!user.active || user.id === me.id || user.loginEligible===false}>{user.accountState==='Pending activation'?'Issue / regenerate activation link':user.accountState==='Reset required'?'Regenerate reset link':'Reset password'}</Button>
      <Button variant="primary" onClick={onEdit}>Edit account</Button></>}>
    <div className="am-detail-pills"><Status user={user}/>
      {!!user.leadDepartmentIds?.length&&<span className="am-status active">Department Lead</span>}{user.role.protected && <span className="am-status protected">Protected</span>}</div>
    <div className="am-summary">
      {[
        ['Email', user.email], ['Role', user.role.name], ['Branch', user.branch.name],
        ['Department', user.department?.name || '—'],['Login access',user.loginEligible?'Allowed':'Directory only'], ['Phone', user.phone || '—'],
        ['Login status', user.accountState], ['Link status',user.invitation?user.invitation.status+' · '+new Date(user.invitation.expiresAt).toLocaleString():'No outstanding link'],
        ['Last active', user.lastActive ? new Date(user.lastActive).toLocaleString() : 'Never']
      ].map(([label, value]) => <div className="am-display-field" key={label}><small>{label}</small><strong>{value}</strong></div>)}
    </div>
    <section className="am-detail-section"><h3>Access policy</h3>
      <p className="am-muted-copy ui-supporting-text">One role and primary branch per user. Permissions and branch scope are enforced by the backend.</p>
    </section>
    <section className="am-detail-section"><h3>Security</h3>
      <p className="am-muted-copy ui-supporting-text">Inactive accounts cannot sign in. Resetting credentials invalidates existing sessions.</p>
    </section>
  </Modal>;
}
function InvitationDialog({ invitation, close }: { invitation: Link; close: () => void }) {
  const fullUrl=invitation.url??new URL(invitation.path,location.origin).href;
  const [copied,setCopied]=useState(false);
  const toast=useToast();
  const reset=invitation.kind==='RESET';
  return <Modal title={reset?'One-time password reset link':'One-time activation link'} description="Manual delivery · The secret is shown only once."
    close={close} footer={<><span className="am-spacer"/><Button variant="primary" onClick={close}>Done</Button></>}>
    <div className="am-invitation-content">
      <p className="am-info am-invitation-guidance ui-supporting-text">Verify the recipient’s identity and share this link only through a trusted private channel. No email is sent. The recipient should open it in their own browser. The link expires in {reset?'15':'60'} minutes.</p>
      <div className="am-display-field am-invitation-link"><small>Expires at</small><strong>{new Date(invitation.expiresAt).toLocaleString()}</strong></div>
      <div className="am-display-field am-invitation-link"><small>{reset?'Password reset link':'Activation link'}</small><strong>{fullUrl}</strong></div>
      <div className="am-invitation-actions"><Button onClick={()=>{
        if(!navigator.clipboard){toast.warning('Clipboard unavailable. Select and copy the link manually.');return;}
        void navigator.clipboard.writeText(fullUrl).then(()=>setCopied(true)).catch(()=>toast.warning('Clipboard unavailable. Select and copy the link manually.'));
      }} icon={copied?<Check size={16}/>:<Copy size={16}/>} >{copied?'Copied':'Copy link'}</Button></div>
    </div>
  </Modal>;
}
export default function AdministrationUsers({ openCreate, closeCreate, onSummary }: {
  openCreate: boolean; closeCreate: () => void; onSummary: (value: AdminSummary) => void;
}) {
  const [users, setUsers] = useState<Account[]>([]);
  const [lookups, setLookups] = useState<Lookups>({ roles: [], branches: [], departments: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('All roles');
  const [branch, setBranch] = useState('All branches');
  const organizationFilter=useOrganizationFilter();
  const [departmentFilter,setDepartmentFilter]=useState('All departments');
  const [status, setStatus] = useState('All statuses');
  const [selected, setSelected] = useState<Account | null>(null);
  const [editing, setEditing] = useState<Account | null>(null);
  const [resetting, setResetting] = useState<Account | null>(null);
  const [invite, setInvite] = useState<Link | null>(null);
  const toast = useToast();
  const { user: me } = useAuth();

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [accounts, refs, summary] = await Promise.all([
        api<{ users: Account[] }>('/users'),
        api<Lookups>('/lookups'),
        api<AdminSummary>('/summary')
      ]);
      setUsers(accounts.users); setLookups(refs); onSummary(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot load Administration users.');
    } finally { setLoading(false); }
  }, [onSummary]);
  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => users.filter(u => {
    const query = search.trim().toLowerCase();
    const state = !u.active ? 'Inactive' : u.pendingActivation ? 'Pending' : 'Active';
    return (!query || [u.name, u.email, u.role.name, u.branch.name, u.department?.name || ''].some(x => x.toLowerCase().includes(query)))
      && (role === 'All roles' || u.role.name === role)
      && (branch === 'All branches' || u.branch.name === branch) && organizationFilter.matches(u.branch.id)
      && (status === 'All statuses' || state === status) && (departmentFilter==='All departments'||u.department?.name===departmentFilter);
  }), [users, search, role, branch, status,organizationFilter,departmentFilter]);
  function saved(invitation: Link | null) {
    setEditing(null); closeCreate(); setSelected(null); setResetting(null);
    if (invitation) setInvite(invitation);
    else toast.success('Account updated successfully.');
    void load();
  }
  const isCreating = openCreate;
  const closeNew = closeCreate;
  function onRowKey(e: KeyboardEvent<HTMLTableRowElement>, user: Account) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(user); }
  }
  return <>
    <div className="am-toolbar">
      <SearchInput className="am-search" aria-label="Search users" placeholder="Search users, emails or branches..."
        value={search} onChange={e => setSearch(e.target.value)}/>
      <Select className="am-filter" label="Filter role" options={['All roles', ...lookups.roles.map(r => r.name)]} value={role} onChange={setRole}/>
      <Select className="am-filter" label="Filter user status" options={['All statuses','Active','Inactive','Pending']} value={status} onChange={setStatus}/>
      <OrganizationFilters filter={organizationFilter}/><Select label="Filter department" value={departmentFilter} options={['All departments',...new Set(users.filter(u=>organizationFilter.matches(u.branch.id)).flatMap(u=>u.department?[u.department.name]:[])),...(departmentFilter==='All departments'?[]:[departmentFilter])].filter((v,i,a)=>a.indexOf(v)===i)} onChange={setDepartmentFilter}/><Button onClick={()=>{setSearch('');setRole('All roles');setStatus('All statuses');setBranch('All branches');setDepartmentFilter('All departments');organizationFilter.reset();}}>Clear filters</Button>{!organizationFilter.branches.length&&<Select className="am-filter" label="Filter branch" options={['All branches', ...lookups.branches.map(b => b.name)]} value={branch} onChange={setBranch}/>}
    </div>
    {error && <div className="am-empty" role="alert">{error} <Button onClick={() => void load()}>Retry</Button></div>}
    {loading ? <div className="am-empty">Loading users from PostgreSQL...</div> : <>
      <div className="am-table-scroll"><table className="am-table am-users-table">
        <thead><tr><th>EMPLOYEE</th><th>ROLE</th><th>BRANCH / DEPARTMENT</th><th>STATUS</th><th>LAST ACTIVE</th><th aria-label="Actions"/></tr></thead>
        <tbody>{visible.map(user => <tr key={user.id} role="button" tabIndex={0}
          aria-label={'Open account of ' + user.name} onClick={() => setSelected(user)}
          onKeyDown={e => onRowKey(e, user)}>
          <td><div className="am-person"><Initials name={user.name}/><div><strong>{user.name}</strong><small>{user.email}</small></div></div></td>
          <td><strong>{user.role.name}</strong></td>
          <td><strong>{user.branch.name}</strong><small>{user.department?.name || '—'}</small></td>
          <td><div className="ui-status-stack"><Status user={user}/>{user.active&&user.pendingActivation&&<small className="ui-status-detail">{user.accountState}</small>}</div></td>
          <td className="am-muted">{user.lastActive ? new Date(user.lastActive).toLocaleString() : 'Never'}</td>
          <td className="am-action"><ArrowLeftRight size={17}/></td>
        </tr>)}</tbody>
      </table></div>
      {!visible.length && <div className="am-empty">No users found for the selected filters.</div>}
      <div className="am-table-footer">{visible.length} of {users.length} actual PostgreSQL accounts shown · changes are audited.</div>
    </>}
    {selected && <AccountDetails user={selected} close={() => setSelected(null)}
      onEdit={() => { setEditing(selected); setSelected(null); }}
      onReset={() => { setResetting(selected); setSelected(null); }}/>}
    {(isCreating || editing) && !!lookups.roles.length && !!lookups.branches.length &&
      <Form user={editing} lookups={lookups} close={() => { setEditing(null); closeNew(); }} saved={saved}/>}
    {resetting && <ResetDialog user={resetting} close={() => setResetting(null)} saved={saved}/>}
    {invite && <InvitationDialog invitation={invite} close={() => setInvite(null)}/>}
  </>;
}
