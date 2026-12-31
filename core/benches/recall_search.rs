// SPDX-License-Identifier: MPL-2.0
//! Search latency over a large, entirely fictional Recall index.
//!
//! cargo bench -p wayfinch-core --features recall --bench recall_search -- DIR [options]
//!
//! DIR keeps the generated index between runs. Its key is derived from the
//! seed and protects nothing. See docs/recall-search.md for the method.
use std::{
    collections::HashMap,
    env,
    error::Error,
    fs, io,
    path::{Path, PathBuf},
    time::Instant,
};
use wayfinch_core::recall::{Capture, Consent, Key, KeySlot, Page, Recorder, Rules, Store};

const SEED: u64 = 0x5741_5946_494e_4348;
const DAY: i64 = 86_400_000;
const NOW: i64 = 1_767_225_600_000; // 2026-01-01T00:00:00Z
const DAYS: i64 = 730;
const VOCABULARY: usize = 400_000;
const TOPICS: usize = 400;
const SITES: usize = 3_000;
const RESULTS: usize = 20; // The Windows host asks for 20.
const TARGET_MS: f64 = 200.0;

/// SplitMix64. The corpus must not change with a dependency's generator.
struct Random(u64);
impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn below(&mut self, n: usize) -> usize {
        (self.unit() * n as f64) as usize
    }
    /// Zipf-like rank in 0..n with exponent near 1.
    fn rank(&mut self, n: usize) -> usize {
        (((n as f64 + 1.0).powf(self.unit()) - 1.0) as usize).min(n - 1)
    }
    fn normal(&mut self) -> f64 {
        let r = (-2.0 * (1.0 - self.unit()).ln()).sqrt();
        r * (std::f64::consts::TAU * self.unit()).cos()
    }
}

/// Common English first, then invented words, in order of frequency.
fn vocabulary() -> Vec<String> {
    const COMMON: &str = "the of and to in a is that for it as was with be by on not he his but \
        at are this have from or had an they which one you were all her she there would their we \
        him been has when who will no more if out so up said what its about than into them can \
        only other time new some could these two may first then do any like my now over such our \
        man me even most made after also did many off before must well back through years much \
        where your way down should because long each just state those people too good world make \
        very year still work day life never last same another know while use house small end \
        page read share home search menu privacy contact next previous comments article";
    let mut words: Vec<String> = COMMON.split_whitespace().map(str::to_owned).collect();
    let mut seen: std::collections::HashSet<String> = words.iter().cloned().collect();
    const START: [&str; 24] = [
        "b", "br", "c", "ch", "d", "dr", "f", "g", "gr", "h", "k", "l", "m", "n", "p", "pl", "r",
        "s", "st", "t", "tr", "v", "w", "",
    ];
    const VOWEL: [&str; 10] = ["a", "e", "i", "o", "u", "ea", "ou", "ai", "io", "é"];
    const END: [&str; 14] = [
        "", "", "", "n", "r", "s", "l", "t", "m", "nd", "st", "ck", "rt", "x",
    ];
    const SUFFIX: [&str; 12] = [
        "", "", "", "", "s", "ing", "ed", "er", "ly", "tion", "ment", "ness",
    ];
    let mut r = Random(SEED);
    while words.len() < VOCABULARY {
        let mut w = String::new();
        for _ in 0..1 + r.below(2) + r.below(3) {
            w += START[r.below(START.len())];
            let accented = usize::from(r.below(40) == 0);
            w += VOWEL[r.below(VOWEL.len() - 1 + accented)];
            w += END[r.below(END.len())];
        }
        w += SUFFIX[r.below(SUFFIX.len())];
        if w.len() > 1 && seen.insert(w.clone()) {
            words.push(w);
        }
    }
    words
}

struct Fiction {
    url: String,
    title: String,
    text: String,
    foreground_ms: i64,
}

