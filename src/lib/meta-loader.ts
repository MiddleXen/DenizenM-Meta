import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import AdmZip from 'adm-zip';
import {
  AnyMetaObject,
  BaseMetaObject,
  MetaActionObject,
  MetaCommandObject,
  MetaDocsData,
  MetaEventObject,
  MetaLanguageObject,
  MetaMechanismObject,
  MetaObjectTypeObject,
  MetaTagObject,
  SearchableHelpers,
} from './types';
import {
  cleanTag,
  escapeForHTML,
  escapeHtmlAttr,
  escapeQuickSimple,
  ownGet,
  stripMetaLinksToText,
  urlSafe,
} from './util';
import { defaultGuideUrl, rewriteGuideHref } from './companion-url';
import {
  highlight,
  htmlizeSyntax,
  htmlizeTags,
  parseAndEscape,
} from './highlighter';
import { createSeededRng, ExtraDataSets, loadExtraData, suggestExampleFor } from './meta-data';
import {
  getCommandAsyncStatus,
  getTagAsyncStatus,
  getObjectTypeAsyncStatus,
  describeAsyncSafetyMap,
  setAsyncSafetyData,
} from './async-safety';
import { AsyncSafetyCollector, repoFromSourceUrl } from './async-safety-parser';
import { setObjectInheritance } from './object-inheritance';
import { estimateCardFeatures } from './card-height';
import metaSources from '../../meta-sources.json';

