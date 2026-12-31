# Recall search on 50,000 pages

The [project target](roadmap.md) is under 200 ms for every search, including the first. **Repeat searches meet it. Some first searches do not.** With a cold file, one to two words, a rare word or a date filter usually finish in time. Four words including common ones, letters from the middle of a word and misspellings take about 0.3 to 0.6 seconds.

## Results

Measured on 31 December 2026 with a 50,000-page index: 247 MiB of text in a 708 MiB encrypted file. Each percentile is an observed value from the second of two runs. The whole PC was 6 to 16% busy at the median, including the benchmark.

| All searches | Runs | p50 | p95 | p99 | Max | Over 200 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold, before | 400 | 317 ms | 846 ms | 1118 ms | 1544 ms | 207 |
| **Cold, now** | 400 | 99 ms | 449 ms | 550 ms | 578 ms | 97 |
| Repeat with a new connection, before | 800 | 36 ms | 108 ms | 134 ms | 231 ms | 1 |
| **Repeat with a new connection, now** | 800 | 17 ms | 83 ms | 97 ms | 110 ms | 0 |
| Repeat on an open connection, before | 800 | 8 ms | 59 ms | 70 ms | 116 ms | 0 |
| **Repeat on an open connection, now** | 800 | 7 ms | 45 ms | 53 ms | 54 ms | 0 |

The mix is 20 kinds of search with equal weight, chosen to include hard cases. It does not estimate how often people make each kind. The table below covers cold searches, 20 per kind.

| Cold search | Before p50 | Now p50 | Now p95 | Over 200 ms now |
| --- | ---: | ---: | ---: | ---: |
| Very common word | 67 ms | 71 ms | 132 ms | 0 |
| Frequent word | 97 ms | 95 ms | 101 ms | 0 |
| Occasional word | 93 ms | 91 ms | 103 ms | 0 |
| Rare word | 37 ms | 37 ms | 43 ms | 0 |
| Three-letter prefix | 65 ms | 81 ms | 138 ms | 0 |
| Five-letter prefix | 96 ms | 94 ms | 114 ms | 0 |
| Two words | 152 ms | 151 ms | 201 ms | 2 |
| Four words, two very common | 333 ms | **324 ms** | 349 ms | 20 |
| Middle of a word | 430 ms | **433 ms** | 474 ms | 20 |
| No match | 394 ms | **406 ms** | 422 ms | 20 |
| Three words, one misspelled | 568 ms | **452 ms** | 573 ms | 20 |
| Large site and a common word | 451 ms | 137 ms | 235 ms | 5 |
| Small site and a common word | 925 ms | 106 ms | 504 ms | 5 |
| Site and a topic word | 74 ms | 92 ms | 99 ms | 0 |
| Old dates and a common word | 704 ms | 126 ms | 193 ms | 0 |
| Recent dates and a common word | 142 ms | 73 ms | 152 ms | 0 |
| Dates and a frequent word | 527 ms | 86 ms | 94 ms | 0 |
| Site, dates and a common word | 743 ms | 112 ms | 261 ms | 5 |
| Site only | 462 ms | 23 ms | 64 ms | 0 |
| Dates only | 5 ms | 5 ms | 5 ms | 0 |

The first run agreed on which kinds miss. It was slower, at 114 ms p50 and 576 ms p95 for cold searches now, with 108 over 200 ms. The old code’s first cold run had stalls of up to 18 seconds while other work used the disk, so its p95 and maximum are unreliable and are not shown above.

## Method

