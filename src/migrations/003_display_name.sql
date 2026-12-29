-- Name shown to other people; the username is only used to sign in and to be
-- invited. The default gives existing accounts their username as well.
ALTER TABLE users
    ADD COLUMN display_name VARCHAR(50) NOT NULL DEFAULT (username) AFTER username;
