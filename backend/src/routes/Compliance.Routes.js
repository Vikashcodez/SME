import express from 'express';
import { authenticate, enforceTenantScope, requireRoles, CANONICAL_ROLES } from '../middleware/auth.js';
import {
    getComplianceDashboard,
    getComplianceSettings,
    saveComplianceSettings,
    createPayrollRun,
    createChallan,
    listComplianceRecords,
    generateForm16,
    listForm16
} from '../controllers/Compliance.Controller.js';

const router = express.Router();
router.use(authenticate);
router.use(enforceTenantScope);

// Self-service employee views + branch payroll compliance
router.get('/dashboard', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN, CANONICAL_ROLES.EMPLOYEE), getComplianceDashboard);
router.get('/form16', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN, CANONICAL_ROLES.EMPLOYEE), listForm16);

// Statutory management & payroll runs: Branch Admin only
router.get('/settings', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN), getComplianceSettings);
router.post('/settings', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN), saveComplianceSettings);
router.get('/records', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN), listComplianceRecords);
router.post('/payroll-runs', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN), createPayrollRun);
router.post('/challans', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN), createChallan);
router.post('/form16/generate', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN), generateForm16);

export default router;
