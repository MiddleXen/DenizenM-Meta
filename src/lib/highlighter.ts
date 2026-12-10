import { defaultGuideUrl, rewriteGuideHref } from './companion-url';
import { cleanTag, escapeForHTML, escapeHtmlAttr, escapeQuickSimple, urlSafe } from './util';

const CHAR_TAG_START = '\u0001';
const CHAR_TAG_END = '\u0002';

const CommentHeaderChars = new Set(['|', '+', '=', '#', '_', '@', '/']);
const DefiniteNotScriptKeys = new Set([
  'interact scripts',
  'default constants',
  'data',
  'constants',
  'text',
  'lore',
  'aliases',
  'slots',
  'enchantments',
  'input',
]);

const IfOperators = new Set([
  CHAR_TAG_START,
  CHAR_TAG_END,
  CHAR_TAG_START + '=',
  CHAR_TAG_END + '=',
  '==',
  '!=',
  '||',
  '&amp;&amp;',
  '(',
  ')',
  'or',
  'and',
  'not',
  'in',
  'contains',
  '!in',
  '!contains',
  'matches',
  '!matches',
]);

const IfCommandLabels = new Set(['cmd:if', 'cmd:else', 'cmd:while', 'cmd:waituntil']);
const DeffableCommandLabels = new Set(['cmd:run', 'cmd:runlater', 'cmd:clickable', 'cmd:bungeerun']);
const VALID_TAG_FIRST_CHAR = /^[a-zA-Z0-9&_\[]$/;

const EMPTY_SCRIPT_SPAN_RE = /<span class="script_[^"]+"><\/span>/g;
const ADJACENT_SCRIPT_SPAN_RE = /<span class="(script_[^"]+)">([^<]*)<\/span><span class="\1">([^<]*)<\/span>/g;

export function compactHighlightedHtml(html: string): string {
  if (!html) return html;
  let res = html.replace(EMPTY_SCRIPT_SPAN_RE, '');
  let prev: string;
  do {
    prev = res;
    res = res.replace(ADJACENT_SCRIPT_SPAN_RE, '<span class="$1">$2$3</span>');
  } while (res !== prev);
  return res;
}

export function highlight(text: string): string {
  if (!text) return '<pre><code></code></pre>';
  const cleaned = text.replace(/^\r?\n+|\r?\n+$/g, '');
  const escaped = escapeForHTML(cleaned);
  const colored = compactHighlightedHtml(colorScript(escaped));
  return `<pre><code>${colored}</code></pre>`;
}

export function colorScript(text: string): string {
  const lines: (string | null)[] = text.split('\n');
  let lastKey = '';

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (line === null) continue;

    const trimmedStart = line.trimStart();
    const trimmed = trimmedStart.trimEnd();

    if (trimmed.endsWith(':') && !trimmed.startsWith('-')) {
      lastKey = trimmed.slice(0, -1).toLowerCase();
    }

    if (trimmed.startsWith('-') && !trimmed.endsWith(':')) {
      const spaces = line.length - trimmedStart.length;
      while (i + 1 < lines.length) {
        const line2 = lines[i + 1];
        if (line2 === null) break;
        const trimmedStart2 = line2.trimStart();
        const spaces2 = line2.length - trimmedStart2.length;
        const trimmed2 = trimmedStart2.trimEnd();
        if (spaces2 > spaces && !trimmedStart2.startsWith('- ')) {
          line += '\n' + line2;
          lines[i] = null;
          i++;
          if (trimmed2.endsWith(':')) {
            break;
          }
        } else {
          break;
        }
      }
    }
    lines[i] = colorLine(line, lastKey);
  }

  return lines.filter((l): l is string => l !== null).join('\n');
}

