-- What the API may do in the Employees database. Safe to run again.
\set app_role employees_application
BEGIN;
\ir login-role.sql
GRANT SELECT ON app.role, app.rolepermissionlink TO employees_application;
GRANT SELECT, INSERT ON app.employee, app.useraccount TO employees_application;
GRANT SELECT, INSERT, DELETE ON app.session TO employees_application;
-- Only what changing a role or disabling an account needs; names, logins and password hashes stay fixed.
GRANT UPDATE (roleid, updatedat) ON app.employee TO employees_application;
GRANT UPDATE (status, updatedat) ON app.useraccount TO employees_application;
-- Audit records can be added and read, never changed or removed.
GRANT SELECT, INSERT ON app.auditrecord TO employees_application;
COMMIT;
