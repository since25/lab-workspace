-- 025_reagent_component_places.sql：试剂实物组分独立存放位置（解决跨温区拆盒位置覆盖）
CREATE TABLE IF NOT EXISTS reagent_item_components (
  item_id       integer NOT NULL REFERENCES reagent_items(id) ON DELETE CASCADE,
  component_id  integer NOT NULL REFERENCES reagent_components(id) ON DELETE CASCADE,
  container_id  integer REFERENCES freezer_containers(id) ON DELETE SET NULL,
  location      text NOT NULL DEFAULT '',
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, component_id)
);
CREATE INDEX IF NOT EXISTS reagent_item_components_container_idx
  ON reagent_item_components(container_id)
  WHERE container_id IS NOT NULL;
