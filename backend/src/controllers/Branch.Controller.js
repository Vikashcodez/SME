import pool from '../config/database.js';
import bcrypt from 'bcryptjs';
import { ensurePredefinedTallyGroups } from '../services/AccountGroupService.js';
import { ensurePredefinedSystemLedgers } from '../services/LedgerService.js';
import { CANONICAL_ROLES, deriveCanonicalRole } from '../middleware/auth.js';

export const createBranch = async (req, res) => {
    const client = await pool.connect();

    try {
        const callerRole = deriveCanonicalRole(req.user);
        if (callerRole !== CANONICAL_ROLES.COMPANY_ADMIN) {
            return res.status(403).json({
                success: false,
                message: callerRole === CANONICAL_ROLES.BRANCH_ADMIN || req.user?.branch_id
                    ? 'Branch users cannot create branches.'
                    : 'Access denied. Only Company Admin can create branches for their assigned company.'
            });
        }

        const company_id = req.scopeCompanyId || req.user?.company_id;
        const {
            branch_name,
            branch_code,
            address,
            phone_number,
            email_id,
            password,
            admin_password,
            admin_first_name,
            admin_last_name,
            admin_email,
            admin_phone
        } = req.body;

        const effectiveAdminPassword = admin_password || password;

        // Validate required fields
        if (!company_id || !branch_name || !branch_code || !phone_number || !email_id || !effectiveAdminPassword) {
            return res.status(400).json({
                success: false,
                message: 'Missing required fields: branch_name, branch_code, phone_number, email_id, password'
            });
        }
        if (String(effectiveAdminPassword).length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Branch admin password must be at least 6 characters long'
            });
        }

        // Start transaction
        await client.query('BEGIN');

        // 1. Insert branch
        const branchQuery = `
            INSERT INTO branches (
                company_id,
                branch_name,
                branch_code,
                address,
                phone_number,
                email_id,
                is_active
            ) VALUES ($1, $2, $3, $4, $5, $6, TRUE)
            RETURNING *
        `;

        const branchValues = [company_id, branch_name.trim(), branch_code.trim(), address || null, phone_number.trim(), email_id.trim()];
        const branchResult = await client.query(branchQuery, branchValues);
        const newBranch = branchResult.rows[0];

        // 2. Hash password
        const hashedPassword = await bcrypt.hash(effectiveAdminPassword, 10);

        // 3. Create employee (branch admin)
        const employeeQuery = `
            INSERT INTO employees (
                company_id,
                branch_id,
                first_name,
                last_name,
                employee_code,
                email,
                phone_number,
                department,
                role,
                date_of_joining,
                address,
                password,
                is_company_admin,
                is_baranch_admin,
                is_active
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, TRUE)
            RETURNING employee_id, company_id, branch_id, first_name, last_name, employee_code,
                      email, phone_number, department, role, date_of_joining, address,
                      is_company_admin, is_baranch_admin, COALESCE(is_active, TRUE) AS is_active, created_at
        `;

        const employeeCode = `EMP-${newBranch.branch_code}-001`;

        const employeeValues = [
            company_id,
            newBranch.branch_id,
            (admin_first_name || branch_name).trim(),
            (admin_last_name || 'Admin').trim(),
            employeeCode,
            String(admin_email || email_id).trim(),
            String(admin_phone || phone_number).trim(),
            'Administration',
            'Branch Admin',
            new Date(),
            address || null,
            hashedPassword,
            false,
            true // is_baranch_admin = true
        ];

        const employeeResult = await client.query(employeeQuery, employeeValues);

        // 4. Initialize strict branch-isolated zero-balance system ledgers (Cash & Profit & Loss A/c)
        const groupInit = await ensurePredefinedTallyGroups(client, company_id);
        await ensurePredefinedSystemLedgers(client, company_id, groupInit?.groups_by_code || null, newBranch.branch_id);

        // Commit transaction
        await client.query('COMMIT');

        res.status(201).json({
            success: true,
            message: 'Branch and Branch Admin created successfully',
            data: {
                branch: newBranch,
                employee: employeeResult.rows[0]
            }
        });

    } catch (error) {
        // Rollback on error
        await client.query('ROLLBACK');
        
        if (error.code === '23505') {
            return res.status(409).json({
                success: false,
                message: 'Branch or employee with this unique field already exists',
                error: error.detail
            });
        }
        
        res.status(500).json({
            success: false,
            message: 'Error creating branch and employee',
            error: error.message
        });
    } finally {
        client.release();
    }
};

