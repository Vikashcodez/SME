import pool from '../config/database.js';
import { resolveBranchId } from '../services/ForeignKeyResolver.js';
import { getTenantScope, enforceScopedBranchParam } from '../utils/tenantScope.js';

// Create a new role (strictly scoped to caller's company & branch)
export const createRole = async (req, res) => {
    try {
        const { companyId: company_id, branchId: scopedBranchId } = getTenantScope(req);
        const { role_name, role_description, is_active } = req.body;
        const branch_id = scopedBranchId || req.body?.branch_id;

        if (!company_id || !branch_id || !role_name) {
            return res.status(400).json({
                success: false,
                message: 'company_id, branch_id, and role_name are required fields'
            });
        }

        const query = `
            INSERT INTO roles (company_id, branch_id, role_name, role_description, is_active)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *
        `;

        const values = [
            company_id,
            branch_id,
            role_name,
            role_description || null,
            is_active !== undefined ? is_active : true
        ];

        const result = await pool.query(query, values);

        res.status(201).json({
            success: true,
            message: 'Role created successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error creating role:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Edit/Update a role (strictly within caller's company & branch)
export const updateRole = async (req, res) => {
    try {
        const { role_id } = req.params;
        const { companyId: company_id, branchId: scopedBranchId } = getTenantScope(req);
        const { role_name, role_description, is_active } = req.body;

        const checkParams = [role_id, company_id];
        let checkQuery = `SELECT * FROM roles WHERE role_id = $1 AND company_id = $2 AND is_active = true`;
        if (scopedBranchId) {
            checkParams.push(scopedBranchId);
            checkQuery += ` AND branch_id = $${checkParams.length}`;
        }
        const checkResult = await pool.query(checkQuery, checkParams);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Role not found or has been deleted'
            });
        }

        let updateFields = [];
        let values = [];
        let paramCounter = 1;

        if (role_name !== undefined) {
            updateFields.push(`role_name = $${paramCounter++}`);
            values.push(role_name);
        }
        if (role_description !== undefined) {
            updateFields.push(`role_description = $${paramCounter}`);
            values.push(role_description);
            paramCounter++;
        }
        if (is_active !== undefined) {
            updateFields.push(`is_active = $${paramCounter}`);
            values.push(is_active);
            paramCounter++;
        }

        if (updateFields.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No fields to update'
            });
        }

        values.push(role_id, company_id);
        let whereClause = `WHERE role_id = $${paramCounter++} AND company_id = $${paramCounter++}`;
        if (scopedBranchId) {
            values.push(scopedBranchId);
            whereClause += ` AND branch_id = $${paramCounter++}`;
        }
        const query = `
            UPDATE roles
            SET ${updateFields.join(', ')}
            ${whereClause}
            RETURNING *
        `;

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            message: 'Role updated successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error updating role:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Display roles by branch_id (enforces caller's authorized company & branch)
export const getRolesByBranch = async (req, res) => {
    try {
        const { allowed, effectiveBranchId } = enforceScopedBranchParam(req, res, req.params.branch_id);
        if (!allowed) return;
        const { companyId: scopedCompanyId } = getTenantScope(req);
        const branch_id = effectiveBranchId || req.params.branch_id;
        const { is_active, role_name } = req.query;

        if (!branch_id || !scopedCompanyId) {
            return res.status(400).json({
                success: false,
                message: 'company_id and branch_id are required'
            });
        }

        let query = `
            SELECT
                r.role_id,
                r.company_id,
                r.branch_id,
                r.role_name,
                r.role_description,
                r.is_active,
                r.created_at,
                c.company_name,
                b.branch_name
            FROM roles r
            LEFT JOIN companies c ON r.company_id = c.company_id
            LEFT JOIN branches b ON r.branch_id = b.branch_id
            WHERE r.branch_id = $1 AND r.company_id = $2
        `;

        let values = [branch_id, scopedCompanyId];
        let paramCounter = 3;

        if (is_active !== undefined) {
            query += ` AND r.is_active = $${paramCounter++}`;
            values.push(is_active === 'true' || is_active === true);
        }

        if (role_name) {
            query += ` AND r.role_name ILIKE $${paramCounter}`;
            values.push(`%${role_name}%`);
            paramCounter++;
        }

        // Order by created_at descending
        query += ` ORDER BY r.created_at DESC`;

        const result = await pool.query(query, values);

        return res.status(200).json({
            success: true,
            message: result.rows.length === 0 ? 'No roles found for this branch' : 'Roles retrieved successfully',
            count: result.rows.length,
            data: result.rows
        });
    } catch (error) {
        console.error('Error fetching roles:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Get a single role by ID (strictly within caller's company & branch)
export const getRoleById = async (req, res) => {
    try {
        const { role_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [role_id, scopedCompanyId];

        let query = `
            SELECT
                r.role_id,
                r.company_id,
                r.branch_id,
                r.role_name,
                r.role_description,
                r.is_active,
                r.created_at,
                c.company_name,
                b.branch_name
            FROM roles r
            LEFT JOIN companies c ON r.company_id = c.company_id
            LEFT JOIN branches b ON r.branch_id = b.branch_id
            WHERE r.role_id = $1 AND r.company_id = $2 AND r.is_active = true
        `;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            query += ` AND r.branch_id = $${params.length}`;
        }

        const result = await pool.query(query, params);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Role not found or has been deleted'
            });
        }

        res.status(200).json({
            success: true,
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error fetching role:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Soft delete a role (strictly within caller's company & branch)
export const softDeleteRole = async (req, res) => {
    try {
        const { role_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [role_id, scopedCompanyId];
        let scopeSql = `WHERE role_id = $1 AND company_id = $2 AND is_active = true`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            scopeSql += ` AND branch_id = $${params.length}`;
        }

        const result = await pool.query(
            `UPDATE roles SET is_active = false ${scopeSql} RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Role not found or already deleted'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Role soft deleted successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error soft deleting role:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Restore a soft deleted role (strictly within caller's company & branch)
export const restoreRole = async (req, res) => {
    try {
        const { role_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [role_id, scopedCompanyId];
        let scopeSql = `WHERE role_id = $1 AND company_id = $2 AND is_active = false`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            scopeSql += ` AND branch_id = $${params.length}`;
        }

        const result = await pool.query(
            `UPDATE roles SET is_active = true ${scopeSql} RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Role not found or already active'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Role restored successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error restoring role:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Bulk Import Roles from Excel / CSV
export const bulkImportRoles = async (req, res) => {
    const client = await pool.connect();
    try {
        const { items } = req.body;
        const { companyId: effectiveCompanyId, branchId: defaultBranchId } = getTenantScope(req);

        if (!effectiveCompanyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No role items provided for import.' });
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
            const row = items[i];
            const rowNum = i + 1;

            const roleName = (row.role_name || row.name || '').trim();
            if (!roleName) {
                errors.push(`Row ${rowNum}: Role Name is required.`);
                continue;
            }

            const roleDesc = (row.role_description || row.description || '').trim() || null;
            const isActive = row.is_active !== undefined ? Boolean(row.is_active) : true;

            const resolvedBranchId = await resolveBranchId(client, effectiveCompanyId, row.branch || row.branch_id || defaultBranchId) || defaultBranchId;
            if (!resolvedBranchId) {
                errors.push(`Row ${rowNum}: Valid Branch could not be resolved.`);
                continue;
            }

            const existing = await client.query(
                `SELECT role_id FROM roles WHERE company_id = $1 AND branch_id = $2 AND role_name ILIKE $3`,
                [effectiveCompanyId, resolvedBranchId, roleName]
            );

            if (existing.rows.length > 0) {
                await client.query(`
                    UPDATE roles SET
                        role_description = COALESCE($1, role_description),
                        is_active = $2, updated_at = CURRENT_TIMESTAMP
                    WHERE role_id = $3
                `, [roleDesc, isActive, existing.rows[0].role_id]);
                updatedCount++;
            } else {
                await client.query(`
                    INSERT INTO roles (company_id, branch_id, role_name, role_description, is_active)
                    VALUES ($1, $2, $3, $4, $5)
                `, [effectiveCompanyId, resolvedBranchId, roleName, roleDesc, isActive]);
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
            message: `Successfully processed ${insertedCount + updatedCount} roles (${insertedCount} added, ${updatedCount} updated).`,
            insertedCount,
            updatedCount,
            errors
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkImportRoles:', error);
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    } finally {
        client.release();
    }
};