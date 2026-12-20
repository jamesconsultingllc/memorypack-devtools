#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { builtinModules } = require('node:module');
const path = require('node:path');
const esbuild = require('esbuild');
const { compileRoutes } = require('./routes');

const USAGE = `Usage: memorypack-devtools build --codecs <dir> --routes <routes.json> --out <bundle.cjs>

Options:
  --codecs <dir>       Directory containing generated Type.ts codec files
  --routes <file>      ASP.NET route mapping JSON file
  --out <file>         Self-contained CommonJS bundle destination
  -h, --help           Show this help
`;

function parseArgs(args) {
  const parsed = { command: null, codecs: null, routes: null, out: null, help: false };
  let index = 0;
  if (args[0] === 'build') {
    parsed.command = args[0];
    index = 1;
  }
  for (; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (!parsed.command && arg === 'help') parsed.help = true;
    else if (!parsed.command && arg === 'build') parsed.command = 'build';
    else if (arg === '--codecs' || arg === '--routes' || arg === '--out') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`${arg} requires a path.`);
      parsed[arg.slice(2)] = args[++index];
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return parsed;
}

function maskRange(chars, source, start, end, preserveNewlines = false) {
  for (let offset = start; offset < Math.min(end, source.length); offset += 1) {
    if (!preserveNewlines || (source[offset] !== '\n' && source[offset] !== '\r')) chars[offset] = ' ';
  }
}

function maskComment(source, chars, index) {
  if (source[index] !== '/' || (source[index + 1] !== '/' && source[index + 1] !== '*')) return null;
  const start = index;
  if (source[index + 1] === '/') {
    while (index < source.length && source[index] !== '\n') index += 1;
    maskRange(chars, source, start, index);
    return index;
  }
  index += 2;
  while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index += 1;
  index = Math.min(source.length, index + 2);
  maskRange(chars, source, start, index, true);
  return index;
}

function isRegexContext(source, chars, index) {
  let previous = index - 1;
  while (previous >= 0 && /\s/.test(chars[previous])) previous -= 1;
  let wordStart = previous;
  while (wordStart >= 0 && /[A-Za-z0-9_$]/.test(chars[wordStart])) wordStart -= 1;
  const word = source.slice(wordStart + 1, previous + 1);
  const postfix = previous > 0 &&
    (chars[previous] === '+' || chars[previous] === '-') &&
    chars[previous - 1] === chars[previous];
  return !postfix && (previous < 0 ||
    /^(?:return|throw|case|delete|void|typeof|instanceof|in|of|yield|await)$/.test(word) ||
    /[=([{,:;?!+*%&|^~<>-]/.test(chars[previous]));
}

function findRegexLiteralEnd(source, index) {
  let inCharacterClass = false;
  while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index] === '[') inCharacterClass = true;
    else if (source[index] === ']') inCharacterClass = false;
    else if (source[index] === '/' && !inCharacterClass) {
      index += 1;
      while (/[A-Za-z]/.test(source[index] || '')) index += 1;
      break;
    }
    index += 1;
  }
  return index;
}

function maskRegexLiteral(source, chars, index) {
  if (source[index] !== '/' || !isRegexContext(source, chars, index)) return null;
  const end = findRegexLiteralEnd(source, index + 1);
  maskRange(chars, source, index, end);
  return end;
}

function maskString(source, chars, index) {
  const quote = source[index];
  if (quote !== '\'' && quote !== '"' && quote !== '`') return null;
  const start = index++;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index++] === quote) break;
  }
  maskRange(chars, source, start, index, true);
  return index;
}

function maskCommentsAndStrings(source) {
  const chars = source.split('');
  let index = 0;
  while (index < source.length) {
    const maskedUntil = maskComment(source, chars, index) ??
      maskRegexLiteral(source, chars, index) ??
      maskString(source, chars, index);
    if (maskedUntil !== null) index = maskedUntil;
    else index += 1;
  }
  return chars.join('');
}

function findClassDeclaration(masked, declarations) {
  let declaration;
  let depth = 0;
  let scanned = 0;
  while ((declaration = declarations.exec(masked)) !== null) {
    for (; scanned < declaration.index; scanned += 1) {
      if (masked[scanned] === '{') depth += 1;
      else if (masked[scanned] === '}') depth -= 1;
    }
    if (depth === 0) return declaration;
  }
  return null;
}

function extractClassBody(masked, opening) {
  let depth = 1;
  for (let index = opening + 1; index < masked.length; index += 1) {
    if (masked[index] === '{') depth += 1;
    else if (masked[index] === '}' && --depth === 0) return masked.slice(opening + 1, index);
  }
  return null;
}

function findClassBody(source, type, requireExport = true) {
  const masked = maskCommentsAndStrings(source);
  const escapedType = type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = requireExport ? '\\bexport\\s+(?:abstract\\s+)?' : '\\b';
  const declarations = new RegExp(`${prefix}class\\s+${escapedType}(?=$|[^A-Za-z0-9_$])[^\\{]*\\{`, 'g');
  const declaration = findClassDeclaration(masked, declarations);
  if (!declaration) return null;
  const opening = declaration.index + declaration[0].lastIndexOf('{');
  return extractClassBody(masked, opening);
}

