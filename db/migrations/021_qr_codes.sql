-- 021_qr_codes.sql：统一二维码第一期（docs/lab-qr-codes.md）
-- 码表、细胞冻存「待补录」与活率、手机设备凭证、电脑扫码登录、扫盒子码「待放入」

-- 一张码 = 一个实物身份：可先印空白码再绑定；同一对象可有多张码
CREATE TABLE qr_codes (
  code         text PRIMARY KEY CHECK (code ~ '^[2-9A-HJKMNP-Z]{7}$'),
  status       text NOT NULL DEFAULT 'blank' CHECK (status IN ('blank', 'bound', 'void')),
  target_kind  text CHECK (target_kind IN ('freezer_box', 'freezer_sample', 'cell_batch')),
  target_id    integer,
  preset_name  text NOT NULL DEFAULT '',
  created_by   integer REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  bound_by     integer REFERENCES users(id) ON DELETE SET NULL,
  bound_at     timestamptz,
  voided_by    integer REFERENCES users(id) ON DELETE SET NULL,
  voided_at    timestamptz,
  CHECK ((status = 'blank') = (target_kind IS NULL)),
  CHECK ((target_kind IS NULL) = (target_id IS NULL))
);
CREATE INDEX qr_codes_target_idx ON qr_codes(target_kind, target_id);

-- 细胞冻存：先打印标签占位（待补录，位置可空），冻存时扫码补填；新增活率（%）
ALTER TABLE cell_inventory
  ADD COLUMN viability numeric(5,2) CHECK (viability >= 0 AND viability <= 100),
  ADD COLUMN entry_status text NOT NULL DEFAULT 'complete' CHECK (entry_status IN ('pending', 'complete')),
  ALTER COLUMN rack_no DROP NOT NULL,
  ALTER COLUMN layer_no DROP NOT NULL,
  ADD CONSTRAINT cell_inventory_complete_pos CHECK (entry_status = 'pending' OR (rack_no IS NOT NULL AND layer_no IS NOT NULL));

-- 手机设备凭证：扫码免重复登录，只能用于扫码与登记；一个账号可有多张
CREATE TABLE device_tokens (
  id             serial PRIMARY KEY,
  token_hash     text NOT NULL UNIQUE,
  user_id        integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_desc    text NOT NULL DEFAULT '',
  password_at    timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz
);
CREATE INDEX device_tokens_user_idx ON device_tokens(user_id);

-- 电脑扫码登录：code 印在电脑登录页二维码里，secret 只在电脑页面内存中，用于领取会话
CREATE TABLE login_qr_requests (
  code           text PRIMARY KEY,
  secret_hash    text NOT NULL,
  pc_desc        text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'rejected', 'used')),
  user_id        integer REFERENCES users(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL
);

-- 扫盒子码一键放入：记住每个人刚激活的物品（10 分钟内有效）
CREATE TABLE qr_pending_place (
  user_id     integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code        text NOT NULL REFERENCES qr_codes(code) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);