export function colorLine(line: string, lastKey: string): string {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const trimmedEnd = line.trimEnd();
  if (trimmedEnd.length !== line.length) {
    return colorLine(trimmedEnd, lastKey) + `<span class="script_bad_space">${line.slice(trimmedEnd.length)}</span>`;
  }
  const preSpaces = line.length - trimmed.length;

  if (trimmed.startsWith('#')) {
    const afterComment = trimmed.slice(1).trim();
    if (afterComment.length > 0) {
      if (CommentHeaderChars.has(afterComment[0])) {
        return `<span class="script_comment_header">${line}</span>`;
      }
      if (afterComment.toLowerCase().startsWith('todo')) {
        return `<span class="script_comment_todo">${line}</span>`;
      }
      if (afterComment[0] === '-') {
        return `<span class="script_comment_code">${line}</span>`;
      }
    }
    return `<span class="script_comment_normal">${line}</span>`;
  }

  if (trimmed.startsWith('-')) {
    let result = `<span class="script_normal">${line.slice(0, preSpaces + 1)}</span>`;
    if (DefiniteNotScriptKeys.has(lastKey)) {
      result += colorArgument(line.slice(preSpaces + 1), false, 'non-script');
      return result;
    }
    const appendColon = trimmed.endsWith(':');
    let workingTrimmed = appendColon ? trimmed.slice(0, -1) : trimmed;
    const afterDash = workingTrimmed.slice(1);
    if (afterDash.length !== 0) {
      const spaceIdx = afterDash.indexOf(' ', 1);
      const nlIdx = afterDash.indexOf('\n', 1);
      const commandEnd =
        spaceIdx === -1 ? nlIdx : nlIdx === -1 ? spaceIdx : Math.min(spaceIdx, nlIdx);
      const commandText = commandEnd === -1 ? afterDash : afterDash.slice(0, commandEnd);
      if (!afterDash.startsWith(' ')) {
        result += `<span class="script_bad_space">${commandText}</span>`;
        if (commandEnd !== -1) {
          result += colorArgument(afterDash.slice(commandEnd), false, 'cmd:' + commandText.trim().replace(/^~/, '').toLowerCase());
        }
      } else {
        if (commandText.includes("'") || commandText.includes('"') || commandText.includes('[')) {
          result += colorArgument(afterDash, false, 'non-cmd');
        } else {
          result += `<span class="script_command">${commandText}</span>`;
          if (commandEnd > 0) {
            result += colorArgument(afterDash.slice(commandEnd), true, 'cmd:' + commandText.trim().replace(/^~/, '').toLowerCase());
          }
        }
      }
    }
    if (appendColon) {
      result += '<span class="script_colon">:</span>';
    }
    return result;
  }

  if (line.endsWith(':')) {
    return `<span class="script_key">${line.slice(0, -1)}</span><span class="script_colon">:</span>`;
  }

  const colonIndex = line.indexOf(':');
  if (colonIndex !== -1) {
    const key = line.slice(0, colonIndex);
    return `<span class="script_key">${key}</span><span class="script_colon">:</span>${colorArgument(line.slice(colonIndex + 1), false, 'key:' + key)}`;
  }

  return `<span class="script_bad_space">${line}</span>`;
}

function hasClosingTagEnd(
  arg: string,
  startIndex: number,
  initialQuoted: boolean,
  initialQuoteMode: string,
  canQuote: boolean
): boolean {
  let paramCount = 0;
  let tagDepth = 0;

  for (let i = startIndex; i < arg.length; i++) {
    const c = arg[i];
    if (c === CHAR_TAG_START) {
      tagDepth++;
    } else if (c === CHAR_TAG_END) {
      if (tagDepth <= 1) return true;
      tagDepth--;
    } else if (c === '[') {
      paramCount++;
    } else if (c === ']' && paramCount > 0) {
      paramCount--;
    } else if (paramCount === 0) {
      if (canQuote && initialQuoted && c === initialQuoteMode) {
        return false;
      }
      if (c === ' ' || c === '\n') {
        return false;
      }
    }
  }
  return false;
}

export function checkIfHasTagEnd(arg: string, initialQuoted: boolean, initialQuoteMode: string, canQuote: boolean): boolean {
  return hasClosingTagEnd(arg, 0, initialQuoted, initialQuoteMode, canQuote);
}

