import pool from '../config/database.js';
import { seedStandardAccountingMasters } from '../config/accounting_schema.js';
import { ensurePredefinedSystemLedgers } from '../services/LedgerService.js';
import { CANONICAL_ROLES, deriveCanonicalRole } from '../middleware/auth.js';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';


// Helper function to delete old logo
const deleteOldLogo = (logoUrl) => {
    if (!logoUrl) return;
    
    try {
        const filename = path.basename(logoUrl);
        const filePath = path.join('uploads', 'companies', filename);
        
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log('✅ Old logo deleted:', filePath);
        }
    } catch (error) {
        console.error('Error deleting old logo:', error);
    }
};

// Helper function to get server URL
const getServerUrl = (req) => {
    const protocol = req.protocol;
    const host = req.get('host');
    return `${protocol}://${host}`;
};

// Helper function to build address object
const buildAddressObject = (address) => {
    if (!address) return null;
    
    if (typeof address === 'string') {
        return address;
    }
    
    if (typeof address === 'object') {
        const parts = [
            address.street,
            address.building_no,
            address.district,
            address.city,
            address.state,
            address.country,
            address.pincode
        ].filter(Boolean);
        return parts.join(', ');
    }
    
    return address;
};

//  CREATE COMPANY WITH COMPANY ADMIN EMPLOYEE

export const createCompany = async (req, res) => {
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.SUPER_ADMIN) {
            if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(403).json({
                success: false,
                message: 'Access denied. Only Super Admin can create companies.'
            });
        }

        const {
            company_name,
            company_code,
            establishment_year,
            pan,
            cin,
            gst_no,
            address,
            phone_number,
            email_id,
            company_type,
            admin_password, // Password for company admin
            admin_first_name,
            admin_last_name,
            admin_email,
            admin_phone
        } = req.body;

        // Validate required fields
        if (!company_name || !company_code || !phone_number || !email_id || !admin_password) {
            if (req.file) {
                fs.unlinkSync(req.file.path);
            }
            return res.status(400).json({
                success: false,
                message: 'Company name, code, phone number, email and admin password are required'
            });
        }

        // Validate password strength
        if (admin_password.length < 6) {
            if (req.file) {
                fs.unlinkSync(req.file.path);
            }
            return res.status(400).json({
                success: false,
                message: 'Admin password must be at least 6 characters long'
            });
        }

        // Validate company type
        const validTypes = ['manufacturing', 'service', 'both'];
        if (company_type && !validTypes.includes(company_type)) {
            if (req.file) {
                fs.unlinkSync(req.file.path);
            }
            return res.status(400).json({
                success: false,
                message: 'Invalid company type. Must be: manufacturing, service, or both'
            });
        }

        // Process logo if uploaded
        let logo_url = null;
        if (req.file) {
            const serverUrl = getServerUrl(req);
            logo_url = `${serverUrl}/uploads/companies/${req.file.filename}`;
        }

        // Format address
        const formattedAddress = buildAddressObject(address);

        // Hash password
        const hashedPassword = await bcrypt.hash(admin_password, 10);

        // Start transaction
        const client = await pool.connect();
        
        try {
            await client.query('BEGIN');

            // 1. Insert company
            const companyQuery = `
                INSERT INTO companies (
                    company_name,
                    company_code,
                    logo_url,
                    establishment_year,
                    pan,
                    cin,
                    gst_no,
                    address,
                    phone_number,
                    email_id,
                    company_type
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                RETURNING company_id, created_at
            `;

            const companyValues = [
                company_name,
                company_code,
                logo_url,
                establishment_year || null,
                pan || null,
                cin || null,
                gst_no || null,
                formattedAddress,
                phone_number,
                email_id,
                company_type || null
            ];

            const companyResult = await client.query(companyQuery, companyValues);
            const companyId = companyResult.rows[0].company_id;
            const createdAt = companyResult.rows[0].created_at;

            // 2. Insert employee (company admin)
            const employeeQuery = `
                INSERT INTO employees (
                    company_id,
                    first_name,
                    last_name,
                    employee_code,
                    email,
                    phone_number,
                    date_of_joining,
                    role,
                    password,
                    is_company_admin,
                    address,
                    dob,
                    gender,
                    department,
                    created_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                RETURNING employee_id
            `;

            const employeeValues = [
                companyId,
                (admin_first_name || company_name).trim(),
                (admin_last_name || 'Admin').trim(),
                `ADMIN-${company_code}`,
                String(admin_email || email_id).trim(),
                String(admin_phone || phone_number).trim(),
                createdAt, // date_of_joining = company created date
                'Company Admin', // role
                hashedPassword, // hashed password
                true, // is_company_admin = true
                formattedAddress, // same address as company
                null, // dob = null
                null, // gender = null
                null, // department = null
                createdAt // created_at = company created date
            ];

            await client.query(employeeQuery, employeeValues);

            // Create a default Head Office branch so stock movements and branch-scoped vouchers work on Day 1
            const hqBranchRes = await client.query(`
                INSERT INTO branches (company_id, branch_name, branch_code, address, phone_number, email_id)
                SELECT $1, 'Head Office', $2, $3, $4, $5
                WHERE NOT EXISTS (SELECT 1 FROM branches WHERE company_id = $1)
                RETURNING branch_id
            `, [companyId, `${company_code}-HQ`, formattedAddress, phone_number, email_id]);

            // Initialize the company's Chart of Accounts & 28 Predefined Tally Groups before commit.
            await seedStandardAccountingMasters(client, companyId);
            if (hqBranchRes.rows[0]?.branch_id) {
                await ensurePredefinedSystemLedgers(client, companyId, null, hqBranchRes.rows[0].branch_id);
            }

            await client.query('COMMIT');

            // Get complete company data with employee & branch summary
            const finalResult = await pool.query(`
                SELECT c.*,
                       (SELECT COUNT(*)::INT FROM branches b WHERE b.company_id = c.company_id) AS total_branches,
                       (SELECT COUNT(*)::INT FROM branches b WHERE b.company_id = c.company_id AND COALESCE(b.is_active, TRUE) = TRUE) AS active_branches,
                       json_build_object(
                           'employee_id', e.employee_id,
                           'first_name', e.first_name,
                           'last_name', e.last_name,
                           'employee_code', e.employee_code,
                           'email', e.email,
                           'phone_number', e.phone_number,
                           'role', e.role,
                           'is_company_admin', e.is_company_admin,
                           'is_active', COALESCE(e.is_active, TRUE),
                           'date_of_joining', e.date_of_joining
                       ) as company_admin
                FROM companies c
                LEFT JOIN employees e ON c.company_id = e.company_id AND e.is_company_admin = true
                WHERE c.company_id = $1
            `, [companyId]);

            res.status(201).json({
                success: true,
                message: 'Company created successfully with company admin',
                data: finalResult.rows[0]
            });

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        // Delete uploaded file if database error occurs
        if (req.file) {
            fs.unlinkSync(req.file.path);
        }

        if (error.code === '23505') {
            const field = error.constraint?.replace('companies_', '').replace('_key', '') || 'field';
            return res.status(400).json({
                success: false,
                message: `Duplicate entry: ${field} already exists`
            });
        }
        
        console.error('Error creating company:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to create company',
            error: error.message
        });
    }
};


