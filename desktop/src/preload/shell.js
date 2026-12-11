'use strict';
// What edenOS's own screens (Home, the bar, Settings) may ask of the app.
const { contextBridge, ipcRenderer } = require('electron');
const ask = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
contextBridge.exposeInMainWorld('eden', {
  home: ask('home'), openSettings: ask('settings-open'), superOpen: ask('superclean-open'), browse: ask('browse'), navigate: ask('navigate'),
  back: ask('back'), forward: ask('forward'), reload: ask('reload'), state: ask('state'),
  settings: ask('settings-get'), set: ask('settings-set'), words: ask('words'), wordsMuted: ask('words-muted'),
  services: ask('services'), icon: ask('icon'), model: ask('model'), getModel: ask('model-get'),
  report: ask('report'), clearReport: ask('report-clear'), checkPin: ask('check-pin'), about: ask('about'),
  testBlur: ask('test-blur'), openOutside: ask('open-outside'),
  copies: ask('copies'), copySource: ask('copy-source'), copyLink: ask('copy-link'), copyStart: ask('copy-start'), copyStop: ask('copy-stop'),
  copyRetry: ask('copy-retry'), copyRemove: ask('copy-remove'), copyRemoved: ask('copy-removed'), copyPlay: ask('copy-play'),
  copyShow: ask('copy-show'), copyCover: ask('copy-cover'), copyAgain: ask('copy-again'), copiesFolder: ask('copies-folder'),
  ytSearch: ask('yt-search'), ytChannel: ask('yt-channel'), ytOwn: ask('yt-own'), ytSignedIn: ask('yt-signed-in'), ytFollow: ask('yt-follow'),
  picturesAsk: ask('pictures-ask'), picturesOn: ask('pictures-on'), youtubeOpen: ask('youtube-open'),
  tvFind: ask('tv-find'), tvPlay: ask('tv-play'), tvControl: ask('tv-control'), tvState: ask('tv-state'),
  draftGet: ask('draft-get'), draftSave: ask('draft-save'), draftFinalize: ask('draft-finalize'), draftDrop: ask('draft-drop'), reviewOpen: ask('review-open'),
  guide: ask('guide'), setKey: ask('key-set'), testKey: ask('key-test'), superclean: ask('superclean-lists'),
  platform: process.platform,
  on: (channel, fn) => {
    if (!['page-state', 'settings', 'model', 'key', 'copies'].includes(channel)) return;
    ipcRenderer.on(channel, (e, value) => fn(value));
  },
});
