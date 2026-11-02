CREATE TABLE message_image_blobs (
  sha256 TEXT PRIMARY KEY,
  image_json TEXT NOT NULL
) STRICT;

CREATE TABLE message_images (
  message_id TEXT NOT NULL REFERENCES messages(message_id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  sha256 TEXT REFERENCES message_image_blobs(sha256),
  PRIMARY KEY (message_id, source)
) STRICT;

CREATE TRIGGER message_images_cleanup AFTER DELETE ON message_images
BEGIN
  DELETE FROM message_image_blobs WHERE sha256 = OLD.sha256
    AND NOT EXISTS (SELECT 1 FROM message_images WHERE sha256 = OLD.sha256);
END;