//  UPDATE COMPANY WITH LOGO UPLOAD
export const updateCompany = async (req, res) => {
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.SUPER_ADMIN) {
            if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(403).json({
                success: false,
                message: 'Access denied. Only Super Admin can update companies.'
            });
        }
        const { id } = req.params;
        const {
            company_name,
            company_code,
            establishment_year,
            pan,
            cin,
            gst_no,
            address,
            phone_number,
            email_id,
            company_type,
            remove_logo // If 'true', remove existing logo
        } = req.body;

        // Validate company type
        const validTypes = ['manufacturing', 'service', 'both'];
        if (company_type && !validTypes.includes(company_type)) {
            if (req.file) {
                fs.unlinkSync(req.file.path);
            }
            return res.status(400).json({
                success: false,
                message: 'Invalid company type. Must be: manufacturing, service, or both'
            });
        }

        // Check if company exists
        const existingCompany = await pool.query(
            'SELECT * FROM companies WHERE company_id = $1',
            [id]
        );

        if (!existingCompany.rows[0]) {
            if (req.file) {
                fs.unlinkSync(req.file.path);
            }
            return res.status(404).json({
                success: false,
                message: 'Company not found'
            });
        }

        // Process logo
        let logo_url = existingCompany.rows[0].logo_url;
        
        // If remove_logo is true, delete existing logo
        if (remove_logo === 'true' || remove_logo === true) {
            deleteOldLogo(logo_url);
            logo_url = null;
        }
        
        // If new logo uploaded, replace old one
        if (req.file) {
            // Delete old logo
            if (logo_url) {
                deleteOldLogo(logo_url);
            }
            
            const serverUrl = getServerUrl(req);
            logo_url = `${serverUrl}/uploads/companies/${req.file.filename}`;
        }

        // Format address
        const formattedAddress = buildAddressObject(address);

        const query = `
            UPDATE companies 
            SET 
                company_name = $1,
                company_code = $2,
                logo_url = $3,
                establishment_year = $4,
                pan = $5,
                cin = $6,
                gst_no = $7,
                address = $8,
                phone_number = $9,
                email_id = $10,
                company_type = $11,
                updated_at = CURRENT_TIMESTAMP
            WHERE company_id = $12
            RETURNING *
        `;

        const values = [
            company_name || existingCompany.rows[0].company_name,
            company_code || existingCompany.rows[0].company_code,
            logo_url,
            establishment_year || existingCompany.rows[0].establishment_year,
            pan !== undefined ? pan : existingCompany.rows[0].pan,
            cin !== undefined ? cin : existingCompany.rows[0].cin,
            gst_no !== undefined ? gst_no : existingCompany.rows[0].gst_no,
            formattedAddress || existingCompany.rows[0].address,
            phone_number || existingCompany.rows[0].phone_number,
            email_id || existingCompany.rows[0].email_id,
            company_type || existingCompany.rows[0].company_type,
            id
        ];

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            message: 'Company updated successfully',
            data: result.rows[0]
        });

    } catch (error) {
        // Delete uploaded file if error occurs
        if (req.file) {
            fs.unlinkSync(req.file.path);
        }

        if (error.code === '23505') {
            const field = error.constraint?.replace('companies_', '').replace('_key', '') || 'field';
            return res.status(400).json({
                success: false,
                message: `Duplicate entry: ${field} already exists`
            });
        }
        
        console.error('Error updating company:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update company',
            error: error.message
        });
    }
};


