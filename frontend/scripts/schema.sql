-- Disposable databases only. Snapshot of schema version 18, not a migration.
CREATE TABLE rooms (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            slug TEXT UNIQUE,
            password_hash TEXT NOT NULL
        , authorization_version INTEGER NOT NULL DEFAULT 1, change_seq INTEGER NOT NULL DEFAULT 0, deletions_pruned_seq INTEGER NOT NULL DEFAULT 0);

CREATE TABLE room_access_tokens (
            id INTEGER PRIMARY KEY,
            token_hash TEXT NOT NULL,
            room_id INTEGER NOT NULL,
            authorization_version INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            revoked_at TEXT,
            FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE
        );

CREATE TABLE lists (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            list_tags TEXT NOT NULL DEFAULT '[]',
            slug TEXT UNIQUE,
            room_id INTEGER,
            hide_done_mode TEXT NOT NULL DEFAULT 'off'
                CHECK (hide_done_mode IN ('off', 'all', 'age', 'recent')),
            hide_done_age_days INTEGER NOT NULL DEFAULT 7
                CHECK (hide_done_age_days >= 0),
            hide_done_recent_count INTEGER NOT NULL DEFAULT 10
                CHECK (hide_done_recent_count >= 0)
        , share_token TEXT, uid TEXT, changed_seq INTEGER NOT NULL DEFAULT 0, tag_mode TEXT NOT NULL DEFAULT 'multi', tag_show_on_items INTEGER NOT NULL DEFAULT 1, tag_only_item_tags INTEGER NOT NULL DEFAULT 0, tag_colors TEXT NOT NULL DEFAULT '{}');

CREATE TABLE room_invitations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token_hash TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            revoked_at INTEGER
        , rooms_created INTEGER NOT NULL DEFAULT 0);

CREATE UNIQUE INDEX idx_lists_share_token ON lists(share_token);

CREATE UNIQUE INDEX idx_lists_slug ON lists(slug);

CREATE UNIQUE INDEX idx_room_access_tokens_hash ON room_access_tokens(token_hash);

CREATE INDEX idx_room_access_tokens_room ON room_access_tokens(room_id);

CREATE UNIQUE INDEX idx_lists_room_name_nocase ON lists(room_id, name COLLATE NOCASE);

CREATE TABLE "items" (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            description TEXT DEFAULT '',
            quantity INTEGER DEFAULT 1,
            done BOOLEAN,
            list_id INTEGER NOT NULL,
            active_tags TEXT NOT NULL DEFAULT '[]',
            completed_at TEXT, uid TEXT, changed_seq INTEGER NOT NULL DEFAULT 0, date TEXT, add_count INTEGER NOT NULL DEFAULT 1, added_at TEXT, name_key TEXT NOT NULL DEFAULT '', due_time TEXT, due_timezone TEXT, due_at TEXT, due_cycle TEXT, due_cycle_started_at TEXT,
            FOREIGN KEY(list_id) REFERENCES lists(id)
        );

CREATE INDEX idx_items_list_done_name ON items(list_id, done, name);

CREATE UNIQUE INDEX idx_lists_uid ON lists(uid);

CREATE UNIQUE INDEX idx_items_uid ON items(uid);

CREATE TABLE deletions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('list', 'item')),
            uid TEXT NOT NULL,
            changed_seq INTEGER NOT NULL
        , created_at TEXT, list_uid TEXT);

CREATE INDEX idx_deletions_room_seq ON deletions(room_id, changed_seq);

CREATE TABLE processed_ops (
            op_id TEXT PRIMARY KEY,
            room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            request_hash TEXT NOT NULL,
            response_json TEXT NOT NULL,
            created_at TEXT NOT NULL
                DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

CREATE INDEX idx_processed_ops_created_at ON processed_ops(created_at);

CREATE TRIGGER lists_track_insert 
        AFTER INSERT ON lists
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1 WHERE id = NEW.room_id;
            UPDATE lists
            SET changed_seq = COALESCE((SELECT change_seq FROM rooms WHERE id = NEW.room_id),
                                       changed_seq),
                uid = COALESCE(uid, lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (random() & 3), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))
            WHERE id = NEW.id;
        END;

CREATE TRIGGER lists_track_update 
        AFTER UPDATE ON lists
        WHEN NEW.changed_seq IS OLD.changed_seq
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1 WHERE id = NEW.room_id;
            UPDATE lists
            SET changed_seq = COALESCE((SELECT change_seq FROM rooms WHERE id = NEW.room_id),
                                       changed_seq)
            WHERE id = NEW.id;
        END;