const PRIMARY_ROW_RE =
  /(<tr class="table-primary"><td class="td-doc-key">[^<]+<\/td>)<td>(<a\s+id="([^"]*)"\s+href="([^"]*)"(?:\s+data-copy-text="[^"]*")?[^>]*class="doc-anchor-link"[^>]*>[\s\S]*?<\/a>)<\/td>(<\/tr>)/;
const PRE_BLOCK_RE = /<pre><code>([\s\S]*?)<\/code><\/pre>/g;

/**
 * Enhances card HTML with always-visible header link actions and scroll-proof `.pre-wrap` wrappers
 * around `<pre><code>` blocks. Baked at build time by `loadAllMetaDocs`, with a runtime fallback in `meta-store.ts`.
 */
export function enhanceDocCardHtml(rawHtml: string): string {
  let out = rawHtml.trim();

  if (!out.includes('doc-card-actions')) {
    out = out.replace(
      PRIMARY_ROW_RE,
      (_, keyCol: string, anchorHtml: string, idAttr: string, _href: string, rowEnd: string) => {
        const actions = idAttr
          ? `<button type="button" class="doc-action-btn doc-action-link" data-copy-link="${idAttr}" title="Copy direct link to this entry" aria-label="Copy direct link"># Link</button>`
          : '';
        return `${keyCol}<td class="doc-title-cell"><div class="doc-title-row">${anchorHtml}<span class="doc-card-actions">${actions}</span></div></td>${rowEnd}`;
      }
    );
  }

  if (out.includes('<pre>') && !out.includes('pre-wrap')) {
    out = out.replace(PRE_BLOCK_RE, (full, inner: string) => {
      if (!inner || !inner.trim()) return full;
      if (inner.includes('\n')) {
        return `<div class="pre-wrap pre-wrap--multi"><div class="pre-header"><span class="pre-lang">DenizenScript</span><button type="button" class="pre-copy-btn" data-copy-pre="1" title="Copy script snippet" aria-label="Copy script snippet">Copy</button></div><pre><code>${inner}</code></pre></div>`;
      }
      return `<div class="pre-wrap pre-wrap--single"><pre><code>${inner}</code></pre><div class="pre-actions"><button type="button" class="pre-copy-btn" data-copy-pre="1" title="Copy script snippet" aria-label="Copy script snippet">Copy</button></div></div>`;
    });
  }

  return out;
}

// Single list shared with the auto-deploy workflow (scripts/check-sources.mjs).
export const DEFAULT_SOURCES: string[] = process.env.DENIZEN_SOURCES
  ? process.env.DENIZEN_SOURCES.split(',').map((s) => s.trim())
  : metaSources.sources;

const HTML_PREFIX = '<table class="table table-hover"><tbody>\n';
const HTML_SUFFIX = '</tbody></table>\n';

function tableLine(type: string, key: string, content: string, clean: boolean): string {
  if (!content) return '';
  const finalContent = clean ? parseAndEscape(content) : content;
  const rowClass =
    type === 'default'
      ? ''
      : type.startsWith('default ')
      ? type.slice(8)
      : `table-${type}`;
  return `<tr${rowClass ? ` class="${rowClass}"` : ''}><td class="td-doc-key">${key}</td><td>${finalContent}</td></tr>\n`;
}

function formatSourceLink(sourceUrl: string): string {
  if (!sourceUrl.startsWith('https://') && !sourceUrl.startsWith('http://')) {
    return escapeForHTML(sourceUrl);
  }
  const isGitHub = sourceUrl.includes('github.com');
  const safeUrl = urlSafe(sourceUrl);
  const btnText = isGitHub ? 'View on GitHub' : 'View Source';

  return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="source-github-btn">${btnText}</a>`;
}

function addHtmlEndParts(obj: BaseMetaObject): string {
  let res = '';
  if (obj.synonyms && obj.synonyms.length > 0) {
    res += tableLine('default text-muted smaller_text', 'Synonyms (Search Aid)', obj.synonyms.join(', '), true);
  }
  if (obj.group) {
    res += tableLine('default text-muted', 'Group', obj.group, true);
  }
  if (obj.plugin && obj.plugin.toLowerCase() !== 'paper') {
    res += tableLine('warning', 'Requires', obj.plugin, true);
  }
  if (obj.deprecated) {
    res += tableLine('danger', 'Deprecated', obj.deprecated, true);
  }
  if (obj.warnings && obj.warnings.length > 0) {
    res += tableLine('danger', 'Warning(s)', obj.warnings.join('\n'), true);
  }
  if (obj.sourceFile) {
    res += tableLine('secondary', 'Source', formatSourceLink(obj.sourceFile), false);
  }
  res += HTML_SUFFIX;
  return res;
}

export function generateEventExplainer(line: string): string {
  const trimmed = (line || '').trim();
  if (!trimmed) return '';
  const parts = trimmed.split(' ');
  let sb = '';
  let optDepth = 0;

  for (const rawPart of parts) {
    if (!rawPart) continue;
    if (sb.length > 0) sb += ' ';

    let j = 0;
    while (j < rawPart.length) {
      const ch = rawPart[j];
      if (ch === '(') {
        sb += '<span title="Optional input: you can exclude this part if you don\'t need it." class="syntax_optional">(';
        optDepth++;
        j++;
        continue;
      }
      if (ch === ')') {
        if (optDepth > 0) {
          sb += ')</span>';
          optDepth--;
        } else {
          sb += ')';
        }
        j++;
        continue;
      }
      if (ch === '<') {
        const closeIdx = rawPart.indexOf('>', j + 1);
        if (closeIdx !== -1) {
          const innerRaw = rawPart.slice(j + 1, closeIdx);
          const hasQuotes = innerRaw.includes("'");
          const innerEsc = escapeForHTML(hasQuotes ? innerRaw.replace(/'/g, '') : innerRaw);
          const abbrTitle = hasQuotes
            ? 'Fill-in spot for event-specific data'
            : 'Fill-in spot: refer to event documentation';
          sb += `<span title="Fill-in spot: supply a value of the correct type" class="syntax_fillable">&lt;<abbr title="${abbrTitle}" class="syntax_fillable">${innerEsc}</abbr>&gt;</span>`;
          j = closeIdx + 1;
          continue;
        }
        sb += '&lt;';
        j++;
        continue;
      }
      let end = j + 1;
      while (end < rawPart.length && rawPart[end] !== '(' && rawPart[end] !== ')' && rawPart[end] !== '<') {
        end++;
      }
      const chunk = escapeForHTML(rawPart.slice(j, end));
      if (chunk.includes('|')) {
        sb += `<span title="List of options: pick one" class="syntax_list">${chunk}</span>`;
      } else {
        sb += chunk;
      }
      j = end;
    }
  }
  while (optDepth > 0) {
    sb += '</span>';
    optDepth--;
  }
  return `<code class="syntax-code syntax-event-line"><span class="syntax_command">${sb}</span></code>`;
}

export function generateEventSample(line: string, extraData: ExtraDataSets, rng: () => number = Math.random): string {
  let sb = rng() > 0.4 ? 'after' : 'on';
  const parts = line.split(' ');
  for (let i = 0; i < parts.length; i++) {
    let part = parts[i];
    sb += ' ';
    if (part.endsWith(')')) {
      part = part.slice(0, -1);
    }
    if (part.startsWith('(')) {
      if (rng() > 0.5) {
        while (i < parts.length && !parts[i].endsWith(')')) {
          i++;
        }
        continue;
      } else {
        part = part.slice(1);
      }
    }
    if (part.startsWith('<') && part.endsWith('>')) {
      sb += suggestExampleFor(part.slice(1, -1), extraData, rng);
    } else if (part.includes('|')) {
      const options = part.split('|');
      sb += options[Math.floor(rng() * options.length)];
    } else {
      sb += part;
    }
  }
  let text = sb.trim();
  while (text.includes('  ')) {
    text = text.replace('  ', ' ');
  }
  return text + ':';
}

const SAMPLE_INTEGERS = ['1', '2', '3', '4'];
const SAMPLE_DECIMALS = ['1', '1.5', '2', '-1', '0'];

export function parseTagFormat(tag: string): Array<{ text: string; parameter?: string }> {
  let inner = tag.trim();
  if (inner.startsWith('<') && inner.endsWith('>')) {
    inner = inner.slice(1, -1);
  }
  const parts: Array<{ text: string; parameter?: string }> = [];
  let start = 0;
  let brackets = 0;
  let firstBracket = -1;
  let currentText = '';

  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '[') {
      brackets++;
      if (brackets === 1) {
        currentText = inner.slice(start, i).trim();
        firstBracket = i;
      }
    } else if (c === ']') {
      brackets--;
      if (brackets === 0 && firstBracket !== -1) {
        const param = inner.slice(firstBracket + 1, i);
        parts.push({ text: currentText, parameter: param });
        start = i + 1;
        firstBracket = -1;
        currentText = '';
      }
    } else if (c === '.' && brackets === 0) {
      if (start < i) {
        parts.push({ text: inner.slice(start, i).trim() });
      }
      start = i + 1;
    }
  }
  if (start < inner.length) {
    parts.push({ text: inner.slice(start).trim() });
  }
  return parts;
}

function examplifyTag(tag: string, returns: string, returnType?: MetaObjectTypeObject, rng: () => number = Math.random): string {
  const retLow = (returns || '').toLowerCase();
  switch (retLow) {
    case 'elementtag':
      return `- narrate ${tag}`;
    case 'objecttag':
      return `- narrate "debug - the object is: ${tag}"`;
    case 'elementtag(boolean)':
      return `- if ${tag}:\n    - narrate "it was true!"\n- else:\n    - narrate "it was false!"`;
    case 'elementtag(number)':
      return `- narrate "the number value is ${tag}"`;
    case 'elementtag(decimal)':
      return `- narrate "the decimal value is ${tag}"`;
  }
  if (returnType && returnType.generatedReturnUsageExample && returnType.generatedReturnUsageExample.length > 0) {
    // Always the first @ExampleForReturns: authors list the main use first (EntityTag: "- kill"), while later ones can be
    // wrong for the generated value (EntityTag's "- remove" on a <player>). The original meta site picks one at random.
    return returnType.generatedReturnUsageExample[0].replace(/%VALUE%/g, tag);
  }
  return `- narrate ${tag}`;
}

export function generateTagExample(
  tag: MetaTagObject,
  objectTypes: Record<string, MetaObjectTypeObject>,
  rng: () => number = Math.random
): string | null {
  const parts = tag.parsedFormatParts || parseTagFormat(tag.tagFull);
  if (parts.length > 2 || parts.length === 0) {
    return null;
  }
  const baseTypeObj = ownGet(objectTypes, tag.beforeDot.toLowerCase());
  let baseText: string;
  if (!baseTypeObj) {
    baseText = parts[0].text;
  } else if (baseTypeObj.generatedExampleTagBase) {
    baseText = baseTypeObj.generatedExampleTagBase;
  } else {
    return null;
  }

  const returnTypeObj = ownGet(objectTypes, (tag.returns || '').toLowerCase().split('(')[0]);

  const lastPart = parts[parts.length - 1];
  const requiresParam = parts.length === 1 ? tag.requiresParam : (lastPart.parameter !== undefined && !lastPart.parameter.endsWith(')'));

  if (!requiresParam) {
    if (parts.length === 1) {
      return examplifyTag(`<${baseText}>`, tag.returns, returnTypeObj, rng);
    }
    return examplifyTag(`<${baseText}.${parts[1].text}>`, tag.returns, returnTypeObj, rng);
  }

  const paramLabel = lastPart.parameter || '';
  let param: string | null = null;
  if (paramLabel === '<#>') {
    param = SAMPLE_INTEGERS[Math.floor(rng() * SAMPLE_INTEGERS.length)];
  } else if (paramLabel === '<#.#>') {
    param = SAMPLE_DECIMALS[Math.floor(rng() * SAMPLE_DECIMALS.length)];
  } else {
    const cleanParam = paramLabel.toLowerCase().replace(/[<>().,]/g, '');
    const inputType = ownGet(objectTypes, cleanParam) || ownGet(objectTypes, cleanParam + 'tag');
    if (!inputType || !inputType.exampleValues || inputType.exampleValues.length === 0) {
      return null;
    }
    param = inputType.exampleValues[Math.floor(rng() * inputType.exampleValues.length)];
  }

  if (parts.length === 1) {
    return examplifyTag(`<${baseText}[${param}]>`, tag.returns, returnTypeObj, rng);
  }
  return examplifyTag(`<${baseText}.${parts[1].text}[${param}]>`, tag.returns, returnTypeObj, rng);
}

export function generateMechanismExample(
  mech: MetaMechanismObject,
  objectTypes: Record<string, MetaObjectTypeObject>,
  rng: () => number = Math.random
): string | null {
  const baseObjType = ownGet(objectTypes, mech.mechObject.toLowerCase());
  if (!baseObjType || !baseObjType.generatedExampleAdjust) {
    return null;
  }
  const input = (mech.input || '').toLowerCase();
  if (input === 'none') {
    return `- adjust ${baseObjType.generatedExampleAdjust} ${mech.mechName}`;
  }
  let paramSet: string[] | null = null;
  if (input === 'elementtag(boolean)') {
    paramSet = ['true', 'false'];
  } else if (input === 'elementtag(number)') {
    paramSet = SAMPLE_INTEGERS;
  } else if (input === 'elementtag(decimal)') {
    paramSet = SAMPLE_DECIMALS;
  } else {
    const inputBase = input.split('(')[0].trim();
    const inputObjType = ownGet(objectTypes, input) || ownGet(objectTypes, inputBase) || ownGet(objectTypes, inputBase + 'tag');
    if (inputObjType && inputObjType.exampleValues && inputObjType.exampleValues.length > 0) {
      paramSet = inputObjType.exampleValues;
    }
  }

  if (!paramSet || paramSet.length === 0) {
    return null;
  }
  const chosenParam = paramSet[Math.floor(rng() * paramSet.length)];
  return `- adjust ${baseObjType.generatedExampleAdjust} ${mech.mechName}:${chosenParam}`;
}

function getCorrectURL(webSource: string, file: string, line: number): string {
  if (webSource.startsWith('https://github')) {
    const base = webSource.slice(0, -'.zip'.length).replace('/archive/', '/blob/');
    const slash = file.indexOf('/');
    const cleanFile = slash === -1 ? file : file.slice(slash + 1);
    return `${base}/${cleanFile}#L${line}`;
  }
  return `Web source ${webSource} file ${file} line ${line}`;
}

const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024; // 50 MiB per upstream source zip
const MAX_JAVA_ENTRY_BYTES = 5 * 1024 * 1024; // 5 MiB per extracted .java file
const MAX_TOTAL_EXTRACTED_BYTES = 150 * 1024 * 1024; // 150 MiB total extracted per archive

async function readBoundedResponseBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(res.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Response exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  if (!res.body) {
    return Buffer.alloc(0);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Response stream exceeded maximum allowed size (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function downloadFile(url: string, destPath: string, forceDownload = false): Promise<Buffer> {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!forceDownload && fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath);
    // Cache for at most 5 minutes when not forcing reload
    if (Date.now() - stat.mtimeMs < 5 * 60 * 1000 && stat.size > 1000) {
      return fs.readFileSync(destPath);
    }
  }
  console.log(`Downloading fresh source from ${url}...`);
  let res: Response | null = null;
  let lastFetchErr: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      res = await fetch(url, {
        headers: {
          'User-Agent': 'DenizenMetaScanner/1.0',
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (res.ok || attempt === 2 || (res.status < 500 && res.status !== 429)) {
        break;
      }
      lastFetchErr = new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
    } catch (err) {
      lastFetchErr = err;
      if (attempt === 2) {
        if (!forceDownload && fs.existsSync(destPath)) {
          console.warn(`Download failed for ${url}, using fallback cached zip.`);
          return fs.readFileSync(destPath);
        }
        throw err;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!res || !res.ok) {
    if (!forceDownload && fs.existsSync(destPath)) {
      console.warn(`Download failed for ${url} (${res?.status ?? 'network error'}), using fallback cached zip.`);
      return fs.readFileSync(destPath);
    }
    throw lastFetchErr instanceof Error ? lastFetchErr : new Error(`Failed to download ${url}: ${res?.status} ${res?.statusText}`);
  }
  const buf = await readBoundedResponseBuffer(res, MAX_ARCHIVE_BYTES);
  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
  return buf;
}

export function parseRawMetaBlocks(
  zipBuffer: Buffer,
  sourceUrl: string,
  visitJavaFile?: (content: string) => void
): Array<{ type: string; url: string; pairs: Array<[string, string]> }> {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();
  const results: Array<{ type: string; url: string; pairs: Array<[string, string]> }> = [];
  let totalExtractedBytes = 0;

  for (const entry of entries) {
    if (!entry.entryName.endsWith('.java')) continue;
    if (entry.header.size > MAX_JAVA_ENTRY_BYTES) {
      console.warn(`Skipping oversized archive entry (${entry.entryName}: ${entry.header.size} bytes)`);
      continue;
    }
    const rawData = entry.getData();
    if (rawData.byteLength > MAX_JAVA_ENTRY_BYTES) {
      console.warn(`Skipping oversized decompressed entry (${entry.entryName}: ${rawData.byteLength} bytes)`);
      continue;
    }
    totalExtractedBytes += rawData.byteLength;
    if (totalExtractedBytes > MAX_TOTAL_EXTRACTED_BYTES) {
      throw new Error(`Archive ${sourceUrl} exceeded maximum extracted size budget`);
    }
    const content = rawData.toString('utf8');
    visitJavaFile?.(content);
    const lines = content.split('\n');

    let inMeta = false;
    let metaType = '';
    let startLine = 0;
    let curKey: string | null = null;
    let curVal: string | null = null;
    let pairs: Array<[string, string]> = [];

    const flushBlock = (allowStub: boolean) => {
      if (curKey !== null && curVal !== null) {
        pairs.push([curKey.toLowerCase(), curVal.trim()]);
      }
      // Discard incomplete shorthand stubs (e.g. "// <--[tag] // @attribute ... // ..." followed by Java code without "-->")
      const isStubOnly =
        !allowStub &&
        pairs.length <= 1 &&
        pairs.every(([k, v]) => (k === 'attribute' || k === 'name') && /(?:^|\n)\.{3}$/.test(v));
      if (pairs.length > 0 && !isStubOnly) {
        results.push({
          type: metaType,
          url: getCorrectURL(sourceUrl, entry.entryName, startLine),
          pairs,
        });
      }
      inMeta = false;
      metaType = '';
      pairs = [];
      curKey = null;
      curVal = null;
    };

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i].replace(/\r/g, '');
      const trimmedStart = rawLine.trimStart();
      if (!trimmedStart.startsWith('//')) {
        // Keep blank lines inside multi-line comment blocks, but close/abort if actual Java code resumes.
        if (inMeta && trimmedStart !== '') {
          flushBlock(false);
        }
        continue;
      }
      // Strip '//' or '// ', but PRESERVE all subsequent spaces (indentation)
      const line = trimmedStart.length === 2 ? '' : (trimmedStart.startsWith('// ') ? trimmedStart.slice(3) : trimmedStart.slice(2));

      const trimmedLine = line.trim();
      if (trimmedLine.startsWith('<--[') && trimmedLine.endsWith(']')) {
        if (inMeta) {
          flushBlock(false);
        }
        inMeta = true;
        metaType = trimmedLine.slice(4, -1).toLowerCase();
        startLine = i + 1;
        pairs = [];
        curKey = null;
        curVal = null;
      } else if (inMeta) {
        if (trimmedLine === '-->') {
          flushBlock(true);
        } else if (trimmedLine.startsWith('@')) {
          if (curKey !== null && curVal !== null) {
            pairs.push([curKey.toLowerCase(), curVal.trim()]);
          }
          const wsMatch = /[ \t]/.exec(trimmedLine);
          if (!wsMatch) {
            curKey = trimmedLine.slice(1);
            curVal = '';
            if (curKey.toLowerCase() === 'end_meta') {
              flushBlock(true);
            }
          } else {
            const wsIdx = wsMatch.index;
            curKey = trimmedLine.slice(1, wsIdx);
            const keyToken = '@' + curKey;
            const keyIndex = line.indexOf(keyToken);
            curVal = keyIndex !== -1 ? line.slice(keyIndex + keyToken.length + 1) : trimmedLine.slice(wsIdx + 1);
          }
        } else {
          if (curVal !== null) {
            curVal += '\n' + line;
          }
        }
      }
    }

    if (inMeta) {
      flushBlock(true);
    }
  }

  return results;
}

export function buildSearchables(obj: BaseMetaObject): SearchableHelpers {
  const perfectMatches: string[] = [obj.cleanName, obj.name];
  const synonyms: string[] = [...(obj.synonyms || [])];
  const strongs: string[] = [];
  if (obj.group) strongs.push(obj.group);
  const decents: string[] = [...(obj.warnings || [])];
  const backups: string[] = [];
  if (obj.sourceFile) backups.push(obj.sourceFile);

  if (obj.type === 'Command') {
    const cmd = obj as MetaCommandObject;
    if (cmd.short) strongs.push(cmd.short);
    if (cmd.description) decents.push(cmd.description);
    if (cmd.usages) backups.push(...cmd.usages);
    if (cmd.syntax) {
      backups.push(cmd.syntax);
      if (cmd.syntax.toLowerCase().includes('(async)')) {
        synonyms.push('async');
      }
    }
    if (cmd.guide) backups.push(cmd.guide);
    const asyncInfo = getCommandAsyncStatus(cmd.name);
    if (asyncInfo.runsAsync || asyncInfo.deferrable) {
      if (!synonyms.includes('async')) synonyms.push('async');
      if (!synonyms.includes('async-safe')) synonyms.push('async-safe');
      if (!synonyms.includes('asyncsafe')) synonyms.push('asyncsafe');
      if (!synonyms.includes('off-thread')) synonyms.push('off-thread');
      strongs.push(asyncInfo.descriptionText);
    }
  } else if (obj.type === 'Tag') {
    const tag = obj as MetaTagObject;
    if (tag.beforeDot && tag.beforeDot.toLowerCase().endsWith('tag')) {
      const untaggedPrefix = tag.beforeDot.slice(0, -'tag'.length);
      const untaggedFull = untaggedPrefix + '.' + tag.afterDotCleaned;
      perfectMatches.push(untaggedFull);
      perfectMatches.push('<' + untaggedFull + '>');
      synonyms.push(untaggedPrefix);
    }
    const tagAsync = getTagAsyncStatus(tag.cleanedName || tag.cleanName, tag.beforeDot, tag.afterDotCleaned, tag.sourceFile);
    if (tagAsync.isSafe) {
      if (!synonyms.includes('async')) synonyms.push('async');
      if (!synonyms.includes('async-safe')) synonyms.push('async-safe');
      if (!synonyms.includes('asyncsafe')) synonyms.push('asyncsafe');
      if (!synonyms.includes('off-thread')) synonyms.push('off-thread');
      strongs.push(tagAsync.descriptionText);
    }
    if (tag.description) decents.push(tag.description);
    if (tag.mechanism) backups.push(tag.mechanism);
    if (tag.returns) backups.push(tag.returns);
  } else if (obj.type === 'Event') {
    const evt = obj as MetaEventObject;
    if (evt.events) perfectMatches.push(...evt.events);
    if (evt.triggers) strongs.push(evt.triggers);
    if (evt.context) decents.push(...evt.context);
    if (evt.determinations) decents.push(...evt.determinations);
    if (evt.npc) backups.push('NPC: ' + evt.npc);
    if (evt.player) backups.push('Player: ' + evt.player);
  } else if (obj.type === 'Mechanism') {
    const mech = obj as MetaMechanismObject;
    if (mech.mechName) perfectMatches.push(mech.mechName);
    if (mech.mechObject && mech.mechObject.toLowerCase().endsWith('tag')) {
      const untaggedPrefix = mech.mechObject.slice(0, -'tag'.length);
      perfectMatches.push(untaggedPrefix + '.' + mech.mechName);
      synonyms.push(untaggedPrefix);
    }
    if (mech.mechObject) strongs.push(mech.mechObject);
    if (mech.input) decents.push(mech.input);
    if (mech.description) decents.push(mech.description);
    if (mech.tags) backups.push(...mech.tags);
  } else if (obj.type === 'Action') {
    const act = obj as MetaActionObject;
    if (act.actions) perfectMatches.push(...act.actions);
    if (act.triggers) strongs.push(act.triggers);
    if (act.context) decents.push(...act.context);
    if (act.determinations) decents.push(...act.determinations);
  } else if (obj.type === 'Language') {
    const lang = obj as MetaLanguageObject;
    if (lang.description) decents.push(lang.description);
  } else if (obj.type === 'ObjectType') {
    const ot = obj as MetaObjectTypeObject;
    if (ot.prefix) strongs.push(ot.prefix);
    if (ot.description) decents.push(ot.description);
    if (ot.format) backups.push(ot.format);
    const otAsync = getObjectTypeAsyncStatus(ot.typeName || ot.cleanName, ot.sourceFile);
    if (otAsync.isFullSafe || otAsync.isPartial) {
      if (!synonyms.includes('async')) synonyms.push('async');
      if (!synonyms.includes('async-safe')) synonyms.push('async-safe');
      strongs.push(otAsync.descriptionText);
    }
  }

  const cleanList = (list: string[]) =>
    list
      .filter((s) => s && typeof s === 'string')
      .map((s) => s.toLowerCase());

  return {
    perfectMatches: cleanList(perfectMatches),
    synonyms: cleanList(synonyms),
    strongs: cleanList(strongs),
    decents: cleanList(decents),
    backups: cleanList(backups),
  };
}

interface SearchIndex {
  pm: string;
  sy: string;
  st: string;
  de: string;
  ba: string;
  core: string;
  all: string;
}

const SEARCH_INDEX_KEY = Symbol.for('denizenm.searchIndexCache');
type GlobalWithSearchIndex = typeof globalThis & { [SEARCH_INDEX_KEY]?: WeakMap<SearchableHelpers, SearchIndex> };

function getSearchIndexCache(): WeakMap<SearchableHelpers, SearchIndex> {
  const g = globalThis as GlobalWithSearchIndex;
  if (!g[SEARCH_INDEX_KEY]) {
    g[SEARCH_INDEX_KEY] = new WeakMap<SearchableHelpers, SearchIndex>();
  }
  return g[SEARCH_INDEX_KEY]!;
}

function getSearchIndex(helpers: SearchableHelpers): SearchIndex {
  const searchIndexCache = getSearchIndexCache();
  let idx = searchIndexCache.get(helpers);
  if (!idx) {
    const pm = helpers.perfectMatches.join('\0');
    const sy = helpers.synonyms.join('\0');
    const st = helpers.strongs.join('\0');
    const de = helpers.decents.join('\0');
    const ba = helpers.backups.join('\0');
    const core = `${pm}\0${sy}\0${st}\0${de}`;
    const all = ba ? `${core}\0${ba}` : core;
    idx = { pm, sy, st, de, ba, core, all };
    searchIndexCache.set(helpers, idx);
  }
  return idx;
}

function joinedHasAllWords(joined: string, words: string[]): boolean {
  // Check longest word first when 2-4 words (usually rarest token -> fastest rejection)
  const len = words.length;
  if (len === 2) {
    if (words[1].length > words[0].length) {
      return joined.indexOf(words[1]) !== -1 && joined.indexOf(words[0]) !== -1;
    }
    return joined.indexOf(words[0]) !== -1 && joined.indexOf(words[1]) !== -1;
  }
  for (let w = 0; w < len; w++) {
    if (joined.indexOf(words[w]) === -1) return false;
  }
  return true;
}

function checkSearchList(list: string[], q: string, val: number): number {
  let partial = false;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s === q) return val;
    if (!partial && s.includes(q)) partial = true;
  }
  return partial ? val - 1 : 0;
}

function listHasAllWordsInOne(list: string[], words: string[], val: number): number {
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    let all = true;
    for (let w = 0; w < words.length; w++) {
      if (!s.includes(words[w])) {
        all = false;
        break;
      }
    }
    if (all) return val;
  }
  return 0;
}