// 3. GET COMPANIES (SUPER ADMIN OVERVIEW - NEVER EXPOSED TO COMPANY/BRANCH ROLES)
export const getCompanies = async (req, res) => {
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                message: 'Access denied. Platform company directory is restricted to Super Admin.'
            });
        }

        const { id } = req.params;

        const baseSelect = `
            SELECT c.*,
                   COALESCE(br_stats.total_branches, 0)::INT AS total_branches,
                   COALESCE(br_stats.active_branches, 0)::INT AS active_branches,
                   COALESCE(br_stats.inactive_branches, 0)::INT AS inactive_branches,
                   CASE
                       WHEN ca.employee_id IS NOT NULL THEN json_build_object(
                           'employee_id', ca.employee_id,
                           'first_name', ca.first_name,
                           'last_name', ca.last_name,
                           'employee_code', ca.employee_code,
                           'email', ca.email,
                           'phone_number', ca.phone_number,
                           'is_active', COALESCE(ca.is_active, TRUE),
                           'role', ca.role
                       )
                       ELSE NULL
                   END AS company_admin
            FROM companies c
            LEFT JOIN (
                SELECT company_id,
                       COUNT(*)::INT AS total_branches,
                       COUNT(*) FILTER (WHERE COALESCE(is_active, TRUE) = TRUE)::INT AS active_branches,
                       COUNT(*) FILTER (WHERE COALESCE(is_active, TRUE) = FALSE)::INT AS inactive_branches
                FROM branches
                GROUP BY company_id
            ) br_stats ON br_stats.company_id = c.company_id
            LEFT JOIN LATERAL (
                SELECT employee_id, first_name, last_name, employee_code, email, phone_number, is_active, role
                FROM employees
                WHERE company_id = c.company_id AND is_company_admin = TRUE
                ORDER BY employee_id ASC
                LIMIT 1
            ) ca ON TRUE
        `;

        // If ID is provided, get single company
        if (id) {
            const result = await pool.query(
                `${baseSelect} WHERE c.company_id = $1`,
                [id]
            );

            if (!result.rows[0]) {
                return res.status(404).json({
                    success: false,
                    message: 'Company not found'
                });
            }

            return res.status(200).json({
                success: true,
                data: result.rows[0]
            });
        }

        // Get all companies with pagination and filters
        const {
            page = 1,
            limit = 50,
            search,
            company_type,
            status,
            sort_by = 'created_at',
            sort_order = 'DESC'
        } = req.query;

        const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);
        const values = [];
        const whereClause = [];

        if (search) {
            whereClause.push(`(c.company_name ILIKE $${values.length + 1} OR c.company_code ILIKE $${values.length + 1} OR c.email_id ILIKE $${values.length + 1})`);
            values.push(`%${search}%`);
        }

        if (company_type) {
            whereClause.push(`c.company_type = $${values.length + 1}`);
            values.push(company_type);
        }

        if (status === 'active') {
            whereClause.push(`COALESCE(c.is_active, TRUE) = TRUE`);
        } else if (status === 'inactive') {
            whereClause.push(`COALESCE(c.is_active, TRUE) = FALSE`);
        }

        const whereSql = whereClause.length > 0 ? ` WHERE ${whereClause.join(' AND ')}` : '';
        const allowedSortFields = {
            company_name: 'c.company_name',
            company_code: 'c.company_code',
            created_at: 'c.created_at',
            establishment_year: 'c.establishment_year'
        };
        const sortField = allowedSortFields[sort_by] || 'c.created_at';
        const sortOrder = String(sort_order).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

        const countResult = await pool.query(`SELECT COUNT(*)::INT AS total FROM companies c${whereSql}`, values);
        const summaryRes = await pool.query(`
            SELECT
                COUNT(*)::INT AS total_companies,
                COUNT(*) FILTER (WHERE COALESCE(is_active, TRUE) = TRUE)::INT AS active_companies,
                COUNT(*) FILTER (WHERE COALESCE(is_active, TRUE) = FALSE)::INT AS inactive_companies
            FROM companies
        `);

        const dataValues = [...values, parseInt(limit, 10), offset];
        const query = `${baseSelect}${whereSql} ORDER BY ${sortField} ${sortOrder} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`;
        const result = await pool.query(query, dataValues);
        const total = countResult.rows[0].total;

        res.status(200).json({
            success: true,
            data: result.rows,
            summary: summaryRes.rows[0],
            pagination: {
                total,
                page: parseInt(page, 10),
                limit: parseInt(limit, 10),
                totalPages: Math.ceil(total / parseInt(limit, 10))
            }
        });
    } catch (error) {
        console.error('Error fetching companies:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch companies',
            error: error.message
        });
    }
};