// Get all branches (strictly scoped to Company Admin's company OR Branch Admin's own branch)
export const getBranches = async (req, res) => {
    try {
        const callerRole = deriveCanonicalRole(req.user);
        if (callerRole === CANONICAL_ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                message: 'Super Admin cannot access branch-level operational records directly.'
            });
        }
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const branchId = callerRole === CANONICAL_ROLES.COMPANY_ADMIN ? null : (req.scopeBranchId || req.user?.branch_id || null);

        if (!companyId) {
            return res.status(403).json({ success: false, message: 'No company context found.' });
        }

        const values = [Number(companyId)];
        let query = `
            SELECT
                b.*,
                COALESCE(b.is_active, TRUE) AS is_active,
                c.company_name,
                CASE
                    WHEN ba.employee_id IS NOT NULL THEN json_build_object(
                        'employee_id', ba.employee_id,
                        'first_name', ba.first_name,
                        'last_name', ba.last_name,
                        'employee_code', ba.employee_code,
                        'email', ba.email,
                        'phone_number', ba.phone_number,
                        'is_active', COALESCE(ba.is_active, TRUE),
                        'role', ba.role
                    )
                    ELSE NULL
                END AS branch_admin
            FROM branches b
            LEFT JOIN companies c ON b.company_id = c.company_id
            LEFT JOIN LATERAL (
                SELECT employee_id, first_name, last_name, employee_code, email, phone_number, is_active, role
                FROM employees
                WHERE company_id = b.company_id
                  AND branch_id = b.branch_id
                  AND is_baranch_admin = TRUE
                ORDER BY employee_id ASC
                LIMIT 1
            ) ba ON TRUE
            WHERE b.company_id = $1
        `;

        if (branchId) {
            values.push(Number(branchId));
            query += ` AND b.branch_id = $${values.length}`;
        }

        query += ` ORDER BY b.created_at DESC`;

        const result = await pool.query(query, values);
        const rows = result.rows;
        const total = rows.length;
        const active = rows.filter((b) => b.is_active !== false).length;

        res.status(200).json({
            success: true,
            count: total,
            summary: {
                total_branches: total,
                active_branches: active,
                inactive_branches: total - active,
                branch_admins_count: rows.filter((b) => b.branch_admin).length
            },
            data: rows
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error fetching branches',
            error: error.message
        });
    }
};

// Get single branch by ID (enforces company & branch isolation)
export const getBranchById = async (req, res) => {
    try {
        const callerRole = deriveCanonicalRole(req.user);
        if (callerRole === CANONICAL_ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                message: 'Super Admin cannot access branch operational details.'
            });
        }

        const { id } = req.params;
        const scopeCompany = req.scopeCompanyId || req.user?.company_id;
        const scopeBranch = callerRole === CANONICAL_ROLES.COMPANY_ADMIN ? null : (req.scopeBranchId || req.user?.branch_id || null);

        if (scopeBranch && String(scopeBranch) !== String(id)) {
            return res.status(403).json({ success: false, message: 'Access denied: cannot view another branch.' });
        }

        const result = await pool.query(`
            SELECT
                b.*,
                COALESCE(b.is_active, TRUE) AS is_active,
                c.company_name
            FROM branches b
            LEFT JOIN companies c ON b.company_id = c.company_id
            WHERE b.branch_id = $1 AND b.company_id = $2
        `, [id, scopeCompany]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Branch not found'
            });
        }

        res.status(200).json({
            success: true,
            data: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error fetching branch',
            error: error.message
        });
    }
};