/// Page `i` depends only on the seed and `i`.
fn fiction(i: usize, words: &[String]) -> Fiction {
    let mut r = Random(SEED ^ (i as u64 + 1).wrapping_mul(0xd6e8_feb8_6659_fd93));
    let site = r.rank(SITES);
    let topic = (site * 7 + r.below(3)) % TOPICS;
    // Each topic has its own 300 words, so related words occur together.
    let word = |r: &mut Random| -> &str {
        if r.below(5) == 0 {
            &words[2_000 + topic * 300 + r.rank(300)]
        } else {
            &words[r.rank(words.len())]
        }
    };
    let mut title = String::new();
    for _ in 0..3 + r.below(6) {
        title += word(&mut r);
        title.push(' ');
    }
    title += &format!("| Site {site}");
    // Log-normal lengths: median about 3.3 KB, mean about 5.2 KB.
    let size = (8.1 + 0.95 * r.normal()).exp().clamp(200.0, 190_000.0) as usize;
    let mut text = String::with_capacity(size + 64);
    let mut left = 0;
    while text.len() < size {
        if left == 0 {
            if !text.is_empty() {
                text.pop();
                text += if r.below(5) == 0 { ".\n" } else { ". " };
            }
            left = 5 + r.below(20);
        }
        left -= 1;
        if r.below(150) == 0 {
            text += &format!("{:x}", r.next() >> 40); // Order numbers, hashes, prices.
        } else {
            text += word(&mut r);
        }
        text.push(' ');
    }
    let host = match site % 4 {
        0 => format!("www.site{site}.example"),
        1 => format!("docs.site{site}.example"),
        _ => format!("site{site}.example"),
    };
    Fiction {
        url: format!(
            "https://{host}/{}/{i}?ref={:x}",
            words[2_000 + topic * 300],
            r.next() >> 44
        ),
        title,
        text,
        foreground_ms: (5_000.0 + (10.0 + 1.2 * r.normal()).exp()).min(3_600_000.0) as i64,
    }
}

struct Slot(Key);
impl KeySlot for Slot {
    fn load(&self) -> io::Result<Option<Key>> {
        Ok(Some(self.0.clone()))
    }
    fn install_new(&mut self, _: &[u8; 32]) -> io::Result<()> {
        Err(io::ErrorKind::AlreadyExists.into())
    }
}

fn key() -> Key {
    let mut r = Random(SEED);
    let mut key = Key::default();
    key.iter_mut().for_each(|b| *b = r.next() as u8);
    key
}

struct Step {
    page: usize,
    visit: i64,
    time: i64,
}

/// Every visit in order. One in eight also returns to an earlier page.
fn steps(pages: usize) -> Vec<Step> {
    let mut list = Vec::new();
    for step in 0..pages {
        let mut r = Random(SEED ^ !(step as u64));
        let again = (step > 100 && r.below(8) == 0).then(|| r.below(step));
        let time = NOW - DAYS * DAY + (DAYS * DAY) / pages as i64 * step as i64;
        for page in [Some(step), again].into_iter().flatten() {
            let visit = list.len() as i64 + 1;
            list.push(Step { page, visit, time });
        }
    }
    list
}

/// Record through the same code as the browser, one transaction per visit.
fn record(path: &Path, steps: &[Step], words: &[String]) -> Result<u64, Box<dyn Error>> {
    let consent = Consent::Reviewed(Rules::new("", "")?);
    let mut writer = Recorder::start(path, &mut Slot(key()), consent)?.unwrap();
    for step in steps {
        let f = fiction(step.page, words);
        let page = Page {
            document: 1,
            url: &f.url,
            private: false,
            password_field: false,
            locked: false,
            idle_ms: 0,
        };
        let sample = Capture {
            document: 1,
            reported_url: &f.url,
            visit: step.visit,
            from_visit: None,
            tab: "tab",
            time_ms: step.time,
            foreground_ms: f.foreground_ms,
            title: &f.title,
            text: &f.text,
            scroll_y: 0,
        };
        writer.capture(page, sample)?;
    }
    Ok(writer.text_bytes())
}

unsafe extern "C" {
    fn sqlite3_key(db: *mut rusqlite::ffi::sqlite3, key: *const u8, len: i32) -> i32;
}

