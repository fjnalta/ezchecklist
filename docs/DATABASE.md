# Datenbank

MySQL 9.7 LTS, InnoDB, `utf8mb4`. Alle Zeiten sind UTC. Das Schema steht in [src/migrations](../src/migrations).

```mermaid
erDiagram
    users ||--o{ lists : besitzt
    users ||--o{ list_permissions : erhält
    users ||--o{ sessions : hat
    lists ||--o{ list_items : enthält
    lists ||--o{ list_permissions : gewährt
```

IDs sind zufällige UUIDs. IDs von Einträgen vergibt der Client, damit Einträge offline entstehen und gefahrlos mehrfach gesendet werden können.

## Tabellen

**users**: `id`, `username` (eindeutig, ohne Unterscheidung von Groß- und Kleinschreibung; für Anmeldung und Einladung), `display_name` (sichtbarer Name, nicht eindeutig, Standardwert ist `username`), `password_hash` (Argon2id), `created_at`, `is_admin`, `disabled` (gesperrt)

**lists**

| Spalte | Bedeutung |
|---|---|
| `id` | UUID |
| `owner_id` | Ersteller und Eigentümer |
| `name`, `description` | Beschreibung optional |
| `visibility` | `private`, `shared` oder `public` |
| `share_token` | Geheimer Teil des Freigabelinks. Eine CHECK-Bedingung stellt sicher, dass genau die öffentlichen Listen einen haben. |
| `version` | Steigt mit jeder Änderung an Liste, Einträgen oder Rechten |
| `created_at`, `updated_at` | |

**list_items**: `id`, `list_id`, `name`, `quantity` (optional, freier Text wie „2 kg“), `done`, `created_at`, `updated_at`

**list_permissions**: `list_id` und `user_id` (gemeinsamer Primärschlüssel), `role` (`read` oder `write`), `created_at`

**sessions**: `id_hash` (SHA-256 der Session-ID), `user_id`, `data`, `created_at`, `expires_at`

**captchas**: `id`, `answer_hash`, `attempts`, `expires_at`

**schema_migrations**: `name`, `applied_at`

Wird ein Benutzer oder eine Liste gelöscht, entfernt MySQL alle abhängigen Zeilen über Fremdschlüssel mit `ON DELETE CASCADE`. Abgelaufene Sitzungen und CAPTCHAs löscht die App alle 15 Minuten.

## Indizes

| Index | Zweck |
|---|---|
| `uq_users_username` | Anmeldung, Einladung |
| `uq_lists_share_token` | Zugriff über Freigabelink |
| `ix_users_admin` | Prüfung, dass ein Admin übrig bleibt |
| `ix_lists_owner` | Übersicht eigener Listen |
| `ix_items_list` | Einträge einer Liste in Reihenfolge |
| `ix_permissions_user` | Mit mir geteilte Listen |
| `ix_sessions_user`, `ix_sessions_expires`, `ix_captchas_expires` | Abmelden aller Geräte, Aufräumen |

## Migrationen

Beim Start führt die App alle Dateien aus `src/migrations` aus, die noch nicht in `schema_migrations` stehen, sortiert nach Namen. Ein Lock verhindert, dass zwei Instanzen gleichzeitig migrieren.

Neue Änderung:

1. Datei mit der nächsten Nummer anlegen, z. B. `004_item_category.sql`.
2. Nur ergänzen (`ADD COLUMN ... NULL`, `CREATE TABLE`), keine Daten löschen.
3. Ausgelieferte Dateien nie mehr ändern.

MySQL kann DDL-Befehle nicht zurückrollen. Bricht eine Migration in der Mitte ab, startet die App nicht, und das vorherige Backup muss eingespielt werden. Deshalb: ein Schritt je Datei und vor Updates sichern.