// Update branch by ID (Company Admin only, strictly within own company)
export const updateBranch = async (req, res) => {
    try {
        const callerRole = deriveCanonicalRole(req.user);
        if (callerRole !== CANONICAL_ROLES.COMPANY_ADMIN) {
            return res.status(403).json({ success: false, message: 'Only Company Admin can modify branch settings.' });
        }
        const { id } = req.params;
        const scopeCompany = req.scopeCompanyId || req.user?.company_id;
        const {
            branch_name,
            branch_code,
            address,
            phone_number,
            email_id,
            is_active
        } = req.body;

        const checkResult = await pool.query(
            'SELECT * FROM branches WHERE branch_id = $1 AND company_id = $2',
            [id, scopeCompany]
        );

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Branch not found'
            });
        }

        const updates = [];
        const values = [];
        let paramCounter = 1;

        if (branch_name !== undefined) {
            updates.push(`branch_name = $${paramCounter++}`);
            values.push(branch_name);
        }
        if (branch_code !== undefined) {
            updates.push(`branch_code = $${paramCounter++}`);
            values.push(branch_code);
        }
        if (address !== undefined) {
            updates.push(`address = $${paramCounter++}`);
            values.push(address);
        }
        if (phone_number !== undefined) {
            updates.push(`phone_number = $${paramCounter++}`);
            values.push(phone_number);
        }
        if (email_id !== undefined) {
            updates.push(`email_id = $${paramCounter++}`);
            values.push(email_id);
        }
        if (typeof is_active === 'boolean') {
            updates.push(`is_active = $${paramCounter++}`);
            values.push(is_active);
        }

        if (updates.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No fields provided for update'
            });
        }

        updates.push('updated_at = CURRENT_TIMESTAMP');
        values.push(id, scopeCompany);
        const query = `
            UPDATE branches
            SET ${updates.join(', ')}
            WHERE branch_id = $${paramCounter} AND company_id = $${paramCounter + 1}
            RETURNING *
        `;

        const result = await pool.query(query, values);
        if (is_active === false) {
            await pool.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'BRANCH_DEACTIVATED'
                 WHERE branch_id = $1 AND company_id = $2 AND is_revoked = FALSE`,
                [id, scopeCompany]
            );
        }

        res.status(200).json({
            success: true,
            message: 'Branch updated successfully',
            data: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({
                success: false,
                message: 'Branch with this branch_code, phone_number, or email_id already exists',
                error: error.detail
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error updating branch',
            error: error.message
        });
    }
};

// Delete branch by ID (Company Admin only, strictly within own company)
export const deleteBranch = async (req, res) => {
    try {
        const callerRole = deriveCanonicalRole(req.user);
        if (callerRole !== CANONICAL_ROLES.COMPANY_ADMIN) {
            return res.status(403).json({ success: false, message: 'Only Company Admin can delete branches.' });
        }
        const { id } = req.params;
        const scopeCompany = req.scopeCompanyId || req.user?.company_id;

        const checkResult = await pool.query(
            'SELECT * FROM branches WHERE branch_id = $1 AND company_id = $2',
            [id, scopeCompany]
        );

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Branch not found'
            });
        }

        const result = await pool.query(
            'DELETE FROM branches WHERE branch_id = $1 AND company_id = $2 RETURNING *',
            [id, scopeCompany]
        );

        res.status(200).json({
            success: true,
            message: 'Branch deleted successfully',
            data: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error deleting branch',
            error: error.message
        });
    }
};

// Toggle branch active status (Company Admin only, revokes active branch sessions when deactivated)
export const toggleBranchStatus = async (req, res) => {
    const client = await pool.connect();
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.COMPANY_ADMIN) {
            return res.status(403).json({ success: false, message: 'Only Company Admin can toggle branch status.' });
        }
        const { id } = req.params;
        const scopeCompany = req.scopeCompanyId || req.user?.company_id;
        const { is_active } = req.body || {};

        await client.query('BEGIN');
        const cur = await client.query(
            `SELECT branch_id, branch_name, COALESCE(is_active, TRUE) AS is_active FROM branches WHERE branch_id = $1 AND company_id = $2`,
            [id, scopeCompany]
        );
        if (!cur.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Branch not found' });
        }

        const nextActive = typeof is_active === 'boolean' ? is_active : !cur.rows[0].is_active;
        const updated = await client.query(
            `UPDATE branches SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE branch_id = $2 AND company_id = $3 RETURNING *`,
            [nextActive, id, scopeCompany]
        );

        if (!nextActive) {
            await client.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'BRANCH_DEACTIVATED'
                 WHERE branch_id = $1 AND company_id = $2 AND is_revoked = FALSE`,
                [id, scopeCompany]
            );
        }

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            message: `Branch "${updated.rows[0].branch_name}" marked ${nextActive ? 'Active' : 'Inactive'}.`,
            data: updated.rows[0]
        });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(500).json({ success: false, message: 'Error updating branch status', error: error.message });
    } finally {
        client.release();
    }
};

