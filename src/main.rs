#[macro_use]
extern crate rocket;

mod paste_id;
mod os_header;
mod highlight;
mod cors;
mod config;
mod reaper;

use rocket::tokio::{fs, io};
use rocket_dyn_templates::{Template, context};
use reqwest::Client as HttpClient;

use rocket::State;
use rocket::form::Form;
use rocket::data::Capped;
use rocket::fairing::AdHoc;
use rocket::response::Redirect;
use rocket::request::FlashMessage;
use rocket::fs::{FileServer, TempFile};
use rocket::http::{Status, ContentType, Header};

use paste_id::PasteId;
use os_header::ClientOs;
use highlight::Highlighter;
use config::Config;
use cors::Cors;
use reaper::Reaper;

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
    auto_resolved_ext: Option<&'r str>,
}

#[post("/", data = "<paste>")]
async fn upload(
    mut paste: Capped<TempFile<'_>>,
    config: &Config,
) -> io::Result<(Status, String)> {
    let id = PasteId::new(config);
    paste.persist_to(id.file_path(config)).await?;

    let paste_uri = uri!(config.server_url.clone(), get(id));
    let status = match paste.is_complete() {
        true => Status::Created,
        false => Status::PartialContent,
    };

    Ok((status, paste_uri.to_string()))
}

/// Hastebin-compatible upload endpoint.
/// Accepts a raw body and returns JSON: `{"key": "<id>"}`.
/// `web.py` checks for HTTP 200 OK, so we return 200 (not 201).
#[post("/documents", data = "<paste>")]
async fn hastebin_upload(
    mut paste: Capped<TempFile<'_>>,
    config: &Config,
) -> io::Result<(ContentType, String)> {
    let id = PasteId::new(config);
    paste.persist_to(id.file_path(config)).await?;
    Ok((ContentType::JSON, format!("{{\"key\":\"{}\"}}", id.to_path())))
}

/// Hastebin-compatible raw-fetch endpoint.
/// Returns JSON: `{"key": "<id>", "data": "<content>"}`.
#[get("/documents/<key>")]
async fn hastebin_get(
    key: &str,
    http: &State<HttpClient>,
    config: &Config,
) -> io::Result<Option<(ContentType, String)>> {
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

    // Escape backslashes and double-quotes so the content is valid JSON.
    let content = String::from_utf8_lossy(&data)
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    Ok(Some((ContentType::JSON, format!("{{\"key\":\"{}\",\"data\":\"{}\"}}", key, content))))
}

#[post("/web", data = "<form>")]
async fn web_form_submit(
    form: Form<PasteForm<'_>>,
    highlighter: &State<Highlighter>,
    config: &Config,
) -> io::Result<Redirect> {
    let content = form.content.trim_matches(|c| c == '\n' || c == '\r');
    let ext = match form.ext {
        "md" => Some("md"),
        "auto" => form.auto_resolved_ext
            .filter(|e| !e.is_empty())
            .or_else(|| highlighter.guess_ext(content)),
        _ => None,
    };

    let id = PasteId::with_ext(config, ext);
    fs::write(id.file_path(config), content).await?;
    Ok(Redirect::to(uri!(get(id))))
}

// TODO: Authenticate a delete using some kind of token.
#[delete("/<id>")]
async fn delete(id: PasteId<'_>, config: &Config) -> Option<&'static str> {
    fs::remove_file(&id.file_path(config)).await.map(|_| "deleted\n").ok()
}

#[get("/<id>")]
async fn get(
    id: PasteId<'_>,
    highlighter: &State<Highlighter>,
    http: &State<HttpClient>,
    config: &Config,
) -> io::Result<Option<Paste>> {
    let path = id.file_path(config);
    let data = if path.exists() {
        fs::read(&path).await?
    } else {
        // File not found locally — try the upstream, if configured.
        match fetch_upstream(http, config, &id).await? {
            Some(bytes) => bytes,
            None => return Ok(None),
        }
    };

    let paste = match id.ext() {
        Some("md" | "mdown" | "markdown") => {
            let string = String::from_utf8_lossy(&data);
            let content = highlighter.render_markdown(&string)?;
            Paste::Markdown(Template::render("markdown", context! { config, id, content }))
        }
        Some(_) => {
            let content = String::from_utf8_lossy(&data);
            let paste_uri = id.to_path();
            Paste::View(Template::render("paste", context! { config, paste_uri, id, content }))
        }
        None => Paste::Regular(data, id.content_type().unwrap_or(ContentType::Plain)),
    };

    Ok(Some(paste))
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

    Template::render("index", context! {
        config,
        cmd,
        os,
        error: flash.as_ref().map(FlashMessage::message),
    })
}

#[get("/web")]
fn web_form() -> Redirect {
    Redirect::to(uri!(index))
}

#[rocket::launch]
fn rocket() -> _ {
    let http_client = HttpClient::builder()
        .build()
        .expect("failed to build HTTP client");

    rocket::custom(Config::figment())
        .mount("/", routes![index, upload, get, delete, web_form, web_form_submit,
                              hastebin_upload, hastebin_get])
        .mount("/", FileServer::from("static").rank(-20))
        .manage(Highlighter::default().expect("failed to load syntax highlighter"))
        .manage(http_client)
        .attach(Template::fairing())
        .attach(AdHoc::config::<Config>())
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
