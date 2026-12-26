'use strict';

/* ============================================================
   BACKEND SETUP: put your API URL here (or in Configuration).
   Leave it empty to run in demo mode.
   Never put a secret provider API key in this file: anyone
   visiting the page can read it. Keep keys on your server.
   ============================================================ */
const CONFIG = {
  apiUrl: 'http://localhost:3000/api/chat',   // e.g. 'http://localhost:3000/api/chat'
  models: ['ChatGPT v4.0', 'Zyricon Pro', 'Zyricon Mini'],
  maxFileMB: 5,
};

/* Change these two functions if your backend uses other field names. */
function buildRequestBody(messages, settings) {
  return { message: messages.at(-1).content };
}
function readReplyText(data) {
  if (typeof data === 'string') return data;
  const c = data?.choices?.[0];
  const found = c?.delta?.content ?? c?.message?.content ?? c?.text ??
    data?.reply ?? data?.response ?? data?.content ?? data?.token ?? data?.text ??
    data?.message?.content ?? data?.message;
  return typeof found === 'string' ? found : '';
}

/* ---------- State ---------- */
const $ = (s) => document.querySelector(s);
const STORE = 'zyricon-v1';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

let state = {
  chats: [], library: [],
  workspaces: ['Image', 'Presentation', 'Riset'],
  currentId: null, workspace: null,
  settings: { apiUrl: '', token: '', system: '', temperature: 0.7, stream: true, enterSends: true, model: CONFIG.models[0] },
};
try {
  const saved = JSON.parse(localStorage.getItem(STORE));
  if (saved) state = { ...state, ...saved, settings: { ...state.settings, ...saved.settings } };
} catch { /* storage blocked or damaged: start fresh */ }

function save() {
  try {
    // file data is left out so browser storage does not fill up
    localStorage.setItem(STORE, JSON.stringify(state, (k, v) => (k === 'dataUrl' ? undefined : v)));
  } catch { toast('Browser storage is full. Delete some chats.'); }
}

let view = 'chat';          // chat | chats | archived | library
let pending = [];           // files waiting to be sent
let running = null;         // { controller, chatId }

const app = $('#app'), content = $('#content'), input = $('#input'), menu = $('#menu');
const current = () => state.chats.find((c) => c.id === state.currentId);

