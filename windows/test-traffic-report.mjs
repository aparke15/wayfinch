// SPDX-License-Identifier: MPL-2.0
// Reduce a NetLog and the updater's own log lines to facts that can be shared.
// Keep service hosts, fixed path words, counts, sizes and outcomes. Drop query
// values, bodies, identifiers, addresses and the names of visited sites.
import assert from 'node:assert/strict';
import {isIP} from 'node:net';

// Component ID, public name and the folder used inside the user data
// directory. Brave components use their ID as the folder name.
const components = {
  afalakplffnnnlkncjhbmahjfjhmlkal: ['Brave Local Data Updater'],
  cemdlagocoimleflkfkjoihojfainiho: ['Query Filter'],
  efniojlnjndmcbiieegkicadnoecjjef: ['PKI Metadata', 'PKIMetadata'],
  gcihkgpdnahakeljfpglfbajnkhnbpdo: ['Brave Malicious Extension List'],
  ggkkehgbnfjpeggfpleeakpidbkibbmn: ['Crowd Deny', 'Crowd Deny'],
  giekcmmlnklenlaomppkphknjmnnpneh: ['Certificate Error Assistant', 'SSLErrorAssistant'],
  gkboaolpopklhgplhaaiboijnklogmbc: ['Brave Ad Block List Catalog'],
  hfnkpimlhhgieaddgfemjhofmfblmnib: ['CRLSet', 'CertificateRevocation'],
  jamhcnnkihinmdlkakkaopbjbbcngflc: ['Hyphenation', 'hyphen-data'],
  jflookgnkcckhobaglndicnbbgbonegd: ['Safety Tips', 'SafetyTips'],
  khaoiebndkojlmppeemjhbpbandiljpe: ['File Type Policies', 'FileTypePolicies'],
  laoigpblnllgcgjnjnllmfolckpjlhki: ['MEI Preload', 'MEIPreload'],
  mfddibmblmbccpadfndgakiopmmhebop: ['Brave Ad Block Resources Library'],
  nlpaeekllejnmhoonlpcefpfnpbajbpe: ['Brave User Agent Exceptions'],
  obedbbhbpmojnkanicioggnmelmoomoc: ['OnDeviceHeadSuggest', 'OnDeviceHeadSuggestModel'],
  ojhpjlocmbogdgmfpkhlaaeamibhnphh: ['Zxcvbn Data Dictionaries', 'ZxcvbnData'],
};
export const folderOf = id => components[id]?.[1] ?? id;
export const idOf = folder => Object.keys(components).find(id => folderOf(id) === folder) ?? folder;
const nameOf = id => components[id]?.[0] ?? 'Unlisted component';

// Chromium labels each request with a hash of its purpose. Names come from
// tools/traffic_annotation/summary/annotations.xml. Unknown labels stay
// numeric in the report, so a new service cannot be mistaken for a known one.
const pageLabels = ['navigation_url_loader', 'blink_resource_loader', 'favicon_loader'];
const labels = [
  ...pageLabels, 'update_client', 'safe_browsing_v4_update', 'safe_browsing_v4_get_hash',
  'chrome_variations_service', 'intranet_redirect_detector', 'network_time_component',
  'omnibox_suggest', 'dns_over_https', 'p3a',
];
export function labelHash(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 138003713;
  return hash;
}
export function labelNames(extra = []) {
  return new Map([...labels, ...extra].map(name => [labelHash(name), name]));
}

// IDs from docs/services.md. A destination without one is reported as unlisted.
// Google's two update hosts serve extension updates and store installs alike.
const services = {
  'go-updater.brave.com': 'S1', 'componentupdater.brave.com': 'S1', 'crxdownload.brave.com': 'S1',
  'brave-core-ext.s3.brave.com': 'S1', 'redirector.brave.com': 'S1', 'safebrowsing.brave.com': 'S2',
  'sb-ssl.brave.com': 'S3', 'detectportal.brave-http-only.com': 'S4', 'update.googleapis.com': 'S6',
  'clients2.google.com': 'S6 or S7', 'translate.brave.com': 'S10', 'sync-v2.brave.com': 'S11',
  'location.brave.com': 'S14', 'dict.brave.com': 'S17', 'brave-api.archive.org': 'S18',
  'webcompat.brave.com': 'S19', 'cable.ua5v.com': 'S21', 'cable.auth.com': 'S21', 'devtools.brave.com': 'S23',
  'account.brave.com': 'S24', 'payment.rewards.brave.com': 'S24', 'collector.bsg.brave.com': 'S26',
  'usage-ping.brave.com': 'S27', 'variations.brave.com': 'S28', 'cr.brave.com': 'S29',
  'updates.bravesoftware.com': 'S30', 'mtalk.google.com': 'S31', 'm.google.com': 'S34',
};
function serviceOf(request) {
  if (request.label === 'dns_over_https') return 'S5';
  if (request.label === 'omnibox_suggest') return 'S16';
  if (request.search) return 'S15';
  return services[request.url.hostname] ?? 'unlisted';
}

