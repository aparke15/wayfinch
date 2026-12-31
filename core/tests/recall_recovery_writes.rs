// SPDX-License-Identifier: MPL-2.0
//! A full disk and a killed process at each individual write. A wrapper around
//! the platform's file layer fails or freezes chosen writes, so no real disk is
//! filled. The kill tests run this same binary as a separate process.
#![cfg(feature = "recall")]
use rusqlite::{Connection, OpenFlags, ffi};
use std::{
    cell::Cell,
    env,
    ffi::{CStr, c_char, c_int, c_void},
    fs,
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::{
        Once, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
};
use wayfinch_core::recall::{Capture, Consent, Key, KeySlot, Page, Recorder, Result, Rules, Store};

const NOW: i64 = 1_767_225_600_000;
const KEY: [u8; 32] = [21; 32];
/// Every saved title, address and body contains one of these.
const MARKERS: [&[u8]; 3] = [b"garden.example", b"Marigold", b"crocus"];

// ---- File layer ----

thread_local! {
    /// Writes, truncations and flushes on this thread since the last `arm`.
    static OPS: Cell<u64> = const { Cell::new(0) };
    static FLUSHES: Cell<u64> = const { Cell::new(0) };
    /// The first operation to disturb. Zero disturbs none.
    static AT: Cell<u64> = const { Cell::new(0) };
    static FAIL_READS: Cell<bool> = const { Cell::new(false) };
}
/// In a child process, freeze until killed. Otherwise report a full disk.
static FREEZE: AtomicBool = AtomicBool::new(false);
static OPEN: OnceLock<OpenFn> = OnceLock::new();
static BASE: OnceLock<usize> = OnceLock::new();
static WRAPPED: OnceLock<usize> = OnceLock::new();

type OpenFn = unsafe extern "C" fn(
    *mut ffi::sqlite3_vfs,
    *const c_char,
    *mut ffi::sqlite3_file,
    c_int,
    *mut c_int,
) -> c_int;

unsafe extern "C" {
    fn sqlite3mc_vfs_create(real: *const c_char, make_default: c_int) -> c_int;
}

fn arm(at: u64) {
    OPS.set(0);
    FLUSHES.set(0);
    AT.set(at);
}

fn say(line: &str) {
    let mut out = io::stdout().lock();
    // The test runner prints its own text without a line break first.
    writeln!(out, "\n{line}").unwrap();
    out.flush().unwrap();
}

/// True if this operation must be disturbed. The disk stays full until rearmed.
fn disturb() -> bool {
    OPS.set(OPS.get() + 1);
    AT.get() != 0 && OPS.get() >= AT.get()
}

fn freeze() -> ! {
    say("frozen");
    loop {
        std::thread::park();
    }
}

fn base() -> &'static ffi::sqlite3_io_methods {
    // SAFETY: The platform's method table is a static that lives forever.
    unsafe { &*(*BASE.get().unwrap() as *const ffi::sqlite3_io_methods) }
}

unsafe extern "C" fn write(
    file: *mut ffi::sqlite3_file,
    data: *const c_void,
    len: c_int,
    at: ffi::sqlite3_int64,
) -> c_int {
    let real = base().xWrite.unwrap();
    if disturb() {
        if !FREEZE.load(Relaxed) {
            return ffi::SQLITE_FULL;
        }
        // Leave a torn write behind.
        // SAFETY: SQLite's arguments, with a shorter length.
        unsafe { real(file, data, len / 2, at) };
        freeze();
    }
    // SAFETY: SQLite's own arguments are passed on unchanged.
    unsafe { real(file, data, len, at) }
}

unsafe extern "C" fn truncate(file: *mut ffi::sqlite3_file, len: ffi::sqlite3_int64) -> c_int {
    if disturb() && FREEZE.load(Relaxed) {
        freeze();
    }
    // SAFETY: SQLite's own arguments are passed on unchanged.
    unsafe { base().xTruncate.unwrap()(file, len) }
}

unsafe extern "C" fn sync(file: *mut ffi::sqlite3_file, flags: c_int) -> c_int {
    FLUSHES.set(FLUSHES.get() + 1);
    if disturb() && FREEZE.load(Relaxed) {
        freeze();
    }
    // SAFETY: SQLite's own arguments are passed on unchanged.
    unsafe { base().xSync.unwrap()(file, flags) }
}

