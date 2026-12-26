// Compiles the server for `npm start`: each file on its own, its types taken out and nothing checked, so that it fits a small
// server. The files come out as `tsc -p tsconfig.server.json` writes them. `npm run typecheck` does the checking.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const say = (d) => { console.error(ts.formatDiagnostic(d, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => root, getNewLine: () => '\n' })); };
const fail = (words) => { console.error(words); process.exit(1); };

const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.server.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { say(d); process.exit(1); } });
if (config.errors.length > 0) { config.errors.forEach(say); process.exit(1); }
// Every file here is an ES module (package.json says so); a file read on its own cannot know it.
const options = { ...config.options, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, newLine: ts.NewLineKind.LineFeed };
const out = config.options.outDir;
const at = config.options.rootDir ?? root;

/** Everything the server's own files import from here, however far down: the list in the settings names only where to start. */
const todo = [...config.fileNames];
const seen = new Set();
let bad = 0;
rmSync(out, { recursive: true, force: true });
while (todo.length > 0) {
    const file = path.resolve(todo.pop());
    if (seen.has(file) || file.endsWith('.d.ts')) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
        if (!fileName.startsWith('.')) continue;
        const found = ts.resolveModuleName(fileName, file, config.options, ts.sys).resolvedModule?.resolvedFileName;
        if (found === undefined) fail(`${path.relative(root, file)}: nothing at ${fileName}`);
        if (/\.tsx?$/.test(found)) todo.push(found);
    }
    const made = ts.transpileModule(text, { fileName: file, compilerOptions: options, reportDiagnostics: true });
    for (const d of made.diagnostics ?? []) { say(d); bad += 1; }
    const to = path.join(out, path.relative(at, file)).replace(/\.tsx?$/, '.js');
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, made.outputText);
}
if (bad > 0) fail(`${bad} mistakes in the server's files`);
console.log(`Server: ${seen.size} files`);
