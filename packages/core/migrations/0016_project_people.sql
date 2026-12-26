-- Project people: contact details move from each inquiry into project
-- info (## People in the project note, indexed here). An inquiry stores
-- only inquiry_person_id. Legacy inquiry_contact/role/phone/location are
-- migrated into ## People by the app on first read, then cleared.
CREATE TABLE project_people (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT,
  phone TEXT,
  location TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX project_people_project_idx ON project_people(project_id);
ALTER TABLE tasks ADD COLUMN inquiry_person_id TEXT;
CREATE INDEX tasks_inquiry_person_idx ON tasks(inquiry_person_id);
