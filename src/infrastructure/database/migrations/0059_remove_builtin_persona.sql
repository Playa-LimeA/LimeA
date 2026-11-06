-- Retire the bundled persona without deleting conversations or independent character cards.
UPDATE conversation_characters
SET character_id = 'builtin:blank', revision = 1, activated = '[]'
WHERE character_id = 'builtin:limia';

-- Preserve request identity for deduplication, as with normal character deletion.
UPDATE run_characters
SET snapshot = json_object(
  'characterId', json_extract(snapshot, '$.characterId'),
  'revision', json_extract(snapshot, '$.revision'),
  'worldbook', json('[]')
)
WHERE json_extract(snapshot, '$.characterId') = 'builtin:limia';

-- Migrations run with foreign keys disabled, so remove revisions explicitly.
DELETE FROM character_revisions WHERE character_id = 'builtin:limia';
DELETE FROM character_library WHERE character_id = 'builtin:limia';

UPDATE character_settings
SET payload = json_set(
  payload,
  '$.mode', CASE WHEN json_extract(payload, '$.mode') = 'limia'
    THEN 'none' ELSE json_extract(payload, '$.mode') END,
  '$.avatar', CASE WHEN json_extract(payload, '$.avatar.kind') = 'builtin'
    THEN NULL ELSE json_extract(payload, '$.avatar') END,
  '$.revision', json_extract(payload, '$.revision') + 1
)
WHERE json_extract(payload, '$.mode') = 'limia'
   OR json_extract(payload, '$.avatar.kind') = 'builtin';
