# Architektur

```mermaid
flowchart LR
    B["Browser / PWA<br>Service Worker, IndexedDB"] -- HTTPS --> P[Reverse Proxy]
    P -- HTTP --> A["app<br>Node.js, Express"]
    A -- TLS --> D[("db<br>MySQL 9.7")]
    A -. "Server-Sent Events" .-> B
```

Ein Node-Prozess liefert Oberfläche und API aus. Es gibt keinen Build-Schritt, im Browser laufen die Dateien aus `public/` unverändert.

| Ort | Aufgabe |
|---|---|
| `src/server.js` | Start: Konfiguration, Warten auf MySQL, Migrationen, geordnetes Beenden |
| `src/app.js` | Zusammenbau von Middleware, API und Oberfläche |
| `src/security.js` | HTTP-Header, Sitzungen, CSRF-Schutz, Anfragelimits |
| `src/services/access.js` | **Einzige** Stelle, die über den Zugriff auf Listen entscheidet |
| `src/services/` | Fachlogik und SQL |
| `src/routes/` | HTTP-Schicht: Eingaben prüfen, Dienste aufrufen |
| `src/realtime.js` | Verteilt Änderungshinweise |
| `public/js/store.js` | Zustand im Browser, Zwischenspeicher, Ausgangskorb |
| `public/js/ops.js` | Reine Funktionen für ausstehende Änderungen |
| `public/sw.js` | Offline-Verfügbarkeit der Oberfläche |

## CAPTCHA

Die frühere Anwendung meldete „CAPTCHA ist falsch oder abgelaufen“, obwohl die Eingabe stimmte. Ihr Quellcode lag bei der Neuentwicklung nicht vor. [test/captcha-regression.test.js](../test/captcha-regression.test.js) baut deshalb das übliche Muster nach, die Lösung in der Session, und reproduziert drei Ursachen, die genau zu dieser Meldung führen:

1. Ein `Secure`-Cookie wird über `http://` nie gespeichert, jede Anfrage beginnt eine neue Session.
2. Eine parallele Anfrage hat die Session vor dem CAPTCHA geladen und überschreibt sie danach mit dem alten Stand.
3. Zwei gleichzeitige erste Anfragen erhalten zwei Sessions, im Browser überlebt nur ein Cookie.

Jetzt ist jede Aufgabe eine eigene Datenbankzeile mit zufälliger ID. Sie wird gespeichert, **bevor** das Bild an den Browser geht, und der Browser schickt die ID bei der Registrierung mit. Cookies und parallele Anfragen spielen keine Rolle mehr. Ein Tippfehler verbraucht die Aufgabe nicht, und „falsch“ und „abgelaufen“ sind getrennte Meldungen.

Nach der Anmeldung prüft der Browser außerdem, ob sein Cookie wirklich ankommt, und nennt andernfalls die Ursache.

## Sitzungen

`express-session` mit eigenem Speicher auf dem vorhandenen `mysql2`-Pool. Gespeichert wird nur der Hash der Session-ID.

- **HTTP und HTTPS** verwenden getrennte Cookies (`ezchecklist` und `__Host-ezchecklist` mit `Secure`), weil ein Browser ein `Secure`-Cookie über HTTP weder sendet noch ersetzen lässt.
- Bei jeder Anmeldung entsteht eine neue Session-ID (Schutz vor Session-Fixation).
- Besucher ohne Anmeldung erhalten keine Session.
- Nach der Anmeldung ändert sich an einer Session nur noch die Laufzeit, höchstens einmal täglich und als reines `UPDATE`. Parallele Anfragen können daher nichts überschreiben und eine Abmeldung nicht rückgängig machen.

## Datenbankverbindung

MySQL 9 kennt nur noch `caching_sha2_password`. Ohne TLS müsste der Client dafür den öffentlichen RSA-Schlüssel des Servers ungeprüft abrufen. Das verweigert `mysql2`, weil ein Angreifer im Netz so an das Passwort käme; daher stammte der frühere Fehler. Die Option `allowPublicKeyRetrieval` würde nur diese Schutzmaßnahme abschalten.

Stattdessen läuft die Verbindung immer über TLS. Im Docker-Setup erzeugt der einmalige Dienst `certs` eine eigene CA, die App prüft das Serverzertifikat dagegen, und MySQL lehnt unverschlüsselte Verbindungen ab. App und Session-Speicher teilen sich denselben Pool.

## Zusammenarbeit

**Schreiben.** Jede Änderung ist eine Transaktion, die zuerst die Zeile der Liste sperrt, dann die Rechte prüft, ändert und `version` erhöht. Änderungen an einer Liste laufen damit nacheinander, und nach einem Rechteentzug kommt nichts mehr durch.

**Konflikte.** Der Client sendet nur geänderte Felder und deren vorherige Werte. Änderungen an verschiedenen Feldern werden zusammengeführt. Haben zwei Personen dasselbe Feld geändert, entscheidet die zweite, welche Fassung gilt. Beim Abhaken zählt die letzte Änderung.

