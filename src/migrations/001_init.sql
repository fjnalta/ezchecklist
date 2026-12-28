-- Base schema. Never change this file after the first release,
-- add new files (002_....sql) instead.

CREATE TABLE IF NOT EXISTS users (
    id            CHAR(36)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    username      VARCHAR(32)  NOT NULL,
    password_hash VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at    DATETIME(3)  NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS lists (
    id          CHAR(36)      CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    owner_id    CHAR(36)      CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name        VARCHAR(100)  NOT NULL,
    description VARCHAR(1000) NULL,
    visibility  ENUM('private', 'shared', 'public') NOT NULL DEFAULT 'private',
    share_token VARCHAR(64)   CHARACTER SET ascii COLLATE ascii_bin NULL,
    version     BIGINT UNSIGNED NOT NULL DEFAULT 1,
    created_at  DATETIME(3)   NOT NULL,
    updated_at  DATETIME(3)   NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_lists_share_token (share_token),
    KEY ix_lists_owner (owner_id, updated_at),
    CONSTRAINT fk_lists_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE CASCADE,
    -- Only public lists have a share link.
    CONSTRAINT ck_lists_token CHECK ((visibility = 'public') = (share_token IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS list_items (
    id         CHAR(36)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    list_id    CHAR(36)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name       VARCHAR(200) NOT NULL,
    quantity   VARCHAR(50)  NULL,
    done       TINYINT(1)   NOT NULL DEFAULT 0,
    created_at DATETIME(6)  NOT NULL,
    updated_at DATETIME(6)  NOT NULL,
    PRIMARY KEY (id),
    KEY ix_items_list (list_id, created_at),
    CONSTRAINT fk_items_list FOREIGN KEY (list_id) REFERENCES lists (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS list_permissions (
    list_id    CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id    CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    role       ENUM('read', 'write') NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (list_id, user_id),
    KEY ix_permissions_user (user_id),
    CONSTRAINT fk_permissions_list FOREIGN KEY (list_id) REFERENCES lists (id) ON DELETE CASCADE,
    CONSTRAINT fk_permissions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS sessions (
    -- SHA-256 of the session id: a database leak does not reveal usable cookies.
    id_hash    CHAR(64)    CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id    CHAR(36)    CHARACTER SET ascii COLLATE ascii_bin NULL,
    data       TEXT        NOT NULL,
    created_at DATETIME(3) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id_hash),
    KEY ix_sessions_user (user_id),
    KEY ix_sessions_expires (expires_at),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS captchas (
    id          CHAR(36)         CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    answer_hash CHAR(64)         CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    attempts    TINYINT UNSIGNED NOT NULL DEFAULT 0,
    expires_at  DATETIME(3)      NOT NULL,
    PRIMARY KEY (id),
    KEY ix_captchas_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