export function colorTag(tag: string): string {
  let output = '';
  let inTagCounter = 0;
  let tagStart = 0;
  let inTagParamCounter = 0;
  let defaultColor = 'tag';
  let lastColor = 0;

  for (let i = 0; i < tag.length; i++) {
    const c = tag[i];
    if (c === CHAR_TAG_START) {
      inTagCounter++;
      if (inTagCounter === 1) {
        output += `<span class="script_${defaultColor}">${tag.slice(lastColor, i)}</span>`;
        output += `<span class="script_tag">${CHAR_TAG_START}</span>`;
        lastColor = i + 1;
        defaultColor = 'tag';
        tagStart = i;
      }
    } else if (c === CHAR_TAG_END && inTagCounter > 0) {
      inTagCounter--;
      if (inTagCounter === 0) {
        output += colorTag(tag.slice(tagStart + 1, i));
        output += `<span class="script_tag">${tag.slice(i, i + 1)}</span>`;
        defaultColor = inTagParamCounter > 0 ? 'tag_param' : 'tag';
        lastColor = i + 1;
      }
    } else if (c === '[' && inTagCounter === 0) {
      inTagParamCounter++;
      if (inTagParamCounter === 1) {
        output += `<span class="script_${defaultColor}">${tag.slice(lastColor, i)}</span><span class="script_tag_param_bracket">[</span>`;
        lastColor = i + 1;
        defaultColor = i === 0 ? 'def_name' : 'tag_param';
      }
    } else if (c === ']' && inTagCounter === 0 && inTagParamCounter > 0) {
      inTagParamCounter--;
      if (inTagParamCounter === 0) {
        output += `<span class="script_${defaultColor}">${tag.slice(lastColor, i)}</span><span class="script_tag_param_bracket">]</span>`;
        defaultColor = 'tag';
        lastColor = i + 1;
      }
    } else if ((c === '.' || c === '|') && inTagCounter === 0 && inTagParamCounter === 0) {
      output += `<span class="script_${defaultColor}">${tag.slice(lastColor, i)}</span>`;
      lastColor = i + 1;
      output += `<span class="script_tag_dot">${tag.slice(i, i + 1)}</span>`;
    }
  }

  if (lastColor < tag.length) {
    output += `<span class="script_${defaultColor}">${tag.slice(lastColor)}</span>`;
  }
  return output;
}