/// Write the same rows in large transactions. Recording 50,000 pages one at a
/// time can take over an hour. The word list goes in shuffled, so its tree
/// is about as full as one that grew page by page.
fn load_rows(path: &Path, steps: &[Step], words: &[String]) -> Result<(), Box<dyn Error>> {
    let db = rusqlite::Connection::open(path)?;
    let hex: String = key().iter().map(|b| format!("{b:02x}")).collect();
    let secret = format!("x'{hex}'");
    db.query_row("PRAGMA cipher='sqlcipher'", [], |_| Ok(()))?;
    // SAFETY: The connection is live and SQLite reads the string synchronously.
    let status = unsafe { sqlite3_key(db.handle(), secret.as_ptr(), secret.len() as i32) };
    assert_eq!(status, 0);
    db.execute_batch(
        "PRAGMA cache_size=-262144; PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; BEGIN;",
    )?;
    let mut counts: HashMap<String, i64> = HashMap::new();
    for (n, step) in steps.iter().enumerate() {
        let f = fiction(step.page, words);
        let site = f.url.split(['/', '.']).find(|p| p.starts_with("site"));
        let site = format!("{}.example", site.unwrap());
        let id: i64 = db
            .prepare_cached(
                "INSERT INTO pages(url,site,first_seen,last_seen,visit_count,foreground_ms,title,
                     text_bytes,text_hash,captured_at) VALUES (?1,?2,?3,?3,1,?4,?5,?6,?7,?3)
                 ON CONFLICT(url) DO UPDATE SET visit_count=visit_count+1,
                     last_seen=excluded.last_seen, captured_at=excluded.captured_at,
                     foreground_ms=foreground_ms+excluded.foreground_ms RETURNING id",
            )?
            .query_row(
                rusqlite::params![
                    f.url,
                    site,
                    step.time,
                    f.foreground_ms,
                    f.title,
                    f.text.len() as i64,
                    format!("{:064x}", step.page),
                ],
                |r| r.get(0),
            )?;
        db.prepare_cached(
            "INSERT INTO visits(id,page_id,time,duration_ms,tab_id,trail_id)
             VALUES (?1,?2,?3,?4,'tab',?1)",
        )?
        .execute([step.visit, id, step.time, f.foreground_ms])?;
        assert_eq!(id, step.page as i64 + 1);
        let indexed: bool = db
            .prepare_cached("SELECT visit_count > 1 FROM pages WHERE id = ?")?
            .query_row([id], |r| r.get(0))?;
        if !indexed {
            db.prepare_cached("INSERT INTO page_text(rowid,title,body) VALUES (?,?,?)")?
                .execute(rusqlite::params![id, f.title, f.text])?;
            let text = format!("{}\n{}", f.title, f.text)
                .to_lowercase()
                .replace('é', "e");
            let unique: std::collections::HashSet<&str> = text
                .split(|c: char| !c.is_ascii_alphanumeric())
                .filter(|w| {
                    (3..=32).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_alphabetic())
                })
                .collect();
            for w in unique {
                match counts.get_mut(w) {
                    Some(n) => *n += 1,
                    None => drop(counts.insert(w.to_owned(), 1)),
                }
            }
        }
        if (n + 1) % 1_000 == 0 {
            db.execute_batch("COMMIT; BEGIN;")?;
        }
    }
    let mut counts: Vec<_> = counts.into_iter().collect();
    counts.sort();
    let mut r = Random(SEED);
    for i in (1..counts.len()).rev() {
        counts.swap(i, r.below(i + 1));
    }
    for (word, n) in counts {
        db.prepare_cached("INSERT INTO words VALUES (?,?)")?
            .execute(rusqlite::params![word, n])?;
    }
    db.execute_batch("COMMIT")?;
    Ok(())
}

