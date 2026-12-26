-- Location belongs to the project, not to a person (0.9.17).
-- ## Location in the project note is the source of truth; these columns index it.
ALTER TABLE projects ADD COLUMN location_label TEXT;
ALTER TABLE projects ADD COLUMN location_url TEXT;
-- Carry EVERY distinct person / inquiry location into the project label
-- (merged, deduped, deterministic order) so nothing is lost when the
-- deprecated per-person column is nulled below. A bare URL value is
-- promoted to location_url below when it is the only value; a URL among
-- several values promotes on card/project reads and on any reindex.
UPDATE projects SET location_label = (
  SELECT group_concat(v, ' · ') FROM (
    SELECT v FROM (
      SELECT location AS v, 0 AS src, sort_order AS ord FROM project_people
        WHERE project_id = projects.id AND location IS NOT NULL AND trim(location) != ''
      UNION ALL
      SELECT inquiry_location, 1, rowid FROM tasks
        WHERE project_id = projects.id AND inquiry_location IS NOT NULL AND trim(inquiry_location) != ''
    ) GROUP BY v ORDER BY MIN(src), MIN(ord)
  )
) WHERE location_label IS NULL;
-- Promote a lone bare http(s) value to the maps URL in the migration
-- itself, so cards/backup/Open-in-Maps work even if the project note is
-- never read through the promoting path. Credentials ( @ before the
-- first / after the scheme), spaces, separators and brackets stay label.
UPDATE projects SET location_url = location_label, location_label = NULL
WHERE location_url IS NULL AND location_label IS NOT NULL
  AND length(location_label) <= 500
  AND (location_label LIKE 'https://%' OR location_label LIKE 'http://%')
  AND location_label NOT LIKE '% %' AND location_label NOT LIKE '%·%'
  AND location_label NOT LIKE '%[%' AND location_label NOT LIKE '%]%'
  AND location_label NOT LIKE '%(%' AND location_label NOT LIKE '%)%'
  AND instr(substr(location_label, 9), '://') = 0
  AND NOT (instr(substr(location_label, instr(location_label, '://') + 3), '@') > 0
    AND (instr(substr(location_label, instr(location_label, '://') + 3), '/') = 0
      OR instr(substr(location_label, instr(location_label, '://') + 3), '@')
       < instr(substr(location_label, instr(location_label, '://') + 3), '/')));
UPDATE project_people SET location = NULL;