export function colorArgument(arg: string, canQuote: boolean, contextualLabel: string): string {
  arg = arg.replace(/&lt;/g, CHAR_TAG_START).replace(/&gt;/g, CHAR_TAG_END);
  let output = '';
  let quoted = false;
  let quoteMode = 'x';
  let inTagCounter = 0;
  let tagStart = 0;
  const referenceDefault = contextualLabel === 'key:definitions' ? 'def_name' : 'normal';
  let defaultColor = referenceDefault;
  let lastColor = 0;
  let spaces = 0;

  for (let i = 0; i < arg.length; i++) {
    const c = arg[i];
    if (canQuote && inTagCounter === 0 && (c === '"' || c === "'")) {
      if (quoted && c === quoteMode) {
        output += `<span class="script_${defaultColor}">${arg.slice(lastColor, i + 1)}</span>`;
        lastColor = i + 1;
        defaultColor = referenceDefault;
        quoted = false;
      } else if (!quoted) {
        output += `<span class="script_${defaultColor}">${arg.slice(lastColor, i)}</span>`;
        lastColor = i;
        quoted = true;
        defaultColor = c === '"' ? 'quote_double' : 'quote_single';
        quoteMode = c;
      }
    } else if (
      c === CHAR_TAG_START &&
      i + 1 < arg.length &&
      VALID_TAG_FIRST_CHAR.test(arg[i + 1]) &&
      (inTagCounter > 0 || hasClosingTagEnd(arg, i, quoted, quoteMode, canQuote))
    ) {
      inTagCounter++;
      if (inTagCounter === 1) {
        output += `<span class="script_${defaultColor}">${arg.slice(lastColor, i)}</span>`;
        output += `<span class="script_tag">${CHAR_TAG_START}</span>`;
        lastColor = i + 1;
        tagStart = i;
        defaultColor = 'tag';
      }
    } else if (c === CHAR_TAG_END && inTagCounter > 0) {
      inTagCounter--;
      if (inTagCounter === 0) {
        output += colorTag(arg.slice(tagStart + 1, i));
        output += `<span class="script_tag">${arg.slice(i, i + 1)}</span>`;
        defaultColor = quoted ? (quoteMode === '"' ? 'quote_double' : 'quote_single') : referenceDefault;
        lastColor = i + 1;
      }
    } else if (inTagCounter === 0 && c === '|' && contextualLabel === 'key:definitions') {
      output += `<span class="script_${defaultColor}">${arg.slice(lastColor, i)}</span><span class="script_normal">|</span>`;
      lastColor = i + 1;
    } else if (inTagCounter === 0 && c === ':' && DeffableCommandLabels.has(contextualLabel)) {
      const part = arg.slice(lastColor, i);
      if (part.startsWith('def.') && !part.includes(CHAR_TAG_START) && !part.includes(' ')) {
        output += `<span class="script_${defaultColor}">def.</span><span class="script_def_name">${arg.slice(lastColor + 'def.'.length, i)}</span>`;
        lastColor = i;
      }
    } else if ((c === ' ' || c === '\n') && !quoted && canQuote && inTagCounter === 0) {
      output += `<span class="script_${defaultColor}">${arg.slice(lastColor, i)}</span>${c}`;
      lastColor = i + 1;
      if (!quoted) {
        inTagCounter = 0;
        defaultColor = referenceDefault;
        if (arg.slice(i + 1).length > 0 && arg[i + 1] !== ' ' && arg[i + 1] !== '\n') {
          spaces++;
        }
      }
      const nextSp = arg.indexOf(' ', i + 1);
      const nextNl = arg.indexOf('\n', i + 1);
      const nextSpace = nextSp === -1 ? nextNl : nextNl === -1 ? nextSp : Math.min(nextSp, nextNl);
      const nextArg = nextSpace === -1 ? arg.slice(i + 1) : arg.slice(i + 1, nextSpace);
      if (!quoted && canQuote && nextArg.length > 0) {
        if (IfOperators.has(nextArg) && IfCommandLabels.has(contextualLabel)) {
          output += `<span class="script_colon">${arg.slice(i + 1, i + 1 + nextArg.length)}</span>`;
          i += nextArg.length;
          lastColor = i + 1;
        } else if (nextArg.startsWith('as:') && !nextArg.includes(CHAR_TAG_START) && (contextualLabel === 'cmd:foreach' || contextualLabel === 'cmd:repeat')) {
          output += `<span class="script_normal">as:</span><span class="script_def_name">${arg.slice(i + 1 + 'as:'.length, i + 1 + nextArg.length)}</span>`;
          i += nextArg.length;
          lastColor = i + 1;
        } else if (nextArg.startsWith('key:') && !nextArg.includes(CHAR_TAG_START) && contextualLabel === 'cmd:foreach') {
          output += `<span class="script_normal">key:</span><span class="script_def_name">${arg.slice(i + 1 + 'key:'.length, i + 1 + nextArg.length)}</span>`;
          i += nextArg.length;
          lastColor = i + 1;
        } else if (spaces === 1 && (contextualLabel === 'cmd:define' || contextualLabel === 'cmd:definemap')) {
          let colonIndex = nextArg.indexOf(':');
          if (colonIndex === -1) colonIndex = nextArg.length;
          const tagMark = nextArg.indexOf(CHAR_TAG_START);
          if (tagMark === -1 || tagMark > colonIndex) {
            const defSlice = arg.slice(i + 1, i + 1 + colonIndex);
            output += `<span class="script_def_name">${defSlice}</span>`;
            i += colonIndex;
            lastColor = i + 1;
            const argStart = defSlice[0];
            if (!quoted && canQuote && (argStart === '"' || argStart === "'")) {
              const quoteClosedInSlice = defSlice.length > 1 && defSlice.indexOf(argStart, 1) !== -1;
              if (!quoteClosedInSlice) {
                quoted = true;
                defaultColor = argStart === '"' ? 'quote_double' : 'quote_single';
                quoteMode = argStart;
              }
            }
          }
        }
      }
    }
  }

  if (lastColor < arg.length) {
    output += `<span class="script_${defaultColor}">${arg.slice(lastColor)}</span>`;
  }
  return output.replace(new RegExp(CHAR_TAG_START, 'g'), '&lt;').replace(new RegExp(CHAR_TAG_END, 'g'), '&gt;');
}

const SYNTAX_OPENERS = new Map<string, { className: string; openHtml: string }>([
  ['<', { className: 'syntax_fillable', openHtml: '&lt;' }],
  ['{', { className: 'syntax_default', openHtml: '{' }],
  ['[', { className: 'syntax_required', openHtml: '[' }],
  ['(', { className: 'syntax_optional', openHtml: '(' }],
]);

const SYNTAX_CLOSERS = new Map<string, { open: string; closeHtml: string }>([
  ['>', { open: '<', closeHtml: '&gt;' }],
  ['}', { open: '{', closeHtml: '}' }],
  [']', { open: '[', closeHtml: ']' }],
  [')', { open: '(', closeHtml: ')' }],
]);

