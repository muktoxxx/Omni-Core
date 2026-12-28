-- Personal / Work sections (0.9.21).
-- `area:` frontmatter in the project note is the source of truth; these
-- columns index it. Existing projects auto-sort once, here: study and
-- personal projects go to Personal, everything else (client/site work,
-- smart-home, unknown) stays Work. A later move in the app writes the
-- frontmatter, so this one-time guess never overrides a choice.
ALTER TABLE projects ADD COLUMN area TEXT NOT NULL DEFAULT 'work';
ALTER TABLE projects ADD COLUMN area_updated_at TEXT;
UPDATE projects SET area = 'personal'
WHERE (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% ccna %'
  OR (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% cyber%'
  OR (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% personal %'
  OR (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% omni %'
  OR (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% omnicore %'
  OR (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% open quran %'
  OR (' ' || lower(replace(replace(title, '-', ' '), '_', ' ')) || ' ' || lower(replace(slug, '-', ' ')) || ' ')
  LIKE '% openquran %';
