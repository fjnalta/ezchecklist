# Architecture

```mermaid
flowchart LR
    B["Browser / PWA<br>Service worker, IndexedDB"] -- HTTPS --> P[Reverse proxy]
    P -- HTTP --> A["app<br>Node.js, Express"]
    A -- TLS --> D[("db<br>MySQL 9.7")]
    A -. "Server-Sent Events" .-> B
```

A single Node process serves the user interface and the API. There is no build step; the browser runs the files from `public/` unchanged.

| Location | Purpose |
|---|---|
| `src/server.js` | Startup: configuration, waiting for MySQL, migrations, clean shutdown |
| `src/app.js` | Assembles middleware, API and user interface |
| `src/security.js` | HTTP headers, sessions, CSRF protection, rate limits |
| `src/services/access.js` | The **only** place that decides about access to lists |
| `src/services/` | Business logic and SQL |
| `src/routes/` | HTTP layer: validates input, calls the services |
| `src/realtime.js` | Distributes change notifications |
| `public/js/store.js` | State in the browser, cache, outbox |
| `public/js/ops.js` | Pure functions for pending changes |
| `public/js/drag.js` | Moving rows with finger or mouse |
| `public/sw.js` | Makes the user interface available offline |

## CAPTCHA

The previous application reported "CAPTCHA is wrong or expired" even though the input was correct. Its source code was not available for the rewrite. [test/captcha-regression.test.js](../test/captcha-regression.test.js) therefore rebuilds the usual pattern, with the solution stored in the session, and reproduces three causes that lead to exactly this message:

1. A `Secure` cookie is never stored over `http://`, so every request starts a new session.
2. A parallel request loaded the session before the CAPTCHA was created and afterwards overwrites it with the old state.
3. Two simultaneous first requests receive two sessions, but only one cookie survives in the browser.

Now every challenge is its own database row with a random ID. It is stored **before** the image is sent to the browser, and the browser sends the ID along with the registration. Cookies and parallel requests no longer matter. A typo does not use up the challenge, and "wrong" and "expired" are separate messages.

After signing in, the browser also checks whether its cookie really arrives, and names the cause if it does not.

## Sessions

`express-session` with a custom store on the existing `mysql2` pool. Only the hash of the session ID is stored.

- **HTTP and HTTPS** use separate cookies (`ezchecklist` and `__Host-ezchecklist` with `Secure`), because a browser neither sends a `Secure` cookie over HTTP nor allows it to be replaced there.
- Every sign-in creates a new session ID (protection against session fixation).
- Visitors who are not signed in do not get a session.
- After signing in, only the expiry of a session changes, at most once a day and as a pure `UPDATE`. Parallel requests therefore cannot overwrite anything or undo a sign-out.

## Database connection

MySQL 9 only supports `caching_sha2_password`. Without TLS, the client would have to fetch the server's public RSA key without verifying it. `mysql2` refuses to do so, because an attacker on the network could obtain the password that way; this was the source of the earlier error. The option `allowPublicKeyRetrieval` would merely turn off this protection.

Instead, the connection always uses TLS. In the Docker setup, the one-time `certs` service creates its own CA, the app verifies the server certificate against it, and MySQL refuses unencrypted connections. The app and the session store share the same pool.

## Collaboration

**Writing.** Every change is a transaction that first locks the row of the list, then checks permissions, applies the change and increases `version`. Changes to a list therefore run one after another, and nothing gets through once access has been revoked.

**Conflicts.** The client only sends changed fields and their previous values. Changes to different fields are merged. If two people changed the same field, the second one decides which version applies. For checking off and moving items, the last change wins.

**Order.** Every item has a number as its position within the group. An item that is moved gets a number between its two new neighbours. One change is therefore enough, it can wait offline like any other, and moving different items at the same time does not cause conflicts. Only when there is no number left between two neighbours does the client number the group again.

**Live.** Server-Sent Events instead of WebSockets: data only flows from the server to the browser, the browser reconnects by itself, and no additional library is needed. An event contains only the list ID and version. The client fetches the data through the API, so every delivery passes the normal permission check.

**Offline.** The app always shows the last state from the server plus your own changes that are not yet confirmed. These are kept in IndexedDB and sent in order. Because items get their ID from the client, sending them more than once is harmless. Checking off and resetting are sent together with their time, so an item checked off in the supermarket does not get the time at which the network came back. If the server refuses a change, a notice appears and you decide what to do. If the session expires, the changes wait until the same user signs in again.

Creating, renaming and sharing lists and changing groups requires a connection. If an error occurs, the input stays in the form.

**Updating the user interface.** The server computes a hash of all files in `public/` as the version of the service worker. When a file changes, the browser downloads the complete new version and offers to update.

## Types of lists

| Type | Access |
|---|---|
| Private | Only the owner. The first invitation turns it into a shared list. |
| Shared | Invited people, with read or write permission |
| Public | Additionally everybody with the link, who can read the list and edit its items and groups |

Name, description, permissions and deletion are reserved for the owner and administrators. Invited people have access immediately and can leave a list themselves.

Lists show the freely chosen display name of the owner and of those who checked items off or reset them; the username is only used for signing in and inviting. Display names are not unique. Wherever somebody grants permissions (share dialog, administration), the username is therefore shown as well if it differs from the display name. Visitors with a share link do not see any names; items that they check off or reset are marked with "Gast".

## Administration

- Administrators are only appointed on the command line or by another administrator, never through registration. Otherwise a stranger could be faster on a newly published server.
- The right is read from the database on every request. Revoking it and locking an account take effect immediately.
- `access.js` alone decides about access to lists, for administrators as well. Lists of others only appear in the administration area and are marked as such when opened.
- Nobody can lock, delete or demote their own account. Changes to accounts lock all administrator rows and then check the right again, so two administrators cannot remove each other at the same time either.
- Administrators can read private lists. There is no encryption that would prevent this.

## Security

| Risk | Measure |
|---|---|
| Passwords | Argon2id (64 MB, 3 passes), at least 10 characters |
| Brute force | Limits per IP address, per user and per combination; same answer and duration for unknown users |
| SQL injection | Only prepared statements with parameters |
| XSS | Text is only inserted as text nodes; Content Security Policy without inline scripts and external sources |
| CSRF | `SameSite=Lax`, a custom header and a check of `Sec-Fetch-Site` or `Origin`. Deliberately without a token, which could expire while changes wait offline for a long time. |
| Share links | 256 bits of randomness, revocable at any time, not in referrers or app logs |
| Lists of others | Answered with 404, their existence stays hidden |
| Internal errors | General message to the browser, details only in the log |
| Containers | Without root and additional privileges, read-only file system; database without internet access and open port |

## Known limitations

- Only **one** instance of the app may run. Live distribution and rate limits are kept in memory.
- Without email addresses there is no "forgot password". Passwords can be reset by administrators or on the [command line](INSTALLATION.md#7-operation).
- The CAPTCHA is an image without an audio alternative. It keeps out simple bots, but not targeted text recognition; the limits protect against that.
- iOS may delete the data of websites that are not installed after seven days without use. This does not apply to the app on the home screen.
