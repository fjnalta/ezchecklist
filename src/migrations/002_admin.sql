-- Administrators and locked accounts
ALTER TABLE users
    ADD COLUMN is_admin TINYINT(1) NOT NULL DEFAULT 0,
    ADD COLUMN disabled TINYINT(1) NOT NULL DEFAULT 0,
    ADD KEY ix_users_admin (is_admin);