export function htmlizeSyntax(syntax: string): string {
  const trimmed = (syntax || '').trim();
  if (!trimmed) return '';

  const firstSpace = trimmed.indexOf(' ');
  const cmd = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trimStart();

  let output = `<span class="syntax_command">${escapeForHTML(cmd)}</span>`;
  if (!rest) {
    return `<code class="syntax-code">${output}</code>`;
  }
  output += ' ';

  const stack: string[] = [];
  let fillableDepth = 0;

  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];

    const opener = SYNTAX_OPENERS.get(c);
    if (opener) {
      stack.push(c);
      if (c === '<') fillableDepth++;
      output += `<span class="${opener.className}">${opener.openHtml}`;
      continue;
    }

    const closer = SYNTAX_CLOSERS.get(c);
    if (closer) {
      const matchIdx = stack.lastIndexOf(closer.open);
      if (matchIdx === -1) {
        output += closer.closeHtml;
      } else {
        while (stack.length - 1 > matchIdx) {
          const unclosed = stack.pop();
          if (unclosed === '<') fillableDepth--;
          output += '</span>';
        }
        const popped = stack.pop();
        if (popped === '<') fillableDepth--;
        output += `${closer.closeHtml}</span>`;
      }
      continue;
    }

    if (c === '&') {
      output += '&amp;';
    } else if (c === '"') {
      output += '&quot;';
    } else if (c === "'") {
      output += '&#39;';
    } else if (fillableDepth > 0) {
      // Keep placeholder internals (e.g. <#.#>) uniformly highlighted as syntax_fillable.
      output += c;
    } else if (c === ':') {
      output += '<span class="syntax_colon">:</span>';
    } else if (c === '.' && rest.startsWith('...', i)) {
      output += '<span class="syntax_list">...</span>';
      i += 2;
    } else if (c === '|') {
      // Preserve logical OR `||` (e.g. if/while `(&&/|| ...)`) in its surrounding scope color;
      // highlight single `|` and `|...` as list delimiters.
      if (rest[i + 1] === '|') {
        output += '||';
        i++;
      } else if (rest.startsWith('|...', i)) {
        output += '<span class="syntax_list">|...</span>';
        i += 3;
      } else {
        output += '<span class="syntax_list">|</span>';
      }
    } else if (c === '/') {
      output += '<span class="syntax_list">/</span>';
    } else {
      output += c;
    }
  }

  while (stack.length > 0) {
    stack.pop();
    output += '</span>';
  }

  return `<code class="syntax-code">${output}</code>`;
}

export function parseLinksHelper(content: string): string {
  if (!content) return '';
  const linkStart = content.indexOf('<@link');
  if (linkStart === -1) {
    return escapeQuickSimple(content);
  }
  let tagMarks = 0;
  let linkEnd = -1;
  for (let i = linkStart + 1; i < content.length; i++) {
    if (content[i] === '<') {
      tagMarks++;
    } else if (content[i] === '>') {
      if (tagMarks === 0) {
        linkEnd = i;
        break;
      }
      tagMarks--;
    }
  }
  if (linkEnd === -1) {
    return escapeQuickSimple(content);
  }

  const rawLinkContent = content.slice(linkStart + '<@link '.length, linkEnd);
  const spaceIdx = rawLinkContent.indexOf(' ');
  const linkType = (spaceIdx === -1 ? rawLinkContent : rawLinkContent.slice(0, spaceIdx)).toLowerCase();
  const linkTarget = spaceIdx === -1 ? '' : rawLinkContent.slice(spaceIdx + 1);

  const escapedName = escapeForHTML(linkTarget);
  const targetName = urlSafe(linkTarget);

  let prefix = '';
  let fixedLink = '';

  const internalSlug = encodeURIComponent(linkTarget.trim().toLowerCase());

  switch (linkType) {
    case 'url': {
      const rewrittenGuide = rewriteGuideHref(targetName, defaultGuideUrl());
      if (rewrittenGuide || targetName.startsWith('https://')) {
        const finalUrl = rewrittenGuide || targetName;
        const finalLabel = rewrittenGuide ? escapeForHTML(rewrittenGuide) : escapedName;
        prefix = '<span title="External Link">&#x1f517;</span>';
        fixedLink = `<a class="meta_link_anchor" href="${escapeHtmlAttr(finalUrl)}" target="_blank" rel="noopener noreferrer">${finalLabel}</a>`;
      } else {
        prefix = '';
        fixedLink = 'Link Blocked';
      }
      break;
    }
    case 'command':
      prefix = 'Command:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Commands/${internalSlug}">${escapedName}</a>`;
      break;
    case 'tag': {
      prefix = 'Tag:';
      const tagSlug = encodeURIComponent(cleanTag(linkTarget).trim().toLowerCase());
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Tags/${tagSlug}">${escapedName}</a>`;
      break;
    }
    case 'event':
      prefix = 'Event:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Events/${internalSlug}">${escapedName}</a>`;
      break;
    case 'mechanism':
      prefix = 'Mechanism:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Mechanisms/${internalSlug}">${escapedName}</a>`;
      break;
    case 'action':
      prefix = 'Action:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Actions/${internalSlug}">${escapedName}</a>`;
      break;
    case 'language':
      prefix = 'Language:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Languages/${internalSlug}">${escapedName}</a>`;
      break;
    case 'objecttype':
      prefix = 'ObjectType:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/ObjectTypes/${internalSlug}">${escapedName}</a>`;
      break;
    case 'property':
      prefix = 'Property:';
      fixedLink = `<a class="meta_link_anchor" href="/Docs/Mechanisms/${internalSlug}">${escapedName}</a>`;
      break;
    default:
      prefix = '';
      fixedLink = 'Error Invalid Link';
      break;
  }

  const preText = escapeQuickSimple(content.slice(0, linkStart));
  const postText = parseLinksHelper(content.slice(linkEnd + 1));
  const linkedSpan = prefix
    ? `<span class="meta_link_badge"><span class="meta_url">${prefix}</span>${fixedLink}</span>`
    : fixedLink;
  return `${preText}${linkedSpan}${postText}`;
}