unsafe extern "C" fn read(
    file: *mut ffi::sqlite3_file,
    out: *mut c_void,
    len: c_int,
    at: ffi::sqlite3_int64,
) -> c_int {
    if FAIL_READS.get() {
        return ffi::SQLITE_IOERR_READ;
    }
    // SAFETY: SQLite's own arguments are passed on unchanged.
    unsafe { base().xRead.unwrap()(file, out, len, at) }
}

unsafe extern "C" fn open(
    vfs: *mut ffi::sqlite3_vfs,
    name: *const c_char,
    file: *mut ffi::sqlite3_file,
    flags: c_int,
    out: *mut c_int,
) -> c_int {
    // SAFETY: SQLite's own arguments. On success the file holds the platform's
    // method table, which is swapped for a copy that differs in four entries.
    unsafe {
        let rc = OPEN.get().unwrap()(vfs, name, file, flags, out);
        if rc == ffi::SQLITE_OK && !(*file).pMethods.is_null() {
            let real = (*file).pMethods;
            assert_eq!(*BASE.get_or_init(|| real as usize), real as usize);
            let wrapped = WRAPPED.get_or_init(|| {
                let mut methods = *real;
                methods.xWrite = Some(write);
                methods.xTruncate = Some(truncate);
                methods.xSync = Some(sync);
                methods.xRead = Some(read);
                Box::into_raw(Box::new(methods)) as usize
            });
            (*file).pMethods = *wrapped as *const ffi::sqlite3_io_methods;
        }
        rc
    }
}

/// Route this process's Recall files through the wrapper, below the encryption.
fn install() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let real: &CStr = if cfg!(windows) { c"win32" } else { c"unix" };
        // SAFETY: SQLite initializes itself in vfs_find. The copied table and its
        // name are never freed. No Recall file has been opened yet.
        unsafe {
            let real = ffi::sqlite3_vfs_find(real.as_ptr());
            assert!(!real.is_null());
            let mut vfs = *real;
            assert!(OPEN.set(vfs.xOpen.unwrap()).is_ok());
            vfs.zName = c"wayfinch-fault".as_ptr();
            vfs.xOpen = Some(open);
            vfs.pNext = std::ptr::null_mut();
            let vfs = Box::into_raw(Box::new(vfs));
            assert_eq!(ffi::sqlite3_vfs_register(vfs, 0), ffi::SQLITE_OK);
            assert_eq!(sqlite3mc_vfs_create((*vfs).zName, 1), ffi::SQLITE_OK);
        }
    });
}

// ---- Synthetic profile ----

/// The key is a file here so that it survives the child. Tests of the Windows
/// protected slot are in the bindings.
struct Slot(PathBuf);

impl KeySlot for Slot {
    fn load(&self) -> io::Result<Option<Key>> {
        match fs::read(&self.0) {
            Ok(raw) => Ok(Some(Key::new(raw.try_into().unwrap()))),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        fs::File::create_new(&self.0)?.write_all(key)
    }
}

fn index(dir: &Path) -> PathBuf {
    dir.join("recall.db")
}

fn start_with(dir: &Path, excluded: &str) -> Result<Recorder> {
    let rules = Consent::Reviewed(Rules::new("", excluded).unwrap());
    Recorder::start(&index(dir), &mut Slot(dir.join("key")), rules).map(Option::unwrap)
}

fn capture(recorder: &mut Recorder, n: i64, password_field: bool) -> Result<()> {
    let url = format!("https://garden.example/{n}");
    let text = format!("crocus{n} ").repeat(300);
    let page = Page {
        document: 1,
        url: &url,
        private: false,
        password_field,
        locked: false,
        idle_ms: 0,
    };
    let sample = Capture {
        document: 1,
        reported_url: &url,
        visit: n,
        from_visit: (n > 1).then_some(n - 1),
        tab: "tab",
        time_ms: NOW + n,
        foreground_ms: 5000,
        title: "Marigold",
        text: &text,
        scroll_y: 0,
    };
    recorder.capture(page, sample).map(drop)
}

fn url(n: i64) -> String {
    format!("https://garden.example/{n}")
}

fn seed(dir: &Path) {
    fs::write(dir.join("key"), KEY).unwrap();
    let mut recorder = start_with(dir, "").unwrap();
    for n in 1..=6 {
        capture(&mut recorder, n, false).unwrap();
    }
}

/// Everything saved, after checking that the file and its word index agree.
fn contents(dir: &Path) -> String {
    let key: [u8; 32] = fs::read(dir.join("key")).unwrap().try_into().unwrap();
    // Wayfinch itself must be able to search what is left.
    let mut store = Store::open_reader(&index(dir), &key).unwrap();
    store.search("crocus1", 20, NOW).unwrap();
    drop(store);
    let db = Connection::open_with_flags(index(dir), OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
    let hex: String = key.iter().map(|b| format!("{b:02x}")).collect();
    db.execute_batch(&format!(
        "PRAGMA cipher='sqlcipher'; PRAGMA key=\"x'{hex}'\";"
    ))
    .unwrap();
    let check: String = db
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(check, "ok");
    db.execute_batch("INSERT INTO page_text(page_text) VALUES('integrity-check')")
        .unwrap();
    db.query_row(
        "SELECT (SELECT coalesce(group_concat(id||url||title||visit_count||','||foreground_ms||','
                ||text_bytes||text_hash||captured_at),'') FROM (SELECT * FROM pages ORDER BY id))
            ||'|'||(SELECT coalesce(group_concat(id||','||page_id||','||coalesce(from_visit,0)
                ||','||trail_id),'') FROM (SELECT * FROM visits ORDER BY id))
            ||'|'||(SELECT coalesce(group_concat(rowid||length(body)),'')
                FROM (SELECT rowid,body FROM page_text ORDER BY rowid))
            ||'|'||(SELECT coalesce(group_concat(word||pages),'')
                FROM (SELECT * FROM words ORDER BY word))",
        [],
        |r| r.get(0),
    )
    .unwrap()
}

