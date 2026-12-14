import JSZip from 'jszip';
import type { QuestionType, WordRawQuestion } from '../types/exam';
import { CHOICE_LETTERS, readGroup } from './mathParser';
import { tryConvertTableToTkzTab } from './bbtTableConverter';

// ---------------------------------------------------------------------------
// 1. Minimal, zero-dependency XML tree parser (works identically in Browser & Node)
// ---------------------------------------------------------------------------

interface XmlNode {
  tag: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text?: string;
}

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, ent: string) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    if (ent.startsWith('#')) {
      const code = parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return '';
  });
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { tag: '#root', localName: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      const tail = xml.slice(i);
      if (tail) {
        stack[stack.length - 1].children.push({
          tag: '#text',
          localName: '#text',
          attrs: {},
          children: [],
          text: decodeXmlEntities(tail),
        });
      }
      break;
    }

    if (lt > i) {
      const textChunk = xml.slice(i, lt);
      stack[stack.length - 1].children.push({
        tag: '#text',
        localName: '#text',
        attrs: {},
        children: [],
        text: decodeXmlEntities(textChunk),
      });
    }

    // Comment <!-- ... -->
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const cdata = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      stack[stack.length - 1].children.push({
        tag: '#text',
        localName: '#text',
        attrs: {},
        children: [],
        text: cdata,
      });
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Processing instruction <? ... ?> or <!DOCTYPE ...>
    if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const end = xml.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag </tag>
    if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt + 2);
      if (stack.length > 1) {
        stack.pop();
      }
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Opening or self-closing tag
    let cursor = lt + 1;
    while (cursor < len && !/[\s/>]/.test(xml[cursor])) cursor++;
    const tag = xml.slice(lt + 1, cursor);
    const colon = tag.indexOf(':');
    const localName = colon >= 0 ? tag.slice(colon + 1) : tag;

    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(xml[cursor])) cursor++;
      if (cursor >= len) break;
      if (xml[cursor] === '>') {
        cursor++;
        break;
      }
      if (xml[cursor] === '/' && xml[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        break;
      }

      const attrStart = cursor;
      while (cursor < len && !/[\s=/>]/.test(xml[cursor])) cursor++;
      const attrName = xml.slice(attrStart, cursor);
      while (cursor < len && /\s/.test(xml[cursor])) cursor++;

      let attrVal = '';
      if (xml[cursor] === '=') {
        cursor++;
        while (cursor < len && /\s/.test(xml[cursor])) cursor++;
        const quote = xml[cursor];
        if (quote === '"' || quote === "'") {
          cursor++;
          const valStart = cursor;
          const valEnd = xml.indexOf(quote, valStart);
          if (valEnd === -1) {
            attrVal = decodeXmlEntities(xml.slice(valStart));
            cursor = len;
          } else {
            attrVal = decodeXmlEntities(xml.slice(valStart, valEnd));
            cursor = valEnd + 1;
          }
        } else {
          const valStart = cursor;
          while (cursor < len && !/[\s/>]/.test(xml[cursor])) cursor++;
          attrVal = decodeXmlEntities(xml.slice(valStart, cursor));
        }
      }
      if (attrName) {
        attrs[attrName] = attrVal;
        const ac = attrName.indexOf(':');
        if (ac >= 0) {
          const shortName = attrName.slice(ac + 1);
          if (!(shortName in attrs)) {
            attrs[shortName] = attrVal;
          }
        }
      }
    }

    const node: XmlNode = { tag, localName, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
    i = cursor;
  }

  return root;
}

function childByLocal(node: XmlNode | undefined, localName: string): XmlNode | undefined {
  return node?.children.find((c) => c.localName === localName);
}

function childrenByLocal(node: XmlNode | undefined, localName: string): XmlNode[] {
  return node ? node.children.filter((c) => c.localName === localName) : [];
}

