import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import pool from '../config/database.js';

export const authenticate = (req, res, next) => {
    try {
        const token = req.headers.authorization?.split(' ')[1];

        if (!token) {
            return res.status(401).json({
                success: false,
                message: 'No token provided. Please login first.'
            });
        }

        const decoded = jwt.verify(token, config.jwt.secret);
        req.user = decoded;
        next();

    } catch (error) {
        if (error.name === 'JsonWebTokenError') {
            return res.status(401).json({
                success: false,
                message: 'Invalid token'
            });
        }
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                message: 'Token expired'
            });
        }
        
        return res.status(500).json({
            success: false,
            message: 'Authentication error'
        });
    }
};

export const isSuperAdmin = (req, res, next) => {
    if (req.user && req.user.role === 'super_admin') {
        next();
    } else {
        return res.status(403).json({
            success: false,
            message: 'Access denied. Super admin only.'
        });
    }
};

export const enforceTenantScope = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            return res.status(401).json({ success: false, message: 'Authentication required.' });
        }

        if (user?.is_super_admin || user?.role === 'super_admin') {
            return next();
        }

        if (!user?.company_id) {
            return res.status(403).json({
                success: false,
                message: 'Your account is not associated with any company.'
            });
        }

        const requestedCompanyId = req.body?.company_id || req.query?.company_id;
        const requestedBranchId = req.body?.branch_id || req.query?.branch_id;

        if (requestedCompanyId && String(requestedCompanyId) !== String(user.company_id)) {
            return res.status(403).json({
                success: false,
                message: 'Access denied: cross-company access is prohibited.'
            });
        }

        if (requestedBranchId && user?.branch_id && String(requestedBranchId) !== String(user.branch_id)) {
            return res.status(403).json({
                success: false,
                message: 'Access denied: cross-branch access is prohibited.'
            });
        }

        // If a Company Admin requests a specific branch_id, verify it belongs to their own company.
        if (requestedBranchId && !user?.branch_id) {
            const brCheck = await pool.query(
                `SELECT 1 FROM branches WHERE branch_id = $1 AND company_id = $2 LIMIT 1`,
                [Number(requestedBranchId), Number(user.company_id)]
            );
            if (brCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: 'Access denied: requested branch does not belong to your company.'
                });
            }
        }

        req.scopeCompanyId = Number(user.company_id);
        req.scopeBranchId = user?.branch_id ? Number(user.branch_id) : null;

        // Always lock query/body company_id to authenticated company
        req.query.company_id = user.company_id;
        if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
            req.body.company_id = user.company_id;
        }

        // Branch-scoped users (Branch Admin / Employee) are strictly locked to their own branch_id.
        if (user?.branch_id) {
            req.query.branch_id = user.branch_id;
            if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
                req.body.branch_id = user.branch_id;
            }
        }
        next();
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: 'Tenant scope verification failed.'
        });
    }
};