function listContainsWord(list: string[], word: string): boolean {
  for (let i = 0; i < list.length; i++) {
    if (list[i].includes(word)) return true;
  }
  return false;
}

export function getMatchQuality(helpers: SearchableHelpers, query: string, precomputedWords?: string[]): number {
  if (!query) return 0;
  const q = precomputedWords ? query : query.toLowerCase().trim();
  if (!q) return 0;

  // Fast SIMD-friendly indexOf path (strictly guarded against NUL separator in query)
  if (q.indexOf('\0') === -1) {
    const idx = getSearchIndex(helpers);
    if (idx.all.indexOf(q) !== -1) {
      if (idx.pm.indexOf(q) !== -1) return helpers.perfectMatches.includes(q) ? 10 : 9;
      if (idx.sy.indexOf(q) !== -1) return helpers.synonyms.includes(q) ? 8 : 7;
      if (idx.st.indexOf(q) !== -1) return helpers.strongs.includes(q) ? 6 : 5;
      if (idx.de.indexOf(q) !== -1) return helpers.decents.includes(q) ? 4 : 3;
      return helpers.backups.includes(q) ? 2 : 1;
    }

    const rawWords = precomputedWords ?? q.split(/\s+/).filter(Boolean);
    const words = rawWords.length > 16 ? rawWords.slice(0, 16) : rawWords;
    if (words.length <= 1) return 0;

    if (!joinedHasAllWords(idx.core, words)) return 0;

    if (idx.pm && joinedHasAllWords(idx.pm, words)) {
      const score = listHasAllWordsInOne(helpers.perfectMatches, words, 9);
      if (score > 0) return score;
    }
    if (idx.sy && joinedHasAllWords(idx.sy, words)) {
      const score = listHasAllWordsInOne(helpers.synonyms, words, 7);
      if (score > 0) return score;
    }
    if (idx.st && joinedHasAllWords(idx.st, words)) {
      const score = listHasAllWordsInOne(helpers.strongs, words, 5);
      if (score > 0) return score;
    }

    // Every word is already verified to exist in idx.core (perfectMatches | synonyms | strongs | decents).
    if (idx.pm) {
      for (let w = 0; w < words.length; w++) {
        if (idx.pm.indexOf(words[w]) !== -1) return 7;
      }
    }
    return 4;
  }

  let score = checkSearchList(helpers.perfectMatches, q, 10);
  if (score > 0) return score;

  score = checkSearchList(helpers.synonyms, q, 8);
  if (score > 0) return score;

  score = checkSearchList(helpers.strongs, q, 6);
  if (score > 0) return score;

  score = checkSearchList(helpers.decents, q, 4);
  if (score > 0) return score;

  score = checkSearchList(helpers.backups, q, 2);
  if (score > 0) return score;

  // Multi-word token search (e.g. "item containers" matches "item script containers")
  const rawWords = precomputedWords ?? q.split(/\s+/).filter(Boolean);
  const words = rawWords.length > 16 ? rawWords.slice(0, 16) : rawWords;
  if (words.length > 1) {
    // Helpers are already lowercased by cleanList at build time.
    score = listHasAllWordsInOne(helpers.perfectMatches, words, 9);
    if (score > 0) return score;

    score = listHasAllWordsInOne(helpers.synonyms, words, 7);
    if (score > 0) return score;

    score = listHasAllWordsInOne(helpers.strongs, words, 5);
    if (score > 0) return score;

    // Check if every word matches across combined metadata (name, synonyms, strongs, decents) without string allocation
    let allFound = true;
    let hasTitleWord = false;
    for (let w = 0; w < words.length; w++) {
      const word = words[w];
      if (listContainsWord(helpers.perfectMatches, word)) {
        hasTitleWord = true;
        continue;
      }
      if (
        listContainsWord(helpers.synonyms, word) ||
        listContainsWord(helpers.strongs, word) ||
        listContainsWord(helpers.decents, word)
      ) {
        continue;
      }
      allFound = false;
      break;
    }
    if (allFound) {
      return hasTitleWord ? 7 : 4;
    }
  }

  return 0;
}