function descendantsByLocal(node: XmlNode | undefined, localName: string): XmlNode[] {
  const out: XmlNode[] = [];
  if (!node) return out;
  const walk = (n: XmlNode) => {
    for (const c of n.children) {
      if (c.localName === localName) out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

function getAllText(node: XmlNode | undefined): string {
  if (!node) return '';
  if (node.localName === '#text') return node.text || '';
  return node.children.map(getAllText).join('');
}

function getAttr(node: XmlNode | undefined, name: string): string {
  if (!node) return '';
  return node.attrs[name] ?? '';
}

// ---------------------------------------------------------------------------
// 2. Office Math (OMML: m:oMath / m:oMathPara) -> Clean LaTeX Converter
// ---------------------------------------------------------------------------

const UNICODE_MATH_MAP: Record<string, string> = {
  '\u2212': '-', // minus sign
  '\u2013': '-', // en dash in math
  '\u2032': "'", // prime
  '\u2033': "''",
  '\u2034': "'''",
  '\u221E': '\\infty ',
  '\u2264': '\\le ',
  '\u2265': '\\ge ',
  '\u2260': '\\ne ',
  '\u2248': '\\approx ',
  '\u2261': '\\equiv ',
  '\u00B1': '\\pm ',
  '\u2213': '\\mp ',
  '\u00D7': '\\times ',
  '\u00B7': '\\cdot ',
  '\u22C5': '\\cdot ',
  '\u00F7': '\\div ',
  '\u00B0': '^\\circ ',
  '\u21D2': '\\Rightarrow ',
  '\u21D4': '\\Leftrightarrow ',
  '\u2192': '\\to ',
  '\u2190': '\\leftarrow ',
  '\u21A6': '\\mapsto ',
  '\u2208': '\\in ',
  '\u2209': '\\notin ',
  '\u2282': '\\subset ',
  '\u2286': '\\subseteq ',
  '\u2283': '\\supset ',
  '\u2287': '\\supseteq ',
  '\u222A': '\\cup ',
  '\u2229': '\\cap ',
  '\u2205': '\\varnothing ',
  '\u2200': '\\forall ',
  '\u2203': '\\exists ',
  '\u22A5': '\\perp ',
  '\u2225': '\\parallel ',
  '\u2220': '\\angle ',
  '\u2206': '\\Delta ',
  '\u211D': '\\mathbb{R}',
  '\u2124': '\\mathbb{Z}',
  '\u2115': '\\mathbb{N}',
  '\u211A': '\\mathbb{Q}',
  '\u2102': '\\mathbb{C}',
  '\u03B1': '\\alpha ',
  '\u03B2': '\\beta ',
  '\u03B3': '\\gamma ',
  '\u03B4': '\\delta ',
  '\u0394': '\\Delta ',
  '\u03B5': '\\varepsilon ',
  '\u03F5': '\\epsilon ',
  '\u03B6': '\\zeta ',
  '\u03B7': '\\eta ',
  '\u03B8': '\\theta ',
  '\u03BB': '\\lambda ',
  '\u03BC': '\\mu ',
  '\u03C0': '\\pi ',
  '\u03C1': '\\rho ',
  '\u03C3': '\\sigma ',
  '\u03A3': '\\Sigma ',
  '\u03C4': '\\tau ',
  '\u03C6': '\\varphi ',
  '\u03D5': '\\phi ',
  '\u03C9': '\\omega ',
  '\u03A9': '\\Omega ',
  '\u2026': '\\ldots ',
  '\u22EF': '\\cdots ',
};

const KNOWN_MATH_FUNCS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'lg',
  'exp',
  'lim',
  'max',
  'min',
  'sup',
  'inf',
  'det',
  'gcd',
  'deg',
  'arg',
]);

function mapOmmlChars(raw: string): string {
  let out = '';
  for (const ch of raw.normalize('NFC')) {
    if (ch in UNICODE_MATH_MAP) {
      out += UNICODE_MATH_MAP[ch];
    } else if (ch === '{') {
      out += '\\{';
    } else if (ch === '}') {
      out += '\\}';
    } else if (ch === '\u00A0') {
      out += ' ';
    } else {
      out += ch;
    }
  }
  return out;
}

function mapDelimiter(chr: string, side: 'left' | 'right'): string {
  const c = chr.trim();
  if (!c) return '.';
  if (c === '{') return '\\{';
  if (c === '}') return '\\}';
  if (c === '|') return '|';
  if (c === '‖' || c === '||') return '\\|';
  if (c === '⟨' || c === '<') return side === 'left' ? '\\langle ' : '\\rangle ';
  if (c === '⟩' || c === '>') return side === 'right' ? '\\rangle ' : '\\langle ';
  if (c === '(' || c === ')' || c === '[' || c === ']') return c;
  return c;
}

function wrapArg(expr: string): string {
  const trimmed = expr.trim();
  if (!trimmed) return '{}';
  return `{${trimmed}}`;
}

function convertOmmlNode(node: XmlNode): string {
  const name = node.localName;

  if (name === '#text') return '';

  // Run inside OMML
  if (name === 'r') {
    const rPr = childByLocal(node, 'rPr');
    const scr = getAttr(childByLocal(rPr, 'scr'), 'val');
    const isNormal = Boolean(childByLocal(rPr, 'nor'));
    const rawText = childrenByLocal(node, 't')
      .map((t) => getAllText(t))
      .join('');
    if (!rawText) return '';

    if (scr === 'double-struck' && /^[A-Z]+$/.test(rawText.trim())) {
      return `\\mathbb{${rawText.trim()}}`;
    }

    const mapped = mapOmmlChars(rawText);
    // If normal text contains Vietnamese diacritics or spaces between words, wrap in \text{...}
    if (isNormal && /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i.test(rawText)) {
      return `\\text{${rawText}}`;
    }
    return mapped;
  }

  // Fraction: m:f
  if (name === 'f') {
    const fPr = childByLocal(node, 'fPr');
    const fType = getAttr(childByLocal(fPr, 'type'), 'val');
    const num = convertOmmlChildren(childByLocal(node, 'num')).trim();
    const den = convertOmmlChildren(childByLocal(node, 'den')).trim();
    if (fType === 'noBar') {
      return `\\binom{${num}}{${den}}`;
    }
    if (fType === 'lin') {
      return `${num}/${den}`;
    }
    return `\\dfrac{${num}}{${den}}`;
  }

  // Radical: m:rad
  if (name === 'rad') {
    const radPr = childByLocal(node, 'radPr');
    const degHide = getAttr(childByLocal(radPr, 'degHide'), 'val');
    const deg = degHide === '1' || degHide === 'on' ? '' : convertOmmlChildren(childByLocal(node, 'deg')).trim();
    const body = convertOmmlChildren(childByLocal(node, 'e')).trim();
    return deg ? `\\sqrt[${deg}]{${body}}` : `\\sqrt{${body}}`;
  }

  // Superscript: m:sSup
  if (name === 'sSup') {
    const base = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const sup = convertOmmlChildren(childByLocal(node, 'sup')).trim();
    return `${base}^${wrapArg(sup)}`;
  }

  // Subscript: m:sSub
  if (name === 'sSub') {
    const base = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const sub = convertOmmlChildren(childByLocal(node, 'sub')).trim();
    return `${base}_${wrapArg(sub)}`;
  }

  // Subscript + Superscript: m:sSubSup
  if (name === 'sSubSup') {
    const base = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const sub = convertOmmlChildren(childByLocal(node, 'sub')).trim();
    const sup = convertOmmlChildren(childByLocal(node, 'sup')).trim();
    return `${base}_${wrapArg(sub)}^${wrapArg(sup)}`;
  }

  // Pre-sub-sup: m:sPre
  if (name === 'sPre') {
    const base = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const sub = convertOmmlChildren(childByLocal(node, 'sub')).trim();
    const sup = convertOmmlChildren(childByLocal(node, 'sup')).trim();
    return `{}_${wrapArg(sub)}^${wrapArg(sup)}${base}`;
  }

  // Delimiters: m:d  (parentheses, brackets, absolute value, system of equations { ...)
  if (name === 'd') {
    const dPr = childByLocal(node, 'dPr');
    const begEl = childByLocal(dPr, 'begChr');
    const endEl = childByLocal(dPr, 'endChr');
    const sepEl = childByLocal(dPr, 'sepChr');
    const begRaw = begEl ? getAttr(begEl, 'val') : '(';
    const endRaw = endEl ? getAttr(endEl, 'val') : ')';
    const sepRaw = sepEl ? getAttr(sepEl, 'val') : ',';

    const innerParts = childrenByLocal(node, 'e').map((e) => convertOmmlChildren(e).trim());
    const inner = innerParts.join(sepRaw ? `${sepRaw} ` : ' ');

    const needsStretchy =
      inner.includes('\\dfrac') ||
      inner.includes('\\frac') ||
      inner.includes('\\begin{') ||
      inner.includes('\\int') ||
      inner.includes('\\sum') ||
      !endRaw ||
      !begRaw;

    if (needsStretchy) {
      return `\\left${mapDelimiter(begRaw, 'left')}${inner}\\right${mapDelimiter(endRaw, 'right')}`;
    }
    const leftSimple = begRaw === '{' ? '\\{' : begRaw;
    const rightSimple = endRaw === '}' ? '\\}' : endRaw;
    return `${leftSimple}${inner}${rightSimple}`;
  }

  // Accents: m:acc (vectors, angle hats, bars, tildes)
  if (name === 'acc') {
    const accPr = childByLocal(node, 'accPr');
    const chr = getAttr(childByLocal(accPr, 'chr'), 'val');
    const body = convertOmmlChildren(childByLocal(node, 'e')).trim();
    if (
      chr === '\u20D7' ||
      chr === '\u2192' ||
      chr === '\u27F6' ||
      chr === '\u21C0' ||
      chr === '\u21C1' ||
      chr === '→'
    ) {
      return `\\overrightarrow{${body}}`;
    }
    if (chr === '\u20D6' || chr === '\u2190' || chr === '\u27F5' || chr === '←') {
      return `\\overleftarrow{${body}}`;
    }
    if (chr === '\u20E1' || chr === '\u2194' || chr === '\u27F7' || chr === '↔') {
      return `\\overleftrightarrow{${body}}`;
    }
    if (chr === '\u0302' || chr === '\u02C6' || chr === '^') {
      return `\\widehat{${body}}`;
    }
    if (chr === '\u0304' || chr === '\u0305' || chr === '¯') {
      return `\\overline{${body}}`;
    }
    if (chr === '\u0303' || chr === '~') {
      return `\\widetilde{${body}}`;
    }
    if (chr === '\u0307') {
      return `\\dot{${body}}`;
    }
    if (chr === '\u0308') {
      return `\\ddot{${body}}`;
    }
    // Default Word accent when chr is omitted is circumflex (hat)
    return `\\widehat{${body}}`;
  }

  // Bar: m:bar
  if (name === 'bar') {
    const barPr = childByLocal(node, 'barPr');
    const pos = getAttr(childByLocal(barPr, 'pos'), 'val');
    const body = convertOmmlChildren(childByLocal(node, 'e')).trim();
    return pos === 'bot' ? `\\underline{${body}}` : `\\overline{${body}}`;
  }

  // N-ary operator: m:nary (integral, sum, product)
  if (name === 'nary') {
    const naryPr = childByLocal(node, 'naryPr');
    const chr = getAttr(childByLocal(naryPr, 'chr'), 'val') || '\u222B';
    const subHide = getAttr(childByLocal(naryPr, 'subHide'), 'val');
    const supHide = getAttr(childByLocal(naryPr, 'supHide'), 'val');
    let op = '\\int';
    if (chr === '\u2211' || chr === '∑') op = '\\sum';
    else if (chr === '\u220F' || chr === '∏') op = '\\prod';
    else if (chr === '\u222C') op = '\\iint';
    else if (chr === '\u222D') op = '\\iiint';
    else if (chr === '\u222E') op = '\\oint';
    else if (chr === '\u22C3') op = '\\bigcup';
    else if (chr === '\u22C2') op = '\\bigcap';

    const sub = subHide === '1' ? '' : convertOmmlChildren(childByLocal(node, 'sub')).trim();
    const sup = supHide === '1' ? '' : convertOmmlChildren(childByLocal(node, 'sup')).trim();
    const body = convertOmmlChildren(childByLocal(node, 'e')).trim();
    return `${op}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''} ${body}`;
  }

  // Function application: m:func (sin, cos, lim, log, max, min...)
  if (name === 'func') {
    const fNameNode = childByLocal(node, 'fName');
    const rawFName = convertOmmlChildren(fNameNode).trim();
    const body = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const cleanName = rawFName.replace(/\s+/g, '');
    if (KNOWN_MATH_FUNCS.has(cleanName)) {
      return `\\${cleanName} ${body}`;
    }
    return `${rawFName} ${body}`;
  }

  // Lower limit: m:limLow (e.g., lim_{x \to 0})
  if (name === 'limLow') {
    const base = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const lim = convertOmmlChildren(childByLocal(node, 'lim')).trim();
    const cleanBase = base.replace(/\s+/g, '');
    const fn = KNOWN_MATH_FUNCS.has(cleanBase) ? `\\${cleanBase}` : base;
    return `${fn}_{${lim}}`;
  }

  // Upper limit: m:limUpp (Word often uses limUpp with → for multi-letter vectors!)
  if (name === 'limUpp') {
    const base = convertOmmlChildren(childByLocal(node, 'e')).trim();
    const lim = convertOmmlChildren(childByLocal(node, 'lim')).trim();
    if (lim === '\\to' || lim === '\\rightarrow' || lim === '→' || lim === '\u20D7' || lim === '\u27F6') {
      return `\\overrightarrow{${base}}`;
    }
    if (lim === '\\leftarrow' || lim === '←' || lim === '\u20D6') {
      return `\\overleftarrow{${base}}`;
    }
    if (lim === '\\leftrightarrow' || lim === '↔' || lim === '\u20E1') {
      return `\\overleftrightarrow{${base}}`;
    }
    return `\\overset{${lim}}{${base}}`;
  }

  // Matrix: m:m
  if (name === 'm') {
    const rows = childrenByLocal(node, 'mr').map((mr) =>
      childrenByLocal(mr, 'e')
        .map((cell) => convertOmmlChildren(cell).trim())
        .join(' & '),
    );
    if (rows.length === 0) return '';
    // Single-column matrix is commonly used in Word for systems of equations
    const isSingleCol = childrenByLocal(node, 'mr').every((mr) => childrenByLocal(mr, 'e').length <= 1);
    if (isSingleCol) {
      return `\\begin{aligned}${rows.join(' \\\\ ')}\\end{aligned}`;
    }
    return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
  }

  // Equation array: m:eqArr
  if (name === 'eqArr') {
    const rows = childrenByLocal(node, 'e').map((row) => convertOmmlChildren(row).trim());
    if (rows.length === 0) return '';
    return `\\begin{aligned}${rows.join(' \\\\ ')}\\end{aligned}`;
  }

  // Group character (Word uses groupChr with → for stretchy multi-letter vectors, or braces for over/underbrace)
  if (name === 'groupChr') {
    const pr = childByLocal(node, 'groupChrPr');
    const chr = getAttr(childByLocal(pr, 'chr'), 'val');
    const pos = getAttr(childByLocal(pr, 'pos'), 'val');
    const body = convertOmmlChildren(childByLocal(node, 'e')).trim();
    if (chr === '\u2192' || chr === '\u27F6' || chr === '\u20D7' || chr === '→') {
      return `\\overrightarrow{${body}}`;
    }
    if (chr === '\u2190' || chr === '\u27F5' || chr === '\u20D6' || chr === '←') {
      return `\\overleftarrow{${body}}`;
    }
    if (chr === '\u2194' || chr === '\u27F7' || chr === '\u20E1' || chr === '↔') {
      return `\\overleftrightarrow{${body}}`;
    }
    return pos === 'top' ? `\\overbrace{${body}}` : `\\underbrace{${body}}`;
  }

  // Skip property nodes
  if (name.endsWith('Pr')) return '';

  // Transparent containers: m:oMath, m:oMathPara, m:e, m:box, m:borderBox, m:phant, w:r, etc.
  return convertOmmlChildren(node);
}

function convertOmmlChildren(node: XmlNode | undefined): string {
  if (!node) return '';
  return node.children.map(convertOmmlNode).join('');
}

export function convertOmmlElementToLatex(ommlNode: XmlNode): string {
  const raw = convertOmmlChildren(ommlNode)
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:)])/g, '$1')
    .replace(/(\()\s+/g, '$1')
    .trim();
  return raw;
}

// ---------------------------------------------------------------------------
// 3. Word Styling, Numbering & Image Helpers
// ---------------------------------------------------------------------------

interface NumberingLevel {
  numFmt: string;
  start: number;
  lvlText: string;
}