fn no_plaintext(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            no_plaintext(&path);
            continue;
        }
        let data = fs::read(&path).unwrap();
        for marker in MARKERS.iter().chain([&&b"SQLite format"[..]]) {
            assert!(
                !data.windows(marker.len()).any(|w| w == *marker),
                "readable text in {path:?}"
            );
        }
    }
}

fn copy(from: &Path) -> tempfile::TempDir {
    let to = tempfile::tempdir().unwrap();
    for name in ["key", "recall.db"] {
        fs::copy(from.join(name), to.path().join(name)).unwrap();
    }
    to
}

const CHANGES: [&str; 6] = ["capture", "password", "forget", "clear", "trim", "rules"];

/// One change to the seeded index. `ready` runs once it is open and `done` when
/// the change is reported complete, before the last handle closes.
fn change(name: &str, dir: &Path, ready: impl Fn(), done: impl Fn()) -> Result<()> {
    if matches!(name, "forget" | "clear") {
        let page = (name == "forget").then(|| url(2));
        ready();
        Store::forget(&index(dir), &Slot(dir.join("key")), page.as_deref())?;
        done();
        return Ok(());
    }
    let mut recorder = start_with(dir, "")?;
    ready();
    match name {
        "capture" => capture(&mut recorder, 7, false)?,
        "password" => capture(&mut recorder, 3, true)?,
        "trim" => recorder.set_text_budget(5000)?,
        "rules" => {
            recorder.replace_rules(Rules::new("", "garden.example/4").unwrap())?;
        }
        _ => unreachable!(),
    }
    done();
    Ok(())
}

// ---- Full disk ----

#[test]
fn a_full_disk_changes_nothing_and_the_same_step_works_once_space_returns() {
    install();
    let seeded = tempfile::tempdir().unwrap();
    seed(seeded.path());
    let before = contents(copy(seeded.path()).path());
    for name in CHANGES {
        let dir = copy(seeded.path());
        change(name, dir.path(), || arm(0), || ()).unwrap();
        let (total, after) = (OPS.get(), contents(dir.path()));
        assert!(before != after && total > 4, "{name}: {total}");
        let mut failures = 0;
        for at in 1..=total {
            let dir = copy(seeded.path());
            let acknowledged = Cell::new(false);
            let result = change(name, dir.path(), || arm(at), || acknowledged.set(true));
            arm(0);
            assert_eq!(result.is_ok(), acknowledged.get());
            failures += u64::from(result.is_err());
            let expected = if result.is_ok() { &after } else { &before };
            assert!(contents(dir.path()) == *expected, "{name} at write {at}");
            no_plaintext(dir.path());
            change(name, dir.path(), || (), || ()).unwrap();
            assert!(contents(dir.path()) == after, "{name} again after {at}");
        }
        assert!(failures > 0, "{name}");
    }
}

