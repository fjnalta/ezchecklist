-- Who checked an item off and when. done_by is NULL for open items, for guests
-- with a share link (done_by_guest) and for deleted accounts. For everything
-- checked off before this version neither person nor time is known.
ALTER TABLE list_items
    ADD COLUMN done_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER done,
    ADD COLUMN done_by_guest TINYINT(1) NOT NULL DEFAULT 0 AFTER done_by,
    ADD COLUMN done_at DATETIME(3) NULL AFTER done_by_guest,
    ADD CONSTRAINT fk_items_done_by FOREIGN KEY (done_by) REFERENCES users (id) ON DELETE SET NULL;
