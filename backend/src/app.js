import express from 'express';
import cors from 'cors';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { config } from './config/env.js';
import { authenticate, enforceTenantScope, requireRoles, CANONICAL_ROLES } from './middleware/auth.js';
import { testConnection, createTables } from './config/database.js';
import authRoutes from './routes/auth.Routes.js';
import companyRoutes from './routes/company.Routes.js';
import BranchRouter from './routes/Branch.Routes.js';
import RolesRouter from './routes/Roles.Routes.js';
import departmentRouter from './routes/Department.Routes.js';
import employeesRouter from './routes/employees.Routes.js';
import vendorRouter from './routes/Vendor.Routes.js';
import rawMaterialRouter from './routes/RawMaterial.Routes.js';
import rawMaterialInventoryRouter from './routes/RawMaterialInventory.Routes.js';
import assetRouter from './routes/Asset.Routes.js';
import productRouter from './routes/Product.Routes.js';
import productionRouter from './routes/Production.Routes.js';
import categoryRouter from './routes/Category.Routes.js';
import grnRouter from './routes/Grn.Routes.js';
import productionMasterRouter from './routes/ProductionMaster.Routes.js';
import productionOrderRouter from './routes/ProductionOrder.Routes.js';
import qualityCheckRouter from './routes/QualityCheck.Routes.js';
import productInventoryRouter from './routes/ProductInventory.Routes.js';
import customerRouter from './routes/Customer.Routes.js';
import accountingRouter from './routes/Accounting.Routes.js';
import salesRouter from './routes/Sales.Routes.js';
import purchaseRouter from './routes/Purchase.Routes.js';
import manufacturingAccountingRouter from './routes/ManufacturingAccounting.Routes.js';
import serviceRouter from './routes/Service.Routes.js';
import hsnRouter from './routes/Hsn.Routes.js';
import complianceRouter from './routes/Compliance.Routes.js';
import taxRouter from './routes/Tax.Routes.js';
import partyRouter from './routes/Party.Routes.js';

const app = express();

// Middleware
app.use(cors());
// Built-in lightweight gzip compression for JSON/text responses >= 1 KB
app.use((req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!acceptEnc.includes('gzip') || req.method === 'HEAD') return next();
    const origJson = res.json.bind(res);
    res.json = (body) => {
        if (res.headersSent) return res;
        const jsonStr = JSON.stringify(body);
        if (Buffer.byteLength(jsonStr, 'utf8') < 1024) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            return res.send(jsonStr);
        }
        zlib.gzip(Buffer.from(jsonStr, 'utf8'), { level: zlib.constants.Z_BEST_SPEED }, (err, gz) => {
            if (err || res.headersSent) {
                return origJson(body);
            }
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Vary', 'Accept-Encoding');
            res.setHeader('Content-Length', String(gz.length));
            return res.end(gz);
        });
        return res;
    };
    return next();
});
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
app.use('/uploads', express.static(path.resolve(process.cwd(), 'uploads')));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api', authenticate, enforceTenantScope);

const branchAdminOnly = requireRoles(CANONICAL_ROLES.BRANCH_ADMIN);

app.use('/api/companies', companyRoutes);
app.use('/api/branches', BranchRouter);
app.use('/api/roles', branchAdminOnly, RolesRouter);
app.use('/api/departments', branchAdminOnly, departmentRouter);
app.use('/api/employees', branchAdminOnly, employeesRouter);
app.use('/api/vendors', branchAdminOnly, vendorRouter);
app.use('/api/raw-materials', branchAdminOnly, rawMaterialRouter);
app.use('/api/raw-material-inventory', branchAdminOnly, rawMaterialInventoryRouter);
app.use('/api/assets', branchAdminOnly, assetRouter);
app.use('/api/products', branchAdminOnly, productRouter);
app.use('/api/services', branchAdminOnly, serviceRouter);
app.use('/api/hsn', hsnRouter);
app.use('/api/production', branchAdminOnly, productionRouter);
app.use('/api/categories', branchAdminOnly, categoryRouter);
app.use('/api/grn', branchAdminOnly, grnRouter);
app.use('/api/production-masters', branchAdminOnly, productionMasterRouter);
app.use('/api/production-orders', branchAdminOnly, productionOrderRouter);
app.use('/api/quality-checks', branchAdminOnly, qualityCheckRouter);
app.use('/api/product-inventory', branchAdminOnly, productInventoryRouter);
app.use('/api/customers', branchAdminOnly, customerRouter);
app.use('/api/accounting', branchAdminOnly, accountingRouter);
app.use('/api/sales', branchAdminOnly, salesRouter);
app.use('/api/purchases', branchAdminOnly, purchaseRouter);
app.use('/api/manufacturing-accounting', branchAdminOnly, manufacturingAccountingRouter);
app.use('/api/compliance', complianceRouter);
app.use('/api/taxes', branchAdminOnly, taxRouter);
app.use('/api/parties', branchAdminOnly, partyRouter);
// Health check
app.get('/health', (req, res) => {
    res.json({
        status: 'OK',
        message: 'Server is running',
        timestamp: new Date().toISOString(),
        environment: config.nodeEnv
    });
});

// Error handling middleware
app.use((err, req, res, next) => {
    if (err?.name === 'MulterError') {
        const isTooLarge = err.code === 'LIMIT_FILE_SIZE';
        const isTallyRoute = String(req.originalUrl || '').includes('/tally-imports');
        return res.status(isTooLarge ? 413 : 400).json({
            success: false,
            code: err.code || 'UPLOAD_ERROR',
            message: isTooLarge
                ? (isTallyRoute
                    ? 'Uploaded XML file exceeds the maximum allowed 1 GB size limit.'
                    : 'Uploaded file exceeds the maximum allowed size limit.')
                : (err.message || 'File upload failed.')
        });
    }
    console.error(err.stack);
    res.status(500).json({
        success: false,
        message: 'Something went wrong!',
        error: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: 'Route not found'
    });
});

// Initialize database and start server
const startServer = async () => {
    try {
        // Test database connection
        const connected = await testConnection();
        if (!connected) {
            console.error('❌ Failed to connect to database. Exiting...');
            process.exit(1);
        }

        // Create tables
        await createTables();

        const PORT = config.port;
        app.listen(PORT, () => {
            console.log(`🚀 Server running on http://localhost:${PORT}`);
            console.log(`📝 Environment: ${config.nodeEnv}`);
            
        });

    } catch (error) {
        console.error('❌ Failed to start server:', error);
        process.exit(1);
    }
};

const __filename = fileURLToPath(import.meta.url);
if (process.env.NODE_ENV !== 'test' && process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
    startServer();
}

export default app;