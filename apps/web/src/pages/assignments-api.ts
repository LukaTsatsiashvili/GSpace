export type ItemStatus =
  'PENDING' | 'ACCEPTED' | 'ISSUE_REPORTED' | 'RETURN_REQUESTED' |
  'RETURNED' | 'TRANSFER_PENDING' | 'TRANSFERRED' | 'CANCELLED';
export type AssignmentStatus =
  'Pending confirmation' | 'Partially accepted' | 'Active' | 'Issue reported' |
  'Return requested' | 'Transfer pending' | 'Completed' | 'Cancelled';
export type AssignmentAsset = {
  itemId: string; resourceId: string; id: string; name: string; condition: string;
  departmentId:string|null; currentCondition:string;
  receipt: ItemStatus; sourceItemId: string | null; sourceRecipientId: string | null;
  receiptNotes: string; acceptedAt: string | null; returnedAt: string | null;
  returnCondition: string | null;
  evidence: { filename: string; mimeType: string; byteSize: number } | null;
};
export type Assignment = {
  id: string; code: string; kind: 'BRANCH_ISSUE' | 'EMPLOYEE_TRANSFER';
  branchId: string; branch: string; recipientId: string; employee: string;
  issuedBy: string; issued: string; returnDue: string | null;
  status: AssignmentStatus; notes: string; assets: AssignmentAsset[];
  activity: { id: string; title: string; detail: string; details: {
    confirmationMode?: string; recordedByUserId?: string; recipientId?: string; note?: string;
  } | null }[];
};
export type Recipient = { id: string; fullName: string; branchId: string; departmentId:string|null };
export type AvailableAsset = { id: string; assetCode: string; name: string; condition: string; branchId: string;departmentId:string|null };
export type Lookups = {
  recipients: Recipient[]; availableAssets: AvailableAsset[];
  branches: { id: string; name: string }[]; canManage: boolean;
};
export type Summary = { active: number; pending: number; returns: number; completed: number };
export type Receipt = {
  itemId: string; decision: 'ACCEPT' | 'REPORT_ISSUE'; notes: string; damageReported?: boolean;
  evidence?: { filename: string; mimeType: string; base64: string };
};
async function request<T>(path: string, body?: object): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    const csrf = await fetch('/api/v1/auth/csrf', { credentials: 'same-origin', cache: 'no-store' });
    if (!csrf.ok) throw Error('Unable to initialize secure request');
    const payload = await csrf.json() as { csrfToken: string };
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = payload.csrfToken;
  }
  const response = await fetch('/api/v1/assignments' + path, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
    cache: 'no-store', headers, ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: { message?: string } };
    throw Error(data.error?.message || 'Assignment operation failed');
  }
  return response.json() as Promise<T>;
}
export const assignmentsApi = {
  one: (id:string) => request<{assignment:Assignment}>('/'+encodeURIComponent(id)),
  list: () => request<{ assignments: Assignment[]; summary: Summary; truncated: boolean }>('/'),
  lookups: () => request<Lookups>('/lookups'),
  issue: (data: { recipientId: string; resourceIds: string[]; dueAt: string | null; notes: string }) =>
    request<{ id: string; code: string }>('/', data),
  receipt: (id: string, decisions: Receipt[], onBehalfOf = false) =>
    request<{ ok: boolean }>('/' + encodeURIComponent(id) + '/receipt', { decisions, onBehalfOf }),
  requestReturn: (id: string, itemIds: string[]) =>
    request<{ ok: boolean }>('/' + encodeURIComponent(id) + '/returns/request', { itemIds }),
  verifyReturn: (id: string, items: { itemId: string; condition: string }[]) =>
    request<{ ok: boolean }>('/' + encodeURIComponent(id) + '/returns/verify', { items }),
  transfer: (id: string, data: { recipientId: string; itemIds: string[]; dueAt: string | null; notes: string }) =>
    request<{ id: string; code: string }>('/' + encodeURIComponent(id) + '/transfers', data),
  cancelTransfer: (id: string) =>
    request<{ ok: boolean }>('/' + encodeURIComponent(id) + '/transfers/cancel', {})
};

/** Export selected, server-authorized assignments; the server records the download in Security Audit. */
export async function exportAssignmentsCsv(ids: string[]): Promise<void> {
  const csrf = await fetch('/api/v1/auth/csrf', { credentials: 'same-origin', cache: 'no-store' });
  if (!csrf.ok) throw Error('Could not initialize secure export');
  const { csrfToken } = await csrf.json() as { csrfToken: string };
  const response = await fetch('/api/v1/assignments/export', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ ids })
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
    throw Error(result.error?.message ?? 'Assignment export failed');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'gspace-assignments.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadEvidence(assignmentId: string, itemId: string, filename: string): Promise<void> {
  const url = '/api/v1/assignments/' + encodeURIComponent(assignmentId) + '/items/' +
    encodeURIComponent(itemId) + '/evidence';
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw Error('Could not download the receipt photo');
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
