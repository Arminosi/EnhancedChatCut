import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { confirmJianying, groupMedia } from './jianying-confirm.ts';

async function test() {
  await app.whenReady();
  const parent = new BrowserWindow({width: 750, height: 520});
  await parent.loadURL('about:blank');
  for (const [count, choice] of [[41, 'allow'], [1500, 'deny'], [5, 'close']] as const) {
    const files = Array.from({length:count}, (_, i) =>
      '/example/' + i % 2 + '/' + '素材'.repeat(60) + i + '<b>.mp4');
    const sections = groupMedia(files);
    assert.equal(sections.length, 2);
    const loaded = new Promise<BrowserWindow>(resolve => {
      app.once('browser-window-created', (_, window) => window.webContents.once('did-finish-load', () => resolve(window)));
    });
    const result = confirmJianying(parent, {
      title: '核对外部素材', hint: '仅引用文件', sections, deny: '仅工程内素材', allow: '允许关联',
    });
    // Modal sheets on macOS can skip the show event when the app is inactive.
    // Wait for the document, then check the populated list and its viewport.
    const child = await loaded;
    child.webContents.setBackgroundThrottling(false);
    child.setContentSize(480, 300);
    const stats = await child.webContents.executeJavaScript(`new Promise(resolve => {
      function check() {
        if (!document.querySelector('li') || innerHeight > 300) return requestAnimationFrame(check);
        const list = document.querySelector('main');
        const buttons = [...document.querySelectorAll('button')];
        const positions = () => buttons.map(b => b.getBoundingClientRect().bottom);
        const first = positions();
        list.scrollTop = list.scrollHeight;
        resolve({count:document.querySelectorAll('li').length, markup:!!document.querySelector('b'),
          visible:first.length===2 && first.every((y,i) => y>0 && y<=innerHeight && y===positions()[i]),
          scrolled:list.scrollTop>0});
      }
      check();
    })`);
    assert.deepEqual(stats, {count, markup:false, visible:true, scrolled:true});
    if (choice === 'close') child.close();
    else await child.webContents.executeJavaScript('document.getElementById("' + choice + '").click()');
    assert.equal(await result, choice === 'allow');
  }
  console.log('PASS · 480×300 media sheet, 41 and 1500 items, fixed actions and safe close');
}
test().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
