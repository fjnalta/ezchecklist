-- Groups structure the items of a list. Both statements can be repeated or fail
-- as a whole. Existing items keep their order: the default position is the
-- creation time in seconds.
CREATE TABLE IF NOT EXISTS list_groups (
    id         CHAR(36)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    list_id    CHAR(36)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name       VARCHAR(60)  NOT NULL,
    position   INT          NOT NULL,
    PRIMARY KEY (id),
    KEY ix_groups_list (list_id, position),
    CONSTRAINT fk_groups_list FOREIGN KEY (list_id) REFERENCES lists (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE list_items
    ADD COLUMN group_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER list_id,
    ADD COLUMN position DOUBLE NOT NULL DEFAULT (TIMESTAMPDIFF(MICROSECOND, '2020-01-01', created_at) / 1000000),
    ADD CONSTRAINT fk_items_group FOREIGN KEY (group_id) REFERENCES list_groups (id) ON DELETE SET NULL;
