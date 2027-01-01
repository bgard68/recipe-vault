-- The one table of the app. Run by the set-up user, never by the app, and safe to run again.
-- Afterwards run app-role.sql, which makes the role the app signs in with.
BEGIN;

CREATE SCHEMA IF NOT EXISTS recipevault;

CREATE TABLE IF NOT EXISTS recipevault.documents (
    -- The user's id, or the name of a partition of the app's own (a share link, the publications).
    partition  text COLLATE "C" NOT NULL,
    id         text COLLATE "C" NOT NULL,
    doc_type   text COLLATE "C" NOT NULL,
    -- The JSON exactly as RecipeJson writes it. Not jsonb: that refuses \u0000 and loses the order of names.
    body       text NOT NULL,
    -- A picture's bytes, which are then not in the body.
    data       bytea NULL,
    -- What a list is ordered by, newest first: a recipe's updatedAt as it stands in the body.
    sort_key   text COLLATE "C" NOT NULL DEFAULT '',
    -- A strong HTTP entity tag, quoted. A new one at every write.
    version    text COLLATE "C" NOT NULL,
    updated_at timestamptz NOT NULL,
    expires_at timestamptz NULL,
    CONSTRAINT documents_pkey PRIMARY KEY (partition, id)
);

-- A JPEG does not get smaller, so PostgreSQL need not try.
ALTER TABLE recipevault.documents ALTER COLUMN data SET STORAGE EXTERNAL;

CREATE INDEX IF NOT EXISTS documents_list ON recipevault.documents (partition, doc_type, sort_key DESC, id DESC);

CREATE INDEX IF NOT EXISTS documents_expires_at ON recipevault.documents (expires_at) WHERE expires_at IS NOT NULL;

COMMIT;
