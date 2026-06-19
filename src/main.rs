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

use rocket::State;
use rocket::form::Form;
use rocket::data::Capped;
use rocket::fairing::AdHoc;
use rocket::response::Redirect;
use rocket::request::FlashMessage;
use rocket::fs::{FileServer, TempFile};
use rocket::http::{Status, ContentType};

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
}

#[derive(Debug, FromForm)]
struct PasteForm<'r> {
    #[field(validate = len(1..))]
    content: &'r str,
    ext: &'r str,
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

#[post("/web", data = "<form>")]
async fn web_form_submit(
    form: Form<PasteForm<'_>>,
    highlighter: &State<Highlighter>,
    config: &Config,
) -> io::Result<Redirect> {
    let content = form.content.trim_matches(|c| c == '\n' || c == '\r');
    let ext = match form.ext {
        "md" => Some("md"),
        "auto" => highlighter.guess_ext(content),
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
    config: &Config,
) -> io::Result<Option<Paste>> {
    let path = id.file_path(config);
    if !path.exists() {
        return Ok(None);
    }

    let data = fs::read(path).await?;
    let paste = match id.ext() {
        Some("md" | "mdown" | "markdown") => {
            let string = String::from_utf8_lossy(&data);
            let content = highlighter.render_markdown(&string)?;
            Paste::Markdown(Template::render("markdown", context! { config, id, content }))
        }
        _ => Paste::Regular(data, id.content_type().unwrap_or(ContentType::Plain)),
    };

    Ok(Some(paste))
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
    rocket::custom(Config::figment())
        .mount("/", routes![index, upload, get, delete, web_form, web_form_submit])
        .mount("/", FileServer::from("static").rank(-20))
        .manage(Highlighter::default().expect("failed to load syntax highlighter"))
        .attach(Template::fairing())
        .attach(AdHoc::config::<Config>())
        .attach(Reaper::fairing())
        .attach(Cors::fairing())
}
