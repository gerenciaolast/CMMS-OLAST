// Empaqueta el CMMS para Google Apps Script: dist/Code.gs (servidor + reglas de @cmms/domain), dist/Index.html (web) y dist/appsscript.json.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
mkdirSync(here('dist'), { recursive: true });

const result = await build({
  entryPoints: [here('src/server/main.ts')],
  bundle: true,
  format: 'iife',
  globalName: '__CMMS',
  target: 'es2019', // runtime V8 de Apps Script: se transpila lo más reciente
  platform: 'neutral',
  write: false,
  legalComments: 'none',
  alias: {
    '@cmms/domain': here('../../packages/domain/src/index.ts'),
    '@cmms/shared': here('../../packages/shared/src/index.ts'),
  },
});

// Apps Script solo ve funciones globales declaradas: se exponen las del punto de entrada.
const ENTRY = ['doGet', 'api', 'photo', 'instalar', 'cadaQuinceMinutos', 'cadaSeisHoras', 'diario'];
const wrappers = ENTRY.map((f) => `function ${f}() { return __CMMS.${f}.apply(null, arguments); }`).join('\n');
const header = `// CMMS OLAST — generado por apps/gas/build.mjs el ${new Date().toISOString()}. No editar a mano: los cambios se hacen en el repositorio.\n`;
writeFileSync(here('dist/Code.gs'), `${header}${result.outputFiles[0].text}\n${wrappers}\n`);

// Logo a color del manual de marca (ya publicado en apps/web), embebido para no depender de URLs externas.
const logo = `data:image/png;base64,${readFileSync(here('../web/public/brand/olast-logo-color.png')).toString('base64')}`;
const appJs = readFileSync(here('src/ui/app.js'), 'utf8').replace('__LOGO_DATA_URL__', () => logo);
const html = readFileSync(here('src/ui/Index.html'), 'utf8')
  .replace('/*__APP_JS__*/', () => appJs)
  .replace('/*__APP_CSS__*/', () => readFileSync(here('src/ui/app.css'), 'utf8'));
writeFileSync(here('dist/Index.html'), html);
copyFileSync(here('appsscript.json'), here('dist/appsscript.json'));
console.log(`dist/Code.gs ${(readFileSync(here('dist/Code.gs')).length / 1024).toFixed(0)} KB · dist/Index.html ${(html.length / 1024).toFixed(0)} KB`);