interface NumberingMap {
  /** numId -> ilvl -> level definition */
  byNumId: Map<string, Map<number, NumberingLevel>>;
}

function parseNumberingXml(xml: string | null): NumberingMap {
  const byNumId = new Map<string, Map<number, NumberingLevel>>();
  if (!xml) return { byNumId };

  const doc = parseXml(xml);
  const abstractMap = new Map<string, Map<number, NumberingLevel>>();

  for (const abs of descendantsByLocal(doc, 'abstractNum')) {
    const absId = getAttr(abs, 'abstractNumId');
    if (!absId) continue;
    const levels = new Map<number, NumberingLevel>();
    for (const lvl of childrenByLocal(abs, 'lvl')) {
      const ilvl = Number(getAttr(lvl, 'ilvl') || '0');
      const numFmt = getAttr(childByLocal(lvl, 'numFmt'), 'val') || 'decimal';
      const start = Number(getAttr(childByLocal(lvl, 'start'), 'val') || '1') || 1;
      const lvlText = getAttr(childByLocal(lvl, 'lvlText'), 'val') || '%1.';
      levels.set(ilvl, { numFmt, start, lvlText });
    }
    abstractMap.set(absId, levels);
  }

  for (const num of descendantsByLocal(doc, 'num')) {
    const numId = getAttr(num, 'numId');
    const absId = getAttr(childByLocal(num, 'abstractNumId'), 'val');
    if (!numId || !absId) continue;
    const base = abstractMap.get(absId);
    if (!base) continue;
    const cloned = new Map<number, NumberingLevel>();
    base.forEach((v, k) => cloned.set(k, { ...v }));
    for (const ov of childrenByLocal(num, 'lvlOverride')) {
      const ilvl = Number(getAttr(ov, 'ilvl') || '0');
      const startOv = Number(getAttr(childByLocal(ov, 'startOverride'), 'val') || '0');
      const cur = cloned.get(ilvl);
      if (cur && startOv > 0) {
        cur.start = startOv;
      }
    }
    byNumId.set(numId, cloned);
  }

  return { byNumId };
}

function formatListNumber(val: number, fmt: string): string {
  if (fmt === 'upperLetter') {
    return String.fromCharCode(64 + Math.max(1, Math.min(26, val)));
  }
  if (fmt === 'lowerLetter') {
    return String.fromCharCode(96 + Math.max(1, Math.min(26, val)));
  }
  if (fmt === 'upperRoman') {
    const romans: Array<[number, string]> = [
      [10, 'X'],
      [9, 'IX'],
      [5, 'V'],
      [4, 'IV'],
      [1, 'I'],
    ];
    let n = val;
    let out = '';
    for (const [v, s] of romans) {
      while (n >= v) {
        out += s;
        n -= v;
      }
    }
    return out || String(val);
  }
  if (fmt === 'lowerRoman') {
    return formatListNumber(val, 'upperRoman').toLowerCase();
  }
  return String(val);
}

function isRedHex(hex: string): boolean {
  const clean = hex.replace(/^#/, '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return r >= 165 && g <= 95 && b <= 95;
}

function isShadedCell(tcNode: XmlNode): boolean {
  const tcPr = childByLocal(tcNode, 'tcPr');
  const shd = childByLocal(tcPr, 'shd');
  if (!shd) return false;
  const fill = getAttr(shd, 'fill').toUpperCase().trim();
  const val = getAttr(shd, 'val').toLowerCase().trim();
  if (fill && fill !== 'AUTO' && fill !== 'FFFFFF' && fill !== 'NONE') {
    return true;
  }
  if (val && val !== 'clear' && val !== 'nil' && val !== 'none') {
    return true;
  }
  return false;
}

function getMimeTypeForMedia(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return null;
}

function isLegacyVectorMedia(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.wmf') || lower.endsWith('.emf') || lower.endsWith('.bin');
}

async function compressDataUrlInBrowser(dataUrl: string, mime: string): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  if (mime === 'image/svg+xml' || dataUrl.length < 180_000) return dataUrl;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 1100;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxDim || h > maxDim) {
          const scale = Math.min(maxDim / w, maxDim / h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const compressed = canvas.toDataURL('image/jpeg', 0.85);
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function buildMediaMap(zip: JSZip): Promise<{
  rels: Map<string, string>;
  dataUrls: Map<string, string>;
  legacyRIds: Set<string>;
}> {
  const rels = new Map<string, string>();
  const dataUrls = new Map<string, string>();
  const legacyRIds = new Set<string>();

  const relsXml = await zip.file('word/_rels/document.xml.rels')?.async('string');
  if (!relsXml) return { rels, dataUrls, legacyRIds };

  const relDoc = parseXml(relsXml);
  for (const rel of descendantsByLocal(relDoc, 'Relationship')) {
    const id = getAttr(rel, 'Id');
    const target = getAttr(rel, 'Target');
    if (!id || !target) continue;
    const normalizedPath = target.startsWith('/')
      ? target.replace(/^\/+/, '')
      : target.startsWith('word/')
        ? target
        : `word/${target.replace(/^\.\//, '')}`;
    rels.set(id, normalizedPath);

    const mime = getMimeTypeForMedia(normalizedPath);
    if (mime) {
      const entry = zip.file(normalizedPath);
      if (entry) {
        const b64 = await entry.async('base64');
        const rawUrl = `data:${mime};base64,${b64}`;
        const finalUrl = await compressDataUrlInBrowser(rawUrl, mime);
        dataUrls.set(id, finalUrl);
      }
    } else if (isLegacyVectorMedia(normalizedPath)) {
      legacyRIds.add(id);
    }
  }

  return { rels, dataUrls, legacyRIds };
}

// ---------------------------------------------------------------------------
// 4. Structured Table & Paragraph Extraction from word/document.xml
// ---------------------------------------------------------------------------

interface ExtractedTableCell {
  text: string;
  shaded: boolean;
  colSpan: number;
  vMerge: 'restart' | 'continue' | 'none';
  vAlign: 'top' | 'center' | 'bottom' | '';
  hasDoubleLeftBorder: boolean;
  hasDoubleRightBorder: boolean;
  rawLines: string[];
}

interface DocxExtractionState {
  dataUrls: Map<string, string>;
  legacyRIds: Set<string>;
  numbering: NumberingMap;
  counters: Map<string, Map<number, number>>;
  imagesById: Record<string, string>;
  equationCount: number;
  imageCount: number;
  tableCount: number;
  bbtTableCount: number;
  legacyOleCount: number;
  redOrUnderlineAnswerCount: number;
  extractedShadedMcKeys: Map<number, string>;
  extractedTfTableKeys: Map<number, string>;
  extractedSaTableKeys: Map<number, string>;
}

function registerExtractedImage(dataUrl: string, state: DocxExtractionState): string {
  state.imageCount++;
  const imgId = `IMG_${state.imageCount}`;
  state.imagesById[imgId] = dataUrl;
  return `\n[[${imgId}]]\n`;
}

function extractImageRefFromNode(
  node: XmlNode,
  state: DocxExtractionState,
): { token: string; foundRenderable: boolean; foundLegacyOle: boolean } {
  const tokens: string[] = [];
  const seenRIds = new Set<string>();
  let foundLegacyOle = false;

  // DrawingML: a:blip r:embed="..." or r:link="..."
  const blips = descendantsByLocal(node, 'blip');
  for (const b of blips) {
    const rId = getAttr(b, 'r:embed') || getAttr(b, 'embed') || getAttr(b, 'r:link') || getAttr(b, 'link');
    if (!rId || seenRIds.has(rId)) continue;
    seenRIds.add(rId);
    if (state.dataUrls.has(rId)) {
      tokens.push(registerExtractedImage(state.dataUrls.get(rId)!, state));
    } else if (state.legacyRIds.has(rId)) {
      state.legacyOleCount++;
      foundLegacyOle = true;
    }
  }

  // VML: v:imagedata r:id="..." or o:relid="..."
  const vmlImgs = descendantsByLocal(node, 'imagedata');
  for (const v of vmlImgs) {
    const rId = getAttr(v, 'r:id') || getAttr(v, 'id') || getAttr(v, 'o:relid') || getAttr(v, 'relid');
    if (!rId || seenRIds.has(rId)) continue;
    seenRIds.add(rId);
    if (state.dataUrls.has(rId)) {
      tokens.push(registerExtractedImage(state.dataUrls.get(rId)!, state));
    } else if (state.legacyRIds.has(rId)) {
      state.legacyOleCount++;
      foundLegacyOle = true;
    }
  }

  // Also extract text/equations inside Word Text Boxes (w:txbxContent) if present inside drawings/shapes
  const txbxNodes = descendantsByLocal(node, 'txbxContent');
  if (txbxNodes.length > 0 && tokens.length === 0) {
    const boxLines: string[] = [];
    for (const box of txbxNodes) {
      for (const boxChild of box.children) {
        if (boxChild.localName === 'p') {
          const line = serializeParagraph(boxChild, state);
          if (line) boxLines.push(line);
        } else if (boxChild.localName === 'tbl') {
          const rows = readTableMatrix(boxChild, state);
          const bbt = tryConvertTableToTkzTab(rows);
          if (bbt) {
            state.bbtTableCount++;
            boxLines.push(bbt);
          } else if (rows.length > 0) {
            boxLines.push(rows.map((r) => r.map((c) => c.text).filter(Boolean).join(' ')).join('\n'));
          }
        }
      }
    }
    if (boxLines.length > 0) {
      tokens.push(`\n${boxLines.join('\n')}\n`);
    }
  }

  const oleMarker = foundLegacyOle && tokens.length === 0 ? ' [[OLE_LEGACY]] ' : '';
  return {
    token: tokens.join('') + oleMarker,
    foundRenderable: tokens.length > 0,
    foundLegacyOle,
  };
}

function serializeRun(runNode: XmlNode, state: DocxExtractionState): string {
  const rPr = childByLocal(runNode, 'rPr');
  const vertAlign = getAttr(childByLocal(rPr, 'vertAlign'), 'val');
  const uEl = childByLocal(rPr, 'u');
  const uVal = getAttr(uEl, 'val').toLowerCase();
  const isUnderlined = Boolean(uEl && uVal !== 'none' && uVal !== '0');
  const colorVal = getAttr(childByLocal(rPr, 'color'), 'val');
  const isRed = Boolean(colorVal && isRedHex(colorVal));
  const highlightVal = getAttr(childByLocal(rPr, 'highlight'), 'val').toLowerCase();
  const isHighlighted = Boolean(highlightVal && highlightVal !== 'none');

  let content = '';
  for (const child of runNode.children) {
    const ln = child.localName;
    if (ln === 't') {
      content += getAllText(child);
    } else if (ln === 'tab') {
      content += '   ';
    } else if (ln === 'br' || ln === 'cr') {
      content += '\n';
    } else if (ln === 'sym') {
      const ch = getAttr(child, 'char');
      if (ch) {
        const code = parseInt(ch, 16);
        if (Number.isFinite(code)) {
          content += mapOmmlChars(String.fromCodePoint(code));
        }
      }
    } else if (ln === 'drawing' || ln === 'pict' || ln === 'object') {
      const imgRes = extractImageRefFromNode(child, state);
      content += imgRes.token;
    } else if (ln === 'AlternateContent') {
      const choice = childByLocal(child, 'Choice');
      const fallback = childByLocal(child, 'Fallback');
      const cImg = choice
        ? extractImageRefFromNode(choice, state)
        : { token: '', foundRenderable: false, foundLegacyOle: false };
      if (cImg.foundRenderable) {
        content += cImg.token;
      } else if (fallback) {
        content += extractImageRefFromNode(fallback, state).token;
      } else if (cImg.token) {
        content += cImg.token;
      }
    }
  }

  if (!content) return '';

  // Superscript / subscript in plain Word runs (e.g., x², cm³, m/s²)
  if (vertAlign === 'superscript') {
    const trimmed = content.trim();
    if (trimmed && !trimmed.includes('\\hinh')) {
      return `^{${trimmed}}`;
    }
  } else if (vertAlign === 'subscript') {
    const trimmed = content.trim();
    if (trimmed && !trimmed.includes('\\hinh')) {
      return `_{${trimmed}}`;
    }
  }

  // Detect Word teacher answer marks: underlined or red-colored option label (e.g., "A.", "B)", "C")
  if ((isUnderlined || isRed || isHighlighted) && /^\s*[A-D][.)]?\s*$/.test(content)) {
    state.redOrUnderlineAnswerCount++;
    return `[[TRUE]]${content}`;
  }

  return content;
}

function serializeParagraphChildren(nodes: XmlNode[], state: DocxExtractionState): string {
  let out = '';
  for (const child of nodes) {
    const ln = child.localName;
    if (ln === 'r') {
      out += serializeRun(child, state);
    } else if (ln === 'oMath') {
      const latex = convertOmmlElementToLatex(child);
      if (latex) {
        state.equationCount++;
        out += `$${latex}$`;
      }
    } else if (ln === 'oMathPara') {
      const maths = childrenByLocal(child, 'oMath')
        .map((m) => convertOmmlElementToLatex(m))
        .filter(Boolean);
      if (maths.length > 0) {
        state.equationCount += maths.length;
        const joined = maths.join(' \\\\ ');
        out += maths.length > 1 ? `\n$$\\begin{aligned}${joined}\\end{aligned}$$\n` : `$${joined}$`;
      }
    } else if (ln === 'hyperlink' || ln === 'ins' || ln === 'smartTag' || ln === 'sdt') {
      const inner = ln === 'sdt' ? childByLocal(child, 'sdtContent')?.children || [] : child.children;
      out += serializeParagraphChildren(inner, state);
    } else if (ln === 'AlternateContent') {
      const choice = childByLocal(child, 'Choice');
      const fallback = childByLocal(child, 'Fallback');
      const choiceText = choice ? serializeParagraphChildren(choice.children, state) : '';
      if (choiceText.trim()) {
        out += choiceText;
      } else if (fallback) {
        out += serializeParagraphChildren(fallback.children, state);
      }
    }
  }
  return out;
}

function getParagraphListPrefix(pNode: XmlNode, state: DocxExtractionState): string {
  const pPr = childByLocal(pNode, 'pPr');
  const numPr = childByLocal(pPr, 'numPr');
  if (!numPr) return '';

  const numId = getAttr(childByLocal(numPr, 'numId'), 'val');
  const ilvl = Number(getAttr(childByLocal(numPr, 'ilvl'), 'val') || '0');
  if (!numId || numId === '0') return '';

  const levelMap = state.numbering.byNumId.get(numId);
  const lvlDef = levelMap?.get(ilvl);
  if (!lvlDef || lvlDef.numFmt === 'bullet' || lvlDef.numFmt === 'none') return '';

  let numCounters = state.counters.get(numId);
  if (!numCounters) {
    numCounters = new Map<number, number>();
    state.counters.set(numId, numCounters);
  }

  // Reset deeper levels
  for (const existingLvl of Array.from(numCounters.keys())) {
    if (existingLvl > ilvl) numCounters.delete(existingLvl);
  }

  const prev = numCounters.get(ilvl);
  const next = prev === undefined ? lvlDef.start : prev + 1;
  numCounters.set(ilvl, next);

  let prefix = lvlDef.lvlText || `%${ilvl + 1}.`;
  for (let l = 0; l <= ilvl; l++) {
    const lDef = levelMap?.get(l);
    const lVal = numCounters.get(l) ?? lDef?.start ?? 1;
    const formatted = formatListNumber(lVal, lDef?.numFmt || 'decimal');
    prefix = prefix.replace(new RegExp(`%${l + 1}`, 'g'), formatted);
  }

  return `${prefix.trim()} `;
}

function serializeParagraph(pNode: XmlNode, state: DocxExtractionState): string {
  const body = serializeParagraphChildren(pNode.children, state)
    .normalize('NFC')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');

  const trimmed = body.trim();
  if (!trimmed) return '';

  const listPrefix = getParagraphListPrefix(pNode, state);
  if (listPrefix) {
    // Don't double-prefix if the text already starts with Câu/Bài/A./a)
    if (/^(?:Câu|Bài|Question|PHẦN|Phần|[A-D][.)]|[a-d][).])\s*/i.test(trimmed)) {
      return trimmed;
    }
    return `${listPrefix}${trimmed}`;
  }
  return trimmed;
}