/* ---------- Safe markdown (all HTML is escaped first) ---------- */
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function inline(s) {
  return s.split(/(`[^`\n]+`)/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    return escapeHtml(part)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }).join('');
}

function markdown(text) {
  return text.split(/```/).map((block, i) => {
    if (i % 2) {
      const code = block.replace(/^[\w+#.-]*\n/, '');
      return `<pre><button type="button" class="copy-code" data-action="copy-code">Copy</button><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`;
    }
    let html = '', list = null, para = [];
    const flush = () => { if (para.length) html += `<p>${para.join('<br>')}</p>`; para = []; };
    const closeList = () => { if (list) html += `</${list}>`; list = null; };
    for (const line of block.split('\n')) {
      let m;
      if ((m = line.match(/^(#{1,3})\s+(.*)/))) {
        flush(); closeList(); html += `<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`;
      } else if ((m = line.match(/^\s*(?:([-*])|\d+\.)\s+(.*)/))) {
        flush();
        const tag = m[1] ? 'ul' : 'ol';
        if (list !== tag) { closeList(); html += `<${tag}>`; list = tag; }
        html += `<li>${inline(m[2])}</li>`;
      } else if (!line.trim()) { flush(); closeList(); }
      else { closeList(); para.push(inline(line)); }
    }
    flush(); closeList();
    return html;
  }).join('');
}

/* ---------- Rendering ---------- */
function messageEl(m, index) {
  const el = document.createElement('div');
  el.className = `msg ${m.role}${m.error ? ' error' : ''}`;
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (m.role === 'user') {
    const files = (m.attachments || []).map((a) => `📎 ${a.name}`).join('\n');
    bubble.textContent = [m.content, files].filter(Boolean).join('\n');
  } else {
    bubble.innerHTML = m.content ? markdown(m.content) : '<span class="typing"><i></i><i></i><i></i></span>';
  }
  el.append(bubble);
  if (m.content) {
    const isLast = index === current().messages.length - 1;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `<button data-action="copy" data-i="${index}">Copy</button>` +
      (m.role === 'assistant' && !m.error ? `<button data-action="keep" data-i="${index}">Save</button>` : '') +
      (m.role === 'assistant' && isLast && !running ? '<button data-action="retry">Retry</button>' : '');
    el.append(meta);
  }
  return el;
}

function render() {
  const chat = current();
  const showChat = view === 'chat';
  $('#hero').hidden = !(showChat && !chat?.messages.length);
  $('#messages').hidden = !(showChat && chat?.messages.length);
  $('#panel').hidden = showChat;
  $('#dock').hidden = !showChat;
  app.classList.toggle('busy-view', !!chat?.messages.length);
  $('#messages').replaceChildren(...(chat?.messages || []).map(messageEl));
  if (!showChat) renderPanel();

  $('#modelName').textContent = state.settings.model;
  $('#sendIcon').setAttribute('href', running ? '#i-stop' : '#i-up');
  $('#send').setAttribute('aria-label', running ? 'Stop' : 'Send');

  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view && !state.workspace));
  $('#workspaces').replaceChildren(...state.workspaces.map((name) => {
    const b = document.createElement('button');
    b.className = 'nav-item' + (state.workspace === name ? ' active' : '');
    b.dataset.workspace = name;
    b.innerHTML = '<svg class="icon"><use href="#i-folder"/></svg>';
    b.append(name);
    return b;
  }));
}

function renderPanel() {
  const panel = $('#panel');
  const title = document.createElement('h2');
  title.textContent = state.workspace ? `Workspace: ${state.workspace}` : { chats: 'Your chats', archived: 'Archived', library: 'Library' }[view];
  panel.replaceChildren(title);

  const items = view === 'library' ? state.library
    : state.chats.filter((c) => !!c.archived === (view === 'archived') && (!state.workspace || c.workspace === state.workspace));

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'row';
    const open = document.createElement('button');
    open.className = 'open';
    open.textContent = view === 'library' ? item.text : item.title;
    row.append(open);
    const actions = view === 'library'
      ? [['lib-copy', 'Copy'], ['lib-delete', 'Delete']]
      : [['archive', item.archived ? 'Restore' : 'Archive'], ['delete', 'Delete']];
    open.dataset.action = view === 'library' ? 'lib-copy' : 'open';
    open.dataset.id = item.id;
    for (const [action, label] of actions) {
      const b = document.createElement('button');
      b.className = 'small';
      b.textContent = label;
      b.dataset.action = action;
      b.dataset.id = item.id;
      row.append(b);
    }
    panel.append(row);
  }
  if (!items.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = view === 'library' ? 'Press “Save” under a reply to keep it here.' : 'Nothing here yet.';
    panel.append(p);
  }
  if (state.workspace) {
    const b = document.createElement('button');
    b.className = 'pill';
    b.textContent = 'New chat in this workspace';
    b.dataset.action = 'workspace-chat';
    panel.append(b);
  }
}

const scrollDown = () => { content.scrollTop = content.scrollHeight; };

/* ---------- Sending ---------- */
async function send() {
  const text = input.value.trim();
  if (running || (!text && !pending.length)) return;
  let chat = current();
  if (!chat) {
    chat = { id: uid(), title: (text || pending[0].name).slice(0, 50), workspace: state.workspace, messages: [] };
    state.chats.unshift(chat);
    state.currentId = chat.id;
  }
  chat.messages.push({ role: 'user', content: text, ...(pending.length && { attachments: pending }) });
  pending = [];
  input.value = '';
  resizeInput(); renderFiles();
  await reply(chat);
}

async function reply(chat) {
  const history = chat.messages.filter((m) => !m.error).map(({ role, content, attachments }) => ({ role, content, ...(attachments && { attachments }) }));
  const answer = { role: 'assistant', content: '' };
  chat.messages.push(answer);
  const controller = new AbortController();
  running = { controller, chatId: chat.id };
  view = 'chat';
  render(); scrollDown(); save();

  let frame = 0;
  const update = (chunk) => {
    answer.content += chunk;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (state.currentId !== chat.id || view !== 'chat') return;
      const nearBottom = content.scrollHeight - content.scrollTop - content.clientHeight < 80;
      const bubble = $('#messages').lastElementChild?.querySelector('.bubble');
      if (bubble) bubble.innerHTML = markdown(answer.content);
      if (nearBottom) scrollDown();
    });
  };

  try {
    const url = state.settings.apiUrl || CONFIG.apiUrl;
    if (url) await callBackend(url, history, controller.signal, update);
    else await demoReply(history, controller.signal, update);
    if (!answer.content) throw new Error('The server replied, but no text was found. Check readReplyText() in app.js.');
  } catch (err) {
    if (err.name === 'AbortError') answer.content ||= '*Stopped.*';
    else {
      answer.error = true;
      answer.content += (answer.content ? '\n\n' : '') + `Could not get a reply. ${err.message}`;
    }
  }
  cancelAnimationFrame(frame);
  running = null;
  save(); render();
  if (state.currentId === chat.id) scrollDown();
}

