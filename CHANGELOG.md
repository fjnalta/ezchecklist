# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [1.5.0] - 2026-12-30

### Added

- Items that were checked off and opened again show who reset them and when, with the same rules as for checking off
- Migration `006_reset_by.sql` adds three columns to `list_items`

### Changed

- Resetting a checked off item has to be confirmed

## [1.4.0] - 2026-12-29

### Added

- Checked off items show who checked them off and when. For items checked off offline, this is the time on the device. Visitors with a share link appear as "Gast" and do not see any names themselves
- Migration `005_done_by.sql` adds three columns to `list_items`; for items that are already checked off, person and time stay unknown

## [1.3.0] - 2026-12-29

### Added

- Groups structure the items of a list, for example by supermarket aisle. They can be renamed, reordered and deleted; the items of a deleted group stay on the list
- Items can be moved by dragging their handle with finger or mouse, with the arrow keys, and between groups in the edit dialog. This also works offline
- Migration `004_groups.sql` adds the table `list_groups` and two columns to `list_items`; existing items keep their order

### Changed

- The documentation is now in English

## [1.2.0] - 2026-12-29

### Added

- Display name: shown in lists instead of the username. It can be changed in the settings or chosen during registration. Signing in and inviting still use the username
- Migration `003_display_name.sql` adds a column to `users`; existing accounts get their username as display name

## [1.1.0] - 2026-12-29

### Added

- Administrator rights, granted with `src/cli/set-admin.js` or by other administrators
- Administration area: search, create, lock and delete accounts, reset passwords; search, edit and delete all lists
- Locked accounts lose access immediately
- Migration `002_admin.sql` adds two columns to `users`; existing data stays unchanged

## [1.0.0] - 2026-12-29

First version, written from scratch.

### Added

- Registration with CAPTCHA, sign-in, persistent sessions, changing the password
- Private, shared and public lists, read and write permissions, share links
- Items with quantity, checking off, editing, deleting with undo
- Live updates via Server-Sent Events
- Installable PWA with offline use and conflict resolution
- Docker setup with MySQL 9.7, migrations, backup and restore scripts

### Fixed (compared to the previous application)

- "CAPTCHA is wrong or expired" despite correct input: the solution is no longer stored in the session, see [ARCHITECTURE](docs/ARCHITECTURE.md#captcha)
- `caching_sha2_password`/RSA public key error: the database connection always uses TLS, see [ARCHITECTURE](docs/ARCHITECTURE.md#database-connection)