function readTableMatrix(tblNode: XmlNode, state: DocxExtractionState): ExtractedTableCell[][] {
  const rows: ExtractedTableCell[][] = [];
  for (const tr of childrenByLocal(tblNode, 'tr')) {
    const row: ExtractedTableCell[] = [];
    for (const tc of childrenByLocal(tr, 'tc')) {
      const shaded = isShadedCell(tc);
      const tcPr = childByLocal(tc, 'tcPr');
      const gridSpanVal = Number(getAttr(childByLocal(tcPr, 'gridSpan'), 'val') || '1');
      const colSpan = Number.isFinite(gridSpanVal) && gridSpanVal > 1 ? Math.round(gridSpanVal) : 1;

      const vMergeNode = childByLocal(tcPr, 'vMerge');
      const vMerge: 'restart' | 'continue' | 'none' = !vMergeNode
        ? 'none'
        : getAttr(vMergeNode, 'val').toLowerCase() === 'restart'
          ? 'restart'
          : 'continue';

      const vAlignRaw = getAttr(childByLocal(tcPr, 'vAlign'), 'val').toLowerCase();
      const vAlign: 'top' | 'center' | 'bottom' | '' =
        vAlignRaw === 'top' || vAlignRaw === 'center' || vAlignRaw === 'bottom' ? vAlignRaw : '';

      const tcBorders = childByLocal(tcPr, 'tcBorders');
      const leftBorder = getAttr(childByLocal(tcBorders, 'left'), 'val').toLowerCase();
      const rightBorder = getAttr(childByLocal(tcBorders, 'right'), 'val').toLowerCase();
      const hasDoubleLeftBorder = leftBorder === 'double' || leftBorder === 'triple';
      const hasDoubleRightBorder = rightBorder === 'double' || rightBorder === 'triple';

      const cellParts: string[] = [];
      const rawLines: string[] = [];
      for (const child of tc.children) {
        if (child.localName === 'p') {
          const line = serializeParagraph(child, state);
          rawLines.push(line);
          if (line) cellParts.push(line);
        } else if (child.localName === 'tbl') {
          // Nested table: flatten cleanly
          const nested = readTableMatrix(child, state);
          const flat = nested.map((r) => r.map((c) => c.text).filter(Boolean).join(' ')).join('\n');
          rawLines.push(flat);
          if (flat) cellParts.push(flat);
        }
      }
      row.push({
        text: cellParts.join('\n').trim(),
        shaded,
        colSpan,
        vMerge,
        vAlign,
        hasDoubleLeftBorder,
        hasDoubleRightBorder,
        rawLines,
      });
    }
    if (row.length > 0) rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 5. Specialized Vietnamese Word Answer-Key Table Recognizers
//    (Shaded-cell Phần I grid, Column Phần II Đúng/Sai, Digit-box Phần III)
// ---------------------------------------------------------------------------

function isMatrixTable(rows: ExtractedTableCell[][]): boolean {
  const flat = rows
    .map((r) => r.map((c) => c.text).join(' '))
    .join(' ')
    .toLowerCase();
  return (
    flat.includes('ma trận') ||
    (flat.includes('nhận biết') && flat.includes('thông hiểu')) ||
    (flat.includes('nội dung') && flat.includes('đơn vị kiến thức')) ||
    flat.includes('tỉ lệ %') ||
    flat.includes('tỷ lệ %')
  );
}

/**
 * Recognizes the standard Vietnamese Word shaded-cell Phần I answer key grid:
 *   Row 0: [ "", "1", "2", "", "3", "4", ..., "12" ]
 *   Row 1: [ "A", ... (shaded at 8, 9, 12) ]
 *   Row 2: [ "B", ... (shaded at 1, 4, 5) ]
 *   Row 3: [ "C", ... (shaded at 3, 6, 7) ]
 *   Row 4: [ "D", ... (shaded at 2, 10, 11) ]
 * Also handles X / ✓ / • marks in the grid if shading was not used!
 */
function tryExtractShadedMcGrid(rows: ExtractedTableCell[][]): Map<number, string> | null {
  if (rows.length < 5) return null;

  // Find header row with >= 4 integer question numbers
  let headerIdx = -1;
  for (let r = 0; r < Math.min(3, rows.length - 4); r++) {
    const nums = rows[r].filter((c) => /^\d{1,3}$/.test(c.text.trim())).length;
    if (nums >= 4) {
      headerIdx = r;
      break;
    }
  }
  if (headerIdx < 0) return null;

  // Check next 4 rows start with A, B, C, D
  const letterRows: Array<{ letter: string; row: ExtractedTableCell[] }> = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const first = rows[r][0]?.text.trim().toUpperCase().replace(/[.)]/g, '');
    if (first && CHOICE_LETTERS.includes(first) && first.length === 1) {
      letterRows.push({ letter: first, row: rows[r] });
    }
  }
  if (letterRows.length !== 4) return null;

  const headerRow = rows[headerIdx];
  const result = new Map<number, string>();

  for (let col = 1; col < headerRow.length; col++) {
    const qNumStr = headerRow[col]?.text.trim();
    if (!/^\d{1,3}$/.test(qNumStr)) continue;
    const qNum = Number(qNumStr);

    let matchedLetter = '';
    for (const { letter, row } of letterRows) {
      const cell = row[col];
      if (!cell) continue;
      const markedByText = /^[xX✓✔•*■▪1]$/.test(cell.text.trim());
      if (cell.shaded || markedByText) {
        matchedLetter = letter;
        break;
      }
    }
    if (matchedLetter) {
      result.set(qNum, matchedLetter);
    }
  }

  return result.size >= 2 ? result : null;
}

