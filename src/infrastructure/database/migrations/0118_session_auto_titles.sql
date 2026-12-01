ALTER TABLE sessions ADD COLUMN auto_title_state TEXT NOT NULL DEFAULT 'unavailable'
  CHECK (auto_title_state IN ('unavailable', 'available', 'claimed'));