CREATE TRIGGER items_track_insert 
        AFTER INSERT ON items
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1
            WHERE id = (SELECT room_id FROM lists WHERE id = NEW.list_id);
            UPDATE items
            SET changed_seq = COALESCE(
                    (SELECT change_seq FROM rooms WHERE id = (SELECT room_id FROM lists WHERE id = NEW.list_id)),
                    changed_seq),
                uid = COALESCE(uid, lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (random() & 3), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))
            WHERE id = NEW.id;
        END;

CREATE TRIGGER rooms_track_rename 
        AFTER UPDATE OF name ON rooms
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1 WHERE id = NEW.id;
        END;

CREATE TRIGGER lists_positive_visibility_insert
            BEFORE INSERT ON lists
            WHEN typeof(NEW.hide_done_age_days) != 'integer'
              OR NEW.hide_done_age_days NOT BETWEEN 1 AND 100000
              OR typeof(NEW.hide_done_recent_count) != 'integer'
              OR NEW.hide_done_recent_count NOT BETWEEN 1 AND 100000
            BEGIN SELECT RAISE(ABORT, 'visibility counters must be 1 to 100000'); END;

CREATE TRIGGER lists_positive_visibility_update
            BEFORE UPDATE OF hide_done_age_days, hide_done_recent_count ON lists
            WHEN typeof(NEW.hide_done_age_days) != 'integer'
              OR NEW.hide_done_age_days NOT BETWEEN 1 AND 100000
              OR typeof(NEW.hide_done_recent_count) != 'integer'
              OR NEW.hide_done_recent_count NOT BETWEEN 1 AND 100000
            BEGIN SELECT RAISE(ABORT, 'visibility counters must be 1 to 100000'); END;

CREATE TRIGGER rooms_field_rules_insert
                BEFORE INSERT ON rooms
                WHEN (typeof(NEW.name) != 'text' OR NEW.name = '' OR NEW.name != trim(NEW.name) OR length(NEW.name) > 100) OR (NEW.slug IS NULL OR NEW.slug = '') OR (typeof(NEW.authorization_version) != 'integer' OR NEW.authorization_version < 1)
                BEGIN SELECT RAISE(ABORT, 'rooms: a value breaks a field rule'); END;

CREATE TRIGGER rooms_field_rules_update
                BEFORE UPDATE OF name, slug, authorization_version ON rooms
                WHEN (typeof(NEW.name) != 'text' OR NEW.name = '' OR NEW.name != trim(NEW.name) OR length(NEW.name) > 100) OR (NEW.slug IS NULL OR NEW.slug = '') OR (typeof(NEW.authorization_version) != 'integer' OR NEW.authorization_version < 1)
                BEGIN SELECT RAISE(ABORT, 'rooms: a value breaks a field rule'); END;

CREATE TRIGGER lists_field_rules_insert
                BEFORE INSERT ON lists
                WHEN (typeof(NEW.name) != 'text' OR NEW.name = '' OR NEW.name != trim(NEW.name) OR length(NEW.name) > 100) OR (NEW.slug IS NULL OR NEW.slug = '') OR (NEW.room_id IS NULL) OR (NEW.share_token IS NULL) OR (CASE WHEN json_valid(NEW.list_tags) THEN json_type(NEW.list_tags) != 'array' ELSE 1 END)
                BEGIN SELECT RAISE(ABORT, 'lists: a value breaks a field rule'); END;

CREATE TRIGGER lists_field_rules_update
                BEFORE UPDATE OF name, slug, room_id, share_token, list_tags ON lists
                WHEN (typeof(NEW.name) != 'text' OR NEW.name = '' OR NEW.name != trim(NEW.name) OR length(NEW.name) > 100) OR (NEW.slug IS NULL OR NEW.slug = '') OR (NEW.room_id IS NULL) OR (NEW.share_token IS NULL) OR (CASE WHEN json_valid(NEW.list_tags) THEN json_type(NEW.list_tags) != 'array' ELSE 1 END)
                BEGIN SELECT RAISE(ABORT, 'lists: a value breaks a field rule'); END;

CREATE INDEX idx_deletions_created_at ON deletions(created_at);

CREATE INDEX idx_deletions_list_uid ON deletions(list_uid);

CREATE TABLE share_seq_floors (list_uid TEXT PRIMARY KEY, changed_seq INTEGER NOT NULL);