/**
 * Recognizes the standard Vietnamese Word Phần II column-per-question table:
 *   Row 0: CÂU 1   | CÂU 2   | CÂU 3   | CÂU 4
 *   Row 1: a) Sai  | a) Sai  | a) Sai  | a) Sai
 *   Row 2: b) Đúng | b) Sai  | b) Đúng | b) Sai
 *   Row 3: c) Sai  | c) Đúng | c) Sai  | c) Đúng
 *   Row 4: d) Đúng | d) Sai  | d) Đúng | d) Đúng
 */
function tryExtractTfColumnTable(rows: ExtractedTableCell[][]): Map<number, string> | null {
  if (rows.length < 2) return null;

  const result = new Map<number, string>();

  // Case A: Column-based table (header row has "CÂU 1 | CÂU 2 | CÂU 3 | CÂU 4")
  for (let r = 0; r < rows.length; r++) {
    const qCols: Array<{ col: number; qNum: number }> = [];
    rows[r].forEach((cell, col) => {
      const m = cell.text.trim().match(/^Câu\s*(\d{1,2})\b/i);
      if (m) qCols.push({ col, qNum: Number(m[1]) });
    });

    if (qCols.length >= 2) {
      for (const { col, qNum } of qCols) {
        const flags: Record<string, string> = {};
        for (let rr = r + 1; rr < Math.min(rows.length, r + 6); rr++) {
          const cellText = rows[rr]?.[col]?.text.trim() || '';
          for (const m of cellText.matchAll(/\b([a-d])\s*[).:\-]?\s*(Đúng|Sai|Đ|S|True|False)\b/gi)) {
            const sub = m[1].toLowerCase();
            const v = m[2].toLowerCase();
            flags[sub] = v.startsWith('đ') || v === 'true' ? 'D' : 'S';
          }
        }
        if (flags.a && flags.b && flags.c && flags.d) {
          result.set(qNum, `${flags.a}${flags.b}${flags.c}${flags.d}`);
        }
      }
      if (result.size >= 1) return result;
    }
  }

  // Case B: Row-based table (Row i: "Câu 1 | Đ | S | Đ | S" or "Câu 1 | a) Đúng ... d) Sai")
  for (const row of rows) {
    const first = row[0]?.text.trim() || '';
    const m = first.match(/^(?:Câu\s*)?(\d{1,2})\s*[.:)]?$/i);
    if (!m) continue;
    const qNum = Number(m[1]);
    const rest = row.slice(1).map((c) => c.text.trim());
    if (rest.length >= 4) {
      const ds = rest.slice(0, 4).map((val) => {
        const clean = val.replace(/^[a-d]\s*[).:\-]?\s*/i, '').trim().toLowerCase();
        if (clean === 'đ' || clean === 'đúng' || clean === 'd' || clean === 'true') return 'D';
        if (clean === 's' || clean === 'sai' || clean === 'false') return 'S';
        return '';
      });
      if (ds.every(Boolean)) {
        result.set(qNum, ds.join(''));
      }
    }
  }

  return result.size >= 1 ? result : null;
}

/**
 * Recognizes the standard Vietnamese Word Phần III digit-box table:
 *   CÂU 1 | 2 |   |   |
 *   CÂU 2 | 4 | 0 | 3 |
 *   CÂU 3 | 6 | , | 7 | 8
 *   CÂU 6 | - | 0 | , | 6
 * Also handles single-cell answer rows: "CÂU 1 | 2" or "CÂU 1 | 6,78"
 */
function tryExtractSaDigitBoxTable(rows: ExtractedTableCell[][]): Map<number, string> | null {
  if (rows.length < 1) return null;
  const result = new Map<number, string>();

  for (const row of rows) {
    if (row.length < 2) continue;
    const first = row[0].text.trim();
    const m = first.match(/^Câu\s*(\d{1,2})\s*[.:)]?$/i);
    if (!m) continue;
    const qNum = Number(m[1]);

    const restCells = row.slice(1).map((c) => c.text.trim());
    // Reject if cells contain Đúng/Sai or A/B/C/D words
    if (restCells.some((c) => /(?:đúng|sai|^[a-d]\))/i.test(c))) continue;

    // Digit boxes: each non-empty cell has 1..8 chars of digits / comma / dot / minus
    const joined = restCells.filter(Boolean).join('').replace(/\s+/g, '');
    if (joined && /^-?\d+(?:[.,]\d+)?$/.test(joined)) {
      result.set(qNum, joined);
    }
  }

  return result.size >= 1 ? result : null;
}

/**
 * Recognizes classic 2-row answer key tables:
 *   Row 0: [ "Câu", "1", "2", "3", ... ]
 *   Row 1: [ "Đáp án", "B", "D", "C", ... ]
 */
function tryExtractTwoRowKeyTable(rows: ExtractedTableCell[][]): Array<{ qNum: number; val: string }> {
  const pairs: Array<{ qNum: number; val: string }> = [];
  for (let r = 0; r < rows.length - 1; r++) {
    const top = rows[r].map((c) => c.text.trim());
    const bot = rows[r + 1].map((c) => c.text.trim());
    const topNums = top.filter((c) => /^(?:Câu\s*)?\d{1,3}$/i.test(c)).length;
    const botAns = bot.filter((c) => /^([A-D]|[ĐDSđds]{4}|-?\d+(?:[.,]\d+)?)$/i.test(c)).length;
    if (topNums >= 2 && botAns >= 2) {
      for (let c = 0; c < Math.min(top.length, bot.length); c++) {
        const nm = top[c].match(/^(?:Câu\s*)?(\d{1,3})$/i);
        if (nm && bot[c] && /^([A-D]|[ĐDSđds]{4}|-?\d+(?:[.,]\d+)?)$/i.test(bot[c])) {
          pairs.push({ qNum: Number(nm[1]), val: bot[c].toUpperCase().replace(/Đ/g, 'D') });
        }
      }
      r++;
    }
  }
  return pairs;
}

// ---------------------------------------------------------------------------
// 6. Word Header Metadata & Noise Stripping
// ---------------------------------------------------------------------------

export interface WordMetadata {
  name?: string;
  school?: string;
  cls?: string;
  minutes?: number;
}

export function extractWordHeaderMetadata(rawText: string): WordMetadata {
  const norm = rawText.normalize('NFC');
  // Only scan text before the first section or first question
  const cutIdx = norm.search(/(?:^|\n)\s*(?:PHẦN|Phần)\s+(?:I|1)\b|(?:^|\n)\s*(?:Câu|Bài)\s*1\s*[.:)]/i);
  const header = cutIdx > 0 ? norm.slice(0, Math.min(cutIdx, 2000)) : norm.slice(0, 1200);
  const lines = header
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const meta: WordMetadata = {};

  for (const line of lines) {
    if (!meta.school && /(?:TRƯỜNG|THPT|THCS|SỞ\s+GD)/i.test(line) && line.length <= 90) {
      const cleaned = line
        .replace(/^(?:SỞ\s+GD&?ĐT[^–\-|]*[–\-|]\s*)/i, '')
        .replace(/\s{2,}.*$/, '')
        .trim();
      if (cleaned) meta.school = cleaned;
    }

    if (!meta.minutes) {
      const minMatch = line.match(/(?:Thời\s*gian(?:\s*làm\s*bài)?)\s*:?\s*(\d{1,3})\s*phút/i);
      if (minMatch) {
        const mins = Number(minMatch[1]);
        if (mins >= 1 && mins <= 300) meta.minutes = mins;
      }
    }

    if (!meta.cls) {
      const clsMatch = line.match(/(?:LỚP|KHỐI|TOÁN)\s*[:–\-]?\s*(1[0-2][A-Z0-9]*|[6-9][A-Z0-9]*)\b/i);
      if (clsMatch) {
        meta.cls = clsMatch[1].toUpperCase();
      }
    }

    if (
      !meta.name &&
      /(?:ĐỀ\s+(?:KIỂM\s+TRA|THI|CHÍNH\s+THỨC|MINH\s+HỌA|ÔN\s+TẬP)|KIỂM\s+TRA\s+(?:CUỐI|GIỮA|15\s*PHÚT|1\s*TIẾT))/i.test(
        line,
      ) &&
      line.length <= 110
    ) {
      meta.name = line.replace(/\s{2,}/g, ' ').trim();
    }
  }

  return meta;
}

