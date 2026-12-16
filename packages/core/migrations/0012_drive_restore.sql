-- Last Google Drive restore time (0.8.36), shown beside Disconnect in
-- Settings next to last_backup_at. Recorded when a Drive restore is
-- successfully staged; a sidecar record beside the database
-- (restore-applied.json, written when the staged restore is applied on
-- restart) keeps it visible even when the restored database predates
-- this column.
ALTER TABLE drive_backup_profiles ADD COLUMN last_restore_at TEXT;
