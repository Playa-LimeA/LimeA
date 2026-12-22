-- 一笔转账的两端共用同一分币金额。动作随存档删除，流水随动作删除。
CREATE TABLE world_transfers (
  match_id TEXT NOT NULL,
  transfer_id TEXT NOT NULL CHECK (length(transfer_id) BETWEEN 1 AND 128),
  action_sequence INTEGER NOT NULL,
  day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 32),
  from_account TEXT NOT NULL CHECK (length(from_account) BETWEEN 1 AND 128),
  to_account TEXT NOT NULL CHECK (length(to_account) BETWEEN 1 AND 128),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  reference TEXT,
  PRIMARY KEY (match_id, transfer_id),
  CHECK (from_account <> to_account),
  CHECK (reference <> transfer_id),
  CHECK (kind <> 'refund' OR reference IS NOT NULL),
  FOREIGN KEY (match_id, action_sequence) REFERENCES game_actions(match_id, sequence) ON DELETE CASCADE,
  -- 第 30 天的订单和清算期退款可在同一批次中落账。
  FOREIGN KEY (match_id, reference) REFERENCES world_transfers(match_id, transfer_id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX world_transfers_by_action ON world_transfers(match_id, action_sequence);
CREATE INDEX world_transfers_by_reference ON world_transfers(match_id, reference) WHERE reference IS NOT NULL;
CREATE UNIQUE INDEX world_transfers_one_refund ON world_transfers(match_id, reference) WHERE kind = 'refund';
