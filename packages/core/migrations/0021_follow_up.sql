-- Follow-up (0.9.26): "check back if nothing happens" per task/project.
-- JSON FollowUp {intervalDays,date,nextAt,lastUpdateAt,snoozedUntil,updatedAt}
-- (packages/core/src/tasks/followup.ts); NULL = no follow-up. DB-only state
-- like remarks: the indexer never rewrites these columns, so re-index and
-- vault edits preserve them.
ALTER TABLE tasks ADD COLUMN follow_up TEXT;
ALTER TABLE projects ADD COLUMN follow_up TEXT;
