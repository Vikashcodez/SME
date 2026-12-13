import express from 'express';
import {
    createBranch,
    bulkImportBranches,
    getBranches,
    getBranchById,
    updateBranch,
    deleteBranch,
    getBranchesByCompany
} from '../controllers/Branch.Controller.js';
import { authenticate, enforceTenantScope } from '../middleware/auth.js';

const BranchRouter = express.Router();

BranchRouter.use(authenticate);
BranchRouter.use(enforceTenantScope);

// Routes
BranchRouter.post('/bulk-import', bulkImportBranches);
BranchRouter.post('/', createBranch);
BranchRouter.get('/', getBranches); // Scoped to company (and branch for branch users)
BranchRouter.get('/company', getBranchesByCompany); // REQUIRED company_id
BranchRouter.get('/:id', getBranchById);
BranchRouter.put('/:id', updateBranch);
BranchRouter.delete('/:id', deleteBranch);

export default BranchRouter;