CREATE TRIGGER lists_track_delete
        AFTER DELETE ON lists
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1 WHERE id = OLD.room_id;
            INSERT INTO deletions (room_id, kind, uid, list_uid, changed_seq, created_at)
            SELECT id, 'list', OLD.uid, OLD.uid, change_seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM rooms
            WHERE id = OLD.room_id AND OLD.uid IS NOT NULL;
        END;

CREATE TRIGGER items_track_delete
        AFTER DELETE ON items
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1
            WHERE id = (SELECT room_id FROM lists WHERE id = OLD.list_id);
            INSERT INTO deletions (room_id, kind, uid, list_uid, changed_seq, created_at)
            SELECT r.id, 'item', OLD.uid, l.uid, r.change_seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            FROM lists AS l JOIN rooms AS r ON r.id = l.room_id
            WHERE l.id = OLD.list_id AND OLD.uid IS NOT NULL;
        END;

CREATE TRIGGER items_date_format_insert
            BEFORE INSERT ON items
            WHEN NEW.date IS NOT NULL AND (
                typeof(NEW.date) != 'text'
                OR NEW.date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
            )
            BEGIN SELECT RAISE(ABORT, 'items: a date must be YYYY-MM-DD'); END;

CREATE TRIGGER items_date_format_update
            BEFORE UPDATE OF date ON items
            WHEN NEW.date IS NOT NULL AND (
                typeof(NEW.date) != 'text'
                OR NEW.date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
            )
            BEGIN SELECT RAISE(ABORT, 'items: a date must be YYYY-MM-DD'); END;

CREATE TRIGGER items_add_count_insert
            BEFORE INSERT ON items
            WHEN NEW.add_count < 1
            BEGIN SELECT RAISE(ABORT, 'items: add_count must be 1 or more'); END;

CREATE TRIGGER items_add_count_update
            BEFORE UPDATE OF add_count ON items
            WHEN NEW.add_count < 1
            BEGIN SELECT RAISE(ABORT, 'items: add_count must be 1 or more'); END;

CREATE TRIGGER items_field_rules_insert
            BEFORE INSERT ON items
            WHEN (typeof(NEW.name) != 'text' OR NEW.name = '' OR NEW.name != trim(NEW.name) OR length(NEW.name) > 100) OR (typeof(NEW.description) != 'text' OR length(NEW.description) > 1000) OR (typeof(NEW.quantity) != 'integer' OR NEW.quantity < 1) OR (typeof(NEW.done) != 'integer' OR NEW.done NOT IN (0, 1)) OR (NEW.done != 1 AND NEW.completed_at IS NOT NULL) OR (CASE WHEN json_valid(NEW.active_tags) THEN json_type(NEW.active_tags) != 'array' ELSE 1 END) OR (typeof(NEW.name_key) != 'text' OR NEW.name_key = '' OR NEW.name_key != trim(NEW.name_key))
            BEGIN SELECT RAISE(ABORT, 'items: a value breaks a field rule'); END;

CREATE TRIGGER items_field_rules_update
            BEFORE UPDATE OF name, name_key, description, quantity, done, completed_at, active_tags ON items
            WHEN (typeof(NEW.name) != 'text' OR NEW.name = '' OR NEW.name != trim(NEW.name) OR length(NEW.name) > 100) OR (typeof(NEW.description) != 'text' OR length(NEW.description) > 1000) OR (typeof(NEW.quantity) != 'integer' OR NEW.quantity < 1) OR (typeof(NEW.done) != 'integer' OR NEW.done NOT IN (0, 1)) OR (NEW.done != 1 AND NEW.completed_at IS NOT NULL) OR (CASE WHEN json_valid(NEW.active_tags) THEN json_type(NEW.active_tags) != 'array' ELSE 1 END) OR (typeof(NEW.name_key) != 'text' OR NEW.name_key = '' OR NEW.name_key != trim(NEW.name_key))
            BEGIN SELECT RAISE(ABORT, 'items: a value breaks a field rule'); END;

CREATE TRIGGER items_name_key_guard_insert
        BEFORE INSERT ON items
        WHEN NEW.name_key IS NOT listr_item_name_key(NEW.name)
        BEGIN
            SELECT RAISE(ABORT, 'items: a value breaks a field rule');
        END;

CREATE TRIGGER items_name_key_guard_update
        BEFORE UPDATE OF name, name_key ON items
        WHEN NEW.name_key IS NOT listr_item_name_key(NEW.name)
        BEGIN
            SELECT RAISE(ABORT, 'items: a value breaks a field rule');
        END;

