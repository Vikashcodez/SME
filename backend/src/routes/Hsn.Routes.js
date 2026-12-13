import express from 'express';
import {
    getAllHsn,
    getHsnByCode,
    getHsnCategories,
    syncHsnFromApi,
    createHsn
} from '../controllers/Hsn.Controller.js';
import { authenticate, enforceTenantScope, requireRoles, CANONICAL_ROLES } from '../middleware/auth.js';

const router = express.Router();

router.use(authenticate);
router.use(enforceTenantScope);

// Read-only Indian GST HSN reference tariff table for Branch Admin / Employee
router.get('/categories', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN, CANONICAL_ROLES.EMPLOYEE), getHsnCategories);
router.get('/by-code/:code', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN, CANONICAL_ROLES.EMPLOYEE), getHsnByCode);
router.get('/', requireRoles(CANONICAL_ROLES.BRANCH_ADMIN, CANONICAL_ROLES.EMPLOYEE), getAllHsn);

// Global tariff writes restricted to Super Admin / Branch Admin
router.post('/sync', requireRoles(CANONICAL_ROLES.SUPER_ADMIN, CANONICAL_ROLES.BRANCH_ADMIN), syncHsnFromApi);
router.post('/', requireRoles(CANONICAL_ROLES.SUPER_ADMIN, CANONICAL_ROLES.BRANCH_ADMIN), createHsn);

export default router;
