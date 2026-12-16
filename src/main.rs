#[macro_use]
extern crate rocket;

mod paste_id;
mod os_header;
mod highlight;
mod cors;
mod config;
mod reaper;
mod delete_token;
mod expiry;

use rocket::tokio::{fs, io};
use rocket_dyn_templates::{Template, context};
use reqwest::Client as HttpClient;

use rocket::State;
use rocket::form::Form;
use rocket::data::Capped;
use rocket::fairing::AdHoc;
use rocket::response::Redirect;
use rocket::request::FlashMessage;
use rocket::serde::json::{json, Value};
use rocket::fs::{FileServer, TempFile};
use rocket::http::{Status, ContentType, Header};

use paste_id::PasteId;
use os_header::ClientOs;
use highlight::Highlighter;
use config::Config;
use cors::Cors;
use reaper::Reaper;

/// A created paste: the body carries the URL (unchanged), the delete token and
/// its permalink ride along in headers so one-line consumers keep working.
#[derive(Responder)]
pub struct Created {
    body: String,
    delete_token: Header<'static>,
    delete_url: Header<'static>,
}

/// Either a stored paste or a refusal. Oversized bodies are rejected rather
/// than silently truncated: `Capped` would otherwise hand back a working URL
/// holding a cut-off paste.
#[derive(Responder)]
pub enum Upload {
    Stored((Status, Created)),
    TooLarge((Status, String)),
}

#[derive(Responder)]
pub enum HastebinUpload {
    Stored(Value),
    TooLarge((Status, String)),
}

/// A served paste, with its remaining lifetime in a header so even a raw
/// response (which has nowhere to render it) carries the information.
#[derive(Responder)]
pub struct PasteResponse {
    inner: Paste,
    expires_in: Header<'static>,
}

#[derive(rocket::serde::Serialize)]
#[serde(crate = "rocket::serde")]
struct ExpiryOption {
    value: &'static str,
    label: &'static str,
    selected: bool,
}

/// `POST /web` answers with a redirect for the plain form, or JSON when the
/// caller asks for it, so the browser can capture the delete token.
#[derive(Responder)]
pub enum WebSubmit {
    Redirect(Redirect),
    Json(Value),
}

#[derive(Responder)]
pub enum Paste {
    Regular(Vec<u8>, ContentType),
    Markdown(Template),
    View(Template),
}

#[derive(Debug, FromForm)]
struct PasteForm<'r> {
    #[field(validate = len(1..))]
    content: &'r str,
    ext: &'r str,
    expires: Option<&'r str>,
    auto_resolved_ext: Option<&'r str>,
}

/// Links a new paste into its expiry bucket. Falls back to `default_expiry`
/// when the caller didn't pick, to a month (`expiry::UNKNOWN_FALLBACK`) when it
/// picked something unrecognised, and to no expiry at all if linking fails: a
/// paste that outlives its schedule is better than one lost to a bad link.
async fn schedule_expiry(
    config: &Config,
    id: &PasteId<'_>,
    requested: Option<&str>,
) -> Option<time::Date> {
    let choice = match requested.filter(|value| !value.is_empty()) {
        Some(value) => expiry::resolve(value),
        None => config.default_expiry.as_str(),
    };

    let days = expiry::days_for(choice)?;
    match expiry::schedule(&config.upload_dir.relative(), id.id(), days).await {
        Ok(date) => Some(date),
        Err(e) => {
            warn!("could not schedule expiry for {}: {}", id.id(), e);
            None
        }
    }
}

/// Moves a paste into the jail instead of unlinking it, so a delete stays
/// recoverable for the grace period.
async fn jail_paste(config: &Config, id: &PasteId<'_>) -> Option<()> {
    let upload = config.upload_dir.relative();
    let path = id.file_path(config);
    let due = expiry::expires_on(&path);

    let jail = expiry::jail_bucket(&upload, expiry::jail_date(config.jail_grace()));
    fs::create_dir_all(&jail).await.ok()?;
    fs::rename(&path, jail.join(id.id())).await.ok()?;

    if let Some(date) = due {
        expiry::unschedule(&upload, id.id(), date).await;
    }

    Some(())
}

fn resolve_delete<'a>(config: &Config, delete_id: &'a str) -> Option<PasteId<'a>> {
    use rocket::request::FromParam;

    let secret = config.delete_secret.as_deref()?;
    let paste_id = delete_token::paste_id_from(secret, delete_id)?;
    PasteId::from_param(paste_id).ok()
}