CREATE UNIQUE INDEX idx_items_list_name_key ON items(list_id, name_key);

CREATE TABLE item_name_key_metadata (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            algorithm_version INTEGER NOT NULL,
            unicode_version TEXT NOT NULL
        );

CREATE TRIGGER items_name_trim_guard_insert
            BEFORE INSERT ON items
            WHEN NEW.name IS NOT listr_normalize_item_name(NEW.name)
            BEGIN SELECT RAISE(ABORT, 'items: a value breaks a field rule'); END;

CREATE TRIGGER items_name_trim_guard_update
            BEFORE UPDATE OF name ON items
            WHEN NEW.name IS NOT listr_normalize_item_name(NEW.name)
            BEGIN SELECT RAISE(ABORT, 'items: a value breaks a field rule'); END;

CREATE TRIGGER lists_tag_settings_insert
            BEFORE INSERT ON lists
            WHEN NEW.tag_mode NOT IN ('single', 'multi')
              OR typeof(NEW.tag_show_on_items) != 'integer'
              OR NEW.tag_show_on_items NOT IN (0, 1)
              OR typeof(NEW.tag_only_item_tags) != 'integer'
              OR NEW.tag_only_item_tags NOT IN (0, 1)
              OR CASE WHEN json_valid(NEW.tag_colors) AND json_type(NEW.tag_colors) = 'object' THEN EXISTS (SELECT 1 FROM json_each(NEW.tag_colors) WHERE type != 'integer' OR value NOT BETWEEN 0 AND 6) ELSE 1 END
            BEGIN SELECT RAISE(ABORT, 'lists: a tag setting breaks a field rule'); END;

CREATE TRIGGER lists_tag_settings_update
            BEFORE UPDATE OF tag_mode, tag_show_on_items, tag_only_item_tags, tag_colors ON lists
            WHEN NEW.tag_mode NOT IN ('single', 'multi')
              OR typeof(NEW.tag_show_on_items) != 'integer'
              OR NEW.tag_show_on_items NOT IN (0, 1)
              OR typeof(NEW.tag_only_item_tags) != 'integer'
              OR NEW.tag_only_item_tags NOT IN (0, 1)
              OR CASE WHEN json_valid(NEW.tag_colors) AND json_type(NEW.tag_colors) = 'object' THEN EXISTS (SELECT 1 FROM json_each(NEW.tag_colors) WHERE type != 'integer' OR value NOT BETWEEN 0 AND 6) ELSE 1 END
            BEGIN SELECT RAISE(ABORT, 'lists: a tag setting breaks a field rule'); END;

CREATE TRIGGER items_due_schedule_insert
            BEFORE INSERT ON items
            WHEN (
    (NEW.date IS NULL AND (
        NEW.due_time IS NOT NULL OR NEW.due_timezone IS NOT NULL
        OR NEW.due_at IS NOT NULL))
    OR (NEW.due_time IS NULL) IS NOT (NEW.due_timezone IS NULL)
    OR (NEW.due_time IS NULL) IS NOT (NEW.due_at IS NULL)
    OR (NEW.due_time IS NOT NULL AND (
        typeof(NEW.due_time) != 'text'
        OR NEW.due_time NOT GLOB '[0-2][0-9]:[0-5][0-9]'))
    OR (NEW.due_timezone IS NOT NULL AND typeof(NEW.due_timezone) != 'text')
    OR (NEW.due_at IS NOT NULL AND typeof(NEW.due_at) != 'text')
)
            BEGIN SELECT RAISE(ABORT, 'items: a due time, zone and date must go together'); END;

CREATE TRIGGER items_due_schedule_update
            BEFORE UPDATE ON items
            WHEN (
    (NEW.date IS NULL AND (
        NEW.due_time IS NOT NULL OR NEW.due_timezone IS NOT NULL
        OR NEW.due_at IS NOT NULL))
    OR (NEW.due_time IS NULL) IS NOT (NEW.due_timezone IS NULL)
    OR (NEW.due_time IS NULL) IS NOT (NEW.due_at IS NULL)
    OR (NEW.due_time IS NOT NULL AND (
        typeof(NEW.due_time) != 'text'
        OR NEW.due_time NOT GLOB '[0-2][0-9]:[0-5][0-9]'))
    OR (NEW.due_timezone IS NOT NULL AND typeof(NEW.due_timezone) != 'text')
    OR (NEW.due_at IS NOT NULL AND typeof(NEW.due_at) != 'text')
)
            BEGIN SELECT RAISE(ABORT, 'items: a due time, zone and date must go together'); END;