const invert = object => new Map(Object.entries(object).map(([key, value]) => [value, key]));

export function cleanHost(host) {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (/^127\.|^::1$|^localhost$/.test(bare)) return '{loopback}';
  if (isIP(bare)) return '{address}';
  if (bare === 'wpad') return bare;
  if (!bare.includes('.')) return '{local name}';
  // Edge names can reveal the network provider or region.
  if (bare.endsWith('.gvt1.com')) return '{edge}.gvt1.com';
  return bare;
}

export function cleanPath(pathname) {
  return pathname.split('/').map(part => {
    if (/^[a-p]{32}$/.test(part)) return '{component}';
    if (!part || /^[a-z_.:-]{1,40}\d?$/i.test(part)) return part;
    return '{value}' + (/\.[a-z]{2,5}\d?$/i.exec(part)?.[0] ?? '');
  }).join('/');
}

const sentEvents = new Set(['HTTP_TRANSACTION_SEND_REQUEST_HEADERS',
  'HTTP_TRANSACTION_HTTP2_SEND_REQUEST_HEADERS', 'HTTP_TRANSACTION_QUIC_SEND_REQUEST_HEADERS']);

// One entry per hop, since a redirect sends a second request elsewhere.
export function readRequests(log, names) {
  const {constants, events} = log;
  const types = invert(constants.logEventTypes);
  const errors = invert(constants.netError);
  assert.equal(typeof constants.logEventTypes.URL_REQUEST_START_JOB, 'number');
  const origin = Number(constants.timeTickOffset);
  const open = new Map();
  const requests = [];
  for (const {type, phase, params, source, time} of events) {
    const name = types.get(type);
    if (name === 'REQUEST_ALIVE' && phase === constants.logEventPhase.PHASE_BEGIN) {
      open.set(source.id, {hash: params?.traffic_annotation, hop: null});
    }
    const state = open.get(source.id);
    if (!state) continue;
    if (name === 'URL_REQUEST_START_JOB' && params?.url) {
      state.hop = null;
      if (!/^(https?|wss?):/i.test(params.url)) continue;
      state.hop = {
        url: new URL(params.url), method: params.method, at: origin + Number(time),
        label: names.get(state.hash) ?? 'label ' + state.hash,
        page: pageLabels.includes(names.get(state.hash)) || /^https?:/.test(params.initiator ?? ''),
        sent: false, status: 0, error: '', bytes: 0,
      };
      requests.push(state.hop);
      continue;
    }
    const hop = state.hop;
    if (!hop) continue;
    if (sentEvents.has(name)) hop.sent = true;
    if (name === 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS') {
      hop.status = Number(/^\S+ (\d{3})/.exec(params?.headers?.[0] ?? '')?.[1] ?? 0);
    }
    if (name === 'URL_REQUEST_JOB_FILTERED_BYTES_READ') hop.bytes += params?.byte_count ?? 0;
    // An aborted request can still log a later, less specific code.
    if (params?.net_error && !hop.error) hop.error = errors.get(params.net_error) ?? 'ERR_UNKNOWN';
  }
  return requests;
}

export function outcome(request) {
  if (request.status) {
    return 'HTTP ' + request.status + (request.error ? ', then ' + request.error : '');
  }
  if (request.error) return request.error + (request.sent ? ' after sending' : ', not sent');
  return request.sent ? 'no reply before the capture ended' : 'not sent before the capture ended';
}

const phaseAt = (phases, at) => phases.findLast(phase => phase.at <= at) ?? phases[0];

function groupRequests(requests, phases) {
  const rows = new Map();
  for (const request of requests) {
    if (request.page && !request.search) continue;
    const phase = phaseAt(phases, request.at);
    const row = {
      phase: phase.name, service: serviceOf(request), host: cleanHost(request.url.hostname), path: cleanPath(request.url.pathname),
      method: request.method, label: request.label, outcome: outcome(request),
      parameters: [...new Set(request.url.searchParams.keys())].filter(key => /^[$a-z_]{1,20}$/i.test(key)).sort(),
    };
    const key = JSON.stringify(row);
    const entry = rows.get(key) ?? {...row, count: 0, bytes: 0, seconds: []};
    ++entry.count;
    entry.bytes += request.bytes;
    entry.seconds.push(Math.max(0, Math.round((request.at - phase.at) / 1000)));
    rows.set(key, entry);
  }
  return [...rows.values()];
}