function hasDirectStaticMethod(classBody, name) {
  const method = new RegExp(`^static\\s+${name}\\s*\\(`);
  let braces = 0;
  let parentheses = 0;
  let brackets = 0;
  for (let index = 0; index < classBody.length; index += 1) {
    const character = classBody[index];
    if (character === 's' && braces === 0 && parentheses === 0 && brackets === 0 &&
        (index === 0 || !/[A-Za-z0-9_$]/.test(classBody[index - 1])) &&
        method.test(classBody.slice(index))) {
      return true;
    }
    if (character === '{') braces += 1;
    else if (character === '}') braces -= 1;
    else if (character === '(') parentheses += 1;
    else if (character === ')') parentheses -= 1;
    else if (character === '[') brackets += 1;
    else if (character === ']') brackets -= 1;
  }
  return false;
}

function readRoutes(routesPath) {
  let configuration;
  try {
    configuration = JSON.parse(fs.readFileSync(routesPath, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to read routes JSON: ${error.message}`);
  }
  const compiled = compileRoutes(configuration);
  return { configuration, compiled };
}

function validateCodecFiles(codecsDir, compiled) {
  const types = [...new Set(compiled.map(({ route }) => route.type))];
  return types.map((type) => {
    const sourcePath = path.resolve(codecsDir, `${type}.ts`);
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
      throw new Error(`Codec file not found for type "${type}": ${sourcePath}`);
    }
    const source = fs.readFileSync(sourcePath, 'utf8');
    if (!findClassBody(source, type)) throw new Error(`${sourcePath} must export class ${type}.`);
    const javascript = esbuild.transformSync(source, { loader: 'ts', target: 'node18', format: 'esm' }).code;
    const classBody = findClassBody(javascript, type, false);
    if (!classBody) throw new Error(`${sourcePath} must export class ${type}.`);
    for (const { route } of compiled.filter(({ route }) => route.type === type)) {
      const deserializer = route.shape === 'array' ? 'deserializeArray' : 'deserialize';
      if (!hasDirectStaticMethod(classBody, deserializer)) {
        throw new Error(`${sourcePath} must declare static ${deserializer}() for shape "${route.shape}".`);
      }
    }
    return { type, sourcePath };
  });
}

async function build(options) {
  if (!options.codecs || !options.routes || !options.out) {
    throw new Error('Build requires --codecs, --routes, and --out.\n\n' + USAGE);
  }
  const codecsDir = path.resolve(options.codecs);
  if (!fs.existsSync(codecsDir) || !fs.statSync(codecsDir).isDirectory()) {
    throw new Error(`Codec directory not found: ${codecsDir}`);
  }
  const routesPath = path.resolve(options.routes);
  const { configuration, compiled } = readRoutes(routesPath);
  const codecFiles = validateCodecFiles(codecsDir, compiled);
  const imports = codecFiles.map(({ type, sourcePath }, index) =>
    `import { ${type} as __codec${index} } from ${JSON.stringify(sourcePath)};`).join('\n');
  const codecMap = codecFiles.map(({ type }, index) => `${JSON.stringify(type)}: __codec${index}`).join(',\n');
  const runtimePath = path.join(__dirname, 'runtime.js');
  const source = `
    import { createBundle } from ${JSON.stringify(runtimePath)};
    ${imports}
    const configuration = ${JSON.stringify(configuration)};
    module.exports = createBundle(configuration, { ${codecMap} });
  `;
  const outfile = path.resolve(options.out);
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  const result = await esbuild.build({
    stdin: {
      contents: source,
      resolveDir: codecsDir,
      sourcefile: 'memorypack-devtools-bundle-entry.js',
      loader: 'js',
    },
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    keepNames: true,
    outfile,
    write: false,
    metafile: true,
    logLevel: 'silent',
    logOverride: {
      'unsupported-require-call': 'error',
      'unsupported-dynamic-import': 'error',
    },
  });
  const outputName = Object.keys(result.metafile.outputs)
    .find((name) => path.resolve(name) === outfile);
  if (!outputName) throw new Error('esbuild did not produce the requested output bundle.');
  const builtins = new Set([
    ...builtinModules,
    ...builtinModules.map((name) => `node:${name}`),
  ]);
  const externalImports = result.metafile.outputs[outputName].imports
    .filter((entry) => entry.external && !builtins.has(entry.path));
  if (externalImports.length) {
    throw new Error(`Bundle contains external non-builtin imports: ${externalImports.map((entry) => entry.path).join(', ')}`);
  }
  const output = result.outputFiles.find((file) => path.resolve(file.path) === outfile);
  if (!output) throw new Error('esbuild did not return the requested bundle contents.');
  fs.writeFileSync(outfile, output.contents);
  return outfile;
}

async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help || !options.command || options.command === 'help') {
    process.stdout.write(USAGE);
    return;
  }
  if (options.command !== 'build') throw new Error(`Unknown command: ${options.command}\n\n${USAGE}`);
  const output = await build(options);
  process.stdout.write(`Built MemoryPack runtime bundle: ${output}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`memorypack-devtools: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { build, main, parseArgs, readRoutes, validateCodecFiles };
