# Database

MySQL 9.7 LTS, InnoDB, `utf8mb4`. All times are UTC. The schema is in [src/migrations](../src/migrations).

```mermaid
erDiagram
    users ||--o{ lists : owns
    users ||--o{ list_permissions : receives
    users ||--o{ sessions : has
    lists ||--o{ list_items : contains
    lists ||--o{ list_groups : "is structured by"
    list_groups |o--o{ list_items : groups
    lists ||--o{ list_permissions : grants
    users |o--o{ list_items : "checks off, resets"
```

IDs are random UUIDs. The client assigns the IDs of items, so that items can be created offline and safely sent more than once.

## Tables

**users**: `id`, `username` (unique, case-insensitive; for signing in and inviting), `display_name` (visible name, not unique, defaults to `username`), `password_hash` (Argon2id), `created_at`, `is_admin`, `disabled` (locked)

**lists**

| Column | Meaning |
|---|---|
| `id` | UUID |
| `owner_id` | Creator and owner |
| `name`, `description` | The description is optional |
| `visibility` | `private`, `shared` or `public` |
| `share_token` | Secret part of the share link. A CHECK constraint ensures that public lists, and only those, have one. |
| `version` | Increases with every change to the list, its items or its permissions |
| `created_at`, `updated_at` | |

**list_groups**: `id`, `list_id`, `name`, `position`

**list_items**: `id`, `list_id`, `group_id` (`NULL` without a group), `position` (order within the group, see [ARCHITECTURE](ARCHITECTURE.md#collaboration)), `name`, `quantity` (optional, free text such as "2 kg"), `done`, `done_by` (who checked it off, `NULL` if open, a guest or unknown), `done_by_guest` (checked off through a share link), `done_at` (when, `NULL` if open or unknown), `reset_by`, `reset_by_guest`, `reset_at` (the same for opening it again, empty while the item is checked off), `created_at`, `updated_at`

**list_permissions**: `list_id` and `user_id` (composite primary key), `role` (`read` or `write`), `created_at`

**sessions**: `id_hash` (SHA-256 of the session ID), `user_id`, `data`, `created_at`, `expires_at`

**captchas**: `id`, `answer_hash`, `attempts`, `expires_at`

**schema_migrations**: `name`, `applied_at`

When a user or a list is deleted, MySQL removes all dependent rows through foreign keys with `ON DELETE CASCADE`. When a group is deleted, its items stay without a group (`ON DELETE SET NULL`). In the same way, items that a deleted user checked off or reset in lists of others stay without a name. The app deletes expired sessions and CAPTCHAs every 15 minutes.

## Indexes

| Index | Purpose |
|---|---|
| `uq_users_username` | Signing in, inviting |
| `uq_lists_share_token` | Access through a share link |
| `ix_users_admin` | Check that an administrator remains |
| `ix_lists_owner` | Overview of own lists |
| `ix_items_list` | Items of a list |
| `ix_groups_list` | Groups of a list in order |
| `ix_permissions_user` | Lists shared with me |
| `ix_sessions_user`, `ix_sessions_expires`, `ix_captchas_expires` | Signing out all devices, cleaning up |

## Migrations

On startup, the app runs all files from `src/migrations` that are not yet listed in `schema_migrations`, sorted by name. A lock prevents two instances from migrating at the same time.

To make a change:

1. Create a file with the next number, e.g. `007_item_note.sql`.
2. Only add things (`ADD COLUMN ... NULL`, `CREATE TABLE`), never delete data.
3. Never change files that have been released.

MySQL cannot roll back DDL statements. If a migration fails halfway, the app does not start and the previous backup has to be restored. Therefore: one step per file, and back up before updating.
