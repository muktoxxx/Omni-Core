-- Inquiry kind: a task you need to check/ask about later (More -> Inquiry,
-- grouped by project). Answered = status done + answer record kept.
ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'task';
ALTER TABLE tasks ADD COLUMN inquiry_contact TEXT;
ALTER TABLE tasks ADD COLUMN inquiry_role TEXT;
ALTER TABLE tasks ADD COLUMN inquiry_phone TEXT;
ALTER TABLE tasks ADD COLUMN inquiry_location TEXT;
ALTER TABLE tasks ADD COLUMN inquiry_answer TEXT;
ALTER TABLE tasks ADD COLUMN inquiry_answered_at TEXT;
CREATE INDEX IF NOT EXISTS tasks_kind_idx ON tasks(kind, status);
