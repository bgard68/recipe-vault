-- The role the app signs in with. Of the data it can read and change the rows of the one table. It can create,
-- change or drop no table, and nothing else in the database, with one exception (large objects, below). As
-- every role can, it can also change its own password and the defaults of its own settings.
--
-- Run by the set-up user after schema.sql, and safe to run again: that takes back every attribute, right on
-- the table and setting the role was given since, but keeps its password and whether it may sign in. It
-- cannot sign in until the set-up user gives it a password, which belongs in no file:
--     ALTER ROLE recipevault_app LOGIN PASSWORD '...';
BEGIN;

DO $$
DECLARE
    excess text;
    memberships text;
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'recipevault_app') THEN
        CREATE ROLE recipevault_app NOLOGIN NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;

    -- Names only what has to change, because some of these only a superuser may mention at all.
    SELECT string_agg(attribute.taken_back, ' ') INTO excess
    FROM pg_roles r
    CROSS JOIN LATERAL (VALUES
        (r.rolsuper, 'NOSUPERUSER'), (r.rolcreatedb, 'NOCREATEDB'), (r.rolcreaterole, 'NOCREATEROLE'),
        (r.rolinherit, 'NOINHERIT'), (r.rolreplication, 'NOREPLICATION'), (r.rolbypassrls, 'NOBYPASSRLS')
    ) AS attribute (has, taken_back)
    WHERE r.rolname = 'recipevault_app' AND attribute.has;
    IF excess IS NOT NULL THEN
        EXECUTE 'ALTER ROLE recipevault_app ' || excess;
    END IF;

    -- It could act as any role it is a member of. Somebody gave it that on purpose, so a person has to decide.
    SELECT string_agg(quote_ident(g.rolname), ', ') INTO memberships
    FROM pg_auth_members m
    JOIN pg_roles r ON r.oid = m.member
    JOIN pg_roles g ON g.oid = m.roleid
    WHERE r.rolname = 'recipevault_app';
    IF memberships IS NOT NULL THEN
        RAISE EXCEPTION 'recipevault_app is a member of %. Revoke that, then run this again. Nothing was changed.', memberships;
    END IF;

    ALTER ROLE recipevault_app RESET ALL;
    EXECUTE format('ALTER ROLE recipevault_app IN DATABASE %I RESET ALL', current_database());

    -- Everybody may make temporary tables in a new database, unless told otherwise.
    EXECUTE format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO recipevault_app', current_database());
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA recipevault FROM PUBLIC, recipevault_app;
REVOKE ALL ON recipevault.documents FROM PUBLIC, recipevault_app;
GRANT USAGE ON SCHEMA recipevault TO recipevault_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON recipevault.documents TO recipevault_app;

-- Everybody may store large objects, outside every table, unless told otherwise. Only the owner of these
-- functions can take that back, which is a superuser. For another set-up user, as on Neon, PostgreSQL gives
-- a warning here and goes on, and the role can still store large objects. It reaches no recipe with them.
REVOKE EXECUTE ON FUNCTION
    pg_catalog.lo_creat(integer), pg_catalog.lo_create(oid), pg_catalog.lo_from_bytea(oid, bytea) FROM PUBLIC;

-- A connection that is lost without a word must not keep its locks. Longer than the app waits itself.
ALTER ROLE recipevault_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE recipevault_app SET transaction_timeout = '60s';

COMMIT;
