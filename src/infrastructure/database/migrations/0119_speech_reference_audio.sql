CREATE TABLE speech_reference_audio (
  reference TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('mp3', 'wav')),
  audio BLOB NOT NULL CHECK (length(audio) BETWEEN 1 AND 7499900)
) STRICT;
