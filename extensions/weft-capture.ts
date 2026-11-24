import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const endpoint = 'http://127.0.0.1:3847/messages';

export default function weftCapture(pi: ExtensionAPI) {
  let seen = 0;

  pi.on('session_start', (_event, ctx) => {
    seen = ctx.sessionManager.getEntries().length;
  });

  pi.on('agent_end', (_event, ctx) => {
    const session = ctx.sessionManager;
    const entries = session.getEntries();
    const fresh = entries.slice(seen);
    seen = entries.length;
    if (!session.getSessionFile()) return;

    for (const entry of fresh) {
      if (entry.type !== 'message') continue;
      const { role, content } = entry.message;
      if (role !== 'user' && role !== 'assistant') continue;

      const text = typeof content === 'string'
        ? content
        : content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
      if (!text.trim()) continue;

      const message = {
        sessionId: session.getSessionId(),
        entryId: entry.id,
        project: session.getCwd(),
        role,
        timestamp: entry.timestamp,
        text,
      };
      void fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(3000),
      }).then(async response => {
        await response.body?.cancel();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      }).catch(() => {
        if (ctx.hasUI) ctx.ui.notify('Weft could not store a message. This version does not retry.', 'warning');
      });
    }
  });
}
