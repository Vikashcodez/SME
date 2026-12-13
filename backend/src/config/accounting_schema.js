import { ensurePredefinedTallyGroups } from '../services/AccountGroupService.js';
import { ensurePredefinedSystemLedgers } from '../services/LedgerService.js';

/**
 * PRODUCTION-GRADE ACCOUNTING, BILLING & COMMERCIAL SUBSYSTEM SCHEMA
 * Provisions all 37 relational tables, triggers, constraints, indexes, 
 * and seeds standard Chart of Accounts groups & voucher types.
 */
export const initAccountingSchema = async (dbPool) => {
    if (!dbPool) {
        throw new Error('A database pool is required to initialize the accounting schema.');
    }
    const client = await dbPool.connect();
    try {
        console.log('🔄 Initializing Accounting, Billing & Commercial relational schema...');
        await client.query('BEGIN');

        // =========================================================================
        // 1. ACCOUNT GROUPS (Hierarchical Tree)
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS account_groups (
                group_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                parent_group_id BIGINT REFERENCES account_groups(group_id) ON DELETE RESTRICT,
                group_name VARCHAR(150) NOT NULL,
                group_code VARCHAR(50) NOT NULL,
                nature VARCHAR(20) NOT NULL CHECK (nature IN ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')),
                affects_gross_profit BOOLEAN NOT NULL DEFAULT FALSE,
                is_sub_ledger BOOLEAN NOT NULL DEFAULT FALSE,
                is_system_group BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_company_group_code UNIQUE (company_id, group_code),
                CONSTRAINT uq_company_group_name UNIQUE (company_id, group_name)
            );
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS alias VARCHAR(150);
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS system_group_code VARCHAR(50);
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS is_equity_classification BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS report_type VARCHAR(20) NOT NULL DEFAULT 'BALANCE_SHEET';
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS normal_balance VARCHAR(2) NOT NULL DEFAULT 'DR';
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS net_balance_reporting BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS used_for_calculation BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS purchase_allocation_method VARCHAR(30) NOT NULL DEFAULT 'NONE';
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS is_system_protected BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES employees(employee_id) ON DELETE SET NULL;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS updated_by BIGINT REFERENCES employees(employee_id) ON DELETE SET NULL;
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS tally_guid VARCHAR(120);

            UPDATE account_groups
            SET report_type = CASE WHEN nature IN ('INCOME', 'EXPENSE') THEN 'PROFIT_AND_LOSS' ELSE 'BALANCE_SHEET' END,
                normal_balance = CASE WHEN nature IN ('ASSET', 'EXPENSE') THEN 'DR' ELSE 'CR' END,
                is_equity_classification = (nature = 'EQUITY' OR group_code IN ('GRP-EQUITY', 'CAPITAL_ACCOUNT', 'RESERVES_SURPLUS'))
            WHERE report_type IS DISTINCT FROM CASE WHEN nature IN ('INCOME', 'EXPENSE') THEN 'PROFIT_AND_LOSS' ELSE 'BALANCE_SHEET' END
               OR normal_balance IS DISTINCT FROM CASE WHEN nature IN ('ASSET', 'EXPENSE') THEN 'DR' ELSE 'CR' END
               OR (nature = 'EQUITY' AND is_equity_classification = FALSE);

            DO $block$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_account_groups_no_self_parent') THEN
                    ALTER TABLE account_groups
                    ADD CONSTRAINT ck_account_groups_no_self_parent CHECK (parent_group_id IS NULL OR parent_group_id <> group_id);
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_account_groups_report_type') THEN
                    ALTER TABLE account_groups
                    ADD CONSTRAINT ck_account_groups_report_type CHECK (report_type IN ('BALANCE_SHEET', 'PROFIT_AND_LOSS'));
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_account_groups_normal_balance') THEN
                    ALTER TABLE account_groups
                    ADD CONSTRAINT ck_account_groups_normal_balance CHECK (normal_balance IN ('DR', 'CR'));
                END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_account_groups_purchase_alloc') THEN
                    ALTER TABLE account_groups
                    ADD CONSTRAINT ck_account_groups_purchase_alloc CHECK (purchase_allocation_method IN ('NONE', 'BY_QUANTITY', 'BY_VALUE'));
                END IF;
            END $block$;

            ALTER TABLE account_groups DROP CONSTRAINT IF EXISTS uq_company_group_code;
            ALTER TABLE account_groups DROP CONSTRAINT IF EXISTS uq_company_group_name;
            DROP INDEX IF EXISTS uq_account_groups_company_lower_name;
            DROP INDEX IF EXISTS uq_account_groups_company_tally_guid;

            CREATE INDEX IF NOT EXISTS idx_account_groups_parent ON account_groups(parent_group_id);
            CREATE INDEX IF NOT EXISTS idx_account_groups_nature ON account_groups(company_id, nature);
            CREATE INDEX IF NOT EXISTS idx_account_groups_company_branch ON account_groups(company_id, branch_id);
            CREATE INDEX IF NOT EXISTS idx_account_groups_company_parent_active ON account_groups(company_id, parent_group_id, is_active);
            CREATE UNIQUE INDEX IF NOT EXISTS uq_account_groups_company_branch_code ON account_groups(company_id, (COALESCE(branch_id, 0::BIGINT)), group_code);
            CREATE UNIQUE INDEX IF NOT EXISTS uq_account_groups_company_branch_name ON account_groups(company_id, (COALESCE(branch_id, 0::BIGINT)), group_name);
            CREATE UNIQUE INDEX IF NOT EXISTS uq_account_groups_company_branch_lower_name ON account_groups(company_id, (COALESCE(branch_id, 0::BIGINT)), LOWER(TRIM(group_name)));
            CREATE UNIQUE INDEX IF NOT EXISTS uq_account_groups_company_system_code ON account_groups(company_id, system_group_code) WHERE system_group_code IS NOT NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS uq_account_groups_company_branch_tally_guid ON account_groups(company_id, (COALESCE(branch_id, 0::BIGINT)), tally_guid) WHERE tally_guid IS NOT NULL;

            CREATE OR REPLACE FUNCTION validate_account_group_hierarchy()
            RETURNS TRIGGER AS $body$
            DECLARE
                parent_row RECORD;
                br_company_id BIGINT;
                has_cycle BOOLEAN := FALSE;
            BEGIN
                IF TG_OP = 'DELETE' THEN
                    IF current_setting('app.allow_system_group_migration', true) IS DISTINCT FROM 'on' THEN
                        IF (OLD.company_id IS NULL OR EXISTS (SELECT 1 FROM companies WHERE company_id = OLD.company_id))
                           AND (COALESCE(OLD.is_system_group, FALSE) = TRUE OR COALESCE(OLD.is_system_protected, FALSE) = TRUE) THEN
                            RAISE EXCEPTION 'Predefined accounting group "%" cannot be deleted.', OLD.group_name;
                        END IF;
                    END IF;
                    RETURN OLD;
                END IF;

                NEW.group_name := BTRIM(NEW.group_name);
                NEW.group_code := UPPER(BTRIM(NEW.group_code));
                IF NEW.system_group_code IS NOT NULL THEN
                    NEW.system_group_code := UPPER(BTRIM(NEW.system_group_code));
                END IF;

                IF TG_OP = 'UPDATE' AND current_setting('app.allow_system_group_migration', true) IS DISTINCT FROM 'on' THEN
                    IF COALESCE(OLD.is_system_group, FALSE) = TRUE OR COALESCE(OLD.is_system_protected, FALSE) = TRUE THEN
                        IF NEW.system_group_code IS DISTINCT FROM OLD.system_group_code
                           OR NEW.group_code IS DISTINCT FROM OLD.group_code
                           OR NEW.nature IS DISTINCT FROM OLD.nature
                           OR NEW.parent_group_id IS DISTINCT FROM OLD.parent_group_id
                           OR NEW.affects_gross_profit IS DISTINCT FROM OLD.affects_gross_profit
                           OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
                            RAISE EXCEPTION 'Predefined accounting group "%" system identifier, nature, and parent relationship cannot be altered.', OLD.group_name;
                        END IF;
                    END IF;
                END IF;

                IF NEW.branch_id IS NOT NULL THEN
                    SELECT company_id INTO br_company_id FROM branches WHERE branch_id = NEW.branch_id;
                    IF NOT FOUND OR (NEW.company_id IS NOT NULL AND br_company_id IS DISTINCT FROM NEW.company_id) THEN
                        RAISE EXCEPTION 'Cross-company branch assignment is prohibited for accounting group "%".', NEW.group_name;
                    END IF;
                END IF;

                IF NEW.parent_group_id IS NOT NULL THEN
                    IF NEW.group_id IS NOT NULL AND NEW.parent_group_id = NEW.group_id THEN
                        RAISE EXCEPTION 'Account group cannot be its own parent.';
                    END IF;

                    SELECT group_id, company_id, branch_id, nature, is_equity_classification, report_type, normal_balance, affects_gross_profit, is_active
                    INTO parent_row
                    FROM account_groups
                    WHERE group_id = NEW.parent_group_id;

                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'Parent accounting group % does not exist.', NEW.parent_group_id;
                    END IF;

                    IF COALESCE(parent_row.is_active, TRUE) = FALSE THEN
                        RAISE EXCEPTION 'Cannot link under inactive parent accounting group %.', NEW.parent_group_id;
                    END IF;

                    IF parent_row.company_id IS NOT NULL AND NEW.company_id IS DISTINCT FROM parent_row.company_id THEN
                        RAISE EXCEPTION 'Parent and child accounting groups must belong to the same company.';
                    END IF;

                    IF parent_row.branch_id IS NOT NULL AND parent_row.branch_id IS DISTINCT FROM NEW.branch_id THEN
                        RAISE EXCEPTION 'Cross-branch parent group linkage is prohibited for "%".', NEW.group_name;
                    END IF;

                    IF NEW.group_id IS NOT NULL THEN
                        WITH RECURSIVE ancestor_walk AS (
                            SELECT group_id, parent_group_id
                            FROM account_groups
                            WHERE group_id = NEW.parent_group_id
                            UNION ALL
                            SELECT ag.group_id, ag.parent_group_id
                            FROM account_groups ag
                            INNER JOIN ancestor_walk aw ON ag.group_id = aw.parent_group_id
                        )
                        SELECT EXISTS(SELECT 1 FROM ancestor_walk WHERE group_id = NEW.group_id) INTO has_cycle;

                        IF has_cycle THEN
                            RAISE EXCEPTION 'Circular accounting group hierarchy detected for group %.', NEW.group_id;
                        END IF;
                    END IF;

                    -- Enforce nature & classification inheritance for custom subgroups
                    IF COALESCE(NEW.is_system_group, FALSE) = FALSE THEN
                        NEW.nature := CASE WHEN parent_row.nature = 'EQUITY' THEN 'LIABILITY' ELSE parent_row.nature END;
                        NEW.is_equity_classification := COALESCE(parent_row.is_equity_classification, FALSE) OR parent_row.nature = 'EQUITY';
                        NEW.report_type := CASE WHEN NEW.nature IN ('INCOME', 'EXPENSE') THEN 'PROFIT_AND_LOSS' ELSE 'BALANCE_SHEET' END;
                        NEW.normal_balance := CASE WHEN NEW.nature IN ('ASSET', 'EXPENSE') THEN 'DR' ELSE 'CR' END;
                        NEW.affects_gross_profit := CASE WHEN NEW.nature IN ('INCOME', 'EXPENSE') THEN COALESCE(parent_row.affects_gross_profit, FALSE) ELSE FALSE END;
                    END IF;
                ELSE
                    IF NEW.nature = 'EQUITY' THEN
                        NEW.is_equity_classification := TRUE;
                    END IF;
                    NEW.report_type := CASE WHEN NEW.nature IN ('INCOME', 'EXPENSE') THEN 'PROFIT_AND_LOSS' ELSE 'BALANCE_SHEET' END;
                    NEW.normal_balance := CASE WHEN NEW.nature IN ('ASSET', 'EXPENSE') THEN 'DR' ELSE 'CR' END;
                    IF NEW.nature NOT IN ('INCOME', 'EXPENSE') THEN
                        NEW.affects_gross_profit := FALSE;
                    END IF;
                END IF;

                RETURN NEW;
            END;
            $body$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_validate_account_group_hierarchy ON account_groups;
            CREATE TRIGGER trg_validate_account_group_hierarchy
            BEFORE INSERT OR UPDATE OR DELETE ON account_groups
            FOR EACH ROW EXECUTE FUNCTION validate_account_group_hierarchy();
        `);

        // =========================================================================
        // 2. LEDGERS (Unified Chart of Accounts)
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS ledgers (
                ledger_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                group_id BIGINT REFERENCES account_groups(group_id) ON DELETE RESTRICT,
                ledger_name VARCHAR(200) NOT NULL,
                ledger_code VARCHAR(50) NOT NULL,
                currency_code VARCHAR(3) NOT NULL DEFAULT 'INR',
                opening_balance NUMERIC(16, 4) NOT NULL DEFAULT 0.0000,
                opening_balance_type VARCHAR(2) NOT NULL DEFAULT 'DR' CHECK (opening_balance_type IN ('DR', 'CR')),
                current_balance NUMERIC(16, 4) NOT NULL DEFAULT 0.0000,
                current_balance_type VARCHAR(2) NOT NULL DEFAULT 'DR' CHECK (current_balance_type IN ('DR', 'CR')),
                maintain_bill_by_bill BOOLEAN NOT NULL DEFAULT FALSE,
                default_credit_period_days INTEGER NOT NULL DEFAULT 0 CHECK (default_credit_period_days >= 0),
                credit_limit NUMERIC(16, 2) NOT NULL DEFAULT 0.00 CHECK (credit_limit >= 0.00),
                is_cost_centres_applicable BOOLEAN NOT NULL DEFAULT FALSE,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                is_reconciliation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
                tax_type VARCHAR(20) CHECK (tax_type IN ('CGST', 'SGST', 'IGST', 'CESS', 'TDS', 'TCS', 'GST', 'NONE')),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_company_ledger_code UNIQUE (company_id, ledger_code),
                CONSTRAINT uq_company_ledger_name UNIQUE (company_id, ledger_name)
            );
            ALTER TABLE ledgers ALTER COLUMN group_id DROP NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_ledgers_group ON ledgers(group_id);
            CREATE INDEX IF NOT EXISTS idx_ledgers_company_active ON ledgers(company_id, is_active);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS opening_balance_date DATE DEFAULT CURRENT_DATE;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS notes TEXT;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS is_system_defined BOOLEAN DEFAULT FALSE;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS alias VARCHAR(150);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS system_role VARCHAR(30);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS is_reserved_system_account BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS mailing_details JSONB;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS banking_details JSONB;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS tax_details JSONB;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE;
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES employees(employee_id);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS updated_by BIGINT REFERENCES employees(employee_id);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS tally_guid VARCHAR(120);

            ALTER TABLE ledgers DROP CONSTRAINT IF EXISTS uq_company_ledger_code;
            ALTER TABLE ledgers DROP CONSTRAINT IF EXISTS uq_company_ledger_name;
            DROP INDEX IF EXISTS uq_ledgers_company_reserved_pnl;
            DROP INDEX IF EXISTS uq_ledgers_company_system_cash;
            DROP INDEX IF EXISTS uq_ledgers_company_tally_guid;

            ALTER TABLE ledgers DROP CONSTRAINT IF EXISTS ck_ledgers_ordinary_requires_group;
            ALTER TABLE ledgers ADD CONSTRAINT ck_ledgers_ordinary_requires_group CHECK (
                COALESCE(is_reserved_system_account, FALSE) = TRUE OR group_id IS NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_ledgers_company_branch ON ledgers(company_id, branch_id, is_active);
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledgers_company_branch_code
                ON ledgers(company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_code);
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledgers_company_branch_name
                ON ledgers(company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_name);
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledgers_company_branch_lower_name
                ON ledgers(company_id, (COALESCE(branch_id, 0::BIGINT)), LOWER(TRIM(ledger_name)));
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledgers_company_branch_reserved_pnl
                ON ledgers(company_id, (COALESCE(branch_id, 0::BIGINT))) WHERE system_role = 'PROFIT_AND_LOSS';
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledgers_company_branch_system_cash
                ON ledgers(company_id, (COALESCE(branch_id, 0::BIGINT))) WHERE system_role = 'CASH';
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledgers_company_branch_tally_guid
                ON ledgers(company_id, (COALESCE(branch_id, 0::BIGINT)), tally_guid) WHERE tally_guid IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_ledgers_system_role
                ON ledgers(company_id, system_role) WHERE system_role IS NOT NULL;

            CREATE OR REPLACE FUNCTION validate_ledger_group_constraints()
            RETURNS TRIGGER AS $body$
            DECLARE
                grp_company_id BIGINT;
                grp_branch_id BIGINT;
                grp_active BOOLEAN;
                br_company_id BIGINT;
            BEGIN
                IF NEW.branch_id IS NOT NULL THEN
                    SELECT company_id INTO br_company_id FROM branches WHERE branch_id = NEW.branch_id;
                    IF NOT FOUND OR (NEW.company_id IS NOT NULL AND br_company_id IS DISTINCT FROM NEW.company_id) THEN
                        RAISE EXCEPTION 'Cross-company branch assignment is prohibited for ledger "%".', NEW.ledger_name;
                    END IF;
                END IF;

                IF COALESCE(NEW.is_reserved_system_account, FALSE) = TRUE THEN
                    IF NEW.system_role = 'PROFIT_AND_LOSS' AND NEW.group_id IS NOT NULL THEN
                        RAISE EXCEPTION 'Reserved system ledger Profit & Loss A/c must remain directly under Primary (group_id must be NULL).';
                    END IF;
                ELSE
                    IF NEW.group_id IS NULL THEN
                        RAISE EXCEPTION 'Ordinary ledger "%" must belong to an accounting group.', NEW.ledger_name;
                    END IF;
                    SELECT company_id, branch_id, COALESCE(is_active, TRUE)
                    INTO grp_company_id, grp_branch_id, grp_active
                    FROM account_groups
                    WHERE group_id = NEW.group_id;

                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'Accounting group % does not exist.', NEW.group_id;
                    END IF;
                    IF grp_company_id IS NOT NULL AND NEW.company_id IS NOT NULL AND grp_company_id <> NEW.company_id THEN
                        RAISE EXCEPTION 'Cross-company group assignment is prohibited for ledger "%".', NEW.ledger_name;
                    END IF;
                    IF grp_branch_id IS NOT NULL AND grp_branch_id IS DISTINCT FROM NEW.branch_id THEN
                        RAISE EXCEPTION 'Cross-branch group assignment is prohibited for ledger "%".', NEW.ledger_name;
                    END IF;
                    IF TG_OP = 'INSERT' AND NOT grp_active THEN
                        RAISE EXCEPTION 'Cannot create ledger "%" under inactive accounting group %.', NEW.ledger_name, NEW.group_id;
                    END IF;
                END IF;

                IF TG_OP = 'UPDATE' AND COALESCE(OLD.is_reserved_system_account, FALSE) = TRUE THEN
                    IF COALESCE(NEW.is_reserved_system_account, FALSE) = FALSE OR NEW.system_role IS DISTINCT FROM OLD.system_role THEN
                        RAISE EXCEPTION 'Reserved system account status of "%" cannot be removed.', OLD.ledger_name;
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $body$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_validate_ledger_group_constraints ON ledgers;
            CREATE TRIGGER trg_validate_ledger_group_constraints
            BEFORE INSERT OR UPDATE ON ledgers
            FOR EACH ROW EXECUTE FUNCTION validate_ledger_group_constraints();
        `);

        // =========================================================================
        // 3. CUSTOMER PROFILES (Commercial Entity linked 1:1 to Ledger)
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS customer_profiles (
                customer_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                ledger_id BIGINT NOT NULL UNIQUE REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                customer_code VARCHAR(50) NOT NULL,
                trade_name VARCHAR(200) NOT NULL,
                legal_name VARCHAR(200) NOT NULL,
                gstin VARCHAR(30),
                gst_registration_type VARCHAR(30) NOT NULL DEFAULT 'UNREGISTERED' CHECK (gst_registration_type IN ('REGULAR', 'COMPOSITION', 'UNREGISTERED', 'CONSUMER', 'OVERSEAS', 'SEZ')),
                pan VARCHAR(30),
                primary_contact_name VARCHAR(100),
                email VARCHAR(150),
                phone VARCHAR(25),
                billing_address_line1 TEXT NOT NULL,
                billing_address_line2 TEXT,
                billing_city VARCHAR(100) NOT NULL,
                billing_state_code VARCHAR(50) NOT NULL,
                billing_postal_code VARCHAR(30) NOT NULL,
                billing_country VARCHAR(50) NOT NULL DEFAULT 'India',
                shipping_address_line1 TEXT NOT NULL,
                shipping_address_line2 TEXT,
                shipping_city VARCHAR(100) NOT NULL,
                shipping_state_code VARCHAR(50) NOT NULL,
                shipping_postal_code VARCHAR(30) NOT NULL,
                shipping_country VARCHAR(50) NOT NULL DEFAULT 'India',
                is_composition BOOLEAN NOT NULL DEFAULT FALSE,
                is_tds_applicable BOOLEAN NOT NULL DEFAULT FALSE,
                is_tcs_applicable BOOLEAN NOT NULL DEFAULT FALSE,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_company_customer_code UNIQUE (company_id, customer_code)
            );
            CREATE INDEX IF NOT EXISTS idx_customer_profiles_gstin ON customer_profiles(gstin);
            CREATE INDEX IF NOT EXISTS idx_customer_profiles_state ON customer_profiles(billing_state_code);
        `);

        // =========================================================================
        // 4. VENDOR PROFILES (Commercial Entity linked 1:1 to Ledger)
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS vendor_profiles (
                vendor_profile_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                ledger_id BIGINT NOT NULL UNIQUE REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                existing_vendor_id BIGINT REFERENCES vendors(vendor_id) ON DELETE SET NULL,
                vendor_code VARCHAR(50) NOT NULL,
                vendor_trade_name VARCHAR(200) NOT NULL,
                vendor_legal_name VARCHAR(200) NOT NULL,
                gstin VARCHAR(30),
                gst_registration_type VARCHAR(30) NOT NULL DEFAULT 'UNREGISTERED' CHECK (gst_registration_type IN ('REGULAR', 'COMPOSITION', 'UNREGISTERED', 'OVERSEAS', 'SEZ')),
                pan VARCHAR(30),
                msme_registration_no VARCHAR(50),
                is_msme BOOLEAN NOT NULL DEFAULT FALSE,
                address_line1 TEXT NOT NULL,
                address_line2 TEXT,
                city VARCHAR(100) NOT NULL,
                state_code VARCHAR(50) NOT NULL,
                postal_code VARCHAR(30) NOT NULL,
                country VARCHAR(50) NOT NULL DEFAULT 'India',
                is_reverse_charge_applicable BOOLEAN NOT NULL DEFAULT FALSE,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_company_vendor_code UNIQUE (company_id, vendor_code)
            );
            CREATE INDEX IF NOT EXISTS idx_vendor_profiles_gstin ON vendor_profiles(gstin);
        `);

        // =========================================================================
        // 5. FINANCIAL YEARS & ACCOUNTING PERIODS
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS financial_years (
                financial_year_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                year_label VARCHAR(20) NOT NULL,
                start_date DATE NOT NULL,
                end_date DATE NOT NULL,
                books_beginning_from DATE,
                is_current BOOLEAN NOT NULL DEFAULT FALSE,
                is_closed BOOLEAN NOT NULL DEFAULT FALSE,
                closed_at TIMESTAMP WITH TIME ZONE,
                closed_by BIGINT REFERENCES employees(employee_id),
                CONSTRAINT ck_fy_dates CHECK (end_date > start_date),
                CONSTRAINT uq_company_fy_dates UNIQUE (company_id, start_date, end_date),
                CONSTRAINT uq_company_fy_label UNIQUE (company_id, year_label)
            );
            ALTER TABLE financial_years ADD COLUMN IF NOT EXISTS books_beginning_from DATE;
            ALTER TABLE financial_years ADD COLUMN IF NOT EXISTS is_current BOOLEAN NOT NULL DEFAULT FALSE;
            CREATE INDEX IF NOT EXISTS idx_fy_company_dates ON financial_years(company_id, start_date, end_date);

            CREATE TABLE IF NOT EXISTS accounting_periods (
                period_id BIGSERIAL PRIMARY KEY,
                financial_year_id BIGINT NOT NULL REFERENCES financial_years(financial_year_id) ON DELETE CASCADE,
                period_number SMALLINT NOT NULL CHECK (period_number BETWEEN 1 AND 12),
                start_date DATE NOT NULL,
                end_date DATE NOT NULL,
                is_locked BOOLEAN NOT NULL DEFAULT FALSE,
                locked_at TIMESTAMP WITH TIME ZONE,
                locked_by BIGINT REFERENCES employees(employee_id),
                CONSTRAINT ck_period_dates CHECK (end_date >= start_date),
                CONSTRAINT uq_fy_period_num UNIQUE (financial_year_id, period_number)
            );
        `);

        // =========================================================================
        // 6. VOUCHER TYPES & NUMBERING SEQUENCES
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS voucher_types (
                voucher_type_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                voucher_type_code VARCHAR(30) NOT NULL,
                voucher_type_name VARCHAR(100) NOT NULL,
                base_category VARCHAR(30) NOT NULL CHECK (base_category IN ('SALES', 'PURCHASE', 'RECEIPT', 'PAYMENT', 'CONTRA', 'JOURNAL', 'CREDIT_NOTE', 'DEBIT_NOTE')),
                affects_inventory BOOLEAN NOT NULL DEFAULT FALSE,
                is_system_defined BOOLEAN NOT NULL DEFAULT FALSE,
                numbering_method VARCHAR(20) NOT NULL DEFAULT 'AUTO' CHECK (numbering_method IN ('AUTO', 'MANUAL')),
                CONSTRAINT uq_company_voucher_code UNIQUE (company_id, voucher_type_code)
            );

            CREATE TABLE IF NOT EXISTS document_number_sequences (
                sequence_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE SET NULL,
                document_type VARCHAR(30) NOT NULL,
                prefix VARCHAR(20) NOT NULL DEFAULT '',
                suffix VARCHAR(20) NOT NULL DEFAULT '',
                current_sequence_number BIGINT NOT NULL DEFAULT 0,
                zero_pad_width SMALLINT NOT NULL DEFAULT 4,
                restart_frequency VARCHAR(10) NOT NULL DEFAULT 'YEARLY' CHECK (restart_frequency IN ('NEVER', 'YEARLY', 'MONTHLY')),
                CONSTRAINT uq_seq_scope UNIQUE (branch_id, financial_year_id, document_type, prefix)
            );
        `);

        // =========================================================================
        // 7. DOUBLE-ENTRY VOUCHERS & LINES
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS vouchers (
                voucher_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                voucher_type_id BIGINT NOT NULL REFERENCES voucher_types(voucher_type_id) ON DELETE RESTRICT,
                voucher_number VARCHAR(100) NOT NULL,
                voucher_date DATE NOT NULL,
                narration TEXT,
                reference_number VARCHAR(100),
                reference_date DATE,
                source_module VARCHAR(30) CHECK (source_module IN ('MANUAL', 'SALES_INVOICE', 'PURCHASE_INVOICE', 'RECEIPT', 'PAYMENT', 'CREDIT_NOTE', 'DEBIT_NOTE', 'INVENTORY_CLEARING', 'PAYROLL', 'FIXED_ASSETS', 'MANUFACTURING')),
                source_document_id BIGINT,
                is_posted BOOLEAN NOT NULL DEFAULT FALSE,
                is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
                reversed_by_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                posted_by BIGINT REFERENCES employees(employee_id),
                posted_at TIMESTAMP WITH TIME ZONE,
                CONSTRAINT uq_branch_voucher_number UNIQUE (branch_id, voucher_type_id, voucher_number)
            );
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS tally_guid VARCHAR(120);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS is_cancelled BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS cancelled_by BIGINT REFERENCES employees(employee_id);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS original_voucher_id BIGINT REFERENCES vouchers(voucher_id);
            DO $vch_src_ck$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vouchers_source_module_check') THEN
                    ALTER TABLE vouchers DROP CONSTRAINT vouchers_source_module_check;
                END IF;
                ALTER TABLE vouchers ADD CONSTRAINT vouchers_source_module_check
                CHECK (source_module IN (
                    'MANUAL', 'SALES_INVOICE', 'PURCHASE_INVOICE', 'RECEIPT', 'PAYMENT',
                    'CREDIT_NOTE', 'DEBIT_NOTE', 'INVENTORY_CLEARING', 'PAYROLL',
                    'FIXED_ASSETS', 'MANUFACTURING', 'YEAR_END_CLOSING'
                ));
            END $vch_src_ck$;
            DROP INDEX IF EXISTS uq_vouchers_company_idempotency;
            DROP INDEX IF EXISTS uq_vouchers_company_tally_guid;
            CREATE UNIQUE INDEX IF NOT EXISTS uq_vouchers_company_branch_idempotency
                ON vouchers(company_id, (COALESCE(branch_id, 0::BIGINT)), idempotency_key) WHERE idempotency_key IS NOT NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS uq_vouchers_company_branch_tally_guid
                ON vouchers(company_id, (COALESCE(branch_id, 0::BIGINT)), tally_guid) WHERE tally_guid IS NOT NULL;

            CREATE OR REPLACE FUNCTION validate_voucher_branch_constraints()
            RETURNS TRIGGER AS $body$
            DECLARE
                br_company_id BIGINT;
            BEGIN
                IF NEW.branch_id IS NOT NULL THEN
                    SELECT company_id INTO br_company_id FROM branches WHERE branch_id = NEW.branch_id;
                    IF NOT FOUND OR (NEW.company_id IS NOT NULL AND br_company_id IS DISTINCT FROM NEW.company_id) THEN
                        RAISE EXCEPTION 'Cross-company branch assignment is prohibited for voucher %.', NEW.voucher_number;
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $body$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_validate_voucher_branch_constraints ON vouchers;
            CREATE TRIGGER trg_validate_voucher_branch_constraints
            BEFORE INSERT OR UPDATE OF company_id, branch_id ON vouchers
            FOR EACH ROW EXECUTE FUNCTION validate_voucher_branch_constraints();
            DO $add_inv_guid$
            BEGIN
                IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'products') THEN
                    ALTER TABLE products ADD COLUMN IF NOT EXISTS tally_guid VARCHAR(120);
                END IF;
                IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'raw_materials') THEN
                    ALTER TABLE raw_materials ADD COLUMN IF NOT EXISTS tally_guid VARCHAR(120);
                END IF;
            END $add_inv_guid$;
            CREATE INDEX IF NOT EXISTS idx_vouchers_date ON vouchers(branch_id, voucher_date);
            CREATE INDEX IF NOT EXISTS idx_vouchers_company_posted_date
                ON vouchers(company_id, is_posted, voucher_date)
                WHERE COALESCE(is_cancelled, FALSE) = FALSE;
            CREATE INDEX IF NOT EXISTS idx_vouchers_company_branch_date
                ON vouchers(company_id, branch_id, voucher_date)
                WHERE is_posted = TRUE AND COALESCE(is_cancelled, FALSE) = FALSE;
            CREATE INDEX IF NOT EXISTS idx_vouchers_source ON vouchers(source_module, source_document_id);

            CREATE TABLE IF NOT EXISTS voucher_lines (
                line_id BIGSERIAL PRIMARY KEY,
                voucher_id BIGINT NOT NULL REFERENCES vouchers(voucher_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                debit_amount NUMERIC(16, 4) NOT NULL DEFAULT 0.0000 CHECK (debit_amount >= 0.0000),
                credit_amount NUMERIC(16, 4) NOT NULL DEFAULT 0.0000 CHECK (credit_amount >= 0.0000),
                narration TEXT,
                CONSTRAINT ck_debit_or_credit CHECK (
                    (debit_amount > 0 AND credit_amount = 0) OR
                    (credit_amount > 0 AND debit_amount = 0)
                ),
                CONSTRAINT uq_voucher_line_num UNIQUE (voucher_id, line_number)
            );
            CREATE INDEX IF NOT EXISTS idx_voucher_lines_ledger ON voucher_lines(ledger_id, voucher_id);

            CREATE OR REPLACE FUNCTION validate_posted_voucher_balance()
            RETURNS TRIGGER AS $body$
            DECLARE
                voucher_posted BOOLEAN;
                debit_total NUMERIC(20, 4);
                credit_total NUMERIC(20, 4);
            BEGIN
                SELECT is_posted INTO voucher_posted FROM vouchers WHERE voucher_id = COALESCE(NEW.voucher_id, OLD.voucher_id);
                IF COALESCE(voucher_posted, FALSE) THEN
                    SELECT COALESCE(SUM(debit_amount), 0), COALESCE(SUM(credit_amount), 0)
                    INTO debit_total, credit_total
                    FROM voucher_lines
                    WHERE voucher_id = COALESCE(NEW.voucher_id, OLD.voucher_id);

                    IF debit_total <= 0 OR debit_total <> credit_total THEN
                        RAISE EXCEPTION 'Posted voucher % is not balanced: debit %, credit %',
                            COALESCE(NEW.voucher_id, OLD.voucher_id), debit_total, credit_total;
                    END IF;
                END IF;
                RETURN NULL;
            END;
            $body$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_validate_posted_voucher_balance ON voucher_lines;
            CREATE CONSTRAINT TRIGGER trg_validate_posted_voucher_balance
            AFTER INSERT OR UPDATE OR DELETE ON voucher_lines
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW EXECUTE FUNCTION validate_posted_voucher_balance();

            CREATE OR REPLACE FUNCTION block_reserved_ledger_routine_posting()
            RETURNS TRIGGER AS $body$
            DECLARE
                v_is_reserved BOOLEAN;
                v_ledger_name VARCHAR(200);
                v_ledger_company BIGINT;
                v_ledger_branch BIGINT;
                v_voucher_company BIGINT;
                v_voucher_branch BIGINT;
                v_source_module VARCHAR(30);
            BEGIN
                SELECT COALESCE(l.is_reserved_system_account, FALSE), l.ledger_name, l.company_id, l.branch_id
                INTO v_is_reserved, v_ledger_name, v_ledger_company, v_ledger_branch
                FROM ledgers l
                WHERE l.ledger_id = NEW.ledger_id;

                SELECT company_id, branch_id, source_module
                INTO v_voucher_company, v_voucher_branch, v_source_module
                FROM vouchers
                WHERE voucher_id = NEW.voucher_id;

                IF v_ledger_company IS NOT NULL AND v_voucher_company IS NOT NULL AND v_ledger_company <> v_voucher_company THEN
                    RAISE EXCEPTION 'Cross-company ledger posting is prohibited on "%".', v_ledger_name;
                END IF;

                IF v_ledger_branch IS NOT NULL AND v_voucher_branch IS NOT NULL AND v_ledger_branch <> v_voucher_branch THEN
                    RAISE EXCEPTION 'Cross-branch ledger posting is prohibited: ledger "%" belongs to a different branch.', v_ledger_name;
                END IF;

                IF COALESCE(v_is_reserved, FALSE) = TRUE THEN
                    IF COALESCE(v_source_module, 'MANUAL') <> 'YEAR_END_CLOSING' THEN
                        RAISE EXCEPTION 'Routine voucher posting is prohibited on reserved system ledger "%".', v_ledger_name;
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $body$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_block_reserved_ledger_routine_posting ON voucher_lines;
            CREATE TRIGGER trg_block_reserved_ledger_routine_posting
            BEFORE INSERT OR UPDATE OF ledger_id ON voucher_lines
            FOR EACH ROW EXECUTE FUNCTION block_reserved_ledger_routine_posting();

            CREATE TABLE IF NOT EXISTS bill_allocations (
                allocation_id BIGSERIAL PRIMARY KEY,
                voucher_line_id BIGINT NOT NULL REFERENCES voucher_lines(line_id) ON DELETE CASCADE,
                ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                reference_type VARCHAR(20) NOT NULL CHECK (reference_type IN ('NEW_REF', 'AGST_REF', 'ADVANCE', 'ON_ACCOUNT')),
                bill_reference_no VARCHAR(100) NOT NULL,
                amount NUMERIC(16, 4) NOT NULL CHECK (amount > 0.0000),
                dr_cr VARCHAR(2) NOT NULL CHECK (dr_cr IN ('DR', 'CR')),
                due_date DATE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_bill_alloc_ref ON bill_allocations(ledger_id, bill_reference_no);
            CREATE INDEX IF NOT EXISTS idx_bill_alloc_line ON bill_allocations(voucher_line_id);
        `);

        // =========================================================================
        // 8. COMMERCIAL SALES STREAM (Quotations, Orders, Deliveries, Invoices, Credit Notes)
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS quotations (
                quotation_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                customer_id BIGINT NOT NULL REFERENCES customer_profiles(customer_id) ON DELETE RESTRICT,
                quotation_number VARCHAR(100) NOT NULL,
                revision_number INTEGER NOT NULL DEFAULT 0,
                quotation_date DATE NOT NULL,
                valid_until DATE NOT NULL CHECK (valid_until >= quotation_date),
                currency_code VARCHAR(3) NOT NULL DEFAULT 'INR',
                exchange_rate NUMERIC(12, 6) NOT NULL DEFAULT 1.000000,
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_tax_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                round_off_amount NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
                net_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'CONVERTED')),
                terms_and_conditions TEXT,
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_quotation_revision UNIQUE (branch_id, quotation_number, revision_number)
            );

            CREATE TABLE IF NOT EXISTS quotation_items (
                quotation_item_id BIGSERIAL PRIMARY KEY,
                quotation_id BIGINT NOT NULL REFERENCES quotations(quotation_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                product_id BIGINT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
                hsn_sac_code VARCHAR(10) NOT NULL,
                quantity NUMERIC(14, 4) NOT NULL CHECK (quantity > 0.0000),
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                quoted_rate NUMERIC(16, 4) NOT NULL CHECK (quoted_rate >= 0.0000),
                discount_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                discount_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                taxable_amount NUMERIC(16, 2) NOT NULL,
                tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                sgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                igst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_amount NUMERIC(16, 2) NOT NULL,
                CONSTRAINT uq_quotation_item_line UNIQUE (quotation_id, line_number)
            );

            CREATE TABLE IF NOT EXISTS sales_orders (
                sales_order_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                customer_id BIGINT NOT NULL REFERENCES customer_profiles(customer_id) ON DELETE RESTRICT,
                quotation_id BIGINT REFERENCES quotations(quotation_id) ON DELETE SET NULL,
                order_number VARCHAR(100) NOT NULL,
                order_date DATE NOT NULL,
                delivery_due_date DATE CHECK (delivery_due_date >= order_date),
                customer_po_reference VARCHAR(100),
                currency_code VARCHAR(3) NOT NULL DEFAULT 'INR',
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_tax_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                round_off_amount NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
                net_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                status VARCHAR(30) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('DRAFT', 'PENDING', 'APPROVED', 'PARTIALLY_DELIVERED', 'DELIVERED', 'CLOSED', 'CANCELLED')),
                billing_status VARCHAR(30) NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED', 'PARTIALLY_BILLED', 'FULLY_BILLED')),
                terms_and_conditions TEXT,
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_sales_order_num UNIQUE (branch_id, order_number)
            );

            CREATE TABLE IF NOT EXISTS sales_order_items (
                sales_order_item_id BIGSERIAL PRIMARY KEY,
                sales_order_id BIGINT NOT NULL REFERENCES sales_orders(sales_order_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                product_id BIGINT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
                hsn_sac_code VARCHAR(10) NOT NULL,
                ordered_quantity NUMERIC(14, 4) NOT NULL CHECK (ordered_quantity > 0.0000),
                delivered_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                invoiced_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                cancelled_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                unit_rate NUMERIC(16, 4) NOT NULL CHECK (unit_rate >= 0.0000),
                discount_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                discount_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                taxable_amount NUMERIC(16, 2) NOT NULL,
                tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                sgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                igst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_amount NUMERIC(16, 2) NOT NULL,
                CONSTRAINT uq_so_item_line UNIQUE (sales_order_id, line_number)
            );

            CREATE TABLE IF NOT EXISTS delivery_notes (
                delivery_note_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                customer_id BIGINT NOT NULL REFERENCES customer_profiles(customer_id) ON DELETE RESTRICT,
                sales_order_id BIGINT REFERENCES sales_orders(sales_order_id) ON DELETE SET NULL,
                delivery_note_number VARCHAR(100) NOT NULL,
                delivery_date DATE NOT NULL,
                transporter_name VARCHAR(150),
                vehicle_number VARCHAR(50),
                lr_rr_number VARCHAR(100),
                eway_bill_number VARCHAR(50),
                status VARCHAR(30) NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('DRAFT', 'DISPATCHED', 'DELIVERED', 'CANCELLED')),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_delivery_note_num UNIQUE (branch_id, delivery_note_number)
            );

            CREATE TABLE IF NOT EXISTS delivery_note_items (
                delivery_note_item_id BIGSERIAL PRIMARY KEY,
                delivery_note_id BIGINT NOT NULL REFERENCES delivery_notes(delivery_note_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                sales_order_item_id BIGINT REFERENCES sales_order_items(sales_order_item_id) ON DELETE RESTRICT,
                product_id BIGINT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
                batch_number VARCHAR(100),
                dispatched_quantity NUMERIC(14, 4) NOT NULL CHECK (dispatched_quantity > 0.0000),
                invoiced_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                warehouse_location VARCHAR(100) DEFAULT 'Finished Goods Warehouse',
                CONSTRAINT uq_dn_item_line UNIQUE (delivery_note_id, line_number)
            );

            CREATE TABLE IF NOT EXISTS sales_invoices (
                sales_invoice_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                customer_id BIGINT NOT NULL REFERENCES customer_profiles(customer_id) ON DELETE RESTRICT,
                sales_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                invoice_number VARCHAR(100) NOT NULL,
                invoice_date DATE NOT NULL,
                due_date DATE NOT NULL CHECK (due_date >= invoice_date),
                sales_order_id BIGINT REFERENCES sales_orders(sales_order_id) ON DELETE SET NULL,
                quotation_id BIGINT REFERENCES quotations(quotation_id) ON DELETE SET NULL,
                delivery_note_id BIGINT REFERENCES delivery_notes(delivery_note_id) ON DELETE SET NULL,
                invoice_type VARCHAR(30) NOT NULL DEFAULT 'TAX_INVOICE' CHECK (invoice_type IN ('TAX_INVOICE', 'BILL_OF_SUPPLY', 'EXPORT_INVOICE', 'SEZ_INVOICE', 'PROFORMA')),
                place_of_supply_state_code VARCHAR(2) NOT NULL,
                is_reverse_charge BOOLEAN NOT NULL DEFAULT FALSE,
                currency_code VARCHAR(3) NOT NULL DEFAULT 'INR',
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_discount_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                freight_charges NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                other_charges NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                round_off_amount NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
                net_total_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                paid_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                outstanding_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                payment_status VARCHAR(30) NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'OVERDUE')),
                status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED', 'REVERSED')),
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_sales_invoice_num UNIQUE (branch_id, invoice_number)
            );
            ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS quotation_id BIGINT REFERENCES quotations(quotation_id) ON DELETE SET NULL;
            ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS narration TEXT;
            CREATE INDEX IF NOT EXISTS idx_sales_invoices_cust ON sales_invoices(customer_id);
            CREATE INDEX IF NOT EXISTS idx_sales_invoices_date ON sales_invoices(invoice_date);

            CREATE TABLE IF NOT EXISTS sales_invoice_items (
                sales_invoice_item_id BIGSERIAL PRIMARY KEY,
                sales_invoice_id BIGINT NOT NULL REFERENCES sales_invoices(sales_invoice_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                delivery_note_item_id BIGINT REFERENCES delivery_note_items(delivery_note_item_id) ON DELETE RESTRICT,
                product_id BIGINT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
                hsn_sac_code VARCHAR(10) NOT NULL,
                quantity NUMERIC(14, 4) NOT NULL CHECK (quantity > 0.0000),
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                unit_rate NUMERIC(16, 4) NOT NULL CHECK (unit_rate >= 0.0000),
                discount_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                discount_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                taxable_amount NUMERIC(16, 2) NOT NULL,
                tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                sgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                igst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_amount NUMERIC(16, 2) NOT NULL,
                CONSTRAINT uq_inv_item_line UNIQUE (sales_invoice_id, line_number)
            );

            -- Ensure service support for invoice, quotation, and sales order items
            ALTER TABLE sales_invoice_items ALTER COLUMN product_id DROP NOT NULL;
            ALTER TABLE sales_invoice_items ADD COLUMN IF NOT EXISTS item_type VARCHAR(20) DEFAULT 'PRODUCT';
            ALTER TABLE sales_invoice_items ADD COLUMN IF NOT EXISTS service_id BIGINT REFERENCES services(service_id) ON DELETE RESTRICT;
            ALTER TABLE sales_invoice_items ADD COLUMN IF NOT EXISTS item_name VARCHAR(255);
            ALTER TABLE sales_invoice_items ADD COLUMN IF NOT EXISTS item_code VARCHAR(100);

            ALTER TABLE quotation_items ALTER COLUMN product_id DROP NOT NULL;
            ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS item_type VARCHAR(20) DEFAULT 'PRODUCT';
            ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS service_id BIGINT REFERENCES services(service_id) ON DELETE RESTRICT;

            ALTER TABLE sales_order_items ALTER COLUMN product_id DROP NOT NULL;
            ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS item_type VARCHAR(20) DEFAULT 'PRODUCT';
            ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS service_id BIGINT REFERENCES services(service_id) ON DELETE RESTRICT;

            CREATE TABLE IF NOT EXISTS credit_notes (
                credit_note_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                customer_id BIGINT NOT NULL REFERENCES customer_profiles(customer_id) ON DELETE RESTRICT,
                original_sales_invoice_id BIGINT REFERENCES sales_invoices(sales_invoice_id) ON DELETE RESTRICT,
                credit_note_number VARCHAR(100) NOT NULL,
                credit_note_date DATE NOT NULL,
                reason_code VARCHAR(30) NOT NULL CHECK (reason_code IN ('SALES_RETURN', 'POST_SALE_DISCOUNT', 'DEFICIENT_SERVICE', 'CORRECTION', 'OTHER')),
                affects_physical_stock BOOLEAN NOT NULL DEFAULT FALSE,
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_tax_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                round_off_amount NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
                net_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_credit_note_num UNIQUE (branch_id, credit_note_number)
            );

            CREATE TABLE IF NOT EXISTS credit_note_items (
                credit_note_item_id BIGSERIAL PRIMARY KEY,
                credit_note_id BIGINT NOT NULL REFERENCES credit_notes(credit_note_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                product_id BIGINT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
                hsn_sac_code VARCHAR(10) NOT NULL,
                quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                unit_rate NUMERIC(16, 4) NOT NULL,
                taxable_amount NUMERIC(16, 2) NOT NULL,
                cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_amount NUMERIC(16, 2) NOT NULL,
                CONSTRAINT uq_cn_item_line UNIQUE (credit_note_id, line_number)
            );
        `);

        // =========================================================================
        // 9. COMMERCIAL PURCHASE STREAM (Purchase Orders, Invoices, Debit Notes)
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS purchase_orders (
                purchase_order_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                vendor_id BIGINT NOT NULL REFERENCES vendor_profiles(vendor_profile_id) ON DELETE RESTRICT,
                po_number VARCHAR(100) NOT NULL,
                po_date DATE NOT NULL,
                expected_delivery_date DATE CHECK (expected_delivery_date >= po_date),
                currency_code VARCHAR(3) NOT NULL DEFAULT 'INR',
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_tax_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                net_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                status VARCHAR(30) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('DRAFT', 'PENDING', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED')),
                billing_status VARCHAR(30) NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED', 'PARTIALLY_BILLED', 'FULLY_BILLED')),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_po_num UNIQUE (branch_id, po_number)
            );

            CREATE TABLE IF NOT EXISTS purchase_order_items (
                purchase_order_item_id BIGSERIAL PRIMARY KEY,
                purchase_order_id BIGINT NOT NULL REFERENCES purchase_orders(purchase_order_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                raw_material_id BIGINT REFERENCES raw_materials(material_id) ON DELETE RESTRICT,
                product_id BIGINT REFERENCES products(product_id) ON DELETE RESTRICT,
                hsn_sac_code VARCHAR(10) NOT NULL,
                ordered_quantity NUMERIC(14, 4) NOT NULL CHECK (ordered_quantity > 0.0000),
                received_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                billed_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                cancelled_quantity NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                unit_rate NUMERIC(16, 4) NOT NULL CHECK (unit_rate >= 0.0000),
                taxable_amount NUMERIC(16, 2) NOT NULL,
                tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_amount NUMERIC(16, 2) NOT NULL,
                CONSTRAINT uq_po_item_line UNIQUE (purchase_order_id, line_number)
            );

            CREATE TABLE IF NOT EXISTS purchase_invoices (
                purchase_invoice_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                vendor_id BIGINT NOT NULL REFERENCES vendor_profiles(vendor_profile_id) ON DELETE RESTRICT,
                purchase_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                purchase_order_id BIGINT REFERENCES purchase_orders(purchase_order_id) ON DELETE SET NULL,
                grn_id BIGINT REFERENCES grns(id) ON DELETE SET NULL,
                internal_entry_number VARCHAR(100) NOT NULL,
                supplier_invoice_number VARCHAR(100) NOT NULL,
                supplier_invoice_date DATE NOT NULL,
                posting_date DATE NOT NULL,
                due_date DATE NOT NULL CHECK (due_date >= supplier_invoice_date),
                place_of_supply_state_code VARCHAR(2) NOT NULL,
                is_reverse_charge BOOLEAN NOT NULL DEFAULT FALSE,
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                other_charges NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                round_off_amount NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
                net_total_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                paid_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                outstanding_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                payment_status VARCHAR(30) NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'OVERDUE')),
                status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_vendor_invoice_num UNIQUE (branch_id, vendor_id, supplier_invoice_number)
            );
            ALTER TABLE purchase_invoices ADD COLUMN IF NOT EXISTS grn_id BIGINT REFERENCES grns(id) ON DELETE SET NULL;
            ALTER TABLE purchase_invoices ADD COLUMN IF NOT EXISTS narration TEXT;
            CREATE TABLE IF NOT EXISTS purchase_invoice_items (
                purchase_invoice_item_id BIGSERIAL PRIMARY KEY,
                purchase_invoice_id BIGINT NOT NULL REFERENCES purchase_invoices(purchase_invoice_id) ON DELETE CASCADE,
                line_number INTEGER NOT NULL,
                grn_id BIGINT REFERENCES grns(id) ON DELETE RESTRICT,
                raw_material_id BIGINT REFERENCES raw_materials(material_id) ON DELETE RESTRICT,
                product_id BIGINT REFERENCES products(product_id) ON DELETE RESTRICT,
                hsn_sac_code VARCHAR(10) NOT NULL,
                billed_quantity NUMERIC(14, 4) NOT NULL CHECK (billed_quantity > 0.0000),
                unit_of_measure VARCHAR(30) NOT NULL DEFAULT 'PCS',
                unit_rate NUMERIC(16, 4) NOT NULL CHECK (unit_rate >= 0.0000),
                taxable_amount NUMERIC(16, 2) NOT NULL,
                tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
                cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_amount NUMERIC(16, 2) NOT NULL,
                CONSTRAINT uq_pi_item_line UNIQUE (purchase_invoice_id, line_number)
            );

            CREATE TABLE IF NOT EXISTS debit_notes (
                debit_note_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                vendor_id BIGINT NOT NULL REFERENCES vendor_profiles(vendor_profile_id) ON DELETE RESTRICT,
                original_purchase_invoice_id BIGINT REFERENCES purchase_invoices(purchase_invoice_id) ON DELETE RESTRICT,
                debit_note_number VARCHAR(100) NOT NULL,
                debit_note_date DATE NOT NULL,
                reason_code VARCHAR(30) NOT NULL CHECK (reason_code IN ('PURCHASE_RETURN', 'RATE_DIFFERENCE', 'SHORTAGE', 'DEFECTIVE_GOODS', 'OTHER')),
                affects_physical_stock BOOLEAN NOT NULL DEFAULT FALSE,
                total_taxable_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                total_tax_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                net_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_debit_note_num UNIQUE (branch_id, debit_note_number)
            );
        `);

        // =========================================================================
        // 10. SETTLEMENT & BANKING RECONCILIATION
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS settlement_vouchers (
                settlement_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE RESTRICT,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                settlement_type VARCHAR(10) NOT NULL CHECK (settlement_type IN ('RECEIPT', 'PAYMENT')),
                voucher_number VARCHAR(100) NOT NULL,
                settlement_date DATE NOT NULL,
                party_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                payment_mode_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                amount NUMERIC(16, 2) NOT NULL CHECK (amount > 0.00),
                unallocated_amount NUMERIC(16, 2) NOT NULL DEFAULT 0.00 CHECK (unallocated_amount >= 0.00),
                payment_instrument_type VARCHAR(20) NOT NULL CHECK (payment_instrument_type IN ('CASH', 'CHEQUE', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'CARD')),
                instrument_reference_number VARCHAR(100),
                instrument_date DATE,
                accounting_voucher_id BIGINT UNIQUE REFERENCES vouchers(voucher_id),
                status VARCHAR(20) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_branch_settlement_num UNIQUE (branch_id, settlement_type, voucher_number)
            );

            CREATE TABLE IF NOT EXISTS bank_accounts (
                bank_account_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                ledger_id BIGINT NOT NULL UNIQUE REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                bank_name VARCHAR(150) NOT NULL,
                account_number VARCHAR(50) NOT NULL,
                ifsc_code VARCHAR(11) NOT NULL,
                branch_name VARCHAR(100),
                account_holder_name VARCHAR(150),
                account_type VARCHAR(20) NOT NULL CHECK (account_type IN ('CURRENT', 'SAVINGS', 'OVERDRAFT', 'CASH_CREDIT')),
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                CONSTRAINT uq_company_account_number UNIQUE (company_id, account_number)
            );
            ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS account_holder_name VARCHAR(150);

            CREATE TABLE IF NOT EXISTS bank_reconciliation_records (
                reconciliation_id BIGSERIAL PRIMARY KEY,
                voucher_line_id BIGINT NOT NULL UNIQUE REFERENCES voucher_lines(line_id) ON DELETE CASCADE,
                bank_account_id BIGINT NOT NULL REFERENCES bank_accounts(bank_account_id) ON DELETE RESTRICT,
                clearing_date DATE,
                instrument_number VARCHAR(50),
                reconciliation_status VARCHAR(20) NOT NULL DEFAULT 'UNCLEARED' CHECK (reconciliation_status IN ('UNCLEARED', 'CLEARED', 'BOUNCED', 'CANCELLED')),
                bank_statement_reference VARCHAR(100),
                reconciled_by BIGINT REFERENCES employees(employee_id),
                reconciled_at TIMESTAMP WITH TIME ZONE
            );
        `);

        // =========================================================================
        // 11. COST CENTRES & BUDGETS
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS cost_categories (
                cost_category_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                category_name VARCHAR(100) NOT NULL,
                allocate_revenue BOOLEAN NOT NULL DEFAULT TRUE,
                allocate_non_revenue BOOLEAN NOT NULL DEFAULT FALSE,
                CONSTRAINT uq_company_cost_cat UNIQUE (company_id, category_name)
            );

            CREATE TABLE IF NOT EXISTS cost_centres (
                cost_centre_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                cost_category_id BIGINT NOT NULL REFERENCES cost_categories(cost_category_id) ON DELETE RESTRICT,
                parent_cost_centre_id BIGINT REFERENCES cost_centres(cost_centre_id) ON DELETE RESTRICT,
                cost_centre_name VARCHAR(100) NOT NULL,
                cost_centre_code VARCHAR(50) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                CONSTRAINT uq_company_cc_code UNIQUE (company_id, cost_centre_code)
            );

            CREATE TABLE IF NOT EXISTS voucher_line_cost_allocations (
                allocation_id BIGSERIAL PRIMARY KEY,
                voucher_line_id BIGINT NOT NULL REFERENCES voucher_lines(line_id) ON DELETE CASCADE,
                cost_centre_id BIGINT NOT NULL REFERENCES cost_centres(cost_centre_id) ON DELETE RESTRICT,
                allocated_amount NUMERIC(16, 4) NOT NULL CHECK (allocated_amount > 0.0000),
                CONSTRAINT uq_voucher_line_cc UNIQUE (voucher_line_id, cost_centre_id)
            );
            CREATE INDEX IF NOT EXISTS idx_vl_cc_alloc_cost_centre
                ON voucher_line_cost_allocations(cost_centre_id, voucher_line_id);

            CREATE TABLE IF NOT EXISTS budgets (
                budget_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                financial_year_id BIGINT NOT NULL REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                budget_name VARCHAR(100) NOT NULL,
                ledger_id BIGINT REFERENCES ledgers(ledger_id) ON DELETE CASCADE,
                group_id BIGINT REFERENCES account_groups(group_id) ON DELETE CASCADE,
                cost_centre_id BIGINT REFERENCES cost_centres(cost_centre_id) ON DELETE CASCADE,
                allocated_amount NUMERIC(16, 2) NOT NULL CHECK (allocated_amount >= 0.00),
                CONSTRAINT uq_budget_def UNIQUE (financial_year_id, budget_name, ledger_id, group_id, cost_centre_id)
            );
        `);

        // =========================================================================
        // 12. FIXED ASSETS, AUDIT LOGS & WORKFLOW
        // =========================================================================
        await client.query(`
            CREATE TABLE IF NOT EXISTS fixed_asset_cards (
                asset_card_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                asset_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                accumulated_depr_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                depr_expense_ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE RESTRICT,
                asset_name VARCHAR(150) NOT NULL,
                asset_tag_number VARCHAR(100) NOT NULL,
                capitalization_date DATE NOT NULL,
                original_cost NUMERIC(16, 2) NOT NULL CHECK (original_cost > 0.00),
                salvage_value NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
                depreciation_method VARCHAR(20) NOT NULL CHECK (depreciation_method IN ('STRAIGHT_LINE', 'WRITTEN_DOWN_VALUE')),
                depreciation_rate_percentage NUMERIC(5, 2) NOT NULL CHECK (depreciation_rate_percentage BETWEEN 0.00 AND 100.00),
                useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0),
                current_book_value NUMERIC(16, 2) NOT NULL,
                is_disposed BOOLEAN NOT NULL DEFAULT FALSE,
                disposal_date DATE,
                CONSTRAINT uq_company_asset_tag UNIQUE (company_id, asset_tag_number)
            );

            CREATE TABLE IF NOT EXISTS asset_depreciation_schedules (
                schedule_id BIGSERIAL PRIMARY KEY,
                asset_card_id BIGINT NOT NULL REFERENCES fixed_asset_cards(asset_card_id) ON DELETE CASCADE,
                financial_year_id BIGINT NOT NULL REFERENCES financial_years(financial_year_id) ON DELETE RESTRICT,
                schedule_date DATE NOT NULL,
                depreciation_amount NUMERIC(16, 2) NOT NULL CHECK (depreciation_amount >= 0.00),
                written_down_value NUMERIC(16, 2) NOT NULL,
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                is_posted BOOLEAN NOT NULL DEFAULT FALSE,
                CONSTRAINT uq_asset_schedule_date UNIQUE (asset_card_id, schedule_date)
            );

            CREATE TABLE IF NOT EXISTS workflow_approvals (
                approval_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                document_type VARCHAR(30) NOT NULL,
                document_id BIGINT NOT NULL,
                approval_level SMALLINT NOT NULL DEFAULT 1,
                assigned_user_id BIGINT NOT NULL REFERENCES employees(employee_id),
                status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
                rejection_reason TEXT,
                action_taken_at TIMESTAMP WITH TIME ZONE,
                CONSTRAINT uq_doc_approval_step UNIQUE (document_type, document_id, approval_level)
            );

            CREATE TABLE IF NOT EXISTS accounting_audit_logs (
                audit_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                entity_name VARCHAR(100) NOT NULL,
                entity_id BIGINT NOT NULL,
                action_type VARCHAR(20) NOT NULL CHECK (action_type IN ('INSERT', 'POST', 'CANCEL', 'REVERSE', 'LOCK', 'UNLOCK', 'UPDATE', 'ALTER', 'DELETE', 'MIGRATE')),
                pre_state JSONB,
                post_state JSONB,
                performed_by BIGINT REFERENCES employees(employee_id),
                client_ip_address VARCHAR(45),
                timestamp TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            DO $audit_ck$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_audit_logs_action_type_check') THEN
                    ALTER TABLE accounting_audit_logs DROP CONSTRAINT accounting_audit_logs_action_type_check;
                END IF;
                ALTER TABLE accounting_audit_logs
                ADD CONSTRAINT accounting_audit_logs_action_type_check
                CHECK (action_type IN ('INSERT', 'POST', 'CANCEL', 'REVERSE', 'LOCK', 'UNLOCK', 'UPDATE', 'ALTER', 'DELETE', 'MIGRATE'));
            END $audit_ck$;
            CREATE INDEX IF NOT EXISTS idx_audit_entity ON accounting_audit_logs(entity_name, entity_id);

            CREATE TABLE IF NOT EXISTS party_master (
                party_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE SET NULL,
                party_code VARCHAR(50) NOT NULL,
                party_name VARCHAR(200) NOT NULL,
                party_type VARCHAR(20) NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER', 'BOTH')),
                gstin VARCHAR(30),
                pan VARCHAR(30),
                email VARCHAR(150),
                phone VARCHAR(25),
                address_line1 TEXT,
                address_line2 TEXT,
                city VARCHAR(100),
                state_code VARCHAR(50),
                postal_code VARCHAR(30),
                country VARCHAR(50) NOT NULL DEFAULT 'India',
                payment_terms VARCHAR(100),
                credit_limit NUMERIC(16, 2) NOT NULL DEFAULT 0,
                credit_period_days INTEGER NOT NULL DEFAULT 0,
                opening_balance NUMERIC(16, 4) NOT NULL DEFAULT 0,
                opening_balance_type VARCHAR(2) NOT NULL DEFAULT 'DR' CHECK (opening_balance_type IN ('DR', 'CR')),
                customer_profile_id BIGINT,
                vendor_profile_id BIGINT,
                customer_ledger_id BIGINT,
                supplier_ledger_id BIGINT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_party_master_code UNIQUE (company_id, party_code)
            );
            CREATE INDEX IF NOT EXISTS idx_party_master_company_type ON party_master(company_id, party_type, is_active);

            CREATE TABLE IF NOT EXISTS tax_master (
                tax_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                tax_name VARCHAR(100) NOT NULL,
                tax_type VARCHAR(20) NOT NULL DEFAULT 'GST'
                    CHECK (tax_type IN ('GST', 'IGST', 'TDS', 'CESS', 'VAT', 'OTHER')),
                total_rate NUMERIC(7, 3) NOT NULL DEFAULT 0.000 CHECK (total_rate >= 0),
                cgst_rate NUMERIC(7, 3) NOT NULL DEFAULT 0.000 CHECK (cgst_rate >= 0),
                sgst_rate NUMERIC(7, 3) NOT NULL DEFAULT 0.000 CHECK (sgst_rate >= 0),
                igst_rate NUMERIC(7, 3) NOT NULL DEFAULT 0.000 CHECK (igst_rate >= 0),
                cess_rate NUMERIC(7, 3) NOT NULL DEFAULT 0.000 CHECK (cess_rate >= 0),
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_tax_master_name UNIQUE (company_id, tax_name)
            );
            CREATE INDEX IF NOT EXISTS idx_tax_master_company_active ON tax_master(company_id, is_active);

            CREATE TABLE IF NOT EXISTS compliance_settings (
                setting_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                financial_year VARCHAR(9) NOT NULL,
                tax_regime VARCHAR(20) NOT NULL DEFAULT 'NEW' CHECK (tax_regime IN ('OLD', 'NEW')),
                pf_enabled BOOLEAN NOT NULL DEFAULT FALSE,
                pf_employee_rate NUMERIC(6,4) NOT NULL DEFAULT 0.1200 CHECK (pf_employee_rate BETWEEN 0 AND 1),
                pf_employer_rate NUMERIC(6,4) NOT NULL DEFAULT 0.1200 CHECK (pf_employer_rate BETWEEN 0 AND 1),
                pf_wage_ceiling NUMERIC(16,2) NOT NULL DEFAULT 15000 CHECK (pf_wage_ceiling >= 0),
                professional_tax_enabled BOOLEAN NOT NULL DEFAULT FALSE,
                tds_enabled BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_compliance_settings_fy UNIQUE (company_id, financial_year)
            );

            CREATE TABLE IF NOT EXISTS employee_statutory_profiles (
                statutory_profile_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                employee_id BIGINT NOT NULL REFERENCES employees(employee_id) ON DELETE CASCADE,
                pan VARCHAR(10),
                uan VARCHAR(20),
                pf_number VARCHAR(30),
                pf_applicable BOOLEAN NOT NULL DEFAULT FALSE,
                tds_applicable BOOLEAN NOT NULL DEFAULT TRUE,
                tax_regime VARCHAR(20) CHECK (tax_regime IN ('OLD', 'NEW')),
                declaration_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (declaration_amount >= 0),
                effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
                CONSTRAINT uq_employee_statutory_profile UNIQUE (company_id, employee_id)
            );

            CREATE TABLE IF NOT EXISTS payroll_runs (
                payroll_run_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE RESTRICT,
                period_start DATE NOT NULL,
                period_end DATE NOT NULL,
                payment_date DATE NOT NULL,
                status VARCHAR(20) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
                gross_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (gross_amount >= 0),
                employee_pf_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (employee_pf_amount >= 0),
                employer_pf_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (employer_pf_amount >= 0),
                tds_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (tds_amount >= 0),
                net_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (net_amount >= 0),
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT ck_payroll_period CHECK (period_end >= period_start)
            );

            CREATE TABLE IF NOT EXISTS payroll_entries (
                payroll_entry_id BIGSERIAL PRIMARY KEY,
                payroll_run_id BIGINT NOT NULL REFERENCES payroll_runs(payroll_run_id) ON DELETE CASCADE,
                employee_id BIGINT NOT NULL REFERENCES employees(employee_id) ON DELETE RESTRICT,
                gross_amount NUMERIC(16,2) NOT NULL CHECK (gross_amount >= 0),
                employee_pf_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (employee_pf_amount >= 0),
                employer_pf_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (employer_pf_amount >= 0),
                tds_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (tds_amount >= 0),
                professional_tax_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (professional_tax_amount >= 0),
                net_amount NUMERIC(16,2) NOT NULL CHECK (net_amount >= 0),
                UNIQUE (payroll_run_id, employee_id)
            );

            CREATE TABLE IF NOT EXISTS compliance_challans (
                challan_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                challan_type VARCHAR(10) NOT NULL CHECK (challan_type IN ('TDS', 'PF', 'PT')),
                period_start DATE NOT NULL,
                period_end DATE NOT NULL,
                amount NUMERIC(16,2) NOT NULL CHECK (amount > 0),
                challan_number VARCHAR(100),
                payment_date DATE,
                status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'CANCELLED')),
                accounting_voucher_id BIGINT REFERENCES vouchers(voucher_id),
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS compliance_returns (
                return_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                return_type VARCHAR(20) NOT NULL CHECK (return_type IN ('TDS_24Q', 'TDS_26Q', 'PF_ECR', 'PT_RETURN', 'GST')),
                period_start DATE NOT NULL,
                period_end DATE NOT NULL,
                due_date DATE NOT NULL,
                acknowledgement_number VARCHAR(100),
                status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PREPARED', 'FILED', 'ACCEPTED', 'REJECTED')),
                filed_at TIMESTAMP WITH TIME ZONE,
                created_by BIGINT REFERENCES employees(employee_id),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS form16_records (
                form16_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                employee_id BIGINT NOT NULL REFERENCES employees(employee_id) ON DELETE RESTRICT,
                financial_year VARCHAR(9) NOT NULL,
                gross_salary NUMERIC(16,2) NOT NULL DEFAULT 0,
                taxable_income NUMERIC(16,2) NOT NULL DEFAULT 0,
                tds_deducted NUMERIC(16,2) NOT NULL DEFAULT 0,
                certificate_number VARCHAR(100),
                status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'GENERATED', 'ISSUED')),
                generated_at TIMESTAMP WITH TIME ZONE,
                UNIQUE (company_id, employee_id, financial_year)
            );

            CREATE TABLE IF NOT EXISTS tally_xml_imports (
                import_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE SET NULL,
                module_type VARCHAR(40) NOT NULL CHECK (module_type IN (
                    'AUTO_DETECT', 'MASTER_DATA', 'DAY_BOOK', 'TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS',
                    'UNIVERSAL_XML', 'COMBINED', 'OPENING_BALANCES', 'CLOSING_VALUATIONS', 'INVENTORY', 'CUSTOM_XML'
                )),
                file_name VARCHAR(255) NOT NULL DEFAULT 'tally-export.xml',
                period_month VARCHAR(20),
                from_date DATE,
                to_date DATE,
                target_tables JSONB NOT NULL DEFAULT '[]'::jsonb,
                summary_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
                snapshot_payload JSONB,
                status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'PARTIAL', 'FAILED')),
                imported_by BIGINT REFERENCES employees(employee_id) ON DELETE SET NULL,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            DO $txi_mod_ck$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tally_xml_imports_module_type_check') THEN
                    ALTER TABLE tally_xml_imports DROP CONSTRAINT tally_xml_imports_module_type_check;
                END IF;
                ALTER TABLE tally_xml_imports
                ADD CONSTRAINT tally_xml_imports_module_type_check
                CHECK (module_type IN (
                    'AUTO_DETECT', 'MASTER_DATA', 'DAY_BOOK', 'TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS',
                    'UNIVERSAL_XML', 'COMBINED', 'OPENING_BALANCES', 'CLOSING_VALUATIONS', 'INVENTORY', 'CUSTOM_XML'
                ));
            END $txi_mod_ck$;
            ALTER TABLE tally_xml_imports ADD COLUMN IF NOT EXISTS source_format VARCHAR(60);
            ALTER TABLE tally_xml_imports ADD COLUMN IF NOT EXISTS mapping_profile_id BIGINT;
            ALTER TABLE tally_xml_imports ADD COLUMN IF NOT EXISTS validation_summary JSONB;
            ALTER TABLE tally_xml_imports ADD COLUMN IF NOT EXISTS reconciliation_summary JSONB;
            ALTER TABLE tally_xml_imports ADD COLUMN IF NOT EXISTS file_hash VARCHAR(64);
            CREATE INDEX IF NOT EXISTS idx_tally_xml_imports_company ON tally_xml_imports(company_id, created_at DESC);

            -- =========================================================================
            -- 12B. UNIVERSAL XML ENGINE, DATED STOCK VALUATIONS & FY OPENING BALANCES
            -- =========================================================================
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS master_id VARCHAR(100);
            ALTER TABLE account_groups ADD COLUMN IF NOT EXISTS remote_id VARCHAR(160);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS master_id VARCHAR(100);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS remote_id VARCHAR(160);
            ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS starting_from DATE;
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS effective_date DATE;
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS master_id VARCHAR(100);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS alter_id VARCHAR(100);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS remote_id VARCHAR(160);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS source_format VARCHAR(60);
            ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS external_status VARCHAR(30);
            ALTER TABLE voucher_lines ADD COLUMN IF NOT EXISTS effective_date DATE;
            ALTER TABLE voucher_lines ADD COLUMN IF NOT EXISTS cost_centre_allocations JSONB;
            ALTER TABLE voucher_lines ADD COLUMN IF NOT EXISTS bank_allocations JSONB;
            ALTER TABLE voucher_lines ADD COLUMN IF NOT EXISTS tax_allocations JSONB;
            ALTER TABLE voucher_lines ADD COLUMN IF NOT EXISTS inventory_allocations JSONB;

            -- Scope voucher_number uniqueness per branch + financial_year + voucher_type (prevents cross-FY number collisions)
            ALTER TABLE vouchers DROP CONSTRAINT IF EXISTS uq_branch_voucher_number;
            DROP INDEX IF EXISTS uq_branch_voucher_number;
            CREATE UNIQUE INDEX IF NOT EXISTS uq_branch_fy_voucher_number
                ON vouchers(branch_id, (COALESCE(financial_year_id, 0::BIGINT)), voucher_type_id, voucher_number);

            CREATE TABLE IF NOT EXISTS ledger_closing_valuations (
                valuation_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE SET NULL,
                ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE CASCADE,
                valuation_type VARCHAR(40) NOT NULL DEFAULT 'CLOSING_STOCK'
                    CHECK (valuation_type IN ('CLOSING_STOCK', 'OPENING_STOCK', 'MANUAL_VALUATION', 'INVENTORY_VALUATION')),
                valuation_date DATE NOT NULL,
                amount NUMERIC(18, 4) NOT NULL,
                balance_type VARCHAR(2) NOT NULL DEFAULT 'DR' CHECK (balance_type IN ('DR', 'CR')),
                source_format VARCHAR(60),
                source_guid VARCHAR(160),
                import_id BIGINT,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_closing_val_scope
                ON ledger_closing_valuations(company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_id, valuation_type, valuation_date);
            CREATE INDEX IF NOT EXISTS idx_ledger_closing_val_lookup
                ON ledger_closing_valuations(company_id, ledger_id, valuation_date DESC) WHERE is_active = TRUE;

            CREATE TABLE IF NOT EXISTS ledger_opening_balances (
                opening_balance_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE,
                financial_year_id BIGINT NOT NULL REFERENCES financial_years(financial_year_id) ON DELETE CASCADE,
                ledger_id BIGINT NOT NULL REFERENCES ledgers(ledger_id) ON DELETE CASCADE,
                opening_balance NUMERIC(18, 4) NOT NULL DEFAULT 0.0000,
                opening_balance_type VARCHAR(2) NOT NULL DEFAULT 'DR' CHECK (opening_balance_type IN ('DR', 'CR')),
                effective_date DATE,
                source_type VARCHAR(30) NOT NULL DEFAULT 'MIGRATION'
                    CHECK (source_type IN ('MIGRATION', 'CARRY_FORWARD', 'MANUAL')),
                is_locked BOOLEAN NOT NULL DEFAULT FALSE,
                import_id BIGINT,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_opening_bal_fy
                ON ledger_opening_balances(company_id, (COALESCE(branch_id, 0::BIGINT)), financial_year_id, ledger_id);

            CREATE TABLE IF NOT EXISTS xml_mapping_profiles (
                profile_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                profile_name VARCHAR(150) NOT NULL,
                source_format VARCHAR(60) NOT NULL DEFAULT 'CUSTOM_XML',
                root_signature VARCHAR(255),
                field_mappings JSONB NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                created_by BIGINT REFERENCES employees(employee_id) ON DELETE SET NULL,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE UNIQUE INDEX IF NOT EXISTS uq_xml_mapping_profile_name
                ON xml_mapping_profiles(company_id, LOWER(TRIM(profile_name)));

            CREATE TABLE IF NOT EXISTS xml_external_identifiers (
                ext_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE,
                entity_type VARCHAR(40) NOT NULL,
                internal_id BIGINT NOT NULL,
                source_system VARCHAR(60) NOT NULL DEFAULT 'TALLY',
                external_guid VARCHAR(160),
                external_master_id VARCHAR(100),
                external_remote_id VARCHAR(160),
                composite_hash VARCHAR(128),
                last_import_id BIGINT,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_xml_ext_guid
                ON xml_external_identifiers(company_id, entity_type, external_guid) WHERE external_guid IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_xml_ext_remote
                ON xml_external_identifiers(company_id, entity_type, external_remote_id) WHERE external_remote_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_xml_ext_composite
                ON xml_external_identifiers(company_id, entity_type, composite_hash) WHERE composite_hash IS NOT NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS uq_xml_ext_entity_internal
                ON xml_external_identifiers(company_id, (COALESCE(branch_id, 0::BIGINT)), entity_type, internal_id, source_system);

            CREATE TABLE IF NOT EXISTS tally_xml_exports (
                export_id BIGSERIAL PRIMARY KEY,
                company_id BIGINT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE SET NULL,
                financial_year_id BIGINT REFERENCES financial_years(financial_year_id) ON DELETE SET NULL,
                financial_year_label VARCHAR(40),
                export_type VARCHAR(40) NOT NULL CHECK (export_type IN (
                    'MASTER_DATA', 'DAY_BOOK', 'COMBINED', 'AUTO_DETECT', 'UNIVERSAL_XML',
                    'TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS'
                )),
                download_target VARCHAR(30) NOT NULL DEFAULT 'SINGLE' CHECK (download_target IN (
                    'MASTER_XML', 'TRANSACTION_XML', 'COMBINED_XML', 'BOTH_BUNDLE', 'SINGLE'
                )),
                from_date DATE,
                to_date DATE,
                include_opening_balances BOOLEAN NOT NULL DEFAULT TRUE,
                include_closing_valuations BOOLEAN NOT NULL DEFAULT TRUE,
                master_count INTEGER NOT NULL DEFAULT 0,
                master_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
                voucher_count INTEGER NOT NULL DEFAULT 0,
                financial_totals JSONB NOT NULL DEFAULT '{}'::jsonb,
                validation_status VARCHAR(20) NOT NULL DEFAULT 'PASSED' CHECK (validation_status IN ('PASSED', 'PASSED_WITH_WARNINGS', 'FAILED')),
                validation_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
                snapshot_hash VARCHAR(64) NOT NULL,
                exported_by BIGINT REFERENCES employees(employee_id) ON DELETE SET NULL,
                exported_by_name VARCHAR(150),
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_tally_xml_exports_company
                ON tally_xml_exports(company_id, branch_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_tally_xml_exports_hash
                ON tally_xml_exports(company_id, snapshot_hash);
        `);

        // =========================================================================
        // 12B. AUTHENTICATION, RBAC, ACTIVE STATUS, SESSIONS & TENANT INTEGRITY
        // =========================================================================
        await client.query(`
            ALTER TABLE companies ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE companies ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

            ALTER TABLE branches ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE branches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
            CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_company_branch
                ON branches(company_id, branch_id);

            ALTER TABLE employees ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE employees ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
            ALTER TABLE employees ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
            CREATE INDEX IF NOT EXISTS idx_employees_company_branch
                ON employees(company_id, branch_id);

            CREATE TABLE IF NOT EXISTS user_sessions (
                session_id VARCHAR(80) PRIMARY KEY,
                user_type VARCHAR(20) NOT NULL CHECK (user_type IN ('SUPER_ADMIN', 'EMPLOYEE')),
                employee_id BIGINT REFERENCES employees(employee_id) ON DELETE CASCADE,
                email VARCHAR(255) NOT NULL,
                canonical_role VARCHAR(30) NOT NULL,
                company_id BIGINT REFERENCES companies(company_id) ON DELETE CASCADE,
                branch_id BIGINT REFERENCES branches(branch_id) ON DELETE CASCADE,
                is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
                revoked_at TIMESTAMP WITH TIME ZONE,
                revoked_reason VARCHAR(120),
                expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_user_sessions_emp_active
                ON user_sessions(employee_id, is_revoked) WHERE is_revoked = FALSE;
            CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
                ON user_sessions(expires_at);

            CREATE OR REPLACE FUNCTION validate_operational_branch_company()
            RETURNS TRIGGER AS $body$
            DECLARE
                v_branch_company BIGINT;
            BEGIN
                IF NEW.branch_id IS NOT NULL THEN
                    SELECT company_id INTO v_branch_company
                    FROM branches
                    WHERE branch_id = NEW.branch_id;

                    IF v_branch_company IS NULL OR NEW.company_id IS NULL OR v_branch_company <> NEW.company_id THEN
                        RAISE EXCEPTION 'Cross-company branch assignment is prohibited: branch % does not belong to company %.',
                            NEW.branch_id, NEW.company_id;
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $body$ LANGUAGE plpgsql;

            CREATE OR REPLACE FUNCTION validate_employee_role_integrity()
            RETURNS TRIGGER AS $body$
            BEGIN
                IF COALESCE(NEW.is_company_admin, FALSE) = TRUE AND COALESCE(NEW.is_baranch_admin, FALSE) = TRUE THEN
                    RAISE EXCEPTION 'An employee cannot hold both Company Admin and Branch Admin roles simultaneously.';
                END IF;
                IF COALESCE(NEW.is_baranch_admin, FALSE) = TRUE AND NEW.branch_id IS NULL THEN
                    RAISE EXCEPTION 'A Branch Admin must be assigned to a specific branch.';
                END IF;
                RETURN NEW;
            END;
            $body$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS trg_validate_employee_role_integrity ON employees;
            CREATE TRIGGER trg_validate_employee_role_integrity
                BEFORE INSERT OR UPDATE ON employees
                FOR EACH ROW EXECUTE FUNCTION validate_employee_role_integrity();
        `);

        const branchScopedTables = [
            'employees', 'roles', 'departments', 'vendors', 'raw_materials',
            'raw_material_inventory', 'assets', 'raw_material_stock_movements',
            'products', 'services', 'sales_invoices', 'purchase_invoices',
            'grns', 'production_orders', 'quotations', 'sales_orders',
            'credit_notes', 'debit_notes', 'delivery_notes', 'tally_xml_exports'
        ];
        for (const tbl of branchScopedTables) {
            await client.query(`
                DROP TRIGGER IF EXISTS trg_${tbl}_branch_company ON ${tbl};
                CREATE TRIGGER trg_${tbl}_branch_company
                    BEFORE INSERT OR UPDATE ON ${tbl}
                    FOR EACH ROW EXECUTE FUNCTION validate_operational_branch_company();
            `);
        }

        // =========================================================================
        // 13. SEEDING STANDARD CHART OF ACCOUNTS & SYSTEM VOUCHER TYPES
        // =========================================================================
        await seedStandardAccountingMasters(client);

        // One-time safe branch backfill for existing branch-created custom groups & ledgers
        await client.query(`
            UPDATE account_groups ag
            SET branch_id = e.branch_id
            FROM employees e
            WHERE ag.created_by = e.employee_id
              AND ag.branch_id IS NULL
              AND COALESCE(ag.is_system_group, FALSE) = FALSE
              AND e.branch_id IS NOT NULL
              AND e.company_id = ag.company_id
              AND NOT EXISTS (
                  SELECT 1 FROM account_groups dup
                  WHERE dup.company_id = ag.company_id
                    AND dup.branch_id = e.branch_id
                    AND dup.group_id <> ag.group_id
                    AND (UPPER(dup.group_code) = UPPER(ag.group_code) OR LOWER(TRIM(dup.group_name)) = LOWER(TRIM(ag.group_name)))
              );
        `);

        await client.query(`
            UPDATE ledgers l
            SET branch_id = e.branch_id
            FROM employees e
            WHERE l.created_by = e.employee_id
              AND l.branch_id IS NULL
              AND COALESCE(l.is_reserved_system_account, FALSE) = FALSE
              AND l.system_role IS NULL
              AND e.branch_id IS NOT NULL
              AND e.company_id = l.company_id
              AND NOT EXISTS (
                  SELECT 1 FROM ledgers dup
                  WHERE dup.company_id = l.company_id
                    AND dup.branch_id = e.branch_id
                    AND dup.ledger_id <> l.ledger_id
                    AND (
                        UPPER(dup.ledger_code) = UPPER(l.ledger_code)
                        OR LOWER(TRIM(dup.ledger_name)) = LOWER(TRIM(l.ledger_name))
                        OR (l.tally_guid IS NOT NULL AND dup.tally_guid = l.tally_guid)
                    )
              );
        `);

        await client.query('COMMIT');
        console.log('✅ Accounting, Billing & Commercial relational schema successfully verified & initialized.');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Failed to initialize accounting schema:', error);
        throw error;
    } finally {
        client.release();
    }
};

/**
 * Seeds standard system account groups & voucher types for each company
 */
export const seedStandardAccountingMasters = async (client, targetCompanyId = null) => {
    // 1. Fetch target company or all companies
    const companiesRes = targetCompanyId
        ? await client.query('SELECT company_id FROM companies WHERE company_id = $1', [targetCompanyId])
        : await client.query('SELECT company_id FROM companies');
    const companies = companiesRes.rows;

    for (const comp of companies) {
        const cId = comp.company_id;

        for (const tax of [
            { name: 'GST Exempt', total: 0, cgst: 0, sgst: 0, igst: 0 },
            { name: 'GST 5%', total: 5, cgst: 2.5, sgst: 2.5, igst: 5 },
            { name: 'GST 12%', total: 12, cgst: 6, sgst: 6, igst: 12 },
            { name: 'GST 18%', total: 18, cgst: 9, sgst: 9, igst: 18 },
            { name: 'GST 28%', total: 28, cgst: 14, sgst: 14, igst: 28 }
        ]) {
            await client.query(`
                INSERT INTO tax_master (
                    company_id, tax_name, tax_type, total_rate,
                    cgst_rate, sgst_rate, igst_rate, cess_rate, is_active
                ) VALUES ($1, $2, 'GST', $3, $4, $5, $6, 0, TRUE)
                ON CONFLICT (company_id, tax_name) DO NOTHING
            `, [cId, tax.name, tax.total, tax.cgst, tax.sgst, tax.igst]);
        }

        // Idempotently ensure all 28 predefined Tally accounting groups (15 Primary + 13 Subgroups) exist
        const tallyGroupInit = await ensurePredefinedTallyGroups(client, cId);
        const groupsByCode = tallyGroupInit.groups_by_code;

        // Seed essential default system ledgers ONLY when initializing a company with zero existing ledgers
        const existingLedgersRes = await client.query('SELECT COUNT(*)::INT AS cnt FROM ledgers WHERE company_id = $1', [cId]);
        if (existingLedgersRes.rows[0].cnt === 0) {
            const defaultLedgers = [
                { name: 'General Sales Account', code: 'LED-SALES-GEN', groupId: groupsByCode.SALES_ACCOUNTS, taxType: 'NONE', sys: true },
                { name: 'General Purchase Account', code: 'LED-PURCH-GEN', groupId: groupsByCode.PURCHASE_ACCOUNTS, taxType: 'NONE', sys: true },
                { name: 'Cash Account', code: 'LED-CASH-MAIN', groupId: groupsByCode.CASH_IN_HAND, taxType: 'NONE', sys: true },
                { name: 'Main Bank Account', code: 'LED-BANK-MAIN', groupId: groupsByCode.BANK_ACCOUNTS, taxType: 'NONE', sys: true },
                { name: 'General Expense Account', code: 'LED-EXP-GEN', groupId: groupsByCode.INDIRECT_EXPENSES, taxType: 'NONE', sys: true },
                { name: 'Output CGST', code: 'LED-TAX-OUT-CGST', groupId: groupsByCode.DUTIES_TAXES, taxType: 'CGST', sys: true },
                { name: 'Output SGST', code: 'LED-TAX-OUT-SGST', groupId: groupsByCode.DUTIES_TAXES, taxType: 'SGST', sys: true },
                { name: 'Output IGST', code: 'LED-TAX-OUT-IGST', groupId: groupsByCode.DUTIES_TAXES, taxType: 'IGST', sys: true },
                { name: 'Input CGST', code: 'LED-TAX-IN-CGST', groupId: groupsByCode.DUTIES_TAXES, taxType: 'CGST', sys: true },
                { name: 'Input SGST', code: 'LED-TAX-IN-SGST', groupId: groupsByCode.DUTIES_TAXES, taxType: 'SGST', sys: true },
                { name: 'Input IGST', code: 'LED-TAX-IN-IGST', groupId: groupsByCode.DUTIES_TAXES, taxType: 'IGST', sys: true },
                { name: 'Round Off Account', code: 'LED-ROUND-OFF', groupId: groupsByCode.INDIRECT_EXPENSES, taxType: 'NONE', sys: true }
            ];

            for (const dl of defaultLedgers) {
                if (dl.groupId) {
                    await client.query(`
                        INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, tax_type, is_active, is_system_defined)
                        VALUES ($1, $2, $3, $4, $5, TRUE, $6)
                        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_code) DO NOTHING
                    `, [cId, dl.groupId, dl.name, dl.code, dl.taxType, dl.sys]);
                }
            }
        }

        // Idempotently ensure predefined Cash and reserved Profit & Loss A/c system ledgers exist
        await ensurePredefinedSystemLedgers(client, cId, groupsByCode);

        // Check if standard voucher types exist
        const existingVouchersRes = await client.query('SELECT COUNT(*) FROM voucher_types WHERE company_id = $1', [cId]);
        if (parseInt(existingVouchersRes.rows[0].count, 10) === 0) {
            console.log(`🌱 Seeding standard Voucher Types for company ID: ${cId}`);
            const standardVouchers = [
                { code: 'VCH-SALES', name: 'Sales Invoice', category: 'SALES', inventory: true },
                { code: 'VCH-PURCHASE', name: 'Purchase Invoice', category: 'PURCHASE', inventory: true },
                { code: 'VCH-RECEIPT', name: 'Receipt Voucher', category: 'RECEIPT', inventory: false },
                { code: 'VCH-PAYMENT', name: 'Payment Voucher', category: 'PAYMENT', inventory: false },
                { code: 'VCH-CONTRA', name: 'Contra Voucher', category: 'CONTRA', inventory: false },
                { code: 'VCH-JOURNAL', name: 'Journal Voucher', category: 'JOURNAL', inventory: false },
                { code: 'VCH-CRNOTE', name: 'Credit Note', category: 'CREDIT_NOTE', inventory: true },
                { code: 'VCH-DRNOTE', name: 'Debit Note', category: 'DEBIT_NOTE', inventory: true }
            ];

            for (const sv of standardVouchers) {
                await client.query(`
                    INSERT INTO voucher_types (company_id, voucher_type_code, voucher_type_name, base_category, affects_inventory, is_system_defined)
                    VALUES ($1, $2, $3, $4, $5, TRUE)
                    ON CONFLICT (company_id, voucher_type_code) DO NOTHING
                `, [cId, sv.code, sv.name, sv.category, sv.inventory]);
            }
        }

        // Seed default current Financial Year if none exists, and ensure monthly accounting periods exist
        const fyRes = await client.query('SELECT COUNT(*) FROM financial_years WHERE company_id = $1', [cId]);
        if (parseInt(fyRes.rows[0].count, 10) === 0) {
            const currentYear = new Date().getFullYear();
            const startYear = new Date().getMonth() >= 3 ? currentYear : currentYear - 1;
            const endYear = startYear + 1;
            await client.query(`
                INSERT INTO financial_years (company_id, year_label, start_date, end_date, books_beginning_from, is_current)
                VALUES ($1, $2, $3, $4, $3, TRUE)
            `, [cId, `FY ${startYear}-${endYear}`, `${startYear}-04-01`, `${endYear}-03-31`]);
        }

        // Ensure at least one active/current FY exists per company and backfill 12 monthly periods
        await client.query(`
            UPDATE financial_years fy
            SET is_current = TRUE,
                books_beginning_from = COALESCE(fy.books_beginning_from, fy.start_date)
            WHERE fy.company_id = $1
              AND fy.financial_year_id = (
                  SELECT financial_year_id FROM financial_years
                  WHERE company_id = $1
                  ORDER BY (CURRENT_DATE BETWEEN start_date AND end_date) DESC, start_date DESC
                  LIMIT 1
              )
              AND NOT EXISTS (
                  SELECT 1 FROM financial_years WHERE company_id = $1 AND is_current = TRUE
              )
        `, [cId]);

        await client.query(`
            UPDATE financial_years
            SET books_beginning_from = start_date
            WHERE company_id = $1 AND books_beginning_from IS NULL
        `, [cId]);

        const companyFys = await client.query(
            `SELECT financial_year_id, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date FROM financial_years WHERE company_id = $1`,
            [cId]
        );
        for (const fyRow of companyFys.rows) {
            await client.query(`
                INSERT INTO accounting_periods (financial_year_id, period_number, start_date, end_date)
                SELECT $1, month_no,
                       GREATEST($2::date, ($2::date + ((month_no - 1) || ' months')::interval)::date),
                       LEAST($3::date, (($2::date + (month_no || ' months')::interval) - interval '1 day')::date)
                FROM generate_series(1, 12) AS month_no
                WHERE ($2::date + ((month_no - 1) || ' months')::interval)::date <= $3::date
                ON CONFLICT (financial_year_id, period_number) DO NOTHING
            `, [fyRow.financial_year_id, fyRow.start_date, fyRow.end_date]);
        }
    }
};

export default initAccountingSchema;
