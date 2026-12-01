-- 022_reagents.sql：统一二维码第二期——试剂档案（docs/lab-qr-codes.md 第 5 节）
-- 品种（货号可选）→ 组分、附件、实物（一盒 / 一瓶一条，各自一张码）

CREATE TABLE reagent_products (
  id          serial PRIMARY KEY,
  name        text NOT NULL CHECK (name <> ''),
  kind        text NOT NULL DEFAULT 'commercial' CHECK (kind IN ('commercial', 'homemade', 'other')),
  brand       text NOT NULL DEFAULT '',
  catalog_no  text NOT NULL DEFAULT '',
  spec        text NOT NULL DEFAULT '',
  storage     text NOT NULL DEFAULT '',
  remarks     text NOT NULL DEFAULT '',
  created_by  integer REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- 有货号时「品牌 + 货号」唯一；没货号的按「名称 + 品牌 + 规格」唯一（与常用耗材的查重规则一致）
CREATE UNIQUE INDEX reagent_products_catalog_uq ON reagent_products (lower(brand), lower(catalog_no)) WHERE catalog_no <> '';
CREATE UNIQUE INDEX reagent_products_name_uq ON reagent_products (lower(name), lower(brand), lower(spec)) WHERE catalog_no = '';

-- 组分：试剂盒拆开后的 TR053A / TR053B / 无规律编号，编号可搜索
CREATE TABLE reagent_components (
  id          serial PRIMARY KEY,
  product_id  integer NOT NULL REFERENCES reagent_products(id) ON DELETE CASCADE,
  code        text NOT NULL DEFAULT '',
  name        text NOT NULL DEFAULT '',
  storage     text NOT NULL DEFAULT '',
  sort        integer NOT NULL DEFAULT 0,
  CHECK (code <> '' OR name <> '')
);
CREATE INDEX reagent_components_product_idx ON reagent_components(product_id, sort);

-- 实物：一盒 / 一瓶，库存 = 未开封 + 在用的条数
CREATE TABLE reagent_items (
  id            serial PRIMARY KEY,
  product_id    integer NOT NULL REFERENCES reagent_products(id) ON DELETE RESTRICT,
  received_at   timestamptz NOT NULL DEFAULT now(),
  operator_id   integer REFERENCES users(id) ON DELETE SET NULL,
  expires_on    date,
  opened_on     date,
  container_id  integer REFERENCES freezer_containers(id) ON DELETE SET NULL,
  location      text NOT NULL DEFAULT '',
  material_id   integer REFERENCES material_items(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'unopened' CHECK (status IN ('unopened', 'in_use', 'used_up')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reagent_items_product_idx ON reagent_items(product_id, status);

-- 附件：挂在品种上；文件存数据盘（按内容摘要命名），删除只做标记
CREATE TABLE reagent_attachments (
  id           serial PRIMARY KEY,
  product_id   integer NOT NULL REFERENCES reagent_products(id) ON DELETE CASCADE,
  filename     text NOT NULL,
  mime         text NOT NULL,
  size         integer NOT NULL CHECK (size > 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by  integer REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX reagent_attachments_product_idx ON reagent_attachments(product_id) WHERE deleted_at IS NULL;

-- 码表：可绑定试剂实物；组分管码 = 某实物 + 某组分
ALTER TABLE qr_codes DROP CONSTRAINT qr_codes_target_kind_check;
ALTER TABLE qr_codes ADD CONSTRAINT qr_codes_target_kind_check CHECK (target_kind IN ('freezer_box', 'freezer_sample', 'cell_batch', 'reagent_item'));
ALTER TABLE qr_codes ADD COLUMN component_id integer REFERENCES reagent_components(id) ON DELETE SET NULL;