// Name lookups and raw UDP never appear as URL requests.
export function readOther(log, ownHosts) {
  const types = invert(log.constants.logEventTypes);
  const errors = invert(log.constants.netError);
  const lookups = new Map();
  const jobs = new Map();
  const udp = {};
  const targets = new Map();
  for (const {type, params, source} of log.events) {
    const name = types.get(type);
    if (name === 'HOST_RESOLVER_MANAGER_JOB') {
      if (params?.host) {
        const host = params.host.replace(/^[a-z]+:\/\//, '').replace(/:\d+$/, '');
        const shown = cleanHost(host);
        const key = shown === 'wpad' || shown.startsWith('{') || ownHosts.has(shown) ? shown : '{page host}';
        const row = lookups.get(key) ?? {host: key, count: 0, failed: 0};
        ++row.count;
        lookups.set(key, row);
        jobs.set(source.id, row);
      } else if (params?.net_error && errors.get(params.net_error) !== 'ERR_ABORTED') {
        const row = jobs.get(source.id);
        if (row) ++row.failed;
      }
    }
    if (name === 'UDP_CONNECT' && params?.address) targets.set(source.id, params.address);
    if (name === 'UDP_BYTES_SENT') {
      const address = params.address ?? targets.get(source.id) ?? '';
      const port = /:(\d+)$/.exec(address)?.[1] ?? 'unknown';
      const group = /^(22[4-9]|23\d)\.|^\[ff/i.test(address) ? 'multicast port ' + port : 'port ' + port;
      udp[group] = (udp[group] ?? 0) + 1;
    }
  }
  return {lookups: [...lookups.values()], udp};
}

// Keep the update protocol's decisions and discard its text. A response may
// start with a protective prefix and continue on the next line.
export class UpdaterLog {
  checks = [];
  loads = [];
  #waiting = false;
  add(line, at = Date.now()) {
    const sending = line.indexOf('Sending Omaha request: ');
    if (sending >= 0) {
      const ids = [...line.matchAll(/"appid"\s*:\s*"([a-p]{32})"/g)].map(match => match[1]);
      this.checks.push({at, ids, error: 0, done: false, offers: []});
      return;
    }
    const error = /Omaha send error: (-?\d+)/.exec(line);
    // Checks overlap at startup and an error names no component, so give it to
    // the oldest check without an answer. Overlapping refusals look the same.
    const oldest = error && this.checks.find(check => !check.done);
    if (oldest) Object.assign(oldest, {done: true, error: Number(error[1])});
    const received = line.includes('Omaha response received:');
    if (received) this.#waiting = true;
    if (this.#waiting && line.includes('{"response"')) {
      this.#waiting = false;
      this.#response(line.slice(line.indexOf('{"response"')));
    } else if (!received && /^\[\d+:\d+:/.test(line)) {
      this.#waiting = false;
    }
    const ready = /component_installer\.cc:\d+\] Component ready, version (\d+(?:\.\d+)*) in (.+)$/.exec(line);
    if (ready) this.loads.push({at, version: ready[1], id: idOf(ready[2].trim().split(/[\\/]/).at(-2))});
  }
  #response(text) {
    const apps = JSON.parse(text).response.apps ?? [];
    const answered = new Set();
    for (const app of apps) {
      const check = this.checks.find(check => !check.done && check.ids.includes(app.appid));
      if (!check) continue;
      answered.add(check);
      const update = app.updatecheck ?? {};
      const downloads = (update.pipelines ?? []).flatMap(pipeline => pipeline.operations ?? [])
          .filter(operation => operation.type === 'download');
      check.offers.push({
        id: app.appid, status: update.status ?? app.status, version: update.nextversion,
        urls: downloads.flatMap(operation => (operation.urls ?? []).map(entry => entry.url)),
      });
    }
    for (const check of answered) check.done = true;
  }
}

// Report each step separately. A check, an offer, a complete download, a
// version on disk and a version loaded by this process are different facts.
export function componentSteps(updater, requests, onDisk) {
  const ids = new Set([...updater.checks.flatMap(check => check.ids),
    ...updater.loads.map(load => load.id), ...Object.keys(onDisk)]);
  return [...ids].sort((a, b) => nameOf(a).localeCompare(nameOf(b))).map(id => {
    const checks = updater.checks.filter(check => check.ids.includes(id));
    const offers = checks.flatMap(check => check.offers.filter(offer => offer.id === id));
    const urls = new Set(offers.flatMap(offer => offer.urls ?? []));
    const fetched = requests.filter(request => urls.has(request.url.href));
    const loaded = [...new Set(updater.loads.filter(load => load.id === id).map(load => load.version))];
    return {
      id, name: nameOf(id), checks: checks.length,
      failedChecks: checks.filter(check => check.error).length,
      offered: [...new Set(offers.filter(offer => offer.version).map(offer => offer.version))],
      noUpdate: offers.filter(offer => offer.status === 'noupdate').length,
      downloads: fetched.map(outcome), installed: onDisk[id] ?? [], loaded,
    };
  });
}

export function reduce({log, updater, phases, onDisk, names, ...rest}) {
  const requests = readRequests(log, names);
  // The search phase submits fixed words. Its first page load names the chosen
  // provider and the address parameters, which can include partner codes.
  const search = requests.find(request => request.label === 'navigation_url_loader' &&
      phaseAt(phases, request.at).name === 'search');
  if (search) search.search = true;
  const pages = requests.filter(request => request.page);
  const own = new Set(requests.filter(request => !request.page).map(request => cleanHost(request.url.hostname)));
  return {
    ...rest,
    phases: phases.map(phase => phase.name),
    requests: groupRequests(requests, phases),
    pages: {
      requests: pages.length, sites: new Set(pages.map(request => request.url.hostname)).size,
      answered: pages.filter(request => request.status).length,
      blocked: pages.filter(request => request.error === 'ERR_BLOCKED_BY_CLIENT').length,
    },
    ...readOther(log, own),
    components: componentSteps(updater, requests, onDisk),
  };
}

// Final guard for text about to leave the temporary folder. Error messages
// name the kind of leak and never repeat it.
export function assertClean(text, privateValues, logText = '') {
  const lower = text.toLowerCase();
  for (const [kind, value] of Object.entries(privateValues)) {
    if (value) assert.ok(!lower.includes(value.toLowerCase()), 'The report contains the ' + kind);
  }
  const addresses = new Set([...logText.matchAll(/"address"\s*:\s*"(\[[^\]"]+\]|[\d.]+):\d+"/g)]
      .map(match => match[1].replace(/^\[|\]$/g, '')));
  for (const address of addresses) {
    if (address.length > 4) assert.ok(!text.includes(address), 'The report contains a network address');
  }
}

