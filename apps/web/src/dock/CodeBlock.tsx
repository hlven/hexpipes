// Read-only code preview with light, safe syntax styling (React spans, no HTML injection).
import { memo, useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../lib/browser';

export type CodeLang = 'js' | 'json' | 'md' | 'sh';

const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'of', 'in', 'new', 'typeof', 'import',
  'export', 'from', 'await', 'async', 'switch', 'case', 'break', 'continue', 'default', 'throw', 'try', 'catch',
  'finally', 'true', 'false', 'null', 'undefined',
]);

type Token = { text: string; cls: string | null };

const JS_TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;
const JSON_TOKEN = /("(?:[^"\\\n]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b/g;

function tokenizeJs(source: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of source.matchAll(JS_TOKEN)) {
    const index = m.index ?? 0;
    if (index > last) out.push({ text: source.slice(last, index), cls: null });
    if (m[1]) out.push({ text: m[0], cls: 'tok-comment' });
    else if (m[2]) out.push({ text: m[0], cls: 'tok-string' });
    else if (m[3]) out.push({ text: m[0], cls: 'tok-number' });
    else out.push({ text: m[0], cls: JS_KEYWORDS.has(m[0]) ? 'tok-keyword' : null });
    last = index + m[0].length;
  }
  if (last < source.length) out.push({ text: source.slice(last), cls: null });
  return out;
}

function tokenizeJson(source: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of source.matchAll(JSON_TOKEN)) {
    const index = m.index ?? 0;
    if (index > last) out.push({ text: source.slice(last, index), cls: null });
    if (m[1]) {
      out.push({ text: m[1], cls: m[2] ? 'tok-key' : 'tok-string' });
      if (m[2]) out.push({ text: m[2], cls: null });
    } else if (m[3]) out.push({ text: m[0], cls: 'tok-number' });
    else out.push({ text: m[0], cls: 'tok-keyword' });
    last = index + m[0].length;
  }
  if (last < source.length) out.push({ text: source.slice(last), cls: null });
  return out;
}

function tokenizeMd(source: string): Token[] {
  return source.split(/(\n)/).map((line) => {
    if (/^#{1,6} /.test(line)) return { text: line, cls: 'tok-heading' };
    if (/^\|/.test(line)) return { text: line, cls: 'tok-table' };
    if (/^```/.test(line)) return { text: line, cls: 'tok-comment' };
    return { text: line, cls: null };
  });
}

function tokenize(source: string, lang: CodeLang): Token[] {
  if (lang === 'json') return tokenizeJson(source);
  if (lang === 'md') return tokenizeMd(source);
  return tokenizeJs(source);
}

const PREVIEW_LINES = 400;

const Highlighted = memo(function Highlighted(props: { source: string; lang: CodeLang }) {
  const tokens = useMemo(() => tokenize(props.source, props.lang), [props.source, props.lang]);
  return (
    <>
      {tokens.map((t, i) => (t.cls ? <span key={i} className={t.cls}>{t.text}</span> : t.text))}
    </>
  );
});

export function CopyButton(props: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn--ghost btn--sm"
      onClick={async () => {
        if (await copyText(props.text)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        }
      }}
      aria-label={(props.label ?? 'Copy') + (copied ? ' (copied)' : '')}
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {copied ? 'Copied' : props.label ?? 'Copy'}
    </button>
  );
}

export function CodeBlock(props: { source: string; lang: CodeLang; title?: string; maxHeight?: number; copyLabel?: string }) {
  const [expanded, setExpanded] = useState(false);
  const lines = useMemo(() => props.source.split('\n'), [props.source]);
  const truncated = !expanded && lines.length > PREVIEW_LINES;
  const shown = truncated ? lines.slice(0, PREVIEW_LINES).join('\n') : props.source;
  return (
    <div className="code">
      <div className="code__bar">
        <span className="code__title">{props.title}</span>
        <span className="code__meta">
          {lines.length} lines · {(props.source.length / 1024).toFixed(1)} KB
        </span>
        <CopyButton text={props.source} label={props.copyLabel} />
      </div>
      <pre className="code__body" style={props.maxHeight ? { maxHeight: props.maxHeight } : undefined} tabIndex={0}>
        <code>
          <Highlighted source={shown} lang={props.lang} />
        </code>
      </pre>
      {truncated ? (
        <button type="button" className="code__more" onClick={() => setExpanded(true)}>
          Show all {lines.length} lines
        </button>
      ) : null}
    </div>
  );
}
