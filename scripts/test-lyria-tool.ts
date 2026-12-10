import 'dotenv/config';
import { executeExpandedOpenCodeTool } from '../server/opencodeToolsEngine.ts';

async function main() {
  const part = await executeExpandedOpenCodeTool(
    'generate_music_lyria',
    {
      prompt: '30 seconds calm Arabic instrumental oud and soft percussion, peaceful, no lyrics',
      fullTrack: false,
    },
    {
      sessionId: 'test-lyria',
      selectedModel: 'test',
      requireToolApproval: false,
      permissionsMap: new Map(),
      sessionTodos: [],
      readSharedBoardFn: () => ({}),
      addSharedMessageFn: (x: any) => ({ messages: [] }),
      emitEvent: () => {},
      onPartUpdate: (p) => {
        console.log('[PART]', p.status, '-', (p.output || '').slice(0, 200));
      },
      onEmitPermission: undefined,
      onEmitDeviceCall: undefined,
      onWebSources: undefined,
      bypassApproval: true,
    },
  );
  console.log('\n=== RESULT ===');
  console.log('status:', part.status);
  console.log('label:', part.label);
  if (part.output) {
    try {
      const obj = JSON.parse(part.output);
      console.log('ok:', obj.ok, 'model:', obj.model, 'mimeType:', obj.mimeType, 'hasAudioBase64:', typeof obj.audioBase64 === 'string' && obj.audioBase64.length > 0, 'audioBase64Len:', obj.audioBase64 ? obj.audioBase64.length : 0, 'lyrics:', obj.lyrics ? String(obj.lyrics).slice(0, 120) : '(none)');
    } catch {
      console.log(part.output.slice(0, 1200));
    }
  } else {
    console.log('(no output)');
  }
}

main().catch((e) => {
  console.error('FATAL:', e instanceof Error ? e.message : String(e));
  process.exit(1);
});