const list = values => values.length ? values.join(', ') : 'none';
const count = object => Object.entries(object).map(([key, value]) => key + ' × ' + value).join(', ') || 'none';

export function toMarkdown(captures) {
  const out = [];
  for (const capture of captures) {
    out.push('## ' + capture.session + ' · ' + capture.launch, '',
        'Mode: ' + capture.mode + '. Duration: ' + capture.seconds + ' s. Phases: ' + capture.phases.join(', ') + '.', '',
        '| Trigger | Service | Destination | Purpose label | Result | Count | Seconds after trigger | Body bytes |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of capture.requests) {
      const query = row.parameters.length ? '?' + row.parameters.join('&') : '';
      out.push('| ' + [row.phase, row.service, row.method + ' `' + row.host + row.path + query + '`', '`' + row.label + '`',
        row.outcome, row.count, row.seconds.join(', '), row.bytes].join(' | ') + ' |');
    }
    const {pages} = capture;
    out.push('', 'Page content: ' + pages.requests + ' requests to ' + pages.sites + ' hosts, ' +
        pages.answered + ' answered, ' + pages.blocked + ' blocked in the browser.',
    'Name lookups: ' + list(capture.lookups.map(row => row.host + ' × ' + row.count +
        (row.failed ? ' (' + row.failed + ' failed)' : ''))) + '.',
    'UDP packets sent: ' + count(capture.udp) + '.',
    'Remote TCP connections seen by Windows, by process: ' + count(capture.sockets) + '.',
    'Registered components: ' + (capture.registered ?? 'not read') + '.',
    'Dangerous-site lists on disk: ' + capture.lists.files + ' files, ' + capture.lists.bytes + ' bytes.');
    if (capture.lists.status) {
      out.push('Dangerous-site list status codes: ' + count(capture.lists.status) + '. Next check in ' +
          (capture.lists.nextCheckMinutes ?? 'unknown') + ' minutes.');
    }
    if (capture.proxyHosts) out.push('Hosts reached through the test proxy: ' + capture.proxyHosts + '.');
    out.push('', '| Component | Checks | Failed | Offered | Downloads | On disk | Loaded |',
        '| --- | --- | --- | --- | --- | --- | --- |');
    for (const c of capture.components) {
      out.push('| ' + [c.name, c.checks, c.failedChecks, list(c.offered), list(c.downloads),
        list(c.installed), list(c.loaded)].join(' | ') + ' |');
    }
    out.push('');
  }
  return out.join('\n');
}
