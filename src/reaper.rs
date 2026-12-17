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
    /// Replaced by `default_expiry`; only read to warn about it.
    max_age: Option<rocket::serde::de::IgnoredAny>,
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

            // When the paste is gone, or a newer one has its ID, dropping the
            // link is all that is left to do.
            if expiry::same_file(&content, &entry.path()) {
                if let Err(e) = tokio::fs::rename(&content, jail.join(&name)).await {
                    // The link is the only record of the due date: keep it, so
                    // the next tick tries again.
                    warn!("could not jail {:?}: {}", name, e);
                    continue;
                }
                moved += 1;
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
                match expiry::parse_bucket(&name.to_string_lossy()) {
                    Some(date) if expiry::is_over(date) => {}
                    _ => continue,
                }

                tokio::fs::create_dir_all(&jail).await?;
                stats.jailed += self.jail_bucket(&entry.path(), &jail).await?;
                stats.buckets += 1;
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

        if self.max_age.is_some() {
            warn_!("`max_age` is ignored: pastes get `default_expiry` when they are created");
            warn_!("to expire older ones too, run scripts/backfill-expiry.py");
        }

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

#[cfg(test)]
mod tests {
    use super::*;

    fn reaper(test: &str) -> Reaper {
        let upload_dir = std::env::temp_dir().join(format!("reaper-{test}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&upload_dir);
        std::fs::create_dir_all(&upload_dir).unwrap();
        Reaper { reap_interval: None, jail_grace_days: None, upload_dir, max_age: None }
    }

    /// Creates a paste with a link in the bucket `days` from today.
    fn paste_due(reaper: &Reaper, id: &str, days: i64) -> PathBuf {
        let bucket = expiry::expire_bucket(&reaper.upload_dir, expiry::today() + Days::days(days));
        std::fs::create_dir_all(&bucket).unwrap();
        std::fs::write(reaper.upload_dir.join(id), id).unwrap();
        std::fs::hard_link(reaper.upload_dir.join(id), bucket.join(id)).unwrap();
        bucket.join(id)
    }

    #[rocket::async_test]
    async fn jails_only_pastes_whose_due_day_is_over() {
        let reaper = reaper("due");
        paste_due(&reaper, "old", -1);
        paste_due(&reaper, "today", 0);
        assert_eq!(reaper.reap().await.unwrap().jailed, 1);
        assert!(!reaper.upload_dir.join("old").exists());
        assert!(reaper.upload_dir.join("today").exists());
        std::fs::remove_dir_all(&reaper.upload_dir).unwrap();
    }

    #[rocket::async_test]
    async fn a_stale_link_does_not_take_a_newer_paste() {
        let reaper = reaper("stale");
        let link = paste_due(&reaper, "abc", -1);
        std::fs::remove_file(reaper.upload_dir.join("abc")).unwrap();
        std::fs::write(reaper.upload_dir.join("abc"), "newer").unwrap();
        assert_eq!(reaper.reap().await.unwrap().jailed, 0);
        assert!(reaper.upload_dir.join("abc").exists());
        assert!(!link.exists());
        std::fs::remove_dir_all(&reaper.upload_dir).unwrap();
    }

    #[rocket::async_test]
    async fn a_failed_move_is_retried() {
        let reaper = reaper("retry");
        let link = paste_due(&reaper, "abc", -1);
        let jail = reaper.upload_dir.join("jail");
        // A directory in the way makes the rename fail.
        std::fs::create_dir_all(jail.join("abc")).unwrap();
        assert_eq!(reaper.jail_bucket(link.parent().unwrap(), &jail).await.unwrap(), 0);
        assert!(link.exists());
        std::fs::remove_dir(jail.join("abc")).unwrap();
        assert_eq!(reaper.jail_bucket(link.parent().unwrap(), &jail).await.unwrap(), 1);
        assert!(!link.exists());
        std::fs::remove_dir_all(&reaper.upload_dir).unwrap();
    }
}