export function cleanWordPageNoise(text: string): string {
  return text
    .normalize('NFC')
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      // Page numbers: "Trang 1/4", "Trang 2 / 4", "Page 1 of 4", "Mã đề 101 - Trang 1/4"
      if (/^(?:Mã\s*đề\s*\w+\s*[-–]?\s*)?(?:Trang|Page)\s*\d+\s*(?:\/|of)\s*\d+\s*$/i.test(t)) {
        return false;
      }
      // End-of-exam dividers: "----------- HẾT ----------", "--- HẾT ---", "HẾT"
      if (/^[\-–—_=*\s]{2,}(?:HẾT|Hết|END)[\-–—_=*\s]{2,}$/.test(t) || /^[\-–—_=*]{5,}$/.test(t)) {
        return false;
      }
      if (/^[-–—*\s]*HẾT[-–—*\s]*$/i.test(t)) {
        return false;
      }
      // Boilerplate instructions like "(Thí sinh không được sử dụng tài liệu...)"
      if (/^\(?\s*(?:Thí\s+sinh|Học\s+sinh)\s+không\s+được\s+sử\s+dụng\s+tài\s+liệu/i.test(t)) {
        return false;
      }
      return true;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// 7. Split Word Document Into Individual Questions FIRST (Before Content Analysis)
// ---------------------------------------------------------------------------

function extractImageIdsFromText(text: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[\[(IMG_\d+)\]\]/g)) {
    const id = m[1];
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function detectSectionFromHeading(line: string): { type: QuestionType | 'auto'; label: string } | null {
  const trimmed = line.trim();
  const m = trimmed.match(/^(?:PHẦN|Phần)\s+(I{1,3}|IV|[1-4])\b(.*)$/);
  if (!m) return null;
  const tag = m[1].toUpperCase();
  const desc = m[2].toLowerCase();

  if (desc.includes('tự luận') || tag === 'IV' || tag === '4') {
    return { type: 'tl', label: 'Phần IV (Tự luận)' };
  }
  if (desc.includes('đúng') || desc.includes('sai') || tag === 'II' || tag === '2') {
    return { type: 'tf', label: 'Phần II (Đúng/Sai)' };
  }
  if (desc.includes('ngắn') || desc.includes('điền') || tag === 'III' || tag === '3') {
    return { type: 'sa', label: 'Phần III (Trả lời ngắn)' };
  }
  if (tag === 'I' || tag === '1') {
    return { type: 'mc', label: 'Phần I (Trắc nghiệm 4 phương án)' };
  }
  return null;
}

function isAnswerOrSolutionCutoffLine(line: string): boolean {
  const t = line.trim();
  return /^(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s+ÁN(?:\s+CHI\s+TIẾT|\s+VÀ\s+HƯỚNG\s+DẪN|\s+THAM\s+KHẢO)?|HƯỚNG\s+DẪN\s+GIẢI|LỜI\s+GIẢI\s+CHI\s+TIẾT)\s*[:.]?\s*$/i.test(
    t,
  );
}

/**
 * Splits cleaned Word text (with [[IMG_k]] placeholders) strictly at question boundaries FIRST,
 * locking each question's stem, options, figures, BBT, and data tables into an isolated block
 * BEFORE running stem/option/figure analysis.
 */
export function splitWordTextIntoRawQuestions(
  cleanedTextWithImgIds: string,
  embeddedKeys?: {
    mc?: Map<number, string>;
    tf?: Map<number, string>;
    sa?: Map<number, string>;
  },
): WordRawQuestion[] {
  const lines = cleanedTextWithImgIds.replace(/\r\n?/g, '\n').split('\n');
  const hasExplicitCauHeading = lines.some((l) =>
    /^\s*(?:Câu|Bài|Question|Problem)\s*\d{1,3}\s*[.:)\-–]/i.test(l),
  );

  let currentSection: QuestionType | 'auto' = 'auto';
  let currentSectionLabel = 'Tự động';

  interface AccQuestion {
    sourceNumber: number;
    sectionType: QuestionType | 'auto';
    sectionLabel: string;
    lines: string[];
  }

  const acc: AccQuestion[] = [];
  let active: AccQuestion | null = null;
  let pendingOrphanImages: string[] = [];
  let inTikzOrTabular = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (/\\begin\{(?:tikzpicture|tabular)\}/.test(trimmed)) {
      inTikzOrTabular = true;
    }
    if (inTikzOrTabular) {
      if (active) active.lines.push(rawLine);
      if (/\\end\{(?:tikzpicture|tabular)\}/.test(trimmed)) {
        inTikzOrTabular = false;
      }
      continue;
    }

    if (!trimmed) {
      if (active) active.lines.push('');
      continue;
    }

    // Stop collecting questions when reaching Answer Key / Detailed Solution sections at the bottom
    if (acc.length > 0 && isAnswerOrSolutionCutoffLine(trimmed)) {
      break;
    }

    // Section heading (PHẦN I / II / III)
    const sec = detectSectionFromHeading(trimmed);
    if (sec) {
      currentSection = sec.type;
      currentSectionLabel = sec.label;
      // Flush current active question so section instructions don't leak into the previous question
      active = null;
      continue;
    }

    // Skip section instruction sentences right after PHẦN I/II/III before Câu 1
    if (
      !active &&
      /^(?:Thí\s+sinh\s+trả\s+lời|Mỗi\s+câu\s+hỏi\s+thí\s+sinh|Trong\s+mỗi\s+ý\s+a\)|Học\s+sinh\s+trả\s+lời)/i.test(
        trimmed,
      )
    ) {
      continue;
    }

    // Detect explicit question start ("Câu 1.", "Bài 2:", "Question 3)", or "1." when doc has no "Câu")
    const qMatch = hasExplicitCauHeading
      ? trimmed.match(/^(?:Câu|Bài|Question|Problem)\s*(\d{1,3})\s*[.:)\-–]?\s*(.*)$/i)
      : trimmed.match(/^(\d{1,3})\s*[.)]\s+(.*)$/);

    // Guard against false match like "Câu trả lời..." or "Câu hỏi..."
    if (qMatch) {
      const qNum = Number(qMatch[1]);
      if (qNum >= 1 && qNum <= 250) {
        active = {
          sourceNumber: qNum,
          sectionType: currentSection,
          sectionLabel: currentSectionLabel,
          lines: [rawLine],
        };
        if (pendingOrphanImages.length > 0) {
          active.lines.push(...pendingOrphanImages);
          pendingOrphanImages = [];
        }
        acc.push(active);
        continue;
      }
    }

    if (active) {
      active.lines.push(rawLine);
    } else {
      // Orphan image appearing right before Câu 1 (e.g. Word floating anchor shifted one paragraph up)
      const orphanImgs = extractImageIdsFromText(trimmed);
      if (orphanImgs.length > 0) {
        pendingOrphanImages.push(...orphanImgs.map((id) => `[[${id}]]`));
      }
    }
  }

  let mcCounter = 0;
  let tfCounter = 0;
  let saCounter = 0;

  return acc.map((item, idx) => {
    const joined = item.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const hasLegacyOle = joined.includes('[[OLE_LEGACY]]');
    const cleanRaw = joined.replace(/\s*\[\[OLE_LEGACY\]\]\s*/g, ' ').trim();
    const imageIds = extractImageIdsFromText(cleanRaw);
    const hasBbtTikz = /\\tkzTabInit/.test(cleanRaw);
    const hasDataTable = /\\begin\{tabular\}/.test(cleanRaw);

    // Refine sectionType locally if still 'auto'
    let effectiveType: QuestionType | 'auto' = item.sectionType;
    if (effectiveType === 'auto') {
      const hasUpperOpts =
        /(?:^|\s)(?:\[\[TRUE\]\])?A\s*[.)]/.test(cleanRaw) &&
        /(?:^|\s)(?:\[\[TRUE\]\])?B\s*[.)]/.test(cleanRaw);
      const hasLowerOpts =
        /(?:^|\n)\s*a\s*[).]/.test(cleanRaw) &&
        /(?:^|\n)\s*b\s*[).]/.test(cleanRaw) &&
        /(?:^|\n)\s*c\s*[).]/.test(cleanRaw);
      if (hasLowerOpts && !hasUpperOpts) effectiveType = 'tf';
      else if (hasUpperOpts) effectiveType = 'mc';
    }

    let embeddedAnswerKey: string | undefined;
    if (effectiveType === 'mc') {
      mcCounter++;
      embeddedAnswerKey = embeddedKeys?.mc?.get(item.sourceNumber) || embeddedKeys?.mc?.get(mcCounter);
    } else if (effectiveType === 'tf') {
      tfCounter++;
      embeddedAnswerKey = embeddedKeys?.tf?.get(item.sourceNumber) || embeddedKeys?.tf?.get(tfCounter);
    } else if (effectiveType === 'sa') {
      saCounter++;
      embeddedAnswerKey = embeddedKeys?.sa?.get(item.sourceNumber) || embeddedKeys?.sa?.get(saCounter);
    }

    return {
      index: idx,
      sourceNumber: item.sourceNumber,
      sectionType: effectiveType,
      sectionLabel: item.sectionLabel,
      rawText: cleanRaw,
      imageIds,
      hasBbtTikz,
      hasDataTable,
      hasLegacyOle,
      embeddedAnswerKey,
    };
  });
}

// ---------------------------------------------------------------------------
// 8. Public API A: Parse Word Exam (.docx) -> Pre-Split Questions + Structured Text + Metadata
// ---------------------------------------------------------------------------

export interface DocxExamParseResult {
  /** Full text with \hinh{data:image/...} restored (for backward compatibility & plain fallback) */
  text: string;
  /** Full text keeping [[IMG_k]] placeholders */
  maskedText: string;
  /** Pre-split individual question blocks isolated BEFORE content analysis */
  rawQuestions: WordRawQuestion[];
  /** Map from "IMG_1" -> data:image/... URL */
  imagesById: Record<string, string>;
  equationCount: number;
  imageCount: number;
  tableCount: number;
  bbtTableCount: number;
  legacyOleCount: number;
  redOrUnderlineAnswerCount: number;
  detectedMeta: WordMetadata;
  notes: string[];
}

export function restoreImgIdPlaceholders(text: string, imagesById: Record<string, string>): string {
  return text.replace(/\[\[(IMG_\d+)\]\]/g, (full, id: string) => {
    const dataUrl = imagesById[id];
    return dataUrl ? `\\hinh{${dataUrl}}` : full;
  });
}