#[post("/?<expires>", data = "<paste>")]
async fn upload(
    expires: Option<&str>,
    mut paste: Capped<TempFile<'_>>,
    config: &Config,
) -> io::Result<Upload> {
    if oversized(&paste, config) {
        return Ok(Upload::TooLarge((Status::PayloadTooLarge, too_large(config))));
    }

    let id = PasteId::new(config);
    paste.persist_to(id.file_path(config)).await?;
    schedule_expiry(config, &id, expires).await;

    let token = config.delete_id(&id);
    let paste_uri = uri!(config.server_url.clone(), get(id));
    let created = Created {
        delete_url: Header::new("X-Delete-Url", format!("{}/d/{}", config.server_url, token)),
        delete_token: Header::new("X-Delete-Token", token),
        body: paste_uri.to_string(),
    };

    Ok(Upload::Stored((Status::Created, created)))
}

/// A caller-supplied extension, accepted only if it is safe to put straight
/// into a URL. Anything else is treated as no extension at all.
fn valid_ext(ext: &str) -> Option<&str> {
    let usable = !ext.is_empty()
        && ext.len() <= 16
        && ext.chars().all(|c| c.is_ascii_alphanumeric());

    usable.then_some(ext)
}

/// True when the body exceeds `paste_limit`, either because Rocket capped it
/// or because it came in over the limit but under Rocket's read allowance.
fn oversized(paste: &Capped<TempFile<'_>>, config: &Config) -> bool {
    !paste.is_complete() || paste.n.written > config.paste_limit.as_u64()
}

/// The body returned when an upload is over `paste_limit`.
fn too_large(config: &Config) -> String {
    format!("paste is larger than the {} limit\n", config.paste_limit)
}

/// Hastebin-compatible upload endpoint.
/// Accepts a raw body and returns JSON: `{"key": "<id>"}`.
/// `web.py` checks for HTTP 200 OK, so we return 200 (not 201).
#[post("/documents?<expires>", data = "<paste>")]
async fn hastebin_upload(
    expires: Option<&str>,
    mut paste: Capped<TempFile<'_>>,
    config: &Config,
) -> io::Result<HastebinUpload> {
    if oversized(&paste, config) {
        return Ok(HastebinUpload::TooLarge((Status::PayloadTooLarge, too_large(config))));
    }

    let id = PasteId::new(config);
    paste.persist_to(id.file_path(config)).await?;
    schedule_expiry(config, &id, expires).await;

    let token = config.delete_id(&id);
    Ok(HastebinUpload::Stored(json!({
        "key": id.to_path(),
        "delete_url": format!("{}/d/{}", config.server_url, token),
        "delete_token": token,
    })))
}

/// Hastebin-compatible raw-fetch endpoint.
/// Returns JSON: `{"key": "<id>", "data": "<content>"}`.
#[get("/documents/<key>")]
async fn hastebin_get(
    key: &str,
    http: &State<HttpClient>,
    config: &Config,
) -> io::Result<Option<Value>> {
    use rocket::request::FromParam;
    let id = match PasteId::from_param(key) {
        Ok(id) => id,
        Err(_) => return Ok(None),
    };

    let path = id.file_path(config);
    let data = if path.exists() {
        fs::read(&path).await?
    } else {
        match fetch_upstream(http, config, &id).await? {
            Some(bytes) => bytes,
            None => return Ok(None),
        }
    };

    Ok(Some(hastebin_document(key, &data)))
}

fn hastebin_document(key: &str, data: &[u8]) -> Value {
    json!({ "key": key, "data": String::from_utf8_lossy(data) })
}

#[post("/web?<json>", data = "<form>")]
async fn web_form_submit(
    json: Option<&str>,
    form: Form<PasteForm<'_>>,
    highlighter: &State<Highlighter>,
    config: &Config,
) -> io::Result<WebSubmit> {
    let content = form.content.trim_matches(|c| c == '\n' || c == '\r');
    let ext = match form.ext {
        "auto" => form.auto_resolved_ext
            .filter(|e| !e.is_empty())
            .or_else(|| highlighter.guess_ext(content)),
        // Kept for older clients; the picker no longer offers it.
        "none" => None,
        chosen => valid_ext(chosen),
    };

    let id = PasteId::with_ext(config, ext);
    fs::write(id.file_path(config), content).await?;
    schedule_expiry(config, &id, form.expires).await;

    if json.is_none() {
        return Ok(WebSubmit::Redirect(Redirect::to(uri!(get(id)))));
    }

    // The editor POSTs with `?json` so it can stash the delete token before
    // navigating; the plain <form> still gets the redirect.
    let token = config.delete_id(&id);
    Ok(WebSubmit::Json(json!({
        "path": id.to_path(),
        "delete_url": format!("{}/d/{}", config.server_url, token),
        "delete_token": token,
    })))
}

