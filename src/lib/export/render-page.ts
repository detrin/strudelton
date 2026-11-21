/**
 * The export frame (`render.html`): a hidden page of its own that renders one
 * song to WAV for the app that opened it (lib/export/export-wav.ts), then
 * is thrown away. Its own page means its own Strudel, so the app's live
 * sound is never touched.
 */
import { renderSong } from './render';
import { RENDER_SOURCE, type RenderJob, type RenderReply } from './messages';

const reply = (message: RenderReply, transfer: Transferable[] = []) =>
  window.parent.postMessage(
    { source: RENDER_SOURCE, ...message },
    window.location.origin,
    transfer,
  );

let started = false;
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window.parent || event.origin !== window.location.origin)
    return;
  const data = event.data as { type?: string; job?: RenderJob } | null;
  if (data?.type !== 'render' || !data.job || started) return;
  started = true;
  renderSong(data.job, (progress) =>
    reply({ type: 'progress', progress }),
  ).then(
    (wav) => reply({ type: 'done', wav }, [wav]),
    (error: unknown) =>
      reply({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      }),
  );
});
reply({ type: 'ready' });
