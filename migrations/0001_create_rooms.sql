-- WenaKesh Multiplayer Rooms Schema for Cloudflare D1 (SQLite)
-- Migration 0001: Create rooms table, room_members tracking table, and discovery/lookup indexes

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    room_code TEXT NOT NULL UNIQUE,
    room_name TEXT NOT NULL,
    host_id TEXT NOT NULL,
    player_count INTEGER NOT NULL DEFAULT 0 CHECK (player_count >= 0),
    max_players INTEGER NOT NULL DEFAULT 8 CHECK (max_players >= 2 AND max_players <= 12),
    status TEXT NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'STARTING', 'PLAYING', 'FINISHED')),
    visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK (visibility IN ('PUBLIC', 'PRIVATE')),
    settings_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    CHECK (player_count <= max_players)
);

CREATE TABLE IF NOT EXISTS room_members (
    room_id TEXT NOT NULL,
    member_key TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'PLAYER' CHECK (role IN ('HOST', 'PLAYER')),
    disconnected INTEGER NOT NULL DEFAULT 0 CHECK (disconnected IN (0, 1)),
    joined_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    grace_expires_at INTEGER,
    PRIMARY KEY (room_id, member_key),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

-- Required indexes for fast lookup, discovery filtering, and expiration sweeps
CREATE INDEX IF NOT EXISTS idx_rooms_room_code ON rooms(room_code);
CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status);
CREATE INDEX IF NOT EXISTS idx_rooms_visibility ON rooms(visibility);
CREATE INDEX IF NOT EXISTS idx_rooms_expires_at ON rooms(expires_at);

-- Composite index for public room discovery query:
-- WHERE status = 'WAITING' AND visibility = 'PUBLIC' AND player_count < max_players AND expires_at > ?
CREATE INDEX IF NOT EXISTS idx_rooms_public_waiting
    ON rooms(status, visibility, expires_at, player_count, max_players);

CREATE INDEX IF NOT EXISTS idx_room_members_grace
    ON room_members(room_id, disconnected, grace_expires_at);
