-- NULL owners are ordinary Work schedules, including every existing schedule.
ALTER TABLE automations ADD COLUMN owner_character_id TEXT;
ALTER TABLE automation_runs ADD COLUMN team_input_id TEXT;
ALTER TABLE automation_runs ADD COLUMN team_content TEXT;
ALTER TABLE automation_runs ADD COLUMN team_run_id TEXT;
CREATE UNIQUE INDEX automation_team_inputs ON automation_runs(team_input_id) WHERE team_input_id IS NOT NULL;
CREATE UNIQUE INDEX automation_team_runs ON automation_runs(team_run_id) WHERE team_run_id IS NOT NULL;

-- Admission and completion commit with the actual chat turn. Several schedules can share one DM.
CREATE TRIGGER team_automation_started AFTER INSERT ON runs
WHEN NEW.request_key = 'session-input:' || NEW.input_message_id
 AND EXISTS (SELECT 1 FROM automation_runs WHERE team_input_id=NEW.input_message_id AND dispatch_status='claimed')
BEGIN
  UPDATE automation_runs SET team_run_id=NEW.run_id, session_id=NEW.session_id,
    dispatch_status='dispatched', outcome='running', updated_at=NEW.started_at
    WHERE team_input_id=NEW.input_message_id AND dispatch_status='claimed';
  UPDATE automations SET run_count=run_count+1,last_run_at=NEW.started_at,updated_at=NEW.started_at,
    dispatch_status='dispatched',last_error=NULL,
    lifecycle_status=CASE WHEN max_runs IS NOT NULL AND run_count+1>=max_runs THEN 'completed' ELSE lifecycle_status END
    WHERE automation_id=(SELECT automation_id FROM automation_runs WHERE team_run_id=NEW.run_id);
END;
CREATE TRIGGER team_automation_finished AFTER UPDATE OF status ON runs
WHEN OLD.status='running' AND NEW.status<>'running'
 AND EXISTS (SELECT 1 FROM automation_runs WHERE team_run_id=NEW.run_id)
BEGIN
  UPDATE automation_runs SET outcome=CASE NEW.status WHEN 'completed' THEN 'succeeded' WHEN 'failed' THEN 'failed' ELSE 'stopped' END,
    error=NEW.error_code,updated_at=NEW.finished_at WHERE team_run_id=NEW.run_id;
  UPDATE automations SET dispatch_status='idle',updated_at=NEW.finished_at
    WHERE automation_id=(SELECT automation_id FROM automation_runs WHERE team_run_id=NEW.run_id);
END;

-- Removing a pending schedule withdraws only its still-queued input. Started chat history survives.
CREATE TRIGGER team_automation_withdraw BEFORE DELETE ON automation_runs WHEN OLD.team_input_id IS NOT NULL
BEGIN
  DELETE FROM session_inputs WHERE input_id=OLD.team_input_id AND state='queued';
END;

CREATE TRIGGER team_automation_withdrawn AFTER UPDATE OF state ON session_inputs
WHEN NEW.state='deleted' AND OLD.state='queued' AND NEW.input_id GLOB 'team-schedule:*'
BEGIN
  UPDATE automations SET dispatch_status='idle',updated_at=NEW.updated_at
    WHERE automation_id=(SELECT automation_id FROM automation_runs WHERE team_input_id=NEW.input_id AND dispatch_status='claimed');
  UPDATE automation_runs SET dispatch_status='skipped',updated_at=NEW.updated_at
    WHERE team_input_id=NEW.input_id AND dispatch_status='claimed';
END;
