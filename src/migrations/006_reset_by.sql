-- Who opened a checked off item again and when, same rules as for done_by. An
-- item has either these values or those in done_*, never both.
ALTER TABLE list_items
    ADD COLUMN reset_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER done_at,
    ADD COLUMN reset_by_guest TINYINT(1) NOT NULL DEFAULT 0 AFTER reset_by,
    ADD COLUMN reset_at DATETIME(3) NULL AFTER reset_by_guest,
    ADD CONSTRAINT fk_items_reset_by FOREIGN KEY (reset_by) REFERENCES users (id) ON DELETE SET NULL;