// Provision, update, activate/deactivate, or reset password of a Branch Admin for an assigned branch
export const manageBranchAdmin = async (req, res) => {
    const client = await pool.connect();
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.COMPANY_ADMIN) {
            return res.status(403).json({ success: false, message: 'Only Company Admin can provision or update Branch Admins.' });
        }
        const { id } = req.params;
        const scopeCompany = req.scopeCompanyId || req.user?.company_id;
        const { first_name, last_name, email, phone_number, password, is_active } = req.body || {};

        await client.query('BEGIN');
        const brRes = await client.query(
            `SELECT * FROM branches WHERE branch_id = $1 AND company_id = $2`,
            [id, scopeCompany]
        );
        if (!brRes.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Branch not found in your company.' });
        }
        const branch = brRes.rows[0];

        const existingAdminRes = await client.query(
            `SELECT employee_id FROM employees
             WHERE company_id = $1 AND branch_id = $2 AND is_baranch_admin = TRUE
             ORDER BY employee_id ASC LIMIT 1`,
            [scopeCompany, id]
        );

        let adminRecord;
        if (existingAdminRes.rows[0]) {
            const adminId = existingAdminRes.rows[0].employee_id;
            const fields = [];
            const vals = [];
            let idx = 1;
            if (first_name !== undefined) { fields.push(`first_name = $${idx++}`); vals.push(String(first_name).trim()); }
            if (last_name !== undefined) { fields.push(`last_name = $${idx++}`); vals.push(String(last_name).trim()); }
            if (email !== undefined) { fields.push(`email = $${idx++}`); vals.push(String(email).trim()); }
            if (phone_number !== undefined) { fields.push(`phone_number = $${idx++}`); vals.push(String(phone_number).trim()); }
            if (typeof is_active === 'boolean') { fields.push(`is_active = $${idx++}`); vals.push(is_active); }
            if (password) {
                if (String(password).length < 6) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
                }
                fields.push(`password = $${idx++}`);
                vals.push(await bcrypt.hash(password, 10));
            }
            if (fields.length === 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, message: 'No updates provided.' });
            }

            fields.push('token_version = COALESCE(token_version, 1) + 1');
            fields.push('updated_at = CURRENT_TIMESTAMP');
            vals.push(adminId, scopeCompany, id);
            const upd = await client.query(
                `UPDATE employees SET ${fields.join(', ')}
                 WHERE employee_id = $${idx} AND company_id = $${idx + 1} AND branch_id = $${idx + 2}
                 RETURNING employee_id, company_id, branch_id, first_name, last_name, employee_code, email, phone_number, role, is_baranch_admin, COALESCE(is_active, TRUE) AS is_active`,
                vals
            );
            adminRecord = upd.rows[0];

            await client.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'BRANCH_ADMIN_UPDATED'
                 WHERE employee_id = $1 AND is_revoked = FALSE`,
                [adminId]
            );
        } else {
            if (!password || String(password).length < 6) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, message: 'Password (min 6 characters) is required to create a new Branch Admin.' });
            }
            const hashed = await bcrypt.hash(password, 10);
            const ins = await client.query(
                `INSERT INTO employees (
                    company_id, branch_id, first_name, last_name, employee_code,
                    email, phone_number, department, role, date_of_joining, address, password,
                    is_company_admin, is_baranch_admin, is_active
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'Administration', 'Branch Admin', NOW(), $8, $9, FALSE, TRUE, TRUE)
                RETURNING employee_id, company_id, branch_id, first_name, last_name, employee_code, email, phone_number, role, is_baranch_admin, COALESCE(is_active, TRUE) AS is_active`,
                [
                    scopeCompany,
                    id,
                    (first_name || branch.branch_name).trim(),
                    (last_name || 'Admin').trim(),
                    `EMP-${branch.branch_code}-001`,
                    String(email || branch.email_id).trim(),
                    String(phone_number || branch.phone_number).trim(),
                    branch.address || null,
                    hashed
                ]
            );
            adminRecord = ins.rows[0];
        }

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            message: 'Branch Admin account updated cleanly.',
            data: adminRecord
        });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') {
            return res.status(409).json({ success: false, message: 'Email, phone number, or employee code already belongs to another user.' });
        }
        return res.status(500).json({ success: false, message: 'Failed to manage Branch Admin account.', error: error.message });
    } finally {
        client.release();
    }
};

// DISPLAY FUNCTION: Get branches by company ID (strictly scoped to caller's authorized company & branch)
export const getBranchesByCompany = async (req, res) => {
    try {
        const callerRole = deriveCanonicalRole(req.user);
        if (callerRole === CANONICAL_ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                message: 'Super Admin cannot access branch operational records.'
            });
        }
        const company_id = req.scopeCompanyId || req.user?.company_id;
        const scopeBranch = callerRole === CANONICAL_ROLES.COMPANY_ADMIN ? null : (req.scopeBranchId || req.user?.branch_id || null);

        if (!company_id) {
            return res.status(400).json({
                success: false,
                message: 'company_id is required'
            });
        }

        const params = [company_id];
        let query = `
            SELECT
                b.branch_id,
                b.company_id,
                b.branch_name,
                b.branch_code,
                b.address,
                b.phone_number,
                b.email_id,
                COALESCE(b.is_active, TRUE) AS is_active,
                b.created_at,
                CASE
                    WHEN ba.employee_id IS NOT NULL THEN json_build_object(
                        'employee_id', ba.employee_id,
                        'first_name', ba.first_name,
                        'last_name', ba.last_name,
                        'employee_code', ba.employee_code,
                        'email', ba.email,
                        'phone_number', ba.phone_number,
                        'is_active', COALESCE(ba.is_active, TRUE),
                        'role', ba.role
                    )
                    ELSE NULL
                END AS branch_admin
            FROM branches b
            LEFT JOIN LATERAL (
                SELECT employee_id, first_name, last_name, employee_code, email, phone_number, is_active, role
                FROM employees
                WHERE company_id = b.company_id
                  AND branch_id = b.branch_id
                  AND is_baranch_admin = TRUE
                ORDER BY employee_id ASC
                LIMIT 1
            ) ba ON TRUE
            WHERE b.company_id = $1
        `;
        if (scopeBranch) {
            params.push(scopeBranch);
            query += ` AND b.branch_id = $${params.length}`;
        }
        query += ` ORDER BY b.branch_name ASC`;

        const result = await pool.query(query, params);
        const rows = result.rows;

        res.status(200).json({
            success: true,
            count: rows.length,
            company_id: parseInt(company_id, 10),
            summary: {
                total_branches: rows.length,
                active_branches: rows.filter((b) => b.is_active !== false).length,
                inactive_branches: rows.filter((b) => b.is_active === false).length,
                branch_admins_count: rows.filter((b) => b.branch_admin).length
            },
            data: rows
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error fetching branches by company',
            error: error.message
        });
    }
};

// Bulk Import Branches from Excel / CSV (Company Admin only)
export const bulkImportBranches = async (req, res) => {
    const client = await pool.connect();
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.COMPANY_ADMIN) {
            return res.status(403).json({ success: false, message: 'Only Company Admin can bulk import branches.' });
        }
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No branch items provided for import.' });
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
            const row = items[i];
            const rowNum = i + 1;

            const branchName = (row.branch_name || row.name || '').trim();
            if (!branchName) {
                errors.push(`Row ${rowNum}: Branch Name is required.`);
                continue;
            }

            let branchCode = (row.branch_code || row.code || '').trim().toUpperCase();
            if (!branchCode) {
                branchCode = `BR-${Math.floor(1000 + Math.random() * 9000)}`;
            }

            const address = (row.address || '').trim() || null;
            const phone = (row.phone_number || row.phone || '').trim() || null;
            const email = (row.email_id || row.email || '').trim().toLowerCase() || null;

            const existing = await client.query(
                `SELECT branch_id FROM branches WHERE company_id = $1 AND (branch_code = $2 OR branch_name ILIKE $3)`,
                [companyId, branchCode, branchName]
            );

            if (existing.rows.length > 0) {
                await client.query(`
                    UPDATE branches SET
                        branch_name = $1, address = COALESCE($2, address),
                        phone_number = COALESCE($3, phone_number), email_id = COALESCE($4, email_id)
                    WHERE branch_id = $5
                `, [branchName, address, phone, email, existing.rows[0].branch_id]);
                updatedCount++;
            } else {
                const insertedBranch = await client.query(`
                    INSERT INTO branches (company_id, branch_name, branch_code, address, phone_number, email_id)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    RETURNING branch_id
                `, [companyId, branchName, branchCode, address, phone, email]);
                await ensurePredefinedTallyGroups(client, companyId, req.user?.employee_id || null);
                await ensurePredefinedSystemLedgers(client, companyId, req.user?.employee_id || null, insertedBranch.rows[0].branch_id);
                insertedCount++;
            }
        }

        if (errors.length > 0 && insertedCount === 0 && updatedCount === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Import failed.', errors });
        }

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            message: `Successfully processed ${insertedCount + updatedCount} branches (${insertedCount} added, ${updatedCount} updated).`,
            insertedCount,
            updatedCount,
            errors
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkImportBranches:', error);
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    } finally {
        client.release();
    }
};