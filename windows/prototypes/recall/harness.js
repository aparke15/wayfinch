// SPDX-License-Identifier: MPL-2.0
'use strict';

// Connects the prototype page to its stand-in host. Not part of the design.
{
  const host = createRecallHost();
  const control = id => document.getElementById(id);
  const root = document.documentElement;
  const options = new URLSearchParams(location.search);
  recallPage.connect((...message) => host.send(...message));
  host.listen(recallPage.receive);

  for (const name of ['Saffron', 'Harbor', 'Bluejay', 'Fern', 'Bramble', 'Iris', 'Canyon', 'Graphite']) {
    control('palette').add(new Option(name));
  }
  for (const id of ['palette', 'mode']) {
    if (options.has(id)) control(id).value = options.get(id);
    const apply = () => { root.dataset[id] = control(id).value; };
    control(id).addEventListener('change', apply);
    apply();
  }
  control('scene').value = options.get('scene') || 'on';
  const showScene = () => {
    control('fail').setAttribute('aria-pressed', 'false');
    host.scene(control('scene').value);
  };
  control('scene').addEventListener('change', showScene);
  control('visit').addEventListener('click', () => host.visit());
  control('menu-stop').addEventListener('click', () => host.menuStop());
  control('restart').addEventListener('click', () => host.restart());
  control('fail').addEventListener('click', () => {
    host.state.failing = !host.state.failing;
    control('fail').setAttribute('aria-pressed', String(host.state.failing));
  });
  globalThis.recallHost = host;  // For check.mjs.
  showScene();
}
