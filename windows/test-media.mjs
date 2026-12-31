// SPDX-License-Identifier: MPL-2.0
// Microphone enforcement and capture checks for test-browser.mjs. `data` is a
// disposable user data directory that must not exist yet, `url` a loopback page.
// Chromium's synthetic devices replace all capture hardware, and its audio
// output is disabled. Never add --use-fake-ui-for-media-stream here: it would
// approve requests without consulting the settings under test.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const flags = [
  '--use-fake-device-for-media-stream',
  '--disable-audio-output',
  // WebRTC normally skips 127.0.0.1, the only address this test connects.
  '--allow-loopback-in-peer-connection',
];
const query = 'navigator.permissions.query({name: "microphone"}).then(status => status.state)';

// A closed select changes with a real arrow key and saves without an Apply step.
async function choose(send, page, value) {
  await send('Target.activateTarget', {targetId: page.targetId});
  await page.wait('!document.hidden && !pending.length && !document.querySelector("#microphone").disabled');
  const step = await page.js(`(el => {
    el.focus();
    return [...el.options].findIndex(option => option.value === '${value}') - el.selectedIndex;
  })(document.querySelector('#microphone'))`);
  assert.equal(Math.abs(step), 1, 'Microphone must start one step away from ' + value);
  const [key, code] = step > 0 ? ['ArrowDown', 40] : ['ArrowUp', 38];
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.call('Input.dispatchKeyEvent',
        {type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
  }
  await page.wait(`saved.microphone.value === '${value}' && !pending.length`);
}

// Runs in the page. A real click requests audio and unlocks Web Audio.
function fixture() {
  const button = document.createElement('button');
  button.id = 'capture';
  button.textContent = 'Use microphone';
  button.onclick = () => {
    window.outcome = null;
    window.context = new AudioContext();
    navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false},
    }).then(stream => {
      window.stream = stream;
      window.outcome = 'captured';
    }, error => {
      context.close();
      window.outcome = error.name;
    });
  };
  document.body.append(button);

  // The synthetic microphone beeps, so keep the loudest sample seen so far.
  window.listen = stream => {
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let peak = 0;
    return () => {
      analyser.getFloatTimeDomainData(samples);
      return peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), peak);
    };
  };

  window.connect = async stream => {
    const [from, to] = window.peers = [new RTCPeerConnection(), new RTCPeerConnection()];
    // Keep the original offer and answer. Reading localDescription again
    // would include candidates gathered in the meantime on other interfaces.
    const loopback = peer => new Promise((resolve, reject) => {
      peer.onicecandidate = ({candidate}) => {
        if (candidate?.address === '127.0.0.1' && candidate.protocol === 'udp') resolve(candidate);
        if (!candidate) reject(new Error('Missing loopback ICE candidate'));
      };
    });
    const sender = loopback(from);
    const receiver = loopback(to);
    to.ontrack = ({track}) => {
      // Chromium only decodes a remote track that a media element is playing.
      window.player = new Audio();
      player.srcObject = new MediaStream([track]);
      player.play();
    };
    for (const track of stream.getTracks()) from.addTrack(track, stream);
    const offer = await from.createOffer();
    await from.setLocalDescription(offer);
    await to.setRemoteDescription(offer);
    const answer = await to.createAnswer();
    await to.setLocalDescription(answer);
    await from.setRemoteDescription(answer);
    await to.addIceCandidate(await sender);
    await from.addIceCandidate(await receiver);
  };
  window.received = async () => {
    const stats = [...(await peers[1].getStats()).values()];
    return stats.find(item => item.type === 'inbound-rtp' && item.kind === 'audio')?.totalAudioEnergy ?? 0;
  };
}

export async function checkMedia(browser, data, url) {
  assert.ok(!fs.existsSync(data), 'Media checks need a new profile');
  const {origin, protocol, hostname} = new URL(url);
  assert.ok(protocol === 'http:' && hostname === '127.0.0.1', 'Media checks need a loopback page');

  await browser(async (open, send) => {
    const settings = await open('chrome://wayfinch-settings/', undefined, true);
    await settings.wait('document.documentElement.hasAttribute("data-ready") && !!saved.microphone?.editable');
    const site = await open(url, undefined, true);
    await site.js(`(${fixture})()`);
    // Make both choices ourselves, whatever this build starts with.
    if (await settings.js('saved.microphone.value') === 'block') await choose(send, settings, 'ask');
    assert.equal(await site.js(query), 'prompt');

    await choose(send, settings, 'block');
    assert.equal(await site.js(query), 'denied', 'Block must reach a page that is already open');
    await site.press('#capture');
    await site.wait('!!window.outcome');
    assert.equal(await site.js('outcome'), 'NotAllowedError', 'Block must refuse the microphone');

    // Headless mode refuses its own prompts too, but saves that answer for the
    // site. Its absence shows that Block refused before any prompt. The last
    // check below proves that a prompt would have left it.
    await choose(send, settings, 'ask');
    assert.equal(await site.js(query), 'prompt', 'Block must refuse without prompting or saving an exception');

    // Stand in for the user's answer with a temporary DevTools override. It
    // is not saved in the profile.
    await send('Browser.grantPermissions', {origin, permissions: ['audioCapture']});
    assert.equal(await site.js(query), 'granted');
    // Names are readable now. Check them before opening any device.
    const devices = await site.js(`navigator.mediaDevices.enumerateDevices().then(devices =>
        devices.filter(device => device.kind === 'audioinput').map(device => device.label))`);
    assert.ok(devices.length && devices.every(label => /\bFake\b/.test(label)),
        'Refusing to capture from a real microphone');
    await site.press('#capture');
    await site.wait('!!window.outcome');
    assert.equal(await site.js('outcome'), 'captured');
    assert.match(await site.js('stream.getAudioTracks()[0].label'), /\bFake\b/);
    await site.js('window.level = listen(stream); undefined');
    await site.wait('level() > 0.01');

    await site.js('connect(stream)');
    await site.wait('peers.every(peer => peer.connectionState === "connected")');
    // Decoded silence is not exactly zero, so ask for clearly more than that.
    await site.wait('received().then(energy => energy > 0.001)');
    await site.js(`peers.forEach(peer => peer.close());
        stream.getTracks().forEach(track => track.stop());
        context.close()`);

    await send('Browser.resetPermissions');
    assert.equal(await site.js(query), 'prompt', 'The temporary grant must not outlive its reset');
    // The same click under Ask first does reach the prompt.
    await site.press('#capture');
    await site.wait('!!window.outcome');
    assert.equal(await site.js('outcome'), 'NotAllowedError');
    await site.wait(query + '.then(state => state === "denied")');
    assert.equal(await settings.js('saved.microphone.value'), 'ask', 'A site answer must not change the default');
  }, false, data, flags);
  console.log('Microphone blocking, asking, synthetic capture and loopback WebRTC audio passed');
}