async function callBackend(url, messages, signal, onText) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.settings.token) headers.Authorization = `Bearer ${state.settings.token}`;
  const res = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify(buildRequestBody(messages, state.settings)) });
  if (!res.ok) throw new Error(`Server error ${res.status}. ${(await res.text()).slice(0, 200)}`);

  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) return onText(readReplyText(await res.json()));

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const sse = type.includes('text/event-stream');
  let buffer = '';
  const handleLine = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).replace(/^ /, '').replace(/\r$/, '');
    if (!data || data === '[DONE]') return;
    let parsed;
    try { parsed = JSON.parse(data); } catch { return onText(data); }
    if (parsed?.error) throw new Error(parsed.error.message || String(parsed.error));
    onText(typeof parsed === 'object' && parsed ? readReplyText(parsed) : data);
  };
  for (;;) {
    const { done, value } = await reader.read();
    const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
    if (!sse) onText(chunk);
    else {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop();
      lines.forEach(handleLine);
    }
    if (done) break;
  }
}

async function demoReply(messages, signal, onText) {
  const last = messages.at(-1);
  const words = `**Demo mode.** You said: ${last.content || '(a file)'}\n\nAdd your backend URL in **Configuration** to get real replies.`.split(/(?<= )/);
  for (const word of words) {
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    await new Promise((r) => setTimeout(r, 35));
    onText(word);
  }
}

/* ---------- Helpers ---------- */
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea');
    t.value = text; document.body.append(t); t.select();
    document.execCommand('copy'); t.remove();
  }
  toast('Copied');
}

function resizeInput() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 160) + 'px';
}

function renderFiles() {
  $('#files').replaceChildren(...pending.map((f, i) => {
    const el = document.createElement('span');
    el.className = 'file';
    el.textContent = f.name;
    const x = document.createElement('button');
    x.type = 'button'; x.textContent = '✕'; x.dataset.action = 'remove-file'; x.dataset.i = i;
    x.setAttribute('aria-label', `Remove ${f.name}`);
    el.append(x);
    return el;
  }));
}