// 4. GET CURRENT AUTHENTICATED USER'S OWN COMPANY (COMPANY ADMIN / BRANCH ADMIN ONLY)
export const getMyCompany = async (req, res) => {
    try {
        const role = deriveCanonicalRole(req.user);
        if (role === CANONICAL_ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                message: 'Super Admin does not belong to an operational tenant company.'
            });
        }
        const companyId = req.scopeCompanyId || req.user?.company_id;
        if (!companyId) {
            return res.status(403).json({ success: false, message: 'No company associated with this account.' });
        }
        const { rows } = await pool.query(
            `SELECT company_id, company_name, company_code, logo_url, establishment_year,
                    pan, cin, gst_no, address, phone_number, email_id, company_type,
                    COALESCE(is_active, TRUE) AS is_active, created_at
             FROM companies
             WHERE company_id = $1`,
            [Number(companyId)]
        );
        if (!rows[0]) {
            return res.status(404).json({ success: false, message: 'Company not found' });
        }
        return res.status(200).json({ success: true, data: rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Failed to fetch company profile' });
    }
};

// 5. TOGGLE COMPANY ACTIVE STATUS (SUPER ADMIN ONLY) & REVOKE ACTIVE SESSIONS IF DEACTIVATED
export const toggleCompanyStatus = async (req, res) => {
    const client = await pool.connect();
    try {
        if (deriveCanonicalRole(req.user) !== CANONICAL_ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                message: 'Access denied. Only Super Admin can change company status.'
            });
        }
        const { id } = req.params;
        const { is_active } = req.body || {};

        await client.query('BEGIN');
        const cur = await client.query('SELECT company_id, company_name, COALESCE(is_active, TRUE) AS is_active FROM companies WHERE company_id = $1', [Number(id)]);
        if (!cur.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Company not found' });
        }

        const nextActive = typeof is_active === 'boolean' ? is_active : !cur.rows[0].is_active;
        const updated = await client.query(
            `UPDATE companies SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE company_id = $2 RETURNING *`,
            [nextActive, Number(id)]
        );

        if (!nextActive) {
            await client.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'COMPANY_DEACTIVATED'
                 WHERE company_id = $1 AND is_revoked = FALSE`,
                [Number(id)]
            );
        }

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            message: `Company "${updated.rows[0].company_name}" marked ${nextActive ? 'Active' : 'Inactive'}.`,
            data: updated.rows[0]
        });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(500).json({ success: false, message: 'Failed to update company status', error: error.message });
    } finally {
        client.release();
    }
};