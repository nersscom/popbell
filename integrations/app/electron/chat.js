const { join } = require('node:path');
const { BrowserWindow, shell } = require('electron');

const SERVER = 'https://popbell.example.com';
const SITE = 'site_xxx';

/**
 * The chat page of Popbell in a small window: openChat(mainWindow, { title: 'G2 drum roaster' })
 *
 * `title` is what the visitor is looking at in the app, `identity` the signed token from your server when they are
 * signed in. Turn on the chat page in the console first.
 */
function openChat(parent, { title = '', identity = '' } = {}) {
  const chat = new BrowserWindow({
    parent,
    width: 420,
    height: 680,
    webPreferences: { preload: join(__dirname, 'preload.js') },
  });
  const openOutside = (url) => {
    if (url.startsWith('https://')) shell.openExternal(url);
  };
  chat.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  chat.webContents.ipc.on('popbell', (_event, text) => {
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    if (data?.source !== 'popbell') return;
    if (data.type === 'close') chat.close();
    if (data.type === 'open') openOutside(String(data.url));
  });
  // Behind "#", so that the token never appears in a server's log.
  const fragment = identity ? `#identity=${identity}` : '';
  chat.loadURL(`${SERVER}/chat/${SITE}?title=${encodeURIComponent(title)}${fragment}`);
  return chat;
}

module.exports = { openChat };