function addFiles(list) {
  for (const file of list) {
    if (file.size > CONFIG.maxFileMB * 1024 * 1024) { toast(`${file.name} is over ${CONFIG.maxFileMB} MB`); continue; }
    const reader = new FileReader();
    reader.onload = () => { pending.push({ name: file.name, type: file.type, dataUrl: reader.result }); renderFiles(); };
    reader.onerror = () => toast(`Could not read ${file.name}`);
    reader.readAsDataURL(file);
  }
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportChat(format) {
  const chat = current();
  if (!chat?.messages.length) return toast('Open a chat with messages first');
  if (format === 'json') return download('chat.json', JSON.stringify(chat, (k, v) => (k === 'dataUrl' ? undefined : v), 2), 'application/json');
  download('chat.md', `# ${chat.title}\n\n` + chat.messages.map((m) => `**${m.role === 'user' ? 'You' : 'AI'}:**\n\n${m.content}`).join('\n\n---\n\n'), 'text/markdown');
}

function openMenu(anchor, items) {
  menu.replaceChildren(...items.map(([label, run]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = () => { menu.hidden = true; run(); };
    return b;
  }));
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  const below = r.bottom + 6;
  menu.style.top = (below + menu.offsetHeight > innerHeight ? r.top - menu.offsetHeight - 6 : below) + 'px';
}

function newChat(workspace = null) {
  state.currentId = null;
  state.workspace = workspace;
  view = 'chat';
  save(); render(); input.focus();
}

function openConfig() {
  const f = $('#configForm'), s = state.settings;
  f.apiUrl.value = s.apiUrl; f.token.value = s.token; f.system.value = s.system;
  f.temperature.value = s.temperature; $('#tempOut').value = s.temperature;
  f.stream.checked = s.stream; f.enterSends.checked = s.enterSends;
  $('#config').returnValue = '';
  $('#config').showModal();
}

/* ---------- Voice input ---------- */
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
function toggleMic() {
  if (recognition) return recognition.stop();
  if (!Speech) return toast('Voice input is not supported in this browser');
  recognition = new Speech();
  recognition.lang = navigator.language;
  recognition.interimResults = true;
  const before = input.value ? input.value + ' ' : '';
  recognition.onresult = (e) => { input.value = before + [...e.results].map((r) => r[0].transcript).join(''); resizeInput(); };
  recognition.onerror = () => toast('Could not use the microphone');
  recognition.onend = () => { recognition = null; $('#mic').classList.remove('listening'); };
  $('#mic').classList.add('listening');
  recognition.start();
}

/* ---------- Events ---------- */
const actions = {
  'toggle-sidebar': () => app.classList.toggle(matchMedia('(max-width: 820px)').matches ? 'drawer' : 'collapsed'),
  'new-chat': () => newChat(),
  'workspace-chat': () => newChat(state.workspace),
  'new-project': () => {
    const name = prompt('Project name')?.trim();
    if (!name) return;
    if (!state.workspaces.includes(name)) state.workspaces.push(name);
    state.workspace = name; view = 'chats';
    save(); render();
  },
  upgrade: () => toast('Premium is not set up yet'),
  'model-menu': (el) => openMenu(el, CONFIG.models.map((m) => [m, () => { state.settings.model = m; save(); render(); }])),
  config: openConfig,
  'export-menu': (el) => openMenu(el, [['Export as Markdown', () => exportChat('md')], ['Export as JSON', () => exportChat('json')]]),
  'options-menu': (el) => openMenu(el, [
    ['New chat', () => newChat()],
    ['Archive this chat', () => { const c = current(); if (!c) return toast('No chat open'); c.archived = true; newChat(); toast('Archived'); }],
    ['Delete all chats', () => { if (!confirm('Delete all chats?')) return; running?.controller.abort(); state.chats = []; newChat(); }],
  ]),
  attach: () => $('#fileInput').click(),
  'remove-file': (el) => { pending.splice(Number(el.dataset.i), 1); renderFiles(); },
  mic: toggleMic,
  copy: (el) => copy(current().messages[el.dataset.i].content),
  'copy-code': (el) => copy(el.nextElementSibling.textContent),
  keep: (el) => { state.library.unshift({ id: uid(), text: current().messages[el.dataset.i].content }); save(); toast('Saved to Library'); },
  retry: () => { const c = current(); if (running || !c) return; c.messages.pop(); reply(c); },
  open: (el) => { const c = state.chats.find((x) => x.id === el.dataset.id); state.currentId = c.id; view = 'chat'; save(); render(); scrollDown(); },
  archive: (el) => { const c = state.chats.find((x) => x.id === el.dataset.id); c.archived = !c.archived; if (c.id === state.currentId) state.currentId = null; save(); render(); },
  delete: (el) => {
    if (!confirm('Delete this chat?')) return;
    if (running?.chatId === el.dataset.id) running.controller.abort();
    state.chats = state.chats.filter((c) => c.id !== el.dataset.id);
    if (state.currentId === el.dataset.id) state.currentId = null;
    save(); render();
  },
  'lib-copy': (el) => copy(state.library.find((x) => x.id === el.dataset.id).text),
  'lib-delete': (el) => { state.library = state.library.filter((x) => x.id !== el.dataset.id); save(); render(); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action], [data-view], [data-workspace], [data-prompt]');
  if (!menu.contains(e.target)) menu.hidden = true;
  if (!el) return;
  const { action, prompt: starter, workspace } = el.dataset;
  if (starter) { input.value = starter; resizeInput(); input.focus(); return; }
  if (el.dataset.view) { view = el.dataset.view; state.workspace = null; render(); content.scrollTop = 0; }
  if (workspace) { view = 'chats'; state.workspace = workspace; render(); }
  if (action) actions[action]?.(el);
  if (el.closest('.sidebar') && action !== 'toggle-sidebar') app.classList.remove('drawer');
});

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (running) running.controller.abort();
  else send();
});
input.addEventListener('input', resizeInput);
input.addEventListener('keydown', (e) => {
  const touch = matchMedia('(pointer: coarse)').matches;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && state.settings.enterSends && !touch) { e.preventDefault(); send(); }
});
$('#fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
const composer = $('#composer');
composer.addEventListener('dragover', (e) => { e.preventDefault(); composer.classList.add('drag'); });
composer.addEventListener('dragleave', () => composer.classList.remove('drag'));
composer.addEventListener('drop', (e) => { e.preventDefault(); composer.classList.remove('drag'); addFiles(e.dataTransfer.files); });

$('#configForm').temperature.addEventListener('input', (e) => { $('#tempOut').value = e.target.value; });
$('#config').addEventListener('close', () => {
  if ($('#config').returnValue !== 'save') return;
  const f = $('#configForm');
  Object.assign(state.settings, {
    apiUrl: f.apiUrl.value.trim(), token: f.token.value.trim(), system: f.system.value.trim(),
    temperature: Number(f.temperature.value), stream: f.stream.checked, enterSends: f.enterSends.checked,
  });
  save(); toast('Settings saved');
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.hidden = true; app.classList.remove('drawer'); } });

// Drop an empty reply left over from a page reload during generation
state.chats.forEach((c) => { const l = c.messages.at(-1); if (l?.role === 'assistant' && !l.content) c.messages.pop(); });
render();