fn build(path: &Path, pages: usize, recorded: usize) -> Result<(), Box<dyn Error>> {
    let words = vocabulary();
    let unfinished = path.with_extension("partial");
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{suffix}", unfinished.display()));
    }
    let started = Instant::now();
    let steps = steps(pages);
    // The newest pages always go through the recorder, which leaves the many
    // small full-text segments a profile in daily use has.
    let first = pages.saturating_sub(recorded);
    let split = steps.iter().position(|s| s.page == first).unwrap_or(0);
    record(&unfinished, &[], &words)?;
    if split > 0 {
        load_rows(&unfinished, &steps[..split], &words)?;
    }
    println!("loaded {split} visits in {:.0?}", started.elapsed());
    let recording = Instant::now();
    let bytes = record(&unfinished, &steps[split..], &words)?;
    println!(
        "recorded {} visits in {:.0?}. {:.1} MiB of text",
        steps.len() - split,
        recording.elapsed(),
        bytes as f64 / 1_048_576.0,
    );
    fs::rename(&unfinished, path)?;
    Ok(())
}

/// Drop this one file from the Windows cache. Opening a file unbuffered
/// purges its cached pages when no other handle is using them.
#[cfg(windows)]
fn evict(path: &Path) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_NO_BUFFERING: u32 = 0x2000_0000;
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_NO_BUFFERING)
        .open(path)
        .map(drop)
}
#[cfg(not(windows))]
fn evict(_: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

/// Read throughput with and without the cache shows whether eviction worked.
fn check_eviction(path: &Path) -> io::Result<()> {
    use std::io::Read;
    let mut buffer = vec![0; 1 << 20];
    let mut rate = || -> io::Result<f64> {
        let start = Instant::now();
        let (mut file, mut total) = (fs::File::open(path)?, 0);
        while total < 256 << 20 {
            match file.read(&mut buffer)? {
                0 => break,
                n => total += n,
            }
        }
        Ok(total as f64 / 1_048_576.0 / start.elapsed().as_secs_f64())
    };
    rate()?;
    let warm = rate()?;
    evict(path)?;
    let cold = rate()?;
    println!("sequential read: cached {warm:.0} MiB/s, after eviction {cold:.0} MiB/s");
    Ok(())
}

/// The share of all CPU time that was busy since the last call.
#[cfg(windows)]
fn load() -> f64 {
    use std::sync::Mutex;
    unsafe extern "system" {
        fn GetSystemTimes(idle: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
    }
    static LAST: Mutex<(u64, u64)> = Mutex::new((0, 0));
    let (mut idle, mut kernel, mut user) = (0, 0, 0);
    // SAFETY: Each FILETIME is eight bytes, written once to a live local.
    if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } == 0 {
        return f64::NAN;
    }
    let mut last = LAST.lock().unwrap();
    let total = kernel + user; // Kernel time includes idle time.
    let busy = 1.0 - (idle - last.0) as f64 / (total - last.1).max(1) as f64;
    *last = (idle, total);
    busy * 100.0
}
#[cfg(not(windows))]
fn load() -> f64 {
    f64::NAN
}

/// CPU time used by this thread, in cycles. Other programs slow the clock
/// time of a search far more than this.
#[cfg(windows)]
fn cycles() -> u64 {
    unsafe extern "system" {
        fn GetCurrentThread() -> isize;
        fn QueryThreadCycleTime(thread: isize, cycles: *mut u64) -> i32;
    }
    let mut n = 0;
    // SAFETY: The pseudo-handle needs no cleanup and n is a live local.
    unsafe { QueryThreadCycleTime(GetCurrentThread(), &mut n) };
    n
}
#[cfg(not(windows))]
fn cycles() -> u64 {
    0
}

/// Cycles per millisecond: the best of many short spins, so an interrupted
/// spin does not count.
fn cycle_rate() -> f64 {
    (0..200)
        .map(|_| {
            let (start, from) = (Instant::now(), cycles());
            while start.elapsed().as_micros() < 500 {}
            (cycles() - from) as f64 / (start.elapsed().as_secs_f64() * 1000.0)
        })
        .fold(0.0, f64::max)
}

/// Queries of each kind. Several words per kind, so one lucky word cannot
/// stand for all of them.
fn queries(words: &[String]) -> Vec<(&'static str, Vec<String>)> {
    let ascii = |from: usize| -> Vec<&str> {
        words[from..]
            .iter()
            .filter(|w| w.is_ascii() && w.len() >= 6)
            .take(4)
            .map(String::as_str)
            .collect()
    };
    let (often, some, rare) = (ascii(400), ascii(20_000), ascii(150_000));
    let each = |f: &dyn Fn(usize) -> String| (0..4).map(f).collect::<Vec<_>>();
    let common = ["the", "with", "people", "search"];
    // Topic words at sites which use that topic.
    let topical = |site: usize| words[2_000 + (site * 7 % TOPICS) * 300 + 1].as_str();
    vec![
        ("very common word", each(&|i| common[i].into())),
        ("frequent word", each(&|i| often[i].into())),
        ("occasional word", each(&|i| some[i].into())),
        ("rare word", each(&|i| rare[i].into())),
        (
            "short prefix",
            each(&|i| ["the", "sta", "bre", "com"][i].into()),
        ),
        ("typed prefix", each(&|i| often[i][..5].into())),
        (
            "two words",
            each(&|i| format!("{} {}", common[i], often[i])),
        ),
        (
            "four words",
            each(&|i| format!("the and {} {}", often[i], often[(i + 1) % 4])),
        ),
        ("middle of a word", each(&|i| rare[i][1..].into())),
        (
            "no match",
            each(&|i| ["zzqxv", "qqqzzz", "xvxvxv", "wqzwqz"][i].into()),
        ),
        (
            "words, one misspelled",
            each(&|i| format!("{} {} zzqxv{i}", common[i], often[i])),
        ),
        (
            "large site + common",
            each(&|i| format!("site:site{}.example {}", i + 2, common[i])),
        ),
        (
            "small site + common",
            each(&|i| format!("site:site{}.example {}", 2_902 + i * 4, common[i])),
        ),
        (
            "site + topic word",
            each(&|i| format!("site:site{}.example {}", 42 + i, topical(42 + i))),
        ),
        (
            "old dates + common",
            each(&|i| format!("before:2024-02-{:02} {}", 10 + i, common[i])),
        ),
        (
            "recent dates + common",
            each(&|i| format!("after:2025-12-{:02} {}", 10 + i, common[i])),
        ),
        (
            "dates + frequent",
            each(&|i| format!("after:2024-06-01 before:2024-06-{:02} {}", 20 + i, often[i])),
        ),
        (
            "site + dates + common",
            each(&|i| format!("site:site{}.example before:2024-06-30 {}", i + 2, common[i])),
        ),
        (
            "site only",
            each(&|i| format!("site:site{}.example", [2, 50, 500, 2_902][i])),
        ),
        (
            "dates only",
            each(&|i| format!("before:2024-0{}-01", i + 2)),
        ),
    ]
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    // Nearest rank: an observed value, never an interpolated one.
    sorted[((p / 100.0 * sorted.len() as f64).ceil() as usize).clamp(1, sorted.len()) - 1]
}

fn line(name: &str, times: &mut [f64], cpu: &mut [f64]) {
    times.sort_by(f64::total_cmp);
    cpu.sort_by(f64::total_cmp);
    let over = times.iter().filter(|t| **t >= TARGET_MS).count();
    println!(
        "| {name} | {} | {:.1} | {:.1} | {:.1} | {:.1} | {over} | {:.1} |",
        times.len(),
        percentile(times, 50.0),
        percentile(times, 95.0),
        percentile(times, 99.0),
        times[times.len() - 1],
        percentile(cpu, 50.0),
    );
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Cold,
    Reopened,
    Repeat,
}

fn measure(path: &Path, mode: Mode, rounds: usize, only: &str) -> Result<(), Box<dyn Error>> {
    let key = key();
    let mut list: Vec<(&str, String)> = queries(&vocabulary())
        .into_iter()
        .filter(|(kind, _)| kind.contains(only))
        .flat_map(|(kind, q)| q.into_iter().map(move |q| (kind, q)))
        .collect();
    println!(
        "\n### {}\n",
        match mode {
            Mode::Cold => "Cold: file evicted, new connection",
            Mode::Reopened => "Repeat, Windows host: file cached, new connection",
            Mode::Repeat => "Repeat, open connection",
        }
    );
    let mut kept = None; // When cold, an open handle could keep the file cached.
    if mode != Mode::Cold {
        kept = Some(Store::open_reader(path, &key)?);
        for (_, q) in &list {
            kept.as_mut().unwrap().search(q, RESULTS, NOW)?;
        }
    }
    let mut times: HashMap<&str, (Vec<f64>, Vec<f64>)> = HashMap::new();
    let mut hits: HashMap<&str, usize> = HashMap::new();
    let mut busy = Vec::new();
    let rate = cycle_rate();
    let mut r = Random(SEED);
    load();
    for _ in 0..rounds {
        // A new order each round, so no kind always follows the same one.
        for i in (1..list.len()).rev() {
            list.swap(i, r.below(i + 1));
        }
        for (kind, q) in &list {
            if mode == Mode::Cold {
                evict(path)?;
            }
            let (start, from) = (Instant::now(), cycles());
            let found = if mode == Mode::Repeat {
                kept.as_mut().unwrap().search(q, RESULTS, NOW)?
            } else {
                // The Windows host opens and closes the index for each search.
                let mut store = Store::open_reader(path, &key)?;
                store.search(q, RESULTS, NOW)?
            };
            let (clock, cpu) = times.entry(kind).or_default();
            clock.push(start.elapsed().as_secs_f64() * 1000.0);
            cpu.push((cycles() - from) as f64 / rate);
            *hits.entry(kind).or_default() += found.len();
        }
        busy.push(load());
    }
    println!("| Search | Runs | p50 ms | p95 ms | p99 ms | Max ms | Over 200 | CPU p50 ms |");
    println!("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    let (mut all, mut all_cpu) = (Vec::new(), Vec::new());
    for (kind, _) in queries(&vocabulary()) {
        if let Some((t, cpu)) = times.get_mut(kind) {
            all.extend_from_slice(t);
            all_cpu.extend_from_slice(cpu);
            let average = hits[kind] as f64 / t.len() as f64;
            line(&format!("{kind} ({average:.0} hits)"), t, cpu);
        }
    }
    line("**All**", &mut all, &mut all_cpu);
    busy.sort_by(f64::total_cmp);
    println!(
        "\nWhole-PC CPU load per round, this process included: median {:.0}%, highest {:.0}%",
        percentile(&busy, 50.0),
        busy[busy.len() - 1]
    );
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let (mut dir, mut pages, mut rounds, mut only) = (None, 50_000, 10, String::new());
    let mut recorded = 1_000;
    let mut modes = vec![Mode::Cold, Mode::Reopened, Mode::Repeat];
    let mut args = env::args().skip(1).filter(|a| a != "--bench");
    while let Some(a) = args.next() {
        let mut value = || args.next().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--pages" => pages = value()?.parse()?,
            "--recorded" => recorded = value()?.parse()?,
            "--rounds" => rounds = value()?.parse::<usize>()?.max(1),
            "--only" => only = value()?,
            "--mode" => {
                modes = vec![match value()?.as_str() {
                    "cold" => Mode::Cold,
                    "reopened" => Mode::Reopened,
                    "repeat" => Mode::Repeat,
                    "build" => {
                        modes.clear();
                        continue;
                    }
                    other => return Err(format!("unknown mode {other}").into()),
                }]
            }
            _ if dir.is_none() && !a.starts_with("--") => dir = Some(PathBuf::from(a)),
            _ => return Err(format!("unexpected argument {a}").into()),
        }
    }
    let Some(dir) = dir else {
        println!("Skipped. Name a directory for the generated index to run this benchmark.");
        return Ok(());
    };
    fs::create_dir_all(&dir)?;
    let path = dir.join(format!("fiction-{pages}.db"));
    if !path.exists() {
        build(&path, pages, recorded)?;
    }
    println!(
        "{pages} pages, index file {:.0} MiB",
        path.metadata()?.len() as f64 / 1_048_576.0
    );
    if modes.contains(&Mode::Cold) {
        check_eviction(&path)?;
    }
    for mode in modes {
        measure(&path, mode, rounds, &only)?;
    }
    Ok(())
}