**Live.** Server-Sent Events statt WebSockets: Es wird nur vom Server zum Browser gesendet, der Browser verbindet sich selbst neu, und eine zusätzliche Bibliothek entfällt. Ein Ereignis enthält nur Listen-ID und Version. Die Daten holt der Client über die API, sodass jede Auslieferung die normale Rechteprüfung durchläuft.

**Offline.** Angezeigt wird immer der letzte Serverstand plus die eigenen, noch nicht bestätigten Änderungen. Diese liegen in IndexedDB und werden der Reihe nach gesendet. Weil Einträge ihre ID vom Client bekommen, ist mehrfaches Senden harmlos. Lehnt der Server eine Änderung ab, erscheint ein Hinweis, und man entscheidet selbst. Läuft die Sitzung ab, warten die Änderungen auf die nächste Anmeldung desselben Benutzers.

Listen anlegen, umbenennen und teilen erfordert eine Verbindung. Die Eingaben bleiben bei einem Fehler im Formular stehen.

**Updates der Oberfläche.** Der Server berechnet aus allen Dateien in `public/` einen Hash als Version des Service Workers. Ändert sich eine Datei, lädt der Browser die neue Fassung vollständig und bietet sie zum Aktualisieren an.

## Listenarten

| Art | Zugriff |
|---|---|
| Privat | Nur der Eigentümer. Die erste Einladung macht daraus eine geteilte Liste. |
| Geteilt | Eingeladene Personen, lesend oder schreibend |
| Öffentlich | Zusätzlich jeder mit dem Link, lesend und schreibend auf Einträge |

Name, Beschreibung, Rechte und Löschen bleiben beim Eigentümer und bei Admins. Eingeladene haben sofort Zugriff und können eine Liste selbst verlassen.

In Listen erscheint der frei wählbare Anzeigename, der Benutzername dient nur zum Anmelden und Einladen. Anzeigenamen sind nicht eindeutig. Deshalb steht dort, wo jemand Rechte vergibt (Teilen-Dialog, Verwaltung), bei abweichendem Anzeigenamen zusätzlich der Benutzername.

## Verwaltung

- Admin wird man nur über die Kommandozeile oder durch einen anderen Admin, nie durch die Registrierung. Sonst könnte auf einem frisch veröffentlichten Server eine fremde Person schneller sein.
- Das Recht wird bei jeder Anfrage aus der Datenbank gelesen. Entzug und Sperre wirken sofort.
- Listenzugriff entscheidet auch für Admins allein `access.js`. Fremde Listen erscheinen nur in der Verwaltung und sind beim Öffnen gekennzeichnet.
- Niemand kann das eigene Konto sperren, löschen oder herabstufen. Kontoänderungen sperren alle Admin-Zeilen und prüfen danach das Recht erneut, sodass sich auch zwei Admins nicht gleichzeitig gegenseitig entfernen können.
- Admins können private Listen lesen. Eine Verschlüsselung, die das verhindert, gibt es nicht.

## Sicherheit

| Risiko | Maßnahme |
|---|---|
| Passwörter | Argon2id (64 MB, 3 Durchläufe), mindestens 10 Zeichen |
| Brute Force | Limits je IP-Adresse, je Benutzer und je Kombination; gleiche Antwort und Dauer bei unbekanntem Benutzer |
| SQL-Injection | Ausschließlich vorbereitete Anweisungen mit Parametern |
| XSS | Texte werden nur als Textknoten eingefügt; Content Security Policy ohne Inline-Skripte und fremde Quellen |
| CSRF | `SameSite=Lax`, eigener Header und Prüfung von `Sec-Fetch-Site` bzw. `Origin`. Bewusst ohne Token, das bei lange offline liegenden Änderungen ablaufen könnte. |
| Freigabelinks | 256 Bit Zufall, jederzeit widerrufbar, nicht in Referrern und App-Protokollen |
| Fremde Listen | Antwort 404, die Existenz bleibt verborgen |
| Interne Fehler | Allgemeine Meldung an den Browser, Details nur im Protokoll |
| Container | Ohne Root und zusätzliche Rechte, schreibgeschütztes Dateisystem; Datenbank ohne Internetzugang und offenen Port |

## Bekannte Grenzen

- Es darf nur **eine** App-Instanz laufen. Live-Verteilung und Anfragelimits liegen im Arbeitsspeicher.
- Ohne E-Mail-Adresse gibt es kein „Passwort vergessen“. Zurücksetzen können Admins oder die [Kommandozeile](INSTALLATION.md#7-betrieb).
- Das CAPTCHA ist ein Bild ohne Audio-Alternative. Es hält einfache Bots ab, aber keine gezielte Texterkennung; dagegen wirken die Limits.
- iOS kann Daten nicht installierter Webseiten nach sieben Tagen ohne Nutzung löschen. Für die App auf dem Home-Bildschirm gilt das nicht.
