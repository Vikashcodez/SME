import express from 'express';
import {
    createBranch,
    bulkImportBranches,
    getBranches,
    getBranchById,
    updateBranch,
    deleteBranch,
    getBranchesByCompany,
    toggleBranchStatus,
    manageBranchAdmin
} from '../controllers/Branch.Controller.js';
import { authenticate, enforceTenantScope, requireRoles, CANONICAL_ROLES } from '../middleware/auth.js';

const BranchRouter = express.Router();

BranchRouter.use(authenticate);
BranchRouter.use(enforceTenantScope);

// Branch read endpoints: Company Admin (own company) & Branch Admin (own assigned branch only)
BranchRouter.get('/', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN, CANONICAL_ROLES.BRANCH_ADMIN), getBranches);
BranchRouter.get('/company', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN, CANONICAL_ROLES.BRANCH_ADMIN), getBranchesByCompany);
BranchRouter.get('/:id', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN, CANONICAL_ROLES.BRANCH_ADMIN), getBranchById);

// Branch creation, update, admin provisioning, status & deletion: STRICTLY Company Admin only
BranchRouter.post('/bulk-import', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN), bulkImportBranches);
BranchRouter.post('/', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN), createBranch);
BranchRouter.put('/:id', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN), updateBranch);
BranchRouter.patch('/:id/status', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN), toggleBranchStatus);
BranchRouter.put('/:id/admin', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN), manageBranchAdmin);
BranchRouter.delete('/:id', requireRoles(CANONICAL_ROLES.COMPANY_ADMIN), deleteBranch);

export default BranchRouter;
