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
| `GET /api/session` | | `{ user, registrationEnabled }`, `user` ist `null` ohne Anmeldung |
| `GET /api/captcha` | | `{ id, svg, expiresInSeconds }` |
| `POST /api/auth/register` | `username`, `password`, `captchaId`, `captchaAnswer` | 201 `{ user }` |
| `POST /api/auth/login` | `username`, `password` | `{ user }` |
| `POST /api/auth/logout` | | 204 |
| `POST /api/auth/password` | `currentPassword`, `newPassword` | 204, meldet andere Geräte ab |

Fehlercodes: `CAPTCHA_WRONG` (derselbe Code darf erneut versucht werden), `CAPTCHA_EXPIRED` (neues Bild nötig), `USERNAME_TAKEN`, `REGISTRATION_DISABLED`, `INVALID_CREDENTIALS`, `WRONG_PASSWORD`.

## Listen

| Anfrage | Wer | Body | Antwort |
|---|---|---|---|
| `GET /api/lists` | angemeldet | | `{ lists }` mit `total` und `done` |
| `POST /api/lists` | angemeldet | `name`, `description?`, `visibility?` | 201 `{ list }` |
| `GET /api/lists/:id` | lesen | | `{ list }` mit `items` |
| `PATCH /api/lists/:id` | Eigentümer | `name?`, `description?`, `visibility?`, `removeMembers?` | `{ list }` |
| `DELETE /api/lists/:id` | Eigentümer | | 204 |
| `POST /api/lists/:id/share-link` | Eigentümer | | `{ list }` mit neuem `shareToken`, der alte ist ungültig |

`role` ist `owner`, `write`, `read` oder `link`. `shareToken` sieht nur der Eigentümer.

Der Wechsel auf `private` mit vorhandenen Mitgliedern ergibt 409 `HAS_MEMBERS`, bis `removeMembers: true` mitgeschickt wird.

## Mitglieder

| Anfrage | Wer | Body | Antwort |
|---|---|---|---|
| `GET /api/lists/:id/members` | Eigentümer | | `{ members }` |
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

## Live-Aktualisierung

`GET /api/events` (angemeldet) oder `GET /api/events?share=<token>` liefert Server-Sent Events:

```
event: ready
data: {}

event: list
data: {"id":"90efe11c-…","version":7}
```

`list` meldet nur, dass sich etwas geändert hat, den Inhalt lädt der Client über die API. `version: null` bedeutet, dass die Liste gelöscht wurde.

## Zustand

`GET /healthz` antwortet mit 200 `{"status":"ok"}` oder mit 503, wenn die Datenbank nicht erreichbar ist.
