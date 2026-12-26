-- Included by the module scripts. Creates or updates the login the API uses for one database.
\getenv app_password APPLICATION_ROLE_PASSWORD
SELECT format('CREATE ROLE %I', :'app_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')\gexec
ALTER ROLE :"app_role" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'app_password';
GRANT USAGE ON SCHEMA app TO :"app_role";
-- Start from nothing, so a privilege removed from the module script is also removed here.
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM :"app_role";
