// Empaqueta dev/preview.ts para Node y lo ejecuta (requiere antes `node build.mjs`).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
await build({
  entryPoints: [here('preview.ts')], bundle: true, platform: 'node', format: 'esm', outfile: here('.preview.mjs'), logLevel: 'warning',
  alias: { '@cmms/domain': here('../../../packages/domain/src/index.ts'), '@cmms/shared': here('../../../packages/shared/src/index.ts') },
});
await import(here('.preview.mjs'));
