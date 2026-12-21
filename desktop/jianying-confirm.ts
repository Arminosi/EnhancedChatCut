import { BrowserWindow, screen } from 'electron';
import { basename, dirname } from 'node:path';

type Section = { directory: string; files: string[] };

export function groupMedia(files: string[]): Section[] {
  const groups = new Map<string, string[]>();
  for (const path of files) {
    const directory = dirname(path);
    if (!groups.has(directory)) groups.set(directory, []);
    groups.get(directory)!.push(basename(path));
  }
  return Array.from(groups, ([directory, files]) => ({directory, files}));
}

// This separate, sandboxed sheet has no preload or network access. Paths stay
// out of the editor page, window URL, navigation history and application logs.
const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>剪映工作副本</title>
<style>
*{box-sizing:border-box}
html{color-scheme:dark}
body{margin:0;display:flex;flex-direction:column;height:100vh;overflow:hidden;background:#1a1b20;color:#f6f6f8;font:13px/1.5 system-ui}
header{padding:20px 22px 14px}
h1{font-size:18px;line-height:1.35;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
p{margin:6px 0 0;color:#bdbec8}
main{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;background:#131418;margin:0 18px;border:1px solid #393a40;border-radius:9px;overflow-wrap:anywhere}
summary{cursor:pointer;padding:10px 12px;background:#26272c;color:#e8e8ef;font-weight:600}
summary span{color:#ffa784;margin-left:8px;white-space:nowrap}
ul{list-style:none;padding:3px 14px 6px 27px;margin:0}
li{padding:6px 0;color:#d2d3da;white-space:pre-wrap;unicode-bidi:plaintext}
li+li,details+details{border-top:1px solid #303138}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:14px;font:inherit}
footer{display:flex;justify-content:flex-end;gap:10px;flex:none;padding:16px 20px}
button{font:inherit;font-weight:550;border:1px solid #494a52;color:#fff;background:#2c2d33;border-radius:8px;padding:7px 16px;cursor:pointer}
#allow{background:#ff8d60;border-color:#ff8d60;color:#23150e}
button:hover{filter:brightness(1.12)}
:focus-visible{outline:2px solid #ffb69a;outline-offset:-2px}
@media(max-height:360px){header,footer{padding:8px 14px}p{display:none}}
</style>
<header><h1></h1><p></p></header><main tabindex="0" aria-label="核对清单"></main>
<footer><button id="deny"></button><button id="allow"></button></footer></html>`;

interface Prompt {
  title: string;
  hint: string;
  deny: string;
  allow: string;
  sections?: Section[];
  detail?: string;
}

// Executed in the sheet. Treat every string from the draft as plain text.
function present(prompt: Prompt) {
  const title = document.querySelector('h1')!;
  title.textContent = title.title = prompt.title;
  document.querySelector('p')!.textContent = prompt.hint;
  const main = document.querySelector('main')!;
  for (const group of prompt.sections ?? []) {
    const details = document.createElement('details');
    details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = group.directory;
    const count = document.createElement('span');
    count.textContent = group.files.length + ' 项';
    summary.append(count);
    const list = document.createElement('ul');
    for (const file of group.files) {
      const row = document.createElement('li');
      row.textContent = file;
      list.append(row);
    }
    details.append(summary, list);
    main.append(details);
  }
  if (prompt.detail) {
    const info = document.createElement('pre');
    info.textContent = prompt.detail;
    main.append(info);
  }
  const deny = document.getElementById('deny')!;
  const allow = document.getElementById('allow')!;
  deny.textContent = prompt.deny;
  allow.textContent = prompt.allow;
  deny.focus();
  return new Promise<boolean>(resolve => {
    deny.onclick = () => resolve(false);
    allow.onclick = () => resolve(true);
    document.onkeydown = event => { if (event.key === 'Escape') resolve(false); };
  });
}

export async function confirmJianying(parent: BrowserWindow | null, prompt: Prompt): Promise<boolean> {
  if (!parent || parent.isDestroyed()) return false;
  const area = screen.getDisplayMatching(parent.getBounds()).workAreaSize;
  const sheet = new BrowserWindow({
    parent, modal: true, show: false, autoHideMenuBar: true, minimizable: false, fullscreenable: false,
    width: Math.min(670, area.width - 40), height: Math.min(560, Math.floor(area.height * 0.78)),
    minWidth: 320, minHeight: 240, backgroundColor: '#1a1b20',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
  });
  sheet.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  sheet.webContents.on('will-navigate', e => e.preventDefault());
  const closed = new Promise<false>(resolve => sheet.once('closed', () => resolve(false)));
  try {
    await sheet.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
    if (sheet.isDestroyed()) return false;
    const reply = sheet.webContents.executeJavaScript('(' + present.toString() + ')(' + JSON.stringify(prompt) + ')');
    sheet.show();
    return (await Promise.race([reply, closed])) === true;
  } catch (error) {
    if (sheet.isDestroyed()) return false;
    throw error;
  } finally {
    if (!sheet.isDestroyed()) sheet.destroy();
  }
}
