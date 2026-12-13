import express from 'express';
import {
    createCompany,
    updateCompany,
    getCompanies,
    getMyCompany,
    toggleCompanyStatus
} from '../controllers/company.Controller.js';
import { uploadLogo } from '../middleware/upload.js';
import { authenticate, enforceTenantScope, requireRoles, CANONICAL_ROLES } from '../middleware/auth.js';

const router = express.Router();

router.use(authenticate);
router.use(enforceTenantScope);

// Company Admin & Branch Admin can read ONLY their own assigned company profile
router.get(
    '/my-company',
    requireRoles(CANONICAL_ROLES.COMPANY_ADMIN, CANONICAL_ROLES.BRANCH_ADMIN, CANONICAL_ROLES.EMPLOYEE),
    getMyCompany
);

// Platform-level company directory & provisioning: STRICTLY Super Admin only
router.get('/:id?', requireRoles(CANONICAL_ROLES.SUPER_ADMIN), getCompanies);
router.post('/', requireRoles(CANONICAL_ROLES.SUPER_ADMIN), uploadLogo, createCompany);
router.put('/:id', requireRoles(CANONICAL_ROLES.SUPER_ADMIN), uploadLogo, updateCompany);
router.patch('/:id/status', requireRoles(CANONICAL_ROLES.SUPER_ADMIN), toggleCompanyStatus);

export default router;
