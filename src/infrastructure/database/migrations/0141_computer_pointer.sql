-- Keep all unresolved actions while adding an explicit pointer-move receipt.
CREATE TABLE computer_actions_next (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('invoke','setValue','click','scroll','pressKey','mouseMove')),
  status TEXT NOT NULL CHECK(status IN ('pending','responded','not-sent','completed','unknown','resolved')),
  created_at INTEGER NOT NULL,
  review INTEGER NOT NULL DEFAULT 0 CHECK(review IN (0,1)),
  effective INTEGER CHECK(effective IN (0,1)),
  resolved_at INTEGER
) STRICT;
INSERT INTO computer_actions_next SELECT * FROM computer_actions;
DROP TABLE computer_actions;
ALTER TABLE computer_actions_next RENAME TO computer_actions;
CREATE UNIQUE INDEX computer_write_gate ON computer_actions((1))
  WHERE status IN ('pending','responded','unknown') OR review=1;
