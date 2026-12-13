import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import pool from '../config/database.js';

export const CANONICAL_ROLES = {
    SUPER_ADMIN: 'SUPER_ADMIN',
    COMPANY_ADMIN: 'COMPANY_ADMIN',
    BRANCH_ADMIN: 'BRANCH_ADMIN',
    EMPLOYEE: 'EMPLOYEE'
};

export const PERMISSIONS = {
    PLATFORM_COMPANIES_READ: 'PLATFORM_COMPANIES_READ',
    PLATFORM_COMPANIES_WRITE: 'PLATFORM_COMPANIES_WRITE',
    COMPANY_SELF_READ: 'COMPANY_SELF_READ',
    BRANCH_MANAGEMENT: 'BRANCH_MANAGEMENT',
    BRANCH_SELF_READ: 'BRANCH_SELF_READ',
    BRANCH_ACCOUNTING: 'BRANCH_ACCOUNTING',
    BRANCH_OPERATIONS: 'BRANCH_OPERATIONS',
    BRANCH_REPORTS: 'BRANCH_REPORTS',
    BRANCH_XML_INTERCHANGE: 'BRANCH_XML_INTERCHANGE',
    BRANCH_STAFF_MANAGE: 'BRANCH_STAFF_MANAGE',
    EMPLOYEE_SELF_SERVICE: 'EMPLOYEE_SELF_SERVICE'
};

export const ROLE_PERMISSIONS = {
    [CANONICAL_ROLES.SUPER_ADMIN]: new Set([
        PERMISSIONS.PLATFORM_COMPANIES_READ,
        PERMISSIONS.PLATFORM_COMPANIES_WRITE
    ]),
    [CANONICAL_ROLES.COMPANY_ADMIN]: new Set([
        PERMISSIONS.COMPANY_SELF_READ,
        PERMISSIONS.BRANCH_MANAGEMENT
    ]),
    [CANONICAL_ROLES.BRANCH_ADMIN]: new Set([
        PERMISSIONS.COMPANY_SELF_READ,
        PERMISSIONS.BRANCH_SELF_READ,
        PERMISSIONS.BRANCH_ACCOUNTING,
        PERMISSIONS.BRANCH_OPERATIONS,
        PERMISSIONS.BRANCH_REPORTS,
        PERMISSIONS.BRANCH_XML_INTERCHANGE,
        PERMISSIONS.BRANCH_STAFF_MANAGE
    ]),
    [CANONICAL_ROLES.EMPLOYEE]: new Set([
        PERMISSIONS.EMPLOYEE_SELF_SERVICE
    ])
};

export const deriveCanonicalRole = (user) => {
    if (!user || typeof user !== 'object') return null;

    if (
        user.is_super_admin === true ||
        user.canonical_role === CANONICAL_ROLES.SUPER_ADMIN ||
        String(user.role || '').trim().toLowerCase() === 'super_admin' ||
        String(user.role || '').trim().toLowerCase() === 'super admin'
    ) {
        return CANONICAL_ROLES.SUPER_ADMIN;
    }

    if (
        user.is_company_admin === true ||
        user.canonical_role === CANONICAL_ROLES.COMPANY_ADMIN ||
        String(user.role || '').trim().toLowerCase() === 'company_admin' ||
        String(user.role || '').trim().toLowerCase() === 'company admin'
    ) {
        return CANONICAL_ROLES.COMPANY_ADMIN;
    }

    if (
        user.is_branch_admin === true ||
        user.is_baranch_admin === true ||
        user.canonical_role === CANONICAL_ROLES.BRANCH_ADMIN ||
        String(user.role || '').trim().toLowerCase() === 'branch_admin' ||
        String(user.role || '').trim().toLowerCase() === 'branch admin'
    ) {
        return CANONICAL_ROLES.BRANCH_ADMIN;
    }

    return CANONICAL_ROLES.EMPLOYEE;
};

export const hasPermission = (user, permission) => {
    const role = deriveCanonicalRole(user);
    if (!role) return false;
    const perms = ROLE_PERMISSIONS[role];
    return perms ? perms.has(permission) : false;
};