CREATE TABLE reminder_installations (
            id INTEGER PRIMARY KEY,
            secret_hash TEXT NOT NULL UNIQUE,
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
            timezone TEXT NOT NULL,
            all_day_time TEXT NOT NULL DEFAULT '09:00',
            quiet_start TEXT DEFAULT '22:00',
            quiet_end TEXT DEFAULT '08:00',
            daily_cap INTEGER NOT NULL DEFAULT 10
                CHECK (daily_cap BETWEEN 1 AND 50),
            spacing_minutes INTEGER NOT NULL DEFAULT 10
                CHECK (spacing_minutes BETWEEN 1 AND 60),
            paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
            content_privacy TEXT NOT NULL DEFAULT 'generic'
                CHECK (content_privacy IN ('generic', 'counts', 'names')),
            overdue_repeat_days INTEGER
                CHECK (overdue_repeat_days IS NULL
                       OR overdue_repeat_days BETWEEN 1 AND 30),
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL, anchor_activated_at TEXT, timezone_activated_at TEXT,
            CHECK ((quiet_start IS NULL) = (quiet_end IS NULL))
        );

CREATE TABLE reminder_enrollments (
            installation_id INTEGER NOT NULL
                REFERENCES reminder_installations(id) ON DELETE CASCADE,
            room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
            token_hash TEXT NOT NULL,
            authorization_version INTEGER NOT NULL CHECK (authorization_version >= 1),
            status TEXT NOT NULL CHECK (status IN ('active', 'opted_out', 'revoked')),
            mode TEXT NOT NULL DEFAULT 'daily_summary'
                CHECK (mode IN ('quiet', 'daily_summary', 'scheduled', 'custom')),
            summary_time TEXT NOT NULL DEFAULT '09:00',
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
            activated_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL, policy_activated_at TEXT, summary_activated_at TEXT,
            PRIMARY KEY (installation_id, room_id)
        );

CREATE INDEX idx_reminder_enrollments_room ON reminder_enrollments(room_id);

CREATE INDEX idx_reminder_enrollments_token ON reminder_enrollments(token_hash);

CREATE TABLE reminder_processed_ops (
            id INTEGER PRIMARY KEY,
            scope TEXT NOT NULL CHECK (scope IN ('installation', 'enrollment')),
            installation_id INTEGER NOT NULL
                REFERENCES reminder_installations(id) ON DELETE CASCADE,
            room_id INTEGER REFERENCES rooms(id) ON DELETE CASCADE,
            op_id TEXT NOT NULL,
            request_hash TEXT NOT NULL,
            response_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            CHECK ((scope = 'installation') = (room_id IS NULL))
        );

CREATE UNIQUE INDEX idx_reminder_processed_ops_installation ON reminder_processed_ops(installation_id, op_id) WHERE scope = 'installation';

CREATE UNIQUE INDEX idx_reminder_processed_ops_enrollment ON reminder_processed_ops(installation_id, room_id, op_id) WHERE scope = 'enrollment';

CREATE INDEX idx_reminder_processed_ops_created_at ON reminder_processed_ops(created_at);

CREATE TRIGGER items_track_update 
        AFTER UPDATE ON items
        WHEN NEW.changed_seq IS OLD.changed_seq
        BEGIN
            UPDATE rooms SET change_seq = change_seq + 1
            WHERE id = (SELECT room_id FROM lists WHERE id = NEW.list_id);
            UPDATE items
            SET changed_seq = COALESCE(
                    (SELECT change_seq FROM rooms WHERE id = (SELECT room_id FROM lists WHERE id = NEW.list_id)),
                    changed_seq)
            WHERE id = NEW.id;
        END;

