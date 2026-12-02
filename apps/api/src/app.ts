import { Prisma } from '@prisma/client';
import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ZodError } from 'zod';
import authRouter from './routes/auth.js';
import adminRouter from './routes/admin.js';
import adminUsersRouter from './routes/admin-users.js';
import adminRolesRouter from './routes/admin-roles.js';
import adminOrganizationRouter from './routes/admin-organization.js';
import resourcesRouter from './routes/resources.js';
import assignmentsRouter from './routes/assignments.js';
import organizationCatalog from './routes/organization-catalog.js';
import departmentLeadRouter from './routes/department-lead.js';
import maintenanceRouter from './routes/maintenance.js';
import licensesRouter from './routes/licenses.js';
import inventoryRouter from './routes/inventory.js';
import transfersRouter from './routes/transfers.js';
import approvalsRouter from './routes/approvals.js';
import { csrfGuard } from './security/auth.js';
import auditRouter from './routes/audit.js';
import overviewRouter from './routes/overview.js';
import notificationsRouter from './routes/notifications.js';
import settingsRouter from './routes/settings.js';
import { diagnosticObserver } from './security/diagnostics.js';

export const app = express();
const origin = new URL(process.env.WEB_ORIGIN || 'http://localhost:5173').origin;

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin, credentials: true }));
app.use(diagnosticObserver);
app.use(express.json({ limit: '12mb', type: 'application/json' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'gspace-api' });
});

app.use('/api/v1', csrfGuard);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/department-lead', departmentLeadRouter);
app.use('/api/v1/organization', organizationCatalog);
app.use('/api/v1/admin', adminUsersRouter);
app.use('/api/v1/admin', adminRolesRouter);
app.use('/api/v1/admin', adminOrganizationRouter);
app.use('/api/v1/admin', adminRouter);
app.use('/api/v1/resources', resourcesRouter);
app.use('/api/v1/assignments', assignmentsRouter);
app.use('/api/v1/approvals', approvalsRouter);
app.use('/api/v1/transfers', transfersRouter);
app.use('/api/v1/inventory', inventoryRouter);
app.use('/api/v1/licenses', licensesRouter);
app.use('/api/v1/maintenance', maintenanceRouter);
app.use('/api/v1/audit', auditRouter);
app.use('/api/v1/overview', overviewRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/settings', settingsRouter);
app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API endpoint not found' } });
});

const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Invalid request data' } });
    return;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2004') { res.status(409).json({error:{code:'CONFLICT',message:'Resource is locked by an active workflow or database constraint'}}); return; }
  console.error('API request failed; request ID:', res.getHeader('X-Request-ID'));
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
};
app.use(errorHandler);
