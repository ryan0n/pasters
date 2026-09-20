use std::io;
use std::time::Duration;
use std::path::{Path, PathBuf};

use rocket::tokio;

use rocket::{Rocket, Orbit};
use rocket::serde::Deserialize;
use rocket::fairing::{Kind, Fairing, AdHoc, Info};

use time::Duration as Days;

use crate::expiry;

/// Default repeat interval is 5 minutes. A tick is only a handful of directory
/// name comparisons, so it can be frequent: a day's bucket is still processed
/// exactly once, and an outage is caught up on the next tick rather than
/// skipping a day.
const DEFAULT_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// Minimum allowed interval is 30 seconds.
const MIN_INTERVAL: Duration = Duration::from_secs(30);

/// Default time an expired paste sits in the jail before being purged.
const DEFAULT_JAIL_GRACE: i64 = 21;

#[derive(Debug, Deserialize, Clone)]
#[serde(crate = "rocket::serde")]
pub struct Reaper {
    #[serde(default, with = "humantime_serde")]
    reap_interval: Option<Duration>,
    jail_grace_days: Option<i64>,
    upload_dir: PathBuf,
}

#[derive(Default)]
struct Reaped {
    jailed: usize,
    purged: usize,
    buckets: usize,
}

impl Reaper {
    pub fn fairing() -> impl Fairing {
        AdHoc::try_on_ignite("Reaper Config", |rocket| async {
            match rocket.figment().extract::<Self>() {
                Ok(reaper) => Ok(rocket.attach(reaper)),
                Err(e) => {
                    let kind = rocket::error::ErrorKind::Config(e);
                    rocket::Error::from(kind).pretty_print();
                    Err(rocket)
                },
            }
        })
    }

    /// Moves every paste in `bucket` to the jail, then removes the bucket.
    async fn jail_bucket(&self, bucket: &Path, jail: &Path) -> io::Result<usize> {
        let mut moved = 0;
        let mut entries = tokio::fs::read_dir(bucket).await?;
        while let Some(entry) = entries.next_entry().await? {
            let name = entry.file_name();
            let content = self.upload_dir.join(&name);

            // A paste deleted ahead of time leaves its link behind; dropping
            // the link is all that is left to do.
            match tokio::fs::rename(&content, jail.join(&name)).await {
                Ok(()) => moved += 1,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => warn!("could not jail {:?}: {}", name, e),
            }

            let _ = tokio::fs::remove_file(entry.path()).await;
        }

        // Only succeeds once the bucket is empty, which is what we want: a
        // bucket that failed to drain is retried on the next tick.
        let _ = tokio::fs::remove_dir(bucket).await;
        Ok(moved)
    }

    async fn reap(&self) -> io::Result<Reaped> {
        let mut stats = Reaped::default();
        let today = expiry::today();
        let purge_on = today + Days::days(self.jail_grace());
        let jail = expiry::jail_bucket(&self.upload_dir, purge_on);

        // Pastes that have come due: move them out of reach, keep them.
        let expire_root = self.upload_dir.join(expiry::EXPIRE_DIR);
        if let Ok(mut buckets) = tokio::fs::read_dir(&expire_root).await {
            while let Some(entry) = buckets.next_entry().await? {
                let name = entry.file_name();
                let due = match expiry::parse_bucket(&name.to_string_lossy()) {
                    Some(date) if date <= today => date,
                    _ => continue,
                };

                tokio::fs::create_dir_all(&jail).await?;
                stats.jailed += self.jail_bucket(&entry.path(), &jail).await?;
                stats.buckets += 1;
                let _ = due;
            }
        }

        // Jailed pastes whose grace period is over.
        let jail_root = self.upload_dir.join(expiry::JAIL_DIR);
        if let Ok(mut buckets) = tokio::fs::read_dir(&jail_root).await {
            while let Some(entry) = buckets.next_entry().await? {
                let name = entry.file_name();
                match expiry::parse_bucket(&name.to_string_lossy()) {
                    Some(date) if date <= today => {}
                    _ => continue,
                }

                let path = entry.path();
                let count = match tokio::fs::read_dir(&path).await {
                    Ok(mut d) => {
                        let mut n = 0;
                        while d.next_entry().await?.is_some() { n += 1; }
                        n
                    }
                    Err(_) => 0,
                };

                match tokio::fs::remove_dir_all(&path).await {
                    Ok(()) => stats.purged += count,
                    Err(e) => warn!("could not purge {:?}: {}", name, e),
                }
            }
        }

        Ok(stats)
    }

    fn jail_grace(&self) -> i64 {
        self.jail_grace_days.unwrap_or(DEFAULT_JAIL_GRACE).max(0)
    }

    fn interval(&self) -> Duration {
        let base = self.reap_interval.unwrap_or(DEFAULT_INTERVAL);
        std::cmp::max(MIN_INTERVAL, base)
    }
}

#[rocket::async_trait]
impl Fairing for Reaper {
    fn info(&self) -> rocket::fairing::Info {
        Info { name: "Reaper", kind: Kind::Liftoff }
    }

    async fn on_liftoff(&self, _rocket: &Rocket<Orbit>) {
        use yansi::Paint;

        let icon = "💀 ".mask();
        info!("{}{}", icon, "Reaper:".magenta());
        info_!("status: {}", "enabled".green());
        info_!("directory: {}", self.upload_dir.display().magenta());
        info_!("jail grace: {} days", self.jail_grace().magenta());
        info_!("interval: {}", humantime::format_duration(self.interval()).magenta());

        if let Some(i) = self.reap_interval {
            if i < MIN_INTERVAL {
                let f = humantime::format_duration(i);
                warn_!("note: interval minimum is 30s (was {})", f.magenta());
            }
        }

        let reaper = self.clone();
        tokio::spawn(async move {
            loop {
                match reaper.reap().await {
                    Err(e) => warn!("Error encountered while reaping: {}", e),
                    Ok(s) if s.jailed > 0 || s.purged > 0 => {
                        info!("{}reaper: {} jailed from {} bucket(s), {} purged",
                            icon, s.jailed, s.buckets, s.purged)
                    }
                    Ok(_) => {}
                }

                tokio::time::sleep(reaper.interval()).await;
            }
        });
    }
}
