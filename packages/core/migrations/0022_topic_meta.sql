-- Topic meta (0.9.26): per-topic label/cost/material/supplier/dependency
-- for work-project tasks. JSON TopicMeta {label,cost,material,supplier,
-- dependsOnId,updatedAt} (packages/core/src/tasks/topic.ts); NULL = no
-- topic meta. DB-only state like remarks/follow_up: the indexer never
-- rewrites this column, so re-index and vault edits preserve it.
ALTER TABLE tasks ADD COLUMN topic_meta TEXT;
