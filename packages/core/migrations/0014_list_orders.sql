-- Manual list order everywhere: projects and habits get a sort column;
-- task lists that are not a project (board columns, today groups, upcoming
-- days, agenda, focus, inbox) store positions per scope.
ALTER TABLE projects ADD COLUMN sort_order INTEGER;
ALTER TABLE habits ADD COLUMN sort_order INTEGER;
CREATE TABLE IF NOT EXISTS task_orders (
  scope TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (scope, task_id)
);