export const authenticate = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.split(' ')[1];

        if (!token) {
            return res.status(401).json({
                success: false,
                message: 'No token provided. Please login first.'
            });
        }

        const decoded = jwt.verify(token, config.jwt.secret);
        const tokenCanonicalRole = deriveCanonicalRole(decoded);

        if (!decoded?.session_id) {
            return res.status(401).json({
                success: false,
                message: 'Invalid session token. Please login again.'
            });
        }

        // Validate server-side session record (supports logout, revocation, and expiry)
        const sessRes = await pool.query(
            `SELECT session_id, user_type, employee_id, email, canonical_role, company_id, branch_id,
                    is_revoked, expires_at
             FROM user_sessions
             WHERE session_id = $1
             LIMIT 1`,
            [decoded.session_id]
        );
        const session = sessRes.rows[0];
        if (!session || session.is_revoked || new Date(session.expires_at).getTime() <= Date.now()) {
            return res.status(401).json({
                success: false,
                message: 'Session has expired or been revoked. Please login again.'
            });
        }

        // 1. Validate Super Admin session against configured .env platform identity
        if (tokenCanonicalRole === CANONICAL_ROLES.SUPER_ADMIN || session.user_type === 'SUPER_ADMIN') {
            const envEmail = String(config.superAdmin.email || '').trim().toLowerCase();
            const tokenEmail = String(decoded.email || '').trim().toLowerCase();
            if (
                tokenCanonicalRole !== CANONICAL_ROLES.SUPER_ADMIN ||
                session.canonical_role !== CANONICAL_ROLES.SUPER_ADMIN ||
                !envEmail ||
                tokenEmail !== envEmail ||
                decoded.company_id != null ||
                decoded.branch_id != null
            ) {
                return res.status(401).json({
                    success: false,
                    message: 'Invalid platform administrator session.'
                });
            }

            req.user = {
                session_id: session.session_id,
                user_id: 'SUPER_ADMIN',
                email: config.superAdmin.email,
                role: config.superAdmin.role || 'super_admin',
                canonical_role: CANONICAL_ROLES.SUPER_ADMIN,
                is_super_admin: true,
                is_company_admin: false,
                is_branch_admin: false,
                is_baranch_admin: false,
                is_employee: false,
                company_id: null,
                branch_id: null
            };
            return next();
        }

        // 2. Validate Database-backed Company Admin / Branch Admin / Employee session
        if (!decoded.employee_id) {
            return res.status(401).json({
                success: false,
                message: 'Invalid user identity in token.'
            });
        }

        const empRes = await pool.query(
            `SELECT
                e.employee_id,
                e.company_id,
                e.branch_id,
                e.first_name,
                e.last_name,
                e.employee_code,
                e.email,
                e.phone_number,
                e.department,
                e.role,
                e.is_company_admin,
                e.is_baranch_admin,
                e.is_active AS employee_active,
                e.token_version,
                c.company_name,
                c.company_code,
                c.company_type,
                c.logo_url,
                c.is_active AS company_active,
                b.branch_name,
                b.branch_code,
                b.is_active AS branch_active
             FROM employees e
             INNER JOIN companies c ON e.company_id = c.company_id
             LEFT JOIN branches b ON e.branch_id = b.branch_id
             WHERE e.employee_id = $1
             LIMIT 1`,
            [Number(decoded.employee_id)]
        );
        const emp = empRes.rows[0];

        if (!emp || emp.employee_active === false || emp.company_active === false) {
            await pool.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'ACCOUNT_OR_COMPANY_INACTIVE' WHERE session_id = $1`,
                [session.session_id]
            );
            return res.status(401).json({
                success: false,
                message: emp?.company_active === false
                    ? 'Your company account is inactive.'
                    : 'Your user account is inactive or no longer exists.'
            });
        }

        if (emp.branch_id && (emp.branch_active === false || !emp.branch_name)) {
            await pool.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'BRANCH_INACTIVE' WHERE session_id = $1`,
                [session.session_id]
            );
            return res.status(401).json({
                success: false,
                message: 'Your assigned branch is inactive.'
            });
        }

        const dbCanonicalRole = deriveCanonicalRole(emp);

        // Reject if role, token_version, company_id, or branch_id changed since token issuance
        if (
            Number(emp.token_version || 1) !== Number(decoded.token_version || 1) ||
            dbCanonicalRole !== tokenCanonicalRole ||
            dbCanonicalRole !== session.canonical_role ||
            Number(emp.company_id) !== Number(decoded.company_id) ||
            String(emp.branch_id || '') !== String(decoded.branch_id || '')
        ) {
            await pool.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'TENANT_OR_ROLE_CHANGED' WHERE session_id = $1`,
                [session.session_id]
            );
            return res.status(401).json({
                success: false,
                message: 'Session invalidated due to account role or assignment update. Please login again.'
            });
        }

        if (dbCanonicalRole === CANONICAL_ROLES.BRANCH_ADMIN && !emp.branch_id) {
            return res.status(403).json({
                success: false,
                message: 'Branch Admin account is not bound to any branch.'
            });
        }

        const isCompanyAdmin = dbCanonicalRole === CANONICAL_ROLES.COMPANY_ADMIN;
        const isBranchAdmin = dbCanonicalRole === CANONICAL_ROLES.BRANCH_ADMIN;
        const isEmployee = dbCanonicalRole === CANONICAL_ROLES.EMPLOYEE;

        req.user = {
            session_id: session.session_id,
            user_id: Number(emp.employee_id),
            employee_id: Number(emp.employee_id),
            company_id: Number(emp.company_id),
            branch_id: isCompanyAdmin ? null : (emp.branch_id ? Number(emp.branch_id) : null),
            email: emp.email,
            first_name: emp.first_name,
            last_name: emp.last_name,
            employee_code: emp.employee_code,
            role: isCompanyAdmin ? 'company_admin' : isBranchAdmin ? 'branch_admin' : 'employee',
            canonical_role: dbCanonicalRole,
            is_super_admin: false,
            is_company_admin: isCompanyAdmin,
            is_branch_admin: isBranchAdmin,
            is_baranch_admin: isBranchAdmin,
            is_employee: isEmployee,
            company_name: emp.company_name,
            company_code: emp.company_code,
            company_type: emp.company_type,
            logo_url: emp.logo_url,
            branch_name: emp.branch_name || null,
            branch_code: emp.branch_code || null,
            department: emp.department || null
        };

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
                message: 'Token expired. Please login again.'
            });
        }

        return res.status(500).json({
            success: false,
            message: 'Authentication error'
        });
    }
};

export const isSuperAdmin = (req, res, next) => {
    if (req.user && deriveCanonicalRole(req.user) === CANONICAL_ROLES.SUPER_ADMIN) {
        return next();
    }
    return res.status(403).json({
        success: false,
        message: 'Access denied. Super admin only.'
    });
};

export const requireRoles = (...allowedRoles) => {
    const allowedSet = new Set(allowedRoles.map((r) => String(r).toUpperCase()));
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ success: false, message: 'Authentication required.' });
        }
        const role = deriveCanonicalRole(req.user);
        if (!role || !allowedSet.has(role)) {
            return res.status(403).json({
                success: false,
                message: `Access denied for role ${role || 'UNKNOWN'}. Insufficient permissions.`
            });
        }
        return next();
    };
};

export const requirePermissions = (...requiredPerms) => (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({ success: false, message: 'Authentication required.' });
    }
    const ok = requiredPerms.every((p) => hasPermission(req.user, p));
    if (!ok) {
        return res.status(403).json({
            success: false,
            message: 'Access denied: missing required authorization permission.'
        });
    }
    return next();
};

export const enforceTenantScope = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            return res.status(401).json({ success: false, message: 'Authentication required.' });
        }

        const role = deriveCanonicalRole(user);

        // Super Admin has NO company or branch operational scope (only explicit platform routes allowed via requireRoles)
        if (role === CANONICAL_ROLES.SUPER_ADMIN) {
            req.scopeCompanyId = null;
            req.scopeBranchId = null;
            return next();
        }

        if (!user?.company_id) {
            return res.status(403).json({
                success: false,
                message: 'Your account is not associated with any company.'
            });
        }

        if ((role === CANONICAL_ROLES.BRANCH_ADMIN || role === CANONICAL_ROLES.EMPLOYEE) && !user?.branch_id) {
            return res.status(403).json({
                success: false,
                message: 'Your account is not assigned to an authorized branch.'
            });
        }

        // Check ALL possible spoofing channels: body, query, params, custom headers
        const candidateCompanyIds = [
            req.body?.company_id,
            req.query?.company_id,
            req.params?.company_id,
            req.headers?.['x-company-id']
        ].filter((v) => v !== undefined && v !== null && String(v).trim() !== '');

        for (const reqCid of candidateCompanyIds) {
            if (String(reqCid) !== String(user.company_id)) {
                return res.status(403).json({
                    success: false,
                    message: 'Access denied: cross-company access is prohibited.'
                });
            }
        }

        const candidateBranchIds = [
            req.body?.branch_id,
            req.query?.branch_id,
            req.params?.branch_id,
            req.headers?.['x-branch-id']
        ].filter((v) => v !== undefined && v !== null && String(v).trim() !== '');

        if (user?.branch_id) {
            for (const reqBid of candidateBranchIds) {
                if (String(reqBid) !== String(user.branch_id)) {
                    return res.status(403).json({
                        success: false,
                        message: 'Access denied: cross-branch access or branch switching is prohibited.'
                    });
                }
            }
        } else {
            // Company Admin: validate any requested branch belongs strictly to their company
            for (const reqBid of candidateBranchIds) {
                const brCheck = await pool.query(
                    `SELECT 1 FROM branches WHERE branch_id = $1 AND company_id = $2 LIMIT 1`,
                    [Number(reqBid), Number(user.company_id)]
                );
                if (brCheck.rows.length === 0) {
                    return res.status(403).json({
                        success: false,
                        message: 'Access denied: requested branch does not belong to your company.'
                    });
                }
            }
        }

        req.scopeCompanyId = Number(user.company_id);
        req.scopeBranchId = user?.branch_id ? Number(user.branch_id) : null;

        // Lock query & body company_id to authenticated company
        if (req.query && typeof req.query === 'object') {
            req.query.company_id = String(user.company_id);
        }
        if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
            req.body.company_id = Number(user.company_id);
        }

        // Branch-locked users cannot override branch_id in query or body
        if (user?.branch_id) {
            if (req.query && typeof req.query === 'object') {
                req.query.branch_id = String(user.branch_id);
            }
            if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
                req.body.branch_id = Number(user.branch_id);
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
