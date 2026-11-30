CREATE TABLE team_group_import (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1)
) STRICT;

CREATE TABLE team_groups (
  room_id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name)>0),
  created_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  next_sequence INTEGER NOT NULL DEFAULT 1 CHECK(next_sequence>0)
) STRICT;

CREATE TABLE team_group_members (
  room_id TEXT NOT NULL REFERENCES team_groups(room_id) ON DELETE CASCADE,
  character_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  PRIMARY KEY(room_id,character_id),
  UNIQUE(room_id,ordinal)
) STRICT;
CREATE INDEX team_group_member_character ON team_group_members(character_id,room_id);

CREATE TABLE team_group_messages (
  message_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES team_groups(room_id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  request_payload TEXT NOT NULL CHECK(json_valid(request_payload)),
  text TEXT NOT NULL,
  reference_id TEXT,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  created_at INTEGER NOT NULL,
  UNIQUE(room_id,request_key),
  UNIQUE(room_id,sequence),
  UNIQUE(room_id,message_id)
) STRICT;

CREATE TABLE team_group_replies (
  reply_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  character_name TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  session_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('waiting','claimed','running','completed','failed','cancelled','interrupted','unconfirmed')),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt>=0),
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
  context_through INTEGER,
  output_message_id TEXT UNIQUE REFERENCES messages(message_id),
  published_sequence INTEGER,
  published_at INTEGER,
  error_code TEXT,
  FOREIGN KEY(room_id,message_id) REFERENCES team_group_messages(room_id,message_id) ON DELETE CASCADE,
  UNIQUE(message_id,ordinal),
  UNIQUE(message_id,character_id),
  UNIQUE(room_id,published_sequence),
  UNIQUE(room_id,reply_id),
  CHECK((state='completed')=(output_message_id IS NOT NULL)),
  CHECK((output_message_id IS NULL)=(published_sequence IS NULL)),
  CHECK((output_message_id IS NULL)=(published_at IS NULL))
) STRICT;
CREATE INDEX team_group_replies_character ON team_group_replies(character_id,room_id);

CREATE TABLE team_group_batches (
  room_id TEXT PRIMARY KEY REFERENCES team_groups(room_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  reply_id TEXT,
  generation INTEGER NOT NULL CHECK(generation>0),
  state TEXT NOT NULL CHECK(state IN ('running','stopping','recovery','unconfirmed')),
  FOREIGN KEY(room_id,message_id) REFERENCES team_group_messages(room_id,message_id),
  FOREIGN KEY(room_id,reply_id) REFERENCES team_group_replies(room_id,reply_id)
) STRICT;

CREATE TABLE team_group_attempts (
  reply_id TEXT NOT NULL REFERENCES team_group_replies(reply_id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL CHECK(attempt>0),
  generation INTEGER NOT NULL CHECK(generation>0),
  request_key TEXT NOT NULL UNIQUE,
  run_id TEXT UNIQUE REFERENCES runs(run_id),
  PRIMARY KEY(reply_id,attempt)
) STRICT;
