CREATE TABLE team_office_seats (
  character_id TEXT PRIMARY KEY,
  seat_index INTEGER NOT NULL UNIQUE CHECK(seat_index >= 0)
) STRICT;
