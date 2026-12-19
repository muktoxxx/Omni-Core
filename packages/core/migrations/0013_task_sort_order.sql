-- Manual order of a project's open tasks (drag to reorder in the project
-- screen). NULL = never reordered; those keep priority/due ordering and
-- sort after manually ordered tasks. Re-indexing a note never touches this
-- column, so the order survives vault edits and restarts.
ALTER TABLE tasks ADD COLUMN sort_order INTEGER;