/// Renders markdown with the very same renderer the paste page uses, so the
/// editor's live preview cannot drift from the finished article. Cheaper than
/// shipping a second markdown implementation to the browser, and incapable of
/// disagreeing with it.
#[post("/preview", data = "<markdown>")]
fn preview(
    markdown: Capped<String>,
    highlighter: &State<Highlighter>,
) -> io::Result<(ContentType, String)> {
    let html = highlighter.render_markdown(markdown.value.as_str())?;
    Ok((ContentType::HTML, html))
}

/// Deletes by delete ID, not paste ID: the tag is keyed, so only whoever
/// created the paste (and was handed the token) can remove it. Pastes created
/// before this existed have no token and are not deletable over HTTP.
#[delete("/d/<delete_id>")]
async fn delete_api(delete_id: &str, config: &Config) -> Option<&'static str> {
    let id = resolve_delete(config, delete_id)?;
    jail_paste(config, &id).await?;
    Some("deleted\n")
}

/// The delete permalink. Deliberately does NOT delete: link prefetchers, chat
/// unfurlers and scanners all follow GETs, so this only confirms, and the
/// deletion happens on the POST below (which works without JavaScript).
#[get("/d/<delete_id>")]
async fn delete_confirm(delete_id: &str, config: &Config) -> Option<Template> {
    let id = resolve_delete(config, delete_id)?;
    let data = fs::read(&id.file_path(config)).await.ok()?;
    let preview: String = String::from_utf8_lossy(&data).chars().take(280).collect();

    Some(Template::render("delete", context! {
        config,
        id: id.id(),
        delete_id,
        preview,
        deleted: false,
        jail_grace: config.jail_grace(),
    }))
}

#[post("/d/<delete_id>")]
async fn delete_confirmed(delete_id: &str, config: &Config) -> Option<Template> {
    let id = resolve_delete(config, delete_id)?;
    jail_paste(config, &id).await?;

    Some(Template::render("delete", context! {
        config,
        id: id.id(),
        delete_id,
        deleted: true,
        jail_grace: config.jail_grace(),
    }))
}

#[get("/<id>")]
async fn get(
    id: PasteId<'_>,
    highlighter: &State<Highlighter>,
    http: &State<HttpClient>,
    config: &Config,
) -> io::Result<Option<PasteResponse>> {
    let path = id.file_path(config);
    let expires_in = expiry::expires_on(&path).map(expiry::days_until);
    let expires_note = expires_in.map(expiry::note);
    let created_note = expiry::age_days(&path).map(expiry::created_note);
    let data = if path.exists() {
        fs::read(&path).await?
    } else {
        // File not found locally — try the upstream, if configured.
        match fetch_upstream(http, config, &id).await? {
            Some(bytes) => bytes,
            None => return Ok(None),
        }
    };

    let ext = id.ext();
    let paste = match ext {
        Some("md" | "mdown" | "markdown") => {
            let string = String::from_utf8_lossy(&data);
            let content = highlighter.render_markdown(&string)?;
            Paste::Markdown(Template::render("markdown", context! {
                config, id, content, expires_note, created_note, ext
            }))
        }
        Some(_) => {
            let content = String::from_utf8_lossy(&data);
            let paste_uri = id.to_path();
            Paste::View(Template::render("paste", context! {
                config, paste_uri, id, content, expires_note, created_note, ext
            }))
        }
        None => Paste::Regular(data, id.content_type().unwrap_or(ContentType::Plain)),
    };

    let expires_in = match expires_in {
        Some(days) => days.to_string(),
        None => "never".to_string(),
    };

    Ok(Some(PasteResponse {
        inner: paste,
        expires_in: Header::new("X-Paste-Expires-In", expires_in),
    }))
}

