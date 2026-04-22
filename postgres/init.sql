-- ============================================================
-- TerraView Pro — PostgreSQL + PostGIS Schema
-- ============================================================

-- Enable PostGIS spatial extension
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ─────────────────────────────────────────────────────────────
-- ENUM TYPES
-- ─────────────────────────────────────────────────────────────

CREATE TYPE user_tier AS ENUM (
  'owner',
  'professional',
  'registered',
  'portfolio',
  'demo'
);

CREATE TYPE marker_type AS ENUM (
  'piler',
  'surveyor',
  'boundary',
  'compliance',
  'custom'
);

CREATE TYPE file_status AS ENUM (
  'queued',
  'processing',
  'complete',
  'error'
);

-- ─────────────────────────────────────────────────────────────
-- USERS
-- ─────────────────────────────────────────────────────────────

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  initials      TEXT NOT NULL,
  tier          user_tier NOT NULL DEFAULT 'demo',
  avatar_color  TEXT NOT NULL DEFAULT '#497cff',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────
-- PROJECTS
-- ─────────────────────────────────────────────────────────────

CREATE TABLE projects (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  apn           TEXT,                             -- Assessor Parcel Number
  -- Bounding polygon stored as PostGIS geometry
  boundary      GEOMETRY(Polygon, 4326),
  area_acres    NUMERIC(10, 4),
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_projects_owner ON projects(owner_id);
CREATE INDEX idx_projects_boundary ON projects USING GIST(boundary);

-- ─────────────────────────────────────────────────────────────
-- PROJECT ACCESS (which users can see which projects + at what tier)
-- ─────────────────────────────────────────────────────────────

CREATE TABLE project_access (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier        user_tier NOT NULL DEFAULT 'registered',
  granted_by  UUID REFERENCES users(id),
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(project_id, user_id)
);

CREATE INDEX idx_access_project ON project_access(project_id);
CREATE INDEX idx_access_user    ON project_access(user_id);

-- ─────────────────────────────────────────────────────────────
-- SPATIAL MARKERS (collaboration pins)
-- ─────────────────────────────────────────────────────────────

CREATE TABLE markers (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  marker_type marker_type NOT NULL DEFAULT 'custom',
  -- Precise location as PostGIS point
  location    GEOMETRY(Point, 4326) NOT NULL,
  -- Stored separately for easy API access
  lat         NUMERIC(12, 8) NOT NULL,
  lng         NUMERIC(12, 8) NOT NULL,
  elevation   NUMERIC(10, 3),                    -- metres above sea level
  -- JSONB for flexible metadata: temperature, humidity, soil_type, etc.
  metadata    JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_markers_project  ON markers(project_id);
CREATE INDEX idx_markers_location ON markers USING GIST(location);

-- ─────────────────────────────────────────────────────────────
-- COMMENTS (attached to a marker)
-- ─────────────────────────────────────────────────────────────

CREATE TABLE comments (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  marker_id   UUID NOT NULL REFERENCES markers(id) ON DELETE CASCADE,
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_comments_marker  ON comments(marker_id);
CREATE INDEX idx_comments_project ON comments(project_id);

-- ─────────────────────────────────────────────────────────────
-- UPLOADED FILES
-- ─────────────────────────────────────────────────────────────

CREATE TABLE project_files (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  uploaded_by     UUID NOT NULL REFERENCES users(id),
  original_name   TEXT NOT NULL,
  file_type       TEXT NOT NULL,           -- kml, dwg, dxf, las, geojson, pdf …
  minio_key       TEXT NOT NULL,           -- path inside MinIO bucket
  converted_key   TEXT,                    -- ODA-converted output path
  status          file_status NOT NULL DEFAULT 'queued',
  error_message   TEXT,
  size_bytes      BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at    TIMESTAMPTZ
);

CREATE INDEX idx_files_project ON project_files(project_id);

-- ─────────────────────────────────────────────────────────────
-- AUDIT LOG
-- ─────────────────────────────────────────────────────────────

CREATE TABLE audit_log (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID REFERENCES users(id),
  project_id  UUID REFERENCES projects(id),
  action      TEXT NOT NULL,
  detail      TEXT,
  ip_address  INET,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_user    ON audit_log(user_id);
CREATE INDEX idx_audit_project ON audit_log(project_id);
CREATE INDEX idx_audit_time    ON audit_log(created_at DESC);

-- ─────────────────────────────────────────────────────────────
-- GENERATED REPORTS
-- ─────────────────────────────────────────────────────────────

CREATE TABLE reports (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by  UUID NOT NULL REFERENCES users(id),
  title       TEXT NOT NULL,
  minio_key   TEXT,                        -- generated PDF path in MinIO
  status      TEXT NOT NULL DEFAULT 'pending',
  ai_summary  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────
-- SEED: DEMO USERS
-- Passwords are bcrypt hashes of the plaintext shown in comment.
-- Using cost factor 10.
-- ─────────────────────────────────────────────────────────────

-- owner@terraview.io       / Owner123!
-- pro@terraview.io         / Pro123!
-- registered@terraview.io  / Reg123!
-- portfolio@terraview.io   / Port123!
-- demo@terraview.io        / Demo123!

INSERT INTO users (id, email, password_hash, full_name, initials, tier, avatar_color) VALUES
(
  'a0000000-0000-0000-0000-000000000001',
  'owner@terraview.io',
  '$2b$10$pfTF6CnMHATBVSWJ3Ctzre8XPzCVhGG0O0blqE3twarBKAnufH3qe',
  'Aditya Kapoor',
  'AK',
  'owner',
  '#000000'
),
(
  'a0000000-0000-0000-0000-000000000002',
  'pro@terraview.io',
  '$2b$10$/wylXLRhnxSHeOhW8Tg07el/2LlzDfTCa/O/VFwtscQi4u5y26NWC',
  'Ravi Sharma',
  'RS',
  'professional',
  '#497cff'
),
(
  'a0000000-0000-0000-0000-000000000003',
  'registered@terraview.io',
  '$2b$10$xFhvPw8zvOzesI5XCBFUCeG32lt0G0vx9ISbOgSkXhREmCPR7Eq8m',
  'Priya Mehta',
  'PM',
  'registered',
  '#0f8a56'
),
(
  'a0000000-0000-0000-0000-000000000004',
  'portfolio@terraview.io',
  '$2b$10$xhwKpqpNAGPN7/4GlQQSkez92pZhPREmMeN0eS/Ar0.b/W8gBT8bG',
  'James Chen',
  'JC',
  'portfolio',
  '#f59e0b'
),
(
  'a0000000-0000-0000-0000-000000000005',
  'demo@terraview.io',
  '$2b$10$XV6CKjNnIvIhebO9VvWKVePvCGWe3/cMIsXG/DNhqpyBzSWMQDJdq',
  'Demo User',
  'DU',
  'demo',
  '#76777d'
);

-- ─────────────────────────────────────────────────────────────
-- SEED: DEMO PROJECT
-- ─────────────────────────────────────────────────────────────

INSERT INTO projects (id, owner_id, name, description, apn, boundary, area_acres, status)
VALUES (
  'b0000000-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001',
  'Westbrook Lot 4B',
  'Residential survey with creek easement compliance review',
  '4821-008-047',
  ST_GeomFromText(
    'POLYGON((-118.7402 34.2028, -118.7402 34.2008, -118.7375 34.2005, -118.7372 34.2025, -118.7402 34.2028))',
    4326
  ),
  2.41,
  'active'
);

-- Grant all demo users access to this project
INSERT INTO project_access (project_id, user_id, tier, granted_by) VALUES
  ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'owner',        'a0000000-0000-0000-0000-000000000001'),
  ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'professional', 'a0000000-0000-0000-0000-000000000001'),
  ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003', 'registered',   'a0000000-0000-0000-0000-000000000001'),
  ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004', 'portfolio',    'a0000000-0000-0000-0000-000000000001'),
  ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000005', 'demo',         'a0000000-0000-0000-0000-000000000001');

-- ─────────────────────────────────────────────────────────────
-- SEED: DEMO MARKERS
-- ─────────────────────────────────────────────────────────────

INSERT INTO markers (project_id, user_id, label, marker_type, location, lat, lng, elevation, metadata) VALUES
(
  'b0000000-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000002',
  'NW Corner Piler',
  'piler',
  ST_SetSRID(ST_MakePoint(-118.7402, 34.2028), 4326),
  34.20280000, -118.74020000,
  312.4,
  '{"temperature": 22.3, "soil_type": "sandy loam", "bearing": "N45W", "notes": "Reference monument confirmed"}'
),
(
  'b0000000-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000002',
  'Creek Setback Warning',
  'compliance',
  ST_SetSRID(ST_MakePoint(-118.7393, 34.2009), 4326),
  34.20090000, -118.73930000,
  308.1,
  '{"setback_required_ft": 15, "setback_actual_ft": 12.4, "regulation": "42.1-A", "severity": "high"}'
),
(
  'b0000000-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000003',
  'Surveyor Station A',
  'surveyor',
  ST_SetSRID(ST_MakePoint(-118.7388, 34.2016), 4326),
  34.20160000, -118.73880000,
  310.7,
  '{"instrument": "Leica TS16", "humidity": 58, "wind_speed_kph": 12, "visibility": "clear"}'
);

-- Seed a comment on the compliance marker
INSERT INTO comments (marker_id, project_id, user_id, body)
SELECT m.id, m.project_id, 'a0000000-0000-0000-0000-000000000002', 'Creek setback needs re-measurement per county memo. See eastern boundary.'
FROM markers m WHERE m.label = 'Creek Setback Warning';
