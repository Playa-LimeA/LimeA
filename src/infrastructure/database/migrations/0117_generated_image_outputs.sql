CREATE TABLE generated_image_outputs (
  execution_id TEXT PRIMARY KEY REFERENCES tool_executions(execution_id) ON DELETE CASCADE,
  target_json TEXT NOT NULL CHECK(json_valid(target_json)),
  image_json TEXT NOT NULL CHECK(json_valid(image_json)),
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64),
  output_digest TEXT CHECK(output_digest IS NULL OR length(output_digest)=64),
  status TEXT NOT NULL CHECK(status IN ('ready','writing','saved','failed','unknown')),
  error_code TEXT,
  CHECK(status<>'saved' OR output_digest IS NOT NULL)
) STRICT;