export async function parseDocxExam(arrayBuffer: ArrayBuffer): Promise<DocxExamParseResult> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) {
    throw new Error('Tệp .docx không hợp lệ (không tìm thấy word/document.xml).');
  }

  const numberingXml = (await zip.file('word/numbering.xml')?.async('string')) ?? null;
  const { dataUrls, legacyRIds } = await buildMediaMap(zip);

  const state: DocxExtractionState = {
    dataUrls,
    legacyRIds,
    numbering: parseNumberingXml(numberingXml),
    counters: new Map(),
    imagesById: {},
    equationCount: 0,
    imageCount: 0,
    tableCount: 0,
    bbtTableCount: 0,
    legacyOleCount: 0,
    redOrUnderlineAnswerCount: 0,
    extractedShadedMcKeys: new Map(),
    extractedTfTableKeys: new Map(),
    extractedSaTableKeys: new Map(),
  };

  const doc = parseXml(docXml);
  const body = descendantsByLocal(doc, 'body')[0];
  if (!body) {
    throw new Error('Không đọc được nội dung văn bản trong tệp .docx.');
  }

  const blocks: string[] = [];
  let seenExamBody = false;

  for (const child of body.children) {
    if (child.localName === 'p') {
      const line = serializeParagraph(child, state);
      if (line) {
        if (/^(?:PHẦN|Phần)\s+(?:I|1)\b|^(?:Câu|Bài)\s*1\s*[.:)]/i.test(line)) {
          seenExamBody = true;
        }
        blocks.push(line);
      }
    } else if (child.localName === 'tbl') {
      const rows = readTableMatrix(child, state);
      if (rows.length === 0) continue;

      const rawText = rows.map((r) => r.map((c) => c.text).join(' ')).join('\n');

      // Skip Ma trận tables if accidentally embedded in the exam file
      if (isMatrixTable(rows)) continue;

      // Top-of-document header box (School | Exam Title / Time) before any question -> flatten for metadata, NOT tabular!
      if (
        !seenExamBody &&
        !/(?:Câu|Bài)\s*\d+\s*[.:)]/i.test(rawText) &&
        /(?:TRƯỜNG|THPT|THCS|SỞ\s+GD|ĐỀ\s+(?:KIỂM|THI|CHÍNH)|Thời\s*gian|MÔN\s*:)/i.test(rawText)
      ) {
        blocks.push(rows.map((r) => r.map((c) => c.text).filter(Boolean).join('\n')).join('\n'));
        continue;
      }

      // Shaded-cell Phần I Answer Key grid embedded at end of exam
      const shadedMc = tryExtractShadedMcGrid(rows);
      if (shadedMc) {
        shadedMc.forEach((v, k) => state.extractedShadedMcKeys.set(k, v));
        continue;
      }

      // Column Phần II Đúng/Sai Answer Key table
      const tfTable = tryExtractTfColumnTable(rows);
      if (tfTable) {
        tfTable.forEach((v, k) => state.extractedTfTableKeys.set(k, v));
        continue;
      }

      // Digit-box Phần III Answer Key table
      const saTable = tryExtractSaDigitBoxTable(rows);
      if (saTable) {
        saTable.forEach((v, k) => state.extractedSaTableKeys.set(k, v));
        continue;
      }

      // Layout table containing exam questions ("Câu 1.", "Câu 2.") -> flatten cleanly
      if (/(?:Câu|Bài)\s*\d+\s*[.:)]/i.test(rawText)) {
        seenExamBody = true;
        blocks.push(rows.map((r) => r.map((c) => c.text).filter(Boolean).join('\n')).join('\n'));
        continue;
      }

      // Option-layout borderless table (A. B. C. D. or a) b) c) d)) -> flatten cleanly
      const hasMcOptions =
        /(?:^|\s)(?:\[\[TRUE\]\])?A\s*[.)]/.test(rawText) &&
        /(?:^|\s)(?:\[\[TRUE\]\])?B\s*[.)]/.test(rawText) &&
        (/(?:^|\s)(?:\[\[TRUE\]\])?C\s*[.)]/.test(rawText) || /(?:^|\s)(?:\[\[TRUE\]\])?D\s*[.)]/.test(rawText));
      const hasTfOptions =
        /(?:^|\s)a\s*[).]/.test(rawText) &&
        /(?:^|\s)b\s*[).]/.test(rawText) &&
        /(?:^|\s)c\s*[).]/.test(rawText);
      if (hasMcOptions || hasTfOptions) {
        blocks.push(rows.map((r) => r.map((c) => c.text).filter(Boolean).join('\n')).join('\n'));
        continue;
      }

      // Bảng biến thiên (BBT) / Bảng xét dấu drawn as a Word table -> convert directly to tkz-tab TikZ (never tabular or key table!)
      const bbtTikz = tryConvertTableToTkzTab(rows);
      if (bbtTikz) {
        state.bbtTableCount++;
        blocks.push(bbtTikz);
        continue;
      }

      // Classic 2-row Answer Key table
      const twoRowPairs = tryExtractTwoRowKeyTable(rows);
      if (twoRowPairs.length >= 2) {
        for (const p of twoRowPairs) {
          if (/^[A-D]$/.test(p.val)) state.extractedShadedMcKeys.set(p.qNum, p.val);
          else if (/^[DS]{4}$/.test(p.val)) state.extractedTfTableKeys.set(p.qNum, p.val);
          else state.extractedSaTableKeys.set(p.qNum, p.val);
        }
        blocks.push(twoRowPairs.map((p) => `${p.qNum}: ${p.val}`).join('  '));
        continue;
      }

      // Genuine mathematical / statistical data table -> preserve as LaTeX tabular
      state.tableCount++;
      const colCount = Math.max(1, ...rows.map((r) => r.length));
      const spec = '|' + Array(colCount).fill('c').join('|') + '|';
      const tbBody = rows
        .map(
          (r) =>
            `\\hline\n${r.map((cell) => cell.text.replace(/\s+/g, ' ').trim()).join(' & ')} \\\\`,
        )
        .join('\n');
      blocks.push(`\\begin{tabular}{${spec}}\n${tbBody}\n\\hline\n\\end{tabular}`);
    }
  }

  // If the exam file ALSO contained embedded Word shaded/column/digit-box answer key tables, append a clean BẢNG ĐÁP ÁN block for parsePlainTextExam!
  const appendedKeyLines: string[] = [];
  if (state.extractedShadedMcKeys.size > 0) {
    appendedKeyLines.push('PHẦN I');
    appendedKeyLines.push(
      Array.from(state.extractedShadedMcKeys.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([k, v]) => `${k}: ${v}`)
        .join('  '),
    );
  }
  if (state.extractedTfTableKeys.size > 0) {
    appendedKeyLines.push('PHẦN II');
    appendedKeyLines.push(
      Array.from(state.extractedTfTableKeys.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([k, v]) => `${k}: ${v}`)
        .join('  '),
    );
  }
  if (state.extractedSaTableKeys.size > 0) {
    appendedKeyLines.push('PHẦN III');
    appendedKeyLines.push(
      Array.from(state.extractedSaTableKeys.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([k, v]) => `${k}: ${v}`)
        .join('  '),
    );
  }

  const rawJoined = blocks.join('\n');
  const detectedMeta = extractWordHeaderMetadata(rawJoined);
  let cleanedMasked = cleanWordPageNoise(rawJoined);
  if (appendedKeyLines.length > 0) {
    cleanedMasked = `${cleanedMasked}\n\nBẢNG ĐÁP ÁN\n${appendedKeyLines.join('\n')}`;
  }

  // Split into isolated per-question blocks FIRST before any content analysis!
  const rawQuestions = splitWordTextIntoRawQuestions(cleanedMasked, {
    mc: state.extractedShadedMcKeys,
    tf: state.extractedTfTableKeys,
    sa: state.extractedSaTableKeys,
  });

  const restoredFullText = restoreImgIdPlaceholders(
    cleanedMasked.replace(/\s*\[\[OLE_LEGACY\]\]\s*/g, ' '),
    state.imagesById,
  );

  const notes: string[] = [];
  if (rawQuestions.length > 0) {
    notes.push(`Bước 1: Đã tách trước file Word thành ${rawQuestions.length} câu hỏi độc lập rồi mới phân tích từng câu.`);
  }
  if (state.equationCount > 0) {
    notes.push(`Đã chuyển đổi tự động ${state.equationCount} công thức toán Word Equation sang LaTeX.`);
  }
  if (state.imageCount > 0) {
    notes.push(`Đã giữ nguyên ${state.imageCount} hình ảnh / đồ thị nhúng từ file Word.`);
  }
  if (state.bbtTableCount > 0) {
    notes.push(
      `Đã tự động nhận diện ${state.bbtTableCount} bảng biến thiên / bảng xét dấu dạng bảng Word và chuyển trực tiếp sang môi trường TikZ tkz-tab.`,
    );
  }
  if (state.tableCount > 0) {
    notes.push(`Đã giữ nguyên ${state.tableCount} bảng số liệu sang định dạng bảng LaTeX.`);
  }
  if (state.redOrUnderlineAnswerCount > 0) {
    notes.push(
      `Đã tự động nhận diện ${state.redOrUnderlineAnswerCount} phương án đánh dấu gạch chân / tô đỏ làm đáp án đúng.`,
    );
  }
  if (state.legacyOleCount > 0) {
    notes.push(
      `Phát hiện ${state.legacyOleCount} đối tượng MathType/WMF cũ không hiển thị trực tiếp trên web — nếu thấy thiếu công thức, hãy mở Word chọn MathType → Toggle TeX (Alt+\\) hoặc chuyển sang Equation rồi tải lại.`,
    );
  }

  return {
    text: restoredFullText,
    maskedText: cleanedMasked.replace(/\s*\[\[OLE_LEGACY\]\]\s*/g, ' '),
    rawQuestions,
    imagesById: state.imagesById,
    equationCount: state.equationCount,
    imageCount: state.imageCount,
    tableCount: state.tableCount,
    bbtTableCount: state.bbtTableCount,
    legacyOleCount: state.legacyOleCount,
    redOrUnderlineAnswerCount: state.redOrUnderlineAnswerCount,
    detectedMeta,
    notes,
  };
}

// ---------------------------------------------------------------------------
// 8. Public API B: Separate Word Answer Key File (.docx) Parser & Applicator
// ---------------------------------------------------------------------------

export interface ExtractedAnswerKeySet {
  mc: Map<number, string>;
  tf: Map<number, string>;
  sa: Map<number, string>;
  global: Map<number, string>;
  totalKeys: number;
  notes: string[];
}