- **Versions.** *Before* is the search code at `7e9d09d`. *Now* is `ace66e1`. After merging the Recall storage changes (`6955634`), a shorter check gave 118 ms p50 and 573 ms p95 cold, with 46 of 160 searches over 200 ms. Repeats with a new connection gave 17 ms and 82 ms, with none over.
- **PC.** Intel Core i7-7700K (4 cores, 8 threads, 4.2 GHz), 32 GB of DDR4-2133, Windows 10 Pro 22H2. The index was on a 240 GB SATA SSD (SanDisk SSDA240G), with 24 GB free. The benchmark read it at about 270 MiB/s without the cache.
- **Pages.** A fixed seed produces every page, so the corpus is not in the repository. Pages use common English and 400,000 invented words with a natural frequency curve, 3,000 `.example` sites, 400 topics and two years of dates. Page length varies around a median of 3.3 KB. One visit in eight returns to an earlier page.
- **Index.** Recording 50,000 pages one at a time would take over an hour here. The benchmark loads the first 49,000 in large transactions and passes the newest 1,000 through the real recorder. At 2,000 pages, an index loaded this way was 35 MiB, against 34 MiB for one made entirely by the recorder.
- **Cold.** Before each search the benchmark drops the index from the Windows file cache by opening it unbuffered, then opens a new connection. Uncached reads were over 15 times slower, which confirms that this works. The SSD’s own cache, the loaded program and the rest of Windows stay warm. A first search after a restart could be slower.
- **Repeat.** Each query has run at least once, so its file pages are cached. The Windows host opens the index again for every search, so *new connection* is what it does today. *Open connection* shows what keeping the reader open would save.
- **Not included.** Unwrapping the key with DPAPI, reading the module setting, JSON, messages between processes and drawing results.
- **Load.** Other builds share this PC. The benchmark prints CPU load for every round and each search’s own CPU time. Early runs above 70% load were discarded. CPU load does not reveal disk contention, so compare two runs.

Run it on Windows. The first run builds the index in about five minutes and needs 2 GB free. Off Windows, choose `--mode repeat` or `--mode reopened`.

```powershell
cargo bench --locked -p wayfinch-core --features recall --bench recall_search -- $env:TEMP\recall-bench
```

Add `--mode cold`, `--rounds 5` or `--only site` to narrow a run. Delete the folder afterwards.

## What changed

- **Filters read small indexes.** They used to load the full page record for every text match. Now the site and date indexes give the allowed pages first. The file format is unchanged.
- **Pages you return to can rank.** A search scores the 500 matches added most recently. An old page opened again today was left out for any word on more than 500 pages. The 100 most recently seen pages now always compete too. This costs a few milliseconds for very common words and short prefixes.
- **One pass for partial words.** A search without results looks for the letters inside other words. It used to read the word list once per word typed. This helps searches of several words. A single unmatched word takes about 10 ms more CPU time.
- **Snippets use one method** with or without filters.

[Tests](../core/tests/recall_search.rs) cover title, recency and reading-time order, returning pages, snippet text and markers, and every filter combination against a direct check of each page.

## Why some first searches miss

Search spends roughly 65 to 140 ms of CPU time on these. The rest is waiting for thousands of separate 4 KB reads.

- **Middle of a word, misspellings and no match.** No index can find letters inside a word, so search reads the whole word list. Its pages are scattered through the file.
- **Several very common words.** The full-text index stores every position of every word. Search reads long lists for words such as *the*.

| Option | Effect | Cost |
| --- | --- | --- |
| Warm the index when the Recall page opens | Moves the wait ahead of the first search. A search for an unlikely word reads the word list. | Small host change. Reads the whole word list even if nobody searches. |
| Add a three-letter index of the word list | Removes the full read for partial words | New file format and a migration |
| Use larger database pages | Fewer reads for both cases | New file format and a full rewrite |
| Accept a slower first search | None | Restate the target as repeat searches |

I recommend warming first, because it needs no migration. It has not been measured.

## Time on the page

**The `long:` filter is now off unless a host enables it.** The Windows host cannot support it. It reports a page once, usually after 5 to 15 seconds, and never adds the time that follows. The filter needs 60 seconds, so it hid nearly every page that should have matched. In Windows, `long:` is now an ordinary search word. A host that reports whole visits can call `Store::enable_long_filter`.

The core already accepts a growing total for one visit. Making the Windows time accurate needs these changes, none of which are built or tested:

1. In `capture.cc`, keep the visit and its accumulated time when a tab loses focus. `Reset` discards both today. Pause for idle time, a locked screen or sleep.
2. Return the visit number from the capture call, and add an export that updates only that visit’s duration. Today every report becomes a new visit.
3. Send an update when the page is left, and about once a minute while it is active. Drop it if recording stops or a password field appears.
4. Test tab switches, sleep, same-page navigation and closing the browser, then enable the filter.

Reading time also raises a result by up to 40%. With Windows times the effect is at most a few percent for a single visit. The recording review says Recall saves “time on the page”, which overstates what is stored until this is done.