export async function loadAllMetaDocs(
  sources: string[] = DEFAULT_SOURCES,
  forceDownload = false,
  options?: { failOnPartialError?: boolean }
): Promise<MetaDocsData> {
  const extraData = loadExtraData();
  const cacheDir = path.join(process.cwd(), 'cache');

  const rawBlocks: Array<{ type: string; url: string; pairs: Array<[string, string]> }> = [];
  const loadErrors: string[] = [];
  const asyncCollector = new AsyncSafetyCollector();
  const sourceCommits: Record<string, string> = {};

  const downloaded = await Promise.all(
    sources.map(async (src) => {
      try {
        const hash = crypto.createHash('md5').update(src).digest('hex').slice(0, 10);
        const fileName = `${path.basename(src).replace('.zip', '')}-${hash}.zip`;
        const cachePath = path.join(cacheDir, fileName);
        const zipBuf = await downloadFile(src, cachePath, forceDownload);
        return { src, zipBuf, err: null as unknown };
      } catch (err) {
        return { src, zipBuf: null as Buffer | null, err };
      }
    })
  );

  for (const { src, zipBuf, err } of downloaded) {
    try {
      if (err || !zipBuf) throw err || new Error('Empty archive buffer');
      // GitHub stores the archived commit's SHA as the zip comment.
      const commit = new AdmZip(zipBuf).getZipComment().trim();
      if (/^[0-9a-f]{40}$/.test(commit)) sourceCommits[src] = commit;
      const repo = repoFromSourceUrl(src);
      const parsed = parseRawMetaBlocks(zipBuf, src, (content) => asyncCollector.visitJavaFile(content, repo));
      rawBlocks.push(...parsed);
    } catch (e: any) {
      console.error(`Error loading source ${src}:`, e);
      loadErrors.push(`Source download error ${src}: ${e.message}`);
      if (options?.failOnPartialError) {
        throw new Error(`Partial upstream load failure (${loadErrors.join('; ')}); keeping existing dataset.`);
      }
    }
  }

  if (rawBlocks.length === 0 && loadErrors.length > 0) {
    throw new Error(`Failed to load meta documentation from upstream sources (${loadErrors.join('; ')}); keeping existing dataset.`);
  }

  // Async-safety badges, filters and search keywords below all read this, so it must be applied first.
  const asyncSafety = asyncCollector.result();
  if (!asyncSafety) {
    console.warn('No async-safety markings found in the sources; using the built-in fallback table.');
  }
  setAsyncSafetyData(asyncSafety);

  const commands: Record<string, MetaCommandObject> = {};
  const tags: Record<string, MetaTagObject> = {};
  const events: Record<string, MetaEventObject> = {};
  const mechanisms: Record<string, MetaMechanismObject> = {};
  const actions: Record<string, MetaActionObject> = {};
  const languages: Record<string, MetaLanguageObject> = {};
  const objectTypes: Record<string, MetaObjectTypeObject> = {};

  const extensions: Array<{
    targetType: string;
    targetName: string;
    name: string;
    includeExisting: boolean;
    pairs: Array<[string, string]>;
  }> = [];

  for (const block of rawBlocks) {
    const map = new Map<string, string[]>();
    for (const [k, v] of block.pairs) {
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(v);
    }

    const getFirst = (k: string) => map.get(k)?.[0] || '';
    const getAll = (k: string) => map.get(k) || [];

    const baseObj = {
      group: getFirst('group') || '',
      synonyms: getAll('synonyms').flatMap((s) => s.split(',').map((x) => x.trim().toLowerCase())).filter(Boolean),
      warnings: getAll('warning'),
      plugin: (() => {
        const p = getFirst('plugin');
        return p && p.trim().toLowerCase() !== 'paper' ? p.trim() : undefined;
      })(),
      deprecated: getFirst('deprecated') || undefined,
      guide: getFirst('guide') || undefined,
      sourceFile: block.url,
      rawValues: Object.fromEntries(Array.from(map.entries(), ([k, v]) => [k, [...v]])),
      searchHelper: { perfectMatches: [], synonyms: [], strongs: [], decents: [], backups: [] },
      htmlContent: '',
      groupingString: '',
    };

    switch (block.type) {
      case 'command': {
        const name = getFirst('name');
        if (!name) break;
        const clean = name.toLowerCase();
        const syntax = getFirst('syntax');
        const short = getFirst('short');
        const desc = getFirst('description');
        const cmdTags = getAll('tags').flatMap((s) => s.split('\n')).filter(Boolean);
        const usages = getAll('usage');
        const guide = getFirst('guide') || undefined;

        const cmdObj: MetaCommandObject = {
          ...baseObj,
          type: 'Command',
          name,
          cleanName: clean,
          searchName: name,
          commandName: name,
          required: parseInt(getFirst('required')) || 0,
          maximum: parseInt(getFirst('maximum')) || 999999,
          syntax,
          short,
          description: desc,
          tags: cmdTags,
          usages,
          guide,
          groupingString: baseObj.group || 'Commands',
        };
        commands[clean] = cmdObj;
        break;
      }

      case 'tag': {
        const tagFull = getFirst('attribute');
        if (!tagFull) break;
        const cleaned = cleanTag(tagFull);
        const clean = cleaned.toLowerCase();
        const beforeDot = cleaned.includes('.') && !cleaned.startsWith('&') ? cleaned.slice(0, cleaned.indexOf('.')) : 'Base';
        const afterDotCleaned = clean.includes('.') ? clean.slice(clean.indexOf('.') + 1) : clean;
        const returns = getFirst('returns');
        const desc = getFirst('description');
        const mechValues = getAll('mechanism').map((s) => s.trim()).filter(Boolean);
        const mech = mechValues.length > 0 ? mechValues.join('\n') : undefined;
        const tagExamples = getAll('example');
        const parsedFormatParts = parseTagFormat(tagFull);
        const firstPart = parsedFormatParts.length === 1 ? parsedFormatParts[0] : parsedFormatParts[1];
        const allowsParam = firstPart ? firstPart.parameter !== undefined : false;
        const requiresParam = allowsParam && !firstPart.parameter!.endsWith(')');

        const tagObj: MetaTagObject = {
          ...baseObj,
          type: 'Tag',
          name: tagFull,
          cleanName: clean,
          searchName: tagFull,
          tagFull,
          cleanedName: clean,
          beforeDot,
          afterDotCleaned,
          returns,
          description: desc,
          mechanism: mech,
          examples: tagExamples,
          allowsParam,
          requiresParam,
          parsedFormatParts,
          groupingString: beforeDot,
        };
        tags[clean] = tagObj;
        break;
      }

      case 'event': {
        const evtLines = getAll('events').flatMap((s) => s.split('\n')).filter(Boolean);
        if (evtLines.length === 0) break;
        const name = evtLines[0];
        const clean = name.toLowerCase().replace(/[<>'()]/g, '');
        const triggers = getFirst('triggers');
        const context = getAll('context').flatMap((s) => s.split('\n')).filter(Boolean);
        const determinations = getAll('determine').flatMap((s) => s.split('\n')).filter(Boolean);
        const switches: string[] = [];
        const switchNames: string[] = [];
        for (const sw of getAll('switch')) {
          for (const s of sw.split('\n').filter(Boolean)) {
            switches.push(s);
            const swName = s.split(' ')[0].split(':')[0].toLowerCase();
            switchNames.push(swName);
          }
        }

        const evtObj: MetaEventObject = {
          ...baseObj,
          type: 'Event',
          name,
          cleanName: clean,
          searchName: clean,
          events: evtLines,
          cleanEvents: evtLines.map((s) => s.toLowerCase().replace(/[<>'()]/g, '')),
          overlyCleanedEvents: evtLines.map((s) => s.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[<>'()]/g, '').trim()),
          triggers,
          context,
          determinations,
          player: getFirst('player') || undefined,
          npc: getFirst('npc') || undefined,
          cancellable: getFirst('cancellable').trim().toLowerCase() === 'true',
          hasLocation: getFirst('location').trim().toLowerCase() === 'true',
          examples: getAll('example'),
          switches,
          switchNames,
          groupingString: baseObj.group || 'Events',
        };
        events[clean] = evtObj;
        break;
      }

      case 'mechanism': {
        const mechObjName = getFirst('object');
        const mechName = getFirst('name');
        if (!mechObjName || !mechName) break;
        const fullName = `${mechObjName}.${mechName}`;
        const clean = fullName.toLowerCase();
        const input = getFirst('input');
        const desc = getFirst('description');
        const mechTags = getAll('tags').flatMap((s) => s.split('\n')).filter(Boolean);
        const mechExamples = getAll('example');

        const mechObj: MetaMechanismObject = {
          ...baseObj,
          type: 'Mechanism',
          name: fullName,
          cleanName: clean,
          searchName: fullName,
          fullName,
          mechObject: mechObjName,
          mechName,
          input,
          description: desc,
          tags: mechTags,
          examples: mechExamples,
          groupingString: `${mechObjName} Mechanisms`,
        };
        mechanisms[clean] = mechObj;
        break;
      }

      case 'property': {
        const propObj = getFirst('object');
        const propName = getFirst('name');
        if (!propObj || !propName) break;
        const fullName = `${propObj}.${propName}`;
        const input = getFirst('input');
        const desc = getFirst('description');
        const tagDescExtra = getAll('tag').filter(Boolean).join('\n');
        const mechDescExtra = getAll('mechanism').filter(Boolean).join('\n');
        const sharedExamples = getAll('example');
        const tagExamples = [...sharedExamples, ...getAll('tag-example')];
        const mechExamples = [...sharedExamples, ...getAll('mechanism-example')];
        const propGroup = baseObj.group || 'Properties';
        const asTag = `<${fullName}>`;
        const cleanedTagStr = cleanTag(asTag);
        const clean = cleanedTagStr.toLowerCase();
        const beforeDot = cleanedTagStr.includes('.') ? cleanedTagStr.slice(0, cleanedTagStr.indexOf('.')) : propObj;
        const afterDot = clean.includes('.') ? clean.slice(clean.indexOf('.') + 1) : propName.toLowerCase();
        const hasControls = desc.startsWith('Controls');
        const cleanedDesc = hasControls ? desc.slice('Controls'.length) : desc;

        // Auto Mechanism (cloned arrays/maps so extensions targeting this property don't cross-mutate Tag & Mechanism)
        const mechClean = fullName.toLowerCase();
        const mechObj: MetaMechanismObject = {
          ...baseObj,
          synonyms: [...baseObj.synonyms],
          warnings: [...baseObj.warnings],
          rawValues: Object.fromEntries(Object.entries(baseObj.rawValues).map(([k, v]) => [k, [...v]])),
          searchHelper: { perfectMatches: [], synonyms: [], strongs: [], decents: [], backups: [] },
          group: propGroup,
          type: 'Mechanism',
          name: fullName,
          cleanName: mechClean,
          searchName: fullName,
          fullName,
          mechObject: propObj,
          mechName: propName,
          input,
          description: `(Property) ${hasControls ? 'Sets' : ''}${cleanedDesc}${mechDescExtra ? '\n' + mechDescExtra : ''}`,
          tags: [asTag],
          examples: mechExamples,
          groupingString: `${propObj} Mechanisms`,
        };
        mechanisms[mechClean] = mechObj;

        // Auto Tag
        const tagObj: MetaTagObject = {
          ...baseObj,
          synonyms: [...baseObj.synonyms],
          warnings: [...baseObj.warnings],
          rawValues: Object.fromEntries(Object.entries(baseObj.rawValues).map(([k, v]) => [k, [...v]])),
          searchHelper: { perfectMatches: [], synonyms: [], strongs: [], decents: [], backups: [] },
          group: propGroup,
          type: 'Tag',
          name: asTag,
          cleanName: clean,
          searchName: asTag,
          tagFull: asTag,
          cleanedName: clean,
          beforeDot,
          afterDotCleaned: afterDot,
          returns: input,
          description: `(Property) ${hasControls ? 'Returns' : ''}${cleanedDesc}${tagDescExtra ? '\n' + tagDescExtra : ''}`,
          mechanism: fullName,
          examples: tagExamples,
          allowsParam: false,
          requiresParam: false,
          parsedFormatParts: parseTagFormat(asTag),
          groupingString: beforeDot,
        };
        tags[clean] = tagObj;
        break;
      }

      case 'action': {
        const actionLines = getAll('actions').flatMap((s) => s.split('\n')).filter(Boolean);
        if (actionLines.length === 0) break;
        const name = actionLines[0];
        const clean = name.toLowerCase();
        const triggers = getFirst('triggers');
        const context = getAll('context').flatMap((s) => s.split('\n')).filter(Boolean);
        const determinations = getAll('determine').flatMap((s) => s.split('\n')).filter(Boolean);
        const actionExamples = getAll('example');

        const actObj: MetaActionObject = {
          ...baseObj,
          type: 'Action',
          name,
          cleanName: clean,
          searchName: name,
          actions: actionLines,
          cleanActions: actionLines.map((s) => s.toLowerCase()),
          triggers,
          context,
          determinations,
          examples: actionExamples.length > 0 ? actionExamples : undefined,
          groupingString: 'NPC Actions',
        };
        actions[clean] = actObj;
        break;
      }

      case 'language': {
        const name = getFirst('name');
        if (!name) break;
        const clean = name.toLowerCase();
        const desc = getFirst('description');

        const langObj: MetaLanguageObject = {
          ...baseObj,
          type: 'Language',
          name,
          cleanName: clean,
          searchName: name,
          langName: name,
          description: desc,
          groupingString: baseObj.group || 'Language',
        };
        languages[clean] = langObj;
        break;
      }

      case 'objecttype': {
        const name = getFirst('name');
        if (!name) break;
        const clean = name.toLowerCase();
        const prefix = getFirst('prefix').toLowerCase();
        const baseTypeName = getFirst('base');
        const format = getFirst('format');
        const desc = getFirst('description');
        const implementsNames = getFirst('implements').replace(/ /g, '').split(',').filter(Boolean);
        const exampleValues = getFirst('examplevalues').replace(/ /g, '').split(',').filter(Boolean);

        const otObj: MetaObjectTypeObject = {
          ...baseObj,
          type: 'ObjectType',
          name,
          cleanName: clean,
          searchName: name,
          typeName: name,
          prefix,
          baseTypeName,
          format,
          description: desc,
          implementsNames,
          exampleValues,
          generatedExampleTagBase: getFirst('exampletagbase') || undefined,
          generatedExampleAdjust: getFirst('exampleadjustobject') || (getFirst('exampletagbase') ? `<${getFirst('exampletagbase')}>` : undefined),
          generatedReturnUsageExample: getAll('exampleforreturns'),
          matchable: getFirst('matchable') || undefined,
          groupingString: format === 'N/A' ? 'Pseudo ObjectType' : (!baseObj.plugin ? 'Core' : 'External'),
        };
        objectTypes[clean] = otObj;
        break;
      }

      case 'extension': {
        const targetType = getFirst('target_type');
        const targetName = getFirst('target_name');
        const name = getFirst('name');
        const includeExisting = getFirst('include_existing').toLowerCase() !== 'false';
        if (targetType && targetName) {
          extensions.push({
            targetType,
            targetName,
            name,
            includeExisting,
            pairs: block.pairs,
          });
        }
        break;
      }
    }
  }

  // Apply <--[extension] blocks onto their target meta objects (mirrors SharpDenizenTools MetaExtension)
  const applyExtensionToObject = (target: AnyMetaObject, ext: (typeof extensions)[number]) => {
    const extMetaKeys = new Set(['name', 'target_type', 'target_name', 'include_existing']);
    const isPropertyExt = ext.targetType.trim().toLowerCase() === 'property';
    const grouped = new Map<string, string[]>();
    const clearedRawKeys = new Set<string>();
    for (const [k, v] of ext.pairs) {
      if (extMetaKeys.has(k)) continue;
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k)!.push(v);
      const skipRawOnTarget =
        isPropertyExt &&
        ((target.type === 'Tag' && (k === 'mechanism' || k === 'mechanism-example')) ||
          (target.type === 'Mechanism' && (k === 'tag' || k === 'tag-example')));
      if (target.rawValues && !skipRawOnTarget) {
        if (!ext.includeExisting && !clearedRawKeys.has(k)) {
          clearedRawKeys.add(k);
          target.rawValues[k] = [v];
        } else {
          if (!target.rawValues[k]) target.rawValues[k] = [];
          else target.rawValues[k] = [...target.rawValues[k]];
          target.rawValues[k].push(v);
        }
      }
    }

    const clearedFields = new Set<string>();
    const appendText = (field: string, cur: string | undefined, addition: string): string => {
      if (!ext.includeExisting && !clearedFields.has(field)) {
        clearedFields.add(field);
        return addition;
      }
      return cur ? `${cur}\n\n${addition}` : addition;
    };
    const appendArray = (field: string, cur: string[], addition: string[]): string[] => {
      if (!ext.includeExisting && !clearedFields.has(field)) {
        clearedFields.add(field);
        return [...addition];
      }
      return [...cur, ...addition];
    };

    for (const [key, vals] of grouped.entries()) {
      const joined = vals.join('\n\n');
      const lines = vals.flatMap((s) => s.split('\n')).filter(Boolean);

      if (key === 'synonyms') {
        const extra = vals.flatMap((s) => s.split(',').map((x) => x.trim().toLowerCase())).filter(Boolean);
        target.synonyms = ext.includeExisting ? Array.from(new Set([...target.synonyms, ...extra])) : extra;
        continue;
      }
      if (key === 'warning') {
        target.warnings = appendArray('warnings', target.warnings, vals);
        continue;
      }
      if (key === 'guide') {
        target.guide = vals[0] || target.guide;
        continue;
      }
      if (key === 'deprecated') {
        target.deprecated = joined || target.deprecated;
        continue;
      }

      if (target.type === 'Command') {
        const cmd = target as MetaCommandObject;
        if (key === 'description') cmd.description = appendText('description', cmd.description, joined);
        else if (key === 'short') cmd.short = appendText('short', cmd.short, joined);
        else if (key === 'syntax') cmd.syntax = joined || cmd.syntax;
        else if (key === 'tags') cmd.tags = appendArray('tags', cmd.tags, lines);
        else if (key === 'usage') cmd.usages = appendArray('usages', cmd.usages, vals);
      } else if (target.type === 'Tag') {
        const tag = target as MetaTagObject;
        if (key === 'description' || key === 'tag') tag.description = appendText('description', tag.description, joined);
        else if (key === 'example' || key === 'tag-example') tag.examples = appendArray('examples', tag.examples, vals);
        else if (key === 'returns' || (isPropertyExt && key === 'input')) tag.returns = vals[0] || tag.returns;
        else if (key === 'mechanism' && !isPropertyExt) tag.mechanism = appendText('mechanism', tag.mechanism, lines.join('\n'));
      } else if (target.type === 'Mechanism') {
        const mech = target as MetaMechanismObject;
        if (key === 'description' || key === 'mechanism') mech.description = appendText('description', mech.description, joined);
        else if (key === 'tags') mech.tags = appendArray('tags', mech.tags, lines);
        else if (key === 'example' || key === 'mechanism-example') mech.examples = appendArray('examples', mech.examples, vals);
        else if (key === 'input') mech.input = vals[0] || mech.input;
      } else if (target.type === 'Event') {
        const evt = target as MetaEventObject;
        if (key === 'triggers') evt.triggers = appendText('triggers', evt.triggers, joined);
        else if (key === 'events') {
          evt.events = appendArray('events', evt.events, lines);
          evt.cleanEvents = evt.events.map((s) => s.toLowerCase().replace(/[<>'()]/g, ''));
          evt.overlyCleanedEvents = evt.events.map((s) => s.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[<>'()]/g, '').trim());
        } else if (key === 'context') evt.context = appendArray('context', evt.context, lines);
        else if (key === 'determine') evt.determinations = appendArray('determinations', evt.determinations, lines);
        else if (key === 'switch') {
          if (!ext.includeExisting && !clearedFields.has('switches')) {
            clearedFields.add('switches');
            evt.switches = [];
            evt.switchNames = [];
          }
          for (const s of lines) {
            evt.switches.push(s);
            evt.switchNames.push(s.split(' ')[0].split(':')[0].toLowerCase());
          }
        } else if (key === 'example') evt.examples = appendArray('examples', evt.examples, vals);
        else if (key === 'player') evt.player = joined;
        else if (key === 'npc') evt.npc = joined;
      } else if (target.type === 'Action') {
        const act = target as MetaActionObject;
        if (key === 'triggers') act.triggers = appendText('triggers', act.triggers, joined);
        else if (key === 'context') act.context = appendArray('context', act.context, lines);
        else if (key === 'determine') act.determinations = appendArray('determinations', act.determinations, lines);
        else if (key === 'example') act.examples = appendArray('examples', act.examples || [], vals);
      } else if (target.type === 'Language') {
        const lang = target as MetaLanguageObject;
        if (key === 'description') lang.description = appendText('description', lang.description, joined);
      } else if (target.type === 'ObjectType') {
        const ot = target as MetaObjectTypeObject;
        if (key === 'description') ot.description = appendText('description', ot.description, joined);
        else if (key === 'matchable') ot.matchable = appendText('matchable', ot.matchable, joined);
        else if (key === 'base') ot.baseTypeName = vals[0] || ot.baseTypeName;
        else if (key === 'implements') {
          const extraImpl = vals.flatMap((s) => s.replace(/ /g, '').split(',')).filter(Boolean);
          ot.implementsNames = Array.from(new Set(appendArray('implementsNames', ot.implementsNames, extraImpl)));
        } else if (key === 'format') ot.format = vals[0] || ot.format;
        else if (key === 'prefix') ot.prefix = (vals[0] || ot.prefix).toLowerCase();
      }
    }
  };

  for (const ext of extensions) {
    const tType = ext.targetType.trim().toLowerCase();
    const tName = ext.targetName.trim().toLowerCase();
    if (tType === 'command') {
      const cmdTarget = ownGet(commands, tName);
      if (cmdTarget) applyExtensionToObject(cmdTarget, ext);
    } else if (tType === 'tag') {
      const tagKey = cleanTag(ext.targetName).toLowerCase();
      const tagTarget = ownGet(tags, tagKey);
      if (tagTarget) applyExtensionToObject(tagTarget, ext);
    } else if (tType === 'mechanism') {
      const mechKey = tName.replace(/^<|>$/g, '');
      const mechTarget = ownGet(mechanisms, mechKey);
      if (mechTarget) applyExtensionToObject(mechTarget, ext);
    } else if (tType === 'property') {
      const mechKey = tName.replace(/^<|>$/g, '');
      const tagKey = cleanTag(ext.targetName).toLowerCase();
      let mechTarget = ownGet(mechanisms, mechKey);
      if (!mechTarget && tagKey) {
        const candidates = Object.values(mechanisms).filter((m) => cleanTag(m.cleanName).toLowerCase() === tagKey);
        if (candidates.length === 1) mechTarget = candidates[0];
      }
      if (mechTarget) applyExtensionToObject(mechTarget, ext);
      const tagTarget = ownGet(tags, tagKey);
      if (tagTarget) applyExtensionToObject(tagTarget, ext);
    } else if (tType === 'event') {
      const evtKey = tName.replace(/[<>'()]/g, '').replace(/^on\s+/, '');
      const evt = ownGet(events, evtKey) || Object.values(events).find((e) => e.cleanEvents.includes(evtKey));
      if (evt) applyExtensionToObject(evt, ext);
    } else if (tType === 'action') {
      const actKey = tName.replace(/^on\s+/, '');
      const act = ownGet(actions, tName) || ownGet(actions, actKey) || ownGet(actions, 'on ' + actKey);
      if (act) applyExtensionToObject(act, ext);
    } else if (tType === 'language') {
      const langTarget = ownGet(languages, tName);
      if (langTarget) applyExtensionToObject(langTarget, ext);
    } else if (tType === 'objecttype') {
      const ot = ownGet(objectTypes, tName) || ownGet(objectTypes, tName + 'tag');
      if (ot) applyExtensionToObject(ot, ext);
    }
  }

  setObjectInheritance(objectTypes);

  // Link ObjectType reverse inheritance (`extendedBy` from `baseTypeName` and `implementsNames`)
  const extendedBySets = new Map<string, Set<string>>();
  for (const ot of Object.values(objectTypes)) {
    const parents: string[] = [];
    if (ot.baseTypeName && ot.baseTypeName.toLowerCase() !== 'none') {
      parents.push(ot.baseTypeName.toLowerCase());
    }
    for (const impl of ot.implementsNames) {
      if (impl && impl.toLowerCase() !== 'none') {
        parents.push(impl.toLowerCase());
      }
    }
    for (const pKey of parents) {
      if (ownGet(objectTypes, pKey) && pKey !== ot.cleanName) {
        if (!extendedBySets.has(pKey)) extendedBySets.set(pKey, new Set());
        extendedBySets.get(pKey)!.add(ot.name);
      }
    }
  }
  for (const [pKey, children] of extendedBySets.entries()) {
    const parentOt = ownGet(objectTypes, pKey);
    if (parentOt) {
      parentOt.extendedBy = Array.from(children).sort((a, b) => a.localeCompare(b));
    }
  }

  // Helper for tag lookup walking the real ObjectType inheritance graph (baseType + implements)
  const findTag = (rawTag: string, visited = new Set<string>()): MetaTagObject | null => {
    const cleaned = cleanTag(rawTag).toLowerCase();
    if (visited.has(cleaned)) return null;
    visited.add(cleaned);
    const directTag = ownGet(tags, cleaned);
    if (directTag) {
      return directTag;
    }
    const dotIndex = cleaned.indexOf('.');
    if (dotIndex > 0) {
      const tagBase = cleaned.slice(0, dotIndex);
      const rest = cleaned.slice(dotIndex);
      const ot = ownGet(objectTypes, tagBase) || (!tagBase.endsWith('tag') ? ownGet(objectTypes, tagBase + 'tag') : undefined);
      if (ot) {
        if (ot.cleanName !== tagBase) {
          const direct = findTag(ot.cleanName + rest, visited);
          if (direct) return direct;
        }
        if (ot.baseTypeName && ot.baseTypeName.toLowerCase() !== 'none') {
          const fromBase = findTag(ot.baseTypeName.toLowerCase() + rest, visited);
          if (fromBase) return fromBase;
        }
        for (const impl of ot.implementsNames) {
          if (impl && impl.toLowerCase() !== 'none') {
            const fromImpl = findTag(impl.toLowerCase() + rest, visited);
            if (fromImpl) return fromImpl;
          }
        }
      } else if (tagBase === 'playertag' || tagBase === 'npctag') {
        return findTag('entitytag' + rest, visited);
      } else if (!tagBase.endsWith('tag')) {
        return findTag(tagBase + 'tag' + rest, visited);
      }
    }
    return null;
  };

  const tagLookup = (rawTag: string) => {
    const found = findTag(rawTag);
    if (found) {
      return { cleanedName: found.cleanedName, description: found.description };
    }
    return null;
  };

  if (!languages['async tag safety map']) {
    const mapName = 'Async Tag Safety Map';
    languages['async tag safety map'] = {
      type: 'Language',
      name: mapName,
      cleanName: 'async tag safety map',
      searchName: mapName,
      langName: mapName,
      group: 'Tag System',
      groupingString: 'Tag System',
      synonyms: ['async', 'async safety', 'asynccmd', 'asyncsave', 'thread safety', 'performance'],
      warnings: [],
      sourceFile: 'https://github.com/Energobro/DenizenM-Tjtoxshpilivili1/blob/master/plugin/src/main/java/com/denizenscript/denizen/utilities/CommonRegistries.java',
      rawValues: {
        name: [mapName],
        group: ['Tag System'],
      },
      searchHelper: { perfectMatches: [], synonyms: [], strongs: [], decents: [], backups: [] },
      htmlContent: '',
      description: describeAsyncSafetyMap(),
    };
  }

  // Precompute tag and mechanism counts per ObjectType for cross-linking
  const tagCountByType = new Map<string, number>();
  for (const t of Object.values(tags)) {
    const key = t.beforeDot.toLowerCase();
    tagCountByType.set(key, (tagCountByType.get(key) || 0) + 1);
  }
  const mechCountByType = new Map<string, number>();
  for (const m of Object.values(mechanisms)) {
    const key = m.mechObject.toLowerCase();
    mechCountByType.set(key, (mechCountByType.get(key) || 0) + 1);
  }

  // Compile all objects
  const allObjects: AnyMetaObject[] = [
    ...Object.values(commands),
    ...Object.values(tags),
    ...Object.values(events),
    ...Object.values(mechanisms),
    ...Object.values(actions),
    ...Object.values(languages),
    ...Object.values(objectTypes),
  ];

  // Build searchables and HTML for each object
  for (const obj of allObjects) {
    obj.searchHelper = buildSearchables(obj);

    let html = HTML_PREFIX;
    const aID = escapeHtmlAttr(obj.cleanName);
    const aHref = '#' + encodeURIComponent(obj.cleanName);

    const guideBaseUrl = defaultGuideUrl();
    const renderGuideRow = (guide?: string): string => {
      if (!guide) return '';
      // Only web links become clickable: a `javascript:` URL in a source comment must never run on the site.
      const resolvedGuide = /^https?:\/\//i.test(guide)
        ? rewriteGuideHref(guide, guideBaseUrl) || guide
        : guide;
      const guideHtml = /^https?:\/\//i.test(resolvedGuide)
        ? `<a href="${escapeHtmlAttr(resolvedGuide)}" target="_blank" rel="noopener noreferrer">${escapeForHTML(resolvedGuide)}</a>`
        : escapeForHTML(resolvedGuide);
      return tableLine('default', 'Related Guide Page', guideHtml, false);
    };

    switch (obj.type) {
      case 'Command': {
        const cmd = obj as MetaCommandObject;
        const asyncInfo = getCommandAsyncStatus(cmd.name);
        html += tableLine('primary', 'Name', `<a id="${aID}" href="${aHref}" class="doc-anchor-link"><span class="doc_name">${escapeForHTML(cmd.name)}</span></a>`, false);
        html += tableLine('default', 'Async Status', `${asyncInfo.badgeHtml} <span class="badge-async-desc">${escapeForHTML(asyncInfo.descriptionText)}</span>`, false);
        html += renderGuideRow(cmd.guide);
        html += tableLine('default', 'Syntax', htmlizeSyntax(cmd.syntax), false);
        html += tableLine('default', 'Short Description', cmd.short, true);
        html += tableLine('default', 'Full Description', cmd.description, true);
        html += tableLine('default', 'Related Tags', htmlizeTags(cmd.tags, tagLookup), false);
        for (const usage of cmd.usages) {
          const cleanedUsage = usage.includes('<@link')
            ? usage
                .split('\n')
                .map((line, idx) => (idx === 0 || line.trimStart().startsWith('#') ? stripMetaLinksToText(line) : line))
                .join('\n')
            : usage;
          html += tableLine('default', 'Usage Example', highlight('# ' + cleanedUsage), false);
        }
        break;
      }

      case 'Tag': {
        const tag = obj as MetaTagObject;
        const tagAsync = getTagAsyncStatus(tag.cleanedName || tag.cleanName, tag.beforeDot, tag.afterDotCleaned, tag.sourceFile);
        html += tableLine('primary', 'Name', `<a id="${aID}" href="${aHref}" class="doc-anchor-link"><span class="doc_name">${escapeForHTML(tag.tagFull)}</span></a>`, false);
        html += tableLine('default', 'Async Safety', `${tagAsync.badgeHtml} <span class="badge-async-desc">${escapeForHTML(tagAsync.descriptionText)}</span>`, false);
        html += renderGuideRow(tag.guide);
        if (tag.returns) {
          const returnBase = tag.returns.split('(')[0].trim().toLowerCase();
          if (returnBase && ownGet(objectTypes, returnBase)) {
            html += tableLine('default tr-returns', 'Returns', `<a href="/Docs/ObjectTypes/${encodeURIComponent(returnBase)}">${escapeForHTML(tag.returns)}</a>`, false);
          } else {
            html += tableLine('default tr-returns', 'Returns', tag.returns, true);
          }
        }
        if (tag.mechanism) {
          const mechLinks = tag.mechanism
            .split(/[\n,]+/)
            .map((m) => m.trim())
            .filter(Boolean)
            .map((m) => `<a href="/Docs/Mechanisms/${encodeURIComponent(m.toLowerCase())}">${escapeForHTML(m)}</a>`);
          if (mechLinks.length > 0) {
            html += tableLine('default', 'Mechanism', mechLinks.join('\n<br>'), false);
          }
        }
        html += tableLine('default', 'Description', tag.description, true);
        for (const example of tag.examples) {
          html += tableLine('default', 'Example', highlight(example), false);
        }
        if (tag.examples.length === 0) {
          const example = generateTagExample(tag, objectTypes, createSeededRng('tag:' + tag.cleanName));
          if (example) {
            const generatedWarning = 'title="This example is generated randomly based on the tag\'s format specification. Specific details such as item/entity type names may not actually be applicable to this tag."';
            html += tableLine('default slightly_smaller_text', `<abbr ${generatedWarning}>Generated Example</abbr>`, highlight(example), false);
          }
        }
        break;
      }

      case 'Event': {
        const evt = obj as MetaEventObject;
        html += tableLine('primary', 'Name', `<a id="${aID}" href="${aHref}" class="doc-anchor-link"><span class="doc_name">${escapeForHTML(evt.cleanName)}</span></a>`, false);
        html += renderGuideRow(evt.guide);
        html += tableLine('secondary', 'Event Lines', evt.events.map(generateEventExplainer).join('\n<br>'), false);
        html += tableLine('default', 'Triggers', evt.triggers, true);
        for (const example of evt.examples) {
          html += tableLine('default', 'Example', highlight(example), false);
        }
        if (evt.examples.length === 0 && evt.events.length > 0) {
          const generatedWarning = 'title="This example is generated randomly based on the event\'s format specification. Specific details such as item/entity type names may not actually be applicable to this event."';
          const rng1 = createSeededRng('evt1:' + evt.cleanName);
          const rng2 = createSeededRng('evt2:' + evt.cleanName);
          const sample1 = evt.events.map((e) => generateEventSample(e, extraData, rng1));
          const sample2 = evt.events.map((e) => generateEventSample(e, extraData, rng2));
          const uniqueSamples = Array.from(new Set([...sample1, ...sample2])).join('\n');
          html += tableLine('default smaller_text', `<abbr ${generatedWarning}>Generated Examples</abbr>`, highlight(uniqueSamples), false);
        }
        if (evt.player) {
          html += tableLine('default', 'Has Player', evt.player + " - this adds switches 'flagged:<flag name>' + 'permission:<node>', in addition to the '<player>' link.", true);
        }
        if (evt.npc) {
          html += tableLine('default', 'Has NPC', evt.npc + " - this adds the 'assigned:<script>' switch, in addition to the '<npc>' link.", true);
        }
        if (evt.switches.length > 0) {
          html += tableLine('default', 'Switches', evt.switches.join('\n'), true);
        }
        if (evt.context.length > 0) {
          html += tableLine('default', 'Contexts', htmlizeTags(evt.context, tagLookup), false);
        }
        if (evt.determinations.length > 0) {
          html += tableLine('default', 'Determine', evt.determinations.join('\n'), true);
        }
        if (evt.cancellable) {
          html += tableLine('default', 'Cancellable', "True - This adds <context.cancelled> and determine 'cancelled' or 'cancelled:false'", true);
        }
        if (evt.hasLocation) {
          html += tableLine('default', 'Has Location', "True - This adds the switches 'in:<area>', 'location_flagged:<flag>', ...", true);
        }
        break;
      }

      case 'Mechanism': {
        const mech = obj as MetaMechanismObject;
        html += tableLine('primary', 'Name', `<a id="${aID}" href="${aHref}" class="doc-anchor-link"><span class="doc_name">${escapeForHTML(mech.mechName)}</span></a>`, false);
        html += renderGuideRow(mech.guide);
        html += tableLine('default', 'Object', `<a href="/Docs/ObjectTypes/${encodeURIComponent(mech.mechObject.toLowerCase())}">${escapeForHTML(mech.mechObject)}</a>`, false);
        const inputBase = mech.input ? mech.input.split('(')[0].trim().toLowerCase() : '';
        if (inputBase && ownGet(objectTypes, inputBase)) {
          html += tableLine('default', 'Input', `<a href="/Docs/ObjectTypes/${encodeURIComponent(inputBase)}">${escapeForHTML(mech.input)}</a>`, false);
        } else {
          html += tableLine('default', 'Input', mech.input, true);
        }
        html += tableLine('default', 'Related Tags', htmlizeTags(mech.tags, tagLookup), false);
        html += tableLine('default', 'Description', mech.description, true);
        for (const example of mech.examples) {
          html += tableLine('default', 'Example', highlight(example), false);
        }
        if (mech.examples.length === 0) {
          const example = generateMechanismExample(mech, objectTypes, createSeededRng('mech:' + mech.cleanName));
          if (example) {
            const generatedWarning = 'title="This example is generated randomly based on the mechanism\'s format specification. Specific details such as item/entity type names may not actually be applicable to this mechanism."';
            html += tableLine('default slightly_smaller_text', `<abbr ${generatedWarning}>Generated Example</abbr>`, highlight(example), false);
          }
        }
        break;
      }

      case 'Action': {
        const act = obj as MetaActionObject;
        let fullNameText = '';
        if (act.actions.length > 1) {
          fullNameText = `<span class="doc_name">${escapeForHTML(act.name)}</span>\n<br>` + act.actions.slice(1).map(escapeForHTML).join('\n<br>');
        } else {
          fullNameText = `<span class="doc_name">${escapeForHTML(act.name)}</span>`;
        }
        html += tableLine('primary', 'Action Lines', `<a id="${aID}" href="${aHref}" class="doc-anchor-link">${fullNameText}</a>`, false);
        html += renderGuideRow(act.guide);
        html += tableLine('default', 'Triggers', act.triggers, true);
        if (act.examples) {
          for (const example of act.examples) {
            html += tableLine('default', 'Example', highlight(example), false);
          }
        }
        html += tableLine('default', 'Contexts', htmlizeTags(act.context, tagLookup), false);
        html += tableLine('default', 'Determine', act.determinations.join('\n'), true);
        break;
      }

      case 'Language': {
        const lang = obj as MetaLanguageObject;
        html += tableLine('primary', 'Name', `<a id="${aID}" href="${aHref}" class="doc-anchor-link"><span class="doc_name">${escapeForHTML(lang.name)}</span></a>`, false);
        html += renderGuideRow(lang.guide);
        html += tableLine('default', 'Description', lang.description, true);
        break;
      }

      case 'ObjectType': {
        const ot = obj as MetaObjectTypeObject;
        const otAsync = getObjectTypeAsyncStatus(ot.typeName || ot.cleanName, ot.sourceFile);
        const linkObjType = (targetName: string) => `<a href="/Docs/ObjectTypes/${encodeURIComponent(targetName.toLowerCase())}">${escapeForHTML(targetName)}</a>`;
        html += tableLine('primary', 'Name', `<a id="${aID}" href="${aHref}" class="doc-anchor-link"><span class="doc_name">${escapeForHTML(ot.name)}</span></a>`, false);
        html += tableLine('default', 'Async Support', `${otAsync.badgeHtml} <span class="badge-async-desc">${escapeForHTML(otAsync.descriptionText)}</span>`, false);
        html += renderGuideRow(ot.guide);
        const tCount = tagCountByType.get(ot.cleanName) || 0;
        const mCount = mechCountByType.get(ot.cleanName) || 0;
        if (tCount > 0 || mCount > 0) {
          const links: string[] = [];
          if (tCount > 0) {
            links.push(`<a href="/Docs/Tags#${encodeURIComponent(ot.cleanName)}" class="obj-crosslink-badge">${tCount} ${escapeForHTML(ot.name)} ${tCount === 1 ? 'Tag' : 'Tags'} &rarr;</a>`);
          }
          if (mCount > 0) {
            links.push(`<a href="/Docs/Mechanisms#${encodeURIComponent(ot.cleanName + ' mechanisms')}" class="obj-crosslink-badge">${mCount} ${escapeForHTML(ot.name)} ${mCount === 1 ? 'Mechanism' : 'Mechanisms'} &rarr;</a>`);
          }
          html += tableLine('default', 'Members', links.join(' '), false);
        }
        html += tableLine('default', 'Prefix', ot.prefix === 'none' ? 'None' : `${ot.prefix}@`, true);
        if (ot.baseTypeName && ot.baseTypeName.toLowerCase() !== 'none') {
          html += tableLine('default', 'Base Type', linkObjType(ot.baseTypeName), false);
        }
        if (ot.implementsNames.length > 0) {
          html += tableLine('default', 'Implements', ot.implementsNames.map(linkObjType).join(', '), false);
        }
        if (ot.extendedBy && ot.extendedBy.length > 0) {
          html += tableLine('default', 'Extended By', ot.extendedBy.map(linkObjType).join(', '), false);
        }
        html += tableLine('default', 'Identity Format', ot.format, true);
        html += tableLine('default', 'Description', ot.description, true);
        if (ot.matchable) {
          html += tableLine('default', 'Matchable', ot.matchable, true);
        }
        break;
      }
    }

    html += addHtmlEndParts(obj);
    const cleanedHtml = html
      .replace(/<\/pre>\s*(?:<br\s*\/?>\s*)+/gi, '</pre>\n')
      .replace(/(?:<br\s*\/?>\s*)+<pre>/gi, '\n<pre>');
    obj.htmlContent = enhanceDocCardHtml(cleanedHtml);
    obj.cardFeatures = estimateCardFeatures(obj.htmlContent);
  }

  // Sort objects inside lists
  const sortObjs = <T extends BaseMetaObject>(list: T[]): T[] => {
    return [...list].sort((a, b) => {
      const aPlugin = a.plugin ? 1 : 0;
      const bPlugin = b.plugin ? 1 : 0;
      if (aPlugin !== bPlugin) return aPlugin - bPlugin;

      const aWarn = a.warnings ? a.warnings.length : 0;
      const bWarn = b.warnings ? b.warnings.length : 0;
      if (aWarn !== bWarn) return aWarn - bWarn;

      const aGroup = a.group || '';
      const bGroup = b.group || '';
      if (aGroup !== bGroup) {
        if (!aGroup) return -1;
        if (!bGroup) return 1;
        const grpCmp = aGroup.localeCompare(bGroup);
        if (grpCmp !== 0) return grpCmp;
      }

      return a.cleanName.localeCompare(b.cleanName);
    });
  };

  const sortRecord = <T extends BaseMetaObject>(rec: Record<string, T>): Record<string, T> => {
    const sorted = sortObjs(Object.values(rec));
    const res: Record<string, T> = {};
    for (const item of sorted) {
      res[item.cleanName] = item;
    }
    return res;
  };

  const sortedAll = sortObjs(allObjects);

  return {
    commands: sortRecord(commands),
    tags: sortRecord(tags),
    events: sortRecord(events),
    mechanisms: sortRecord(mechanisms),
    actions: sortRecord(actions),
    languages: sortRecord(languages),
    objectTypes: sortRecord(objectTypes),
    allObjects: sortedAll,
    loadErrors,
    lastReload: new Date().toISOString(),
    asyncSafety: asyncSafety || undefined,
    sourceCommits,
  };
}

const STRIPPED_OBJECT_KEYS = new Set([
  'rawValues',
  'parsedFormatParts',
  'overlyCleanedEvents',
  'cleanActions',
  'examples',
  'usages',
  'context',
  'determinations',
  'generatedReturnUsageExample',
  // Duplicates / build-only fields (aliases are restored on load by normalizeLoadedObject)
  'searchName',
  'cleanedName',
  'tagFull',
  'afterDotCleaned',
  'cleanEvents',
  'commandName',
  'langName',
  'typeName',
  'fullName',
  'required',
  'maximum',
  'tags',
  'switches',
  'switchNames',
  'allowsParam',
  'requiresParam',
  'format',
  'matchable',
  'exampleValues',
  'generatedExampleTagBase',
  'generatedExampleAdjust',
  'extendedBy',
  'player',
  'npc',
  'hasLocation',
  'guide',
]);

function stripBuildOnlyFields<T extends BaseMetaObject>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) {
    const slim: Record<string, unknown> = {};
    const descVal = (v as { description?: string }).description;
    const descLow = descVal ? descVal.toLowerCase() : '';
    const srcLow = v.sourceFile ? v.sourceFile.toLowerCase() : '';
    for (const [prop, val] of Object.entries(v)) {
      if (STRIPPED_OBJECT_KEYS.has(prop)) continue;
      if (val === '' || val === undefined || (Array.isArray(val) && val.length === 0)) continue;
      if (prop === 'searchHelper' && val && typeof val === 'object') {
        const sh = val as SearchableHelpers;
        const compactSh: Partial<SearchableHelpers> = {};
        if (sh.perfectMatches.length > 0) compactSh.perfectMatches = sh.perfectMatches;
        if (sh.synonyms.length > 0) compactSh.synonyms = sh.synonyms;
        if (sh.strongs.length > 0) compactSh.strongs = sh.strongs;
        const decents = descLow ? sh.decents.filter((s) => s !== descLow) : sh.decents;
        if (decents.length > 0) compactSh.decents = decents;
        const backups = srcLow ? sh.backups.filter((s) => s !== srcLow) : sh.backups;
        if (backups.length > 0) compactSh.backups = backups;
        slim[prop] = compactSh;
        continue;
      }
      slim[prop] = val;
    }
    out[k] = slim as T;
  }
  return out;
}

/**
 * Serializes MetaDocsData without duplicating all 3,978 objects inside `allObjects`
 * and strips build-time-only fields that are already baked into `htmlContent` / `searchHelper`.
 */
export function serializeMetaDocs(docs: MetaDocsData): string {
  return JSON.stringify({
    commands: stripBuildOnlyFields(docs.commands),
    tags: stripBuildOnlyFields(docs.tags),
    events: stripBuildOnlyFields(docs.events),
    mechanisms: stripBuildOnlyFields(docs.mechanisms),
    actions: stripBuildOnlyFields(docs.actions),
    languages: stripBuildOnlyFields(docs.languages),
    objectTypes: stripBuildOnlyFields(docs.objectTypes),
    loadErrors: docs.loadErrors,
    lastReload: docs.lastReload,
    asyncSafety: docs.asyncSafety,
    sourceCommits: docs.sourceCommits,
  });
}

function normalizeLoadedObject<T extends BaseMetaObject>(obj: T): T {
  if (!obj.synonyms) obj.synonyms = [];
  if (!obj.warnings) obj.warnings = [];
  if (!obj.group) obj.group = '';
  if (!obj.groupingString) obj.groupingString = '';
  if (!obj.searchName) obj.searchName = obj.name;
  if (!obj.searchHelper) {
    obj.searchHelper = { perfectMatches: [], synonyms: [], strongs: [], decents: [], backups: [] };
  } else {
    if (!obj.searchHelper.perfectMatches) obj.searchHelper.perfectMatches = [];
    if (!obj.searchHelper.synonyms) obj.searchHelper.synonyms = [];
    if (!obj.searchHelper.strongs) obj.searchHelper.strongs = [];
    if (!obj.searchHelper.decents) obj.searchHelper.decents = [];
    if (!obj.searchHelper.backups) obj.searchHelper.backups = [];
  }
  const descVal = (obj as { description?: string }).description;
  if (descVal) {
    const descLow = descVal.toLowerCase();
    if (obj.searchHelper.decents.length === 0 || !obj.searchHelper.decents.includes(descLow)) {
      obj.searchHelper.decents.push(descLow);
    }
  }
  if (obj.sourceFile) {
    const srcLow = obj.sourceFile.toLowerCase();
    if (obj.searchHelper.backups.length === 0 || !obj.searchHelper.backups.includes(srcLow)) {
      obj.searchHelper.backups.push(srcLow);
    }
  }
  if (obj.type === 'Command') {
    const cmd = obj as unknown as MetaCommandObject;
    if (!cmd.commandName) cmd.commandName = obj.name;
  } else if (obj.type === 'Tag') {
    const tag = obj as unknown as MetaTagObject;
    if (!tag.cleanedName) tag.cleanedName = obj.cleanName;
    if (!tag.tagFull) tag.tagFull = obj.name;
    if (!tag.afterDotCleaned) {
      const dot = obj.cleanName.indexOf('.');
      tag.afterDotCleaned = dot !== -1 ? obj.cleanName.slice(dot + 1) : obj.cleanName;
    }
  } else if (obj.type === 'Mechanism') {
    const mech = obj as unknown as MetaMechanismObject;
    if (!mech.fullName) mech.fullName = obj.name;
  } else if (obj.type === 'Language') {
    const lang = obj as unknown as MetaLanguageObject;
    if (!lang.langName) lang.langName = obj.name;
  } else if (obj.type === 'ObjectType') {
    const ot = obj as unknown as MetaObjectTypeObject;
    if (!ot.typeName) ot.typeName = obj.name;
  } else if (obj.type === 'Event') {
    const evt = obj as unknown as MetaEventObject;
    if (!evt.events) evt.events = [];
    if (!evt.cleanEvents) evt.cleanEvents = evt.events.map((s) => s.toLowerCase().replace(/[<>'()]/g, ''));
  } else if (obj.type === 'Action') {
    const act = obj as unknown as MetaActionObject;
    if (!act.actions) act.actions = [];
    if (!act.cleanActions) act.cleanActions = act.actions.map((s) => s.toLowerCase());
  }
  return obj;
}

/**
 * Rehydrates a parsed `denizen-meta.json` payload in memory, sharing object references
 * between per-kind dictionaries and `allObjects`.
 */
export function hydrateMetaDocs(raw: Partial<MetaDocsData>): MetaDocsData {
  // Runtime filters / page titles call the async helpers, so they must see the markings this file was built with.
  setAsyncSafetyData(raw.asyncSafety);
  setObjectInheritance(raw.objectTypes);
  const commands = raw.commands || {};
  const tags = raw.tags || {};
  const events = raw.events || {};
  const mechanisms = raw.mechanisms || {};
  const actions = raw.actions || {};
  const languages = raw.languages || {};
  const objectTypes = raw.objectTypes || {};

  const dicts = [commands, tags, events, mechanisms, actions, languages, objectTypes];
  const combined: AnyMetaObject[] = [];
  for (const dict of dicts) {
    for (const item of Object.values(dict)) {
      combined.push(normalizeLoadedObject(item as AnyMetaObject));
    }
  }

  combined.sort((a, b) => {
    const aPlugin = a.plugin ? 1 : 0;
    const bPlugin = b.plugin ? 1 : 0;
    if (aPlugin !== bPlugin) return aPlugin - bPlugin;

    const aWarn = a.warnings ? a.warnings.length : 0;
    const bWarn = b.warnings ? b.warnings.length : 0;
    if (aWarn !== bWarn) return aWarn - bWarn;

    const aGroup = a.group || '';
    const bGroup = b.group || '';
    if (aGroup !== bGroup) {
      if (!aGroup) return -1;
      if (!bGroup) return 1;
      const aLow = aGroup.toLowerCase();
      const bLow = bGroup.toLowerCase();
      if (aLow !== bLow) return aLow < bLow ? -1 : 1;
      return aGroup < bGroup ? -1 : 1;
    }

    return a.cleanName < b.cleanName ? -1 : a.cleanName > b.cleanName ? 1 : 0;
  });

  return {
    commands,
    tags,
    events,
    mechanisms,
    actions,
    languages,
    objectTypes,
    allObjects: combined,
    loadErrors: raw.loadErrors || [],
    lastReload: raw.lastReload || '0',
    asyncSafety: raw.asyncSafety,
    sourceCommits: raw.sourceCommits,
  };
}
