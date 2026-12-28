// decode.js — невидимое окно программы: файл с телефона → звук 44,1 кГц (jobs.js, main.js). Читает так же, как экран «Музыка» (music-ui.js, decode),
// и отдаёт прямо процессу разбора (ai-proc.js) своим каналом: главный процесс, через который идёт свет, звука не касается.
'use strict';
const { ipcRenderer } = require('electron');
ipcRenderer.on('svet:decode', async (e, bytes) => {
  const port = e.ports[0];
  try {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)).catch(() => { throw new Error('этот формат не читается'); });
    if (b.duration > 15 * 60) throw new Error('длиннее 15 минут');
    port.postMessage({ L: b.getChannelData(0), R: b.numberOfChannels > 1 ? b.getChannelData(1) : null, sr: b.sampleRate });
  } catch (err) { port.postMessage({ err: String(err.message || err) }); }
});