export function parseAndEscape(content: string): string {
  if (!content) return '';
  const codeBlockStart = content.indexOf('<code>');
  if (codeBlockStart === -1) {
    return parseLinksHelper(content);
  }
  const codeBlockEnd = content.indexOf('</code>', codeBlockStart);
  if (codeBlockEnd === -1) {
    return parseLinksHelper(content);
  }
  const beforeRaw = content.slice(0, codeBlockStart).replace(/\r?\n+$/, '');
  const beforeBlock = parseLinksHelper(beforeRaw);
  const code = highlight(content.slice(codeBlockStart + '<code>'.length, codeBlockEnd));
  const afterRaw = content.slice(codeBlockEnd + '</code>'.length).replace(/^\r?\n+/, '');
  const afterBlock = parseAndEscape(afterRaw);
  return `${beforeBlock}${code}${afterBlock}`;
}

export function htmlizeTags(
  tags: string[],
  tagLookup?: (cleanedName: string) => { cleanedName: string; description: string } | null
): string {
  if (!tags || tags.length === 0) return '';
  let output = '';
  for (const tag of tags) {
    const space = tag.indexOf(' ');
    const tagName = space === -1 ? tag : tag.slice(0, space);
    const tagExtra = space === -1 ? '' : tag.slice(space + 1);

    const properName = `<code>${compactHighlightedHtml(colorArgument(escapeForHTML(tagName), false, 'meta-hl'))}</code>`;
    if (tagExtra) {
      output += `${properName} ${parseAndEscape(tagExtra)}\n<br>`;
    } else {
      const found = tagLookup ? tagLookup(tagName) : null;
      if (!found) {
        const low = tagName.toLowerCase();
        output += `${escapeForHTML(tagName)}${low === 'none' || low === 'todo' ? '' : ' ERROR: TAG INVALID'}\n<br>`;
      } else {
        const encodedTag = encodeURIComponent(found.cleanedName);
        const rawDesc = (found.description || '').replace(/\r/g, '');
        const nlIdx = rawDesc.indexOf('\n');
        const codeIdx = rawDesc.indexOf('<code>');
        let cutIdx = -1;
        if (nlIdx !== -1 && codeIdx !== -1) cutIdx = Math.min(nlIdx, codeIdx);
        else if (nlIdx !== -1) cutIdx = nlIdx;
        else if (codeIdx !== -1) cutIdx = codeIdx;
        const truncated = cutIdx !== -1;
        const firstLine = (truncated ? rawDesc.slice(0, cutIdx) : rawDesc).trimEnd();
        const desc = parseLinksHelper(firstLine) + (truncated ? ` <a href="/Docs/Tags/${encodedTag}">(...)</a>` : '');
        output += `<a href="/Docs/Tags/${encodedTag}">${properName}</a> ${desc}\n<br>`;
      }
    }
  }
  return output;
}