CREATE TABLE reminder_policies (
            id INTEGER PRIMARY KEY,
            installation_id INTEGER NOT NULL,
            room_id INTEGER NOT NULL,
            scope TEXT NOT NULL CHECK (scope IN ('room', 'list', 'item')),
            list_id INTEGER REFERENCES lists(id) ON DELETE CASCADE,
            item_id INTEGER REFERENCES items(id) ON DELETE CASCADE,
            state TEXT NOT NULL CHECK (state IN ('inherit', 'off', 'replace')),
            preset TEXT CHECK (preset IN ('quiet', 'daily_summary', 'scheduled', 'custom')),
            summary_enabled INTEGER NOT NULL CHECK (summary_enabled IN (0, 1)),
            revision INTEGER NOT NULL CHECK (revision >= 1),
            activated_at TEXT NOT NULL,
            FOREIGN KEY (installation_id, room_id)
                REFERENCES reminder_enrollments(installation_id, room_id) ON DELETE CASCADE,
            CHECK ((scope = 'room' AND list_id IS NULL AND item_id IS NULL
                    AND preset IS NULL AND state = 'replace')
                OR (scope = 'list' AND list_id IS NOT NULL AND item_id IS NULL)
                OR (scope = 'item' AND list_id IS NULL AND item_id IS NOT NULL)),
            CHECK (scope = 'room' OR (state = 'replace') = (preset IS NOT NULL))
        );

CREATE UNIQUE INDEX idx_reminder_policies_room ON reminder_policies(installation_id, room_id) WHERE scope = 'room';

CREATE UNIQUE INDEX idx_reminder_policies_list ON reminder_policies(installation_id, list_id) WHERE scope = 'list';

CREATE UNIQUE INDEX idx_reminder_policies_item ON reminder_policies(installation_id, item_id) WHERE scope = 'item';

CREATE TRIGGER reminder_policies_ownership_insert
            BEFORE INSERT ON reminder_policies
            WHEN (NEW.scope = 'list' AND NOT EXISTS (
                SELECT 1 FROM lists WHERE id = NEW.list_id AND room_id = NEW.room_id))
              OR (NEW.scope = 'item' AND NOT EXISTS (
                SELECT 1 FROM items i JOIN lists l ON l.id = i.list_id
                WHERE i.id = NEW.item_id AND l.room_id = NEW.room_id))
            BEGIN SELECT RAISE(ABORT, 'policy target outside room'); END;

CREATE TRIGGER reminder_policies_ownership_update
            BEFORE UPDATE ON reminder_policies
            WHEN (NEW.scope = 'list' AND NOT EXISTS (
                SELECT 1 FROM lists WHERE id = NEW.list_id AND room_id = NEW.room_id))
              OR (NEW.scope = 'item' AND NOT EXISTS (
                SELECT 1 FROM items i JOIN lists l ON l.id = i.list_id
                WHERE i.id = NEW.item_id AND l.room_id = NEW.room_id))
            BEGIN SELECT RAISE(ABORT, 'policy target outside room'); END;

CREATE TABLE reminder_policy_rules (
            policy_id INTEGER NOT NULL REFERENCES reminder_policies(id) ON DELETE CASCADE,
            position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
            kind TEXT NOT NULL CHECK (kind IN ('relative', 'fixed')),
            basis TEXT,
            amount INTEGER,
            fixed_id TEXT UNIQUE,
            wall_date TEXT,
            wall_time TEXT,
            timezone TEXT,
            instant TEXT,
            activation TEXT,
            PRIMARY KEY (policy_id, position),
            CHECK ((kind = 'relative' AND basis IS NOT NULL AND amount IS NOT NULL AND basis IN ('at_due', 'elapsed', 'calendar')
                    AND typeof(amount) = 'integer'
                    AND ((basis = 'at_due' AND amount = 0)
                      OR (basis = 'elapsed' AND amount BETWEEN 1 AND 525600)
                      OR (basis = 'calendar' AND amount BETWEEN 1 AND 365))
                    AND fixed_id IS NULL AND wall_date IS NULL AND wall_time IS NULL
                    AND timezone IS NULL AND instant IS NULL AND activation IS NULL)
                OR (kind = 'fixed' AND basis IS NULL AND amount IS NULL
                    AND fixed_id IS NOT NULL AND wall_date IS NOT NULL
                    AND wall_time IS NOT NULL AND timezone IS NOT NULL
                    AND instant IS NOT NULL AND activation IS NOT NULL))
        );

CREATE UNIQUE INDEX idx_reminder_rules_relative ON reminder_policy_rules(policy_id, basis, amount) WHERE kind = 'relative';

CREATE UNIQUE INDEX idx_reminder_rules_fixed_instant ON reminder_policy_rules(policy_id, instant) WHERE kind = 'fixed';

INSERT INTO sqlite_sequence VALUES ('items', 0);
INSERT INTO item_name_key_metadata VALUES (1, 1, '15.1.0');
PRAGMA user_version = 18;
