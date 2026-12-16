// A writer process of the gateway test: appends `count` log lines tagged `tag` to the note, one write each, and reads
// the note again after each conflict. Arguments: vault, config folder, note path, tag, count.
import { append, ConflictError, read } from '../../src/core/index.ts';
import { brain } from './shipped.ts';

const [vault, home, path, tag, count] = process.argv.slice(2);
for (let i = 0; i < Number(count); i++) {
  for (;;) {
    try {
      await append(brain, home, read(vault, path), [{ kind: 'log', text: `- 2026-12-12 ${tag} ${i} (source: test)` }], {
        client: 'test',
      });
      break;
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
    }
  }
}
