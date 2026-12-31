// SPDX-License-Identifier: MPL-2.0
// Offline tests of the traffic reducer. Run with node --test. Every value is
// synthetic, and the .invalid and .example names can never be real services.
import assert from 'node:assert/strict';
import test from 'node:test';
import {assertClean, cleanHost, cleanPath, componentSteps, labelHash, labelNames, outcome, readOther, readRequests,
  reduce, toMarkdown, UpdaterLog} from './test-traffic-report.mjs';

const eventTypes = ['REQUEST_ALIVE', 'URL_REQUEST_START_JOB', 'HTTP_TRANSACTION_SEND_REQUEST_HEADERS',
  'HTTP_TRANSACTION_READ_RESPONSE_HEADERS', 'URL_REQUEST_JOB_FILTERED_BYTES_READ', 'HOST_RESOLVER_MANAGER_JOB',
  'UDP_CONNECT', 'UDP_BYTES_SENT'];
const constants = {
  logEventTypes: Object.fromEntries(eventTypes.map((name, index) => [name, index + 10])),
  netError: {ERR_ABORTED: -3, ERR_BLOCKED_BY_CLIENT: -20, ERR_PROXY_CONNECTION_FAILED: -130, ERR_NAME_NOT_RESOLVED: -105},
  logEventPhase: {PHASE_NONE: 0, PHASE_BEGIN: 1, PHASE_END: 2}, timeTickOffset: 1000,
};
const event = (id, name, params, time = 0, phase = 0) =>
    ({type: constants.logEventTypes[name], source: {id}, params, time: String(time), phase});
