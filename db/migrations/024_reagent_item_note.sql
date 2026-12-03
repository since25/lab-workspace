-- 024_reagent_item_note.sql：试剂实物增加单管分装规格/备注字段
ALTER TABLE reagent_items ADD COLUMN IF NOT EXISTS aliquot_note text NOT NULL DEFAULT '';