#[test]
fn an_open_recorder_continues_after_a_full_disk() {
    install();
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path());
    let mut recorder = start_with(dir.path(), "").unwrap();
    let bytes = recorder.text_bytes();
    arm(1);
    assert!(capture(&mut recorder, 7, false).is_err());
    assert!(recorder.set_text_budget(0).is_err());
    assert!(recorder.clear().is_err());
    assert_eq!(recorder.text_bytes(), bytes);
    // Search still works with no space left.
    assert_eq!(
        recorder.reader().search("crocus6", 9, NOW).unwrap().len(),
        1
    );
    arm(0);
    capture(&mut recorder, 7, false).unwrap();
    assert!(recorder.text_bytes() > bytes);
}

#[test]
fn a_full_disk_never_publishes_a_partial_index() {
    install();
    let total = {
        let dir = tempfile::tempdir().unwrap();
        arm(0);
        drop(start_with(dir.path(), "").unwrap());
        OPS.get()
    };
    let mut failures = 0;
    for at in 1..=total {
        let dir = tempfile::tempdir().unwrap();
        arm(at);
        let failed = start_with(dir.path(), "").is_err();
        arm(0);
        failures += u64::from(failed);
        let key = fs::read(dir.path().join("key")).unwrap();
        for entry in fs::read_dir(dir.path()).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            assert!(!name.starts_with(".tmp"), "{name} left at write {at}");
        }
        if index(dir.path()).exists() {
            contents(dir.path());
        }
        drop(start_with(dir.path(), "").unwrap());
        contents(dir.path());
        assert_eq!(fs::read(dir.path().join("key")).unwrap(), key);
    }
    assert!(failures > 4, "{failures}");
}

#[test]
fn a_failing_disk_is_not_reported_as_unreadable_data() {
    install();
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path());
    FAIL_READS.set(true);
    let read = Store::open_reader(&index(dir.path()), &KEY);
    let started = start_with(dir.path(), "");
    FAIL_READS.set(false);
    for error in [read.err().unwrap(), started.err().unwrap()] {
        assert!(
            matches!(error, wayfinch_core::recall::Error::Sql(_)),
            "{error:?}"
        );
    }
    contents(dir.path());
}

#[test]
fn deletions_reach_the_disk_before_they_are_reported() {
    install();
    let dir = tempfile::tempdir().unwrap();
    seed(dir.path());
    let mut recorder = start_with(dir.path(), "").unwrap();
    let mut flushed = |step: &str, work: &mut dyn FnMut(&mut Recorder)| {
        // Leave recent unflushed captures in the journal first.
        capture(&mut recorder, 7, false).unwrap();
        arm(0);
        work(&mut recorder);
        assert!(FLUSHES.get() > 0, "{step}");
    };
    flushed("password", &mut |r| capture(r, 1, true).unwrap());
    flushed("page", &mut |r| {
        assert_eq!(r.forget_page(&url(2)).unwrap(), 1)
    });
    flushed("rules", &mut |r| {
        r.replace_rules(Rules::new("", "garden.example/3").unwrap())
            .unwrap();
    });
    flushed("site", &mut |r| {
        assert!(r.forget_site("garden.example").unwrap() > 0)
    });
    flushed("clear", &mut |r| r.clear().unwrap());
}

// ---- Killed process ----

fn spawn(work: &str, dir: &Path, at: u64) -> (Child, BufReader<ChildStdout>) {
    let mut child = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "child_process",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("WAYFINCH_RECOVERY_WORK", work)
        .env("WAYFINCH_RECOVERY_DIR", dir)
        .env("WAYFINCH_RECOVERY_AT", at.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let out = BufReader::new(child.stdout.take().unwrap());
    (child, out)
}

/// Does nothing unless another test started this binary for it.
#[test]
fn child_process() {
    let Ok(work) = env::var("WAYFINCH_RECOVERY_WORK") else {
        return;
    };
    let dir = PathBuf::from(env::var_os("WAYFINCH_RECOVERY_DIR").unwrap());
    let at = env::var("WAYFINCH_RECOVERY_AT").unwrap().parse().unwrap();
    // Leave no process behind if the parent test ends without killing this one.
    std::thread::spawn(|| {
        let _ = io::copy(&mut io::stdin(), &mut io::sink());
        std::process::exit(1);
    });
    install();
    FREEZE.store(true, Relaxed);
    match work.as_str() {
        "record" => {
            let mut recorder = start_with(&dir, "").unwrap();
            for n in 1..=i64::MAX {
                capture(&mut recorder, n, false).unwrap();
                say(&format!("saved {n}"));
            }
        }
        "create" => {
            arm(at);
            drop(start_with(&dir, "").unwrap());
        }
        name => change(name, &dir, || arm(at), || say("acknowledged")).unwrap(),
    }
    // End on a line of its own and never exit normally.
    say("finished");
    loop {
        std::thread::park();
    }
}

/// Kill the child at its chosen write. Returns whether it had reported success
/// and whether it ran out of writes first.
fn kill_at(work: &str, dir: &Path, at: u64) -> (bool, bool) {
    let (mut child, out) = spawn(work, dir, at);
    let (mut acknowledged, mut end) = (false, None);
    for line in out.lines() {
        match line.unwrap().as_str() {
            "acknowledged" => acknowledged = true,
            "frozen" => end = Some(false),
            "finished" => end = Some(true),
            _ => continue,
        }
        if end.is_some() {
            break;
        }
    }
    child.kill().unwrap();
    child.wait().unwrap();
    (acknowledged, end.expect("the child stopped early"))
}

/// Kill a few children at a time, spread over all writes with both ends.
fn sweep(total: u64, points: u64, check: impl Fn(u64) + Sync) {
    let next = AtomicU64::new(0);
    let points = points.min(total);
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Relaxed);
                    if i >= points {
                        break;
                    }
                    check(1 + i * (total - 1) / (points - 1).max(1));
                }
            });
        }
    });
}

