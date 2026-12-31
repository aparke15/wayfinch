// SPDX-License-Identifier: MPL-2.0
// Media, video calls and permissions. Every camera and microphone here is
// Chromium's synthetic one, and the location is an invented point.
import assert from 'node:assert/strict';

const press = async (context, page, selector, pattern) => {
  await page.js('say("Waiting")');
  await page.press(selector);
  return context.result(page, pattern);
};
const names = {geolocation: 'location', notifications: 'notifications', camera: 'media-stream-camera',
  microphone: 'media-stream-mic', 'clipboard-read': 'clipboard'};
const states = page => page.js('states()');

// A saved answer reaches an open page asynchronously.
const shows = (page, name, state) => page.wait(`states().then(all => all[${JSON.stringify(name)}] === ${JSON.stringify(state)})`);

// Refuse to open any device that is not Chromium's synthetic one.
async function onlyFake(page) {
  const labels = await page.js(`navigator.mediaDevices.enumerateDevices().then(all =>
      all.filter(item => item.kind !== 'audiooutput').map(item => item.label))`);
  assert.ok(labels.length && labels.every(label => /fake/i.test(label)), 'Refusing to use a real camera or microphone');
}

export const deviceCases = [
  {
    id: 'MEDIA-1', title: 'MP4 and WebM clips decode, play and seek',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/media.html');
        await page.show();
        for (const id of ['mp4', 'webm']) {
          assert.deepEqual(await page.js(`(async clip => {
            if (clip.readyState < 1) await new Promise((done, fail) => { clip.onloadedmetadata = done; clip.onerror = () => fail(new Error(clip.error.message)); });
            clip.muted = true;
            await clip.play();
            return [clip.videoWidth, clip.videoHeight, Math.round(clip.duration)];
          })(find('#${id}'))`, true), [320, 180, 6], id);
          await page.wait(`find('#${id}').currentTime > 0.3`);
          await page.js(`find('#${id}').currentTime = 4`);
          await page.wait(`!find('#${id}').seeking && find('#${id}').currentTime > 4.2`);
          // Playing audio and drawn frames prove that both tracks decoded.
          await page.wait(`find('#${id}').webkitAudioDecodedByteCount > 0 && find('#${id}').getVideoPlaybackQuality().totalVideoFrames > 5`);
          assert.ok(await page.js(`(clip => {
            const canvas = new OffscreenCanvas(32, 18).getContext('2d');
            canvas.drawImage(clip, 0, 0, 32, 18);
            const pixels = canvas.getImageData(0, 0, 32, 18).data;
            return new Set(pixels.filter((_, i) => i % 4 === 0)).size > 5;
          })(find('#${id}'))`), id + ' drew a blank frame');
        }
        assert.equal(await page.js('find("#mp4").textTracks[0].cues[0].text'), 'A test pattern and a steady tone.');
      });
    },
  },
  {
    id: 'MEDIA-2', title: 'Sound needs a click, muted video does not, and a damaged clip reports an error',
    async run({launch, site, note}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/media.html');
        await page.show();
        const play = 'find("#mp4").play().then(() => "Playing", error => error.name)';
        assert.equal(await page.js(play), 'NotAllowedError', 'A page must not start sound by itself');
        assert.equal(await page.js('find("#mp4").muted = true, ' + play), 'Playing');
        await page.js('find("#mp4").pause(), find("#mp4").muted = false');
        assert.equal(await press(context, page, '#autoplay', /Playing|Error/), 'Playing');
        assert.equal(await page.js(`new Promise(done => {
          const clip = find('#broken');
          clip.onerror = () => done(clip.error.code);
          clip.onended = () => done('ended');
          clip.muted = true;
          clip.play().catch(() => {});
        })`), 4);
        note((await press(context, page, '#drm', /Widevine/)).replace('\n', ', '));
      });
    },
  },
  {
    id: 'MEDIA-3', title: 'A video enters and leaves full screen',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/media.html');
        assert.equal(await press(context, page, '#full', /Full screen|Error/), 'Full screen');
        await page.wait('document.fullscreenElement?.id === "mp4"');
        await context.keys(page, 'Escape');
        await page.wait('!document.fullscreenElement').catch(() => assert.fail('Escape did not leave full screen'));
      });
    },
  },
  {
    id: 'MEDIA-4', title: 'Muted video moves without a click',
    async run({launch, site, note}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/media.html');
        await page.show();
        // play() can succeed while the picture stays on its first frame.
        const start = () => page.js(`(async clip => {
          clip.pause();
          clip.currentTime = 0;
          clip.muted = true;
          const from = performance.now();
          await clip.play();
          while (clip.currentTime < 0.05 && performance.now() - from < 15000) await new Promise(done => setTimeout(done, 20));
          return clip.currentTime < 0.05 ? null : (performance.now() - from) / 1000;
        })(find('#mp4'))`);
        // The first clip can wait for the browser to finish starting.
        const first = await start();
        assert.notEqual(first, null, 'The clip stayed on its first frame for 15 seconds');
        const second = await start();
        note(`Moving after ${first.toFixed(1)} s at first, then ${second?.toFixed(1)} s`);
        assert.ok(second < 1, 'A second start should be immediate');
      });
    },
  },
  {
    id: 'CALL-1', title: 'An allowed call sends camera and microphone, mutes, and releases both on leaving',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/call.html');
        for (const name of ['camera', 'microphone']) await context.permit(names[name], 'allow');
        await page.wait('navigator.permissions.query({name: "camera"}).then(all => all.state === "granted")');
        await page.wait('navigator.permissions.query({name: "microphone"}).then(all => all.state === "granted")');
        await onlyFake(page);
        assert.match(await press(context, page, '#join', /In call|Error/), /In call: audio from .*Fake.*, video from .*fake/i);
        await page.wait('find("#peer").videoWidth > 0 && find("#peer").getVideoPlaybackQuality().totalVideoFrames > 5');
        const packets = `peers[1].getStats().then(stats => [...stats.values()].find(item =>
            item.type === 'inbound-rtp' && item.kind === 'audio')?.packetsReceived ?? 0)`;
        await page.wait(packets + '.then(count => count > 10)');
        assert.equal(await press(context, page, '#mute', /uted/), 'Muted');
        assert.equal(await page.js('find("#self").srcObject.getAudioTracks()[0].enabled'), false);
        await page.js('window.tracks = find("#self").srcObject.getTracks(); undefined');
        await press(context, page, '#leave', /Left/);
        assert.deepEqual(await page.js('tracks.map(track => track.readyState)'), ['ended', 'ended']);
      });
    },
  },
  {
    id: 'CALL-2', title: 'A blocked camera still allows a call with only the microphone',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/call.html');
        await context.permit(names.camera, 'block');
        await context.permit(names.microphone, 'allow');
        await page.wait('navigator.permissions.query({name: "camera"}).then(all => all.state === "denied")');
        await page.wait('navigator.permissions.query({name: "microphone"}).then(all => all.state === "granted")');
        assert.match(await press(context, page, '#join', /In call|Error/), /^NotAllowedError/);
        assert.match(await press(context, page, '#audio', /In call|Error/), /^In call: audio from .*Fake[^,]*$/);
      });
    },
  },
  {
    id: 'CALL-3', title: 'Joining without a camera connected explains that none was found',
    async run({launch, site}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/call.html');
        for (const name of ['camera', 'microphone']) await context.permit(names[name], 'allow');
        await page.wait('navigator.permissions.query({name: "camera"}).then(all => all.state === "granted")');
        assert.equal(await page.js(`navigator.mediaDevices.enumerateDevices().then(all =>
            all.filter(item => item.kind === 'videoinput').length)`), 0);
        assert.match(await press(context, page, '#join', /In call|Error/), /^NotFoundError/);
      }, ['--use-fake-device-for-media-stream=device-count=0']);
    },
  },
  {
    id: 'PERM-1', title: 'Every permission starts as Ask, and a refused prompt reaches the page',
    async run({launch, site, mode, note}) {
      await launch(async context => {
        const page = await context.page(site.garden + '/permissions.html');
        const first = await states(page);
        note('Before any answer: ' + JSON.stringify(first));
        const expected = Object.fromEntries(Object.keys(names).map(name => [name, 'prompt']));
        // Chromium never offers notifications in a private window.
        if (mode === 'private') expected.notifications = first.notifications;
        assert.deepEqual(first, expected);
        // Headless mode answers its prompts with a refusal.
        for (const [button, pattern] of [['#location', /^Location error 1/], ['#camera', /^NotAllowedError/],
          ['#microphone', /^NotAllowedError/], ['#clipboard', /^NotAllowedError/]]) {
          assert.match(await press(context, page, button, /error|allowed/i), pattern, button);
        }
      });
    },
  },
  {
    id: 'PERM-2', title: 'Allow and Block for one site take effect, stay on that site and survive a restart',
    async run({launch, site, mode}) {
      const list = Object.keys(names).filter(name => mode === 'regular' || name !== 'notifications');
      await launch(async context => {
        const page = await context.page(site.garden + '/permissions.html');
        const market = await context.page(site.market + '/permissions.html');
        const before = await states(market);
        for (const name of list) await context.permit(names[name], 'allow');
        for (const name of list) await shows(page, name, 'granted');
        assert.deepEqual(await states(market), before, 'Another site gained a permission');
        await page.call('Emulation.setGeolocationOverride', {latitude: 12.5, longitude: -45.5, accuracy: 10});
        assert.equal(await press(context, page, '#location', /Allowed|error/i), 'Allowed: 12.5, -45.5');
        await onlyFake(page);
        for (const button of ['#camera', '#microphone']) {
          assert.match(await press(context, page, button, /Allowed|Error/), /^Allowed: .*fake/i, button);
        }
        for (const name of list) await context.permit(names[name], 'block');
        for (const name of list) await shows(page, name, 'denied');
        assert.match(await press(context, page, '#location', /Allowed|error/i), /^Location error 1/);
        for (const button of ['#camera', '#microphone', '#clipboard']) {
          assert.match(await press(context, page, button, /Allowed|Error/), /^NotAllowedError/, button);
        }
        if (mode === 'regular') {
          assert.equal(await press(context, page, '#notifications', /Answer/), 'Answer: denied');
        }
      });
      await launch(async context => {
        const page = await context.page(site.garden + '/permissions.html');
        const expected = mode === 'regular' ? 'denied' : 'prompt';
        const now = await states(page);
        for (const name of list) assert.equal(now[name], expected, name + ' after a restart');
      });
    },
  },
  {
    id: 'PERM-3', title: 'A private window ignores Allow from regular windows but keeps Block', modes: ['private'],
    async run({launch, site}) {
      await launch(async context => {
        const list = ['geolocation', 'camera', 'microphone'];
        for (const name of list) await context.permit(names[name], 'allow', site.garden, false);
        for (const name of list) await context.permit(names[name], 'block', site.market, false);
        const regular = await context.open(site.garden + '/permissions.html');
        for (const name of list) await shows(regular, name, 'granted');
        const garden = await states(await context.page(site.garden + '/permissions.html'));
        const market = await states(await context.page(site.market + '/permissions.html'));
        for (const name of list) {
          assert.equal(garden[name], 'prompt', name + ' was granted in a private window');
          assert.equal(market[name], 'denied', name + ' lost its block in a private window');
        }
      });
    },
  },
];
