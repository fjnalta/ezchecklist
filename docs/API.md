# API

JSON über HTTP unter `/api`. Die Anmeldung läuft über ein Session-Cookie, Freigabelinks brauchen keine.

**Schreibende Anfragen** (`POST`, `PATCH`, `DELETE`) benötigen `X-Requested-With: ezChecklist` und, falls sie einen Body haben, `Content-Type: application/json`. Unbekannte Felder werden abgelehnt.

**Fehler** haben immer diese Form. `field` nennt bei Eingabefehlern das betroffene Feld:

```json
{ "error": { "code": "INVALID_INPUT", "message": "Der Name darf nicht leer sein.", "field": "name" } }
```

| Status | Bedeutung |
|---|---|
| 400 | Ungültige Eingabe |
| 401 | Nicht angemeldet oder falsche Zugangsdaten |
| 403 | Fehlende Berechtigung oder CSRF-Prüfung fehlgeschlagen |
| 404 | Nicht vorhanden. Gilt auch für Listen ohne Zugriff, damit ihre Existenz nicht verraten wird. |
| 409 | Konflikt |
| 413 | Anfrage größer als 32 KB |
| 429 | Zu viele Anfragen |
| 500 | Interner Fehler, Details nur im Server-Protokoll |

## Konto

| Anfrage | Body | Antwort |
|---|---|---|
| `GET /api/session` | | `{ user, registrationEnabled }`, `user` ist `null` ohne Anmeldung, sonst `{ id, username, displayName, isAdmin }` |
| `GET /api/captcha` | | `{ id, svg, expiresInSeconds }` |
| `POST /api/auth/register` | `username`, `displayName?`, `password`, `captchaId`, `captchaAnswer` | 201 `{ user }` |
| `POST /api/auth/login` | `username`, `password` | `{ user }` |
| `POST /api/auth/logout` | | 204 |
| `PATCH /api/auth/profile` | `displayName` | `{ user }` |
| `POST /api/auth/password` | `currentPassword`, `newPassword` | 204, meldet andere Geräte ab |

Angemeldet und eingeladen wird mit dem `username`. `displayName` ist der sichtbare Name (1 bis 50 Zeichen, nicht eindeutig); ohne Angabe gilt bei der Registrierung der `username`.

Fehlercodes: `CAPTCHA_WRONG` (derselbe Code darf erneut versucht werden), `CAPTCHA_EXPIRED` (neues Bild nötig), `USERNAME_TAKEN`, `REGISTRATION_DISABLED`, `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED`, `WRONG_PASSWORD`.

## Listen

| Anfrage | Wer | Body | Antwort |
|---|---|---|---|
| `GET /api/lists` | angemeldet | | `{ lists }` mit `total` und `done` |
| `POST /api/lists` | angemeldet | `name`, `description?`, `visibility?` | 201 `{ list }` |
| `GET /api/lists/:id` | lesen | | `{ list }` mit `items` |
| `PATCH /api/lists/:id` | Eigentümer | `name?`, `description?`, `visibility?`, `removeMembers?` | `{ list }` |
| `DELETE /api/lists/:id` | Eigentümer | | 204 |
| `POST /api/lists/:id/share-link` | Eigentümer | | `{ list }` mit neuem `shareToken`, der alte ist ungültig |

`role` ist `owner`, `admin`, `write`, `read` oder `link`. Admins dürfen auf allen Listen dasselbe wie der Eigentümer. `shareToken` sehen nur Eigentümer und Admins. `owner` ist der Anzeigename des Eigentümers und fehlt beim Zugriff über einen Freigabelink.

Der Wechsel auf `private` mit vorhandenen Mitgliedern ergibt 409 `HAS_MEMBERS`, bis `removeMembers: true` mitgeschickt wird.

## Mitglieder

| Anfrage | Wer | Body | Antwort |
|---|---|---|---|
| `GET /api/lists/:id/members` | Eigentümer | | `{ members }` mit `id`, `username`, `displayName`, `role` |
| `POST /api/lists/:id/members` | Eigentümer | `username`, `role` | 201 `{ members }` |
| `PATCH /api/lists/:id/members/:userId` | Eigentümer | `role` | `{ members }` |
| `DELETE /api/lists/:id/members/:userId` | Eigentümer oder die Person selbst | | 204 |

## Einträge

| Anfrage | Body | Antwort |
|---|---|---|
| `POST /api/lists/:id/items` | `id` (UUID), `name`, `quantity?`, `done?` | 201, bei Wiederholung 200 `{ item, version }` |
| `PATCH /api/lists/:id/items/:itemId` | `name?`, `quantity?`, `done?`, `expected?` | `{ item, version }` |
| `DELETE /api/lists/:id/items/:itemId` | | `{ version }`, auch wenn der Eintrag schon fehlt |

Alle drei brauchen Schreibrecht und dürfen gefahrlos wiederholt werden.

`expected` enthält die Werte vor der Bearbeitung, z. B. `{ "name": "Gouda", "expected": { "name": "Käse" } }`. Steht dort inzwischen etwas anderes, antwortet der Server mit 409 `ITEM_CONFLICT` und dem aktuellen Eintrag in `error.item`.

## Freigabelinks

`GET /api/shared/:token` liefert die Liste. Unter `/api/shared/:token/items` gelten dieselben Anfragen wie bei Einträgen. Alles andere ist über den Link nicht erreichbar.

## Verwaltung

Nur für Admins, alle anderen erhalten 403. Fremde Listen ändern Admins über `/api/lists/:id`.

| Anfrage | Body | Antwort |
|---|---|---|
| `GET /api/admin/users?search=&page=` | | `{ users, total, pageSize }` |
| `POST /api/admin/users` | `username` | 201 `{ user, password }` |
| `PATCH /api/admin/users/:userId` | `isAdmin?`, `disabled?` | 204 |
| `POST /api/admin/users/:userId/reset-password` | | `{ password }` |
| `DELETE /api/admin/users/:userId` | | 204, löscht auch alle Listen des Kontos |
| `GET /api/admin/lists?search=&page=` | | `{ lists, total, pageSize }`, sucht in Name und Eigentümer; `owner` ist der Anzeigename, `ownerUsername` der Benutzername |

Änderungen am eigenen Konto ergeben 400 `IS_SELF`.

## Live-Aktualisierung

`GET /api/events` (angemeldet) oder `GET /api/events?share=<token>` liefert Server-Sent Events:

```
event: ready
data: {}

event: list
data: {"id":"90efe11c-…","version":7}
```

`list` meldet nur, dass sich etwas geändert hat, den Inhalt lädt der Client über die API. `version: null` bedeutet, dass die Liste gelöscht wurde. Admins erhalten für Listen, an denen sie nicht beteiligt sind, stattdessen das Ereignis `foreign-list` mit demselben Inhalt.

`names` (ohne Inhalt) bedeutet, dass sich ein Anzeigename geändert hat. Es geht an die eigenen Geräte, an alle Mitglieder der eigenen Listen und an Admins.

## Zustand

`GET /healthz` antwortet mit 200 `{"status":"ok"}` oder mit 503, wenn die Datenbank nicht erreichbar ist.
