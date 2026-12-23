-- 澄湾长期经营的流水继续使用从开局起算的绝对日，保留旧单及退款引用。
CREATE TABLE world_transfers_next (
  match_id TEXT NOT NULL,
  transfer_id TEXT NOT NULL CHECK (length(transfer_id) BETWEEN 1 AND 128),
  action_sequence INTEGER NOT NULL,
  day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 9007199254740991),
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
  FOREIGN KEY (match_id, reference) REFERENCES world_transfers_next(match_id, transfer_id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;

INSERT INTO world_transfers_next(match_id, transfer_id, action_sequence, day, from_account, to_account, amount, kind, reference)
SELECT match_id, transfer_id, action_sequence, day, from_account, to_account, amount, kind, reference
FROM world_transfers;

DROP TABLE world_transfers;
ALTER TABLE world_transfers_next RENAME TO world_transfers;
CREATE INDEX world_transfers_by_action ON world_transfers(match_id, action_sequence);
CREATE INDEX world_transfers_by_reference ON world_transfers(match_id, reference) WHERE reference IS NOT NULL;
CREATE UNIQUE INDEX world_transfers_one_refund ON world_transfers(match_id, reference) WHERE kind = 'refund';
