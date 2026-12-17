use rocket::figment::{Figment, Profile};
use rocket::figment::providers::{Format, Toml, Serialized, Env};
use rocket::figment::value::magic::RelativePathBuf;
use rocket::serde::{de, Deserialize, Serialize};

use rocket::{Sentinel, Rocket, Ignite, Request};
use rocket::data::{ByteUnit, ToByteUnit, Limits};
use rocket::http::{Status, uri::Absolute};
use rocket::request::{FromRequest, Outcome};
use rocket::outcome::IntoOutcome;

use yansi::Paint;

use crate::paste_id::PasteId;

#[derive(Debug, Deserialize, Serialize)]
#[serde(crate = "rocket::serde")]
pub struct Config {
    pub id_length: usize,
    pub paste_limit: ByteUnit,
    pub server_url: Absolute<'static>,
    #[serde(deserialize_with = "directory")]
    #[serde(serialize_with = "RelativePathBuf::serialize_original")]
    pub upload_dir: RelativePathBuf,
    /// Secret used to derive per-paste delete tokens. Required; the server
    /// refuses to launch without one, since a default would let anyone forge
    /// a token for any paste.
    pub delete_secret: Option<String>,
    /// Lifetime applied when a paste doesn't ask for one; see `expiry::OPTIONS`.
    pub default_expiry: String,
    /// Days an expired paste sits in the jail before it is purged.
    pub jail_grace_days: Option<i64>,
    /// Optional upstream to fetch pastes from when not found locally.
    /// The paste ID (e.g. `abc` or `abc.py`) is appended as the `p` query
    /// parameter: `<upstream_paste_url>?p=<id>`.
    /// Example: `https://old-pastes.example.com/fetch`
    pub upstream_paste_url: Option<String>,
}

impl Config {
    /// The delete ID handed to whoever created this paste.
    pub fn delete_id(&self, id: &PasteId<'_>) -> String {
        match self.delete_secret.as_deref() {
            Some(secret) => crate::delete_token::delete_id(secret, id.id()),
            None => String::new(),
        }
    }

    /// Catches a typo at startup; it would otherwise keep every paste forever.
    pub fn check_expiry(&self) -> Result<(), String> {
        let known: Vec<_> = crate::expiry::OPTIONS.iter().map(|(token, _, _)| *token).collect();
        match known.contains(&self.default_expiry.as_str()) {
            true => Ok(()),
            false => Err(format!("`default_expiry` is \"{}\" but must be one of: {}",
                self.default_expiry, known.join(", "))),
        }
    }

    pub fn jail_grace(&self) -> i64 {
        self.jail_grace_days.unwrap_or(21).max(0)
    }

    pub fn figment() -> Figment {
        #[cfg(debug_assertions)] const DEFAULT_PROFILE: &str = "debug";
        #[cfg(not(debug_assertions))] const DEFAULT_PROFILE: &str = "release";

        // This the base figment, without our `Config` defaults.
        let mut figment = Figment::new()
            .join(rocket::Config::default())
            .merge(Toml::file(Env::var_or("PASTE_CONFIG", "Paste.toml")).nested())
            .merge(Env::prefixed("PASTE_").profile(Profile::Global))
            .select(Profile::from_env_or("PASTE_PROFILE", DEFAULT_PROFILE));

        // Dynamically determine `server_url` default based on address/port.
        let default_server_url = match figment.extract::<rocket::Config>() {
            Ok(config) => {
                let proto = if config.tls_enabled() { "https" } else { "http" };
                let url = format!("{}://{}:{}", proto, config.address, config.port);
                Absolute::parse_owned(url).expect("default URL is Absolute")
            },
            Err(_) => uri!("http://127.0.0.1:8017"),
        };

        // Now set the `Config` defaults.
        figment = figment
            .join(Serialized::defaults(Config {
                id_length: 3,
                paste_limit: 8.mebibytes(),
                server_url: default_server_url,
                upload_dir: "upload".into(),
                delete_secret: None,
                default_expiry: "1y".into(),
                jail_grace_days: None,
                upstream_paste_url: None,
            }));

        Self::configure_rocket(figment)
    }

    /// Derives Rocket's own settings from ours. If this fails now, it's fine -
    /// it'll fail when attached too, so we won't miss out.
    pub fn configure_rocket(mut figment: Figment) -> Figment {
        if let Ok(config) = figment.extract::<Self>() {
            // Rocket reads past `paste_limit` so a slightly-oversized body is
            // consumed in full and can be refused with a clean 413. Stopping at
            // the limit instead leaves the client still sending, which a proxy
            // in front reports as a broken pipe (502) rather than our refusal.
            let read_limit = config.paste_limit * 2;
            // URL encoding can triple the size of a form.
            let form_limit = config.paste_limit * 3 + 64.kibibytes();
            figment = figment
                .merge((rocket::Config::TEMP_DIR, config.upload_dir))
                .merge((rocket::Config::LIMITS, Limits::default()
                    .limit("form", form_limit)
                    .limit("data-form", read_limit)
                    .limit("file", read_limit)
                    .limit("string", read_limit)
                    .limit("bytes", read_limit)
                    .limit("json", read_limit)
                    .limit("msgpack", read_limit)
                    .limit("paste", read_limit),
                ));
        }

        figment
    }
}

impl Sentinel for Config {
    fn abort(rocket: &Rocket<Ignite>) -> bool {
        rocket.state::<Self>().is_none()
    }
}

#[rocket::async_trait]
impl<'r> FromRequest<'r> for &'r Config {
    type Error = ();

    async fn from_request(req: &'r Request<'_>) -> Outcome<Self, Self::Error> {
        req.rocket().state::<Config>().or_error((Status::InternalServerError, ()))
    }
}

fn directory<'de, D: de::Deserializer<'de>>(de: D) -> Result<RelativePathBuf, D::Error> {
    let path = RelativePathBuf::deserialize(de)?;
    let resolved = path.relative();
    if !resolved.exists() {
        let path = resolved.display();
        return Err(de::Error::custom(format!("Path {} does not exist.", path.primary())));
    }

    if !resolved.is_dir() {
        let path = resolved.display();
        return Err(de::Error::custom(format!("Path {} is not a directory.", path.primary())));
    }

    Ok(path)
}
