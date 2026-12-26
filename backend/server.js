import express from 'express';
import cors from 'cors';
import pkg from 'pg';
import dotenv from 'dotenv';

import authRouter      from './routes/auth.js';
import usersRouter     from './routes/users.js';
import rolesRouter     from './routes/roles.js';
import productsRouter  from './routes/products.js';
import customersRouter from './routes/customers.js';
import branchesRouter  from './routes/branches.js';
import suppliersRouter from './routes/suppliers.js';
import territoriesRouter from './routes/territories.js';
import dashboardRouter from './routes/dashboard.js';
import branchManagerRouter from './routes/branchManager.js';
import reportsRouter  from './routes/reports.js';
import inventoryRouter from './routes/inventory.js';
import adminRouter     from './routes/admin.js';
import permissionsRouter from './routes/permissions.js';
import productCategoriesRouter from './routes/productCategories.js';
import digitalReceiptsRouter from './routes/digitalReceipts.js';
import sawResultsRouter from './routes/sawResults.js';
import salesRouter     from './routes/sales.js';
import collectorRouter from './routes/collector.js';
import notificationsRouter from './routes/notifications.js';
import customerPortalRouter from './routes/customerPortal.js';
import approvalsRouter from './routes/approvals.js';
import operationalAlertsRouter from './routes/operationalAlerts.js';
import systemRouter from './routes/system.js';
import syncRouter from './routes/sync.js';
import securityRouter from './routes/security.js';
import { requireAuth, requireBranchScope } from './middleware/auth.js';
import { ensureSchema } from './lib/ensureSchema.js';
import { loadProductImage } from './lib/productImages.js';
import { startOperationalNotificationSweep } from './lib/operationalNotifications.js';
import { startSecurityMonitor } from './lib/security/monitor.js';
import { startUserInactivitySweep } from './lib/userAccounts.js';
import { startBranchStatusSweep } from './lib/branchPolicies.js';
import { startCatalogInactivitySweep } from './lib/catalogPolicies.js';
import { startSalesAssignmentAutoClose } from './lib/jobs/salesAssignmentAutoClose.js';
import { startSpotCashMissedPickupJob } from './lib/jobs/spotCashMissedPickupJob.js';
import { startSawDailyRefreshJob } from './lib/jobs/sawDailyRefreshJob.js';
import { startSystemBackupJob } from './lib/jobs/systemBackupJob.js';
import { createSecurityRequestInspector } from './lib/security/requestInspector.js';
import { isMailConfigured } from './lib/mail.js';
import { getMaintenanceState } from './lib/maintenanceMode.js';

import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config();
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Pool } = pkg;
const app = express();

// ──────────────────────────────────────────────────────────────────────────────
// MIDDLEWARE
// ──────────────────────────────────────────────────────────────────────────────
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5173',
  process.env.FRONTEND_URL, // e.g. https://corvex-1.onrender.com
].filter(Boolean).map((origin) => origin.replace(/\/$/, ''));