/// Fetches a paste from the configured upstream URL.
/// Returns `None` if the upstream responds with 404, or an error for other failures.
async fn fetch_upstream(
    http: &HttpClient,
    config: &Config,
    id: &PasteId<'_>,
) -> io::Result<Option<Vec<u8>>> {
    let base = match config.upstream_paste_url.as_deref() {
        Some(url) => url,
        None => return Ok(None),
    };

    let url = format!("{}?p={}", base, id.to_path());
    let resp = http.get(&url).send().await
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }

    if !resp.status().is_success() {
        return Err(io::Error::new(
            io::ErrorKind::Other,
            format!("upstream returned {}", resp.status()),
        ));
    }

    let bytes = resp.bytes().await
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    Ok(Some(bytes.to_vec()))
}

#[get("/")]
fn index(config: &Config, os: Option<ClientOs>, flash: Option<FlashMessage>) -> Template {
    let (os, cmd) = match os.map(|os| os.name()) {
        Some(os @ "windows") => (os, "PowerShell"),
        Some(os @ ("linux" | "darwin")) => (os, "cURL"),
        _ => ("unix", "cURL")
    };

    let expiry_options: Vec<ExpiryOption> = expiry::OPTIONS.iter()
        .map(|(value, label, _)| ExpiryOption {
            value,
            label,
            selected: *value == config.default_expiry,
        })
        .collect();

    Template::render("index", context! {
        config,
        cmd,
        os,
        expiry_options,
        error: flash.as_ref().map(FlashMessage::message),
    })
}

#[get("/web")]
fn web_form() -> Redirect {
    Redirect::to(uri!(index))
}

#[cfg(test)]
mod tests {
    use super::{hastebin_document, valid_ext};

    #[test]
    fn hastebin_json_survives_control_characters() {
        let text = "a \"quoted\" line\n\ttab \\ backslash\r\n";
        let body = hastebin_document("aB3xZ", text.as_bytes()).to_string();
        let parsed: rocket::serde::json::Value = rocket::serde::json::from_str(&body).unwrap();
        assert_eq!(parsed["key"], "aB3xZ");
        assert_eq!(parsed["data"], text);
    }

    #[test]
    fn accepts_plain_extensions() {
        for ext in ["md", "py", "rs", "c", "graphql", "html5"] {
            assert_eq!(valid_ext(ext), Some(ext));
        }
    }

    #[test]
    fn rejects_anything_url_unsafe() {
        for ext in ["", "../etc", "a/b", "a.b", "py?x", "a b", "sh;rm", "é", "%2e", "-"] {
            assert_eq!(valid_ext(ext), None, "{ext}");
        }
    }

    #[test]
    fn rejects_absurd_length() {
        assert_eq!(valid_ext(&"a".repeat(17)), None);
        assert_eq!(valid_ext(&"a".repeat(16)), Some("a".repeat(16)).as_deref());
    }
}

#[rocket::launch]
fn rocket() -> _ {
    let http_client = HttpClient::builder()
        .build()
        .expect("failed to build HTTP client");

    rocket::custom(Config::figment())
        .mount("/", routes![index, upload, get, web_form, web_form_submit,
                              hastebin_upload, hastebin_get,
                              delete_api, delete_confirm, delete_confirmed, preview])
        .mount("/", FileServer::from("static").rank(-20))
        .manage(Highlighter::default().expect("failed to load syntax highlighter"))
        .manage(http_client)
        .attach(Template::fairing())
        .attach(AdHoc::config::<Config>())
        .attach(AdHoc::try_on_ignite("Delete Secret", |rocket| async {
            let secret = rocket.figment().extract_inner::<String>("delete_secret");
            match secret {
                Ok(s) if s.len() >= delete_token::MIN_SECRET_LEN => Ok(rocket),
                _ => {
                    error!("`delete_secret` must be set to at least {} characters.",
                        delete_token::MIN_SECRET_LEN);
                    error_!("set PASTE_DELETE_SECRET — without it, \
                        anyone could forge a delete token for any paste");
                    Err(rocket)
                }
            }
        }))
        .attach(Reaper::fairing())
        .attach(Cors::fairing())
        .attach(AdHoc::on_response("static asset caching", |req, res| Box::pin(async move {
            // Served straight from disk with no validators, so browsers must
            // revalidate or an edit never reaches them.
            let path = req.uri().path();
            if path.ends_with(".js") || path.ends_with(".css") {
                res.set_header(Header::new("Cache-Control", "no-cache"));
            }
        })))
}