const start = (id, label, url, time = 0, extra = {}) => [
  event(id, 'REQUEST_ALIVE', {traffic_annotation: labelHash(label)}, time, 1),
  event(id, 'URL_REQUEST_START_JOB', {url, method: 'GET', ...extra}, time, 1),
];
const sent = id => event(id, 'HTTP_TRANSACTION_SEND_REQUEST_HEADERS', {});
const replied = (id, status) => event(id, 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS', {headers: ['HTTP/1.1 ' + status]});
const read = events => readRequests({constants, events}, labelNames());

test('label hashes match the value the engine logs', () => {
  assert.equal(labelHash('update_client'), 54845618);
});

test('each request keeps its own outcome', () => {
  const requests = read([
    ...start(1, 'update_client', 'https://a.invalid/x'), sent(1), replied(1, 403),
    ...start(2, 'update_client', 'https://a.invalid/x'),
    event(2, 'URL_REQUEST_START_JOB', {net_error: -130}, 1, 2),
    ...start(3, 'update_client', 'https://a.invalid/x'), sent(3),
    ...start(4, 'update_client', 'https://a.invalid/x'), sent(4), event(4, 'REQUEST_ALIVE', {net_error: -3}, 1, 2),
    ...start(5, 'update_client', 'https://a.invalid/x'),
  ]);
  assert.deepEqual(requests.map(outcome), ['HTTP 403', 'ERR_PROXY_CONNECTION_FAILED, not sent',
    'no reply before the capture ended', 'ERR_ABORTED after sending', 'not sent before the capture ended']);
});

test('a redirect counts as two requests and internal pages as none', () => {
  const requests = read([
    ...start(1, 'update_client', 'https://a.invalid/x'), sent(1), replied(1, 302),
    event(1, 'URL_REQUEST_START_JOB', {url: 'https://b.invalid/y', method: 'GET'}, 5, 1), sent(1), replied(1, 200),
    event(1, 'URL_REQUEST_JOB_FILTERED_BYTES_READ', {byte_count: 7}),
    ...start(2, 'update_client', 'chrome://newtab/'),
  ]);
  assert.deepEqual(requests.map(r => [r.url.hostname, r.status, r.bytes]), [['a.invalid', 302, 0], ['b.invalid', 200, 7]]);
});

test('hosts and paths lose identifying parts', () => {
  assert.deepEqual(['192.0.2.7', '[2001:db8::1]', '127.0.0.1', 'my-printer', 'r3---sn-abc.gvt1.com', 'WPAD', 'a.invalid']
      .map(cleanHost), ['{address}', '{address}', '{loopback}', '{local name}', '{edge}.gvt1.com', 'wpad', 'a.invalid']);
  assert.equal(cleanPath('/v4/threatListUpdates:fetch'), '/v4/threatListUpdates:fetch');
  assert.equal(cleanPath('/release/khaoiebndkojlmppeemjhbpbandiljpe/extension_1_0_72.crx'), '/release/{component}/{value}.crx');
  assert.equal(cleanPath('/u/8f14e45fceea167a5a36'), '/u/{value}');
});

test('the report omits visited sites, query values and unknown lookups', () => {
  const log = {constants, events: [
    ...start(1, 'navigation_url_loader', 'https://visited.example/private/page?q=secret'), sent(1), replied(1, 200),
    ...start(2, 'update_client', 'https://third.example/ad.js', 0, {initiator: 'https://visited.example'}),
    event(2, 'REQUEST_ALIVE', {net_error: -20}, 1, 2),
    ...start(3, 'safe_browsing_v4_update', 'https://lists.invalid/v4/x?key=secret&$req=secret', 9000), sent(3), replied(3, 200),
    event(4, 'HOST_RESOLVER_MANAGER_JOB', {host: 'https://visited.example:443'}, 0, 1),
    event(5, 'HOST_RESOLVER_MANAGER_JOB', {host: 'wpad:80'}, 0, 1),
    event(5, 'HOST_RESOLVER_MANAGER_JOB', {net_error: -105}, 1, 2),
    event(6, 'UDP_CONNECT', {address: '192.0.2.53:53'}), event(6, 'UDP_BYTES_SENT', {byte_count: 9}),
  ]};
  const result = reduce({log, updater: new UpdaterLog(), names: labelNames(), onDisk: {}, session: 's', launch: 'l',
    mode: 'regular', seconds: 1, sockets: {}, lists: {files: 0, bytes: 0},
    phases: [{name: 'launch', at: 0}, {name: 'later', at: 9000}]});
  assert.deepEqual(result.requests.map(r => [r.phase, r.host, r.label, r.outcome, r.parameters, r.seconds]),
      [['later', 'lists.invalid', 'safe_browsing_v4_update', 'HTTP 200', ['$req', 'key'], [1]]]);
  assert.deepEqual(result.pages, {requests: 2, sites: 2, answered: 1, blocked: 1});
  assert.deepEqual(result.lookups, [{host: '{page host}', count: 1, failed: 0}, {host: 'wpad', count: 1, failed: 1}]);
  assert.deepEqual(result.udp, {'port 53': 1});
  assert.doesNotMatch(JSON.stringify(result) + toMarkdown([result]), /visited|third|secret|192\.0\.2/);
});

test('service IDs follow the register', () => {
  const log = {constants, events: [
    ...start(1, 'update_client', 'https://go-updater.brave.com/extensions'),
    ...start(2, 'dns_over_https', 'https://resolver.invalid/dns-query'),
    ...start(3, 'a_new_service', 'https://new.invalid/'),
    ...start(4, 'navigation_url_loader', 'https://engine.invalid/search?q=secret&source=partner', 50),
    ...start(5, 'navigation_url_loader', 'https://visited.example/', 90),
  ]};
  const result = reduce({log, updater: new UpdaterLog(), names: labelNames(), onDisk: {}, sockets: {},
    phases: [{name: 'launch', at: 0}, {name: 'search', at: 1050}, {name: 'page 1', at: 1090}]});
  assert.deepEqual(result.requests.map(r => [r.host, r.service]), [['go-updater.brave.com', 'S1'],
    ['resolver.invalid', 'S5'], ['new.invalid', 'unlisted'], ['engine.invalid', 'S15']]);
  assert.deepEqual(result.requests[3].parameters, ['q', 'source']);
  assert.doesNotMatch(JSON.stringify(result), /secret|partner|visited/);
});

test('an unknown label stays visible', () => {
  const [request] = read(start(1, 'a_new_service', 'https://a.invalid/'));
  assert.equal(request.label, 'label ' + labelHash('a_new_service'));
  assert.equal(request.page, false);
});

const [refused, idle, rejected, applied, saved] = 'abcde'.split('').map(letter => letter.repeat(32));
test('component steps stay separate', () => {
  const log = new UpdaterLog();
  const send = ids => log.add('[1:2:0101/000000.0:VERBOSE2:request_sender.cc:235] Sending Omaha request: ' +
      JSON.stringify({request: {sessionid: 'secret', apps: ids.map(appid => ({appid}))}}));
  send([refused]);
  log.add('[1:2:0101/000000.0:VERBOSE2:request_sender.cc:267] Omaha response received: ');
  log.add('[1:2:0101/000000.0:VERBOSE2:request_sender.cc:268] Omaha send error: 403');
  send([idle, rejected, applied]);
  const offer = (appid, nextversion) => ({appid, status: 'ok', updatecheck: {status: 'ok', nextversion, pipelines: [
    {operations: [{type: 'download', urls: [{url: 'https://a.invalid/' + appid}]}, {type: 'crx3'}]}]}});
  log.add("[1:2:0101/000000.0:VERBOSE2:request_sender.cc:267] Omaha response received: )]}'");
  log.add(JSON.stringify({response: {apps: [{appid: idle, status: 'ok', updatecheck: {status: 'noupdate'}},
    offer(rejected, '2.0'), offer(applied, '3.0')]}}));
  for (const [id, version] of [[applied, '3.0'], [saved, '1.0']]) {
    log.add('[1:2:0101/000000.0:VERBOSE1:components\\component_updater\\component_installer.cc:631] ' +
        'Component ready, version ' + version + ' in C:\\profile\\' + id + '\\' + version);
  }
  const requests = read([rejected, applied].flatMap((id, index) =>
      [...start(index, 'update_client', 'https://a.invalid/' + id), sent(index), replied(index, 200)]));
  const steps = Object.fromEntries(componentSteps(log, requests, {[applied]: ['3.0'], [saved]: ['1.0']})
      .map(({id, name, ...rest}) => [id[0], Object.values(rest)]));
  // Checks, failed checks, offered, no update, downloads, on disk, loaded.
  assert.deepEqual(steps, {
    a: [1, 1, [], 0, [], [], []],
    b: [1, 0, [], 1, [], [], []],
    c: [1, 0, ['2.0'], 0, ['HTTP 200'], [], []],
    d: [1, 0, ['3.0'], 0, ['HTTP 200'], ['3.0'], ['3.0']],
    e: [0, 0, [], 0, [], ['1.0'], ['1.0']],
  });
});

test('overlapping refusals each count once', () => {
  const log = new UpdaterLog();
  for (const id of [refused, idle]) log.add('Sending Omaha request: {"apps":[{"appid":"' + id + '"}]}');
  for (let i = 0; i < 2; ++i) log.add('Omaha send error: 403');
  assert.deepEqual(componentSteps(log, [], {}).map(step => [step.checks, step.failedChecks]), [[1, 1], [1, 1]]);
});

test('the final guard refuses private values without repeating them', () => {
  assert.throws(() => assertClean('path C:/Users/Someone/x', {'account name': 'someone'}),
      error => /account name/.test(error.message) && !/someone/i.test(error.message));
  const log = '{"address":"192.0.2.9:443"},{"address":"[2001:db8::9]:443"}';
  assert.throws(() => assertClean('seen 192.0.2.9', {}, log), /network address/);
  assert.throws(() => assertClean('seen 2001:db8::9', {}, log), /network address/);
  assertClean('version 1.0.0.9', {'account name': 'someone'}, log);
});
