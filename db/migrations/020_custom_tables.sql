-- 轻量化在线表格：支持个人私有与全员共享（只读/可编辑），列结构存在 JSONB，行级乐观锁防并发覆盖。

CREATE TABLE custom_tables (
  id           serial PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  owner_id     integer NOT NULL REFERENCES users(id),
  visibility   text NOT NULL DEFAULT 'private'
                 CHECK (visibility IN ('private', 'shared_read', 'shared_edit')),
  columns_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX custom_tables_owner_idx ON custom_tables(owner_id, updated_at DESC);
CREATE INDEX custom_tables_visibility_idx ON custom_tables(visibility, updated_at DESC);

CREATE TABLE custom_table_rows (
  id          bigserial PRIMARY KEY,
  table_id    integer NOT NULL REFERENCES custom_tables(id) ON DELETE CASCADE,
  row_order   integer NOT NULL DEFAULT 0,
  data_json   jsonb NOT NULL DEFAULT '{}'::jsonb,
  version     integer NOT NULL DEFAULT 1,
  created_by  integer REFERENCES users(id) ON DELETE SET NULL,
  updated_by  integer REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX custom_table_rows_table_order_idx ON custom_table_rows(table_id, row_order, id);
