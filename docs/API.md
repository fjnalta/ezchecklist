# API

JSON over HTTP under `/api`. Signing in uses a session cookie; share links do not require signing in.

**Writing requests** (`POST`, `PATCH`, `DELETE`) need `X-Requested-With: ezChecklist` and, if they have a body, `Content-Type: application/json`. Unknown fields are refused.

**Errors** always have this form. The messages are in German, as they are shown to the user. For invalid input, `field` names the affected field:

```json
{ "error": { "code": "INVALID_INPUT", "message": "Der Name darf nicht leer sein.", "field": "name" } }
```

| Status | Meaning |
|---|---|
| 400 | Invalid input |
| 401 | Not signed in or wrong credentials |
| 403 | Missing permission or failed CSRF check |
| 404 | Does not exist. Also used for lists without access, so that their existence is not revealed. |
| 409 | Conflict |
| 413 | Request larger than 32 KB |
| 429 | Too many requests |
| 500 | Internal error, details only in the server log |

## Account

| Request | Body | Response |
|---|---|---|
| `GET /api/session` | | `{ user, registrationEnabled }`, `user` is `null` when not signed in, otherwise `{ id, username, displayName, isAdmin }` |
| `GET /api/captcha` | | `{ id, svg, expiresInSeconds }` |
| `POST /api/auth/register` | `username`, `displayName?`, `password`, `captchaId`, `captchaAnswer` | 201 `{ user }` |
| `POST /api/auth/login` | `username`, `password` | `{ user }` |
| `POST /api/auth/logout` | | 204 |
| `PATCH /api/auth/profile` | `displayName` | `{ user }` |
| `POST /api/auth/password` | `currentPassword`, `newPassword` | 204, signs out other devices |

Signing in and inviting use the `username`. `displayName` is the visible name (1 to 50 characters, not unique); if it is omitted during registration, the `username` is used.

Error codes: `CAPTCHA_WRONG` (the same challenge may be tried again), `CAPTCHA_EXPIRED` (a new image is needed), `USERNAME_TAKEN`, `REGISTRATION_DISABLED`, `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED`, `WRONG_PASSWORD`.

## Lists

| Request | Who | Body | Response |
|---|---|---|---|
| `GET /api/lists` | signed in | | `{ lists }` with `total` and `done` |
| `POST /api/lists` | signed in | `name`, `description?`, `visibility?` | 201 `{ list }` |
| `GET /api/lists/:id` | read | | `{ list }` with `groups` (`id`, `name`) and `items`, both in order |
| `PATCH /api/lists/:id` | owner | `name?`, `description?`, `visibility?`, `removeMembers?` | `{ list }` |
| `DELETE /api/lists/:id` | owner | | 204 |
| `POST /api/lists/:id/share-link` | owner | | `{ list }` with a new `shareToken`, the old one becomes invalid |

`role` is `owner`, `admin`, `write`, `read` or `link`. Administrators may do the same as the owner on all lists. Only owners and administrators see `shareToken`. `owner` is the display name of the owner and is missing when the list is accessed through a share link.

Switching to `private` while there are members results in 409 `HAS_MEMBERS` until `removeMembers: true` is sent along.

## Members

| Request | Who | Body | Response |
|---|---|---|---|
| `GET /api/lists/:id/members` | owner | | `{ members }` with `id`, `username`, `displayName`, `role` |
| `POST /api/lists/:id/members` | owner | `username`, `role` | 201 `{ members }` |
| `PATCH /api/lists/:id/members/:userId` | owner | `role` | `{ members }` |
| `DELETE /api/lists/:id/members/:userId` | owner or the member themselves | | 204 |

## Items

| Request | Body | Response |
|---|---|---|
| `POST /api/lists/:id/items` | `id` (UUID), `name`, `quantity?`, `done?`, `groupId?`, `position?` | 201, or 200 when repeated, `{ item, version }` |
| `PATCH /api/lists/:id/items/:itemId` | `name?`, `quantity?`, `done?`, `doneAt?`, `resetAt?`, `groupId?`, `position?`, `expected?` | `{ item, version }` |
| `DELETE /api/lists/:id/items/:itemId` | | `{ version }`, even if the item is already gone |

All three require write permission and can be repeated safely.

`expected` contains the values before the edit, e.g. `{ "name": "Gouda", "expected": { "name": "Cheese" } }`. If the value has changed in the meantime, the server answers with 409 `ITEM_CONFLICT` and the current item in `error.item`.

Items are sorted by `position`, a number, within their group. To move an item, send a number between those of its new neighbours. Without `position`, new items and items that change their group go to the end. `groupId: null` means no group; a group that does not exist (any more) is treated the same way, so that no item is lost.

Three fields tell who checked an item off and when. The server sets them when `done` changes from `false` to `true` and clears them when the item is open again:

- `doneBy`: display name of the person, `null` for guests and deleted accounts. Missing when the list is accessed through a share link.
- `doneByGuest`: `true` if it happened through a share link
- `doneAt`: time, `null` if unknown (items created with `done: true`, which is how a deletion is undone, or checked off before version 1.4.0)

`resetBy`, `resetByGuest` and `resetAt` tell the same about opening the item again. They are set when `done` changes from `true` to `false` and cleared when it is checked off again.

Only the time can be sent along, `doneAt` with `done: true` and `resetAt` with `done: false`, as ISO 8601 in UTC, so that changes made offline get the right time. Without it, or if it is in the future, the current time is used.

## Groups

| Request | Body | Response |
|---|---|---|
| `POST /api/lists/:id/groups` | `name` | 201 `{ list }`, the new group is the last one |
| `PATCH /api/lists/:id/groups/:groupId` | `name` | `{ list }` |
| `PUT /api/lists/:id/groups/order` | `ids` (all groups in the desired order) | `{ list }` |
| `DELETE /api/lists/:id/groups/:groupId` | | `{ list }`, the items stay without a group |

All of them require write permission.

## Share links

`GET /api/shared/:token` returns the list. Under `/api/shared/:token/items` and `/api/shared/:token/groups`, the same requests are available as for items and groups. Nothing else can be reached through the link.

## Administration

Only for administrators, everybody else receives 403. Administrators change lists of others through `/api/lists/:id`.

| Request | Body | Response |
|---|---|---|
| `GET /api/admin/users?search=&page=` | | `{ users, total, pageSize }`, searches username and display name |
| `POST /api/admin/users` | `username` | 201 `{ user, password }` |
| `PATCH /api/admin/users/:userId` | `isAdmin?`, `disabled?` | 204 |
| `POST /api/admin/users/:userId/reset-password` | | `{ password }` |
| `DELETE /api/admin/users/:userId` | | 204, also deletes all lists of the account |
| `GET /api/admin/lists?search=&page=` | | `{ lists, total, pageSize }`, searches name and owner; `owner` is the display name, `ownerUsername` the username |

Changes to your own account result in 400 `IS_SELF`.

## Live updates

`GET /api/events` (signed in) or `GET /api/events?share=<token>` delivers Server-Sent Events:

```
event: ready
data: {}

event: list
data: {"id":"90efe11c-…","version":7}
```

`list` only reports that something has changed; the client fetches the content through the API. `version: null` means that the list no longer exists. For lists they are not part of, administrators receive the event `foreign-list` with the same content instead.

`names` (without content) means that a display name has changed. It is sent to the person's own devices, to all members of their lists, to everybody with access to a list on which they checked something off or reset it, and to administrators.

## Health

`GET /healthz` answers with 200 `{"status":"ok"}`, or with 503 if the database cannot be reached.