fn killed_during(name: &str) {
    install();
    let seeded = tempfile::tempdir().unwrap();
    seed(seeded.path());
    let before = contents(copy(seeded.path()).path());
    let dir = copy(seeded.path());
    change(name, dir.path(), || arm(0), || ()).unwrap();
    let (total, after) = (OPS.get(), contents(dir.path()));
    sweep(total, 24, |at| {
        let dir = copy(seeded.path());
        let (acknowledged, finished) = kill_at(name, dir.path(), at);
        assert!(!finished, "{name} had fewer than {at} writes");
        no_plaintext(dir.path());
        let left = contents(dir.path());
        assert!(
            left == after || (left == before && !acknowledged),
            "{name} {at}"
        );
        assert_eq!(fs::read(dir.path().join("key")).unwrap(), KEY);
        // The next session opens normally and can repeat the change.
        change(name, dir.path(), || (), || ()).unwrap();
        assert!(contents(dir.path()) == after, "{name} again after {at}");
    });
}

#[test]
fn killed_while_capturing() {
    killed_during("capture");
}
#[test]
fn killed_while_a_password_field_removes_a_page() {
    killed_during("password");
}
#[test]
fn killed_while_forgetting() {
    killed_during("forget");
}
#[test]
fn killed_while_clearing() {
    killed_during("clear");
}
#[test]
fn killed_while_trimming() {
    killed_during("trim");
}
#[test]
fn killed_while_applying_rules() {
    killed_during("rules");
}

#[test]
fn killed_while_creating_the_index() {
    install();
    let first = tempfile::tempdir().unwrap();
    arm(0);
    drop(start_with(first.path(), "").unwrap());
    sweep(OPS.get(), 24, |at| {
        let dir = tempfile::tempdir().unwrap();
        assert!(!kill_at("create", dir.path(), at).1);
        no_plaintext(dir.path());
        let key = fs::read(dir.path().join("key")).unwrap();
        if index(dir.path()).exists() {
            contents(dir.path());
        }
        let mut recorder = start_with(dir.path(), "").unwrap();
        capture(&mut recorder, 1, false).unwrap();
        drop(recorder);
        contents(dir.path());
        assert_eq!(fs::read(dir.path().join("key")).unwrap(), key);
    });
}

/// No chosen point here. The parent kills a child that is recording freely.
#[test]
fn every_reported_capture_survives_a_sudden_kill() {
    install();
    for round in 1..=6 {
        let dir = tempfile::tempdir().unwrap();
        let (mut child, out) = spawn("record", dir.path(), 0);
        let mut saved = 0;
        for line in out.lines() {
            // A line can arrive cut short once the child is gone.
            let Some(n) = line
                .unwrap()
                .strip_prefix("saved ")
                .and_then(|n| n.parse().ok())
            else {
                continue;
            };
            saved = n;
            if saved == round * 7 {
                child.kill().unwrap();
            }
        }
        child.wait().unwrap();
        assert!(saved >= round * 7);
        no_plaintext(dir.path());
        contents(dir.path());
        let store = Store::open_reader(&index(dir.path()), &key_of(dir.path())).unwrap();
        for n in 1..=saved {
            assert!(
                store.body(&url(n)).unwrap().is_some(),
                "lost {n} of {saved}"
            );
        }
    }
}

fn key_of(dir: &Path) -> [u8; 32] {
    fs::read(dir.join("key")).unwrap().try_into().unwrap()
}
