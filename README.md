# pasters

A small pastebin with a web editor and an API you can use from `curl`. It is the
code behind [pasters.io](https://pasters.io).

- Web editor with syntax highlighting, language detection and live markdown preview
- Markdown pastes rendered like GitHub, code pastes highlighted, everything available raw
- Pastes expire, and can be deleted early with a token only their creator gets
- [Hastebin](https://github.com/toptal/haste-server)-compatible `/documents` endpoints
- No database: pastes are plain files in one directory

pasters is a modified fork of [rktpb](https://github.com/SergioBenitez/rktpb) by
Sergio Benitez, the server behind [paste.rs](https://paste.rs), written in Rust
with [Rocket](https://rocket.rs). The web interface, paste expiry, delete tokens,
Hastebin endpoints and Docker setup were added in this fork.

## Quick start

You need Docker with Compose.

```sh
git clone https://github.com/ryan0n/pasters
cd pasters
cp .env.example .env
```

Put a random secret in `.env` as `PASTE_DELETE_SECRET` (`openssl rand -hex 32`
makes one), then:

```sh
docker compose up -d --build
```

Open <http://localhost:8000>. Pastes are kept in the `pastes` volume, so they
survive rebuilds and restarts.

## API

| Request | What it does |
|---|---|
| `POST /` | Create a paste from the request body. Returns its URL. |
| `GET /<id>` | The paste as it was uploaded. |
| `GET /<id>.<ext>` | A web page: rendered if `ext` is `md`, highlighted code otherwise. |
| `DELETE /d/<delete token>` | Delete a paste. |
| `POST /documents` | Hastebin-style create. Returns JSON. |
| `GET /documents/<id>` | Hastebin-style read. Returns JSON. |

```sh
# paste a file
curl --data-binary @notes.txt http://localhost:8000/

# paste a command's output and keep it for a week
make 2>&1 | curl --data-binary @- "http://localhost:8000/?expires=1w"
```

`expires` is one of `1d`, `1w`, `1m`, `1y` or `never`. Anything else counts as `1m`.
Expiry works in whole UTC days: a paste stays up until the end of its last day.
Every paste is served with an `X-Paste-Expires-In` header giving the days left.

The response to `POST /` carries an `X-Delete-Token` header, and `X-Delete-Url`
with a link that asks for confirmation before deleting. Save one of them if you
want to delete the paste later; neither is shown again. Deleted and expired pastes
stay recoverable on the server for `jail_grace_days`, in `.jail/` under the upload
directory.

There are no accounts: anyone who has a paste's ID can read it. Upload rate limits
are left to the proxy in front.

## Configuration

Set options as environment variables, in upper case with a `PASTE_` prefix
(`id_length` becomes `PASTE_ID_LENGTH`). With Compose, put them in `.env`.

| Option | Default | Description |
|---|---|---|
| `delete_secret` | *required* | Signs delete tokens, 16 characters or more. Changing it voids existing tokens. |
| `server_url` | `http://{address}:{port}` | Public URL, used to build paste links. Compose uses `http://localhost:8000`. |
| `id_length` | `3` | Length of paste IDs. Compose uses `5`. |
| `paste_limit` | `8MiB` | Largest paste accepted. Larger ones get a 413. |
| `default_expiry` | `1y` | Used when a paste doesn't ask for an expiry. Takes the same values as `expires`. |
| `jail_grace_days` | `21` | Days an expired or deleted paste stays recoverable. |
| `reap_interval` | `5 minutes` | How often expired pastes are swept up. |
| `upload_dir` | `upload` | Where pastes are stored. The image uses `/data`. |
| `upstream_paste_url` | *none* | Where to look for pastes not found here, requested as `<url>?p=<id>`. |
| `cors` | *none* | Allowed methods per origin, such as `{"https://example.com"=["get", "post"]}`. |
| `address`, `port` | `127.0.0.1`, `8000` | Listen address. The image uses `0.0.0.0`. |
| `ip_header` | `X-Real-IP` | Header holding the client's IP, for logs. |

IDs are random, and anyone can read a paste whose ID they guess, so use a longer
`id_length` if that worries you.

Other [Rocket settings](https://rocket.rs/guide/v0.5/configuration/) work the same
way. You can also use a TOML file: copy [`Paste.toml.template`](Paste.toml.template)
to `Paste.toml` in the working directory, or point `PASTE_CONFIG` at one.

## Running it for real

**Behind a reverse proxy.** Set `PASTE_SERVER_URL` to the public address, have the
proxy handle HTTPS and send `X-Real-IP`, and allow request bodies larger than
`paste_limit`. nginx, for example, stops at 1 MB unless you raise
`client_max_body_size`.

**Storing pastes in a folder.** To use a bind mount instead of the volume, replace
`pastes:/data` in `compose.yaml` with `./data:/data`, and give the folder to the
container's user first:

```sh
mkdir data && sudo chown 10001:10001 data
```

**Backups.** Copy the whole directory, with hard links and extended attributes
(`rsync -aHX`). Expiry dates are stored as hard links under `.expire/`.

**Updating.** `git pull`, then `docker compose up -d --build`.

**Coming from rktpb.** `max_age` is gone: each paste gets its expiry when it is
created, so existing pastes have none and are kept. To give them one, run
`scripts/backfill-expiry.py <upload directory>`. It only prints its plan until you
add `--apply`.

## Development

Running without Docker takes a recent stable Rust and a C compiler. Run it from the
repository root, because the server reads `static/` and `templates/` from the
working directory.

```sh
PASTE_DELETE_SECRET=only-for-development cargo run
```

Tests:

```sh
cargo test                  # server
npm ci && npm test          # browser code, needs Node 22
scripts/smoke-test.sh       # a running server, needs curl and jq
```

The browser code has no build step. highlight.js and CodeJar load from public CDNs.

## License

[AGPL-3.0-only](LICENSE). Copyright © 2020 Sergio Benitez, with modifications
© 2026 Ryan Wright. If you run a modified version as a public service, the license
requires you to offer its users your source code; the "source" link in the page
header (`templates/_site_header.html.tera`) is there for that.
