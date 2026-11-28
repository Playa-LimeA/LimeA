ALTER TABLE automations ADD COLUMN preset_kind TEXT
  CHECK (preset_kind IS NULL OR preset_kind = 'morning-brief');
ALTER TABLE automations ADD COLUMN preset_config TEXT
  CHECK (preset_config IS NULL OR (json_valid(preset_config) AND length(CAST(preset_config AS BLOB)) <= 1024));
CREATE INDEX automations_preset ON automations(preset_kind, owner_character_id)
  WHERE preset_kind IS NOT NULL;
