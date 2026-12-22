// Builds dist/cloth-simulator.html: the whole app in one file that also runs from file://.
// The sources only use named imports and exports, so each module becomes one function scope.
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function bundle(entry) {
  const order = [], seen = new Map();
  const visit = (file) => {
    if (seen.has(file)) return seen.get(file);
    const id = relative(root, file).replace(/[^\w]/g, '_'); seen.set(file, id);
    let src = readFileSync(file, 'utf8');
    const names = [];
    src = src.replace(/^import\s+(?:\{([^}]*)\}|\*\s+as\s+(\w+))\s+from\s+'([^']+)';?/gm, (_, list, star, from) => {
      const dep = visit(resolve(dirname(file), from));
      return star ? `const ${star} = ${dep};` : `const {${list.replace(/(\w+)\s+as\s+(\w+)/g, '$1: $2')}} = ${dep};`;
    });
    src = src.replace(/^export\s+(async\s+function|function\*?|class|const|let)\s+(\w+)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
    // export { a, b as c }; and export { a } from './file.js';
    src = src.replace(/^export\s+\{([^}]*)\}(?:\s+from\s+'([^']+)')?;?/gm, (_, list, from) => {
      const dep = from && visit(resolve(dirname(file), from));
      for (const item of list.split(',').map((x) => x.trim()).filter(Boolean)) { const [name, as = name] = item.split(/\s+as\s+/); names.push(from ? `${as}: ${dep}.${name}` : as === name ? name : `${as}: ${name}`); }
      return '';
    });
    if (/^\s*(import|export)\s/m.test(src)) throw new Error(`Unsupported module syntax in ${file}`);
    src = src.replace(/import\.meta\.url/g, 'location.href');
    order.push(`// ---- ${relative(root, file)}\nconst ${id} = (() => {\n${src}\nreturn { ${names.join(', ')} };\n})();`);
    return id;
  };
  visit(join(root, entry));
  return `'use strict';\n${order.join('\n')}`;
}

const inlineScript = (s) => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const css = readFileSync(join(root, 'css/style.css'), 'utf8').replace(/url\(\.\.\/(assets\/[\w.-]+)\)/g, (_, f) => `url(data:image/webp;base64,${readFileSync(join(root, f)).toString('base64')})`);
const worker = bundle('src/sim/worker.js'), main = bundle('src/main.js');
// the body model and its pictures travel inside the file
const bodyFiles = Object.fromEntries(readdirSync(join(root, 'assets')).filter((f) => f.startsWith('body')).map((f) => [f, `data:${f.endsWith('.webp') ? 'image/webp' : 'application/octet-stream'};base64,${readFileSync(join(root, 'assets', f)).toString('base64')}`]));
let html = readFileSync(join(root, 'index.html'), 'utf8');
html = html.replace('<link rel="stylesheet" href="css/style.css">', () => `<style>\n${css}</style>`)
  .replace('<script type="module" src="src/main.js"></script>', () => `<script>\nglobalThis.CLOTH_WORKER = ${inlineScript(JSON.stringify(worker))};\nglobalThis.CLOTH_ASSETS = ${JSON.stringify(bodyFiles)};\n</script>\n<script>\n(() => {\n${inlineScript(main)}\n})();\n</script>`);
if (/src="src\/|href="css\//.test(html)) throw new Error('Something was not inlined');
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist/cloth-simulator.html'), html);
console.log(`dist/cloth-simulator.html, ${(html.length / 1024).toFixed(0)} KB`);