export async function parseDocxAnswerKey(arrayBuffer: ArrayBuffer): Promise<ExtractedAnswerKeySet> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) {
    throw new Error('Tệp đáp án .docx không hợp lệ (không tìm thấy word/document.xml).');
  }

  const numberingXml = (await zip.file('word/numbering.xml')?.async('string')) ?? null;
  const state: DocxExtractionState = {
    dataUrls: new Map(),
    legacyRIds: new Set(),
    numbering: parseNumberingXml(numberingXml),
    counters: new Map(),
    imagesById: {},
    equationCount: 0,
    imageCount: 0,
    tableCount: 0,
    bbtTableCount: 0,
    legacyOleCount: 0,
    redOrUnderlineAnswerCount: 0,
    extractedShadedMcKeys: new Map(),
    extractedTfTableKeys: new Map(),
    extractedSaTableKeys: new Map(),
  };

  const doc = parseXml(docXml);
  const body = descendantsByLocal(doc, 'body')[0];
  if (!body) {
    throw new Error('Không đọc được nội dung tệp đáp án .docx.');
  }

  const mc = new Map<number, string>();
  const tf = new Map<number, string>();
  const sa = new Map<number, string>();
  const global = new Map<number, string>();
  const notes: string[] = [];

  let currentSection: 'mc' | 'tf' | 'sa' | 'auto' = 'auto';
  let inDetailedSolution = false;

  for (const child of body.children) {
    if (child.localName === 'p') {
      const line = serializeParagraph(child, state).trim();
      if (!line) continue;

      if (/ĐÁP\s+ÁN\s+CHI\s+TIẾT|HƯỚNG\s+DẪN\s+GIẢI|LỜI\s+GIẢI\s+CHI\s+TIẾT/i.test(line)) {
        inDetailedSolution = true;
      }

      const secMatch = line.match(/^\s*(?:PHẦN|Phần)\s+(I{1,3}|[1-3])\b(.*)$/);
      if (secMatch) {
        const tag = secMatch[1].toUpperCase();
        const desc = secMatch[2].toLowerCase();
        if (desc.includes('đúng') || desc.includes('sai') || tag === 'II' || tag === '2') {
          currentSection = 'tf';
        } else if (desc.includes('ngắn') || desc.includes('điền') || tag === 'III' || tag === '3') {
          currentSection = 'sa';
        } else {
          currentSection = 'mc';
        }
        continue;
      }

      // Skip detailed prose paragraphs if we already extracted structured tables
      if (inDetailedSolution) continue;

      // Parse inline plain-text answer key pairs like "1B 2D 3C", "1: ĐSĐS", "Câu 1: 403"
      for (const km of line.matchAll(
        /(?:Câu\s*)?(\d{1,3})\s*[.:)\-–]?\s*([A-D]|[ĐDSđds]{4}|-?\d+(?:[.,]\d+)?)(?=\s|$|[;,|])/g,
      )) {
        const qNum = Number(km[1]);
        const val = km[2].toUpperCase().replace(/Đ/g, 'D');
        if (qNum < 1 || qNum > 200) continue;

        if (/^[A-D]$/.test(val)) {
          if (currentSection === 'mc' || currentSection === 'auto') {
            if (!mc.has(qNum)) mc.set(qNum, val);
          }
          if (!global.has(qNum)) global.set(qNum, val);
        } else if (/^[DS]{4}$/.test(val)) {
          if (!tf.has(qNum)) tf.set(qNum, val);
          if (!global.has(qNum)) global.set(qNum, val);
        } else if (currentSection === 'sa' && /^-?\d+(?:[.,]\d+)?$/.test(val)) {
          if (!sa.has(qNum)) sa.set(qNum, val);
          if (!global.has(qNum)) global.set(qNum, val);
        }
      }
    } else if (child.localName === 'tbl') {
      const rows = readTableMatrix(child, state);
      if (rows.length === 0) continue;

      // Skip Ma trận tables cleanly!
      if (isMatrixTable(rows)) continue;

      // 1. Shaded-cell Phần I grid
      const shadedMc = tryExtractShadedMcGrid(rows);
      if (shadedMc) {
        shadedMc.forEach((v, k) => {
          mc.set(k, v);
          if (!global.has(k)) global.set(k, v);
        });
        notes.push(`Đã đọc bảng tô màu Phần I (${shadedMc.size} câu trắc nghiệm).`);
        continue;
      }

      // 2. Column-per-question Phần II table
      const tfTable = tryExtractTfColumnTable(rows);
      if (tfTable) {
        tfTable.forEach((v, k) => tf.set(k, v));
        notes.push(`Đã đọc bảng Đúng/Sai Phần II (${tfTable.size} câu).`);
        continue;
      }

      // 3. Digit-box Phần III table
      const saTable = tryExtractSaDigitBoxTable(rows);
      if (saTable) {
        saTable.forEach((v, k) => sa.set(k, v));
        notes.push(`Đã đọc bảng ô số Phần III (${saTable.size} câu trả lời ngắn).`);
        continue;
      }

      // 4. Classic 2-row key table
      const pairs = tryExtractTwoRowKeyTable(rows);
      if (pairs.length >= 2) {
        for (const { qNum, val } of pairs) {
          if (/^[A-D]$/.test(val)) {
            mc.set(qNum, val);
          } else if (/^[DS]{4}$/.test(val)) {
            tf.set(qNum, val);
          } else if (/^-?\d+(?:[.,]\d+)?$/.test(val)) {
            sa.set(qNum, val);
          }
          if (!global.has(qNum)) global.set(qNum, val);
        }
      }
    }
  }

  const totalKeys = mc.size + tf.size + sa.size;
  return { mc, tf, sa, global, totalKeys, notes };
}

/**
 * Rewrites a balanced 4-group command (\choice or \choiceTF) with updated \True flags
 * while preserving 100% of each option's exact LaTeX content.
 */
function rewriteChoiceCommand(
  blockBody: string,
  commandName: 'choice' | 'choiceTF',
  trueFlags: boolean[],
): string | null {
  const rx = new RegExp(`\\\\${commandName}(?![a-zA-Z])`);
  const m = rx.exec(blockBody);
  if (!m) return null;

  let cursor = m.index + m[0].length;
  // Skip optional [n] bracket arg (e.g. \choice[2])
  const wsMatch = blockBody.slice(cursor).match(/^(\s*(?:\[[^\]]*\])?)/);
  const optPrefix = wsMatch ? wsMatch[1] : '';
  cursor += optPrefix.length;

  const groups: string[] = [];
  let endCursor = cursor;
  for (let k = 0; k < 4; k++) {
    const g = readGroup(blockBody, endCursor);
    if (!g) return null;
    groups.push(g[0]);
    endCursor = g[1];
  }

  const rebuilt = groups
    .map((g, k) => {
      const cleaned = g.replace(/\\True\b\s*/g, '').trim();
      return `{${trueFlags[k] ? '\\True ' : ''}${cleaned}}`;
    })
    .join('');

  return `${blockBody.slice(0, m.index)}\\${commandName}${optPrefix}${rebuilt}${blockBody.slice(endCursor)}`;
}

function rewriteShortAnsCommand(blockBody: string, answerValue: string): string {
  const rx = /\\shortans(?![a-zA-Z])/;
  const m = rx.exec(blockBody);
  if (m) {
    let cursor = m.index + m[0].length;
    const optMatch = blockBody.slice(cursor).match(/^(\s*(?:\[[^\]]*\])?)/);
    const optPrefix = optMatch ? optMatch[1] : '';
    cursor += optPrefix.length;
    const g = readGroup(blockBody, cursor);
    if (g) {
      return `${blockBody.slice(0, m.index)}\\shortans${optPrefix}{${answerValue}}${blockBody.slice(g[1])}`;
    }
  }
  return `${blockBody.trimEnd()}\n\\shortans{${answerValue}}\n`;
}

export interface ApplyAnswerKeyResult {
  latex: string;
  appliedMc: number;
  appliedTf: number;
  appliedSa: number;
  totalApplied: number;
}

/**
 * Applies an ExtractedAnswerKeySet cleanly onto the current exam's LaTeX (\begin{ex|bt|vd}...\end{...})
 * matching by section-local numbering (Phần I: 1..12, Phần II: 1..4, Phần III: 1..6)
 * with fallback to global sequential numbering (1..22).
 */
export function applyAnswerKeysToExamLatex(
  latex: string,
  keys: ExtractedAnswerKeySet,
): ApplyAnswerKeyResult {
  const envRegex = /\\begin\{\s*(ex|bt|vd)\s*\}([\s\S]*?)\\end\{\s*\1\s*\}/gi;

  let mcIdx = 0;
  let tfIdx = 0;
  let saIdx = 0;
  let globalIdx = 0;

  let appliedMc = 0;
  let appliedTf = 0;
  let appliedSa = 0;

  const updated = latex.replace(envRegex, (fullMatch, envName: string, body: string) => {
    globalIdx++;

    if (/\\choiceTF(?![a-zA-Z])/.test(body)) {
      tfIdx++;
      const key = keys.tf.get(tfIdx) || keys.tf.get(globalIdx) || keys.global.get(globalIdx);
      if (key && /^[DS]{4}$/i.test(key)) {
        const flags = [0, 1, 2, 3].map((k) => key[k].toUpperCase() === 'D');
        const nextBody = rewriteChoiceCommand(body, 'choiceTF', flags);
        if (nextBody !== null) {
          appliedTf++;
          return `\\begin{${envName}}${nextBody}\\end{${envName}}`;
        }
      }
      return fullMatch;
    }

    if (/\\choice(?![a-zA-Z])/.test(body)) {
      mcIdx++;
      const key = keys.mc.get(mcIdx) || keys.mc.get(globalIdx) || keys.global.get(globalIdx);
      if (key && /^[A-D]$/i.test(key)) {
        const idx = CHOICE_LETTERS.indexOf(key.toUpperCase());
        const flags = [0, 1, 2, 3].map((k) => k === idx);
        const nextBody = rewriteChoiceCommand(body, 'choice', flags);
        if (nextBody !== null) {
          appliedMc++;
          return `\\begin{${envName}}${nextBody}\\end{${envName}}`;
        }
      }
      return fullMatch;
    }

    if (/\\shortans(?![a-zA-Z])/.test(body) || keys.sa.size > 0) {
      saIdx++;
      const key = keys.sa.get(saIdx) || keys.sa.get(globalIdx);
      if (key) {
        const nextBody = rewriteShortAnsCommand(body, key);
        appliedSa++;
        return `\\begin{${envName}}${nextBody}\\end{${envName}}`;
      }
    }

    return fullMatch;
  });

  return {
    latex: updated,
    appliedMc,
    appliedTf,
    appliedSa,
    totalApplied: appliedMc + appliedTf + appliedSa,
  };
}