app.use(cors({
  origin(origin, callback) {
    // Allow non-browser tools (curl/Postman) with no Origin header
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['X-Session-Token'],
  credentials: true,
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// ──────────────────────────────────────────────────────────────────────────────
// DATABASE CONNECTION
// ──────────────────────────────────────────────────────────────────────────────
if (!process.env.DB_PASSWORD) {
  console.error('DB_PASSWORD is not set. Refusing to start.');
  process.exit(1);
}

const pool = new Pool({
  user:     process.env.DB_USER     || 'postgres',
  host:     process.env.DB_HOST     || 'localhost',
  database: process.env.DB_NAME     || 'corvex',
  password: process.env.DB_PASSWORD,
  port:     Number(process.env.DB_PORT) || 5432,
  max:      10,          // max connections in pool
  idleTimeoutMillis:    30000,
  connectionTimeoutMillis: 5000,
});

// An idle client dropped by PostgreSQL emits 'error' on the pool; without a listener Node exits the API.
pool.on('error', (err) => {
  console.error('[DB] Idle client error:', err.message);
});

// Make pool and technical limits available to all routes via app.locals
app.locals.pool = pool;
app.locals.technicalLimits = {
  requestBodyLimit: '2 MB',
  dbPoolMax: 10,
  dbConnectionTimeoutMs: 5000,
};

// Live request threat inspection (runs for all API traffic, including unauthenticated)
app.use(createSecurityRequestInspector(pool));

async function connectDatabase() {
  try {
    const client = await pool.connect();
    const result = await client.query('SELECT current_database(), current_user, version()');
    const { current_database, current_user } = result.rows[0];
    console.log(`✅ PostgreSQL connected — database: "${current_database}", user: "${current_user}"`);

    await ensureSchema(client);

    client.release();
    return true;
  } catch (err) {
    console.error('❌ Failed to connect to PostgreSQL:', err.message);
    console.error('   Check your .env DB credentials and ensure PostgreSQL is running.');
    return false;
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// ROUTES
// Auth is public (no middleware before it).
// All other routes require a valid session (requireAuth).
// Data routes that are branch-scoped also run requireBranchScope so that
// Branch Manager users can never read or write another branch's data even via
// direct API calls.
// ──────────────────────────────────────────────────────────────────────────────
app.use('/api/auth',      authRouter);

// Catalog photos are shown in <img> tags, which cannot send the session token.
app.get('/api/products/:id/image', async (req, res) => {
  try {
    const image = await loadProductImage(req.params.id);
    if (!image) return res.status(404).end();
    res.set('Content-Type', image.mime);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    return res.status(200).send(image.buffer);
  } catch (err) {
    console.error('[Products] GET /:id/image error:', err.message);
    return res.status(500).end();
  }
});

// Protected routes — identity required
app.use('/api/users',     requireAuth, usersRouter);
app.use('/api/roles',     requireAuth, rolesRouter);
app.use('/api/permissions', requireAuth, permissionsRouter);
app.use('/api/products',  requireAuth, requireBranchScope, productsRouter);
app.use('/api/branches',  requireAuth, branchesRouter);
app.use('/api/suppliers', requireAuth, suppliersRouter);
app.use('/api/territories', requireAuth, requireBranchScope, territoriesRouter);
app.use('/api/product-categories', requireAuth, productCategoriesRouter);
app.use('/api/digital-receipts', requireAuth, digitalReceiptsRouter);
app.use('/api/saw-results', requireAuth, sawResultsRouter);

// Branch-scoped routes — identify + branch enforcement
app.use('/api/customers', requireAuth, requireBranchScope, customersRouter);
app.use('/api/dashboard', requireAuth, requireBranchScope, dashboardRouter);
app.use('/api/branch-manager', requireAuth, requireBranchScope, branchManagerRouter);
app.use('/api/reports', requireAuth, requireBranchScope, reportsRouter);
app.use('/api/inventory', requireAuth, requireBranchScope, inventoryRouter);
app.use('/api/sales',      requireAuth, requireBranchScope, salesRouter);
app.use('/api/collector',  requireAuth, requireBranchScope, collectorRouter);
app.use('/api/customer-portal', requireAuth, customerPortalRouter);
app.use('/api/notifications', requireAuth, notificationsRouter);
app.use('/api/approvals', requireAuth, approvalsRouter);
app.use('/api/operational-alerts', requireAuth, operationalAlertsRouter);

// Admin routes — identify required
app.use('/api/admin', requireAuth, adminRouter);
app.use('/api/system', requireAuth, systemRouter);
app.use('/api/sync', requireAuth, syncRouter);
app.use('/api/security', requireAuth, securityRouter);

app.get('/api/health', async (req, res) => {
  const maintenance = await getMaintenanceState(pool);
  res.json({
    success: true,
    message: maintenance.enabled ? 'CORVEX API is in maintenance mode.' : 'CORVEX API is healthy.',
    maintenanceMode: Boolean(maintenance.enabled),
    features: ['territories-assignable-users', 'users-middle-name', 'collector-saw-priority', 'collector-osrm-routing'],
  });
});

// Health Check
app.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'CORVEX Backend API is running.',
    version: '1.0.0',
    endpoints: [
      'GET  /api/auth/public-config',
      'POST /api/auth/login',
      'POST /api/auth/password-reset-request',
      'GET  /api/users',
      'POST /api/users',
      'PUT  /api/users/:id',
      'DEL  /api/users/:id',
      'GET  /api/users/:id/permissions',
      'PUT  /api/users/:id/permissions',
      'GET  /api/roles',
      'PUT  /api/roles/:id/permissions',
      'GET  /api/products',
      'GET  /api/products/:id',
      'POST /api/products',
      'PUT  /api/products/:id',
      'GET  /api/customers',
      'GET  /api/customers/:id',
      'POST /api/customers',
      'PUT  /api/customers/:id',
      'GET  /api/dashboard/system-health',
      'GET  /api/dashboard/user-stats',
      'GET  /api/dashboard/inventory-health',
      'GET  /api/dashboard/recent-audit',
      'GET  /api/dashboard/branches',
      'GET  /api/dashboard/branch-summary?branch_id=<id>',
      'GET  /api/reports/collection',
      'GET  /api/reports/sales',
      'GET  /api/reports/inventory',
      'GET  /api/reports/delinquency',
      'GET  /api/reports/compliance',
      'GET  /api/reports/kpi',
      'GET  /api/sales/invoices/:invoiceId/items',
      'GET  /api/sales/visits',
      'GET  /api/sales/visits/:id',
      'POST /api/sales/visits',
      'PUT  /api/sales/visits/:id',
    ],
    timestamp: new Date().toISOString(),
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// 404 Handler
// ──────────────────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route ${req.method} ${req.path} not found.` });
});

// ──────────────────────────────────────────────────────────────────────────────
// Global Error Handler
// ──────────────────────────────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[Server Error]', err.message);
  res.status(500).json({ success: false, message: 'An unexpected error occurred.' });
});

// ──────────────────────────────────────────────────────────────────────────────
// START SERVER
// ──────────────────────────────────────────────────────────────────────────────
const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  const dbReady = await connectDatabase();
  if (!dbReady) {
    process.exit(1);
  }

  startOperationalNotificationSweep(pool);
  startUserInactivitySweep(pool);
  startBranchStatusSweep(pool);
  startCatalogInactivitySweep(pool);
  startSalesAssignmentAutoClose(pool);
  startSpotCashMissedPickupJob(pool);
  startSawDailyRefreshJob(pool);
  startSystemBackupJob(pool);
  startSecurityMonitor(pool).catch((err) => {
    console.error('[SecurityMonitor] failed to start:', err.message);
  });

  app.listen(PORT, () => {
    console.log(`🚀 CORVEX API running at http://localhost:${PORT}`);
    console.log(`   Environment: ${process.env.NODE_ENV || 'development'}`);
    if (isMailConfigured()) {
      console.log('   ✉️  Customer portal email: ON (invitations sent via SMTP to the customer inbox)');
    } else {
      console.warn('   ⚠️  Customer portal email: OFF — set SMTP_* in .env (Gmail) so sales can email activation links');
    }
  });
}

startServer();

