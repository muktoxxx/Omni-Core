-- Work type + Quote No (0.9.22). Frontmatter work_type:/quote_no: in the
-- project note is truth; columns index it. Legacy ## Systems / ## References
-- sections are read by the indexer until first save migrates them.
ALTER TABLE projects ADD COLUMN work_type TEXT;
ALTER TABLE projects ADD COLUMN quote_no TEXT;
ALTER TABLE projects ADD COLUMN work_info_updated_at TEXT;
