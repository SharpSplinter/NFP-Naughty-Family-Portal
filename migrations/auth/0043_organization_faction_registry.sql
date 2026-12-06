PRAGMA foreign_keys = ON;

-- Organizations group one primary faction and optional sister factions.
-- A faction can belong to only one organization, preventing cross-tenant ambiguity.
CREATE TABLE IF NOT EXISTS organizations (
  organization_id TEXT PRIMARY KEY,
  organization_name TEXT NOT NULL,
  organization_type TEXT NOT NULL CHECK (organization_type IN ('faction', 'alliance')),
  owner_player_id TEXT NOT NULL REFERENCES players(player_id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_factions (
  faction_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  faction_name TEXT NOT NULL,
  relationship TEXT NOT NULL DEFAULT 'primary' CHECK (relationship IN ('primary', 'sister')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
  added_by TEXT NOT NULL REFERENCES players(player_id),
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, faction_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS organization_factions_one_primary_idx
  ON organization_factions(organization_id)
  WHERE relationship = 'primary' AND status = 'active';

CREATE INDEX IF NOT EXISTS organization_factions_org_idx
  ON organization_factions(organization_id, status, relationship, faction_id);

CREATE TABLE IF NOT EXISTS organization_members (
  organization_id TEXT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
  organization_role TEXT NOT NULL CHECK (organization_role IN ('owner', 'admin')),
  granted_by TEXT NOT NULL REFERENCES players(player_id),
  granted_at TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at TEXT,
  PRIMARY KEY (organization_id, player_id),
  CHECK (
    (revoked_by IS NULL AND revoked_at IS NULL)
    OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS organization_members_player_idx
  ON organization_members(player_id, revoked_at, organization_id);

-- Shared integration credentials are scoped to an organization and faction.
-- Only AES-GCM ciphertext, IV and a four-character hint are stored.
CREATE TABLE IF NOT EXISTS organization_credentials (
  organization_id TEXT NOT NULL,
  faction_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('torn', 'tornstats')),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  last_four TEXT NOT NULL,
  validation_status TEXT NOT NULL DEFAULT 'valid'
    CHECK (validation_status IN ('valid', 'invalid', 'unavailable', 'disabled')),
  last_validated_at TEXT,
  last_error TEXT,
  created_by TEXT NOT NULL REFERENCES players(player_id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (organization_id, faction_id, provider),
  FOREIGN KEY (organization_id, faction_id)
    REFERENCES organization_factions(organization_id, faction_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS organization_credentials_provider_idx
  ON organization_credentials(provider, validation_status, organization_id, faction_id);

-- Preserve Naughty Souls as the first organization without changing existing
-- player, membership, company, or weekly-report data.
INSERT OR IGNORE INTO organizations (
  organization_id, organization_name, organization_type, owner_player_id, status, created_at, updated_at
)
SELECT 'org-8317', 'Naughty Souls', 'faction', '351311', 'active', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM players WHERE player_id = '351311');

INSERT OR IGNORE INTO organization_factions (
  faction_id, organization_id, faction_name, relationship, status, added_by, added_at, updated_at
)
SELECT '8317', 'org-8317', 'Naughty Souls', 'primary', 'active', '351311', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM organizations WHERE organization_id = 'org-8317');

INSERT OR IGNORE INTO organization_members (
  organization_id, player_id, organization_role, granted_by, granted_at
)
SELECT 'org-8317', '351311', 'owner', '351311', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM organizations WHERE organization_id = 'org-8317')
  AND EXISTS (SELECT 1 FROM players WHERE player_id = '351311');
