-- Health sync (0.8.29): daily metrics from Android Health Connect (which a
-- Huawei band reaches via Huawei Health's data sharing where available, or
-- the Health Sync bridge) and from Huawei Health data-export JSON imports.
-- One row per day+source; habit auto-logging derives from these.
CREATE TABLE IF NOT EXISTS health_days (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  steps INTEGER,
  active_kcal REAL,
  total_kcal REAL,
  workout_minutes REAL,
  sleep_hours REAL,
  avg_hr REAL,
  weight_kg REAL,
  water_liters REAL,
  distance_m REAL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, source)
);
