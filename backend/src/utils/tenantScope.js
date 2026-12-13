/**
 * Shared tenant scoping helpers to prevent cross-company and cross-branch IDORs across controllers.
 */
export const getTenantScope = (req) => {
    const companyId = req.scopeCompanyId || req.user?.company_id || null;
    const isCompanyAdmin = req.user?.is_company_admin === true || req.user?.canonical_role === 'COMPANY_ADMIN';
    const branchId = isCompanyAdmin
        ? (req.query?.branch_id || req.body?.branch_id || null)
        : (req.scopeBranchId || req.user?.branch_id || null);
    return {
        companyId: companyId ? Number(companyId) : null,
        branchId: branchId ? Number(branchId) : null
    };
};

export const enforceScopedBranchParam = (req, res, requestedBranchId) => {
    const { branchId } = getTenantScope(req);
    if (branchId && requestedBranchId && String(requestedBranchId) !== String(branchId)) {
        res.status(403).json({
            success: false,
            message: 'Access denied: cross-branch access is prohibited.'
        });
        return { allowed: false, effectiveBranchId: branchId };
    }
    return {
        allowed: true,
        effectiveBranchId: branchId || (requestedBranchId ? Number(requestedBranchId) : null)
    };
};

export default {
    getTenantScope,
    enforceScopedBranchParam
};
