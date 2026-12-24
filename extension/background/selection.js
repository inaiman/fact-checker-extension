import { menuTitles } from '../locales/menu.js';
import { readLanguage, preference } from '../interface-language.js';
const menuId = 'check-selection';

function selection(info) {
  if (info.editable !== false) return { kind: 'guidance', reason: 'editable' };
  const text = info.selectionText;
  if (typeof text !== 'string' || !text.trim()) return { kind: 'guidance', reason: 'empty' };
  let count = 0;
  for (const character of text) {
    if (++count > 2000) return { kind: 'guidance', reason: 'long' };
  }
  return { kind: 'selection', text: text.replace(/\r\n?/g, '\n') };
}

const ordinary = { kind: 'ordinary' };
function reply(port, value) {
  try { port.postMessage(value); } catch { /* Popup closed. */ }
}

export function installSelection(api, drafts) {
  const { runtime, tabs, windows, contextMenus, action } = api;
  const popupUrl = runtime.getURL('popup/index.html');
  const openings = new Map();
  let refresh = Promise.resolve();
  function updateTitle() {
    refresh = refresh.then(async () => {
      const code = await readLanguage(api.storage?.local);
      await contextMenus.update(menuId, { title: menuTitles[code] });
    }).catch(() => { /* Keep the existing action until the next refresh. */ });
  }
  runtime.onStartup?.addListener(updateTitle);
  api.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, preference)) updateTitle();
  });
  runtime.onInstalled.addListener(() => {
    contextMenus.create({ id: menuId, title: menuTitles.en, contexts: ['selection'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'] }, () => {
      if (runtime.lastError) console.warn('Selection menu unavailable.');
      else updateTitle();
    });
  });
  const contexts = () => runtime.getContexts({ contextTypes: ['POPUP'] });
  const live = op => openings.get(op.windowId) === op;
  const matches = (op, tab) => tab?.active && tab.id === op.tabId &&
    tab.windowId === op.windowId && tab.incognito === op.private;

  function finish(op, value = ordinary) {
    if (!live(op)) return;
    openings.delete(op.windowId);
    clearTimeout(op.timer);
    if (op.port) reply(op.port, value);
    op.value = op.port = null;
  }

  tabs.onActivated.addListener(({ tabId, windowId }) => {
    const op = openings.get(windowId);
    if (op && op.tabId !== tabId) finish(op);
  });
  tabs.onRemoved.addListener(tabId => {
    for (const op of openings.values()) if (op.tabId === tabId) finish(op);
  });
  windows.onRemoved.addListener(windowId => {
    const op = openings.get(windowId);
    if (op) finish(op);
  });

  async function deliver(op) {
    if (!op.documentId || !op.port || op.delivering) return;
    op.delivering = true;
    try {
      const expected = await op.baseline;
      if (!live(op)) return;
      const [active, documents] = await Promise.all([tabs.get(op.tabId), contexts()]);
      if (!live(op)) return;
      if (op.senderId !== op.documentId || !matches(op, active) ||
          !documents.some(c => c.documentId === op.documentId && inWindow(c, op))) return finish(op);
      if (op.value.kind === 'guidance') return finish(op, op.value);
      if (expected === undefined) return finish(op, { kind: 'guidance', reason: 'failed' });
      finish(op, { ...op.value, expected });
    } catch { finish(op); }
  }

  function inWindow(c, op) {
    return c.contextType === 'POPUP' && (c.windowId == null || c.windowId < 0 || c.windowId === op.windowId);
  }

  async function open(op) {
    try {
      const [before, source] = await Promise.all([contexts(), tabs.get(op.tabId)]);
      if (!live(op) || !matches(op, source)) return finish(op);
      op.armed = true;
      await action.openPopup({ windowId: op.windowId });
      if (!live(op)) return;
      // openPopup returns no handle. Pin the fresh document now, never on a later toolbar launch.
      const fresh = (await contexts()).filter(c => inWindow(c, op) && c.documentId &&
        !before.some(old => old.documentId === c.documentId));
      if (!live(op) || fresh.length !== 1) return finish(op);
      op.documentId = fresh[0].documentId;
      deliver(op);
    } catch { finish(op); }
  }

  contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== menuId || !tab?.active || !Number.isInteger(tab.id) || tab.id < 0 ||
        !Number.isInteger(tab.windowId) || tab.windowId < 0 || typeof tab.incognito !== 'boolean' ||
        !action?.openPopup || !runtime.getContexts) return;
    const previous = openings.get(tab.windowId);
    if (previous) return finish(previous);
    const op = { tabId: tab.id, windowId: tab.windowId, private: tab.incognito, value: selection(info) };
    if (op.value.kind === 'selection') {
      op.baseline = drafts({ type: 'draft:read', private: op.private }).then(r =>
        ['restored', 'empty'].includes(r.status) ? r.revision : undefined, () => undefined);
    }
    openings.set(op.windowId, op);
    op.timer = setTimeout(() => finish(op), 3000);
    open(op);
  });

  runtime.onConnect.addListener(port => {
    if (port.name !== 'selection') return;
    const sender = port.sender;
    if (sender?.id !== runtime.id || sender.url !== popupUrl || sender.tab) {
      return port.disconnect();
    }
    let bound;
    port.onDisconnect.addListener(() => { if (bound) finish(bound); });
    port.onMessage.addListener(hello => {
      if (bound) return finish(bound);
      const op = openings.get(hello?.windowId);
      if (!op?.armed) return reply(port, ordinary);
      // Chrome can omit documentId on a native popup port. The popup independently
      // identifies its view. Always compare against the worker's pinned document.
      const documentId = sender.documentId ?? hello.documentId;
      if (op.port || hello.private !== op.private || !documentId ||
          (hello.documentId !== undefined && hello.documentId !== documentId) ||
          Object.keys(hello).some(key => !['windowId', 'private', 'documentId'].includes(key))) {
        finish(op);
        return reply(port, ordinary);
      }
      bound = op;
      op.senderId = documentId;
      op.port = port;
      deliver(op);
    });
  });
}
